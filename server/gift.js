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

const store = require('./store');
const cloud = require('./cloud_store');
const events = require('./events');

// 礼物目录：price 单位=钻，1 钻≈0.01 元（仅展示，测试版不产生真实扣费）
// 覆盖 1~9999 全价格带，三档特效 float/banner/fullscreen，对标对方的引流→连击→炫耀阶梯。
// effect 还可带 color（飘屏色）、audio（音效名），客户端按此渲染。
const CATALOG = [
  { id: 'cookie',   name: '熊熊曲奇',   emoji: '🐻', price: 1,    effect: 'float',      color: '#8B5A2B' },
  { id: 'tea',      name: '小花杯',     emoji: '🍵', price: 5,    effect: 'float',      color: '#4CAF50' },
  { id: 'candy',    name: '棒棒糖',     emoji: '🍭', price: 10,   effect: 'float',      color: '#FF80AB' },
  { id: 'flower',   name: '玫瑰花',     emoji: '🌹', price: 20,   effect: 'float',      color: '#E53935' },
  { id: 'rainbow',  name: '彩虹云朵',   emoji: '🌈', price: 66,   effect: 'banner',     color: '#7E57C2' },
  { id: 'burger',   name: '汉堡',       emoji: '🍔', price: 88,   effect: 'banner',     color: '#FF9800' },
  { id: 'cake',     name: '生日蛋糕',   emoji: '🎂', price: 131,  effect: 'banner',     color: '#F06292' },
  { id: 'heart',    name: '爱心',       emoji: '💗', price: 199,  effect: 'banner',     color: '#E91E63' },
  { id: 'moon',     name: '月念星湫安', emoji: '🌙', price: 188,  effect: 'fullscreen', color: '#5C6BC0' },
  { id: 'star',     name: '星辰大海',   emoji: '⭐', price: 299,  effect: 'fullscreen', color: '#FFD54F' },
  { id: 'crown',    name: '皇冠',       emoji: '👑', price: 520,  effect: 'fullscreen', color: '#FFC107' },
  { id: 'rocket',   name: '火箭',       emoji: '🚀', price: 999,  effect: 'fullscreen', color: '#29B6F6' },
  { id: 'castle',   name: '梦幻城堡',   emoji: '🏰', price: 1314, effect: 'fullscreen', color: '#AB47BC' },
  { id: 'superman', name: '超级英雄',   emoji: '🦸', price: 1999, effect: 'fullscreen', color: '#EF5350' },
  { id: 'yacht',    name: '豪华游艇',   emoji: '🛥️', price: 3344, effect: 'fullscreen', color: '#26C6DA' },
  { id: 'plane',    name: '私人飞机',   emoji: '✈️', price: 6666, effect: 'fullscreen', color: '#42A5F5' },
  { id: 'galaxy',   name: '银河系',     emoji: '🌌', price: 9999, effect: 'fullscreen', color: '#7E57C2' },
];
// Map 而非普通对象：杜绝 giftId="__proto__"/"constructor" 的原型链绕过
const BY_ID = new Map(CATALOG.map(g => [g.id, g]));

const START_DIAMONDS = 10000;            // 新用户赠送的测试余额
const MAX_COUNT = 99;                    // 单次连击上限
const IDEMPOTENT_TTL_MS = 5 * 60 * 1000; // 幂等键保留 5 分钟

const wallets = new Map();    // id -> { diamonds, sent, received }（内存，随服务重启）
const seenOrders = new Map(); // `${id}|${clientOrderId}` -> timestamp
const rate = new Map();       // id -> [timestamps]，礼物限流

const EXPIRE_MS = 60 * 24 * 3600 * 1000; // 限时钻石 2 个月回收

function walletOf(id) {
  let w = wallets.get(id);
  if (!w) {
    // 双桶：diamonds=永久钻，expirable=任务奖励限时钻（带到期时间）
    w = { diamonds: START_DIAMONDS, expirable: 0, expireAt: 0, sent: 0, received: 0 };
    wallets.set(id, w);
    // 新用户首次创建钱包时落云，确保跨重启余额稳定
    cloud.upsertWallet(id, w);
  }
  return w;
}

/** 启动时由云适配层恢复钱包（不触发落云写入，避免覆盖） */
function hydrateWallet(id, data) {
  if (!id || !data) return;
  wallets.set(String(id), {
    diamonds: Number(data.diamonds) || 0,
    expirable: Number(data.expirable) || 0,
    expireAt: Number(data.expireAt) || 0,
    sent: Number(data.sent) || 0,
    received: Number(data.received) || 0,
  });
}

/** 清理已过期限时钻（惰性：读钱包/扣款时调用） */
function sweepExpired(w, uid) {
  if (!w || !w.expirable || !w.expireAt) return 0;
  if (Date.now() < w.expireAt) return 0;
  const gone = w.expirable;
  w.expirable = 0; w.expireAt = 0;
  // 回收后立刻落云，避免重启后过期钻复活
  if (uid) cloud.upsertWallet(uid, w);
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
  cloud.upsertWallet(id, w);
  return { ok: true, expirable: w.expirable, expireAt: w.expireAt };
}

/** 可用总额 = 永久 + 未过期限时 */
function available(w) {
  sweepExpired(w);
  return (w.diamonds || 0) + (w.expirable || 0);
}

function view(id) {
  const w = walletOf(id);
  sweepExpired(w, id);
  return { diamonds: w.diamonds, expirable: w.expirable || 0,
    expireAt: w.expireAt || 0, sent: w.sent, received: w.received,
    available: available(w) };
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
          t: 'gift_catalog', gifts: CATALOG, wallet: view(s.id),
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
        const gift = BY_ID.get(String(m.giftId || ''));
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
        if (seenOrders.has(orderKey)) {
          // 同一订单重放：直接回成功，不重复扣款、不消耗限流额度
          ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, duplicate: true }));
          return true;
        }
        if (!allowSend(s.id)) {
          ws.send(JSON.stringify({ t: 'err', msg: '送礼太快了，请稍等一下' })); return true;
        }

        const cost = gift.price * count;
        const w = walletOf(s.id);
        sweepExpired(w, s.id);
        if ((w.diamonds || 0) + (w.expirable || 0) < cost) {
          ws.send(JSON.stringify({ t: 'err', msg: '钻石不足，无法送出这份礼物' }));
          return true;
        }
        seenOrders.set(orderKey, now);
        // 原子扣减（Node 单线程，同步执行天然原子）：优先花临期钻，减少过期浪费
        let left = cost;
        if (w.expirable > 0) {
          const use = Math.min(w.expirable, left);
          w.expirable -= use; left -= use;
          if (w.expirable === 0) w.expireAt = 0;
        }
        w.diamonds = Math.max(0, (w.diamonds || 0) - left);
        w.sent += count;
        cloud.upsertWallet(s.id, w);

        // 只给同房间在线成员计数，避免给任意 id 创建钱包刷收礼数
        let to = String(m.to || '');
        const giftRoom = s.roomId ? rooms.get(s.roomId) : null;
        if (to && to !== s.id && (!giftRoom || !giftRoom.members.has(to))) to = '';
        if (to) {
          const rw = walletOf(to);
          rw.received += count;
          cloud.upsertWallet(to, rw);
        }
        // 落云/广播用服务端单调号（带 uid 前缀）：客户端订单号只做幂等键，
        // 两个用户构造相同 clientOrderId 也不会在云表 onConflict 时互相覆盖。
        const orderId = s.id + '|' + nextOrderId();
        // 订单落云：order_id 直接用「uid|clientOrderId」幂等键，
        // 这样重启后 loadOrderKeys 能把去重表灌回内存，防止旧单重放二次扣款。
        cloud.insertOrder(orderKey, s.id, gift.id, cost, count, to);
        recordOrder({ id: orderId, clientOrderId, from: s.id, to, giftId: gift.id, cost, count, at: Date.now() });

        // 身份可视化：送礼人等级/贵族/称号随广播下发，让"钱被看见"的同时"身份被看见"
        let fromLevel = 0, fromNoble = false, fromTitle = '';
        try {
          const prof = require('./platform').viewProfile(s.id);
          fromLevel = prof.vip || 0; fromNoble = !!prof.noble;
          const w = prof.wearing || {};
          fromTitle = w.room || w.home || '';
        } catch (_) { }
        const payload = JSON.stringify({
          t: 'gift_broadcast',
          id: orderId,
          giftId: gift.id, name: gift.name, emoji: gift.emoji,
          effect: gift.effect, color: gift.color || '#FFC107', price: gift.price, count,
          from: s.id, fromName: s.name,
          fromLevel, fromNoble, fromTitle,
          to, toName: to ? (s.roomId ? roomNameOf(rooms, s.roomId, to) : to) : '',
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
        events.emit('gift', { from: s.id, fromName: s.name, to, giftId: gift.id,
          giftName: gift.name, emoji: gift.emoji, color: gift.color,
          price: gift.price, cost, count, roomId: s.roomId });
        ws.send(JSON.stringify({ t: 'gift_ok', id: clientOrderId, cost,
          balance: (w.diamonds || 0) + (w.expirable || 0),
          permanent: w.diamonds || 0, expirable: w.expirable || 0 }));
        return true;
      }
      default: return false;
    }
  };
}

function roomNameOf(rooms, roomId, uid) {
  const room = rooms.get(roomId);
  return room ? room.memberName(uid) : uid;
}

module.exports = { makeHandler, CATALOG, BY_ID, walletOf, view, hydrateWallet,
  grantExpirable, sweepExpired, available, restoreSeenOrders, EXPIRE_MS, START_DIAMONDS };
