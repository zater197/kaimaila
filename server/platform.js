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

const P = () => store.state.platform;

// ---------------------------------------------------------------- 配置（服务端权威）
const VIP_LEVELS = [0, 100, 300, 700, 1500, 3000, 6000, 12000, 25000, 50000]; // 消费钻石累计
const POP_LEVELS = [0, 50, 150, 400, 900, 2000, 5000];                          // 人气（收礼钻石）
const GLORY_LEVELS = [0, 30, 100, 250, 600, 1200, 2500];                        // 荣耀（活跃度）
const NOBILITY = { price: 6000, name: '贵族', dailyPop: 100 };                   // 累计充值6000解锁贵族（测试模拟）
const ROOM_LEVELS = [0, 100, 300, 700, 1500, 3000];                             // 房间经验6档(0~5)
const INTIMACY_DEGREE = [0, 100, 199, 520, 1314];                               // 陌生/好友/可求婚/CP/伴侣
const DEGREE_NAME = ['陌生', '好友', '亲密', 'CP', '伴侣'];
const FANS_STARS = [0, 30, 70, 120, 300, 600];
const SIGN_REWARD = [10, 20, 30, 50, 80, 100, 200];                             // 连续签到每日钻
const CHEST_TIERS = [20, 50, 100, 200];                                         // 活跃度宝箱4档
const SMALL_CHEST_REWARD = 60;                                                   // 每7天小宝箱（限时钻）
const BIG_CHEST_REWARD = 500;                                                    // 每30天大宝箱（限时钻）
const TITLES = ['新手上路', '活跃之星', '送礼达人', '人气王', '房主进阶', '狼人高手', '方块之王'];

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
function chestClaim(id, tier) {
  const p = profile(id);
  const total = p.sign.total || 0;
  if (!Array.isArray(p.sign.claimed)) p.sign.claimed = [];
  if (tier === 'small') {
    const milestone = Math.floor(total / 7) * 7;
    if (milestone < 7) return { err: '累计签到满7天才能开启小宝箱' };
    const key = 's' + milestone;
    if (p.sign.claimed.includes(key)) return { err: '该宝箱已经领取过了' };
    p.sign.claimed.push(key);
    const g = Gift.grantExpirable(id, SMALL_CHEST_REWARD);
    store.saveSoon();
    return { ok: true, tier: 'small', reward: SMALL_CHEST_REWARD,
      expirable: g.expirable, expireAt: g.expireAt, milestone };
  }
  if (tier === 'big') {
    if (total < 30 || total % 30 !== 0) return { err: '累计签到满30天才能开启大宝箱' };
    if (total <= (p.sign.bigChestAt || 0)) return { err: '该宝箱已经领取过了' };
    p.sign.bigChestAt = total;
    const g = Gift.grantExpirable(id, BIG_CHEST_REWARD);
    store.saveSoon();
    return { ok: true, tier: 'big', reward: BIG_CHEST_REWARD,
      expirable: g.expirable, expireAt: g.expireAt, milestone: total };
  }
  return { err: '宝箱类型无效' };
}

// ---------------------------------------------------------------- 档案
function profile(id) {
  const k = String(id);
  let p = P().profiles[k];
  if (!p) {
    p = P().profiles[k] = {
      gold: 0,                 // 金币
      vipExp: 0,               // VIP=累计消费钻
      popularity: 0,           // 人气=累计收礼钻
      gloryExp: 0,             // 荣耀=活跃度总和
      activity: 0,             // 今日活跃度
      activityDay: dayKey(),
      noble: false,            // 贵族（测试模拟开通）
      titles: ['新手上路'],
      wearing: { home: '新手上路', room: '', wolf: '', turtle: '' },
      fansLabel: '',
      sign: { streak: 0, last: '', cards: 2, total: 0, claimed: [] },
      chestTier: 0,
      mission: { day: '', done: {}, claimed: {} },
      totalGiftSent: 0, totalGiftRecv: 0,
    };
    store.saveSoon();
  }
  // 活跃度按0点重置；每日任务按5点重置（两套独立键）
  const today = dayKey();
  if (p.activityDay !== today) { p.activityDay = today; p.activity = 0; }
  const taskDay = taskDayKey();
  if (p.mission.day !== taskDay) { p.mission = { day: taskDay, done: {}, claimed: {} }; }
  return p;
}
function touchActivity(id, n) {
  const p = profile(id);
  p.activity = Math.min(9999, p.activity + n);
  p.gloryExp += n;
  // 活跃度宝箱档位
  let tier = 0;
  for (let i = 0; i < CHEST_TIERS.length; i++) if (p.activity >= CHEST_TIERS[i]) tier = i + 1;
  p.chestTier = Math.max(p.chestTier, tier);
  store.saveSoon();
}
function viewProfile(id) {
  const p = profile(id);
  return {
    gold: p.gold,
    vip: levelOf(VIP_LEVELS, p.vipExp), vipExp: p.vipExp, vipNext: nextOf(VIP_LEVELS, p.vipExp),
    popularity: levelOf(POP_LEVELS, p.popularity), popExp: p.popularity, popNext: nextOf(POP_LEVELS, p.popularity),
    glory: levelOf(GLORY_LEVELS, p.gloryExp), gloryExp: p.gloryExp, gloryNext: nextOf(GLORY_LEVELS, p.gloryExp),
    noble: p.noble, titles: p.titles, wearing: p.wearing,
    fansLabel: p.fansLabel, activity: p.activity, chestTier: p.chestTier,
    sign: { streak: p.sign.streak, total: p.sign.total, cards: p.sign.cards,
      today: p.sign.last === dayKey(), tomorrowReward: tomorrowReward(id) },
    chest: chestProgress(id),
  };
}

// ---------------------------------------------------------------- 双币兑换
function exchange(id, diamonds) {
  const n = Math.trunc(Number(diamonds));
  if (!Number.isInteger(n) || n < 1 || n > 100000) return { err: '兑换数量无效' };
  const w = Gift.walletOf(id);
  if (w.diamonds < n) return { err: '钻石不足' };
  w.diamonds -= n;
  const p = profile(id);
  p.gold += n * 100;
  require('./cloud_store').upsertWallet(id, w);
  store.saveSoon();
  return { ok: true, diamonds: w.diamonds, gold: p.gold, gained: n * 100 };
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
  r.score += Math.trunc(delta);
  // 同日只算一次「天数」，防刷
  const d = dayKey();
  if (r.last !== d) { r.days += 1; r.last = d; }
  if (reason === 'gift') r.giftSent += Math.trunc(delta);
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
function roomBenefits(lv) {
  return { customBackground: lv >= 1, setAdmin: lv >= 2, giftLock: lv >= 3, invisibleRank: lv >= 4 };
}

// ---------------------------------------------------------------- 签到
function signDo(id) {
  const p = profile(id);
  const d = dayKey();
  if (p.sign.last === d) return { err: '今天已经签到过了' };
  // 连续判定
  const yesterday = new Date(Date.now() - 86400000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
  p.sign.streak = (p.sign.last === yesterday) ? p.sign.streak + 1 : 1;
  p.sign.last = d;
  p.sign.total += 1;
  const dayIdx = Math.min(6, (p.sign.streak - 1) % 7);
  const reward = SIGN_REWARD[dayIdx] + (p.noble ? 20 : 0);
  // 签到奖励进「限时钻」桶：2个月后回收，逼奖励回流成消费
  Gift.grantExpirable(id, reward);
  const w = Gift.walletOf(id);
  touchActivity(id, 2);
  store.saveSoon();
  return { ok: true, reward, streak: p.sign.streak, diamonds: w.diamonds,
    expirable: w.expirable, total: w.diamonds + (w.expirable || 0) };
}
function signReSign(id, targetStreak) {
  const p = profile(id);
  if (p.sign.cards < 1) return { err: '补签卡不足' };
  const t = Math.trunc(Number(targetStreak));
  if (!Number.isInteger(t) || t < 1 || t > 30) return { err: '补签目标无效' };
  // 补签也是一次有效签到：累计天数要同步 +1，否则用户看到"补签成功"但宝箱进度不动。
  // 同一档位只能补一次，防止反复补签刷累计天数。
  if (!Array.isArray(p.sign.reSigns)) p.sign.reSigns = [];
  if (p.sign.reSigns.includes(t)) return { err: '这个天数已经补签过了' };
  p.sign.reSigns.push(t);
  p.sign.cards -= 1;
  p.sign.streak = Math.max(p.sign.streak, t);
  p.sign.total = (p.sign.total || 0) + 1;
  store.saveSoon();
  return { ok: true, streak: p.sign.streak, cards: p.sign.cards, total: p.sign.total };
}

// ---------------------------------------------------------------- 每日任务（事件驱动）
// 凶手同款：任务按钮直达行为，完成由服务端事件驱动，奖励进限时钻桶。
const DAILY_MISSIONS = [
  { id: 'like3',   name: '完成3次不同房间点赞', target: 3, reward: 35, action: 'goRoom' },
  { id: 'gift3',   name: '在房间送他人礼物3次', target: 3, reward: 35, action: 'goGift' },
  { id: 'chat3',   name: '与推荐用户互发消息',   target: 3, reward: 40, action: 'goChat' },
  { id: 'moment10',name: '给不同最新动态点赞',   target: 10, reward: 15, action: 'goMoment' },
];
function missionsView(id) {
  const p = profile(id);
  if (p.mission.day !== taskDayKey()) p.mission = { day: taskDayKey(), done: {}, claimed: {} };
  return DAILY_MISSIONS.map(m => ({
    ...m, progress: Math.min(m.target, p.mission.done[m.id] || 0),
    claimed: !!p.mission.claimed[m.id],
    done: (p.mission.done[m.id] || 0) >= m.target,
  }));
}
/** 事件推进任务：由 events.on 调用，客户端无法自报完成 */
function missionTick(id, key, n) {
  if (!id) return;
  const p = profile(id);
  if (p.mission.day !== taskDayKey()) p.mission = { day: taskDayKey(), done: {}, claimed: {} };
  p.mission.done[key] = (p.mission.done[key] || 0) + (n || 1);
  store.saveSoon();
}
function missionClaim(id, key) {
  const p = profile(id);
  if (p.mission.day !== taskDayKey()) p.mission = { day: taskDayKey(), done: {}, claimed: {} };
  const m = DAILY_MISSIONS.find(x => x.id === key);
  if (!m) return { err: '任务不存在' };
  if ((p.mission.done[key] || 0) < m.target) return { err: '任务未完成' };
  if (p.mission.claimed[key]) return { err: '今日已领取' };
  p.mission.claimed[key] = true;
  const g = Gift.grantExpirable(id, m.reward); // 奖励进限时钻
  store.saveSoon();
  return { ok: true, reward: m.reward, expirable: g.expirable, expireAt: g.expireAt };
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
function fansRank(roomId) {
  const f = P().fans[String(roomId)] || {};
  return Object.entries(f).map(([uid, v]) => ({ uid, points: v.points, label: v.label }))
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
function mentorLevel(exp) { return levelOf([0, 100, 300, 700, 1500], exp); }

// ---------------------------------------------------------------- 家族车队
function familyCreate(hostId, name) {
  const nm = String(name || '').trim();
  if (nm.length < 2 || nm.length > 8) return { err: '家族名需2-8字' };
  if (!profile(hostId).noble) return { err: '需要开通贵族才能创建家族' };
  const id = 'f' + Date.now().toString(36);
  P().families[id] = { id, name: nm, host: String(hostId), members: [String(hostId)], gold: 0, active: 0 };
  store.saveSoon();
  return { ok: true, id, name: nm };
}
function familyJoin(familyId, uid) {
  const f = P().families[String(familyId)];
  if (!f) return { err: '家族不存在' };
  if (f.members.includes(String(uid))) return { err: '已在家族中' };
  if (f.members.length >= 20) return { err: '家族已满' };
  f.members.push(String(uid));
  store.saveSoon();
  return { ok: true, id: f.id, name: f.name, members: f.members.length };
}

// ---------------------------------------------------------------- 守护
function guardSet(from, to, days) {
  if (!from || !to || String(from) === String(to)) return { err: '守护对象无效' };
  const d = Math.trunc(Number(days));
  if (![1, 7, 30].includes(d)) return { err: '请选择1/7/30天' };
  const cost = d * 100;
  const w = Gift.walletOf(from);
  if (w.diamonds < cost) return { err: '钻石不足' };
  w.diamonds -= cost;
  const k = key2(from, to);
  const g = P().guards[k] || (P().guards[k] = { from: String(from), to: String(to), until: 0 });
  g.until = Math.max(g.until, Date.now()) + d * 86400000;
  require('./cloud_store').upsertWallet(from, w);
  store.saveSoon();
  return { ok: true, until: g.until, cost };
}
function guardView(uid) {
  const list = [];
  for (const g of Object.values(P().guards)) {
    if (g.until > Date.now() && (g.from === String(uid) || g.to === String(uid))) list.push(g);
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
function nobleOpen(id) {
  const p = profile(id);
  if (p.noble) return { err: '已经是贵族' };
  const w = Gift.walletOf(id);
  if (w.diamonds < NOBILITY.price) return { err: '钻石不足，需' + NOBILITY.price };
  w.diamonds -= NOBILITY.price;
  p.noble = true;
  p.sign.cards = Math.min(10, p.sign.cards + 2);
  require('./cloud_store').upsertWallet(id, w);
  store.saveSoon();
  return { ok: true, diamonds: w.diamonds, signCards: p.sign.cards };
}

module.exports = {
  // 配置/工具
  VIP_LEVELS, POP_LEVELS, GLORY_LEVELS, ROOM_LEVELS, INTIMACY_DEGREE, DEGREE_NAME,
  TITLES, levelOf, nextOf, dayKey, key2,
  // 档案/经济
  profile, viewProfile, touchActivity, exchange,
  // 亲密
  intimacy, addIntimacy, relationView, signinRoom,
  // 房间等级
  roomLevel, addRoomExp, roomLevelView, roomBenefits,
  // 签到 / 任务
  signDo, signReSign, tomorrowReward, chestProgress, chestClaim, taskDayKey,
  mentorAccept,
  missionsView, missionTick, missionClaim, DAILY_MISSIONS,
  // 粉丝团
  fansJoin, fansSign, fansRank,
  // 师徒
  mentorApply, mentorComplete, mentorLevel,
  // 家族
  familyCreate, familyJoin,
  // 守护
  guardSet, guardView,
  // 称号
  titleWear, titleGrant,
  // 贵族
  nobleOpen,
  makeHandler,
};

// ---------------------------------------------------------------- 协议处理器
function makeHandler(rooms) {
  return function handlePlatform(ws, s, m) {
    const send = (o) => ws.send(JSON.stringify(o));
    switch (m.t) {
      case 'platform_home': { // 一次性拉全部身份数据，客户端进入即刷新
        send({ t: 'platform_home',
          profile: viewProfile(s.id),
          room: s.roomId ? roomLevelView(s.roomId) : null,
          guards: guardView(s.id),
          fans: s.roomId ? { rank: fansRank(s.roomId), mine: (P().fans[String(s.roomId)] || {})[String(s.id)] || null } : null,
          missions: missionsView(s.id),
          chest: chestProgress(s.id),
          tomorrowReward: tomorrowReward(s.id),
        });
        return true;
      }
      case 'mission_claim': {
        const r = missionClaim(s.id, String(m.key || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mission_claim_ok', key: m.key, ...r });
        return true;
      }
      case 'chest_claim': {
        const r = chestClaim(s.id, String(m.tier || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'chest_claim_ok', ...r });
        return true;
      }
      case 'wallet_exchange': {
        const r = exchange(s.id, m.diamonds);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'wallet_exchange_ok', ...r });
        return true;
      }
      case 'intimacy_get': {
        const to = String(m.uid || '');
        send({ t: 'intimacy', uid: to, ...relationView(s.id, to) });
        return true;
      }
      case 'intimacy_signin': {
        const r = signinRoom(s.id, String(m.uid || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'intimacy_signin_ok', ...r });
        return true;
      }
      case 'room_level': {
        const rid = String(m.roomId || s.roomId || '');
        send({ t: 'room_level', roomId: rid, ...roomLevelView(rid) });
        return true;
      }
      case 'sign_do': {
        const r = signDo(s.id);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'sign_ok', ...r });
        return true;
      }
      case 'sign_resign': {
        const r = signReSign(s.id, m.streak);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'sign_resign_ok', ...r });
        return true;
      }
      case 'fans_join': {
        const r = fansJoin(s.roomId || String(m.roomId || ''), s.id, s.name);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'fans_join_ok', ...r });
        return true;
      }
      case 'fans_sign': {
        const r = fansSign(s.roomId || String(m.roomId || ''), s.id);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'fans_sign_ok', ...r });
        return true;
      }
      case 'fans_rank': {
        send({ t: 'fans_rank', rank: fansRank(s.roomId || String(m.roomId || '')) });
        return true;
      }
      case 'mentor_apply': {
        const r = mentorApply(s.id, String(m.uid || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_apply_ok', ...r });
        return true;
      }
      case 'mentor_accept': {
        // 只认当前会话自己的 uid，师父不能代徒弟点同意
        const r = mentorAccept(s.id, String(m.uid || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_accept_ok', ...r });
        return true;
      }
      case 'mentor_complete': {
        const r = mentorComplete(s.id, String(m.uid || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'mentor_complete_ok', ...r });
        return true;
      }
      case 'family_create': {
        const r = familyCreate(s.id, m.name);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'family_create_ok', ...r });
        return true;
      }
      case 'family_join': {
        const r = familyJoin(String(m.familyId || ''), s.id);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'family_join_ok', ...r });
        return true;
      }
      case 'guard_set': {
        const r = guardSet(s.id, String(m.uid || ''), m.days);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'guard_set_ok', ...r });
        return true;
      }
      case 'title_wear': {
        const r = titleWear(s.id, String(m.zone || ''), String(m.title || ''));
        send(r.err ? { t: 'err', msg: r.err } : { t: 'title_wear_ok', ...r });
        return true;
      }
      case 'noble_open': {
        const r = nobleOpen(s.id);
        send(r.err ? { t: 'err', msg: r.err } : { t: 'noble_open_ok', ...r });
        return true;
      }
      default: return false;
    }
  };
}

// ---------------------------------------------------------------- 事件订阅：一次付费三重回报
events.on((type, p) => {
  try {
    if (type === 'gift') {
      const { from, to, cost, count, roomId } = p;
      // ① 身份沉淀：送礼人 VIP 经验、收礼人 人气
      if (from) { const fp = profile(from); fp.vipExp += cost; fp.totalGiftSent += count; titleGrant(from, '送礼达人'); }
      if (to && to !== from) {
        const tp = profile(to);
        // 倍率真实作用于收礼人气（与麦位展示的 1.2/1.1 一致），不改变送礼人扣款金额
        const mult = tp.noble ? 1.2 : levelOf(POP_LEVELS, tp.popularity) >= 5 ? 1.1 : 1.0;
        tp.popularity += Math.round(cost * mult);
        tp.totalGiftRecv += count; titleGrant(to, '人气王');
      }
      // ② 房间经验：1钻=1贡献值
      if (roomId) addRoomExp(roomId, cost);
      // ③ 关系资产：亲密值 + 活跃
      if (from && to && to !== from) addIntimacy(from, to, Math.ceil(cost / 10), 'gift');
      touchActivity(from, Math.max(1, Math.floor(count / 2)));
      if (from && to && to !== from) missionTick(from, 'gift3', 1); // 送礼任务
      store.saveSoon();
    } else if (type === 'chat') {
      touchActivity(p.from, 1);
      if (p.to && p.from !== p.to) {
        addIntimacy(p.from, p.to, 1, 'chat');
        missionTick(p.from, 'chat3', 1);
      }
    } else if (type === 'like') {
      touchActivity(p.to, 1);
      missionTick(p.from, 'like3', 1); // 给不同房间点赞计入任务
    } else if (type === 'game_end') {
      touchActivity(p.uid, 5);
      if (p.win) titleGrant(p.uid, p.game === 'wolf' ? '狼人高手' : '方块之王');
    }
  } catch (e) {
    console.error('[platform] event handler error', type, e.message);
  }
});
