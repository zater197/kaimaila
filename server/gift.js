/*
 * 礼物系统（独立于语音 / 对话 / 游戏）
 * ====================================
 * 设计原则（借鉴「谁是凶手」但只做不涉及真实支付的测试版）：
 *  1. 服务端权威定价：客户端只能传 giftId，价格由服务端目录决定，杜绝低价套利。
 *  2. 钱货对等：先校验余额 → 原子扣减 → 广播礼物特效，扣减与广播一一对应。
 *  3. 幂等键：clientOrderId 去重，网络重试不会重复扣款（与游戏的下注/技能分开）。
 *  4. 房间隔离：礼物特效只广播给同一房间成员，不进聊天记录、不进狼人密语。
 *  5. 虚拟钻石：测试版用赠送余额，不做真实支付，因此不需要支付资质。
 *
 * 协议：
 *   请求 gift_list    -> 回 gift_catalog（目录 + 我的余额）
 *   请求 wallet_get   -> 回 wallet（余额）
 *   请求 gift_send {giftId, to, count, clientOrderId}
 *                     -> 回 gift_ok；并广播 gift_broadcast 给房间全员
 *   错误              -> err {msg}
 */
'use strict';

const crypto = require('crypto');
const store = require('./store');
const persistence = require('./persistence');
const events = require('./events');
const EventOutbox = require('./event_outbox');
const PublicId = require('./public_id');
const AgePolicy = require('./age_policy');

// 礼物目录：price 单位=钻，1 钻≈0.01 元（仅展示，测试版不产生真实扣费）
// 覆盖 1~9999 全价格带，三档特效 float/banner/fullscreen，对标对方的引流→连击→炫耀阶梯。
// effect 还可带 color（飘屏色）、audio（音效名），客户端按此渲染。
const CATALOG = [
  { id: 'daily_rose', name: '每日小花', emoji: '🌼', price: 0, free: true, effect: 'float', fxStyle: 'spark', color: '#FFB74D' },
  { id: 'cookie',   name: '熊熊曲奇',   emoji: '🐻', price: 1,    effect: 'float',      fxStyle: 'spark',   color: '#8B5A2B' },
  { id: 'tea',      name: '小花杯',     emoji: '🍵', price: 5,    effect: 'float',      fxStyle: 'bubble',  color: '#4CAF50' },
  { id: 'candy',    name: '棒棒糖',     emoji: '🍭', price: 10,   effect: 'float',      fxStyle: 'bubble',  color: '#FF80AB' },
  { id: 'flower',   name: '玫瑰花',     emoji: '🌹', price: 20,   effect: 'float',      fxStyle: 'heart',   color: '#E53935' },
  { id: 'rainbow',  name: '彩虹云朵',   emoji: '🌈', price: 66,   effect: 'banner',     fxStyle: 'rainbow', color: '#7E57C2' },
  { id: 'burger',   name: '汉堡',       emoji: '🍔', price: 88,   effect: 'banner',     fxStyle: 'confetti',color: '#FF9800' },
  { id: 'cake',     name: '生日蛋糕',   emoji: '🎂', price: 131,  effect: 'banner',     fxStyle: 'confetti',color: '#F06292' },
  { id: 'heart',    name: '爱心',       emoji: '💗', price: 199,  effect: 'banner',     fxStyle: 'heart',   color: '#E91E63' },
  { id: 'moon',     name: '月念星湫安', emoji: '🌙', price: 188,  effect: 'fullscreen', fxStyle: 'star',    color: '#5C6BC0' },
  { id: 'star',     name: '星辰大海',   emoji: '⭐', price: 299,  effect: 'fullscreen', fxStyle: 'star',    color: '#FFD54F' },
  { id: 'crown',    name: '皇冠',       emoji: '👑', price: 520,  effect: 'fullscreen', fxStyle: 'star',    color: '#FFC107' },
  { id: 'rocket',   name: '火箭',       emoji: '🚀', price: 999,  effect: 'fullscreen', fxStyle: 'rocket',  color: '#29B6F6' },
  { id: 'castle',   name: '梦幻城堡',   emoji: '🏰', price: 1314, effect: 'fullscreen', fxStyle: 'confetti',color: '#AB47BC' },
  { id: 'superman', name: '超级英雄',   emoji: '🦸', price: 1999, effect: 'fullscreen', fxStyle: 'hero',    color: '#EF5350' },
  { id: 'yacht',    name: '豪华游艇',   emoji: '🛥️', price: 3344, effect: 'fullscreen', fxStyle: 'rocket',  color: '#26C6DA' },
  { id: 'plane',    name: '私人飞机',   emoji: '✈️', price: 6666, effect: 'fullscreen', fxStyle: 'rocket',  color: '#42A5F5' },
  { id: 'galaxy',   name: '银河系',     emoji: '🌌', price: 9999, effect: 'fullscreen', fxStyle: 'galaxy',  color: '#7E57C2' },
];
// Map 而非普通对象：杜绝 giftId="__proto__"/"constructor" 的原型链绕过
const BY_ID = new Map(CATALOG.map(g => [g.id, g]));

// 商品中心发布的 gift SKU 会进入同一份服务端礼物读模型。
// 礼物仍由本模块负责扣款、收礼分成、订单幂等和房间广播；商品中心只提供
// 经过审核/发布的公开配置，不能改变账本规则或凭空制造免费礼物。
const OPS_GIFT_TYPES = new Set(['gift']);
const GIFT_EFFECTS = new Set(['float', 'banner', 'fullscreen']);

function publicText(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function publishedOpsGifts() {
  const platform = store.state.platform || {};
  const catalog = platform.ops && platform.ops.catalog;
  const rows = catalog && Array.isArray(catalog.skus) ? catalog.skus : [];
  const tenant = publicText(process.env.KM_PUBLIC_CATALOG_TENANT || 'kaimaila', 128);
  const org = publicText(process.env.KM_PUBLIC_CATALOG_ORG || 'product', 128);
  return rows.filter(sku => sku && sku.status === 'PUBLISHED' && OPS_GIFT_TYPES.has(sku.type)
    && (!tenant || publicText(sku.tenantId, 128) === tenant)
    && (!org || publicText(sku.orgId, 128) === org))
    .map(sku => {
      const assets = sku.assets && typeof sku.assets === 'object' ? sku.assets : {};
      const metadata = sku.metadata && typeof sku.metadata === 'object' ? sku.metadata : {};
      const get = (key, fallback) => publicText(assets[key] == null ? metadata[key] : assets[key], 128) || fallback;
      const amount = Number(sku.price && sku.price.amount);
      const effect = GIFT_EFFECTS.has(get('effect', 'float')) ? get('effect', 'float') : 'float';
      const fxStyle = /^[A-Za-z0-9_-]{1,24}$/.test(get('fxStyle', 'spark')) ? get('fxStyle', 'spark') : 'spark';
      const color = /^#[0-9A-Fa-f]{6,8}$/.test(get('color', '#FFC107')) ? get('color', '#FFC107') : '#FFC107';
      return {
        id: publicText(sku.skuId, 160), name: publicText(sku.name, 64) || '未命名礼物',
        emoji: get('emoji', '🎁').slice(0, 8),
        price: Number.isInteger(amount) && amount > 0 ? amount : 0,
        effect, fxStyle, color, source: 'catalog', free: false,
      };
    })
    // 商品中心的普通 gift 必须有正价；免费礼物只能通过 freeGiftTickets 发放。
    .filter(gift => gift.id && gift.price > 0);
}

function giftCatalog() {
  const result = [];
  const seen = new Set();
  for (const gift of [...CATALOG, ...publishedOpsGifts()]) {
    if (!gift || seen.has(gift.id)) continue;
    seen.add(gift.id);
    result.push(gift);
  }
  return result;
}

function giftById(giftId) {
  return giftCatalog().find(gift => gift.id === String(giftId || '')) || null;
}

// 测试余额只能出现在显式测试进程；正式本机/未来云服务器默认 0。
// KM_DATA_FILE 只是持久化位置，不再代表测试环境。
// 生产充值必须走支付成功回调/账本入账，不能由客户端或 hello 触发。
const TEST_ECONOMY = process.env.KM_TEST_ECONOMY === '1'
  || (process.env.KM_PRODUCTION !== '1'
      && (process.env.KM_CLOUD === '0' || !!process.env.KM_DATA_FILE));
const START_DIAMONDS = TEST_ECONOMY ? 10000 : 0;
const MAX_COUNT = 99;                    // 单次连击上限
const IDEMPOTENT_TTL_MS = 5 * 60 * 1000; // 幂等键保留 5 分钟

const wallets = new Map();    // id -> 钱包；礼物收入也进入服务端永久钻桶
const seenOrders = new Map(); // `${id}|${clientOrderId}` -> timestamp
const rate = new Map();       // id -> [timestamps]，礼物限流

const EXPIRE_MS = 60 * 24 * 3600 * 1000; // 限时钻石 2 个月回收

function localProfileTickets(id) {
  if (persistence.remoteAuthoritative === true) return null;
  const platform = store.state && store.state.platform;
  const profile = platform && platform.profiles && platform.profiles[String(id)];
  if (!profile || !Number.isFinite(Number(profile.freeGiftTickets))) return null;
  return Math.max(0, Math.min(20, Math.trunc(Number(profile.freeGiftTickets))));
}

function walletOf(id) {
  let w = wallets.get(id);
  if (!w) {
    // 双桶：diamonds=永久钻，expirable=任务奖励限时钻（带到期时间）
    w = { diamonds: START_DIAMONDS, openingDiamonds: START_DIAMONDS,
      expirable: 0, expireAt: 0, sent: 0, received: 0,
      giftIncomeDiamonds: 0, freeGiftTickets: 0, creditRefs: {} };
    wallets.set(id, w);
    // 新用户首次创建钱包时落云，确保跨重启余额稳定
    persistence.upsertWallet(id, w);
  }
  const profileTickets = localProfileTickets(id);
  if (profileTickets !== null && w.freeGiftTickets !== profileTickets) {
    w.freeGiftTickets = profileTickets;
    // 本机档案是旧快照券数的迁移期权威；把钱包投影修复到同一数值。
    persistence.upsertWallet(id, w);
  }
  return w;
}

/** 启动时由云适配层恢复钱包（不触发落云写入，避免覆盖） */
function hydrateWallet(id, data) {
  if (!id || !data) return;
  const wallet = {
    diamonds: Number(data.diamonds) || 0,
    openingDiamonds: data.openingDiamonds != null && Number.isSafeInteger(Number(data.openingDiamonds))
      ? Number(data.openingDiamonds) : null,
    expirable: Number(data.expirable) || 0,
    expireAt: Number(data.expireAt) || 0,
    sent: Number(data.sent) || 0,
    received: Number(data.received) || 0,
    giftIncomeDiamonds: Number(data.giftIncomeDiamonds) || 0,
    freeGiftTickets: Number(data.freeGiftTickets) || 0,
    creditRefs: data.creditRefs && typeof data.creditRefs === 'object' ? { ...data.creditRefs } : {},
  };
  const profileTickets = localProfileTickets(String(id));
  if (profileTickets !== null) wallet.freeGiftTickets = profileTickets;
  wallets.set(String(id), wallet);
  try {
    const platform = require('./platform');
    if (typeof platform.syncWalletProjection === 'function') {
      platform.syncWalletProjection(String(id), wallet, { persist: false });
    }
  } catch (_) {}
  if (profileTickets !== null && profileTickets !== Number(data.freeGiftTickets || 0)) {
    persistence.upsertWallet(String(id), wallet);
  }
}

/** 清理已过期限时钻（惰性：读钱包/扣款时调用） */
function sweepExpired(w, uid) {
  if (!w || !w.expirable || !w.expireAt) return 0;
  if (Date.now() < w.expireAt) return 0;
  const gone = w.expirable;
  const oldExpireAt = w.expireAt;
  w.expirable = 0; w.expireAt = 0;
  appendLedger({ uid, bucket: 'expirable', delta: -gone,
    reference: `expire:${uid}:${oldExpireAt}`, kind: 'expirable_expired' });
  // 回收后立刻落云，避免重启后过期钻复活
  if (uid) persistence.upsertWallet(uid, w);
  return gone;
}

/** 发放限时钻（任务奖励进临期桶，2个月后回收） */
function grantExpirable(id, amount) {
  if (!id || !(amount > 0)) return { ok: false };
  const w = walletOf(id);
  sweepExpired(w, id);
  w.expirable = (w.expirable || 0) + amount;
  // 多次发放沿用最早到期时间，避免"每次发放重置有效期"漏洞
  if (!w.expireAt) w.expireAt = Date.now() + EXPIRE_MS;
  appendLedger({ uid: id, bucket: 'expirable', delta: amount,
    reference: `grant:${id}:${Date.now()}:${amount}`, kind: 'mission_reward' });
  persistence.upsertWallet(id, w);
  return { ok: true, expirable: w.expirable, expireAt: w.expireAt };
}

/** 可用总额 = 永久 + 未过期限时 */
function available(w) {
  sweepExpired(w);
  return (w.diamonds || 0) + (w.expirable || 0);
}

/** 服务端内部消费钻石：资料改性别等非礼物业务也必须走同一钱包账本。 */
function spendDiamonds(id, amount, reference = '') {
  const n = Math.trunc(Number(amount));
  if (!id || !Number.isInteger(n) || n <= 0) return { ok: false, err: '扣款数量无效' };
  const w = walletOf(id);
  sweepExpired(w, id);
  if (available(w) < n) return { ok: false, err: '钻石不足，需' + n + '钻石' };
  const fromExpirable = Math.min(w.expirable || 0, n);
  w.expirable = (w.expirable || 0) - fromExpirable;
  w.diamonds = (w.diamonds || 0) - (n - fromExpirable);
  if (!w.expirable) w.expireAt = 0;
  persistence.upsertWallet(id, w);
  appendLedger({ uid: id, bucket: 'wallet', delta: -n,
    reference: String(reference || `spend:${id}:${nextOrderId()}`), kind: 'wallet_spend' });
  return { ok: true, cost: n, wallet: view(id) };
}

/**
 * 本机单实例的付费权益事务。调用方在同一平台草稿里交付商品/关系权益，
 * 钱包、不可重复的业务请求、流水与权益通过 store 的原子快照一起提交。
 */
function localWalletAction(id, amount, action, requestKey, fingerprint, mutate, options = {}) {
  const uid = String(id || '').trim();
  const n = Math.trunc(Number(amount));
  const kind = String(action || '').trim();
  const key = String(requestKey || '').trim();
  if (!uid || !Number.isInteger(n) || n < 0 || n > 100000000
      || !/^[a-z][a-z0-9_]{1,40}$/.test(kind)
      || !/^[A-Za-z0-9_-]{8,96}$/.test(key)
      || typeof mutate !== 'function') {
    return { ok: false, err: '购买请求无效，请重试' };
  }
  if (persistence.remoteAuthoritative === true) {
    return { ok: false, err: '远端权威模式不能使用本机钱包事务' };
  }
  const wallet = walletOf(uid);
  sweepExpired(wallet, uid);
  const actionKey = `${uid}|${kind}|${key}`;
  const spendExpirable = options.spendExpirable !== false;
  const signature = JSON.stringify({ uid, kind, amount: n, fingerprint: String(fingerprint || ''), spendExpirable });
  const now = Date.now();
  const result = store.transactPlatformSync(platform => {
    platform.walletBuckets = platform.walletBuckets && typeof platform.walletBuckets === 'object'
      ? platform.walletBuckets : {};
    platform.walletActions = platform.walletActions && typeof platform.walletActions === 'object'
      ? platform.walletActions : {};
    platform.walletLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
    const current = { ...wallet };
    const previous = platform.walletActions[actionKey];
    if (previous) {
      if (previous.signature !== signature) return { ok: false, err: '请求号已用于其他操作，请重新发起' };
      return { ok: true, duplicate: true, wallet: current,
        ...(previous.result && typeof previous.result === 'object' ? previous.result : {}) };
    }
    if ((spendExpirable ? (current.diamonds || 0) + (current.expirable || 0) : (current.diamonds || 0)) < n) {
      return { ok: false, err: '钻石不足，需' + n + '钻石' };
    }
    const nextWallet = { ...current };
    const fromExpirable = spendExpirable ? Math.min(nextWallet.expirable || 0, n) : 0;
    nextWallet.expirable -= fromExpirable;
    nextWallet.diamonds -= n - fromExpirable;
    if (!nextWallet.expirable) nextWallet.expireAt = 0;
    let mutationResult = {};
    try { mutationResult = mutate(platform, nextWallet) || {}; }
    catch (error) { return { ok: false, err: error.message || '权益发放失败' }; }
    if (mutationResult.err) return { ok: false, err: String(mutationResult.err) };
    if (mutationResult.duplicate === true) {
      return { ok: true, duplicate: true, wallet: current, ...mutationResult };
    }
    if (n > 0) {
      const reference = `wallet:${kind}:${uid}:${key}:debit`;
      const duplicateEntry = platform.walletLedger.some(row => row && row.uid === uid
        && row.bucket === 'wallet' && row.reference === reference);
      if (duplicateEntry) return { ok: false, err: '账本引用冲突，请联系客服核查' };
      platform.walletLedger.push({
        ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid,
        bucket: 'wallet', delta: -n, reference, kind: `${kind}_purchase`,
        counterpartUid: '', meta: { action: kind, fingerprint: String(fingerprint || '').slice(0, 128) }, at: now,
      });
    }
    platform.walletBuckets[uid] = nextWallet;
    let safeResult = {};
    try { safeResult = JSON.parse(JSON.stringify(mutationResult)); } catch (_) {}
    platform.walletActions[actionKey] = { signature, result: safeResult, createdAt: now };
    return { ok: true, duplicate: false, wallet: nextWallet, ...safeResult };
  });
  if (result && result.ok && result.wallet) applyRemoteWallet(uid, result.wallet);
  return result;
}

function view(id) {
  const w = walletOf(id);
  sweepExpired(w, id);
  return { diamonds: w.diamonds, expirable: w.expirable || 0,
    expireAt: w.expireAt || 0, sent: w.sent, received: w.received,
    giftIncomeDiamonds: w.giftIncomeDiamonds || 0, freeGiftTickets: w.freeGiftTickets || 0,
    available: available(w) };
}

/** 充值回调专用：只接受服务端内部调用，客户端没有对应协议。 */
function creditDiamonds(id, amount, reference = '') {
  const n = Math.trunc(Number(amount));
  if (!id || !Number.isInteger(n) || n <= 0 || n > 100000000) throw new Error('充值数量无效');
  const w = walletOf(id);
  const ref = String(reference || '').trim().slice(0, 160);
  if (ref && w.creditRefs && w.creditRefs[ref]) {
    return { ...view(id), duplicate: true };
  }
  w.diamonds = (w.diamonds || 0) + n;
  if (ref) {
    if (!w.creditRefs || typeof w.creditRefs !== 'object') w.creditRefs = {};
    w.creditRefs[ref] = Date.now();
    const refs = Object.keys(w.creditRefs);
    if (refs.length > 200) {
      refs.sort((a, b) => Number(w.creditRefs[a]) - Number(w.creditRefs[b]));
      for (const old of refs.slice(0, refs.length - 200)) delete w.creditRefs[old];
    }
  }
  persistence.upsertWallet(id, w);
  appendLedger({ uid: id, bucket: 'diamonds', delta: n,
    reference: ref || `credit:${id}:${Date.now()}:${n}`, kind: 'recharge_credit' });
  return { ...view(id), duplicate: false };
}

function allowSend(id) {
  const now = Date.now();
  const arr = (rate.get(id) || []).filter(t => now - t < 1000);
  if (arr.length >= 8) { rate.set(id, arr); return false; }
  arr.push(now); rate.set(id, arr);
  return true;
}

/** 从云端历史订单恢复幂等键（跨进程重启仍防重放） */
function restoreSeenOrders(entries) {
  if (!Array.isArray(entries)) return;
  for (const e of entries) {
    if (!e || !e.key) continue;
    seenOrders.set(String(e.key), Number(e.at) || Date.now());
  }
}

let lastOrderClean = 0;
function cleanOrders(now) {
  // 每 30 秒扫一次：旧实现只在 size>=1000 才清理，低负载时过期键永不回收，
  // 5 分钟后的同号重放会绕过幂等（虽然此时业务上算新单，但语义应一致）。
  if (now - lastOrderClean < 30000 && seenOrders.size < 1000) return;
  lastOrderClean = now;
  for (const [k, t] of seenOrders) if (now - t > IDEMPOTENT_TTL_MS) seenOrders.delete(k);
}

// 单调订单号：即使系统时间被 NTP 回拨也不会产生重复 id
let lastOrderMs = 0, orderSeq = 0;
function nextOrderId() {
  const now = Date.now();
  lastOrderMs = Math.max(now, lastOrderMs + 1);
  return 'g' + lastOrderMs.toString(36) + '-' + (++orderSeq).toString(36);
}

// 最近订单（供客户端/审计查询；内存上限 500 条）
const recentOrders = [];
function recordOrder(o) {
  recentOrders.push(o);
  if (recentOrders.length > 500) recentOrders.shift();
}

function appendLedger(entry) {
  try { return persistence.appendWalletLedger(entry); }
  catch (error) {
    // 钱包写入不能因为审计流水暂时失败而回滚到半扣款状态；
    // 安全日志会让值班人员发现“账本缺流水”的异常。
    try { require('./security_log').record('wallet_ledger_append_failed', 'critical', null, { reason: error.message }); } catch (_) {}
    return { ok: false, err: 'wallet ledger append failed' };
  }
}

function applyRemoteWallet(uid, data) {
  const w = walletOf(uid);
  const source = data && typeof data === 'object' ? data : {};
  w.diamonds = Math.max(0, Math.trunc(Number(source.diamonds) || 0));
  w.expirable = Math.max(0, Math.trunc(Number(source.expirable) || 0));
  w.expireAt = Math.max(0, Number(source.expireAt) || 0);
  if (Number.isFinite(Number(source.freeGiftTickets))) {
    w.freeGiftTickets = Math.max(0, Math.trunc(Number(source.freeGiftTickets)));
  }
  for (const field of ['sent', 'received', 'giftIncomeDiamonds']) {
    if (Number.isFinite(Number(source[field]))) w[field] = Math.max(0, Math.trunc(Number(source[field])));
  }
  return w;
}

function syncWalletBalance(uid, data) {
  return applyRemoteWallet(uid, data);
}

async function handleRemoteGift(ws, s, m, gift, rooms, to, clientOrderId, cost) {
  const toPublicId = to ? PublicId.publicIdOf(store, to) : '';
  const fromPublicId = PublicId.publicIdOf(store, s.id);
  let fromLevel = 0, fromNoble = false, fromTitle = '';
  try {
    const prof = require('./platform').viewProfile(s.id);
    fromLevel = prof.vip || 0; fromNoble = !!prof.noble;
    const wearing = prof.wearing || {};
    fromTitle = wearing.room || wearing.home || '';
  } catch (_) {}
  const orderKey = `${s.id}|${clientOrderId}`;
  const eventRef = `gift:${orderKey}`;
  const eventPayload = {
    eventRef, from: s.id, fromName: s.name, to, giftId: gift.id,
    giftName: gift.name, emoji: gift.emoji, color: gift.color,
    price: gift.price, cost, count: Math.trunc(Number(m.count || 1)), free: !!gift.free,
    roomId: s.roomId || '',
  };
  const receiverIncomeDiamonds = to && to !== s.id && !gift.free
    ? Math.floor(cost * 0.5) : 0;
  const result = await persistence.atomicGift({
    senderUid: s.id, senderPublicId: fromPublicId,
    receiverUid: to, receiverPublicId: toPublicId,
    clientOrderId, giftId: gift.id, count: eventPayload.count,
    unitPrice: gift.price, cost,
    free: !!gift.free, receiverIncomeDiamonds, roomId: s.roomId || '',
    eventRef, eventPayload, at: Date.now(),
  });
  if (!result || !result.ok) {
    ws.send(JSON.stringify({ t: 'err', code: result && result.code || 'GIFT_REJECTED',
      msg: result && result.err || '礼物暂时无法送出' }));
    return;
  }
  const settledIncome = Number.isFinite(Number(result.receiverIncomeDiamonds))
    ? Number(result.receiverIncomeDiamonds) : receiverIncomeDiamonds;
  const senderPrior = wallets.get(s.id) || {};
  const senderSnapshot = persistence.remoteAuthoritative === true
    ? { ...result.wallet, sent: (Number(senderPrior.sent) || 0) + eventPayload.count }
    : result.wallet;
  const w = applyRemoteWallet(s.id, senderSnapshot);
  if (to && result.receiverWallet) {
    const receiverPrior = wallets.get(to) || {};
    const receiverSnapshot = persistence.remoteAuthoritative === true
      ? { ...result.receiverWallet,
        received: (Number(receiverPrior.received) || 0) + eventPayload.count,
        giftIncomeDiamonds: (Number(receiverPrior.giftIncomeDiamonds) || 0) + settledIncome }
      : result.receiverWallet;
    applyRemoteWallet(to, receiverSnapshot);
  }
  try {
    const platform = require('./platform');
    if (typeof platform.syncWalletProjection === 'function') {
      platform.syncWalletProjection(s.id, w);
      if (to && result.receiverWallet) platform.syncWalletProjection(to, result.receiverWallet);
    }
  } catch (_) {}
  if (result.duplicate) {
    ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, duplicate: true,
      balance: (w.diamonds || 0) + (w.expirable || 0),
      permanent: w.diamonds || 0, expirable: w.expirable || 0,
      freeGiftTickets: w.freeGiftTickets || 0 }));
    return;
  }
  cleanOrders(Date.now());
  seenOrders.set(orderKey, Date.now());
  const orderId = s.id + '|' + nextOrderId();
  recordOrder({ id: orderId, clientOrderId, from: s.id, to, giftId: gift.id,
    cost, count: eventPayload.count, receiverIncomeDiamonds: settledIncome, at: Date.now() });
  const payload = {
    t: 'gift_broadcast', id: orderId, giftId: gift.id, name: gift.name,
    emoji: gift.emoji, effect: gift.effect, fxStyle: gift.fxStyle || 'spark',
    color: gift.color || '#FFC107', price: gift.price, count: eventPayload.count,
    free: !!gift.free, fromPublicId, fromName: s.name, fromLevel, fromNoble,
    fromTitle, receiverIncomeDiamonds: settledIncome, toPublicId,
    toName: to ? roomNameOf(rooms, s.roomId, to) : '',
    avatar: store.getProfile(s.id)?.avatar || '',
  };
  try {
    const room = s.roomId ? rooms.get(s.roomId) : null;
    if (room) room.broadcast(payload); else ws.send(JSON.stringify(payload));
  } catch (error) { console.error('[gift] remote broadcast failed:', error.message); }
  try {
    if (persistence.remoteAuthoritative === true) {
      await persistence.drainOutbox((type, event) =>
        typeof events.emitAsync === 'function' ? events.emitAsync(type, event) : events.emit(type, event));
    } else {
      // 本机 JSON 模式的 outbox 随钱包订单一起原子落盘；提交后再派发，
      // 服务重启也能从 pending 状态恢复平台经验/亲密度等后置事件。
      EventOutbox.recoverPending();
    }
  } catch (error) {
    // 钱货已经提交；outbox 保持 pending/retry，重启恢复时继续处理，不能向客户端谎报扣款失败。
    try { require('./security_log').record('remote_outbox_drain_failed', 'critical', null, { eventRef }); } catch (_) {}
    console.error('[gift] remote outbox drain failed:', error.message);
  }
  ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, cost,
    balance: (w.diamonds || 0) + (w.expirable || 0),
    permanent: w.diamonds || 0, expirable: w.expirable || 0,
    freeGiftTickets: w.freeGiftTickets || 0, receiverIncomeDiamonds: settledIncome }));
}

/**
 * 注册礼物协议处理器。返回 true 表示已处理。
 * @param {Map} rooms 房间表，用于取房间成员广播
 * @param {function} sendAll 全服广播（头像/资产变更时用）
 */
function makeHandler(rooms) {
  return function handleGift(ws, s, m) {
    switch (m.t) {
      case 'gift_list': {
        ws.send(JSON.stringify({
          t: 'gift_catalog', gifts: giftCatalog(), wallet: view(s.id),
        }));
        return true;
      }
      case 'wallet_get': {
        ws.send(JSON.stringify({ t: 'wallet', wallet: view(s.id) }));
        return true;
      }
      case 'order_list': {
        const mine = recentOrders.filter(o => o.from === s.id || o.to === s.id).slice(-50).reverse();
        ws.send(JSON.stringify({ t: 'order_list', orders: mine }));
        return true;
      }
      case 'gift_send': {
        const gift = giftById(m.giftId);
        if (!gift) { ws.send(JSON.stringify({ t: 'err', msg: '礼物不存在' })); return true; }
        let count = Math.trunc(Number(m.count || 1));
        if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
          ws.send(JSON.stringify({ t: 'err', msg: '数量需在 1~99 之间' })); return true;
        }
        // 幂等键强制必填且校验格式：否则客户端省略 clientOrderId 就能让服务端
        // 每次都生成新订单号、绕过去重重复扣款。合法客户端(GiftManager)总是携带。
        const clientOrderId = String(m.clientOrderId || '');
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientOrderId)) {
          ws.send(JSON.stringify({ t: 'err', msg: '订单号无效，请重试' })); return true;
        }
        const orderKey = `${s.id}|${clientOrderId}`;
        const now = Date.now();
        cleanOrders(now);
        const atomicOrderStore = persistence.remoteAuthoritative === true
          || persistence.localGiftAtomic === true;
        if (seenOrders.has(orderKey) && !atomicOrderStore) {
          // 同一订单重放：直接回成功，不重复扣款、不消耗限流额度
          ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, duplicate: true }));
          return true;
        }

        // 目标校验必须发生在任何扣款/消耗券之前。目标只接受当前房间成员，
        // 防止 publicId 失效、离房或伪造内部 uid 时出现“扣款成功但无人收礼”。
        const giftRoom = s.roomId ? rooms.get(s.roomId) : null;
        const requestedPublicId = String(m.toPublicId || '').trim();
        const requestedUid = String(m.to || '').trim();
        const hasTarget = !!(requestedPublicId || requestedUid);
        let to = '';
        if (requestedPublicId) {
          to = PublicId.lookup(store, requestedPublicId);
          if (!to) {
            ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个开麦号' })); return true;
          }
        } else if (requestedUid) {
          to = requestedUid;
        }
        if (hasTarget && (!giftRoom || !to || !giftRoom.members.has(to))) {
          ws.send(JSON.stringify({ t: 'err', code: 'target_not_in_room', msg: '收礼人必须在当前房间' })); return true;
        }
        const ageGate = AgePolicy.giftGate(store, s.id, to);
        if (!ageGate.ok) {
          try { require('./security_log').record(ageGate.code, 'warn', ws, { uid: s.id, target: to || '' }); } catch (_) {}
          ws.send(JSON.stringify({ t: 'err', code: ageGate.code, msg: ageGate.err })); return true;
        }
        if (to && to === s.id) {
          ws.send(JSON.stringify({ t: 'err', code: 'self_gift_forbidden', msg: '不能给自己送礼物' })); return true;
        }
        if (!allowSend(s.id)) {
          ws.send(JSON.stringify({ t: 'err', msg: '送礼太快了，请稍等一下' })); return true;
        }

        const cost = gift.price * count;
        if (persistence.remoteAuthoritative === true || persistence.localGiftAtomic === true) {
          if (persistence.localGiftAtomic === true) {
            const senderWallet = walletOf(s.id);
            sweepExpired(senderWallet, s.id);
            if (to) walletOf(to);
          }
          handleRemoteGift(ws, s, m, gift, rooms, to, clientOrderId, cost).catch(error => {
            try { require('./security_log').record('remote_gift_flow_failed', 'critical', null, { uid: s.id }); } catch (_) {}
            try { ws.send(JSON.stringify({ t: 'err', msg: '礼物处理失败，请稍后重试' })); } catch (_) {}
            console.error('[gift] remote atomic flow failed:', error.message);
          });
          return true;
        }
        const w = walletOf(s.id);
        let freeTicketResult = null;
        if (gift.free) {
          // 免费礼物也必须走服务端券账本；客户端不能把 price=0 当成无限供应。
          freeTicketResult = require('./platform').consumeFreeGift(s.id, count);
          if (!freeTicketResult.ok) {
            ws.send(JSON.stringify({ t: 'err', msg: freeTicketResult.err }));
            return true;
          }
          appendLedger({ uid: s.id, bucket: 'free_gift_ticket', delta: -count,
            reference: `gift:${orderKey}:ticket`, kind: 'gift_ticket_spend',
            counterpartUid: to, meta: { giftId: gift.id, count, roomId: s.roomId || '' } });
        } else {
          sweepExpired(w, s.id);
          if ((w.diamonds || 0) + (w.expirable || 0) < cost) {
            ws.send(JSON.stringify({ t: 'err', msg: '钻石不足，无法送出这份礼物' }));
            return true;
          }
        }
        seenOrders.set(orderKey, now);
        // 原子扣减（Node 单线程，同步执行天然原子）：优先花临期钻，减少过期浪费
        let left = cost;
        if (!gift.free) {
          if (w.expirable > 0) {
            const use = Math.min(w.expirable, left);
            w.expirable -= use; left -= use;
            if (w.expirable === 0) w.expireAt = 0;
          }
          w.diamonds = Math.max(0, (w.diamonds || 0) - left);
          appendLedger({ uid: s.id, bucket: 'wallet', delta: -cost,
            reference: `gift:${orderKey}:debit`, kind: 'gift_debit',
            counterpartUid: to, meta: { giftId: gift.id, count, roomId: s.roomId || '' } });
        }
        w.sent += count;
        persistence.upsertWallet(s.id, w);

        // 目标已经在扣款前完成校验；无目标时允许房间内的公共礼物玩法。
        let receiverIncomeDiamonds = 0;
        if (to) {
          const rw = walletOf(to);
          rw.received += count;
          // 收礼分成固定为礼物总价值的 50%，向下取整避免 1 钻礼物产生通胀。
          // 这笔收入是可继续消费的永久钻，同时单独累计，便于未来提现/结算审计。
          receiverIncomeDiamonds = Math.floor(cost * 0.5);
          if (receiverIncomeDiamonds > 0) {
            rw.diamonds += receiverIncomeDiamonds;
            rw.giftIncomeDiamonds = (rw.giftIncomeDiamonds || 0) + receiverIncomeDiamonds;
            appendLedger({ uid: to, bucket: 'diamonds', delta: receiverIncomeDiamonds,
              reference: `gift:${orderKey}:income:${to}`, kind: 'gift_income',
              counterpartUid: s.id, meta: { giftId: gift.id, count, roomId: s.roomId || '' } });
          }
          persistence.upsertWallet(to, rw);
        }
        // 落云/广播用服务端单调号（带 uid 前缀）：客户端订单号只做幂等键，
        // 两个用户构造相同 clientOrderId 也不会在云表 onConflict 时互相覆盖。
        const orderId = s.id + '|' + nextOrderId();
        // 订单落云：order_id 直接用「uid|clientOrderId」幂等键，
        // 这样重启后 loadOrderKeys 能把去重表灌回内存，防止旧单重放二次扣款。
        persistence.insertOrder(orderKey, s.id, gift.id, cost, count, to, receiverIncomeDiamonds, s.roomId || '');
        recordOrder({ id: orderId, clientOrderId, from: s.id, to, giftId: gift.id, cost, count,
          receiverIncomeDiamonds, at: Date.now() });

        // 身份可视化：送礼人等级/贵族/称号随广播下发，让"钱被看见"的同时"身份被看见"
        let fromLevel = 0, fromNoble = false, fromTitle = '';
        try {
          const prof = require('./platform').viewProfile(s.id);
          fromLevel = prof.vip || 0; fromNoble = !!prof.noble;
          const w = prof.wearing || {};
          fromTitle = w.room || w.home || '';
        } catch (_) { }
        const fromPublicId = PublicId.publicIdOf(store, s.id);
        const toPublicId = to ? PublicId.publicIdOf(store, to) : '';
        const payload = JSON.stringify({
          t: 'gift_broadcast',
          id: orderId,
          giftId: gift.id, name: gift.name, emoji: gift.emoji,
          effect: gift.effect, fxStyle: gift.fxStyle || 'spark', color: gift.color || '#FFC107', price: gift.price, count, free: !!gift.free,
          fromPublicId, fromName: s.name,
          fromLevel, fromNoble, fromTitle, receiverIncomeDiamonds,
          toPublicId, toName: to ? roomNameOf(rooms, s.roomId, to) : '',
          avatar: store.getProfile(s.id)?.avatar || '',
        });
        // 房间隔离：只发给同房间成员，不进聊天记录、不进狼人密语。
        // 广播异常绝不能吞掉后面的飞轮事件（钱货已对等，飞轮也必须落账）。
        try {
          const room = s.roomId ? rooms.get(s.roomId) : null;
          if (room) room.broadcast(JSON.parse(payload));
          else ws.send(payload);
        } catch (e) { console.error('[gift] broadcast failed:', e.message); }
        // 一次付费三重回报：投递平台事件（VIP/人气/房间经验/亲密值/活跃），
        // 由 platform.js 订阅处理；事件异常不影响已完成的扣款与广播。
        EventOutbox.publish('gift', { eventRef: `gift:${orderKey}`, from: s.id, fromName: s.name, to, giftId: gift.id,
          giftName: gift.name, emoji: gift.emoji, color: gift.color,
          price: gift.price, cost, count, free: !!gift.free, receiverIncomeDiamonds, roomId: s.roomId });
        ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, cost,
          balance: (w.diamonds || 0) + (w.expirable || 0),
          permanent: w.diamonds || 0, expirable: w.expirable || 0,
          freeGiftTickets: freeTicketResult ? freeTicketResult.tickets : undefined,
          receiverIncomeDiamonds }));
        return true;
      }
      default: return false;
    }
  };
}

function roomNameOf(rooms, roomId, uid) {
  const room = rooms.get(roomId);
  if (room) return room.memberName(uid);
  return String((store.getProfile(uid) || {}).name || '玩家');
}

module.exports = { makeHandler, CATALOG, BY_ID, giftCatalog, giftById, walletOf, view, hydrateWallet,
  syncWalletBalance, grantExpirable, creditDiamonds, spendDiamonds, sweepExpired, available,
  localWalletAction, restoreSeenOrders, recordLedger: appendLedger, EXPIRE_MS, START_DIAMONDS };
