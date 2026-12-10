/*
 * 平台系统（变现飞轮的内容层）
 * ============================
 * 借鉴「谁是凶手」逆向结果，但坚持服务端权威 + 幂等 + 不接真实支付。
 * 子系统：
 *   1. 双币钱包（钻石=充值币 / 金币=流通币，1钻=100金币）
 *   2. 三重等级：VIP(消费) / 人气(收礼) / 贵族(订阅模拟) + 荣耀等级(活跃)
 *   3. 称号（分区佩戴：个人/房间/狼人/海龟汤）
 *   4. 亲密值（同玩/私聊/签到/送礼）+ 轻量CP
 *   5. 粉丝团（送任意礼物入团 / 积分 / 铭牌 / 签到 / 周榜）
 *   6. 师徒（拜师 / 任务 / 出师 / 名师等级 / 分成）
 *   7. 家族车队（简化：5人队 + 榜）
 *   8. 守护（包月绑定 + 进场加成）
 *   9. 房间等级（送礼1钻=1exp / 在线 / 日任务，6档）
 *  10. 签到 + 每日任务 + 活跃度宝箱
 *  11. 成就榜（活跃贡献榜，替代对方消费榜）
 *
 * 所有状态在 store.state.platform，跟随 store 的落盘/云 hydrate。
 * 通过 events.on 订阅 gift/like/chat/game 事件，实现「一次付费三重回报」。
 */
'use strict';

const store = require('./store');
const events = require('./events');
const Gift = require('./gift');
const PublicId = require('./public_id');
const crypto = require('crypto');
const RelationAuction = require('./relation_auction');
const ContentPolicy = require('./content_policy');
const security = require('./security_log');
const AgePolicy = require('./age_policy');
const EventOutbox = require('./event_outbox');
const persistence = require('./persistence');
const ReportService = require('./report_service');

const P = () => store.state.platform;
// 运营活动引擎由 server.js 注入；平台层只把已验证的业务事件推进给它。
let activityEngine = null;
const activityMutationTails = new Map();

function cloneValue(value) {
  try { return JSON.parse(JSON.stringify(value == null ? null : value)); } catch (_) { return null; }
}

/** 新增生态状态都集中在 platform，旧快照启动时由这里惰性补齐。 */
function ensureStores(targetPlatform = null) {
  const p = targetPlatform && typeof targetPlatform === 'object' ? targetPlatform : P();
  for (const k of ['profiles', 'relations', 'bonds', 'ringInventories', 'ringDrops', 'assetInventories', 'weddings', 'roomStats', 'giftEvents',
    'fans', 'fanActionRequests', 'mentors', 'mentorCompleteRequests', 'mentorActionRequests', 'families', 'familyChatRequests', 'familyMembershipRequests', 'guards', 'roomLevels', 'familyTasks', 'familySignRequests', 'familyTaskRequests', 'familySpinRequests', 'relationAuctions']) {
    if (!p[k] || typeof p[k] !== 'object') p[k] = {};
  }
  return p;
}

// ---------------------------------------------------------------- 配置（服务端权威）
const VIP_LEVELS = [0, 100, 300, 700, 1500, 3000, 6000, 12000, 25000, 50000]; // 消费钻石累计
const POP_LEVELS = [0, 50, 150, 400, 900, 2000, 5000];                          // 人气（收礼钻石）
const GLORY_LEVELS = [0, 30, 100, 250, 600, 1200, 2500];                        // 荣耀（活跃度）
const NOBILITY = { price: 6000, name: '贵族', dailyPop: 100 };                   // 6000钻解锁首档爵位（测试模拟）
// 爵位是服务端读模型：开通后由可审计的服务端事件自动升星/升档。
const NOBILITY_LEVELS = [0, 6000, 30000, 100000, 300000, 1000000];
const NOBILITY_NAMES = ['无爵位', '青铜爵', '白银爵', '黄金爵', '铂金爵', '星耀爵'];
const ROOM_LEVELS = [0, 100, 300, 700, 1500, 3000, 6000, 12000, 30000, 100000];  // 房间经验10档(0~9)
const INTIMACY_DEGREE = [0, 100, 199, 520, 1314];                               // 陌生/好友/可求婚/CP/伴侣
const DEGREE_NAME = ['陌生', '好友', '亲密', 'CP', '伴侣'];
const FANS_STARS = [0, 30, 70, 120, 300, 600];
const SIGN_REWARD = [10, 20, 30, 50, 80, 100, 200];                             // 连续签到每日钻
const CHEST_TIERS = [20, 50, 100, 200];                                         // 活跃度宝箱4档
const SMALL_CHEST_REWARD = 60;                                                   // 每7天小宝箱（限时钻）
const BIG_CHEST_REWARD = 500;                                                    // 每30天大宝箱（限时钻）
const TITLES = ['新手上路', '活跃之星', '送礼达人', '人气王', '房主进阶', '狼人高手', '方块之王'];

// 用户装扮目录：客户端只能读取这份服务端公开投影，资产拥有权和穿戴状态不可信于本地。
// 正式运营时由商品目录发布流程替换/扩展；这些轻量内置条目仅用于本机闭环验收。
const ASSET_SLOTS = ['frame', 'banner', 'mount', 'aura'];
const ASSET_SLOT_NAMES = { frame: '头像框', banner: '入场横幅', mount: '座驾', aura: '光环' };
const ASSET_CATALOG = [
  { id: 'frame_basic', slot: 'frame', name: '基础星环', icon: '✦', price: 0, description: '默认头像框', source: 'starter' },
  { id: 'frame_moon', slot: 'frame', name: '月光边框', icon: '☾', price: 199, description: '清冷月光头像框', source: 'shop' },
  { id: 'frame_star', slot: 'frame', name: '星河流光', icon: '✧', price: 520, description: '入场与头像展示星光', source: 'shop' },
  { id: 'banner_aurora', slot: 'banner', name: '极光入场', icon: '🌌', price: 299, description: '进入房间时显示', source: 'shop' },
  { id: 'banner_spark', slot: 'banner', name: '星火入场', icon: '✨', price: 99, description: '轻量入场横幅', source: 'shop' },
  { id: 'mount_cloud', slot: 'mount', name: '云朵座驾', icon: '☁', price: 699, description: '房间展示位座驾', source: 'shop' },
  { id: 'mount_comet', slot: 'mount', name: '彗星座驾', icon: '☄', price: 1314, description: '房间展示位座驾', source: 'shop' },
  { id: 'aura_ocean', slot: 'aura', name: '深海光环', icon: '◉', price: 399, description: '麦位周围的轻光效', source: 'shop' },
  { id: 'aura_rose', slot: 'aura', name: '玫瑰光环', icon: '❀', price: 520, description: '麦位周围的轻光效', source: 'shop' },
];

// 后台商品中心发布的装扮会动态投影到用户端目录。
// 这里只允许非礼物装扮进入这条读模型；礼物、戒指、称号和房间主题仍走各自的
// 服务端协议，避免一个“商品目录”绕过它们自己的账本/关系规则。
const OPS_ASSET_SLOTS = Object.freeze({
  avatar_frame: 'frame',
  banner: 'banner',
  mount: 'mount',
  aura: 'aura',
  entry_effect: 'banner',
});

function catalogText(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function catalogIcon(sku) {
  const raw = catalogText(sku && sku.assets && sku.assets.icon, 256);
  // 商品目录禁止 data:，这里再做一次公开读模型白名单，避免后台误配把任意
  // HTML/脚本或超长资源串下发给用户端。正式图片资源应使用受控 asset:// 或 HTTPS CDN。
  if (!raw || /^data:/i.test(raw) || /[<>]/.test(raw)) return '✦';
  if (/^(asset:\/\/|https:\/\/|http:\/\/)/i.test(raw) || raw.length <= 8) return raw;
  return '✦';
}

function opsCatalogRows() {
  const p = P();
  const catalog = p && p.ops && p.ops.catalog;
  return catalog && Array.isArray(catalog.skus) ? catalog.skus : [];
}

function publishedOpsAssets() {
  const tenant = catalogText(process.env.KM_PUBLIC_CATALOG_TENANT || 'kaimaila', 128);
  const org = catalogText(process.env.KM_PUBLIC_CATALOG_ORG || 'product', 128);
  return opsCatalogRows()
    .filter(sku => sku && sku.status === 'PUBLISHED' && OPS_ASSET_SLOTS[sku.type]
      && (!tenant || catalogText(sku.tenantId, 128) === tenant)
      && (!org || catalogText(sku.orgId, 128) === org))
    .map(sku => {
      const slot = OPS_ASSET_SLOTS[sku.type];
      const amount = Number(sku.price && sku.price.amount);
      return {
        id: catalogText(sku.skuId, 160), slot,
        name: catalogText(sku.name, 64) || '未命名装扮',
        icon: catalogIcon(sku),
        price: Number.isInteger(amount) && amount >= 0 ? amount : 0,
        description: catalogText(sku.description, 160) || '后台发布的服务端装扮',
        source: 'catalog',
      };
    })
    .filter(item => item.id);
}

function activeAssetCatalog() {
  const result = [];
  const seen = new Set();
  for (const item of [...ASSET_CATALOG, ...publishedOpsAssets()]) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

function allAssetDefinitions() {
  // 已拥有的商品即使被后台下架，也保留定义用于显示和穿戴；下架商品不再出现在
  // 可购买目录中。这样“下架”不会静默抹掉用户已经获得的资产。
  const result = [];
  const seen = new Set();
  for (const item of [...ASSET_CATALOG, ...publishedOpsAssets(), ...opsCatalogRows().map(sku => {
    if (!sku || !OPS_ASSET_SLOTS[sku.type] || !sku.skuId) return null;
    const amount = Number(sku.price && sku.price.amount);
    return {
      id: catalogText(sku.skuId, 160), slot: OPS_ASSET_SLOTS[sku.type],
      name: catalogText(sku.name, 64) || '已下架装扮', icon: catalogIcon(sku),
      price: Number.isInteger(amount) && amount >= 0 ? amount : 0,
      description: catalogText(sku.description, 160) || '已拥有的历史装扮', source: 'catalog',
    };
  })]) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

// 陪伴房奖励：只按服务端记录的真实停留时长结算；必须有另一位真实成员同时在房内。
// 奖励为限时钻 + 透明的临时装扮，不要求充值，也不因未完成而扣除任何已有资产。
const COMPANION_MILESTONES = [
  { id: 'companion5',  seconds: 5 * 60,    name: '相遇5分钟',  reward: 5,  item: '陪伴小花',  frame: '' },
  { id: 'companion10', seconds: 10 * 60,   name: '相伴10分钟', reward: 10, item: '陪伴星星',  frame: '' },
  { id: 'companion30', seconds: 30 * 60,   name: '相知30分钟', reward: 25, item: '陪伴月光',  frame: '' },
  { id: 'companion60', seconds: 60 * 60,   name: '相守60分钟', reward: 60, item: '夜伴星环',  frame: 'companion_night_ring' },
];
const COMPANION_FRAME_TTL_MS = 24 * 3600 * 1000;

// 动态任务按 uid + 任务日稳定抽取，避免每次刷新页面任务内容跳变。
const RANDOM_MISSIONS = [
  { id: 'companion10', name: '和伙伴在陪伴房停留10分钟', target: 1, reward: 30, action: 'goCompanion', random: true },
  { id: 'companion30', name: '和伙伴在陪伴房停留30分钟', target: 1, reward: 60, action: 'goCompanion', random: true },
  { id: 'roomLike5', name: '为房间贡献5个赞', target: 5, reward: 30, action: 'goRoom', random: true },
  { id: 'chat5', name: '和朋友互发5条消息', target: 5, reward: 25, action: 'goChat', random: true },
  { id: 'familySign', name: '完成一次联盟签到', target: 1, reward: 25, action: 'goFamily', random: true },
];

// 联盟任务使用联盟币，不与钻石混用；扭蛋奖池为非现金、非充值随机奖励，并公开概率。
const FAMILY_TASKS = [
  { id: 'sign', name: '联盟签到', target: 1, coins: 3 },
  { id: 'like', name: '贡献3个房间赞', target: 3, coins: 3 },
  { id: 'chat', name: '和朋友聊天3次', target: 3, coins: 3 },
  { id: 'gift', name: '在房间送礼1次', target: 1, coins: 5 },
  { id: 'companion', name: '完成一次陪伴里程碑', target: 1, coins: 5 },
];
const FAMILY_SPIN_COST = 20;
const familyChatHits = new Map();
const FAMILY_SPIN_REWARDS = [
  { id: 'diamonds20', name: '限时钻石×20', bps: 5000, kind: 'diamonds', amount: 20 },
  { id: 'diamonds60', name: '限时钻石×60', bps: 2500, kind: 'diamonds', amount: 60 },
  { id: 'freeGift2', name: '免费礼物券×2', bps: 2000, kind: 'tickets', amount: 2 },
  { id: 'familyBadge', name: '联盟徽章24小时', bps: 500, kind: 'badge', amount: 24 * 3600 * 1000 },
];

// 关系资产目录：价格、等级、有效期均由服务端决定，客户端只拿到可展示的目录。
const RING_GRADES = ['C', 'B', 'A', 'S', 'SS', 'SSS'];
const RING_GRADE_NAMES = { C: 'C级', B: 'B级', A: 'A级', S: 'S级', SS: 'SS级', SSS: 'SSS级' };
const RING_SHOP = [
  { skuId: 'ring_shop_moon', name: '月光银戒', grade: 'C', price: 199, durationDays: 30, source: 'shop' },
  { skuId: 'ring_shop_starlight', name: '星河相守', grade: 'B', price: 520, durationDays: 30, source: 'shop' },
  { skuId: 'ring_shop_oath', name: '月桂誓约', grade: 'A', price: 1314, durationDays: 30, source: 'shop' },
];

function publishedOpsRings() {
  const p = P();
  const catalog = p && p.ops && p.ops.catalog;
  const rows = catalog && Array.isArray(catalog.skus) ? catalog.skus : [];
  const tenant = catalogText(process.env.KM_PUBLIC_CATALOG_TENANT || 'kaimaila', 128);
  const org = catalogText(process.env.KM_PUBLIC_CATALOG_ORG || 'product', 128);
  return rows.filter(sku => sku && sku.status === 'PUBLISHED' && sku.type === 'ring'
    && (!tenant || catalogText(sku.tenantId, 128) === tenant)
    && (!org || catalogText(sku.orgId, 128) === org))
    .map(sku => {
      const metadata = sku.metadata && typeof sku.metadata === 'object' ? sku.metadata : {};
      const grade = RING_GRADES.includes(catalogText(metadata.grade, 8)) ? catalogText(metadata.grade, 8) : 'C';
      const duration = Math.max(1, Math.min(365, Math.trunc(Number(metadata.durationDays) || 30)));
      const price = Number(sku.price && sku.price.amount);
      return {
        skuId: catalogText(sku.skuId, 160), name: catalogText(sku.name, 64) || '未命名戒指',
        grade, price: Number.isInteger(price) && price > 0 ? price : 0,
        durationDays: duration, source: 'catalog',
      };
    })
    .filter(item => item.skuId && item.price > 0);
}

function ringShopCatalog() {
  const result = [];
  const seen = new Set();
  for (const ring of [...RING_SHOP, ...publishedOpsRings()]) {
    if (!ring || seen.has(ring.skuId)) continue;
    seen.add(ring.skuId);
    result.push(ring);
  }
  return result;
}
const SPECIAL_RING_RULES = {
  heart: { ringId: 'ring_gift_heart', name: '心动星轨', grade: 'C', durationDays: 30,
    pity: 1000, chanceBps: 80, fragmentBps: 1200, giftName: '爱心' },
};
const RING_UPGRADE_COST = [10, 30, 90, 270, 810];
const BOND_TYPES = {
  cp: { name: 'CP', minScore: 520 },
  brother: { name: '兄弟', minScore: 199 },
};

const MAX_TITLE_LEN = 8;
const MAX_LABEL_LEN = 3;

function levelOf(table, exp) {
  let lv = 0;
  for (let i = 0; i < table.length; i++) if (exp >= table[i]) lv = i;
  return lv;
}
function nextOf(table, exp) {
  const lv = levelOf(table, exp);
  return lv >= table.length - 1 ? null : table[lv + 1];
}
function key2(a, b) { return [String(a), String(b)].sort().join('|'); }
/** 签到/粉丝/亲密/积分：北京时间 0 点切日（防止5点切日导致一天签到两次） */
function dayKey() {
  const d = new Date(Date.now() + 8 * 3600 * 1000); // Asia/Shanghai
  return d.toISOString().slice(0, 10);
}
/** 仅每日任务：北京时间 5 点切日（对齐凶手"每日任务早上五点刷新"） */
function taskDayKey() {
  const t = Date.now() + 8 * 3600 * 1000 - 5 * 3600 * 1000;
  return new Date(t).toISOString().slice(0, 10);
}
/** 明天的签到奖励预览（按连续天数递增） */
function tomorrowReward(id) {
  const p = profile(id);
  const streakToday = p.sign.last === dayKey() ? p.sign.streak : Math.max(0, p.sign.streak);
  const nextStreak = p.sign.last === dayKey() ? streakToday + 1 : 1;
  return SIGN_REWARD[Math.min(6, (nextStreak - 1) % 7)] + (p.noble ? 20 : 0);
}
/** 30 天签到宝箱进度（每7天小宝箱，30天大宝箱） */
function chestProgress(id) {
  const p = profile(id);
  const total = p.sign.total || 0;
  const cycle = total % 30;
  const bigDone = p.sign.bigChestAt || 0;
  const claimed = Array.isArray(p.sign.claimed) ? p.sign.claimed : (p.sign.claimed = []);
  // 小宝箱里程碑按「累计签到天数」绝对记账（7/14/21/28/35...），
  // 循环回到新周期也不会把 7 天前的钥匙重复发一次。
  const milestone = Math.floor(total / 7) * 7;
  const smallReady = milestone >= 7 && !claimed.includes('s' + milestone);
  return { total, cycle, daysToNext: 7 - (cycle % 7),
    daysToBig: 30 - cycle, smallChests: Math.floor(cycle / 7),
    smallReady, smallMilestone: milestone, smallReward: SMALL_CHEST_REWARD,
    bigReady: total > 0 && cycle === 0 && total > bigDone,
    bigReward: BIG_CHEST_REWARD };
}
/** 宝箱领取：服务端校验累计签到天数 + 绝对里程碑幂等，奖励进限时钻桶 */
function chestClaim(id, tier, requestId) {
  return localDailyReward(id, 'chest', tier, requestId);
}

// ---------------------------------------------------------------- 档案
function profile(id, targetPlatform = null) {
  const k = String(id);
  const platform = ensureStores(targetPlatform);
  let p = platform.profiles[k];
  if (!p) {
    p = platform.profiles[k] = {
      gold: 0,                 // 金币
      vipExp: 0,               // VIP=累计消费钻
      popularity: 0,           // 人气=累计收礼钻
      gloryExp: 0,             // 荣耀=活跃度总和
      activity: 0,             // 今日活跃度
      activityDay: dayKey(),
      noble: false,            // 贵族（测试模拟开通）
      nobleExp: 0,             // 开通后由服务端事件推动爵位星级
      titles: ['新手上路'],
      wearing: { home: '新手上路', room: '', wolf: '', turtle: '' },
      assets: { frame: '基础星环', banner: '', mount: '', ring: '单身尾戒', aura: '' },
      fansLabel: '',
      sign: { streak: 0, last: '', cards: 2, total: 0, claimed: [] },
      chestTier: 0,
      mission: { day: '', done: {}, claimed: {}, random: [] },
      companionRewards: {},      // taskDay -> milestone id -> claimed
      temporaryAssets: {},        // 服务端发放的临时装扮，过期自动隐藏
      freeGiftTickets: 0,
      freeGiftDay: '',
      activityPoints: 0,
      giftValueSent: 0,
      giftValueReceived: 0,
      totalGiftSent: 0, totalGiftRecv: 0,
    };
    if (!targetPlatform) store.saveSoon();
  }
  // 兼容旧快照：新增字段只由服务端补齐，不相信客户端传入的资产/等级。
  if (!Number.isFinite(Number(p.nobleExp))) p.nobleExp = p.noble ? NOBILITY.price : 0;
  if (!p.assets || typeof p.assets !== 'object')
    p.assets = { frame: '基础星环', banner: '', mount: '', ring: '单身尾戒', aura: '' };
  for (const k of ['frame', 'banner', 'mount', 'ring', 'aura'])
    if (p.assets[k] == null) p.assets[k] = '';
  if (!p.giftReceived || typeof p.giftReceived !== 'object') p.giftReceived = {};
  if (!p.giftSent || typeof p.giftSent !== 'object') p.giftSent = {};
  if (!p.companionRewards || typeof p.companionRewards !== 'object') p.companionRewards = {};
  if (!p.temporaryAssets || typeof p.temporaryAssets !== 'object') p.temporaryAssets = {};
  if (!Number.isFinite(Number(p.freeGiftTickets))) p.freeGiftTickets = 0;
  if (!p.freeGiftDay) p.freeGiftDay = '';
  if (!Number.isFinite(Number(p.activityPoints))) p.activityPoints = Number(p.gloryExp) || 0;
  if (!Number.isFinite(Number(p.giftValueSent))) p.giftValueSent = 0;
  if (!Number.isFinite(Number(p.giftValueReceived))) p.giftValueReceived = 0;
  if (!p.mission || typeof p.mission !== 'object') p.mission = { day: '', done: {}, claimed: {}, random: [] };
  if (!p.mission.done || typeof p.mission.done !== 'object') p.mission.done = {};
  if (!p.mission.claimed || typeof p.mission.claimed !== 'object') p.mission.claimed = {};
  if (!Array.isArray(p.mission.random)) p.mission.random = [];
  // 活跃度按0点重置；每日任务按5点重置（两套独立键）
  const today = dayKey();
  if (p.activityDay !== today) { p.activityDay = today; p.activity = 0; }
  const taskDay = taskDayKey();
  if (p.mission.day !== taskDay) { p.mission = { day: taskDay, done: {}, claimed: {}, random: [] }; }
  return p;
}

// 生产模式下免费礼物券以规范化钱包表为准；平台档案只保留客户端展示投影。
// hydrate 阶段可关闭持久化，避免恢复钱包时又把未完成的 JSON 投影写回数据库。
function syncWalletProjection(id, wallet, options = {}) {
  const p = profile(id);
  const source = wallet && typeof wallet === 'object' ? wallet : {};
  if (Number.isFinite(Number(source.freeGiftTickets))) {
    p.freeGiftTickets = Math.max(0, Math.trunc(Number(source.freeGiftTickets)));
  }
  if (options.persist !== false) store.saveSoon();
  return p.freeGiftTickets;
}

// ---------------------------------------------------------------- 装扮资产（目录 / 拥有权 / 穿戴）
function assetInventoryOf(id, targetPlatform = null) {
  const platform = ensureStores(targetPlatform);
  const key = String(id);
  let inv = platform.assetInventories[key];
  if (!inv || typeof inv !== 'object') {
    inv = platform.assetInventories[key] = { owned: ['frame_basic'], wearing: { frame: 'frame_basic', banner: '', mount: '', aura: '' } };
  }
  if (!Array.isArray(inv.owned)) inv.owned = [];
  if (!inv.owned.includes('frame_basic')) inv.owned.unshift('frame_basic');
  if (!inv.wearing || typeof inv.wearing !== 'object') inv.wearing = {};
  for (const slot of ASSET_SLOTS) {
    if (inv.wearing[slot] == null) inv.wearing[slot] = slot === 'frame' ? 'frame_basic' : '';
  }
  return inv;
}

function assetById(assetId) {
  return activeAssetCatalog().find(x => x.id === String(assetId || '')) || null;
}

function assetItemView(item, inv, available = true) {
  return {
    id: item.id, slot: item.slot, slotName: ASSET_SLOT_NAMES[item.slot], name: item.name,
    icon: item.icon, price: item.price, currency: 'DIAMOND', description: item.description,
    source: item.source, available: !!available, owned: inv.owned.includes(item.id),
    wearing: inv.wearing[item.slot] === item.id,
  };
}

function assetInventoryView(uid) {
  const inv = assetInventoryOf(uid);
  const active = activeAssetCatalog();
  const activeIds = new Set(active.map(item => item.id));
  const definitions = [...active];
  const seen = new Set(activeIds);
  // 让已拥有但已下架的商品仍能展示/卸下，不能继续购买或重新穿戴。
  for (const item of allAssetDefinitions()) {
    if (inv.owned.includes(item.id) && !seen.has(item.id)) {
      seen.add(item.id);
      definitions.push(item);
    }
  }
  return {
    slots: ASSET_SLOTS.map(slot => ({ id: slot, name: ASSET_SLOT_NAMES[slot], wearing: inv.wearing[slot] || '' })),
    wearing: { ...inv.wearing },
    items: definitions.map(item => assetItemView(item, inv, activeIds.has(item.id))),
  };
}

function assetCatalogView(uid) {
  return assetInventoryView(uid);
}

function assetBuy(uid, assetId, requestKey) {
  const item = assetById(assetId);
  if (!item) return { err: '装扮不存在或已下架' };
  const key = String(requestKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的装扮购买请求号重试' };
  const result = Gift.localWalletAction(uid, item.price, 'asset_buy', key, item.id, platform => {
    const inv = assetInventoryOf(uid, platform);
    if (inv.owned.includes(item.id)) return { duplicate: true };
    if (item.price > 0) {
      // 装扮消费与 VIP/荣耀成长和库存发放同快照提交。
      const p = profile(uid, platform);
      p.vipExp = Math.min(999999999999, (Number(p.vipExp) || 0) + item.price);
      if (p.noble) p.nobleExp = Math.min(999999999999, (Number(p.nobleExp) || 0) + item.price);
      touchActivityProfile(p, 1);
    }
    inv.owned.push(item.id);
    return { assetId: item.id };
  });
  if (!result || !result.ok) return { err: result && result.err || '装扮购买失败' };
  const inv = assetInventoryOf(uid);
  return { ok: true, duplicate: !!result.duplicate, asset: assetItemView(item, inv),
    wallet: Gift.view(uid), ...assetInventoryView(uid) };
}

async function assetBuyAsync(uid, assetId, requestKey) {
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicAssetBuy !== 'function') {
    return assetBuy(uid, assetId, requestKey);
  }
  const id = String(uid || ''), key = String(requestKey || '').trim();
  const item = assetById(assetId);
  if (!item) return { err: '装扮不存在或已下架' };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的装扮购买请求号重试' };
  const result = await persistence.atomicAssetBuy({
    uid: id, publicId: PublicId.publicIdOf(store, id), requestKey: key,
    assetId: item.id, slot: item.slot, name: item.name, icon: item.icon,
    price: item.price, description: item.description, source: item.source,
    activityDay: dayKey(), activityDelta: 1,
  });
  if (!result || !result.ok) return result || { err: '装扮购买失败' };
  const inv = assetInventoryOf(id);
  if (result.inventory) {
    inv.owned = Array.isArray(result.inventory.owned) ? result.inventory.owned.slice() : inv.owned;
    inv.wearing = result.inventory.wearing && typeof result.inventory.wearing === 'object'
      ? { ...result.inventory.wearing } : inv.wearing;
  }
  const p = profile(id);
  if (result.profile) {
    for (const field of ['vipExp', 'nobleExp', 'activity', 'activityPoints', 'gloryExp', 'chestTier']) {
      if (Number.isFinite(Number(result.profile[field]))) p[field] = Number(result.profile[field]);
    }
  }
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(id, result.wallet);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, asset: assetItemView(item, inv),
    wallet: Gift.view(id), ...assetInventoryView(id) };
}

function assetWear(uid, slot, assetId) {
  const targetSlot = String(slot || '');
  if (!ASSET_SLOTS.includes(targetSlot)) return { err: '装扮位置无效' };
  const inv = assetInventoryOf(uid);
  const id = String(assetId || '');
  if (!id) {
    inv.wearing[targetSlot] = targetSlot === 'frame' ? 'frame_basic' : '';
  } else {
    const item = assetById(id);
    if (!item || item.slot !== targetSlot) return { err: '装扮与位置不匹配' };
    if (!inv.owned.includes(id)) return { err: '你还没有获得这件装扮' };
    inv.wearing[targetSlot] = id;
  }
  const p = profile(uid);
  for (const currentSlot of ASSET_SLOTS) {
    const current = assetById(inv.wearing[currentSlot]);
    p.assets[currentSlot] = current ? current.name : (currentSlot === 'frame' ? '基础星环' : '');
  }
  store.saveSoon();
  return { ok: true, wearing: { ...inv.wearing }, ...assetInventoryView(uid) };
}
function touchActivity(id, n) {
  const p = profile(id);
  touchActivityProfile(p, n);
  store.saveSoon();
}
function touchActivityProfile(p, n) {
  if (!p || typeof p !== 'object') return;
  const delta = Math.max(0, Math.min(100, Math.floor(Number(n) || 0)));
  p.activity = Math.min(9999, p.activity + delta);
  p.activityPoints = Math.min(999999999, (Number(p.activityPoints) || 0) + delta);
  p.gloryExp += delta;
  // 活跃度宝箱档位
  let tier = 0;
  for (let i = 0; i < CHEST_TIERS.length; i++) if (p.activity >= CHEST_TIERS[i]) tier = i + 1;
  p.chestTier = Math.max(p.chestTier, tier);
}
function cleanupTemporaryAssets(p) {
  const now = Date.now();
  for (const [id, asset] of Object.entries(p.temporaryAssets || {})) {
    if (!asset || Number(asset.expiresAt) <= now) delete p.temporaryAssets[id];
  }
}
function badgeView(p) {
  const score = Number(p.activityPoints) || Number(p.gloryExp) || 0;
  if (score >= 1200) return { key: 'veteran', name: '资深玩家', color: '#9B6BFF', score };
  if (score >= 300) return { key: 'companion', name: '陪伴者', color: '#20BFA9', score };
  if (score >= 60) return { key: 'regular', name: '常驻玩家', color: '#4285F4', score };
  return { key: 'newcomer', name: '新朋友', color: '#8A94A6', score };
}
function temporaryAssetsView(p) {
  cleanupTemporaryAssets(p);
  return Object.values(p.temporaryAssets || {}).map(x => ({ ...x }));
}
function viewProfile(id) {
  const p = profile(id);
  return {
    publicId: PublicId.publicIdOf(store, id),
    gold: p.gold,
    vip: levelOf(VIP_LEVELS, p.vipExp), vipExp: p.vipExp, vipNext: nextOf(VIP_LEVELS, p.vipExp),
    popularity: levelOf(POP_LEVELS, p.popularity), popExp: p.popularity, popNext: nextOf(POP_LEVELS, p.popularity),
    glory: levelOf(GLORY_LEVELS, p.gloryExp), gloryExp: p.gloryExp, gloryNext: nextOf(GLORY_LEVELS, p.gloryExp),
    noble: p.noble, titles: p.titles, wearing: p.wearing,
    fansLabel: p.fansLabel, activity: p.activity, chestTier: p.chestTier,
    badge: badgeView(p), temporaryAssets: temporaryAssetsView(p),
    freeGiftTickets: Number(p.freeGiftTickets) || 0,
    sign: { streak: p.sign.streak, total: p.sign.total, cards: p.sign.cards,
      today: p.sign.last === dayKey(), tomorrowReward: tomorrowReward(id) },
    chest: chestProgress(id),
  };
}

function progressOf(table, exp) {
  const lv = levelOf(table, exp);
  const next = nextOf(table, exp);
  if (next == null) return 1;
  const start = table[lv] || 0;
  return Math.max(0, Math.min(1, (exp - start) / Math.max(1, next - start)));
}

function nobleView(p) {
  const exp = Number(p.nobleExp) || 0;
  if (!p.noble) return {
    enabled: false, level: 0, name: NOBILITY_NAMES[0], stars: 0,
    exp: 0, next: NOBILITY_LEVELS[1], progress: 0,
  };
  const level = levelOf(NOBILITY_LEVELS, exp);
  return {
    enabled: true, level, name: NOBILITY_NAMES[level] || NOBILITY_NAMES[NOBILITY_NAMES.length - 1],
    stars: level >= NOBILITY_LEVELS.length - 1
      ? 5 : Math.max(1, Math.min(5, Math.floor(progressOf(NOBILITY_LEVELS, exp) * 5) + 1)),
    exp, next: nextOf(NOBILITY_LEVELS, exp), progress: progressOf(NOBILITY_LEVELS, exp),
  };
}

// ---------------------------------------------------------------- 关系资产（CP / 兄弟 / 戒指）
function bondOf(a, b) {
  ensureStores();
  return P().bonds[key2(a, b)] || null;
}
function inventoryOf(id, targetPlatform = null) {
  const platform = ensureStores(targetPlatform);
  const k = String(id);
  return platform.ringInventories[k] || (platform.ringInventories[k] = { items: [], fragments: 0 });
}
function ringOf(owner, ringId) {
  const inv = inventoryOf(owner);
  return inv.items.find(x => x && x.id === String(ringId)) || null;
}
function ringView(ring) {
  if (!ring) return null;
  const grade = RING_GRADES.includes(ring.grade) ? ring.grade : 'C';
  return {
    id: String(ring.id), name: String(ring.name || '未命名戒指'), grade,
    gradeName: RING_GRADE_NAMES[grade], level: Number(ring.level) || 0,
    expiresAt: Number(ring.expiresAt) || 0, active: Number(ring.expiresAt) > Date.now(),
  };
}
function activeRingForBond(bond) {
  if (!bond || !bond.ringId || !bond.ringOwner) return null;
  const ring = ringOf(bond.ringOwner, bond.ringId);
  if (!ring || Number(ring.expiresAt) <= Date.now() || ring.boundTo !== bond.key) return null;
  return ring;
}
function relationshipView(a, b) {
  const base = relationView(a, b);
  const raw = bondOf(a, b);
  const bond = raw && raw.status === 'active' && (!raw.expiresAt || raw.expiresAt > Date.now()) ? {
    type: raw.type, typeName: BOND_TYPES[raw.type] ? BOND_TYPES[raw.type].name : raw.type,
    status: raw.status, createdAt: raw.createdAt, expiresAt: raw.expiresAt || 0,
    ring: ringView(activeRingForBond(raw)),
  } : null;
  const pending = raw && raw.status === 'pending' ? {
    type: raw.type, typeName: BOND_TYPES[raw.type] ? BOND_TYPES[raw.type].name : raw.type,
    fromPublicId: PublicId.publicIdOf(store, raw.requester),
    toPublicId: PublicId.publicIdOf(store, raw.target),
    forMe: String(raw.target) === String(a),
  } : null;
  return {
    ...base, bond, pending,
    canApplyCp: !bond && !pending && base.canCP,
    canApplyBrother: !bond && !pending && base.score >= BOND_TYPES.brother.minScore,
  };
}
function activeBondFor(uid, type) {
  const id = String(uid);
  return Object.values(P().bonds).find(x => x && x.status === 'active' && (!x.expiresAt || x.expiresAt > Date.now()) && x.type === type
    && (x.requester === id || x.target === id)) || null;
}
function publicBondList(uid) {
  const id = String(uid);
  return Object.values(P().bonds).filter(x => x && x.status === 'active' && (!x.expiresAt || x.expiresAt > Date.now())
    && (x.requester === id || x.target === id)).map(x => {
      const other = x.requester === id ? x.target : x.requester;
      const up = store.getProfile(other) || {};
      return {
        type: x.type, typeName: BOND_TYPES[x.type] ? BOND_TYPES[x.type].name : x.type,
        targetPublicId: PublicId.publicIdOf(store, other),
        targetName: String(up.name || '玩家'), expiresAt: x.expiresAt || 0,
        ring: ringView(activeRingForBond(x)),
      };
    });
}

/**
 * 关系中心安全摘要：只给当前用户自己可见的关系资产数量和公开名称，
 * 不把家族成员内部 uid、钱包、任务明细或后台风控字段带进社交列表。
 */
function relationshipSummary(uid) {
  const id = String(uid || '');
  const bonds = publicBondList(id).map(x => ({
    type: x.type, typeName: x.typeName, targetPublicId: x.targetPublicId,
    targetName: x.targetName, expiresAt: x.expiresAt || 0,
    ring: x.ring ? { name: x.ring.name, grade: x.ring.grade, active: !!x.ring.active } : null,
  }));
  const family = familyOf(id);
  const familyView = family ? {
    id: String(family.id), name: String(family.name || '联盟'),
    memberCount: Array.isArray(family.members) ? family.members.length : 0,
    isHost: String(family.host) === id,
  } : null;
  const mentorRows = [];
  for (const [mentorId, rec] of Object.entries(P().mentors || {})) {
    if (!rec || !Array.isArray(rec.apprentices)) continue;
    if (String(mentorId) === id) {
      mentorRows.push({ role: 'mentor', count: rec.apprentices.length, accepted: Object.values(rec.accepted || {}).filter(Boolean).length });
    } else if (rec.apprentices.map(String).includes(id)) {
      const mp = store.getProfile(mentorId) || {};
      mentorRows.push({ role: 'apprentice', mentorName: String(mp.name || '师父'), mentorPublicId: PublicId.publicIdOf(store, mentorId), accepted: !!(rec.accepted && rec.accepted[id]) });
    }
  }
  return {
    bonds,
    mentor: mentorRows[0] || null,
    family: familyView,
    guardCount: guardView(id).length,
    weddingCount: weddingForUser(id).length,
  };
}
function relationshipApplication(from, to, type) {
  const a = String(from || ''), b = String(to || ''), kind = String(type || '');
  const rule = BOND_TYPES[kind];
  if (!a || !b || a === b || !rule) return { err: '关系类型或对象无效' };
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (store.isBlocked(a, b) || store.isBlocked(b, a)) return { err: '该用户暂时不可操作' };
  if (!store.isFollowing(a, b) || !store.isFollowing(b, a)) return { err: '需要先互相关注' };
  const rv = relationView(a, b);
  if (rv.score < rule.minScore) return { err: `${rule.name}需要亲密值达到${rule.minScore}` };
  const existing = bondOf(a, b);
  if (existing && existing.status === 'active' && (!existing.expiresAt || existing.expiresAt > Date.now())) return { err: '你们已经有确认关系' };
  if (existing && existing.status === 'pending') return { err: '这段关系已经在等待确认' };
  if (kind === 'cp' && (activeBondFor(a, 'cp') || activeBondFor(b, 'cp'))) return { err: '每人只能有一段CP关系' };
  const key = key2(a, b);
  P().bonds[key] = { key, requester: a, target: b, type: kind, status: 'pending', createdAt: Date.now(), expiresAt: 0 };
  store.saveSoon();
  return { ok: true, view: relationshipView(a, b) };
}
function relationshipActionKey(actor, target, action, type, requestKey) {
  const provided = String(requestKey || '').trim();
  if (provided) return provided;
  return 'rel_' + crypto.createHash('sha256')
    .update(`${String(action || '')}|${String(actor || '')}|${String(target || '')}|${String(type || '')}`)
    .digest('hex').slice(0, 32);
}

/**
 * 关系申请/接受/拒绝的服务端计划。
 * 远端模式先由平台层按当前投影生成计划，再由 PostgreSQL 在锁内校验
 * 整个 bonds 摘要；客户端不能直接提交 nextBond 绕过互关、亲密值或一人一段 CP。
 */
function relationshipActionPlan(actor, target, action, type, requestKey, at = Date.now()) {
  const a = String(actor || ''), b = String(target || ''), operation = String(action || '');
  const providedType = String(type || ''), key = relationshipActionKey(a, b, operation, providedType, requestKey);
  if (!a || !b || a === b || !['apply', 'accept', 'reject'].includes(operation)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(key)) return { err: '关系操作参数无效' };
  const bondKey = key2(a, b);
  const currentBond = bondOf(a, b);
  let kind = providedType;
  let nextBond = null;
  if (operation === 'apply') {
    const rule = BOND_TYPES[kind];
    if (!rule) return { err: '关系类型或对象无效' };
    const ageGate = AgePolicy.relationshipGate(store, a, b);
    if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
    if (store.isBlocked(a, b) || store.isBlocked(b, a)) return { err: '该用户暂时不可操作' };
    if (!store.isFollowing(a, b) || !store.isFollowing(b, a)) return { err: '需要先互相关注' };
    if (relationView(a, b).score < rule.minScore) return { err: `${rule.name}需要亲密值达到${rule.minScore}` };
    if (currentBond && currentBond.status === 'active' && (!currentBond.expiresAt || currentBond.expiresAt > Date.now())) {
      return { err: '你们已经有确认关系' };
    }
    if (currentBond && currentBond.status === 'pending') return { err: '这段关系已经在等待确认' };
    if (kind === 'cp' && (activeBondFor(a, 'cp') || activeBondFor(b, 'cp'))) return { err: '每人只能有一段CP关系' };
    nextBond = { key: bondKey, requester: a, target: b, type: kind, status: 'pending', createdAt: Number(at), expiresAt: 0 };
  } else {
    if (!currentBond || currentBond.status !== 'pending' || currentBond.target !== a || currentBond.requester !== b) {
      return { err: '没有收到这段关系邀请' };
    }
    kind = String(currentBond.type || '');
    const ageGate = AgePolicy.relationshipGate(store, a, b);
    if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
    if (store.isBlocked(a, b) || store.isBlocked(b, a)) return { err: '该用户暂时不可操作' };
    if (operation === 'accept') {
      if (kind === 'cp' && (activeBondFor(a, 'cp') || activeBondFor(b, 'cp'))) return { err: '每人只能有一段CP关系' };
      nextBond = { ...cloneValue(currentBond), status: 'active', acceptedAt: Number(at), expiresAt: Number(at) + 30 * 86400000 };
    }
  }
  const bonds = P().bonds && typeof P().bonds === 'object' ? P().bonds : {};
  return {
    ok: true, action: operation, type: kind, actorUid: a, targetUid: b, targetPublicId: PublicId.publicIdOf(store, b),
    requestKey: key, bondKey, expectedBondsDigest: crypto.createHash('sha256')
      .update(JSON.stringify(cloneValue(bonds) || {})).digest('hex'),
    expectedBond: cloneValue(currentBond || null), nextBond: cloneValue(nextBond), at: Number(at),
  };
}

async function relationshipActionRemote(actor, target, action, type, requestKey) {
  const plan = relationshipActionPlan(actor, target, action, type, requestKey, Date.now());
  if (!plan.ok) return plan;
  const result = await persistence.atomicRelationshipAction({
    uid: plan.actorUid, publicId: PublicId.publicIdOf(store, plan.actorUid), targetUid: plan.targetUid,
    targetPublicId: plan.targetPublicId, action: plan.action, type: plan.type, requestKey: plan.requestKey,
    bondKey: plan.bondKey, expectedBondsDigest: plan.expectedBondsDigest, expectedBond: plan.expectedBond,
    nextBond: plan.nextBond, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '关系操作失败' };
  ensureStores();
  if (result.bond) P().bonds[plan.bondKey] = cloneValue(result.bond);
  else delete P().bonds[plan.bondKey];
  store.saveSoon();
  return { ...result, type: plan.type, publicId: plan.targetPublicId, view: relationshipView(actor, target) };
}

function relationshipAccept(target, requester) {
  const a = String(target || ''), b = String(requester || ''), k = key2(a, b);
  const bond = bondOf(a, b);
  if (!bond || bond.status !== 'pending' || bond.target !== a || bond.requester !== b)
    return { err: '没有收到这段关系邀请' };
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (store.isBlocked(a, b) || store.isBlocked(b, a)) return { err: '该用户暂时不可操作' };
  if (bond.type === 'cp' && (activeBondFor(a, 'cp') || activeBondFor(b, 'cp'))) return { err: '每人只能有一段CP关系' };
  bond.status = 'active'; bond.acceptedAt = Date.now(); bond.expiresAt = Date.now() + 30 * 86400000;
  store.saveSoon();
  return { ok: true, view: relationshipView(a, b) };
}
function relationshipReject(target, requester) {
  const a = String(target || ''), b = String(requester || ''), k = key2(a, b);
  const bond = bondOf(a, b);
  if (!bond || bond.status !== 'pending' || bond.target !== a || bond.requester !== b) return { err: '没有收到这段关系邀请' };
  delete P().bonds[k];
  store.saveSoon();
  return { ok: true, view: relationshipView(a, b) };
}
function ringCatalogView() {
  return { shop: ringShopCatalog().map(x => ({ ...x })), special: Object.entries(SPECIAL_RING_RULES).map(([giftId, x]) => ({
    giftId, giftName: x.giftName, name: x.name, grade: x.grade, pity: x.pity,
  })), grades: RING_GRADES.map(x => ({ grade: x, name: RING_GRADE_NAMES[x] })), upgradeCost: RING_UPGRADE_COST.slice() };
}
function nextRingId(uid) { return 'ring_' + String(uid).slice(-8) + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex'); }
function ringBuy(uid, skuId, requestKey) {
  const ageGate = AgePolicy.relationshipGate(store, uid, '');
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const sku = ringShopCatalog().find(x => x.skuId === String(skuId));
  if (!sku) return { err: '戒指商品不存在' };
  const key = String(requestKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的购买请求号重试' };
  const result = Gift.localWalletAction(uid, sku.price, 'ring_buy', key, sku.skuId, platform => {
    const ring = { id: nextRingId(uid), name: sku.name, grade: sku.grade, level: 0,
      source: 'shop', owner: String(uid), boundTo: '', fragments: 0,
      expiresAt: Date.now() + sku.durationDays * 86400000, createdAt: Date.now() };
    inventoryOf(uid, platform).items.push(ring);
    return { ring };
  });
  if (!result || !result.ok) return { err: result && result.err || '戒指购买失败' };
  return { ok: true, duplicate: !!result.duplicate, ring: ringView(result.ring), wallet: Gift.view(uid) };
}

async function ringBuyRemote(uid, skuId, requestKey) {
  const ageGate = AgePolicy.relationshipGate(store, uid, '');
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const sku = ringShopCatalog().find(x => x.skuId === String(skuId));
  if (!sku) return { err: '戒指商品不存在' };
  const key = String(requestKey || '').trim();
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的购买请求号重试' };
  const result = await persistence.atomicRingBuy({
    uid: String(uid), publicId: PublicId.publicIdOf(store, uid), requestKey: key,
    skuId: sku.skuId, name: sku.name, grade: sku.grade, price: sku.price,
    durationDays: sku.durationDays, expiresAt: Date.now() + sku.durationDays * 86400000,
  });
  if (!result || !result.ok) return result || { err: '戒指购买失败' };
  const inv = inventoryOf(uid);
  let ring = inv.items.find(item => item && item.id === result.ring.id);
  if (!ring) { inv.items.push(result.ring); ring = result.ring; }
  if (typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(uid, result.wallet);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, ring: ringView(ring), wallet: Gift.view(uid) };
}

async function ringBindRemote(uid, ringId, partner, requestKey) {
  const a = String(uid || ''), b = String(partner || ''), key = String(requestKey || '').trim();
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的绑定请求号重试' };
  const result = await persistence.atomicRingBind({
    uid: a, publicId: PublicId.publicIdOf(store, a), partnerUid: b,
    ringId: String(ringId || ''), requestKey: key,
  });
  if (!result || !result.ok) return result || { err: '戒指绑定失败' };
  const inv = inventoryOf(a);
  let ring = inv.items.find(item => item && item.id === result.ring.id);
  if (!ring) { inv.items.push(result.ring); ring = result.ring; }
  else Object.assign(ring, result.ring);
  const relationKey = key2(a, b);
  if (result.bond) P().bonds[relationKey] = result.bond;
  profile(a).assets.ring = String(ring.name || '关系戒指');
  profile(b).assets.ring = String(ring.name || '关系戒指');
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, view: relationshipView(a, b) };
}

async function ringUpgradeRemote(uid, ringId, partner, requestKey) {
  const a = String(uid || ''), b = String(partner || ''), key = String(requestKey || '').trim();
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的升级请求号重试' };
  const result = await persistence.atomicRingUpgrade({
    uid: a, publicId: PublicId.publicIdOf(store, a), partnerUid: b,
    ringId: String(ringId || ''), requestKey: key,
  });
  if (!result || !result.ok) return result || { err: '戒指升级失败' };
  const inv = inventoryOf(a);
  let ring = inv.items.find(item => item && item.id === result.ring.id);
  if (!ring) { inv.items.push(result.ring); ring = result.ring; }
  else Object.assign(ring, result.ring);
  inv.fragments = Math.max(0, Number(result.fragments) || 0);
  const relationKey = key2(a, b);
  if (result.bond) P().bonds[relationKey] = result.bond;
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, ring: ringView(ring),
    fragments: inv.fragments, view: relationshipView(a, b) };
}
function ringBind(uid, ringId, partner) {
  const a = String(uid || ''), b = String(partner || ''), k = key2(a, b);
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const bond = bondOf(a, b);
  if (!bond || bond.status !== 'active' || (bond.expiresAt && bond.expiresAt <= Date.now())) return { err: '需要先拥有有效关系' };
  const ring = ringOf(a, ringId);
  if (!ring) return { err: '戒指不在你的库存中' };
  if (Number(ring.expiresAt) <= Date.now()) return { err: '这枚戒指已过期' };
  if (ring.boundTo && ring.boundTo !== k) return { err: '一枚戒指只能绑定一段关系' };
  if (bond.ringId && !activeRingForBond(bond)) { bond.ringId = ''; bond.ringOwner = ''; }
  if (bond.ringId && bond.ringId !== ring.id) return { err: '这段关系已经展示另一枚戒指' };
  ring.boundTo = k; bond.ringId = ring.id; bond.ringOwner = a;
  profile(a).assets.ring = ring.name;
  profile(b).assets.ring = ring.name;
  store.saveSoon();
  return { ok: true, view: relationshipView(a, b) };
}
function ringUpgrade(uid, ringId, partner) {
  const a = String(uid || ''), b = String(partner || ''), k = key2(a, b);
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const ring = ringOf(a, ringId);
  if (!ring) return { err: '戒指不在你的库存中' };
  if (ring.boundTo !== k) return { err: '只能升级已绑定这段关系的戒指' };
  const idx = Math.max(0, RING_GRADES.indexOf(ring.grade));
  if (idx >= RING_GRADES.length - 1) return { err: '戒指已经达到最高级' };
  const inv = inventoryOf(a), cost = RING_UPGRADE_COST[idx];
  if ((Number(inv.fragments) || 0) < cost) return { err: `碎片不足，还需要${cost}枚` };
  inv.fragments -= cost; ring.grade = RING_GRADES[idx + 1]; ring.level = idx + 1;
  store.saveSoon();
  return { ok: true, ring: ringView(ring), fragments: inv.fragments, view: relationshipView(a, b) };
}
function ringInventoryView(uid) {
  const inv = inventoryOf(uid);
  return { fragments: Number(inv.fragments) || 0,
    items: inv.items.map(r => ({ ...ringView(r), bound: !!r.boundTo })), catalog: ringCatalogView() };
}
/** 礼物事件驱动的特殊戒指：次数、概率、保底和碎片都在服务端推进。 */
function giftRingDrop(from, to, giftId, count) {
  const rule = SPECIAL_RING_RULES[String(giftId)];
  if (!rule || !from || !to || String(from) === String(to)) return null;
  const key = key2(from, to) + '|' + String(giftId);
  const rec = P().ringDrops[key] || (P().ringDrops[key] = { giftCount: 0, pity: 0, drops: 0 });
  const inv = inventoryOf(from), drops = [];
  const n = Math.max(0, Math.min(99, Math.trunc(Number(count) || 0)));
  for (let i = 0; i < n; i++) {
    rec.giftCount++; rec.pity++;
    const pity = rec.pity >= rule.pity;
    const hit = pity || crypto.randomInt(10000) < rule.chanceBps;
    if (hit) {
      const ring = { id: nextRingId(from), name: rule.name, grade: rule.grade, level: 0,
        source: 'gift', sourceGiftId: String(giftId), owner: String(from), boundTo: '', fragments: 0,
        expiresAt: Date.now() + rule.durationDays * 86400000, createdAt: Date.now() };
      inv.items.push(ring); rec.drops++; rec.pity = 0; drops.push(ringView(ring));
    }
    if (crypto.randomInt(10000) < rule.fragmentBps) inv.fragments++;
  }
  if (n) store.saveSoon();
  return { giftId: String(giftId), giftCount: rec.giftCount, pity: rec.pity, pityTarget: rule.pity,
    fragments: Number(inv.fragments) || 0, drops };
}
function roomStatOf(roomId, targetPlatform = null) {
  const platform = ensureStores(targetPlatform);
  const id = String(roomId || '');
  const r = platform.roomStats[id] || (platform.roomStats[id] = { likes: 0, users: {} });
  if (!r.users || typeof r.users !== 'object') r.users = {};
  if (!r.likeCounts || typeof r.likeCounts !== 'object') r.likeCounts = {};
  if (!r.giftCounts || typeof r.giftCounts !== 'object') r.giftCounts = {};
  if (!r.receivedCounts || typeof r.receivedCounts !== 'object') r.receivedCounts = {};
  if (!r.redPackets || typeof r.redPackets !== 'object') r.redPackets = {};
  if (!r.rewardRequests || typeof r.rewardRequests !== 'object') r.rewardRequests = {};
  if (!r.likeChest || typeof r.likeChest !== 'object') r.likeChest = null;
  if (!Array.isArray(r.activity)) r.activity = [];
  r.giftTotal = Number(r.giftTotal) || 0;
  return r;
}
function roomActivityUser(id, fallbackName) {
  const uid = String(id || '');
  if (!uid) return null;
  const p = store.getProfile(uid) || {};
  return {
    publicId: PublicId.publicIdOf(store, uid),
    name: String(p.name || fallbackName || '玩家').slice(0, 32),
  };
}
// 房间动态只保留展示所需的公开字段；绝不把内部 uid、钱包或订单号写入房间事件。
function roomActivityPush(roomId, type, data) {
  const id = String(roomId || '');
  if (!id) return null;
  const r = roomStatOf(id);
  const d = data || {};
  const actor = roomActivityUser(d.actor, d.actorName);
  const target = roomActivityUser(d.target, d.targetName);
  const event = {
    eventId: 'ra_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
    type: String(type || 'system').slice(0, 32),
    actorPublicId: actor ? actor.publicId : '',
    actorName: actor ? actor.name : '',
    targetPublicId: target ? target.publicId : '',
    targetName: target ? target.name : '',
    text: String(d.text || '').replace(/[\r\n]+/g, ' ').slice(0, 120),
    value: Number.isFinite(Number(d.value)) ? Math.max(0, Math.trunc(Number(d.value))) : 0,
    createdAt: Date.now(),
  };
  r.activity.unshift(event);
  r.activity = r.activity.slice(0, 60);
  store.saveSoon();
  return event;
}
function roomActivityView(roomId) {
  const r = roomStatOf(roomId);
  return (Array.isArray(r.activity) ? r.activity : []).slice(0, 30).map(e => ({
    eventId: String(e.eventId || ''), type: String(e.type || 'system'),
    actorPublicId: String(e.actorPublicId || ''), actorName: String(e.actorName || ''),
    targetPublicId: String(e.targetPublicId || ''), targetName: String(e.targetName || ''),
    text: String(e.text || '').slice(0, 120), value: Number(e.value) || 0,
    createdAt: Number(e.createdAt) || 0,
  }));
}
function roomLikeChestSummary(c) {
  if (!c || !c.id) return null;
  const participantCount = Object.keys(c.participants || {}).length;
  return { id: c.id, target: Number(c.target) || 0,
    progress: Math.min(Number(c.target) || 0, Number(c.progress) || 0),
    state: String(c.state || 'active'), participantCount, perUser: Number(c.perUser) || 0,
    rewardTotal: Number(c.rewardTotal) || 0, startedAt: Number(c.startedAt) || 0,
    expiresAt: Number(c.expiresAt) || 0 };
}
function roomLikeChestView(roomId) {
  const r = roomStatOf(roomId), c = r.likeChest, now = Date.now();
  if (!c || !c.id || Number(c.expiresAt) <= now) {
    if (c && Number(c.expiresAt) <= now) r.likeChest = null;
    return null;
  }
  return roomLikeChestSummary(c);
}
function roomLikeChestStart(roomId, uid, roomLevelValue) {
  const id = String(roomId || ''), user = String(uid || ''), r = roomStatOf(id);
  const lv = roomLevelValue == null ? roomLevelView(id).level : Number(roomLevelValue);
  if (!id || !user) return { err: '房间或用户无效' };
  if (!roomBenefits(lv).likeChest) return { err: '房间等级达到4级后才能发点赞宝箱' };
  if (roomLikeChestView(id)) return { err: '当前已有点赞宝箱，请先完成或等待结束' };
  const now = Date.now();
  if (Number(r.lastChestAt) && now - Number(r.lastChestAt) < 10 * 60 * 1000)
    return { err: '点赞宝箱每10分钟最多发起一次' };
  const target = Math.min(60, 20 + Math.max(0, lv - 4) * 5);
  r.lastChestAt = now;
  r.likeChest = { id: 'lc_' + now.toString(36) + '_' + crypto.randomInt(1000, 9999),
    roomId: id, target, progress: 0, participants: {}, claimed: {}, state: 'active',
    rewardTotal: 100, perUser: 0, startedAt: now, expiresAt: now + 10 * 60 * 1000, createdBy: user };
  store.saveSoon();
  return { ok: true, chest: roomLikeChestView(id) };
}

function roomLikeRequestKey(roomId, uid, rawRequest, at = Date.now()) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  const bucket = Math.floor(Number(at || Date.now()) / (5 * 60 * 1000));
  return 'rl_' + crypto.createHash('sha256')
    .update(`${String(roomId)}|${String(uid)}|${bucket}`).digest('hex').slice(0, 40);
}

function roomLikePlan(roomId, uid, requestKey, at = Date.now(), allowCooldownPlan = false) {
  const id = String(roomId || ''), user = String(uid || ''), key = String(requestKey || '');
  if (!id || !user || !key) return { err: '房间或用户无效' };
  const r = roomStatOf(id);
  const replayKey = `room_like:${key}`;
  const replay = r.rewardRequests && r.rewardRequests[replayKey];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const last = Number(r.users[user] || 0);
  if (!allowCooldownPlan && last > 0 && Number(at) - last < 5 * 60 * 1000) {
    return { err: '点赞太快了', cooldownMs: 5 * 60 * 1000 };
  }
  const expectedRoom = cloneValue(r), nextRoom = cloneValue(r);
  const expectedRoomLevel = cloneValue(roomLevel(id)), nextRoomLevel = cloneValue(roomLevel(id));
  nextRoom.users[user] = Number(at);
  nextRoom.likes = Math.min(999999999, (Number(nextRoom.likes) || 0) + 1);
  nextRoom.likeCounts[user] = Math.min(999999999, (Number(nextRoom.likeCounts[user]) || 0) + 1);
  const c = nextRoom.likeChest;
  if (c && Number(c.expiresAt) > Number(at) && c.state === 'active') {
    c.progress = Math.min(Number(c.target) || 0, (Number(c.progress) || 0) + 1);
    c.participants[user] = (Number(c.participants[user]) || 0) + 1;
    if (c.progress >= c.target) {
      c.state = 'ready';
      const count = Math.max(1, Object.keys(c.participants).length);
      c.perUser = Math.max(1, Math.floor(Number(c.rewardTotal) / count));
    }
  }
  const beforeLevel = Number(nextRoomLevel.level) || 0;
  nextRoomLevel.exp = Math.min(999999999999, (Number(nextRoomLevel.exp) || 0) + 1);
  nextRoomLevel.level = levelOf(ROOM_LEVELS, nextRoomLevel.exp);
  const response = {
    ok: true, roomId: id, likes: nextRoom.likes,
    room: { exp: nextRoomLevel.exp, level: nextRoomLevel.level, next: nextOf(ROOM_LEVELS, nextRoomLevel.exp) },
    levelUp: nextRoomLevel.level > beforeLevel, requestId: key,
  };
  if (!nextRoom.rewardRequests || typeof nextRoom.rewardRequests !== 'object') nextRoom.rewardRequests = {};
  nextRoom.rewardRequests[replayKey] = cloneValue(response);
  const requestKeys = Object.keys(nextRoom.rewardRequests);
  if (requestKeys.length > 300) requestKeys.slice(0, requestKeys.length - 300)
    .forEach(item => delete nextRoom.rewardRequests[item]);
  return { ok: true, expectedRoom, nextRoom, expectedRoomLevel, nextRoomLevel, response, key };
}

async function roomLikeRemote(roomId, uid, publicId, rawRequest) {
  const id = String(roomId || ''), user = String(uid || ''), at = Date.now();
  const raw = String(rawRequest || '').trim();
  const key = roomLikeRequestKey(id, user, raw, at);
  const plan = roomLikePlan(id, user, key, at, !!raw);
  if (!plan || !plan.ok) return plan || { err: '点赞失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  const result = await persistence.atomicRoomLike({
    uid: user, publicId: String(publicId || PublicId.publicIdOf(store, user)), roomId: id,
    requestKey: key, expectedRoom: plan.expectedRoom, nextRoom: plan.nextRoom,
    expectedRoomLevel: plan.expectedRoomLevel, nextRoomLevel: plan.nextRoomLevel,
    response: plan.response, at,
  });
  if (!result || !result.ok) return result || { err: '点赞失败' };
  P().roomStats[id] = cloneValue(result.roomStats || plan.nextRoom);
  P().roomLevels[id] = cloneValue(result.roomLevel || plan.nextRoomLevel);
  store.saveSoon();
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  return { ...base, duplicate: !!result.duplicate, room: roomLevelView(id), chest: roomLikeChestView(id) };
}

function roomLike(roomId, uid) {
  const id = String(roomId || ''), user = String(uid || '');
  if (!id || !user) return { err: '房间或用户无效' };
  const now = Date.now();
  const localKey = `local_like_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const plan = roomLikePlan(id, user, localKey, now);
  if (!plan || !plan.ok) return plan || { err: '点赞失败' };
  P().roomStats[id] = plan.nextRoom;
  P().roomLevels[id] = plan.nextRoomLevel;
  const roomProgress = { levelUp: !!plan.response.levelUp };
  touchActivity(user, 1); missionTick(user, 'like3', 1); missionTick(user, 'roomLike5', 1);
  if (persistence.remoteAuthoritative !== true) familyTaskTick(user, 'like', 1);
  store.saveSoon();
  return { ...plan.response, room: roomLevelView(id),
    levelUp: !!(roomProgress && roomProgress.levelUp), chest: roomLikeChestView(id) };
}
function roomLikeView(roomId) {
  const r = roomStatOf(roomId);
  return { likes: Number(r.likes) || 0, nextLikeAt: 0, chest: roomLikeChestView(roomId) };
}
function creditExpirableDraft(platform, wallet, uid, amount, kind, reference, meta = {}) {
  const value = Math.trunc(Number(amount));
  const ref = String(reference || '').trim(), type = String(kind || '').trim();
  if (!Number.isInteger(value) || value < 1 || value > 1000000
      || !/^[a-z][a-z0-9_]{1,40}$/.test(type) || !ref) return { err: '限时奖励账本参数无效' };
  platform.walletLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
  if (platform.walletLedger.some(row => row && row.uid === uid
      && row.bucket === 'expirable' && row.reference === ref)) return { err: '奖励账本引用冲突，请联系客服核查' };
  wallet.expirable = (Number(wallet.expirable) || 0) + value;
  if (!wallet.expireAt || Number(wallet.expireAt) <= Date.now()) wallet.expireAt = Date.now() + Gift.EXPIRE_MS;
  platform.walletLedger.push({ ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid,
    bucket: 'expirable', delta: value, reference: ref, kind: type,
    counterpartUid: '', meta: cloneValue(meta) || {}, at: Date.now() });
  if (platform.walletLedger.length > 20000) platform.walletLedger.splice(0, platform.walletLedger.length - 20000);
  return { expirable: wallet.expirable, expireAt: wallet.expireAt };
}
function roomLikeChestClaim(roomId, uid, requestId) {
  const id = String(roomId || ''), user = String(uid || ''), raw = String(requestId || '').trim();
  if (!id || !user) return { err: '房间或用户无效' };
  if (raw && !/^[A-Za-z0-9_-]{8,96}$/.test(raw)) return { err: '点赞宝箱请求号无效，请重试' };
  const current = roomStatOf(id), chestId = current.likeChest && current.likeChest.id || '';
  const key = raw || roomLikeChestRequestKey(id, user, chestId);
  const result = Gift.localWalletAction(user, 0, 'room_like_chest_claim', key,
    id + ':' + chestId, (platform, wallet) => {
      const r = roomStatOf(id, platform), c = r.likeChest;
      if (!c || Number(c.expiresAt) <= Date.now()) return { err: '点赞宝箱不存在或已过期' };
      if (c.state !== 'ready' || Number(c.progress) < Number(c.target)) return { err: '点赞宝箱还未集满' };
      if (!c.participants || !c.participants[user]) return { err: '你需要先为这个宝箱贡献点赞' };
      if (c.claimed && c.claimed[user]) return { err: '你已经领取过这个宝箱了' };
      if (!c.claimed || typeof c.claimed !== 'object') c.claimed = {};
      c.claimed[user] = Date.now();
      const amount = Math.max(1, Number(c.perUser) || Math.floor(Number(c.rewardTotal)
        / Math.max(1, Object.keys(c.participants).length)));
      const reference = ['room_like_chest', id, user, key, 'expirable'].join(':');
      const grant = creditExpirableDraft(platform, wallet, user, amount,
        'room_like_chest_claim', reference, { roomId: id, chestId: String(c.id || ''), amount });
      if (grant.err) return grant;
      return { amount, chest: roomLikeChestSummary(c) };
    });
  if (!result || !result.ok) return { err: result && result.err || '点赞宝箱领取失败' };
  return { ok: true, duplicate: !!result.duplicate, amount: Number(result.amount) || 0,
    expirable: Number(result.wallet && result.wallet.expirable) || 0,
    expireAt: Number(result.wallet && result.wallet.expireAt) || 0, chest: roomLikeChestView(id) };
}

function roomLikeChestRequestKey(roomId, uid, chestId) {
  return 'lc_' + crypto.createHash('sha256')
    .update(`${String(roomId)}|${String(uid)}|${String(chestId)}`).digest('hex').slice(0, 40);
}

function roomLikeChestPlan(roomId, uid, requestKey, at = Date.now()) {
  const id = String(roomId || ''), user = String(uid || ''), r = roomStatOf(id);
  const replay = requestKey && r.rewardRequests && r.rewardRequests[requestKey];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const c = r.likeChest;
  if (!c || Number(c.expiresAt) <= at) return { err: '点赞宝箱不存在或已过期' };
  if (c.state !== 'ready' || Number(c.progress) < Number(c.target)) return { err: '点赞宝箱还未集满' };
  if (!c.participants || !c.participants[user]) return { err: '你需要先为这个宝箱贡献点赞' };
  if (c.claimed && c.claimed[user]) return { err: '你已经领取过这个宝箱了' };
  const expectedChest = cloneValue(c), nextChest = cloneValue(c);
  if (!nextChest.claimed || typeof nextChest.claimed !== 'object') nextChest.claimed = {};
  nextChest.claimed[user] = at;
  const amount = Math.max(1, Number(c.perUser) || Math.floor(Number(c.rewardTotal) / Math.max(1, Object.keys(c.participants).length)));
  const chest = { id: nextChest.id, target: nextChest.target, progress: Math.min(nextChest.target, nextChest.progress || 0),
    state: nextChest.state, participantCount: Object.keys(nextChest.participants || {}).length,
    perUser: nextChest.perUser || 0, rewardTotal: nextChest.rewardTotal,
    startedAt: nextChest.startedAt, expiresAt: nextChest.expiresAt };
  return { ok: true, expectedChest, nextChest, amount,
    response: { ok: true, amount, chest, requestId: String(requestKey || '') } };
}

async function roomLikeChestClaimRemote(roomId, uid, requestId) {
  const id = String(roomId || ''), user = String(uid || ''), r = roomStatOf(id), c = r.likeChest;
  const key = String(requestId || '').trim() || roomLikeChestRequestKey(id, user, c && c.id);
  const plan = roomLikeChestPlan(id, user, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '点赞宝箱领取失败' };
  if (plan.replay) return { ...plan.response, duplicate: true, chest: roomLikeChestView(id) };
  const result = await persistence.atomicRoomLikeChestClaim({
    uid: user, publicId: PublicId.publicIdOf(store, user), roomId: id, requestKey: key,
    expectedChest: plan.expectedChest, nextChest: plan.nextChest, amount: plan.amount,
    response: plan.response, at: Date.now(),
  });
  if (!result || !result.ok) return result || { err: '点赞宝箱领取失败' };
  const roomState = P().roomStats[id] || (P().roomStats[id] = {});
  roomState.likeChest = cloneValue(result.roomChest || plan.nextChest);
  if (!roomState.rewardRequests || typeof roomState.rewardRequests !== 'object') roomState.rewardRequests = {};
  if (result.responsePayload) roomState.rewardRequests[key] = cloneValue(result.responsePayload);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(user, result.wallet);
  syncWalletProjection(user, result.wallet, { persist: false });
  store.saveSoon();
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  const wallet = result.wallet || Gift.view(user);
  return { ...base, duplicate: !!result.duplicate, expirable: wallet.expirable,
    expireAt: wallet.expireAt, chest: roomLikeChestView(id) };
}
function roomUserView(id, score) {
  const p = store.getProfile(id) || {};
  return { publicId: PublicId.publicIdOf(store, id), name: p.name || '玩家',
    avatar: p.avatar || '', score: Number(score) || 0 };
}
function roomStatsView(roomId, memberIds) {
  const r = roomStatOf(roomId);
  const ids = Array.isArray(memberIds) ? memberIds.map(String) : [];
  const top = (obj) => Object.entries(obj || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 5).map(([id, score]) => roomUserView(id, score));
  const vipUsers = ids.filter(id => !!profile(id).noble).map(id => roomUserView(id, 1));
  return { roomId: String(roomId), likes: Number(r.likes) || 0,
    roomLevel: roomLevelView(roomId), giftTotal: Number(r.giftTotal) || 0,
    topLikers: top(r.likeCounts), topGifters: top(r.giftCounts),
    vipCount: vipUsers.length, vipUsers, likeChest: roomLikeChestView(roomId),
    activity: roomActivityView(roomId) };
}
function roomGiftEvent(roomId, from, to, cost, giftId) {
  if (!roomId || !from || !(cost > 0)) return null;
  const r = roomStatOf(roomId);
  r.giftTotal = Math.min(999999999999, r.giftTotal + Math.trunc(cost));
  r.giftCounts[String(from)] = Math.min(999999999999, (Number(r.giftCounts[String(from)]) || 0) + Math.trunc(cost));
  if (to) r.receivedCounts[String(to)] = Math.min(999999999999, (Number(r.receivedCounts[String(to)]) || 0) + Math.trunc(cost));
  const lv = roomLevelView(roomId);
  if (String(giftId) !== 'rocket' || !lv.benefits.canRocket) {
    store.saveSoon();
    return { roomId: String(roomId), blocked: String(giftId) === 'rocket' && !lv.benefits.canRocket };
  }
  const id = 'rp_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex');
  const amount = Math.max(20, Math.min(500, Math.floor(Math.max(999, Number(cost)) * 0.05)));
  const packet = { id, roomId: String(roomId), total: amount, remaining: amount,
    openedCount: 0, maxRecipients: Math.min(20, Math.max(5, Math.floor(amount / 10))),
    createdBy: String(from), expiresAt: Date.now() + 60 * 1000 };
  r.redPackets[id] = { ...packet, opened: {} };
  store.saveSoon();
  return { roomId: String(roomId), packet: redPacketView(packet), rocket: true };
}
function redPacketView(p) {
  return { id: p.id, roomId: p.roomId, total: p.total, remaining: p.remaining,
    openedCount: p.openedCount, maxRecipients: p.maxRecipients, expiresAt: p.expiresAt };
}
function roomRedPacketsView(roomId) {
  const r = roomStatOf(roomId), now = Date.now(), out = [];
  for (const [id, p] of Object.entries(r.redPackets)) {
    if (!p || p.expiresAt <= now || p.remaining <= 0 || p.openedCount >= p.maxRecipients) {
      if (p && p.expiresAt <= now) delete r.redPackets[id];
      continue;
    }
    out.push(redPacketView(p));
  }
  return out;
}
function redPacketOpen(uid, packetId, roomId, requestId) {
  const id = String(roomId || ''), user = String(uid || ''), packetIdValue = String(packetId || ''), raw = String(requestId || '').trim();
  if (!id || !user || !packetIdValue) return { err: '红包或用户无效' };
  if (raw && !/^[A-Za-z0-9_-]{8,96}$/.test(raw)) return { err: '红包请求号无效，请重试' };
  const key = raw || redPacketRequestKey(id, user, packetIdValue);
  const result = Gift.localWalletAction(user, 0, 'room_red_packet_open', key,
    id + ':' + packetIdValue, (platform, wallet) => {
      const r = roomStatOf(id, platform), p = r.redPackets[packetIdValue];
      if (!p || String(p.roomId) !== id) return { err: '红包不存在或已过期' };
      const now = Date.now();
      if (Number(p.expiresAt) <= now || Number(p.remaining) <= 0
          || Number(p.openedCount) >= Number(p.maxRecipients)) return { err: '红包已结束' };
      if (p.opened && p.opened[user]) return { err: '你已经抢过这个红包了' };
      const slots = Math.max(1, Number(p.maxRecipients) - Number(p.openedCount));
      const amount = slots === 1 ? Number(p.remaining)
        : Math.max(1, Math.min(Number(p.remaining), Math.ceil(Number(p.remaining) / slots)));
      if (!p.opened || typeof p.opened !== 'object') p.opened = {};
      p.opened[user] = amount; p.openedCount = Number(p.openedCount) + 1;
      p.remaining = Number(p.remaining) - amount;
      const reference = ['room_red_packet', id, packetIdValue, user, key, 'expirable'].join(':');
      const grant = creditExpirableDraft(platform, wallet, user, amount,
        'room_red_packet_open', reference, { roomId: id, packetId: packetIdValue, amount });
      if (grant.err) return grant;
      return { amount, packet: redPacketView(p) };
    });
  if (!result || !result.ok) return { err: result && result.err || '红包领取失败' };
  const packet = roomStatOf(id).redPackets[packetIdValue];
  return { ok: true, duplicate: !!result.duplicate, amount: Number(result.amount) || 0,
    expirable: Number(result.wallet && result.wallet.expirable) || 0,
    expireAt: Number(result.wallet && result.wallet.expireAt) || 0,
    packet: packet ? redPacketView(packet) : result.packet };
}

function redPacketRequestKey(roomId, uid, packetId) {
  return 'rp_' + crypto.createHash('sha256')
    .update(`${String(roomId)}|${String(uid)}|${String(packetId)}`).digest('hex').slice(0, 40);
}

function redPacketPlan(roomId, uid, packetId, requestKey, at = Date.now()) {
  const id = String(roomId || ''), user = String(uid || ''), packet = String(packetId || '');
  const r = roomStatOf(id);
  const replay = requestKey && r.rewardRequests && r.rewardRequests[requestKey];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const p = r.redPackets[packet];
  if (!p || String(p.roomId) !== id) return { err: '红包不存在或已过期' };
  if (Number(p.expiresAt) <= at || Number(p.remaining) <= 0 || Number(p.openedCount) >= Number(p.maxRecipients)) {
    return { err: '红包已结束' };
  }
  if (p.opened && p.opened[user]) return { err: '你已经抢过这个红包了' };
  const slots = Math.max(1, Number(p.maxRecipients) - Number(p.openedCount));
  const amount = slots === 1 ? Number(p.remaining)
    : Math.max(1, Math.min(Number(p.remaining), Math.ceil(Number(p.remaining) / slots)));
  const expectedPacket = cloneValue(p), nextPacket = cloneValue(p);
  if (!nextPacket.opened || typeof nextPacket.opened !== 'object') nextPacket.opened = {};
  nextPacket.opened[user] = amount;
  nextPacket.openedCount = Number(nextPacket.openedCount) + 1;
  nextPacket.remaining = Number(nextPacket.remaining) - amount;
  return { ok: true, expectedPacket, nextPacket, amount,
    response: { ok: true, amount, requestId: String(requestKey || '') } };
}

async function redPacketOpenRemote(roomId, uid, packetId, requestId) {
  const id = String(roomId || ''), user = String(uid || ''), packet = String(packetId || '');
  const r = roomStatOf(id), key = String(requestId || '').trim() || redPacketRequestKey(id, user, packet);
  const plan = redPacketPlan(id, user, packet, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '红包领取失败' };
  if (plan.replay) return { ...plan.response, duplicate: true, packet: redPacketView(r.redPackets[packet]) };
  const result = await persistence.atomicRedPacketOpen({
    uid: user, publicId: PublicId.publicIdOf(store, user), roomId: id, packetId: packet,
    requestKey: key, expectedPacket: plan.expectedPacket, nextPacket: plan.nextPacket,
    amount: plan.amount, response: plan.response, at: Date.now(),
  });
  if (!result || !result.ok) return result || { err: '红包领取失败' };
  const roomState = P().roomStats[id] || (P().roomStats[id] = {});
  if (!roomState.redPackets || typeof roomState.redPackets !== 'object') roomState.redPackets = {};
  roomState.redPackets[packet] = cloneValue(result.packet || plan.nextPacket);
  if (!roomState.rewardRequests || typeof roomState.rewardRequests !== 'object') roomState.rewardRequests = {};
  if (result.responsePayload) roomState.rewardRequests[key] = cloneValue(result.responsePayload);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(user, result.wallet);
  syncWalletProjection(user, result.wallet, { persist: false });
  store.saveSoon();
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  const wallet = result.wallet || Gift.view(user);
  return { ...base, duplicate: !!result.duplicate, expirable: wallet.expirable,
    expireAt: wallet.expireAt, packet: redPacketView(roomState.redPackets[packet]) };
}
function relationshipLinks(seats) {
  const links = [];
  if (!Array.isArray(seats)) return links;
  for (let i = 0; i + 1 < seats.length; i++) {
    const a = seats[i], b = seats[i + 1];
    if (!a || !b) continue;
    const rv = relationshipView(a, b);
    if (!rv.bond || !rv.bond.ring) continue;
    links.push({ fromSeat: i + 1, toSeat: i + 2, type: rv.bond.type, typeName: rv.bond.typeName,
      ring: rv.bond.ring });
  }
  return links;
}

// ---------------------------------------------------------------- 婚礼计划（由已确认 CP 派生，不直接创建虚假婚姻状态）
function weddingOfBond(a, b) {
  const k = key2(a, b);
  return Object.values(P().weddings).find(x => x && x.bondKey === k && x.status !== 'cancelled') || null;
}
function weddingView(w) {
  if (!w) return null;
  const publicOf = uid => PublicId.publicIdOf(store, uid);
  return { id: w.id, status: w.status, pair: w.pair.map(publicOf), createdAt: w.createdAt,
    ceremonyRoomId: w.ceremonyRoomId || '', startedAt: w.startedAt || 0,
    roles: Object.fromEntries(Object.entries(w.roles || {}).map(([role, uid]) => [role, publicOf(uid)])),
    invites: Object.values(w.invites || {}).map(x => ({ publicId: publicOf(x.uid), role: x.role, status: x.status })) };
}
function weddingCreate(uid, partner) {
  const a = String(uid || ''), b = String(partner || ''), bond = bondOf(a, b);
  if (!bond || bond.status !== 'active' || bond.type !== 'cp' || (bond.expiresAt && bond.expiresAt <= Date.now()))
    return { err: '只有有效CP关系可以筹备婚礼' };
  if (weddingOfBond(a, b)) return { err: '这段CP已经有婚礼计划' };
  const id = 'wed_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex');
  const w = { id, bondKey: key2(a, b), pair: [a, b], status: 'planning', createdAt: Date.now(),
    ceremonyRoomId: '', startedAt: 0, roles: {}, invites: {} };
  P().weddings[id] = w; store.saveSoon();
  store.notify(b, 'wedding_created', { weddingId: id, fromPublicId: PublicId.publicIdOf(store, a), at: Date.now() });
  return { ok: true, wedding: weddingView(w) };
}

function weddingActionKey(actor, action, weddingId, requestKey) {
  const provided = String(requestKey || '').trim();
  if (provided) return provided;
  return 'wed_' + crypto.createHash('sha256')
    .update(`${String(actor || '')}|${String(action || '')}|${String(weddingId || '')}`)
    .digest('hex').slice(0, 32);
}

/** 婚礼四步状态机的服务端计划，远端事务会在锁内重算并校验整个 weddings 摘要。 */
function weddingActionPlan(actor, action, input = {}, requestKey, at = Date.now()) {
  const a = String(actor || ''), operation = String(action || ''), source = input || {};
  let weddingId = String(source.weddingId || '');
  const key = weddingActionKey(a, operation, weddingId, requestKey);
  if (!a || !['create', 'invite', 'respond', 'start'].includes(operation)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(key)) return { err: '婚礼操作参数无效' };
  const weddings = P().weddings && typeof P().weddings === 'object' ? P().weddings : {};
  let current = weddingId ? weddings[weddingId] : null;
  let next = null;
  let targetUid = String(source.targetUid || '');
  let targetPublicId = String(source.targetPublicId || '');
  let role = String(source.role || '');
  let partnerUid = String(source.partnerUid || '');
  if (operation === 'create') {
    const bond = bondOf(a, partnerUid);
    if (!bond || bond.status !== 'active' || bond.type !== 'cp' || (bond.expiresAt && bond.expiresAt <= Date.now())) {
      return { err: '只有有效CP关系可以筹备婚礼' };
    }
    if (weddingOfBond(a, partnerUid)) return { err: '这段CP已经有婚礼计划' };
    const id = 'wed_' + Number(at).toString(36) + '_' + crypto.randomBytes(6).toString('hex');
    next = { id, bondKey: key2(a, partnerUid), pair: [a, partnerUid], status: 'planning', createdAt: Number(at),
      ceremonyRoomId: '', startedAt: 0, roles: {}, invites: {} };
    weddingId = id;
    targetUid = partnerUid;
    targetPublicId = PublicId.publicIdOf(store, partnerUid);
  } else {
    current = weddings[weddingId];
    if (!current || current.status !== 'planning') return { err: '婚礼计划不存在或已开始' };
    next = cloneValue(current);
    if (operation === 'invite') {
      if (!current.pair.includes(a) || !targetUid || current.pair.includes(targetUid)) return { err: '只有新人可以邀请婚礼角色' };
      if (store.isBlocked(a, targetUid) || store.isBlocked(targetUid, a)
          || !store.isFollowing(a, targetUid) || !store.isFollowing(targetUid, a)) {
        return { err: '只能邀请互相关注的好友参加婚礼' };
      }
      if (!['officiant', 'bridesmaid', 'groomsman'].includes(role)) return { err: '婚礼角色无效' };
      if (current.invites && current.invites[targetUid] && current.invites[targetUid].status !== 'rejected') {
        return { err: '这个好友已经有婚礼角色' };
      }
      const sameRole = Object.values(current.invites || {}).filter(x => x.role === role && x.status === 'accepted').length;
      const max = role === 'officiant' ? 1 : 2;
      if (sameRole >= max) return { err: '该角色名额已满' };
      next.invites = { ...(next.invites || {}) };
      next.invites[targetUid] = { uid: targetUid, role, invitedBy: a, status: 'pending', at: Number(at) };
      targetPublicId = targetPublicId || PublicId.publicIdOf(store, targetUid);
    } else if (operation === 'respond') {
      const invite = current.invites && current.invites[a];
      if (!invite) return { err: '没有找到婚礼请柬' };
      next.invites = { ...(next.invites || {}) };
      next.invites[a] = { ...invite, status: source.accept === false ? 'rejected' : 'accepted', respondedAt: Number(at) };
      targetUid = a;
      targetPublicId = PublicId.publicIdOf(store, a);
      role = invite.role;
    } else {
      if (!current.pair.includes(a)) return { err: '只有新人可以开始婚礼' };
      const officiant = Object.values(current.invites || {}).find(x => x.role === 'officiant' && x.status === 'accepted');
      if (!officiant) return { err: '请先确认主持人' };
      next.status = 'ceremony'; next.startedAt = Number(at); next.ceremonyRoomId = 'wroom_' + weddingId.slice(4);
    }
  }
  return {
    ok: true, action: operation, weddingId, actorUid: a, partnerUid, targetUid, targetPublicId, role,
    requestKey: key, expectedWeddingsDigest: crypto.createHash('sha256')
      .update(JSON.stringify(cloneValue(weddings) || {})).digest('hex'),
    expectedWedding: cloneValue(current || null), nextWedding: cloneValue(next), at: Number(at),
  };
}

async function weddingActionRemote(actor, action, input, requestKey) {
  const plan = weddingActionPlan(actor, action, input, requestKey, Date.now());
  if (!plan.ok) return plan;
  const result = await persistence.atomicWeddingAction(plan);
  if (!result || !result.ok) return result || { err: '婚礼操作失败' };
  ensureStores();
  if (result.wedding) P().weddings[plan.weddingId] = cloneValue(result.wedding);
  store.saveSoon();
  return { ...result, wedding: weddingView(P().weddings[plan.weddingId]) };
}

function weddingInvite(uid, weddingId, target, role) {
  const id = String(weddingId || ''), a = String(uid || ''), b = String(target || ''), r = String(role || '');
  const w = P().weddings[id];
  if (!w || w.status !== 'planning') return { err: '婚礼计划不存在或已开始' };
  if (!w.pair.includes(a) || !b || w.pair.includes(b)) return { err: '只有新人可以邀请婚礼角色' };
  if (store.isBlocked(a, b) || store.isBlocked(b, a)
      || !store.isFollowing(a, b) || !store.isFollowing(b, a)) {
    return { err: '只能邀请互相关注的好友参加婚礼' };
  }
  if (!['officiant', 'bridesmaid', 'groomsman'].includes(r)) return { err: '婚礼角色无效' };
  if (w.invites[b] && w.invites[b].status !== 'rejected') return { err: '这个好友已经有婚礼角色' };
  const sameRole = Object.values(w.invites).filter(x => x.role === r && x.status === 'accepted').length;
  const max = r === 'officiant' ? 1 : 2;
  if (sameRole >= max) return { err: '该角色名额已满' };
  w.invites[b] = { uid: b, role: r, invitedBy: a, status: 'pending', at: Date.now() };
  store.saveSoon();
  store.notify(b, 'wedding_invite', { weddingId: id, fromPublicId: PublicId.publicIdOf(store, a), role: r, at: Date.now() });
  return { ok: true, wedding: weddingView(w) };
}
function weddingRespond(uid, weddingId, accept) {
  const id = String(weddingId || ''), a = String(uid || ''), w = P().weddings[id];
  const invite = w && w.invites && w.invites[a];
  if (!w || w.status !== 'planning' || !invite) return { err: '没有找到婚礼请柬' };
  invite.status = accept === false ? 'rejected' : 'accepted'; invite.respondedAt = Date.now();
  store.saveSoon();
  for (const id2 of w.pair) store.notify(id2, 'wedding_response', {
    weddingId: id, userPublicId: PublicId.publicIdOf(store, a),
    accepted: invite.status === 'accepted', at: Date.now() });
  return { ok: true, wedding: weddingView(w) };
}
function weddingStart(uid, weddingId) {
  const id = String(weddingId || ''), a = String(uid || ''), w = P().weddings[id];
  if (!w || w.status !== 'planning') return { err: '婚礼计划不存在或已开始' };
  if (!w.pair.includes(a)) return { err: '只有新人可以开始婚礼' };
  const officiant = Object.values(w.invites || {}).find(x => x.role === 'officiant' && x.status === 'accepted');
  if (!officiant) return { err: '请先确认主持人' };
  w.status = 'ceremony'; w.startedAt = Date.now(); w.ceremonyRoomId = 'wroom_' + id.slice(4);
  const audience = new Set(w.pair);
  for (const invite of Object.values(w.invites || {})) {
    if (invite && invite.status === 'accepted') audience.add(invite.uid);
  }
  for (const target of audience) store.notify(target, 'wedding_ceremony_ready', {
    weddingId: id, ceremonyRoomId: w.ceremonyRoomId, at: w.startedAt,
  });
  store.saveSoon(); return { ok: true, wedding: weddingView(w) };
}
function weddingForUser(uid) {
  const id = String(uid);
  return Object.values(P().weddings).filter(x => x && x.status !== 'cancelled'
    && (x.pair.includes(id) || (x.invites && x.invites[id]))).map(weddingView);
}

// 公开资料只展示礼物图鉴的点亮状态和粗粒度档位，不把收礼账本精确下发。
// 精确次数、收礼价值和结算数据只留在服务端，用于榜单、风控和分成核算。
function publicGiftCount(value) {
  const n = Math.max(0, Math.trunc(Number(value) || 0));
  if (n <= 0) return { count: 0, countLabel: '未点亮' };
  if (n < 10) return { count: 1, countLabel: '已点亮' };
  if (n < 100) return { count: 10, countLabel: '10+' };
  if (n < 1000) return { count: 100, countLabel: '100+' };
  if (n < 10000) return { count: 1000, countLabel: '1000+' };
  return { count: 10000, countLabel: '10000+' };
}

/** 公开资料专用视图：等级可以展示，钱包/任务/签到/精确消费不下发。 */
function publicProfile(id) {
  const p = profile(id);
  const vip = levelOf(VIP_LEVELS, p.vipExp);
  const pop = levelOf(POP_LEVELS, p.popularity);
  const glory = levelOf(GLORY_LEVELS, p.gloryExp);
  const gifts = Gift.CATALOG.map(g => {
    const count = publicGiftCount(p.giftReceived[g.id]);
    return { id: g.id, name: g.name, emoji: g.emoji, price: g.price,
      lit: count.count > 0, ...count };
  });
  const relationships = publicBondList(id);
  const activeRing = relationships.find(x => x.ring && x.ring.active);
  const assets = { ...(p.assets || {}) };
  assets.ring = activeRing ? activeRing.ring.name : '单身尾戒';
  const badge = badgeView(p);
  return {
    publicId: PublicId.publicIdOf(store, id),
    vip: { level: vip, next: nextOf(VIP_LEVELS, p.vipExp), progress: progressOf(VIP_LEVELS, p.vipExp) },
    popularity: { level: pop, next: nextOf(POP_LEVELS, p.popularity), progress: progressOf(POP_LEVELS, p.popularity) },
    glory: { level: glory, next: nextOf(GLORY_LEVELS, p.gloryExp), progress: progressOf(GLORY_LEVELS, p.gloryExp) },
    badge,
    noble: nobleView(p),
    titles: Array.isArray(p.titles) ? p.titles.slice(0, 12) : [],
    wearing: { ...(p.wearing || {}) },
    assets,
    relationships,
    giftAlbum: gifts,
    giftLitCount: gifts.filter(g => g.lit).length,
    temporaryAssets: temporaryAssetsView(p),
    relationDays: 0,
  };
}

// ---------------------------------------------------------------- 双币兑换
function exchange(id, diamonds, requestKey, options = {}) {
  const n = Math.trunc(Number(diamonds));
  if (!Number.isInteger(n) || n < 1 || n > 100000) return { err: '兑换数量无效' };
  const key = String(requestKey || '').trim() || (options.requireRequestKey
    ? '' : 'internal_' + crypto.randomBytes(16).toString('hex'));
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的兑换请求号重试' };
  const result = Gift.localWalletAction(id, n, 'wallet_exchange', key, String(n * 100), (platform, wallet) => {
    const p = profile(id, platform);
    p.gold = (Number(p.gold) || 0) + n * 100;
    return { gold: p.gold, gained: n * 100 };
  }, { spendExpirable: false });
  if (!result || !result.ok) {
    const err = result && result.err || '兑换失败';
    return { err: err.startsWith('钻石不足') ? '钻石不足' : err };
  }
  return { ok: true, duplicate: !!result.duplicate, diamonds: result.wallet.diamonds,
    gold: Number(result.gold) || 0, gained: Number(result.gained) || n * 100 };
}

async function exchangeAsync(id, diamonds, requestKey) {
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicExchange !== 'function') {
    return exchange(id, diamonds, requestKey, { requireRequestKey: true });
  }
  const uid = String(id || ''), key = String(requestKey || '').trim();
  if (!uid) return { err: '用户身份无效' };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的兑换请求号重试' };
  const n = Math.trunc(Number(diamonds));
  if (!Number.isInteger(n) || n < 1 || n > 100000) return { err: '兑换数量无效' };
  const result = await persistence.atomicExchange({
    uid, publicId: PublicId.publicIdOf(store, uid), diamonds: n, requestKey: key,
  });
  if (!result || !result.ok) return result || { err: '兑换失败' };
  const p = profile(uid);
  p.gold = Math.max(Number(p.gold) || 0, Number(result.gold) || 0);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(uid, result.wallet);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, diamonds: Gift.view(uid).diamonds,
    gold: p.gold, gained: Number(result.gained) || n * 100 };
}

// ---------------------------------------------------------------- 亲密值
function intimacy(a, b) {
  if (!a || !b || String(a) === String(b)) return null;
  return P().relations[key2(a, b)] || null;
}
function addIntimacy(a, b, delta, reason) {
  if (!a || !b || String(a) === String(b) || !(delta > 0)) return null;
  const k = key2(a, b);
  let r = P().relations[k];
  if (!r) r = P().relations[k] = { a: String(a), b: String(b), score: 0, days: 0, last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
  let applied = Math.trunc(delta);
  // 同房时长是关系增长的自然来源，但必须有每日上限，避免反复进出房间刷亲密值。
  if (reason === 'room_time') {
    const d = dayKey();
    if (r.roomTimeDay !== d) { r.roomTimeDay = d; r.roomTimePoints = 0; }
    const roomCap = 12;
    applied = Math.max(0, Math.min(applied, roomCap - (Number(r.roomTimePoints) || 0)));
    r.roomTimePoints = (Number(r.roomTimePoints) || 0) + applied;
  }
  if (applied <= 0) return r;
  r.score += applied;
  // 同日只算一次「天数」，防刷
  const d = dayKey();
  if (r.last !== d) { r.days += 1; r.last = d; }
  if (reason === 'gift') r.giftSent += applied;
  store.saveSoon();
  return r;
}
function relationView(a, b) {
  const r = intimacy(a, b);
  const score = r ? r.score : 0;
  return {
    score, degree: levelOf(INTIMACY_DEGREE, score), degreeName: DEGREE_NAME[levelOf(INTIMACY_DEGREE, score)],
    next: nextOf(INTIMACY_DEGREE, score), days: r ? r.days : 0,
    canPropose: score >= INTIMACY_DEGREE[2], canCP: score >= INTIMACY_DEGREE[3],
  };
}
function signinRoom(a, b) {
  // 到对方个人房签到：每日一次
  const k = key2(a, b);
  let r = P().relations[k];
  if (!r) r = P().relations[k] = { a: String(a), b: String(b), score: 0, days: 0, last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
  const d = dayKey();
  if (r.signedIn === d) return { err: '今天已经签到过了' };
  r.signedIn = d;
  addIntimacy(a, b, 5, 'signin');
  return { ok: true, view: relationView(a, b) };
}

// ---------------------------------------------------------------- 房间等级
function roomLevel(roomId) {
  const k = String(roomId);
  let r = P().roomLevels[k];
  if (!r) r = P().roomLevels[k] = { exp: 0, level: 0 };
  return r;
}
function addRoomExp(roomId, exp) {
  if (!roomId || !(exp > 0)) return null;
  const r = roomLevel(roomId);
  const before = r.level;
  r.exp += Math.trunc(exp);
  r.level = levelOf(ROOM_LEVELS, r.exp);
  store.saveSoon();
  return { room: { exp: r.exp, level: r.level, next: nextOf(ROOM_LEVELS, r.exp) }, levelUp: r.level > before };
}
function roomLevelView(roomId) {
  const r = roomLevel(roomId);
  return { exp: r.exp, level: r.level, next: nextOf(ROOM_LEVELS, r.exp), benefits: roomBenefits(r.level) };
}
// 启动恢复用：订单已落盘但礼物后置事件可能尚未执行时，只补齐可证明缺失的房间贡献。
// 采用 max 而不是覆盖，保留点赞/历史事件等不在礼物订单里的经验来源；不接受客户端调用。
function reconcileRoomEconomy() {
  ensureStores();
  const aggregates = new Map();
  for (const order of Object.values(P().orders || {})) {
    const roomId = String(order && order.room_id || '').trim();
    const cost = Math.max(0, Math.trunc(Number(order && order.cost) || 0));
    if (!roomId || cost <= 0) continue;
    let row = aggregates.get(roomId);
    if (!row) row = { total: 0, sent: {}, received: {} }, aggregates.set(roomId, row);
    row.total = Math.min(999999999999, row.total + cost);
    const from = String(order.uid || '').trim();
    const to = String(order.to_uid || '').trim();
    if (from) row.sent[from] = Math.min(999999999999, (row.sent[from] || 0) + cost);
    if (to) row.received[to] = Math.min(999999999999, (row.received[to] || 0) + cost);
  }
  let repaired = 0;
  for (const [roomId, row] of aggregates) {
    const stats = roomStatOf(roomId);
    const level = roomLevel(roomId);
    let changed = false;
    if (Number(stats.giftTotal) < row.total) { stats.giftTotal = row.total; changed = true; }
    for (const [uid, value] of Object.entries(row.sent)) {
      if ((Number(stats.giftCounts[uid]) || 0) < value) { stats.giftCounts[uid] = value; changed = true; }
    }
    for (const [uid, value] of Object.entries(row.received)) {
      if ((Number(stats.receivedCounts[uid]) || 0) < value) { stats.receivedCounts[uid] = value; changed = true; }
    }
    const targetExp = Math.min(999999999999, (Number(stats.likes) || 0) + row.total);
    if (Number(level.exp) < targetExp) {
      level.exp = targetExp;
      level.level = Math.max(Number(level.level) || 0, levelOf(ROOM_LEVELS, targetExp));
      changed = true;
    }
    if (changed) repaired++;
  }
  if (repaired) store.saveSoon();
  return { ok: true, rooms: aggregates.size, repaired };
}
function roomBenefits(lv) {
  const n = Math.max(0, Math.min(9, Number(lv) || 0));
  return {
    customBackground: n >= 1, customProfile: n >= 1, customChatBubble: n >= 2,
    setAdmin: n >= 2, giftLock: n >= 3, canRocket: n >= 3, canRedPacket: n >= 3,
    likeChest: n >= 4, invisibleRank: n >= 4,
    adminLimit: [1, 1, 2, 3, 5, 8, 12, 16, 24, 32][n],
    vipLimit: [0, 2, 3, 5, 8, 12, 20, 30, 50, 80][n],
    displaySlots: [0, 0, 1, 2, 3, 5, 8, 12, 18, 24][n],
  };
}

// ---------------------------------------------------------------- 签到
function signDo(id, requestId) {
  return localDailyReward(id, 'sign', '', requestId);
}
function signReSign(id, targetStreak, requestId, options = {}) {
  const t = Math.trunc(Number(targetStreak));
  if (!Number.isInteger(t) || t < 1 || t > 30) return { err: '补签目标无效' };
  if (persistence.remoteAuthoritative === true) {
    if (typeof persistence.atomicDailyReward !== 'function') return { err: '当前服务未启用补签原子事务' };
    const key = String(requestId || '').trim();
    if (!/^[A-Za-z0-9:_-]{8,96}$/.test(key)) return { err: '请使用新的补签请求号重试' };
    return dailyRewardAsync(id, 'resign', t, key);
  }
  const key = String(requestId || '').trim() || (options.requireRequestKey
    ? '' : 'internal_' + crypto.randomBytes(16).toString('hex'));
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的补签请求号重试' };
  const result = Gift.localWalletAction(id, 0, 'sign_resign', key, String(t), platform => {
    const p = profile(id, platform);
    if (p.sign.cards < 1) return { err: '补签卡不足' };
    if (!Array.isArray(p.sign.reSigns)) p.sign.reSigns = [];
    if (p.sign.reSigns.includes(t)) return { err: '这个天数已经补签过了' };
    p.sign.reSigns.push(t);
    p.sign.cards -= 1;
    p.sign.streak = Math.max(Number(p.sign.streak) || 0, t);
    p.sign.total = (Number(p.sign.total) || 0) + 1;
    return { streak: p.sign.streak, cards: p.sign.cards, total: p.sign.total };
  });
  if (!result || !result.ok) return { err: result && result.err || '补签失败' };
  const response = { ok: true, duplicate: !!result.duplicate, ...result };
  delete response.wallet;
  return response;
}

// ---------------------------------------------------------------- 每日任务（事件驱动）
// 凶手同款：任务按钮直达行为，完成由服务端事件驱动，奖励进限时钻桶。
const DAILY_MISSIONS = [
  { id: 'like3',   name: '完成3次不同房间点赞', target: 3, reward: 35, action: 'goRoom' },
  { id: 'gift3',   name: '在房间送他人礼物3次', target: 3, reward: 35, action: 'goGift' },
  { id: 'chat3',   name: '与推荐用户互发消息',   target: 3, reward: 40, action: 'goChat' },
  { id: 'moment10',name: '给不同最新动态点赞',   target: 10, reward: 15, action: 'goMoment' },
  { id: 'sign1',   name: '完成今日签到',           target: 1, reward: 20, action: 'goGrowth' },
  { id: 'game1',   name: '完成1局小游戏',          target: 1, reward: 50, action: 'goRoom' },
  { id: 'companion5', name: '和伙伴在陪伴房停留5分钟', target: 1, reward: 25, action: 'goCompanion' },
];
function missionSeed(id) {
  const h = crypto.createHash('sha256').update(String(id) + '|' + taskDayKey()).digest();
  return h.readUInt32BE(0);
}
function missionCatalog(id, profileOverride) {
  const p = profileOverride || profile(id);
  const all = RANDOM_MISSIONS.slice();
  const seed = missionSeed(id);
  const picked = [];
  for (let i = 0; i < 2 && all.length; i++) {
    const at = (seed + i * 7919) % all.length;
    picked.push(all.splice(at, 1)[0]);
  }
  // 把当天选择持久化用于审计；内容仍由 uid+任务日决定，不能由客户端指定。
  p.mission.random = picked.map(x => x.id);
  return DAILY_MISSIONS.concat(picked);
}
function missionState(p) {
  if (p.mission.day !== taskDayKey()) p.mission = { day: taskDayKey(), done: {}, claimed: {}, random: [] };
  return p.mission;
}
function missionsView(id) {
  const p = profile(id);
  const state = missionState(p);
  return missionCatalog(id).map(m => ({
    ...m, progress: Math.min(m.target, p.mission.done[m.id] || 0),
    claimed: !!p.mission.claimed[m.id],
    done: (p.mission.done[m.id] || 0) >= m.target,
  }));
}
/** 事件推进任务：由 events.on 调用，客户端无法自报完成 */
function missionTick(id, key, n) {
  if (!id) return;
  const p = profile(id);
  const result = missionTickProfile(id, p, key, n);
  if (!result) return;
  store.saveSoon();
}
function missionTickProfile(id, p, key, n) {
  const state = missionState(p);
  const mission = missionCatalog(id, p).find(x => x.id === String(key));
  if (!mission) return;
  const delta = Math.max(0, Math.min(100, Math.floor(Number(n) || 1)));
  state.done[key] = Math.min(mission.target, (state.done[key] || 0) + delta);
  return { progress: state.done[key], target: mission.target };
}
function missionClaim(id, key, requestId) {
  return localDailyReward(id, 'mission', key, requestId);
}

function dailyRewardReplay(id, requestId) {
  const key = String(requestId || '').trim();
  if (!key) return null;
  const p = profile(id);
  const stored = p.dailyRewardRequests && p.dailyRewardRequests[key];
  return stored && typeof stored === 'object' ? cloneValue(stored) : null;
}

function planSign(id, requestId, at = Date.now()) {
  const replay = dailyRewardReplay(id, requestId);
  if (replay) return { ok: true, replay: true, response: replay };
  const expectedProfile = cloneValue(profile(id));
  const nextProfile = cloneValue(expectedProfile);
  const d = new Date(at + 8 * 3600 * 1000).toISOString().slice(0, 10);
  if (nextProfile.sign.last === d) return { err: '今天已经签到过了' };
  const yesterday = new Date(at - 86400000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
  nextProfile.sign.streak = (nextProfile.sign.last === yesterday) ? nextProfile.sign.streak + 1 : 1;
  nextProfile.sign.last = d;
  nextProfile.sign.total += 1;
  const dayIdx = Math.min(6, (nextProfile.sign.streak - 1) % 7);
  const reward = SIGN_REWARD[dayIdx] + (nextProfile.noble ? 20 : 0);
  const state = missionState(nextProfile);
  const mission = missionCatalog(id, nextProfile).find(x => x.id === 'sign1');
  if (mission) state.done.sign1 = Math.min(mission.target, (state.done.sign1 || 0) + 1);
  touchActivityProfile(nextProfile, 2);
  return { ok: true, expectedProfile, nextProfile, reward: { diamonds: reward },
    response: { ok: true, reward, streak: nextProfile.sign.streak, total: nextProfile.sign.total,
      requestId: String(requestId || '') } };
}

function planSignReSign(id, targetStreak, requestId) {
  const replay = dailyRewardReplay(id, requestId);
  if (replay) return { ok: true, replay: true, response: replay };
  const streak = Math.trunc(Number(targetStreak));
  if (!Number.isInteger(streak) || streak < 1 || streak > 30) return { err: '补签目标无效' };
  const expectedProfile = cloneValue(profile(id));
  const nextProfile = cloneValue(expectedProfile);
  if (Number(nextProfile.sign.cards) < 1) return { err: '补签卡不足' };
  if (!Array.isArray(nextProfile.sign.reSigns)) nextProfile.sign.reSigns = [];
  if (nextProfile.sign.reSigns.includes(streak)) return { err: '这个天数已经补签过了' };
  nextProfile.sign.reSigns.push(streak);
  nextProfile.sign.cards -= 1;
  nextProfile.sign.streak = Math.max(Number(nextProfile.sign.streak) || 0, streak);
  nextProfile.sign.total = (Number(nextProfile.sign.total) || 0) + 1;
  return { ok: true, expectedProfile, nextProfile, reward: { diamonds: 0 },
    response: { ok: true, streak: nextProfile.sign.streak, cards: nextProfile.sign.cards,
      total: nextProfile.sign.total, requestId: String(requestId || '') } };
}

function planMissionClaim(id, key, requestId) {
  const replay = dailyRewardReplay(id, requestId);
  if (replay) return { ok: true, replay: true, response: replay };
  const expectedProfile = cloneValue(profile(id));
  const nextProfile = cloneValue(expectedProfile);
  const state = missionState(nextProfile);
  const m = missionCatalog(id, nextProfile).find(x => x.id === String(key || ''));
  if (!m) return { err: '任务不存在' };
  if ((state.done[m.id] || 0) < m.target) return { err: '任务未完成' };
  if (state.claimed[m.id]) return { err: '今日已领取' };
  state.claimed[m.id] = true;
  return { ok: true, expectedProfile, nextProfile, reward: { diamonds: m.reward },
    response: { ok: true, reward: m.reward, requestId: String(requestId || '') } };
}

function planChestClaim(id, tier, requestId) {
  const replay = dailyRewardReplay(id, requestId);
  if (replay) return { ok: true, replay: true, response: replay };
  const expectedProfile = cloneValue(profile(id));
  const nextProfile = cloneValue(expectedProfile);
  const total = nextProfile.sign.total || 0;
  if (!Array.isArray(nextProfile.sign.claimed)) nextProfile.sign.claimed = [];
  if (tier === 'small') {
    const milestone = Math.floor(total / 7) * 7;
    if (milestone < 7) return { err: '累计签到满7天才能开启小宝箱' };
    const key = 's' + milestone;
    if (nextProfile.sign.claimed.includes(key)) return { err: '该宝箱已经领取过了' };
    nextProfile.sign.claimed.push(key);
    return { ok: true, expectedProfile, nextProfile, reward: { diamonds: SMALL_CHEST_REWARD },
      response: { ok: true, tier: 'small', reward: SMALL_CHEST_REWARD, milestone,
        requestId: String(requestId || '') } };
  }
  if (tier === 'big') {
    if (total < 30 || total % 30 !== 0) return { err: '累计签到满30天才能开启大宝箱' };
    if (total <= (nextProfile.sign.bigChestAt || 0)) return { err: '该宝箱已经领取过了' };
    nextProfile.sign.bigChestAt = total;
    return { ok: true, expectedProfile, nextProfile, reward: { diamonds: BIG_CHEST_REWARD },
      response: { ok: true, tier: 'big', reward: BIG_CHEST_REWARD, milestone: total,
        requestId: String(requestId || '') } };
  }
  return { err: '宝箱类型无效' };
}

/** 本机模式每日奖励：领取状态、限时钻、流水与重放缓存一次原子落盘。 */
function localDailyReward(id, operation, subject, requestId) {
  const uid = String(id || '').trim(), op = String(operation || ''), value = String(subject || '').trim();
  if (!uid) return { err: '用户身份无效' };
  if (persistence.remoteAuthoritative === true) return { err: '当前模式要求使用远端每日奖励事务' };
  if (!['sign', 'mission', 'chest'].includes(op)) return { err: '每日奖励类型无效' };
  const providedKey = String(requestId || '').trim();
  if (providedKey && !/^[A-Za-z0-9_-]{8,96}$/.test(providedKey)) return { err: '每日奖励请求号无效，请重试' };
  const safeSubject = value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 24) || 'none';
  const day = op === 'sign' ? dayKey() : taskDayKey();
  // 本机低层事务键不允许冒号；无客户端请求号时，宝箱键还必须区分不同签到里程碑。
  let fallbackSubject = safeSubject;
  if (op === 'chest') {
    const total = Number(profile(uid).sign.total) || 0;
    fallbackSubject += value === 'small' ? `_s${Math.floor(total / 7) * 7}`
      : value === 'big' ? `_b${total}` : '_invalid';
  }
  const key = providedKey || `daily_${op}_${day}_${fallbackSubject}`;
  const result = Gift.localWalletAction(uid, 0, 'daily_reward', key, `${op}:${value}`, (platform, wallet) => {
    const p = profile(uid, platform);
    if (!p.sign || typeof p.sign !== 'object') p.sign = { streak: 0, last: '', cards: 2, total: 0, claimed: [] };
    let amount = 0, response = {};
    if (op === 'sign') {
      const today = dayKey();
      if (p.sign.last === today) return { err: '今天已经签到过了' };
      const yesterday = new Date(Date.now() - 86400000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
      p.sign.streak = p.sign.last === yesterday ? (Number(p.sign.streak) || 0) + 1 : 1;
      p.sign.last = today;
      p.sign.total = (Number(p.sign.total) || 0) + 1;
      const dayIdx = Math.min(6, (p.sign.streak - 1) % 7);
      amount = SIGN_REWARD[dayIdx] + (p.noble ? 20 : 0);
      const state = missionState(p);
      const signMission = missionCatalog(uid, p).find(item => item.id === 'sign1');
      if (signMission) state.done.sign1 = Math.min(signMission.target, (Number(state.done.sign1) || 0) + 1);
      touchActivityProfile(p, 2);
      response = { reward: amount, streak: p.sign.streak };
    } else if (op === 'mission') {
      const state = missionState(p), mission = missionCatalog(uid, p).find(item => item.id === value);
      if (!mission) return { err: '任务不存在' };
      if ((Number(state.done[mission.id]) || 0) < mission.target) return { err: '任务未完成' };
      if (state.claimed[mission.id]) return { err: '今日已领取' };
      state.claimed[mission.id] = true;
      amount = Math.max(0, Math.trunc(Number(mission.reward) || 0));
      response = { reward: amount };
    } else {
      const total = Number(p.sign.total) || 0;
      if (!Array.isArray(p.sign.claimed)) p.sign.claimed = [];
      if (value === 'small') {
        const milestone = Math.floor(total / 7) * 7;
        if (milestone < 7) return { err: '累计签到满7天才能开启小宝箱' };
        const claimKey = 's' + milestone;
        if (p.sign.claimed.includes(claimKey)) return { err: '该宝箱已经领取过了' };
        p.sign.claimed.push(claimKey);
        amount = SMALL_CHEST_REWARD;
        response = { tier: 'small', reward: amount, milestone };
      } else if (value === 'big') {
        if (total < 30 || total % 30 !== 0) return { err: '累计签到满30天才能开启大宝箱' };
        if (total <= (Number(p.sign.bigChestAt) || 0)) return { err: '该宝箱已经领取过了' };
        p.sign.bigChestAt = total;
        amount = BIG_CHEST_REWARD;
        response = { tier: 'big', reward: amount, milestone: total };
      } else return { err: '宝箱类型无效' };
    }
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000) return { err: '每日奖励配置无效' };
    wallet.expirable = (Number(wallet.expirable) || 0) + amount;
    if (!wallet.expireAt) wallet.expireAt = Date.now() + Gift.EXPIRE_MS;
    platform.walletLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
    const reference = `daily_reward:${uid}:${key}:expirable`;
    if (platform.walletLedger.some(row => row && row.uid === uid
        && row.bucket === 'expirable' && row.reference === reference)) {
      return { err: '每日奖励账本冲突，请联系客服核查' };
    }
    platform.walletLedger.push({ ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid,
      bucket: 'expirable', delta: amount, reference, kind: 'daily_reward', counterpartUid: '',
      meta: { operation: op, subject: value, day }, at: Date.now() });
    if (platform.walletLedger.length > 20000) platform.walletLedger.splice(0, platform.walletLedger.length - 20000);
    return response;
  });
  if (!result || !result.ok) return { err: result && result.err || '每日奖励失败' };
  if (!result.duplicate && op === 'sign' && activityEngine) {
    try { activityEngine.progressEvent(uid, 'sign', { delta: 1 }); } catch (_) {}
  }
  const wallet = result.wallet || Gift.view(uid);
  const response = { ok: true, duplicate: !!result.duplicate, ...result };
  delete response.wallet;
  if (op === 'sign') return { ...response, diamonds: wallet.diamonds,
    expirable: wallet.expirable, total: wallet.diamonds + (wallet.expirable || 0) };
  return { ...response, expirable: wallet.expirable, expireAt: wallet.expireAt };
}

async function dailyRewardAsync(id, operation, subject, requestId) {
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicDailyReward !== 'function') {
    return localDailyReward(id, operation, subject, requestId);
  }
  const uid = String(id || ''), key = String(requestId || '').trim();
  if (!uid || !/^[A-Za-z0-9:_-]{8,96}$/.test(key)) return { err: '请使用新的每日奖励请求号重试' };
  const now = Date.now();
  const plan = operation === 'sign' ? planSign(uid, key, now)
    : operation === 'mission' ? planMissionClaim(uid, subject, key)
      : operation === 'resign' ? planSignReSign(uid, subject, key)
        : planChestClaim(uid, subject, key);
  if (!plan || !plan.ok) return plan || { err: '每日奖励操作失败' };
  if (plan.replay) return plan.response;
  const result = await persistence.atomicDailyReward({
    uid, publicId: PublicId.publicIdOf(store, uid), requestKey: key, operation,
    expectedProfile: plan.expectedProfile, nextProfile: plan.nextProfile,
    reward: plan.reward, response: plan.response, at: now,
  });
  if (!result || !result.ok) return result || { err: '每日奖励失败' };
  const persistedProfile = result.profile && typeof result.profile === 'object'
    ? result.profile : plan.nextProfile;
  P().profiles[uid] = cloneValue(persistedProfile);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(uid, result.wallet);
  syncWalletProjection(uid, result.wallet, { persist: false });
  if (!result.duplicate && operation === 'sign' && activityEngine) {
    activityEngine.progressEvent(uid, 'sign', { delta: 1 });
  }
  store.saveSoon();
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  const wallet = result.wallet || Gift.view(uid);
  return { ...base, duplicate: !!result.duplicate, diamonds: wallet.diamonds,
    expirable: wallet.expirable, total: wallet.diamonds + (wallet.expirable || 0) };
}

// 每日免费礼物：领取和消耗都是服务器账本操作，客户端不能直接改券数。
function freeGiftClaim(id) {
  const uid = String(id || '').trim(), day = dayKey();
  if (!uid) return { err: '用户无效' };
  const result = Gift.localWalletAction(uid, 0, 'free_gift_claim', day, 'daily_rose:3', (platform, wallet) => {
    const p = profile(uid, platform);
    if (p.freeGiftDay === day) return { err: '今天已经领取过免费礼物了' };
    const before = Math.max(0, Math.min(20, Math.trunc(Number(p.freeGiftTickets) || 0)));
    p.freeGiftTickets = Math.min(20, before + 3);
    p.freeGiftDay = day;
    wallet.freeGiftTickets = p.freeGiftTickets;
    touchActivityProfile(p, 1);
    const delta = p.freeGiftTickets - before;
    if (delta > 0) {
      platform.walletLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
      const reference = `free_gift_claim:${uid}:${day}`;
      if (platform.walletLedger.some(row => row && row.uid === uid
          && row.bucket === 'free_gift_ticket' && row.reference === reference)) {
        return { err: '免费礼物领取账本冲突，请联系客服核查' };
      }
      platform.walletLedger.push({
        ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid,
        bucket: 'free_gift_ticket', delta, reference, kind: 'daily_free_gift_claim',
        counterpartUid: '', meta: { giftId: 'daily_rose', day }, at: Date.now(),
      });
      if (platform.walletLedger.length > 20000) {
        platform.walletLedger.splice(0, platform.walletLedger.length - 20000);
      }
    }
    return { tickets: p.freeGiftTickets, giftId: 'daily_rose' };
  });
  if (!result || !result.ok) return { err: result && result.err || '免费礼物领取失败' };
  return { ok: true, duplicate: !!result.duplicate, tickets: result.tickets, giftId: 'daily_rose' };
}

async function freeGiftClaimRemote(id) {
  const user = String(id || ''), day = dayKey();
  if (!user) return { err: '用户无效' };
  const result = await persistence.atomicFreeGiftClaim({
    uid: user, publicId: PublicId.publicIdOf(store, user), requestKey: day,
    amount: 3, maxTickets: 20,
  });
  if (!result || !result.ok) return result || { err: '免费礼物领取失败' };
  const p = profile(user);
  p.freeGiftDay = day;
  syncWalletProjection(user, result.wallet);
  if (!result.duplicate) touchActivity(user, 1);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate,
    tickets: Number(result.wallet && result.wallet.freeGiftTickets) || 0, giftId: 'daily_rose' };
}

/** 活动奖励统一进入服务端账本；活动配置不能直接改钱包或库存。 */
function grantActivityReward(id, reward, meta = {}) {
  const r = reward && typeof reward === 'object' ? reward : {};
  const diamonds = Math.floor(Number(r.diamonds) || 0);
  const gold = Math.floor(Number(r.gold) || 0);
  const tickets = Math.floor(Number(r.tickets) || 0);
  if (diamonds < 0 || gold < 0 || tickets < 0 || diamonds + gold + tickets <= 0) {
    return { ok: false, err: '活动奖励类型未配置' };
  }
  if (diamonds > 0) Gift.grantExpirable(id, Math.min(1000000, diamonds));
  if (gold > 0) {
    const p = profile(id);
    p.gold = Math.min(999999999, (Number(p.gold) || 0) + Math.min(100000000, gold));
  }
  if (tickets > 0) {
    const p = profile(id);
    const w = Gift.walletOf(id);
    const amount = Math.min(20, tickets);
    const before = Number(w.freeGiftTickets) || 0;
    w.freeGiftTickets = Math.min(20, before + amount);
    const delta = w.freeGiftTickets - before;
    if (delta > 0) {
      Gift.recordLedger({ uid: id, bucket: 'free_gift_ticket', delta,
        reference: `activity:${String(meta.requestKey || '') || Date.now()}`,
        kind: 'activity_reward' });
      persistence.upsertWallet(id, w);
    }
    p.freeGiftTickets = w.freeGiftTickets;
  }
  store.saveSoon();
  return { ok: true, diamonds, gold, tickets, wallet: Gift.view(id) };
}

async function activityRewardAsync(id, operation, activityId, taskId, requestId) {
  if (persistence.remoteAuthoritative !== true || !activityEngine
      || typeof persistence.atomicActivityReward !== 'function') {
    return operation === 'draw'
      ? activityEngine.draw(id, activityId, Date.now(), requestId)
      : activityEngine.claim(id, activityId, taskId, Date.now(), requestId);
  }
  const uid = String(id || ''), key = String(requestId || '').trim();
  if (!uid || !/^[A-Za-z0-9:_-]{8,96}$/.test(key)) return { ok: false, err: '请使用新的活动请求号重试' };
  const now = Date.now();
  const plan = operation === 'draw'
    ? activityEngine.planDraw(uid, activityId, now, key)
    : activityEngine.planClaim(uid, activityId, taskId, now, key);
  if (!plan || !plan.ok) return plan || { ok: false, err: '活动操作失败' };
  if (plan.replay) return plan.response;
  const activityRequestKey = String(plan.requestKey || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,96}$/.test(activityRequestKey)) return { ok: false, err: '活动请求号过长，请重试' };
  const result = await persistence.atomicActivityReward({
    uid, publicId: PublicId.publicIdOf(store, uid), requestKey: activityRequestKey, operation,
    activityId: String(activityId || ''), taskId: String(taskId || ''),
    expectedUser: plan.expectedUser, nextUser: plan.nextUser, reward: plan.reward,
    response: plan.response, at: now,
  });
  if (!result || !result.ok) return result || { ok: false, err: '活动奖励失败' };
  const granted = result.responsePayload && result.responsePayload.granted
    ? result.responsePayload.granted
    : { wallet: result.wallet, gold: result.gold };
  const response = activityEngine.commitPlan(uid, plan, granted);
  const p = profile(uid);
  if (Number.isFinite(Number(result.gold))) p.gold = Math.max(Number(p.gold) || 0, Number(result.gold));
  if (result.wallet) {
    if (typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(uid, result.wallet);
    syncWalletProjection(uid, result.wallet, { persist: false });
  }
  store.saveSoon();
  return { ...response, duplicate: !!result.duplicate };
}

function enqueueActivityMutation(uid, work) {
  const key = String(uid || '');
  const previous = activityMutationTails.get(key) || Promise.resolve();
  const next = previous.then(work, work);
  const queued = next.finally(() => {
    if (activityMutationTails.get(key) === queued) activityMutationTails.delete(key);
  });
  activityMutationTails.set(key, queued);
  return next;
}
function consumeFreeGift(id, count) {
  const n = Math.trunc(Number(count) || 0), p = profile(id), wallet = Gift.walletOf(id);
  if (!Number.isInteger(n) || n < 1 || n > 99) return { ok: false, err: '免费礼物数量无效' };
  if ((Number(p.freeGiftTickets) || 0) < n) return { ok: false, err: '免费礼物券不足，请先完成每日任务' };
  p.freeGiftTickets -= n;
  wallet.freeGiftTickets = p.freeGiftTickets;
  persistence.upsertWallet(id, wallet);
  return { ok: true, tickets: p.freeGiftTickets };
}

// 陪伴房进度投影：只返回当前用户可见的里程信息，不返回内部 UID。
// durationSec 只能由 server.js 用 joinedAt/重叠时长计算后传入；客户端没有直接调用入口。
function companionStatus(uid, roomId, durationSec, peerIds) {
  const id = String(uid || '');
  const peers = Array.isArray(peerIds) ? peerIds.map(String).filter(x => x && x !== id && !x.startsWith('bot_')) : [];
  const seconds = Math.max(0, Math.min(24 * 3600, Math.floor(Number(durationSec) || 0)));
  if (!id || !roomId) return { ok: false, eligible: false, seconds, milestones: [], next: null };
  const p = profile(id), day = taskDayKey();
  // 进度投影是读操作，不因客户端刷新而改写奖励状态。
  const claimed = (p.companionRewards && p.companionRewards[day]) || {};
  const milestones = COMPANION_MILESTONES.map(m => ({
    id: m.id, name: m.name, seconds: m.seconds,
    reached: peers.length > 0 && seconds >= m.seconds,
    claimed: !!claimed[m.id]
  }));
  const next = milestones.find(m => !m.claimed);
  return {
    ok: true,
    eligible: peers.length > 0,
    seconds,
    roomId: String(roomId),
    partner: peers.length ? PublicId.publicIdOf(store, peers[0]) : '',
    milestones,
    next: next ? { id: next.id, name: next.name, seconds: next.seconds,
      remainingSeconds: Math.max(0, next.seconds - seconds) } : null
  };
}

function planFamilyTaskTick(uid, action, n, at = Date.now()) {
  const f = familyOf(uid);
  if (!f) return null;
  const expectedFamilyState = cloneValue(familyTaskState(f.id));
  const nextFamilyState = cloneValue(expectedFamilyState);
  const day = taskDayKey();
  if (nextFamilyState.day !== day) {
    nextFamilyState.day = day; nextFamilyState.signins = {}; nextFamilyState.members = {};
  }
  if (!nextFamilyState.signins || typeof nextFamilyState.signins !== 'object') nextFamilyState.signins = {};
  if (!nextFamilyState.members || typeof nextFamilyState.members !== 'object') nextFamilyState.members = {};
  nextFamilyState.coins = Math.max(0, Number(nextFamilyState.coins || 0));
  nextFamilyState.spins = Math.max(0, Number(nextFamilyState.spins || 0));
  const user = String(uid), delta = Math.max(0, Math.min(20, Math.floor(Number(n) || 1)));
  const member = nextFamilyState.members[user] || (nextFamilyState.members[user] = { done: {}, claimed: {} });
  if (!member.done || typeof member.done !== 'object') member.done = {};
  if (!member.claimed || typeof member.claimed !== 'object') member.claimed = {};
  const task = FAMILY_TASKS.find(x => x.id === String(action));
  if (!task) return null;
  member.done[task.id] = Math.min(task.target, (Number(member.done[task.id]) || 0) + delta);
  if (member.done[task.id] >= task.target && !member.claimed[task.id]) {
    member.claimed[task.id] = at;
    nextFamilyState.coins = Math.min(999999, nextFamilyState.coins + task.coins);
  }
  return { familyId: f.id, at, expectedFamilyState, nextFamilyState,
    taskId: task.id, progress: member.done[task.id], target: task.target,
    coins: nextFamilyState.coins };
}

function familyTaskRequestKey(uid, action, requestId) {
  const raw = String(requestId || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'ft_' + crypto.createHash('sha256')
    .update(`${String(uid)}|${String(action)}|${taskDayKey()}|${raw}`).digest('hex').slice(0, 40);
}

async function familyTaskTickRemote(uid, action, n, requestId) {
  const user = String(uid || ''), taskId = String(action || ''), family = familyOf(user);
  if (!family) return null;
  const key = familyTaskRequestKey(user, taskId, requestId);
  const replay = P().familyTaskRequests && P().familyTaskRequests[key];
  if (replay && typeof replay === 'object') return { ...cloneValue(replay), duplicate: true };
  const plan = planFamilyTaskTick(user, taskId, n, Date.now());
  if (!plan) return { err: '联盟任务不存在' };
  const result = await persistence.atomicFamilyTaskTick({
    uid: user, publicId: PublicId.publicIdOf(store, user), familyId: family.id, requestKey: key,
    taskId: plan.taskId, delta: Math.max(0, Math.min(20, Math.floor(Number(n) || 1))),
    expectedFamilyState: plan.expectedFamilyState, nextFamilyState: plan.nextFamilyState,
    response: { ok: true, requestId: key, taskId: plan.taskId, progress: plan.progress, target: plan.target }, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '联盟任务更新失败' };
  if (!P().familyTasks || typeof P().familyTasks !== 'object') P().familyTasks = {};
  if (result.familyState) P().familyTasks[family.id] = cloneValue(result.familyState);
  if (!P().familyTaskRequests || typeof P().familyTaskRequests !== 'object') P().familyTaskRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : { ok: true, requestId: key };
  P().familyTaskRequests[key] = cloneValue(base);
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate };
}

function planCompanionSessionEnd(uid, roomId, durationSec, peerIds, at = Date.now(), requestId = '') {
  const id = String(uid || ''), peers = Array.isArray(peerIds)
    ? peerIds.map(String).filter(x => x && x !== id && !x.startsWith('bot_')) : [];
  const replay = dailyRewardReplay(id, requestId);
  if (replay) return { ok: true, replay: true, response: replay };
  const seconds = Math.max(0, Math.min(24 * 3600, Math.floor(Number(durationSec) || 0)));
  const status = companionStatus(id, roomId, seconds, peers);
  if (!status.ok || peers.length === 0 || seconds < COMPANION_MILESTONES[0].seconds) {
    return { ...status, rewards: [], reason: peers.length ? '停留时间未达到5分钟' : '需要两位真实成员同时在房内' };
  }
  const expectedProfile = cloneValue(profile(id));
  const nextProfile = cloneValue(expectedProfile);
  if (!nextProfile.companionRewards || typeof nextProfile.companionRewards !== 'object') nextProfile.companionRewards = {};
  if (!nextProfile.temporaryAssets || typeof nextProfile.temporaryAssets !== 'object') nextProfile.temporaryAssets = {};
  const day = taskDayKey();
  const claimed = nextProfile.companionRewards[day] || (nextProfile.companionRewards[day] = {});
  const rewards = [];
  for (const milestone of COMPANION_MILESTONES) {
    if (seconds < milestone.seconds || claimed[milestone.id]) continue;
    claimed[milestone.id] = { at, roomId: String(roomId), partner: peers[0] };
    const reward = { id: milestone.id, name: milestone.name, item: milestone.item,
      diamonds: milestone.reward };
    if (milestone.frame) {
      const frame = { id: milestone.frame, name: milestone.item, type: 'frame',
        expiresAt: at + COMPANION_FRAME_TTL_MS };
      nextProfile.temporaryAssets[milestone.frame] = frame;
      reward.asset = frame;
    }
    rewards.push(reward);
    const state = missionState(nextProfile);
    const mission = missionCatalog(id, nextProfile).find(x => x.id === milestone.id);
    if (mission) state.done[milestone.id] = Math.min(mission.target,
      (state.done[milestone.id] || 0) + 1);
    touchActivityProfile(nextProfile, milestone.id === 'companion5' ? 5 : 2);
  }
  const familyPlan = rewards.length ? planFamilyTaskTick(id, 'companion', 1, at) : null;
  if (rewards.length && nextProfile.companionDayCounted !== day) {
    nextProfile.companionDays = (Number(nextProfile.companionDays) || 0) + 1;
    nextProfile.companionDayCounted = day;
  }
  const rewardDiamonds = rewards.reduce((sum, item) => sum + Math.max(0, Number(item.diamonds) || 0), 0);
  return { ok: true, status, expectedProfile, nextProfile, familyPlan, rewards,
    reward: { diamonds: rewardDiamonds },
    response: { ...status, rewards, requestId: String(requestId || '') } };
}

function companionRewardRequestKey(uid, roomId, durationSec, peerIds, sessionStartedAt) {
  const user = String(uid || ''), room = String(roomId || '');
  const seconds = Math.max(0, Math.floor(Number(durationSec) || 0));
  const reached = COMPANION_MILESTONES.filter(item => seconds >= item.seconds).map(item => item.id);
  if (!user || !room || !reached.length) return '';
  const peers = Array.isArray(peerIds) ? peerIds.map(String).filter(x => x && x !== user && !x.startsWith('bot_')).sort() : [];
  const startedAt = Math.max(0, Math.trunc(Number(sessionStartedAt) || (Date.now() - seconds * 1000)));
  const digest = crypto.createHash('sha256')
    .update([user, room, taskDayKey(), startedAt, peers.join(','), reached.join('_')].join('|'))
    .digest('hex').slice(0, 32);
  return 'companion_' + digest;
}

async function companionRewardRemote(uid, roomId, durationSec, peerIds, requestId) {
  const plan = planCompanionSessionEnd(uid, roomId, durationSec, peerIds, Date.now(), requestId);
  if (!plan || !plan.ok) return plan || { err: '陪伴奖励计划失败' };
  if (plan.replay) {
    return { ...companionStatus(uid, roomId, durationSec, peerIds),
      rewards: Array.isArray(plan.response && plan.response.rewards) ? plan.response.rewards : [], duplicate: true };
  }
  const familyPlan = plan.familyPlan;
  const result = await persistence.atomicCompanionReward({
    uid: String(uid), publicId: PublicId.publicIdOf(store, uid), requestKey: requestId,
    expectedProfile: plan.expectedProfile, nextProfile: plan.nextProfile,
    reward: plan.reward, response: plan.response, at: Date.now(),
    familyId: familyPlan && familyPlan.familyId,
    expectedFamilyState: familyPlan && familyPlan.expectedFamilyState,
    nextFamilyState: familyPlan && familyPlan.nextFamilyState,
    metadata: { roomId: String(roomId), partnerPublicId: PublicId.publicIdOf(store, plan.rewards[0] && plan.rewards[0].partner || peerIds[0]) },
  });
  if (!result || !result.ok) return result || { err: '陪伴奖励失败' };
  P().profiles[String(uid)] = cloneValue(result.profile || plan.nextProfile);
  if (familyPlan && result.familyState) {
    if (!P().familyTasks || typeof P().familyTasks !== 'object') P().familyTasks = {};
    P().familyTasks[String(familyPlan.familyId)] = cloneValue(result.familyState);
  }
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(uid, result.wallet);
  syncWalletProjection(uid, result.wallet, { persist: false });
  store.saveSoon();
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  const wallet = result.wallet || Gift.view(uid);
  const rewards = Array.isArray(base.rewards) ? base.rewards.map(item => ({ ...item,
    expirable: wallet.expirable, expireAt: wallet.expireAt })) : [];
  const refreshed = companionStatus(uid, roomId, durationSec, peerIds);
  return { ...refreshed, rewards, duplicate: !!result.duplicate };
}

// 陪伴房离开/在线结算时调用：joinedAt 在 server.js 计算，客户端没有可控的计时入口。
function companionSessionEnd(uid, roomId, durationSec, peerIds, sessionStartedAt) {
  const status = companionStatus(uid, roomId, durationSec, peerIds);
  const id = String(uid || '');
  const peers = Array.isArray(peerIds) ? peerIds.map(String).filter(x => x && x !== id && !x.startsWith('bot_')) : [];
  const seconds = status.seconds;
  if (!status.ok || peers.length === 0 || seconds < COMPANION_MILESTONES[0].seconds)
    return { ...status, rewards: [], reason: peers.length ? '停留时间未达到5分钟' : '需要两位真实成员同时在房内' };
  const startedAt = Math.max(0, Math.trunc(Number(sessionStartedAt) || (Date.now() - seconds * 1000)));
  const requestId = companionRewardRequestKey(id, roomId, seconds, peers, startedAt);
  if (persistence.remoteAuthoritative === true && typeof persistence.atomicCompanionReward === 'function') {
    return enqueueActivityMutation(id, () => companionRewardRemote(id, roomId, seconds, peers, requestId));
  }
  if (persistence.remoteAuthoritative === true) return { err: '当前服务未启用陪伴奖励原子事务' };
  return companionSessionEndLocal(id, roomId, seconds, peers, requestId, startedAt);
}

function companionSessionEndLocal(id, roomId, seconds, peers, requestId, sessionStartedAt) {
  const plan = planCompanionSessionEnd(id, roomId, seconds, peers, Date.now(), requestId);
  if (!plan || !plan.ok) return plan || { err: '陪伴奖励计划失败' };
  if (plan.replay) return { ...companionStatus(id, roomId, seconds, peers),
    rewards: Array.isArray(plan.response && plan.response.rewards) ? plan.response.rewards : [], duplicate: true };
  const familyPlan = plan.familyPlan;
  const rewardTotal = Math.max(0, Math.trunc(Number(plan.reward && plan.reward.diamonds) || 0));
  // 用稳定请求号签名：重试时计划器已看见档位领取标记，plan.rewards 会为空，
  // 但钱包事务需要先命中已缓存请求，才能原样返回上次成功结果。
  const fingerprint = [String(roomId), String(sessionStartedAt || 0), requestId].join('|');
  const result = Gift.localWalletAction(id, 0, 'companion_reward', requestId, fingerprint,
    (platform, wallet) => {
      if (!plan.rewards || !plan.rewards.length) return { err: '本次陪伴档位已结算' };
      platform.profiles[String(id)] = cloneValue(plan.nextProfile);
      if (familyPlan && familyPlan.familyId && familyPlan.nextFamilyState) {
        if (!platform.familyTasks || typeof platform.familyTasks !== 'object') platform.familyTasks = {};
        platform.familyTasks[String(familyPlan.familyId)] = cloneValue(familyPlan.nextFamilyState);
      }
      const reference = ['companion_reward', String(id), requestId, 'expirable'].join(':');
      const grant = creditExpirableDraft(platform, wallet, String(id), rewardTotal,
        'companion_reward', reference, { roomId: String(roomId), partnerPublicId: plan.status.partner,
          milestones: plan.rewards.map(item => item.id) });
      if (grant.err) return grant;
      let running = grant.expirable - rewardTotal;
      const rewards = plan.rewards.map(item => ({ ...item,
        expirable: running += Math.max(0, Number(item.diamonds) || 0), expireAt: grant.expireAt }));
      return { rewards };
    });
  if (result && !result.ok && result.err === '本次陪伴档位已结算')
    return { ...companionStatus(id, roomId, seconds, peers), rewards: [] };
  if (!result || !result.ok) return { err: result && result.err || '陪伴奖励未能安全保存，请稍后重试' };
  return { ...companionStatus(id, roomId, seconds, peers),
    rewards: Array.isArray(result.rewards) ? result.rewards : [], duplicate: !!result.duplicate };
}

// ---------------------------------------------------------------- 粉丝团
function fansJoin(roomId, uid, name) {
  const rk = String(roomId || '');
  if (!rk) return { err: '请先进入房间再加入粉丝团' };
  if (!P().fans[rk]) P().fans[rk] = {};
  const f = P().fans[rk][String(uid)] || (P().fans[rk][String(uid)] = { points: 0, label: '', joinedAt: Date.now(), signed: '' });
  if (!f.label) f.label = String(name || '粉丝').slice(0, MAX_LABEL_LEN);
  store.saveSoon();
  return { ok: true, points: f.points, label: f.label };
}
function fansSign(roomId, uid) {
  if (!roomId) return { err: '请先进入房间再签到' };
  const f = P().fans[String(roomId)] && P().fans[String(roomId)][String(uid)];
  if (!f) return { err: '还未加入粉丝团' };
  const d = dayKey();
  if (f.signed === d) return { err: '今天已签到' };
  f.signed = d; f.points += 10;
  touchActivity(uid, 2);
  return { ok: true, points: f.points };
}
function fanRecord(roomId, uid) {
  const room = P().fans[String(roomId)] || {};
  const current = room[String(uid)];
  if (!current || typeof current !== 'object') return null;
  return {
    points: Math.max(0, Math.trunc(Number(current.points) || 0)),
    label: String(current.label || '').slice(0, MAX_LABEL_LEN),
    joinedAt: Math.max(0, Number(current.joinedAt) || 0),
    signed: String(current.signed || '').slice(0, 16),
  };
}
function fanActionRequestKey(action, roomId, uid, rawRequest) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'fan_' + crypto.createHash('sha256')
    .update(`${String(action)}|${String(roomId)}|${String(uid)}|${action === 'sign' ? dayKey() : 'join'}`)
    .digest('hex').slice(0, 40);
}
function fanActionPlan(action, roomId, uid, name, requestKey, at = Date.now()) {
  ensureStores();
  const rid = String(roomId || ''), user = String(uid || ''), key = String(requestKey || '');
  if (!rid || !user || !['join', 'sign'].includes(action) || !key) return { err: '粉丝团对象无效' };
  const replay = P().fanActionRequests && P().fanActionRequests[key];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const expectedFan = fanRecord(rid, user);
  if (action === 'join') {
    const nextFan = expectedFan || {
      points: 0, label: String(name || '粉丝').slice(0, MAX_LABEL_LEN), joinedAt: at, signed: ''
    };
    return { ok: true, action, roomId: rid, uid: user, requestKey: key, at,
      expectedFan, nextFan, day: dayKey(), activityDay: dayKey(),
      response: { ok: true, requestId: key } };
  }
  if (!expectedFan) return { err: '还未加入粉丝团' };
  const day = dayKey();
  if (expectedFan.signed === day) return { err: '今天已签到' };
  const nextFan = cloneValue(expectedFan);
  nextFan.points = Math.min(999999999, nextFan.points + 10);
  nextFan.signed = day;
  const expectedProfile = cloneValue(profile(user));
  const nextProfile = cloneValue(expectedProfile);
  touchActivityProfile(nextProfile, 2);
  return { ok: true, action, roomId: rid, uid: user, requestKey: key, at,
    expectedFan, nextFan, expectedProfile, nextProfile, day, activityDay: day,
    response: { ok: true, requestId: key } };
}
async function fanActionRemote(action, roomId, uid, name, rawRequest) {
  const rid = String(roomId || ''), user = String(uid || '');
  const key = fanActionRequestKey(action, rid, user, rawRequest);
  const plan = fanActionPlan(action, rid, user, name, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '粉丝团操作失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  const result = await persistence.atomicFanAction({
    uid: user, publicId: PublicId.publicIdOf(store, user), roomId: rid,
    action, requestKey: key, expectedFan: plan.expectedFan, nextFan: plan.nextFan,
    expectedProfile: plan.expectedProfile, nextProfile: plan.nextProfile,
    day: plan.day, activityDay: plan.activityDay, response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '粉丝团操作失败' };
  if (!P().fans[rid] || typeof P().fans[rid] !== 'object') P().fans[rid] = {};
  if (result.fan) P().fans[rid][user] = cloneValue(result.fan);
  if (action === 'sign' && result.profile) P().profiles[user] = cloneValue(result.profile);
  if (!P().fanActionRequests || typeof P().fanActionRequests !== 'object') P().fanActionRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().fanActionRequests[key] = cloneValue(base);
  const keys = Object.keys(P().fanActionRequests);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(item => delete P().fanActionRequests[item]);
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate };
}
function fansRank(roomId) {
  const f = P().fans[String(roomId)] || {};
  return Object.entries(f).map(([uid, v]) => {
    const p = store.getProfile(uid) || {};
    return { publicId: PublicId.publicIdOf(store, uid), name: String(p.name || '玩家').slice(0, 16),
      avatar: String(p.avatar || ''), points: v.points, label: v.label };
  })
    .sort((a, b) => b.points - a.points).slice(0, 20);
}

// ---------------------------------------------------------------- 师徒
const MENTOR_MIN_MS = 6 * 3600 * 1000;   // 师徒关系最短存续，防秒拜师秒出师刷钻
const MENTOR_MIN_GLORY = 60;              // 徒弟必须有真实活跃，不能是小号空壳
function mentorGraduates() {
  return P().mentorGraduates || (P().mentorGraduates = {});
}
function mentorApply(mentorId, apprenticeId) {
  if (!mentorId || !apprenticeId || String(mentorId) === String(apprenticeId))
    return { err: '师徒对象无效' };
  const m = profile(mentorId);
  if (levelOf(GLORY_LEVELS, m.gloryExp) < 2) return { err: '荣耀等级不足，暂不能收徒' };
  const key = String(mentorId), aid = String(apprenticeId);
  // 一个徒弟同时只能有一位师父；同一个师徒组合毕业后永不重复发奖。
  for (const [mid, rec] of Object.entries(P().mentors || {})) {
    if (mid !== key && rec && Array.isArray(rec.apprentices) && rec.apprentices.includes(aid))
      return { err: '该玩家已有师父' };
  }
  const mm = P().mentors[key] || (P().mentors[key] = { level: 0, exp: 0, apprentices: [], since: {}, graduated: [] });
  if (!mm.since) mm.since = {};
  if (!Array.isArray(mm.graduated)) mm.graduated = [];
  if (mm.graduated.includes(aid) || mentorGraduates()[aid])
    return { err: '该徒弟已出师，不能重复领取奖励' };
  if (mm.apprentices.includes(aid)) return { err: '已经是师徒关系' };
  if (mm.apprentices.length >= 5) return { err: '徒弟名额已满' };
  if (!mm.accepted) mm.accepted = {};
  mm.apprentices.push(aid);
  mm.since[aid] = Date.now();
  mm.accepted[aid] = false; // 必须徒弟本人点"同意拜师"后才可能出师领奖
  P().relations[key2(mentorId, apprenticeId)] = P().relations[key2(mentorId, apprenticeId)] || { a: String(mentorId), b: String(apprenticeId), score: 0, days: 0, last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
  store.saveSoon();
  return { ok: true, apprentices: mm.apprentices.length };
}
/** 徒弟本人确认关系：服务端以当前会话 id 作为确认人，不能由师父代点 */
function mentorAccept(apprenticeId, mentorId) {
  const mid = String(mentorId || ''), aid = String(apprenticeId);
  const mm = P().mentors[mid];
  if (!mm || !Array.isArray(mm.apprentices) || !mm.apprentices.includes(aid)) return { err: '没有收到拜师邀请' };
  if (!mm.accepted) mm.accepted = {};
  if (mm.accepted[aid]) return { err: '已经同意过了' };
  mm.accepted[aid] = true;
  store.saveSoon();
  return { ok: true, mentor: mid };
}

function mentorActionRequestKey(action, mentorId, apprenticeId, rawRequest) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return (action === 'apply' ? 'ma_' : 'mt_') + crypto.createHash('sha256')
    .update(`${action}|${String(mentorId)}|${String(apprenticeId)}`).digest('hex').slice(0, 40);
}

function mentorRecord(mentorId) {
  const current = P().mentors[String(mentorId)];
  const record = current && typeof current === 'object' ? cloneValue(current)
    : { level: 0, exp: 0, apprentices: [], since: {}, accepted: {}, graduated: [] };
  if (!Array.isArray(record.apprentices)) record.apprentices = [];
  if (!record.since || typeof record.since !== 'object') record.since = {};
  if (!record.accepted || typeof record.accepted !== 'object') record.accepted = {};
  if (!Array.isArray(record.graduated)) record.graduated = [];
  return record;
}

function mentorActionPlan(action, mentorId, apprenticeId, requestKey, at = Date.now()) {
  const mid = String(mentorId || ''), aid = String(apprenticeId || ''), key = String(requestKey || '');
  if (!mid || !aid || mid === aid || !['apply', 'accept'].includes(action) || !key) {
    return { err: '师徒对象无效' };
  }
  const replay = P().mentorActionRequests && P().mentorActionRequests[key];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const expectedMentor = mentorRecord(mid), nextMentor = cloneValue(expectedMentor);
  const relationKey = key2(mid, aid);
  const expectedRelation = P().relations[relationKey] ? cloneValue(P().relations[relationKey]) : null;
  let nextRelation = expectedRelation;
  if (action === 'apply') {
    if (levelOf(GLORY_LEVELS, profile(mid).gloryExp) < 2) return { err: '荣耀等级不足，暂不能收徒' };
    for (const [otherId, record] of Object.entries(P().mentors || {})) {
      if (otherId !== mid && record && Array.isArray(record.apprentices) && record.apprentices.includes(aid)) {
        return { err: '该玩家已有师父' };
      }
    }
    if (mentorGraduates()[aid] || expectedMentor.graduated.includes(aid)) return { err: '该徒弟已出师，不能重复领取奖励' };
    if (expectedMentor.apprentices.includes(aid)) return { err: '已经是师徒关系' };
    if (expectedMentor.apprentices.length >= 5) return { err: '徒弟名额已满' };
    nextMentor.apprentices.push(aid);
    nextMentor.since[aid] = Number(at);
    nextMentor.accepted[aid] = false;
    nextRelation = expectedRelation || { a: mid, b: aid, score: 0, days: 0, last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
  } else {
    if (!expectedMentor.apprentices.includes(aid)) return { err: '没有收到拜师邀请' };
    if (expectedMentor.accepted[aid]) return { err: '已经同意过了' };
    nextMentor.accepted[aid] = true;
  }
  return {
    ok: true, action, mentorId: mid, apprenticeId: aid, requestKey: key, at,
    expectedMentor, nextMentor, expectedRelation, nextRelation,
    expectedGraduated: !!mentorGraduates()[aid],
    response: action === 'apply'
      ? { ok: true, apprentices: nextMentor.apprentices.length, requestId: key }
      : { ok: true, mentor: mid, requestId: key },
  };
}

async function mentorActionRemote(action, mentorId, apprenticeId, rawRequest) {
  const mid = String(mentorId || ''), aid = String(apprenticeId || '');
  const key = mentorActionRequestKey(action, mid, aid, rawRequest);
  const plan = mentorActionPlan(action, mid, aid, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '师徒操作失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  const actorId = action === 'apply' ? mid : aid;
  const result = await persistence.atomicMentorAction({
    uid: actorId, publicId: PublicId.publicIdOf(store, actorId), mentorId: mid,
    mentorPublicId: PublicId.publicIdOf(store, mid), apprenticeId: aid,
    apprenticePublicId: PublicId.publicIdOf(store, aid), action, requestKey: key,
    expectedMentor: plan.expectedMentor, nextMentor: plan.nextMentor,
    expectedRelation: plan.expectedRelation, nextRelation: plan.nextRelation,
    expectedGraduated: plan.expectedGraduated, response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '师徒操作失败' };
  if (result.mentor) P().mentors[mid] = cloneValue(result.mentor);
  if (result.relation) P().relations[key2(mid, aid)] = cloneValue(result.relation);
  if (!P().mentorActionRequests || typeof P().mentorActionRequests !== 'object') P().mentorActionRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().mentorActionRequests[key] = cloneValue(base);
  const keys = Object.keys(P().mentorActionRequests);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(item => delete P().mentorActionRequests[item]);
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate };
}

function mentorComplete(mentorId, apprenticeId) {
  const mm = P().mentors[String(mentorId)], aid = String(apprenticeId);
  if (!mm || !Array.isArray(mm.apprentices) || !mm.apprentices.includes(aid)) return { err: '没有这个徒弟' };
  if (!mm.accepted || !mm.accepted[aid]) return { err: '徒弟还未同意拜师' };
  if (mentorGraduates()[aid]) return { err: '该徒弟已出师，不能重复领取奖励' };
  const since = (mm.since && mm.since[aid]) || 0;
  if (Date.now() - since < MENTOR_MIN_MS) return { err: '师徒关系需满6小时才能出师' };
  if (levelOf(GLORY_LEVELS, profile(aid).gloryExp) < 1 || profile(aid).gloryExp < MENTOR_MIN_GLORY)
    return { err: '徒弟活跃度不足，暂不能出师' };
  mm.apprentices = mm.apprentices.filter(x => x !== aid);
  if (!Array.isArray(mm.graduated)) mm.graduated = [];
  mm.graduated.push(aid);
  mentorGraduates()[aid] = true; // 全局只毕业一次，换师父也不能再领
  mm.exp += 50;
  Gift.grantExpirable(mentorId, 100); // 出师奖励（师父）→ 限时钻
  store.saveSoon();
  return { ok: true, exp: mm.exp, level: mentorLevel(mm.exp) };
}

function mentorCompleteRequestKey(mentorId, apprenticeId) {
  return 'mc_' + crypto.createHash('sha256')
    .update(`${String(mentorId)}|${String(apprenticeId)}`).digest('hex').slice(0, 40);
}

function mentorCompletePlan(mentorId, apprenticeId, requestKey, at = Date.now()) {
  const mid = String(mentorId || ''), aid = String(apprenticeId || ''), key = String(requestKey || '');
  const platform = P();
  const replay = platform.mentorCompleteRequests && platform.mentorCompleteRequests[key];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const mm = platform.mentors[mid];
  if (!mm || !Array.isArray(mm.apprentices) || !mm.apprentices.includes(aid)) return { err: '没有这个徒弟' };
  if (!mm.accepted || !mm.accepted[aid]) return { err: '徒弟还未同意拜师' };
  if (mentorGraduates()[aid]) return { err: '该徒弟已出师，不能重复领取奖励' };
  const since = (mm.since && mm.since[aid]) || 0;
  if (at - since < MENTOR_MIN_MS) return { err: '师徒关系需满6小时才能出师' };
  const apprentice = profile(aid);
  if (levelOf(GLORY_LEVELS, apprentice.gloryExp) < 1 || apprentice.gloryExp < MENTOR_MIN_GLORY)
    return { err: '徒弟活跃度不足，暂不能出师' };
  const expectedMentor = cloneValue(mm), nextMentor = cloneValue(mm);
  nextMentor.apprentices = nextMentor.apprentices.filter(x => x !== aid);
  if (!Array.isArray(nextMentor.graduated)) nextMentor.graduated = [];
  nextMentor.graduated.push(aid);
  nextMentor.exp = (Number(nextMentor.exp) || 0) + 50;
  return { ok: true, expectedMentor, nextMentor, expectedGraduated: false,
    nextGraduated: true, amount: 100,
    response: { ok: true, exp: nextMentor.exp, level: mentorLevel(nextMentor.exp),
      rewardDiamonds: 100, requestId: key } };
}

async function mentorCompleteRemote(mentorId, apprenticeId, requestId) {
  const mid = String(mentorId || ''), aid = String(apprenticeId || '');
  const key = String(requestId || '').trim() || mentorCompleteRequestKey(mid, aid);
  const plan = mentorCompletePlan(mid, aid, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '师徒出师失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  const result = await persistence.atomicMentorComplete({
    uid: mid, publicId: PublicId.publicIdOf(store, mid), mentorId: mid, apprenticeId: aid,
    apprenticePublicId: PublicId.publicIdOf(store, aid), requestKey: key,
    expectedMentor: plan.expectedMentor, nextMentor: plan.nextMentor,
    expectedGraduated: plan.expectedGraduated, nextGraduated: plan.nextGraduated,
    amount: plan.amount, response: plan.response, at: Date.now(),
  });
  if (!result || !result.ok) return result || { err: '师徒出师失败' };
  if (result.mentor) P().mentors[mid] = cloneValue(result.mentor);
  if (result.graduated) mentorGraduates()[aid] = true;
  if (!P().mentorCompleteRequests || typeof P().mentorCompleteRequests !== 'object') P().mentorCompleteRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().mentorCompleteRequests[key] = cloneValue(base);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(mid, result.wallet);
  syncWalletProjection(mid, result.wallet, { persist: false });
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate, wallet: result.wallet || Gift.view(mid) };
}
function mentorLevel(exp) { return levelOf([0, 100, 300, 700, 1500], exp); }

// ---------------------------------------------------------------- 家族车队
function familyCreate(hostId, name) {
  const nm = String(name || '').trim();
  if (nm.length < 2 || nm.length > 8) return { err: '家族名需2-8字' };
  if (familyOf(hostId)) return { err: '你已经加入联盟，不能重复创建' };
  if (!profile(hostId).noble) return { err: '需要开通贵族才能创建家族' };
  const id = 'f' + Date.now().toString(36);
  P().families[id] = { id, name: nm, host: String(hostId), members: [String(hostId)], admins: [], gold: 0, coins: 0, active: 0 };
  familyTaskState(id);
  store.saveSoon();
  return { ok: true, id, name: nm };
}
function familyJoin(familyId, uid) {
  const f = P().families[String(familyId)];
  if (!f) return { err: '家族不存在' };
  if (familyOf(uid)) return { err: '你已经加入其他联盟' };
  if (f.members.includes(String(uid))) return { err: '已在家族中' };
  if (f.members.length >= 20) return { err: '家族已满' };
  f.members.push(String(uid));
  familyTaskState(f.id);
  store.saveSoon();
  return { ok: true, id: f.id, name: f.name, members: f.members.length };
}

function familyMembershipRequestKey(kind, uid, familyId, name, requestId) {
  const raw = String(requestId || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return (kind === 'create' ? 'fcr_' : 'fjn_') + crypto.createHash('sha256')
    .update(`${kind}|${String(uid)}|${String(familyId || '')}|${String(name || '')}`).digest('hex').slice(0, 40);
}

function familyCreatePlan(hostId, name, requestId, at = Date.now()) {
  const uid = String(hostId || ''), nm = String(name || '').trim();
  if (nm.length < 2 || nm.length > 8) return { err: '家族名需2-8字' };
  if (familyOf(uid)) return { err: '你已经加入联盟，不能重复创建' };
  if (!profile(uid).noble) return { err: '需要开通贵族才能创建家族' };
  const requestKey = familyMembershipRequestKey('create', uid, '', nm, requestId);
  // 把服务端 uid 纳入编号派生，避免不同用户使用相同 requestId 时互相制造编号冲突。
  const id = 'f' + crypto.createHash('sha256').update(`family_create:${uid}:${requestKey}`).digest('hex').slice(0, 24);
  return {
    ok: true, uid, requestKey, familyId: id, name: nm, at,
    response: { ok: true, id, name: nm },
    expectedProfile: cloneValue(profile(uid)),
    nextFamily: { id, name: nm, host: uid, members: [uid], admins: [], gold: 0, coins: 0, active: 0 },
  };
}

async function familyCreateRemote(hostId, name, requestId) {
  const plan = familyCreatePlan(hostId, name, requestId);
  if (!plan || !plan.ok) return plan || { err: '联盟创建失败' };
  const result = await persistence.atomicFamilyCreate({
    uid: plan.uid, publicId: PublicId.publicIdOf(store, plan.uid), familyId: plan.familyId,
    name: plan.name, requestKey: plan.requestKey, expectedProfile: plan.expectedProfile,
    nextFamily: plan.nextFamily,
    response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '联盟创建失败' };
  const family = result.family || plan.nextFamily;
  if (family && family.id) P().families[String(family.id)] = cloneValue(family);
  if (result.familyTask) P().familyTasks[plan.familyId] = cloneValue(result.familyTask);
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  if (!P().familyMembershipRequests || typeof P().familyMembershipRequests !== 'object') P().familyMembershipRequests = {};
  P().familyMembershipRequests[plan.requestKey] = cloneValue(base);
  return { ...base, duplicate: !!result.duplicate };
}

function familyJoinPlan(familyId, uid, requestId, at = Date.now()) {
  const id = String(familyId || ''), user = String(uid || ''), f = P().families[id];
  if (!f) return { err: '家族不存在' };
  if (familyOf(user)) return { err: '你已经加入其他联盟' };
  if (f.members.includes(user)) return { err: '已在家族中' };
  if (f.members.length >= 20) return { err: '家族已满' };
  const requestKey = familyMembershipRequestKey('join', user, id, '', requestId);
  const nextFamily = cloneValue(f);
  nextFamily.members.push(user);
  return { ok: true, uid: user, familyId: id, requestKey, at,
    response: { ok: true, id, name: f.name, members: nextFamily.members.length },
    expectedFamily: cloneValue(f), nextFamily };
}

async function familyJoinRemote(familyId, uid, requestId) {
  const plan = familyJoinPlan(familyId, uid, requestId);
  if (!plan || !plan.ok) return plan || { err: '加入联盟失败' };
  const result = await persistence.atomicFamilyJoin({
    uid: plan.uid, publicId: PublicId.publicIdOf(store, plan.uid), familyId: plan.familyId,
    requestKey: plan.requestKey, expectedFamily: plan.expectedFamily, nextFamily: plan.nextFamily,
    response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '加入联盟失败' };
  if (result.family && result.family.id) P().families[plan.familyId] = cloneValue(result.family);
  if (result.familyTask) P().familyTasks[plan.familyId] = cloneValue(result.familyTask);
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  if (!P().familyMembershipRequests || typeof P().familyMembershipRequests !== 'object') P().familyMembershipRequests = {};
  P().familyMembershipRequests[plan.requestKey] = cloneValue(base);
  return { ...base, duplicate: !!result.duplicate };
}

function familyActionRequestKey(familyId, uid, action, targetPublicId, requestId) {
  const raw = String(requestId || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'fma_' + crypto.createHash('sha256')
    .update(`${String(familyId)}|${String(uid)}|${String(action)}|${String(targetPublicId || '')}`).digest('hex').slice(0, 40);
}

function familyActionPlan(actorId, familyId, action, targetPublicId, requestId, at = Date.now()) {
  const user = String(actorId || ''), id = String(familyId || ''), op = String(action || '').trim();
  const f = P().families[id];
  if (!f || !Array.isArray(f.members)) return { err: '联盟不存在' };
  if (!['admin_add', 'admin_remove', 'kick', 'leave'].includes(op)) return { err: '联盟操作无效' };
  if (!f.members.includes(user)) return { err: '你不在这个联盟中' };
  const admins = Array.isArray(f.admins) ? f.admins.filter(x => f.members.includes(String(x))) : [];
  const host = String(f.host || ''), isHost = host === user, isAdmin = admins.includes(user);
  const targetUid = op === 'leave' ? user : PublicId.lookup(store, targetPublicId);
  if (!targetUid || !f.members.includes(String(targetUid))) return { err: '目标成员不存在' };
  if (op === 'leave' && isHost) return { err: '房主不能直接退出，请先移交联盟' };
  if (op === 'admin_add' || op === 'admin_remove') {
    if (!isHost) return { err: '只有联盟房主可以设置管理员' };
    if (String(targetUid) === host) return { err: '房主无需设置为管理员' };
  }
  if (op === 'kick') {
    if (!isHost && !isAdmin) return { err: '只有房主或联盟管理员可以踢出成员' };
    if (String(targetUid) === host) return { err: '不能踢出联盟房主' };
    if (!isHost && admins.includes(String(targetUid))) return { err: '管理员不能踢出其他管理员' };
    if (String(targetUid) === user) return { err: '请使用退出联盟' };
  }
  if (op === 'admin_add' && admins.includes(String(targetUid))) return { err: '该成员已经是管理员' };
  if (op === 'admin_remove' && !admins.includes(String(targetUid))) return { err: '该成员不是管理员' };
  if (op === 'admin_add' && admins.length >= 3) return { err: '联盟管理员名额已满' };
  const nextFamily = cloneValue(f);
  nextFamily.admins = admins.slice();
  if (op === 'admin_add') nextFamily.admins.push(String(targetUid));
  if (op === 'admin_remove' || op === 'kick' || op === 'leave') {
    nextFamily.admins = nextFamily.admins.filter(x => String(x) !== String(targetUid));
  }
  if (op === 'kick' || op === 'leave') {
    nextFamily.members = nextFamily.members.filter(x => String(x) !== String(targetUid));
  }
  const key = familyActionRequestKey(id, user, op, targetPublicId, requestId);
  const publicTarget = PublicId.publicIdOf(store, targetUid);
  return { ok: true, uid: user, familyId: id, action: op, targetUid: String(targetUid), targetPublicId: publicTarget,
    requestKey: key, at, expectedFamily: cloneValue(f), nextFamily,
    response: { ok: true, familyId: id, action: op, targetPublicId: publicTarget, members: nextFamily.members.length,
      admin: op === 'admin_add' } };
}

function familyMemberAction(actorId, familyId, action, targetPublicId, requestId) {
  const replayKey = familyActionRequestKey(familyId, actorId, action, targetPublicId, requestId);
  const replay = P().familyMembershipRequests && P().familyMembershipRequests[replayKey];
  if (replay) return { ...cloneValue(replay), duplicate: true };
  const plan = familyActionPlan(actorId, familyId, action, targetPublicId, requestId);
  if (!plan || !plan.ok) return plan || { err: '联盟成员操作失败' };
  P().families[plan.familyId] = plan.nextFamily;
  if (!P().familyMembershipRequests || typeof P().familyMembershipRequests !== 'object') P().familyMembershipRequests = {};
  P().familyMembershipRequests[plan.requestKey] = cloneValue(plan.response);
  store.saveSoon();
  return { ...plan.response, duplicate: false };
}

async function familyMemberActionRemote(actorId, familyId, action, targetPublicId, requestId) {
  const replayKey = familyActionRequestKey(familyId, actorId, action, targetPublicId, requestId);
  const replay = P().familyMembershipRequests && P().familyMembershipRequests[replayKey];
  if (replay) return { ...cloneValue(replay), duplicate: true };
  const plan = familyActionPlan(actorId, familyId, action, targetPublicId, requestId);
  if (!plan || !plan.ok) return plan || { err: '联盟成员操作失败' };
  const result = await persistence.atomicFamilyMemberAction({
    uid: plan.uid, publicId: PublicId.publicIdOf(store, plan.uid), familyId: plan.familyId,
    action: plan.action, targetUid: plan.targetUid, targetPublicId: plan.targetPublicId,
    requestKey: plan.requestKey, expectedFamily: plan.expectedFamily, nextFamily: plan.nextFamily,
    response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '联盟成员操作失败' };
  if (result.family && result.family.id) P().families[plan.familyId] = cloneValue(result.family);
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  if (!P().familyMembershipRequests || typeof P().familyMembershipRequests !== 'object') P().familyMembershipRequests = {};
  P().familyMembershipRequests[plan.requestKey] = cloneValue(base);
  return { ...base, duplicate: !!result.duplicate };
}

function familyMessageView(message) {
  const from = String(message && message.from || '');
  const p = store.getProfile(from) || {};
  return {
    messageId: String(message && message.messageId || ''),
    fromPublicId: PublicId.publicIdOf(store, from),
    fromName: String(p.name || '玩家').slice(0, 16),
    fromAvatar: String(p.avatar || ''),
    text: String(message && message.text || '').slice(0, 200),
    at: Number(message && message.at) || 0,
  };
}

function familyChatHistory(familyId, uid) {
  const f = P().families[String(familyId)], user = String(uid || '');
  if (!f || !Array.isArray(f.members) || !f.members.includes(user)) return { err: '你不在这个联盟中' };
  if (!Array.isArray(f.messages)) f.messages = [];
  return { ok: true, familyId: f.id,
    messages: f.messages.slice(-80).map(familyMessageView), family: familyView(f.id, user) };
}

function familyChatRequestKey(uid, familyId, clientMessageId, at, text) {
  const raw = String(clientMessageId || '').trim().slice(0, 80);
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'fcm_' + crypto.createHash('sha256')
    .update(`${String(uid)}|${String(familyId)}|${String(at)}|${String(text)}`).digest('hex').slice(0, 40);
}

function familyChatPlan(uid, rawText, clientMessageId, at = Date.now()) {
  const user = String(uid || ''), f = familyOf(user);
  if (!f) return { err: '请先加入联盟' };
  const text = String(rawText || '').trim().slice(0, 200);
  if (!text) return { err: '消息不能为空' };
  if (!Array.isArray(f.messages)) f.messages = [];
  const key = String(clientMessageId || '').trim().slice(0, 80);
  const requestKey = familyChatRequestKey(user, f.id, key, at, text);
  const saved = P().familyChatRequests && P().familyChatRequests[requestKey];
  if (saved && typeof saved === 'object') return { ok: true, replay: true, response: cloneValue(saved) };
  if (key) {
    const old = f.messages.find(x => x && x.from === user && x.clientMessageId === key);
    if (old) return { ok: true, replay: true, response: { ok: true, familyId: f.id, message: familyMessageView(old) } };
    if (f.messages.some(x => x && x.clientMessageId === key && x.from !== user)) return { err: '消息编号已被占用' };
  }
  const recent = (familyChatHits.get(user) || []).filter(x => at - x < 10000);
  if (recent.length >= 10) {
    familyChatHits.set(user, recent);
    return { err: '发送太快了，请稍后再试', code: 'rate_limited' };
  }
  recent.push(at); familyChatHits.set(user, recent);
  const checked = ContentPolicy.evaluate(text);
  if (checked.action !== 'allow') {
    const risk = checked.action === 'block' ? 'high' : 'review';
    security.record(checked.action === 'block' ? 'content_policy_blocked' : 'content_policy_review',
      checked.action === 'block' ? 'critical' : 'warn', null, {
        uid: user, target: `family:${f.id}`, channel: 'family_chat',
        category: checked.category, length: checked.length, digest: checked.digest,
      });
    void ReportService.create(user, `family:${f.id}`, `内容安全：${checked.reason}`, '联盟群聊内容审核', {
      category: checked.category, source: 'content_policy', risk,
    }, requestKey).catch(() => security.record('report_persist_failed', 'critical', null,
      { uid: user, category: checked.category, source: 'family_chat' }));
    return { err: checked.userMessage, code: checked.action === 'block' ? 'content_blocked' : 'content_review' };
  }
  const message = {
    messageId: 'fc_' + Number(at).toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
    clientMessageId: key, from: user, text: checked.displayText, at: Number(at) || Date.now(),
  };
  const expectedFamily = cloneValue(f), nextFamily = cloneValue(f);
  nextFamily.messages = Array.isArray(nextFamily.messages) ? nextFamily.messages : [];
  nextFamily.messages.push(message);
  if (nextFamily.messages.length > 200) nextFamily.messages.splice(0, nextFamily.messages.length - 200);
  return { ok: true, familyId: f.id, requestKey, expectedFamily, nextFamily, message,
    response: { ok: true, familyId: f.id, message: familyMessageView(message) } };
}

function familyChatSend(uid, rawText, clientMessageId) {
  const plan = familyChatPlan(uid, rawText, clientMessageId, Date.now());
  if (!plan || !plan.ok) return plan || { err: '群聊发送失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  P().families[String(plan.familyId)] = plan.nextFamily;
  store.saveSoon();
  return { ...plan.response, message: familyMessageView(plan.message) };
}

async function familyChatSendRemote(uid, rawText, clientMessageId) {
  const plan = familyChatPlan(uid, rawText, clientMessageId, Date.now());
  if (!plan || !plan.ok) return plan || { err: '群聊发送失败' };
  if (plan.replay) return { ...plan.response, duplicate: true };
  const result = await persistence.atomicFamilyChatSend({
    uid: String(uid), publicId: PublicId.publicIdOf(store, uid), familyId: plan.familyId,
    requestKey: plan.requestKey, expectedFamily: plan.expectedFamily, nextFamily: plan.nextFamily,
    message: plan.message, response: plan.response, at: plan.message.at,
  });
  if (!result || !result.ok) return result || { err: '群聊发送失败' };
  if (result.family) P().families[plan.familyId] = cloneValue(result.family);
  if (!P().familyChatRequests || typeof P().familyChatRequests !== 'object') P().familyChatRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().familyChatRequests[plan.requestKey] = cloneValue(base);
  return { ...base, duplicate: !!result.duplicate };
}

function familyOf(uid) {
  const id = String(uid || '');
  return Object.values(P().families || {}).find(f => f && Array.isArray(f.members) && f.members.includes(id)) || null;
}
function familyTaskState(familyId, targetPlatform = null) {
  const id = String(familyId || ''), day = taskDayKey();
  const platform = ensureStores(targetPlatform);
  const all = platform.familyTasks || (platform.familyTasks = {});
  let s = all[id] || (all[id] = { day, coins: 0, signins: {}, members: {}, spins: 0 });
  if (s.day !== day) {
    s.day = day; s.signins = {}; s.members = {};
  }
  if (!s.signins || typeof s.signins !== 'object') s.signins = {};
  if (!s.members || typeof s.members !== 'object') s.members = {};
  s.coins = Math.max(0, Number(s.coins || 0));
  s.spins = Math.max(0, Number(s.spins || 0));
  return s;
}
function familyTaskTick(uid, action, n) {
  const f = familyOf(uid);
  if (!f) return null;
  const state = familyTaskState(f.id), user = String(uid), delta = Math.max(0, Math.min(20, Math.floor(Number(n) || 1)));
  const member = state.members[user] || (state.members[user] = { done: {}, claimed: {} });
  if (!member.done || typeof member.done !== 'object') member.done = {};
  if (!member.claimed || typeof member.claimed !== 'object') member.claimed = {};
  const task = FAMILY_TASKS.find(x => x.id === String(action));
  if (!task) return null;
  const before = Number(member.done[task.id]) || 0;
  member.done[task.id] = Math.min(task.target, before + delta);
  if (member.done[task.id] >= task.target && !member.claimed[task.id]) {
    member.claimed[task.id] = Date.now();
    state.coins = Math.min(999999, state.coins + task.coins);
  }
  store.saveSoon();
  return { familyId: f.id, taskId: task.id, progress: member.done[task.id], target: task.target, coins: state.coins };
}
function familySign(familyId, uid) {
  const f = P().families[String(familyId)], user = String(uid || '');
  if (!f || !f.members.includes(user)) return { err: '你不在这个联盟中' };
  const s = familyTaskState(f.id);
  if (s.signins[user]) return { err: '今天已经签到过了' };
  s.signins[user] = Date.now();
  familyTaskTick(user, 'sign', 1);
  missionTick(user, 'familySign', 1);
  touchActivity(user, 2);
  store.saveSoon();
  return familyView(f.id, user);
}

function familySignRequestKey(familyId, uid) {
  return 'fsg_' + crypto.createHash('sha256')
    .update(`${String(familyId)}|${String(uid)}|${taskDayKey()}`).digest('hex').slice(0, 40);
}

function familySignPlan(familyId, uid, requestKey, at = Date.now()) {
  const id = String(familyId || ''), user = String(uid || ''), key = String(requestKey || '');
  const platform = P(), replay = platform.familySignRequests && platform.familySignRequests[key];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const f = platform.families[id];
  if (!f || !Array.isArray(f.members) || !f.members.includes(user)) return { err: '你不在这个联盟中' };
  const expectedFamilyState = cloneValue(familyTaskState(id));
  if (expectedFamilyState.signins[user]) return { err: '今天已经签到过了' };
  const nextFamilyState = cloneValue(expectedFamilyState);
  nextFamilyState.signins[user] = at;
  if (!nextFamilyState.members || typeof nextFamilyState.members !== 'object') nextFamilyState.members = {};
  const member = nextFamilyState.members[user] || (nextFamilyState.members[user] = { done: {}, claimed: {} });
  if (!member.done || typeof member.done !== 'object') member.done = {};
  if (!member.claimed || typeof member.claimed !== 'object') member.claimed = {};
  const signTask = FAMILY_TASKS.find(x => x.id === 'sign');
  member.done.sign = Math.min(signTask.target, (Number(member.done.sign) || 0) + 1);
  if (member.done.sign >= signTask.target && !member.claimed.sign) {
    member.claimed.sign = at;
    nextFamilyState.coins = Math.min(999999, Number(nextFamilyState.coins || 0) + signTask.coins);
  }
  const expectedProfile = cloneValue(profile(user)), nextProfile = cloneValue(expectedProfile);
  const mission = missionState(nextProfile);
  const missionItem = missionCatalog(user, nextProfile).find(x => x.id === 'familySign');
  if (missionItem) mission.done.familySign = Math.min(missionItem.target, (Number(mission.done.familySign) || 0) + 1);
  touchActivityProfile(nextProfile, 2);
  return { ok: true, at, expectedFamilyState, nextFamilyState, expectedProfile, nextProfile,
    response: { ok: true, requestId: key } };
}

async function familySignRemote(familyId, uid, requestId) {
  const id = String(familyId || ''), user = String(uid || ''), key = String(requestId || '').trim() || familySignRequestKey(id, user);
  const plan = familySignPlan(id, user, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '联盟签到失败' };
  if (plan.replay) return { ...plan.response, duplicate: true, family: familyView(id, user) };
  const result = await persistence.atomicFamilySign({
    uid: user, publicId: PublicId.publicIdOf(store, user), familyId: id, requestKey: key,
    expectedFamilyState: plan.expectedFamilyState, nextFamilyState: plan.nextFamilyState,
    expectedProfile: plan.expectedProfile, nextProfile: plan.nextProfile,
    response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '联盟签到失败' };
  if (!P().familyTasks || typeof P().familyTasks !== 'object') P().familyTasks = {};
  if (result.familyState) P().familyTasks[id] = cloneValue(result.familyState);
  if (result.profile) P().profiles[user] = cloneValue(result.profile);
  if (!P().familySignRequests || typeof P().familySignRequests !== 'object') P().familySignRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().familySignRequests[key] = cloneValue(base);
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate, family: familyView(id, user) };
}

function familyView(familyId, uid) {
  const f = P().families[String(familyId)], user = String(uid || '');
  if (!f) return null;
  const s = familyTaskState(f.id), member = s.members[user] || { done: {}, claimed: {} };
  const signedCount = f.members.filter(x => !!s.signins[x]).length;
  // 联盟是关系网的一部分，但终端不需要知道内部 UID。只返回公开开麦号、昵称、
  // 头像和今日签到状态；host/memberIds 永远不出服务端边界。
  const admins = Array.isArray(f.admins) ? f.admins.map(String) : [];
  const memberList = f.members.slice(0, 20).map(memberId => {
    const p = store.getProfile(memberId) || {};
    return {
      publicId: PublicId.publicIdOf(store, memberId),
      name: String(p.name || '玩家').slice(0, 16),
      avatar: String(p.avatar || ''),
      isHost: String(memberId) === String(f.host),
      isAdmin: admins.includes(String(memberId)),
      signedToday: !!s.signins[memberId],
    };
  });
  return { id: f.id, name: f.name, hostPublicId: PublicId.publicIdOf(store, f.host),
    members: f.members.length, memberList,
    coins: s.coins, signedCount, requiredSignins: Math.max(1, Math.ceil(f.members.length * 0.5)),
    signedToday: !!s.signins[user], canManage: String(f.host) === user || admins.includes(user),
    tasks: FAMILY_TASKS.map(t => ({ ...t, progress: Math.min(t.target, Number(member.done[t.id]) || 0),
      claimed: !!member.claimed[t.id], done: (Number(member.done[t.id]) || 0) >= t.target })),
    spin: { cost: FAMILY_SPIN_COST, eligible: signedCount >= Math.max(1, Math.ceil(f.members.length * 0.5)) && s.coins >= FAMILY_SPIN_COST,
      odds: FAMILY_SPIN_REWARDS.map(x => ({ id: x.id, name: x.name, bps: x.bps })) } };
}
function familyHome(uid) {
  const f = familyOf(uid);
  return f ? familyView(f.id, uid) : null;
}
function familySpin(familyId, uid, requestId) {
  const id = String(familyId || ''), user = String(uid || '');
  if (!id || !user) return { err: '联盟或用户无效' };
  const key = String(requestId || '').trim() || 'internal_' + crypto.randomBytes(16).toString('hex');
  const result = Gift.localWalletAction(user, 0, 'family_spin', key, id, (platform, wallet) => {
    const target = ensureStores(platform), family = target.families[id];
    if (!family || !Array.isArray(family.members) || !family.members.includes(user)) return { err: '你不在这个联盟中' };
    const s = familyTaskState(id, target), required = Math.max(1, Math.ceil(family.members.length * 0.5));
    const signedCount = family.members.filter(memberId => !!s.signins[memberId]).length;
    if (signedCount < required) return { err: `今日签到人数不足，需要${required}人` };
    if (s.coins < FAMILY_SPIN_COST) return { err: '联盟币不足，请先完成联盟任务' };
    s.coins -= FAMILY_SPIN_COST;
    const roll = crypto.randomInt(10000);
    let cursor = 0, reward = FAMILY_SPIN_REWARDS[FAMILY_SPIN_REWARDS.length - 1];
    for (const item of FAMILY_SPIN_REWARDS) { cursor += item.bps; if (roll < cursor) { reward = item; break; } }
    const p = profile(user, target);
    let granted = {};
    if (reward.kind === 'diamonds') {
      wallet.expirable = (Number(wallet.expirable) || 0) + reward.amount;
      if (!wallet.expireAt) wallet.expireAt = Date.now() + Gift.EXPIRE_MS;
      target.walletLedger = Array.isArray(target.walletLedger) ? target.walletLedger : [];
      target.walletLedger.push({ ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid: user,
        bucket: 'expirable', delta: reward.amount,
        reference: `family_spin:${id}:${key}:reward`, kind: 'family_spin_reward',
        counterpartUid: '', meta: { rewardId: reward.id }, at: Date.now() });
      granted = { expirable: wallet.expirable, expireAt: wallet.expireAt };
    } else if (reward.kind === 'tickets') {
      const before = Math.max(0, Math.min(20, Math.trunc(Number(p.freeGiftTickets) || 0)));
      p.freeGiftTickets = Math.min(20, before + reward.amount);
      wallet.freeGiftTickets = p.freeGiftTickets;
      const delta = p.freeGiftTickets - before;
      if (delta > 0) {
        target.walletLedger = Array.isArray(target.walletLedger) ? target.walletLedger : [];
        target.walletLedger.push({ ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid: user,
          bucket: 'free_gift_ticket', delta, reference: `family_spin:${id}:${key}:reward`,
          kind: 'family_spin_reward', counterpartUid: '', meta: { rewardId: reward.id }, at: Date.now() });
      }
      granted = { tickets: p.freeGiftTickets };
    } else if (reward.kind === 'badge') {
      p.temporaryAssets.family_badge = { id: 'family_badge', name: '联盟徽章', type: 'badge', expiresAt: Date.now() + reward.amount };
      granted = { asset: p.temporaryAssets.family_badge };
    }
    s.spins += 1;
    if (target.walletLedger.length > 20000) target.walletLedger.splice(0, target.walletLedger.length - 20000);
    return { reward: { id: reward.id, name: reward.name, oddsBps: reward.bps }, ...granted };
  });
  if (!result || !result.ok) return { err: result && result.err || '联盟扭蛋失败' };
  return { ...result, duplicate: !!result.duplicate, family: familyView(id, user) };
}

function familySpinRequestKey(familyId, uid) {
  return 'fs_' + crypto.createHash('sha256')
    .update(`${String(familyId)}|${String(uid)}`).digest('hex').slice(0, 40);
}

function familySpinPlan(familyId, uid, requestKey, at = Date.now()) {
  const id = String(familyId || ''), user = String(uid || ''), key = String(requestKey || '');
  const platform = P(), replay = platform.familySpinRequests && platform.familySpinRequests[key];
  if (replay && typeof replay === 'object') return { ok: true, replay: true, response: cloneValue(replay) };
  const f = platform.families[id];
  if (!f || !Array.isArray(f.members) || !f.members.includes(user)) return { err: '你不在这个联盟中' };
  const s = familyTaskState(id), required = Math.max(1, Math.ceil(f.members.length * 0.5));
  const signedCount = f.members.filter(memberId => !!s.signins[memberId]).length;
  if (signedCount < required) return { err: `今日签到人数不足，需要${required}人` };
  if (s.coins < FAMILY_SPIN_COST) return { err: '联盟币不足，请先完成联盟任务' };
  const expectedFamilyState = cloneValue(s), nextFamilyState = cloneValue(s);
  nextFamilyState.coins -= FAMILY_SPIN_COST;
  nextFamilyState.spins = (Number(nextFamilyState.spins) || 0) + 1;
  const roll = crypto.randomInt(10000);
  let cursor = 0, reward = FAMILY_SPIN_REWARDS[FAMILY_SPIN_REWARDS.length - 1];
  for (const item of FAMILY_SPIN_REWARDS) { cursor += item.bps; if (roll < cursor) { reward = item; break; } }
  const expectedProfile = cloneValue(profile(user)), nextProfile = cloneValue(expectedProfile);
  if (!nextProfile.temporaryAssets || typeof nextProfile.temporaryAssets !== 'object') nextProfile.temporaryAssets = {};
  if (reward.kind === 'tickets') {
    nextProfile.freeGiftTickets = Math.min(20, (Number(nextProfile.freeGiftTickets) || 0) + reward.amount);
  } else if (reward.kind === 'badge') {
    nextProfile.temporaryAssets.family_badge = { id: 'family_badge', name: '联盟徽章', type: 'badge', expiresAt: at + reward.amount };
  }
  return { ok: true, at, expectedFamilyState, nextFamilyState, expectedProfile, nextProfile, reward,
    response: { ok: true, reward: { id: reward.id, name: reward.name, oddsBps: reward.bps }, requestId: key } };
}

async function familySpinRemote(familyId, uid, requestId) {
  const id = String(familyId || ''), user = String(uid || ''), key = String(requestId || '').trim() || familySpinRequestKey(id, user);
  const plan = familySpinPlan(id, user, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '联盟扭蛋失败' };
  if (plan.replay) return { ...plan.response, duplicate: true, family: familyView(id, user) };
  const result = await persistence.atomicFamilySpin({
    uid: user, publicId: PublicId.publicIdOf(store, user), familyId: id, requestKey: key,
    expectedFamilyState: plan.expectedFamilyState, nextFamilyState: plan.nextFamilyState,
    expectedProfile: plan.expectedProfile, nextProfile: plan.nextProfile,
    reward: plan.reward, response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '联盟扭蛋失败' };
  if (!P().familyTasks || typeof P().familyTasks !== 'object') P().familyTasks = {};
  if (result.familyState) P().familyTasks[id] = cloneValue(result.familyState);
  if (result.profile) P().profiles[user] = cloneValue(result.profile);
  if (!P().familySpinRequests || typeof P().familySpinRequests !== 'object') P().familySpinRequests = {};
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  P().familySpinRequests[key] = cloneValue(base);
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(user, result.wallet);
  syncWalletProjection(user, result.wallet, { persist: false });
  store.saveSoon();
  return { ...base, duplicate: !!result.duplicate, family: familyView(id, user), wallet: result.wallet || Gift.view(user) };
}

// ---------------------------------------------------------------- 守护
function guardSet(from, to, days, requestKey, options = {}) {
  if (!from || !to || String(from) === String(to)) return { err: '守护对象无效' };
  const d = Math.trunc(Number(days));
  if (![1, 7, 30].includes(d)) return { err: '请选择1/7/30天' };
  const ageGate = AgePolicy.relationshipGate(store, from, to);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const key = String(requestKey || '').trim() || (options.requireRequestKey
    ? '' : 'internal_' + crypto.randomBytes(16).toString('hex'));
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的守护请求号重试' };
  const cost = d * 100;
  const result = Gift.localWalletAction(from, cost, 'guard_set', key, `${String(to)}:${d}`,
    (platform, wallet) => {
      const target = ensureStores(platform), relationKey = key2(from, to);
      const current = target.guards[relationKey] || { from: String(from), to: String(to), until: 0 };
      current.until = Math.max(Number(current.until) || 0, Date.now()) + d * 86400000;
      target.guards[relationKey] = current;
      return { until: current.until, cost };
    }, { spendExpirable: false });
  if (!result || !result.ok) return { err: result && result.err || '守护设置失败' };
  return { ok: true, duplicate: !!result.duplicate, until: Number(result.until) || 0,
    cost, wallet: result.wallet || Gift.view(from) };
}

async function guardSetAsync(from, to, days, requestKey) {
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicGuardSet !== 'function') {
    return guardSet(from, to, days, requestKey, { requireRequestKey: true });
  }
  const a = String(from || ''), b = String(to || ''), key = String(requestKey || '').trim();
  if (!a || !b || a === b) return { err: '守护对象无效' };
  const ageGate = AgePolicy.relationshipGate(store, a, b);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的守护请求号重试' };
  const result = await persistence.atomicGuardSet({
    fromUid: a, toUid: b, fromPublicId: PublicId.publicIdOf(store, a),
    toPublicId: PublicId.publicIdOf(store, b), days, requestKey: key,
  });
  if (!result || !result.ok) return result || { err: '守护设置失败' };
  if (result.guard) P().guards[key2(a, b)] = result.guard;
  if (result.wallet) syncWalletProjection(a, result.wallet);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, until: Number(result.until || (result.guard && result.guard.until)) || 0,
    cost: Number(result.cost) || Math.trunc(Number(days) || 0) * 100, wallet: Gift.view(a) };
}
function guardView(uid) {
  const list = [];
  for (const g of Object.values(P().guards)) {
    if (g.until > Date.now() && (g.from === String(uid) || g.to === String(uid))) {
      list.push({ fromPublicId: PublicId.publicIdOf(store, g.from),
        toPublicId: PublicId.publicIdOf(store, g.to), until: Number(g.until) || 0 });
    }
  }
  return list;
}

// ---------------------------------------------------------------- 称号
function titleWear(id, zone, title) {
  if (!['home', 'room', 'wolf', 'turtle'].includes(zone)) return { err: '展示区无效' };
  const p = profile(id);
  if (title && !p.titles.includes(String(title))) return { err: '尚未获得该称号' };
  p.wearing[zone] = String(title || '');
  store.saveSoon();
  return { ok: true, wearing: p.wearing };
}
function titleGrant(id, title) {
  const t = String(title || '').slice(0, MAX_TITLE_LEN);
  if (!t || !TITLES.includes(t)) return false;
  const p = profile(id);
  if (p.titles.includes(t)) return false;
  p.titles.push(t); store.saveSoon(); return true;
}

// ---------------------------------------------------------------- 贵族
function nobleOpen(id, requestKey, options = {}) {
  const key = String(requestKey || '').trim() || (options.requireRequestKey
    ? '' : 'internal_' + crypto.randomBytes(16).toString('hex'));
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的贵族开通请求号重试' };
  const current = profile(id);
  const prior = P().walletActions && P().walletActions[`${String(id)}|noble_open|${key}`];
  if (current.noble && !prior) return { err: '已经是贵族' };
  const result = Gift.localWalletAction(id, NOBILITY.price, 'noble_open', key, 'nobility_v1', (platform, wallet) => {
    const current = profile(id, platform);
    if (current.noble) return { err: '已经是贵族' };
    current.noble = true;
    current.nobleExp = Math.max(Number(current.nobleExp) || 0, NOBILITY.price);
    current.sign.cards = Math.min(10, (Number(current.sign.cards) || 0) + 2);
    return { signCards: current.sign.cards, nobleExp: current.nobleExp, diamonds: wallet.diamonds };
  }, { spendExpirable: false });
  if (!result || !result.ok) return { err: result && result.err || '贵族开通失败' };
  return { ok: true, duplicate: !!result.duplicate, diamonds: result.wallet.diamonds,
    signCards: result.signCards, nobleExp: result.nobleExp };
}

async function nobleOpenAsync(id, requestKey) {
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicNobleOpen !== 'function') {
    return nobleOpen(id, requestKey, { requireRequestKey: true });
  }
  const uid = String(id || ''), key = String(requestKey || '').trim();
  if (!uid) return { err: '用户身份无效' };
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(key)) return { err: '请使用新的贵族开通请求号重试' };
  const result = await persistence.atomicNobleOpen({
    uid, publicId: PublicId.publicIdOf(store, uid), cost: NOBILITY.price, requestKey: key,
  });
  if (!result || !result.ok) return result || { err: '贵族开通失败' };
  const p = profile(uid);
  p.noble = !!result.noble;
  p.nobleExp = Math.max(Number(p.nobleExp) || 0, Number(result.nobleExp) || 0);
  p.sign.cards = Math.max(Number(p.sign.cards) || 0, Number(result.signCards) || 0);
  if (result.wallet) syncWalletProjection(uid, result.wallet);
  store.saveSoon();
  return { ok: true, duplicate: !!result.duplicate, diamonds: Gift.view(uid).diamonds,
    signCards: p.sign.cards, nobleExp: p.nobleExp };
}

module.exports = {
  // 配置/工具
  VIP_LEVELS, POP_LEVELS, GLORY_LEVELS, ROOM_LEVELS, INTIMACY_DEGREE, DEGREE_NAME,
  NOBILITY_LEVELS,
  TITLES, levelOf, nextOf, dayKey, key2,
  // 档案/经济
  profile, viewProfile, publicProfile, touchActivity, exchange, exchangeAsync,
  // 亲密
  intimacy, addIntimacy, relationView, relationshipView, relationshipLinks, signinRoom,
  relationshipApplication, relationshipAccept, relationshipReject, relationshipActionPlan, relationshipActionRemote,
  weddingCreate, weddingInvite, weddingRespond, weddingStart, weddingForUser, weddingActionPlan, weddingActionRemote,
  // 关系资产
  ringCatalogView, ringBuy, ringBind, ringUpgrade, ringInventoryView, giftRingDrop, relationshipSummary,
  // 装扮资产
  assetCatalogView, assetInventoryView, assetBuy, assetBuyAsync, assetWear,
  roomLike, roomLikeView,
  roomStatsView, roomGiftEvent, roomRedPacketsView, redPacketOpen,
  roomActivityPush, roomActivityView,
  roomLikeChestView, roomLikeChestStart, roomLikeChestClaim,
  // 房间等级
  roomLevel, addRoomExp, roomLevelView, reconcileRoomEconomy, roomBenefits, roomLikePlan,
  // 签到 / 任务
  signDo, signReSign, tomorrowReward, chestProgress, chestClaim, taskDayKey,
  mentorAccept,
  missionsView, missionTick, missionClaim, DAILY_MISSIONS, RANDOM_MISSIONS,
  companionStatus, companionSessionEnd, COMPANION_MILESTONES, freeGiftClaim, consumeFreeGift,
  syncWalletProjection,
  // 粉丝团
  fansJoin, fansSign, fansRank,
  // 师徒
  mentorApply, mentorComplete, mentorLevel,
  // 家族
  familyCreate, familyJoin, familyMemberAction, familyOf, familyHome, familySign, familySpin,
  familyChatHistory, familyChatSend, familyChatSendRemote,
  familyTaskTick, FAMILY_TASKS, FAMILY_SPIN_REWARDS,
  grantActivityReward,
  // 守护
  guardSet, guardSetAsync, guardView,
  // 称号
  titleWear, titleGrant,
  // 贵族
  nobleOpen, nobleOpenAsync,
  attachActivityEngine,
  makeHandler,
};

function attachActivityEngine(engine) { activityEngine = engine || null; }

// ---------------------------------------------------------------- 协议处理器
function makeHandler(rooms, sessions, injectedActivityEngine, options = {}) {
  if (injectedActivityEngine) activityEngine = injectedActivityEngine;
  const ensureCeremonyRoom = options && typeof options.ensureWeddingRoom === 'function'
    ? options.ensureWeddingRoom : null;
  return function handlePlatform(ws, s, m) {
    const send = (o) => ws.send(JSON.stringify(o));
    const broadcastFamilyMessage = (familyId, message) => {
      const f = P().families[String(familyId)];
      if (!f || !Array.isArray(f.members) || !sessions || !sessions.values) return;
      const payload = JSON.stringify({ t: 'family_chat_message', familyId: String(f.id), message });
      for (const member of sessions.values()) {
        if (f.members.includes(String(member.id)) && member.ws && member.ws.readyState === 1) {
          try { member.ws.send(payload); } catch (_) { }
        }
      }
    };
    // 公开资料/关系入口优先使用开麦号；uid 只为旧客户端兼容，绝不作为新的客户端读模型字段。
    const targetUser = () => {
      const publicId = String(m.publicId || m.targetPublicId || m.toPublicId || '').trim();
      if (publicId) return PublicId.lookup(store, publicId) || '';
      return String(m.uid || '').trim();
    };
    switch (m.t) {
      case 'activity_home': {
        const activities = activityEngine ? activityEngine.home(s.id, { tenantId: 'kaimaila' }) : [];
        send({ t: 'activity_home', activities, count: activities.length });
        return true;
      }
      case 'activity_get': {
        const view = activityEngine ? activityEngine.publicSnapshot(s.id, String(m.activityId || '')) : null;
        send(view ? { t: 'activity_get', ...view } : { t: 'err', code: 'activity_not_found', msg: '活动不存在或已结束' });
        return true;
      }
      case 'activity_claim': {
        if (!activityEngine) { send({ t: 'err', msg: '活动服务暂不可用' }); return true; }
        const work = () => activityRewardAsync(s.id, 'claim', String(m.activityId || ''),
          String(m.taskId || ''), m.requestId)
          .then(r => send(r.err ? { t: 'err', code: 'activity_claim_failed', msg: r.err }
            : { t: 'activity_claim_ok', activityId: m.activityId, taskId: m.taskId, ...r }))
          .catch(() => send({ t: 'err', code: 'activity_claim_failed', msg: '活动奖励失败，请稍后重试' }));
        if (persistence.remoteAuthoritative === true) enqueueActivityMutation(s.id, work);
        else work();
        return true;
      }
      case 'activity_draw': {
        if (!activityEngine) { send({ t: 'err', msg: '活动服务暂不可用' }); return true; }
        const work = () => activityRewardAsync(s.id, 'draw', String(m.activityId || ''), '', m.requestId)
          .then(r => send(r.err ? { t: 'err', code: 'activity_draw_failed', msg: r.err }
            : { t: 'activity_draw_ok', activityId: m.activityId, ...r }))
          .catch(() => send({ t: 'err', code: 'activity_draw_failed', msg: '活动奖励失败，请稍后重试' }));
        if (persistence.remoteAuthoritative === true) enqueueActivityMutation(s.id, work);
        else work();
        return true;
      }
      case 'platform_home': { // 一次性拉全部身份数据，客户端进入即刷新
        send({ t: 'platform_home',
          profile: viewProfile(s.id),
          room: s.roomId ? roomLevelView(s.roomId) : null,
          guards: guardView(s.id),
          fans: s.roomId ? { rank: fansRank(s.roomId), mine: (P().fans[String(s.roomId)] || {})[String(s.id)] || null } : null,
          missions: missionsView(s.id),
          family: familyHome(s.id),
          chest: chestProgress(s.id),
          tomorrowReward: tomorrowReward(s.id),
        });
        return true;
      }
      case 'mission_claim': {
        const key = String(m.key || ''), requestId = m.requestId || m.clientOrderId;
        if (persistence.remoteAuthoritative === true) {
          const work = () => dailyRewardAsync(s.id, 'mission', key, requestId)
            .then(r => send(r.err ? { t: 'err', code: 'daily_reward_failed', msg: r.err }
              : { t: 'mission_claim_ok', key, ...r }))
            .catch(() => send({ t: 'err', code: 'daily_reward_failed', msg: '任务奖励失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = missionClaim(s.id, key, requestId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'mission_claim_ok', key, ...r });
        }
        return true;
      }
      case 'chest_claim': {
        const tier = String(m.tier || ''), requestId = m.requestId || m.clientOrderId;
        if (persistence.remoteAuthoritative === true) {
          const work = () => dailyRewardAsync(s.id, 'chest', tier, requestId)
            .then(r => send(r.err ? { t: 'err', code: 'daily_reward_failed', msg: r.err }
              : { t: 'chest_claim_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'daily_reward_failed', msg: '宝箱奖励失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = chestClaim(s.id, tier, requestId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'chest_claim_ok', ...r });
        }
        return true;
      }
      case 'wallet_exchange': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => exchangeAsync(s.id, m.diamonds, m.clientOrderId || m.requestId)
            .then(r => send(r.err ? { t: 'err', code: 'wallet_exchange_failed', msg: r.err } : { t: 'wallet_exchange_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'wallet_exchange_failed', msg: '兑换失败' }));
          s.exchangeTail = (s.exchangeTail || Promise.resolve()).then(work);
        } else {
          const r = exchange(s.id, m.diamonds, m.clientOrderId || m.requestId, { requireRequestKey: true });
          send(r.err ? { t: 'err', msg: r.err } : { t: 'wallet_exchange_ok', ...r });
        }
        return true;
      }
      case 'intimacy_get': {
        const to = targetUser();
        send({ t: 'intimacy', publicId: PublicId.publicIdOf(store, to), ...relationView(s.id, to) });
        return true;
      }
      case 'intimacy_signin': {
        const r = signinRoom(s.id, targetUser());
        send(r.err ? { t: 'err', msg: r.err } : { t: 'intimacy_signin_ok', ...r });
        return true;
      }
      case 'relationship_get': {
        const uid = targetUser();
        send({ t: 'relationship', publicId: PublicId.publicIdOf(store, uid), ...relationshipView(s.id, uid) });
        return true;
      }
      case 'relationship_apply': {
        const uid = targetUser(), type = String(m.type || ''), requestKey = m.requestId || m.clientOrderId;
        const finish = r => {
          send(r.err ? { t: 'err', requestId: requestKey, msg: r.err } : { t: 'relationship_apply_ok', publicId: PublicId.publicIdOf(store, uid), type, ...r, requestId: requestKey });
          if (r.ok) {
            store.notify(uid, 'relationship_apply', {
              fromPublicId: PublicId.publicIdOf(store, s.id), fromName: s.name || '玩家',
              type, at: Date.now(),
            });
          }
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRelationshipAction === 'function') {
          const work = () => relationshipActionRemote(s.id, uid, 'apply', type, requestKey).then(finish)
            .catch(() => finish({ err: '关系申请失败，请稍后重试' }));
          s.relationshipActionTail = (s.relationshipActionTail || Promise.resolve()).then(work);
        } else finish(relationshipApplication(s.id, uid, type));
        return true;
      }
      case 'relationship_accept': {
        const uid = targetUser(), requestKey = m.requestId || m.clientOrderId;
        const finish = r => {
          send(r.err ? { t: 'err', requestId: requestKey, msg: r.err } : { t: 'relationship_accept_ok', publicId: PublicId.publicIdOf(store, uid), ...r, requestId: requestKey });
          if (r.ok) store.notify(uid, 'relationship_accept', { fromPublicId: PublicId.publicIdOf(store, s.id), type: r.type, at: Date.now() });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRelationshipAction === 'function') {
          const work = () => relationshipActionRemote(s.id, uid, 'accept', '', requestKey).then(finish)
            .catch(() => finish({ err: '关系确认失败，请稍后重试' }));
          s.relationshipActionTail = (s.relationshipActionTail || Promise.resolve()).then(work);
        } else finish(relationshipAccept(s.id, uid));
        return true;
      }
      case 'relationship_reject': {
        const uid = targetUser(), requestKey = m.requestId || m.clientOrderId;
        const finish = r => {
          send(r.err ? { t: 'err', requestId: requestKey, msg: r.err } : { t: 'relationship_reject_ok', publicId: PublicId.publicIdOf(store, uid), ...r, requestId: requestKey });
          if (r.ok) store.notify(uid, 'relationship_reject', { fromPublicId: PublicId.publicIdOf(store, s.id), type: r.type, at: Date.now() });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRelationshipAction === 'function') {
          const work = () => relationshipActionRemote(s.id, uid, 'reject', '', requestKey).then(finish)
            .catch(() => finish({ err: '关系拒绝失败，请稍后重试' }));
          s.relationshipActionTail = (s.relationshipActionTail || Promise.resolve()).then(work);
        } else finish(relationshipReject(s.id, uid));
        return true;
      }
      case 'auction_list': {
        const requestedStatus = String(m.status || '').trim().toUpperCase();
        const status = ['ACTIVE', 'SETTLED'].includes(requestedStatus) ? requestedStatus : '';
        send({ t: 'auction_list', auctions: RelationAuction.list(status ? { status } : {}) });
        return true;
      }
      case 'auction_get': {
        const auction = RelationAuction.getPublic(m.auctionId);
        send(auction ? { t: 'auction', auction } : { t: 'err', msg: '关系拍卖不存在' });
        return true;
      }
      case 'auction_bid': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => RelationAuction.bidAsync(s.id, m.auctionId, m.amount, m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'auction_bid_failed', msg: r.err, auction: r.auction, wallet: r.wallet } : { t: 'auction_bid_ok', ...r }))
            .catch(error => send({ t: 'err', code: 'auction_bid_failed', msg: '竞价处理失败' }));
          s.auctionBidTail = (s.auctionBidTail || Promise.resolve()).then(work);
        } else {
          const r = RelationAuction.bid(s.id, m.auctionId, m.amount, m.clientOrderId);
          send(r.err ? { t: 'err', code: 'auction_bid_failed', msg: r.err, auction: r.auction, wallet: r.wallet } : { t: 'auction_bid_ok', ...r });
        }
        return true;
      }
      case 'auction_claim': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => RelationAuction.claimAsync(s.id, m.auctionId, m.clientOrderId || m.requestId)
            .then(r => send(r.err ? { t: 'err', code: 'auction_claim_failed', msg: r.err }
              : { t: 'auction_claim_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'auction_claim_failed', msg: '关系领取失败，请稍后重试' }));
          s.auctionConsentTail = (s.auctionConsentTail || Promise.resolve()).then(work);
        } else {
          const r = RelationAuction.claim(s.id, m.auctionId);
          send(r.err ? { t: 'err', code: 'auction_claim_failed', msg: r.err } : { t: 'auction_claim_ok', ...r });
        }
        return true;
      }
      case 'auction_offer_respond': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => RelationAuction.respondAsync(s.id, m.auctionId, m.accept !== false,
            m.clientOrderId || m.requestId)
            .then(r => send(r.err ? { t: 'err', code: 'auction_offer_failed', msg: r.err }
              : { t: 'auction_offer_respond_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'auction_offer_failed', msg: '关系邀请处理失败，请稍后重试' }));
          s.auctionConsentTail = (s.auctionConsentTail || Promise.resolve()).then(work);
          return true;
        }
        const r = RelationAuction.respond(s.id, m.auctionId, m.accept !== false, ({ winnerUid, targetUid, relationType }) => {
          // CP/兄弟仍复用原有互关、亲密和“一人一段”的关系规则；
          // 拍卖只提供邀请来源，不能绕过这些约束。其它关系类型先完成
          // 服务端同意凭证，后续由对应领域模块继续消费该凭证。
          if (!['cp', 'brother'].includes(relationType)) return { ok: true, consented: true };
          const applied = relationshipApplication(winnerUid, targetUid, relationType);
          if (!applied.ok) return applied;
          const accepted = relationshipAccept(targetUid, winnerUid);
          return accepted.ok ? { ok: true, relationship: accepted.view } : accepted;
        });
        send(r.err ? { t: 'err', code: 'auction_offer_failed', msg: r.err } : { t: 'auction_offer_respond_ok', ...r });
        return true;
      }
      case 'wedding_get':
        send({ t: 'wedding', weddings: weddingForUser(s.id) });
        return true;
      case 'wedding_create': {
        const partner = m.publicId ? PublicId.lookup(store, m.publicId) : String(m.uid || '');
        const finish = r => {
          send(r.err ? { t: 'err', msg: r.err } : { t: 'wedding_create_ok', ...r });
          if (r.ok) store.notify(partner, 'wedding_created', { weddingId: r.wedding.id,
            fromPublicId: PublicId.publicIdOf(store, s.id), at: Date.now() });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicWeddingAction === 'function') {
          const work = () => weddingActionRemote(s.id, 'create', { partnerUid: partner }, m.requestId || m.clientOrderId)
            .then(finish).catch(() => finish({ err: '婚礼创建失败，请稍后重试' }));
          s.weddingActionTail = (s.weddingActionTail || Promise.resolve()).then(work);
        } else finish(weddingCreate(s.id, partner));
        return true;
      }
      case 'wedding_invite': {
        const target = m.publicId ? PublicId.lookup(store, m.publicId) : String(m.uid || '');
        const role = String(m.role || ''), weddingId = String(m.weddingId || '');
        const finish = r => {
          send(r.err ? { t: 'err', msg: r.err } : { t: 'wedding_invite_ok', ...r });
          if (r.ok) store.notify(target, 'wedding_invite', { weddingId, fromPublicId: PublicId.publicIdOf(store, s.id), role, at: Date.now() });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicWeddingAction === 'function') {
          const work = () => weddingActionRemote(s.id, 'invite', { weddingId, targetUid: target,
            targetPublicId: PublicId.publicIdOf(store, target), role }, m.requestId || m.clientOrderId)
            .then(finish).catch(() => finish({ err: '婚礼请柬发送失败，请稍后重试' }));
          s.weddingActionTail = (s.weddingActionTail || Promise.resolve()).then(work);
        } else finish(weddingInvite(s.id, weddingId, target, role));
        return true;
      }
      case 'wedding_respond': {
        const weddingId = String(m.weddingId || ''), accept = m.accept !== false;
        const finish = r => {
          send(r.err ? { t: 'err', msg: r.err } : { t: 'wedding_respond_ok', ...r });
          if (r.ok && r.wedding && Array.isArray(r.wedding.pair)) r.wedding.pair.forEach(publicId => {
            const uid = PublicId.lookup(store, publicId);
            if (uid) store.notify(uid, 'wedding_response', { weddingId, userPublicId: PublicId.publicIdOf(store, s.id), accepted: accept, at: Date.now() });
          });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicWeddingAction === 'function') {
          const work = () => weddingActionRemote(s.id, 'respond', { weddingId, accept }, m.requestId || m.clientOrderId)
            .then(finish).catch(() => finish({ err: '婚礼请柬处理失败，请稍后重试' }));
          s.weddingActionTail = (s.weddingActionTail || Promise.resolve()).then(work);
        } else finish(weddingRespond(s.id, weddingId, accept));
        return true;
      }
      case 'wedding_start': {
        const weddingId = String(m.weddingId || '');
        const finish = r => {
          if (r.ok && ensureCeremonyRoom) {
            try { ensureCeremonyRoom(r.wedding); } catch (_) { /* 不把服务端细节泄露给客户端 */ }
          }
          if (r.ok && r.wedding) {
            const audience = new Set([...(r.wedding.pair || []).map(x => PublicId.lookup(store, x)).filter(Boolean),
              ...(r.wedding.invites || []).filter(x => x.status === 'accepted').map(x => PublicId.lookup(store, x.publicId)).filter(Boolean)]);
            audience.forEach(uid => store.notify(uid, 'wedding_ceremony_ready', { weddingId,
              ceremonyRoomId: r.wedding.ceremonyRoomId, at: r.wedding.startedAt }));
          }
          send(r.err ? { t: 'err', msg: r.err } : { t: 'wedding_start_ok', ...r });
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicWeddingAction === 'function') {
          const work = () => weddingActionRemote(s.id, 'start', { weddingId }, m.requestId || m.clientOrderId)
            .then(finish).catch(() => finish({ err: '婚礼启动失败，请稍后重试' }));
          s.weddingActionTail = (s.weddingActionTail || Promise.resolve()).then(work);
        } else finish(weddingStart(s.id, weddingId));
        return true;
      }
      case 'ring_catalog':
        send({ t: 'ring_catalog', ...ringCatalogView() });
        return true;
      case 'ring_inventory':
        send({ t: 'ring_inventory', ...ringInventoryView(s.id) });
        return true;
      case 'ring_buy': {
        const requestKey = String(m.clientOrderId || m.requestId || '');
        if (persistence.remoteAuthoritative === true) {
          ringBuyRemote(s.id, m.skuId, requestKey).then(r => {
            send(r.err ? { t: 'err', code: 'ring_buy_failed', msg: r.err } : { t: 'ring_buy_ok', ...r });
          }).catch(error => {
            console.error('[platform] remote ring purchase failed:', error.message);
            send({ t: 'err', code: 'ring_buy_failed', msg: '戒指购买失败，请稍后重试' });
          });
          return true;
        }
        const r = ringBuy(s.id, m.skuId, requestKey);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'ring_buy_ok', ...r });
        return true;
      }
      case 'ring_bind': {
        if (persistence.remoteAuthoritative === true) {
          const requestKey = String(m.clientOrderId || m.requestId || '');
          ringBindRemote(s.id, m.ringId, targetUser(), requestKey).then(r => {
            send(r.err ? { t: 'err', code: 'ring_bind_failed', msg: r.err } : { t: 'ring_bind_ok', ...r });
          }).catch(error => {
            console.error('[platform] remote ring bind failed:', error.message);
            send({ t: 'err', code: 'ring_bind_failed', msg: '戒指绑定失败，请稍后重试' });
          });
          return true;
        }
        const r = ringBind(s.id, m.ringId, targetUser());
        send(r.err ? { t: 'err', msg: r.err } : { t: 'ring_bind_ok', ...r });
        return true;
      }
      case 'ring_upgrade': {
        if (persistence.remoteAuthoritative === true) {
          const requestKey = String(m.clientOrderId || m.requestId || '');
          ringUpgradeRemote(s.id, m.ringId, targetUser(), requestKey).then(r => {
            send(r.err ? { t: 'err', code: 'ring_upgrade_failed', msg: r.err } : { t: 'ring_upgrade_ok', ...r });
          }).catch(error => {
            console.error('[platform] remote ring upgrade failed:', error.message);
            send({ t: 'err', code: 'ring_upgrade_failed', msg: '戒指升级失败，请稍后重试' });
          });
          return true;
        }
        const r = ringUpgrade(s.id, m.ringId, targetUser());
        send(r.err ? { t: 'err', msg: r.err } : { t: 'ring_upgrade_ok', ...r });
        return true;
      }
      case 'asset_catalog':
        send({ t: 'asset_catalog', ...assetCatalogView(s.id) });
        return true;
      case 'asset_inventory':
        send({ t: 'asset_inventory', ...assetInventoryView(s.id) });
        return true;
      case 'asset_buy': {
        const work = () => assetBuyAsync(s.id, m.assetId, m.clientOrderId || m.requestId)
          .then(r => send(r.err ? { t: 'err', code: 'asset_buy_failed', msg: r.err } : { t: 'asset_buy_ok', ...r }))
          .catch(() => send({ t: 'err', code: 'asset_buy_failed', msg: '装扮购买失败' }));
        s.assetBuyTail = (s.assetBuyTail || Promise.resolve()).then(work);
        return true;
      }
      case 'asset_wear': {
        const r = assetWear(s.id, m.slot, m.assetId);
        send(r.err ? { t: 'err', code: 'asset_wear_failed', msg: r.err } : { t: 'asset_wear_ok', ...r });
        return true;
      }
      case 'room_like': {
        const rid = String(s.roomId || '');
        const roomCheck = rooms && rooms.get ? rooms.get(rid) : null;
        if (!roomCheck || !roomCheck.members.has(s.id)) {
          send({ t: 'err', msg: '请先进入房间再点赞' });
          return true;
        }
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRoomLike === 'function') {
          const finish = r => {
            if (!r || r.err) {
              send({ t: 'err', code: 'room_like_failed', msg: (r && r.err) || '点赞失败，请稍后重试' });
              return;
            }
            if (typeof persistence.atomicFamilyTaskTick === 'function') {
              enqueueActivityMutation(s.id, () => familyTaskTickRemote(s.id, 'like', 1,
                `room_like:${rid}:${s.id}:${r.likes}:${r.requestId || ''}`)).catch(() => {});
            }
            const room = roomCheck;
            room.broadcast({ t: 'room_likes', roomId: rid, likes: r.likes, room: r.room });
            room.broadcast({ t: 'room_level', roomId: rid, ...roomLevelView(rid) });
            const event = roomActivityPush(rid, 'like', {
              actor: s.id, text: `${s.name || '玩家'} 为房间点亮了赞`, value: 1,
            });
            if (event) room.broadcast({ t: 'room_activity_event', roomId: rid, event });
            if (r.levelUp) {
              const levelEvent = roomActivityPush(rid, 'room_level_up', {
                actor: s.id, text: `房间升级到 Lv.${r.room.level}`, value: r.room.level,
              });
              if (levelEvent) room.broadcast({ t: 'room_activity_event', roomId: rid, event: levelEvent });
            }
            send({ t: 'room_like_ok', ...r });
          };
          enqueueActivityMutation(s.id, () => roomLikeRemote(rid, s.id,
            PublicId.publicIdOf(store, s.id), m.requestId || m.clientOrderId)
            .then(finish)
            .catch(() => finish({ err: '点赞失败，请稍后重试' })));
          return true;
        }
        const r = roomLike(rid, s.id);
        if (r.err) { send({ t: 'err', msg: r.err }); return true; }
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyTaskTick === 'function') {
          enqueueActivityMutation(s.id, () => familyTaskTickRemote(s.id, 'like', 1,
            `room_like:${rid}:${s.id}:${r.likes}`)).catch(() => {});
        }
        const room = roomCheck;
        if (room) {
          room.broadcast({ t: 'room_likes', roomId: rid, likes: r.likes, room: r.room });
          room.broadcast({ t: 'room_level', roomId: rid, ...roomLevelView(rid) });
          const event = roomActivityPush(rid, 'like', {
            actor: s.id, text: `${s.name || '玩家'} 为房间点亮了赞`, value: 1,
          });
          if (event) room.broadcast({ t: 'room_activity_event', roomId: rid, event });
          if (r.levelUp) {
            const levelEvent = roomActivityPush(rid, 'room_level_up', {
              actor: s.id, text: `房间升级到 Lv.${r.room.level}`, value: r.room.level,
            });
            if (levelEvent) room.broadcast({ t: 'room_activity_event', roomId: rid, event: levelEvent });
          }
        }
        send({ t: 'room_like_ok', ...r });
        return true;
      }
      case 'room_like_chest_start': {
        const rid = String(s.roomId || ''), room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) { send({ t: 'err', msg: '请先进入房间' }); return true; }
        if (!room.isModerator(s.id)) { send({ t: 'err', msg: '只有房主或管理员能发点赞宝箱' }); return true; }
        const r = roomLikeChestStart(rid, s.id, roomLevel(rid).level);
        if (r.err) send({ t: 'err', msg: r.err });
        else {
          send({ t: 'room_like_chest_start_ok', ...r });
          room.broadcast({ t: 'room_like_chest', roomId: rid, chest: r.chest });
          const event = roomActivityPush(rid, 'like_chest_start', {
            actor: s.id, text: `${s.name || '房间管理员'} 发起了点赞宝箱`, value: r.chest && r.chest.rewardTotal,
          });
          if (event) room.broadcast({ t: 'room_activity_event', roomId: rid, event });
        }
        return true;
      }
      case 'room_like_chest_claim': {
        const rid = String(s.roomId || ''), room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) { send({ t: 'err', msg: '请先进入房间' }); return true; }
        const finish = r => {
          if (r.err) send({ t: 'err', code: 'room_chest_claim_failed', msg: r.err });
          else {
            send({ t: 'room_like_chest_claim_ok', ...r });
            if (!r.duplicate) {
              room.broadcast({ t: 'room_like_chest', roomId: rid, chest: r.chest });
              const event = roomActivityPush(rid, 'like_chest_claim', {
                actor: s.id, text: `${s.name || '玩家'} 领取了点赞宝箱`,
              });
              if (event) room.broadcast({ t: 'room_activity_event', roomId: rid, event });
            }
          }
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRoomLikeChestClaim === 'function') {
          const work = () => roomLikeChestClaimRemote(rid, s.id, m.requestId || m.clientOrderId)
            .then(finish)
            .catch(() => finish({ err: '点赞宝箱领取失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          finish(roomLikeChestClaim(rid, s.id, m.requestId || m.clientOrderId));
        }
        return true;
      }
      case 'room_like_chest': {
        const rid = String(s.roomId || ''), room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) { send({ t: 'err', msg: '请先进入房间' }); return true; }
        send({ t: 'room_like_chest', roomId: rid, chest: roomLikeChestView(rid) });
        return true;
      }
      case 'room_activity': {
        const rid = String(s.roomId || '');
        const room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) {
          send({ t: 'err', msg: '请先进入房间再查看房间动态' });
          return true;
        }
        send({ t: 'room_activity', roomId: rid, items: roomActivityView(rid) });
        return true;
      }
      case 'room_stats': {
        const rid = String(s.roomId || '');
        const room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) {
          send({ t: 'err', msg: '请先进入房间再查看房间数据' });
          return true;
        }
        send({ t: 'room_stats', ...roomStatsView(rid, [...room.members.keys()]) });
        return true;
      }
      case 'red_packet_open': {
        const rid = String(s.roomId || '');
        const room = rooms && rooms.get ? rooms.get(rid) : null;
        if (!room || !room.members.has(s.id)) {
          send({ t: 'err', msg: '请先进入房间再抢红包' });
          return true;
        }
        const finish = r => {
          if (r.err) send({ t: 'err', code: 'red_packet_open_failed', msg: r.err });
          else {
            send({ t: 'red_packet_open_ok', ...r });
            if (!r.duplicate) {
              room.broadcast({ t: 'room_red_packet', roomId: rid, packet: r.packet });
              const event = roomActivityPush(rid, 'red_packet_open', {
                actor: s.id, text: `${s.name || '玩家'} 抢到了火箭红包`,
              });
              if (event) room.broadcast({ t: 'room_activity_event', roomId: rid, event });
            }
          }
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicRedPacketOpen === 'function') {
          const work = () => redPacketOpenRemote(rid, s.id, m.packetId, m.requestId || m.clientOrderId)
            .then(finish)
            .catch(() => finish({ err: '红包领取失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          finish(redPacketOpen(s.id, m.packetId, rid, m.requestId || m.clientOrderId));
        }
        return true;
      }
      case 'room_level': {
        const rid = String(m.roomId || s.roomId || '');
        send({ t: 'room_level', roomId: rid, ...roomLevelView(rid) });
        return true;
      }
      case 'sign_do': {
        const requestId = m.requestId || m.clientOrderId;
        if (persistence.remoteAuthoritative === true) {
          const work = () => dailyRewardAsync(s.id, 'sign', '', requestId)
            .then(r => send(r.err ? { t: 'err', code: 'daily_reward_failed', msg: r.err }
              : { t: 'sign_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'daily_reward_failed', msg: '签到失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = signDo(s.id, requestId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'sign_ok', ...r });
        }
        return true;
      }
      case 'sign_resign': {
        const requestId = m.requestId || m.clientOrderId;
        const finish = r => send(r.err ? { t: 'err', code: 'sign_resign_failed', msg: r.err }
          : { t: 'sign_resign_ok', ...r });
        if (persistence.remoteAuthoritative === true) {
          enqueueActivityMutation(s.id, () => Promise.resolve(signReSign(s.id, m.streak, requestId))
            .then(finish).catch(() => finish({ err: '补签失败，请稍后重试' })));
        } else {
          finish(signReSign(s.id, m.streak, requestId, { requireRequestKey: true }));
        }
        return true;
      }
      case 'fans_join': {
        const roomId = s.roomId || String(m.roomId || '');
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFanAction === 'function') {
          const work = () => fanActionRemote('join', roomId, s.id, s.name, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'fans_join_failed', msg: r.err }
              : { t: 'fans_join_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'fans_join_failed', msg: '加入粉丝团失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = fansJoin(roomId, s.id, s.name);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'fans_join_ok', ...r });
        }
        return true;
      }
      case 'fans_sign': {
        const roomId = s.roomId || String(m.roomId || '');
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFanAction === 'function') {
          const work = () => fanActionRemote('sign', roomId, s.id, s.name, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'fans_sign_failed', msg: r.err }
              : { t: 'fans_sign_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'fans_sign_failed', msg: '粉丝团签到失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = fansSign(roomId, s.id);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'fans_sign_ok', ...r });
        }
        return true;
      }
      case 'fans_rank': {
        send({ t: 'fans_rank', rank: fansRank(s.roomId || String(m.roomId || '')) });
        return true;
      }
      case 'free_gift_claim': {
        if (persistence.remoteAuthoritative === true) {
          freeGiftClaimRemote(s.id).then(r => {
            send(r.err ? { t: 'err', msg: r.err, tickets: r.tickets } : { t: 'free_gift_claim_ok', ...r });
          }).catch(error => {
            console.error('[platform] remote free gift claim failed:', error.message);
            send({ t: 'err', msg: '免费礼物领取失败，请稍后重试' });
          });
          return true;
        }
        const r = freeGiftClaim(s.id);
        send(r.err ? { t: 'err', msg: r.err, tickets: r.tickets } : { t: 'free_gift_claim_ok', ...r });
        return true;
      }
      case 'family_home': {
        send({ t: 'family_home', family: familyHome(s.id) });
        return true;
      }
      case 'family_sign': {
        const familyId = String(m.familyId || (familyOf(s.id) || {}).id || '');
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilySign === 'function') {
          const work = () => familySignRemote(familyId, s.id, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'family_sign_failed', msg: r.err } : { t: 'family_sign_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'family_sign_failed', msg: '联盟签到失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = familySign(familyId, s.id);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'family_sign_ok', family: r });
        }
        return true;
      }
      case 'family_spin': {
        const familyId = String(m.familyId || (familyOf(s.id) || {}).id || '');
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilySpin === 'function') {
          const work = () => familySpinRemote(familyId, s.id, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'family_spin_failed', msg: r.err } : { t: 'family_spin_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'family_spin_failed', msg: '联盟扭蛋失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = familySpin(familyId, s.id, m.requestId || m.clientOrderId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'family_spin_ok', ...r });
        }
        return true;
      }
      case 'family_chat_history': {
        const familyId = String(m.familyId || (familyOf(s.id) || {}).id || '');
        const r = familyChatHistory(familyId, s.id);
        send(r.err ? { t: 'err', code: 'family_chat_failed', msg: r.err } : { t: 'family_chat_history', ...r });
        return true;
      }
      case 'family_chat_send': {
        const finish = r => {
          if (r.err) send({ t: 'err', code: r.code || 'family_chat_failed', msg: r.err });
          else {
            send({ t: 'family_chat_send_ok', familyId: r.familyId, messageId: r.message.messageId, duplicate: !!r.duplicate });
            broadcastFamilyMessage(r.familyId, r.message);
          }
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyChatSend === 'function') {
          enqueueActivityMutation(s.id, () => familyChatSendRemote(s.id, m.text, m.clientMessageId)
            .then(finish)
            .catch(() => finish({ err: '群聊发送失败，请稍后重试' })));
        } else {
          finish(familyChatSend(s.id, m.text, m.clientMessageId));
        }
        return true;
      }
      case 'mentor_apply': {
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMentorAction === 'function') {
          const work = () => mentorActionRemote('apply', s.id, targetUser(), m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'mentor_apply_failed', msg: r.err }
              : { t: 'mentor_apply_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'mentor_apply_failed', msg: '拜师邀请失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
          return true;
        }
        const r = mentorApply(s.id, targetUser());
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_apply_ok', ...r });
        return true;
      }
      case 'mentor_accept': {
        // 只认当前会话自己的身份，师父不能代徒弟点同意。
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMentorAction === 'function') {
          const work = () => mentorActionRemote('accept', targetUser(), s.id, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'mentor_accept_failed', msg: r.err }
              : { t: 'mentor_accept_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'mentor_accept_failed', msg: '确认拜师失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
          return true;
        }
        const r = mentorAccept(s.id, targetUser());
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_accept_ok', ...r });
        return true;
      }
      case 'mentor_complete': {
        const apprenticeId = targetUser();
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMentorComplete === 'function') {
          const work = () => mentorCompleteRemote(s.id, apprenticeId, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'mentor_complete_failed', msg: r.err } : { t: 'mentor_complete_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'mentor_complete_failed', msg: '师徒出师失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = mentorComplete(s.id, apprenticeId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_complete_ok', ...r });
        }
        return true;
      }
      case 'family_create': {
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyCreate === 'function') {
          const work = () => familyCreateRemote(s.id, m.name, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'family_create_failed', msg: r.err } : { t: 'family_create_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'family_create_failed', msg: '联盟创建失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = familyCreate(s.id, m.name);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'family_create_ok', ...r });
        }
        return true;
      }
      case 'family_join': {
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyJoin === 'function') {
          const work = () => familyJoinRemote(String(m.familyId || ''), s.id, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'family_join_failed', msg: r.err } : { t: 'family_join_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'family_join_failed', msg: '加入联盟失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = familyJoin(String(m.familyId || ''), s.id);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'family_join_ok', ...r });
        }
        return true;
      }
      case 'family_member_action': {
        const familyId = String(m.familyId || ''), action = String(m.action || ''), targetPublicId = String(m.targetPublicId || '');
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyMemberAction === 'function') {
          const work = () => familyMemberActionRemote(s.id, familyId, action, targetPublicId, m.requestId || m.clientOrderId)
            .then(r => send(r.err ? { t: 'err', code: 'family_member_action_failed', msg: r.err } : { t: 'family_member_action_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'family_member_action_failed', msg: '联盟成员操作失败，请稍后重试' }));
          enqueueActivityMutation(s.id, work);
        } else {
          const r = familyMemberAction(s.id, familyId, action, targetPublicId, m.requestId || m.clientOrderId);
          send(r.err ? { t: 'err', msg: r.err } : { t: 'family_member_action_ok', ...r });
        }
        return true;
      }
      case 'guard_set': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => guardSetAsync(s.id, targetUser(), m.days, m.clientOrderId || m.requestId)
            .then(r => send(r.err ? { t: 'err', code: 'guard_set_failed', msg: r.err } : { t: 'guard_set_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'guard_set_failed', msg: '守护设置失败' }));
          s.guardSetTail = (s.guardSetTail || Promise.resolve()).then(work);
        } else {
          const r = guardSet(s.id, targetUser(), m.days, m.clientOrderId || m.requestId,
            { requireRequestKey: true });
          send(r.err ? { t: 'err', msg: r.err } : { t: 'guard_set_ok', ...r });
        }
        return true;
      }
      case 'title_wear': {
        const r = titleWear(s.id, String(m.zone || ''), String(m.title || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'title_wear_ok', ...r });
        return true;
      }
      case 'noble_open': {
        if (persistence.remoteAuthoritative === true) {
          const work = () => nobleOpenAsync(s.id, m.clientOrderId || m.requestId)
            .then(r => send(r.err ? { t: 'err', code: 'noble_open_failed', msg: r.err } : { t: 'noble_open_ok', ...r }))
            .catch(() => send({ t: 'err', code: 'noble_open_failed', msg: '贵族开通失败' }));
          s.nobleOpenTail = (s.nobleOpenTail || Promise.resolve()).then(work);
        } else {
          const r = nobleOpen(s.id, m.clientOrderId || m.requestId, { requireRequestKey: true });
          send(r.err ? { t: 'err', msg: r.err } : { t: 'noble_open_ok', ...r });
        }
        return true;
      }
      default: return false;
    }
  };
}

// ---------------------------------------------------------------- 事件订阅：一次付费三重回报
events.on(async (type, p) => {
  let eventRef = '';
  try {
    if (type === 'gift') {
      eventRef = String(p.eventRef || '').trim().slice(0, 192);
      if (eventRef) {
        ensureStores();
        if (P().giftEvents[eventRef]) return;
        P().giftEvents[eventRef] = { at: Date.now() };
        const refs = Object.keys(P().giftEvents);
        if (refs.length > 5000) {
          refs.sort((a, b) => (Number(P().giftEvents[a].at) || 0) - (Number(P().giftEvents[b].at) || 0));
          for (const old of refs.slice(0, refs.length - 5000)) delete P().giftEvents[old];
        }
      }
      const { from, to, cost, count, roomId, giftId } = p;
      // ① 身份沉淀：送礼人 VIP 经验、收礼人 人气
      if (from) {
        const fp = profile(from);
        fp.vipExp += cost;
        fp.totalGiftSent += count;
        fp.giftValueSent = Math.min(999999999999, (Number(fp.giftValueSent) || 0) + Math.max(0, Number(cost) || 0));
        fp.giftSent[giftId] = (Number(fp.giftSent[giftId]) || 0) + count;
        if (fp.noble) fp.nobleExp = (Number(fp.nobleExp) || NOBILITY.price) + cost;
        titleGrant(from, '送礼达人');
      }
      if (to && to !== from) {
        const tp = profile(to);
        tp.giftReceived[giftId] = (Number(tp.giftReceived[giftId]) || 0) + count;
        // 倍率真实作用于收礼人气（与麦位展示的 1.2/1.1 一致），不改变送礼人扣款金额
        const mult = tp.noble ? 1.2 : levelOf(POP_LEVELS, tp.popularity) >= 5 ? 1.1 : 1.0;
        tp.popularity += Math.round(cost * mult);
        tp.giftValueReceived = Math.min(999999999999, (Number(tp.giftValueReceived) || 0) + Math.max(0, Number(cost) || 0));
        tp.totalGiftRecv += count; titleGrant(to, '人气王');
      }
      // ② 房间经验：1钻=1贡献值；升级结果挂到同一服务端事件，供房间动态流消费。
      if (roomId) {
        const roomProgress = addRoomExp(roomId, cost);
        if (roomProgress && roomProgress.levelUp) p.roomLevelUp = roomProgress.room;
      }
      // ③ 房间经营账本：礼物贡献、房间榜单，以及达到等级后由服务端创建火箭红包。
      if (roomId) p.rocket = roomGiftEvent(roomId, from, to, cost, giftId);
      // ④ 关系资产：亲密值 + 活跃
      if (from && to && to !== from) addIntimacy(from, to, Math.ceil(cost / 10), 'gift');
      touchActivity(from, Math.max(1, Math.floor(count / 2)));
      if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyTaskTick === 'function') {
        const task = await familyTaskTickRemote(from, 'gift', 1, `gift_task:${eventRef || Date.now()}`);
        if (task && task.err) throw new Error('remote family gift task rejected');
      } else {
        familyTaskTick(from, 'gift', 1);
      }
      if (from && to && to !== from) missionTick(from, 'gift3', 1); // 送礼任务
      if (activityEngine && from) activityEngine.progressEvent(from, 'gift', p);
      // ⑤ 特殊戒指/碎片：远端权威模式由 PostgreSQL 投影锁、幂等和碎片流水推进；
      // 本机模式保留同步快照实现。事件总线的异步派发会等待远端结果后再标记 outbox done。
      if (persistence.remoteAuthoritative === true) {
        p.ringDrop = await persistence.atomicRingDrop({
          fromUid: from, toUid: to, giftId, count, eventRef,
        });
        if (!p.ringDrop || p.ringDrop.ok !== true) throw new Error('remote ring drop rejected');
      } else {
        p.ringDrop = giftRingDrop(from, to, giftId, count);
      }
      store.saveSoon();
      if (eventRef) EventOutbox.complete(eventRef);
    } else if (type === 'chat') {
      touchActivity(p.from, 1);
      if (p.to && p.from !== p.to) {
        addIntimacy(p.from, p.to, 1, 'chat');
        missionTick(p.from, 'chat3', 1);
        missionTick(p.from, 'chat5', 1);
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicFamilyTaskTick === 'function') {
          const task = await familyTaskTickRemote(p.from, 'chat', 1,
            p.eventRef || `chat_task:${p.from}:${p.to || ''}:${Date.now()}`);
          if (task && task.err) console.error('[platform] remote family chat task rejected');
        } else {
          familyTaskTick(p.from, 'chat', 1);
        }
        if (activityEngine) activityEngine.progressEvent(p.from, 'chat', p);
      }
    } else if (type === 'like') {
      touchActivity(p.to, 1);
      missionTick(p.from, 'like3', 1); // 给不同房间点赞计入任务
      if (activityEngine && p.from) activityEngine.progressEvent(p.from, 'like', p);
    } else if (type === 'game_end') {
      touchActivity(p.uid, 5);
      missionTick(p.uid, 'game1', 1);
      if (activityEngine && p.uid) activityEngine.progressEvent(p.uid, 'game_end', p);
      if (p.win) titleGrant(p.uid, p.game === 'wolf' ? '狼人高手' : '方块之王');
    }
  } catch (e) {
    if (eventRef) {
      delete P().giftEvents[eventRef];
      EventOutbox.fail(eventRef, e);
    }
    const eventRefHash = eventRef
      ? crypto.createHash('sha256').update(eventRef).digest('hex').slice(0, 24) : '';
    try { security.record('gift_flywheel_handler_failed', 'critical', null, { eventRefHash }); } catch (_) {}
    console.error('[platform] event handler error', type, e.message);
  }
});
