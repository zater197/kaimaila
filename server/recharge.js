/*
 * 充值业务边界：WebSocket 只创建待支付订单，HTTP 回调才允许入账。
 * 这里不实现任何“客户端点一下就成功”的测试支付；未配置支付密钥时，
 * 客户端只能看到商品目录并收到 PAYMENT_NOT_CONFIGURED。
 */
'use strict';

const store = require('./store');
const Gift = require('./gift');
const P = require('./payment_core');
const Security = require('./security_log');
const persistence = require('./persistence');
const crypto = require('crypto');

function orders() {
  const p = store.state.platform;
  if (!p.rechargeOrders || typeof p.rechargeOrders !== 'object') p.rechargeOrders = {};
  return p.rechargeOrders;
}

function ledger() {
  const p = store.state.platform;
  if (!Array.isArray(p.rechargeLedger)) p.rechargeLedger = [];
  return p.rechargeLedger;
}

function configured() {
  return !!String(process.env.KM_PAYMENT_SECRET || '').trim();
}

function catalog() {
  return Object.entries(P.PRODUCTS).map(([id, p]) => ({
    id, title: p.title, priceFen: p.priceFen, diamonds: p.diamonds,
  }));
}

function send(ws, payload) { try { ws.send(JSON.stringify(payload)); } catch (_) {} }

function create(uid, productId, clientOrderId) {
  if (!configured()) {
    const e = new Error('PAYMENT_NOT_CONFIGURED');
    e.code = 'PAYMENT_NOT_CONFIGURED';
    throw e;
  }
  const key = `${String(uid)}|${String(clientOrderId)}`;
  const all = orders();
  if (all[key]) return { order: all[key], duplicate: true };
  const order = P.createOrder({ uid, productId, clientOrderId });
  P.markPending(order);
  order.provider = String(process.env.KM_PAYMENT_PROVIDER || 'gateway').slice(0, 32);
  all[key] = order;
  store.saveSoon();
  return { order, duplicate: false };
}

async function createRemote(uid, productId, clientOrderId, publicId = '') {
  if (!configured()) {
    const e = new Error('PAYMENT_NOT_CONFIGURED');
    e.code = 'PAYMENT_NOT_CONFIGURED';
    throw e;
  }
  const order = P.createOrder({ uid, productId, clientOrderId });
  P.markPending(order);
  order.provider = String(process.env.KM_PAYMENT_PROVIDER || 'gateway').slice(0, 32);
  const result = await persistence.atomicRechargeCreate({ order, publicId: publicId || uid });
  if (!result || result.ok !== true) {
    const e = new Error(result && result.err || '充值订单创建失败');
    e.code = result && result.code || 'CREATE_FAILED';
    throw e;
  }
  return { order: result.order, duplicate: !!result.duplicate };
}

function find(orderId) {
  return Object.values(orders()).find(o => o && String(o.orderId) === String(orderId));
}

function findProviderEvent(provider, providerEventId) {
  const p = String(provider || '').trim();
  const e = String(providerEventId || '').trim();
  if (!p || !e) return null;
  return Object.values(orders()).find(order => order
    && String(order.provider || '') === p
    && String(order.providerEventId || '') === e) || null;
}

function ledgerEntry(orderId) {
  return ledger().find(entry => entry && entry.reference === 'recharge:' + String(orderId));
}

/**
 * 将 PAID 订单恢复到 CREDITED。
 *
 * 充值是跨钱包、订单、账本三个持久化对象的事务；Node 进程可能在任意
 * await/落盘边界退出，所以这里用 wallet.creditRefs 做服务端幂等锚点：
 * 回调重试时即使订单已是 PAID，也不会重复增加钻石；账本缺失则补齐。
 */
function creditPaidOrder(order) {
  if (!order || ![P.STATUS.PAID, P.STATUS.CREDITED].includes(order.status)) {
    throw new Error('只有已支付订单才能入账');
  }
  const ref = 'recharge:' + String(order.orderId);
  let wallet;
  if (order.status === P.STATUS.PAID) {
    wallet = Gift.creditDiamonds(order.uid, order.diamonds, ref);
    P.markCredited(order);
  } else {
    wallet = Gift.view(order.uid);
  }
  if (!ledgerEntry(order.orderId)) {
    ledger().push(P.ledgerCredit(order));
    if (ledger().length > 5000) ledger().splice(0, ledger().length - 5000);
  }
  // 充值订单账本和钱包流水同时保留：前者用于订单/渠道对账，后者用于核对
  // “余额变化是否都有业务来源”。Gift.creditDiamonds 自身按 ref 幂等，
  // 钱包流水也用同一充值引用幂等，回调重放不会产生第二笔收入。
  try {
    const persistence = require('./persistence');
    persistence.appendWalletLedger({
      uid: order.uid, bucket: 'diamonds', delta: order.diamonds,
      reference: ref, kind: 'recharge_credit',
      meta: { productId: order.productId, provider: order.provider || '' },
    });
  } catch (_) { /* 安全日志由 Gift.creditDiamonds / 回调状态负责 */ }
  store.saveSoon();
  return { wallet, repaired: !!wallet && wallet.duplicate === true };
}

/**
 * 通用支付网关回调：raw 必须是未改写的 JSON 字符串；签名为
 * HMAC-SHA256(timestamp + '.' + raw)，密钥来自 KM_PAYMENT_SECRET。
 */
function handleCallback(raw, headers) {
  if (!configured()) {
    Security.record('payment_callback_unconfigured', 'warn', null, {});
    return { ok: false, status: 503, code: 'PAYMENT_NOT_CONFIGURED' };
  }
  const timestamp = Number(headers['x-km-timestamp'] || headers['x-timestamp'] || 0);
  const signature = headers['x-km-signature'] || headers['x-signature'] || '';
  if (!P.verifyEvent({ raw, secret: process.env.KM_PAYMENT_SECRET,
    timestamp, signature })) {
    Security.record('payment_invalid_signature', 'critical', null, { timestamp });
    return { ok: false, status: 401, code: 'INVALID_SIGNATURE' };
  }
  let event;
  try { event = JSON.parse(raw); } catch (_) {
    Security.record('payment_invalid_json', 'warn', null, {});
    return { ok: false, status: 400, code: 'INVALID_JSON' };
  }
  const order = find(event.orderId);
  if (!order) {
    Security.record('payment_order_not_found', 'warn', null, { orderId: String(event.orderId || '').slice(0, 96) });
    return { ok: false, status: 404, code: 'ORDER_NOT_FOUND' };
  }
  const eventProvider = String(event.provider || '').trim();
  const eventId = String(event.providerEventId || '').trim();
  const reused = findProviderEvent(eventProvider, eventId);
  if (reused && String(reused.orderId) !== String(order.orderId)) {
    Security.record('payment_provider_event_reused', 'critical', null, {
      orderId: String(order.orderId).slice(0, 96),
      reusedOrderId: String(reused.orderId).slice(0, 96),
      provider: eventProvider.slice(0, 32), providerEventId: eventId.slice(0, 128),
    });
    return { ok: false, status: 409, code: 'PROVIDER_EVENT_REUSED' };
  }
  try {
    const result = P.applyPaidEvent(order, event);
    if (result.duplicate && order.status === P.STATUS.CREDITED) {
      // 正常重放，或上次已落订单但账本尚未落盘；统一走修复路径。
      const repaired = creditPaidOrder(order);
      return { ok: true, duplicate: true, repaired: repaired.repaired, orderId: order.orderId };
    }
    const credited = creditPaidOrder(order);
    return { ok: true, credited: true, orderId: order.orderId,
      diamonds: order.diamonds, balance: credited.wallet.available };
  } catch (e) {
    Security.record('payment_state_error', 'critical', null, { orderId: order.orderId, reason: e.message });
    return { ok: false, status: 409, code: e.message || 'PAYMENT_STATE_ERROR' };
  }
}

function verifiedCallback(raw, headers) {
  if (!configured()) {
    Security.record('payment_callback_unconfigured', 'warn', null, {});
    return { ok: false, status: 503, code: 'PAYMENT_NOT_CONFIGURED' };
  }
  const timestamp = Number(headers['x-km-timestamp'] || headers['x-timestamp'] || 0);
  const signature = headers['x-km-signature'] || headers['x-signature'] || '';
  if (!P.verifyEvent({ raw, secret: process.env.KM_PAYMENT_SECRET, timestamp, signature })) {
    Security.record('payment_invalid_signature', 'critical', null, { timestamp });
    return { ok: false, status: 401, code: 'INVALID_SIGNATURE' };
  }
  let event;
  try { event = JSON.parse(raw); } catch (_) {
    Security.record('payment_invalid_json', 'warn', null, {});
    return { ok: false, status: 400, code: 'INVALID_JSON' };
  }
  return { ok: true, event,
    callbackDigest: crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex') };
}

/**
 * PostgreSQL 权威充值回调：验签在 HTTP 边界完成，订单/余额/流水/outbox
 * 在同一数据库事务完成；进程重启后不依赖本机 JSON 订单恢复。
 */
async function handleCallbackAsync(raw, headers = {}) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicRechargeCredit !== 'function') {
    return handleCallback(raw, headers);
  }
  const verified = verifiedCallback(raw, headers);
  if (!verified.ok) return verified;
  try {
    const result = await persistence.atomicRechargeCredit({
      event: verified.event, callbackDigest: verified.callbackDigest,
    });
    if (!result || result.ok !== true) {
      Security.record('payment_state_error', 'critical', null, {
        orderId: String(verified.event.orderId || '').slice(0, 96),
        reason: String(result && (result.code || result.err) || 'atomic credit rejected').slice(0, 160),
      });
      return { ok: false, status: result && result.status || 409,
        code: result && (result.code || result.err) || 'PAYMENT_STATE_ERROR' };
    }
    if (result.wallet && typeof Gift.syncWalletBalance === 'function') {
      Gift.syncWalletBalance(result.order && result.order.uid, result.wallet);
    }
    return {
      ok: true, credited: !result.duplicate, duplicate: !!result.duplicate,
      orderId: result.order && result.order.orderId,
      diamonds: result.order && result.order.diamonds,
      balance: result.wallet && result.wallet.available,
    };
  } catch (e) {
    Security.record('payment_state_error', 'critical', null, {
      orderId: String(verified.event.orderId || '').slice(0, 96), reason: e.message,
    });
    return { ok: false, status: 503, code: 'PAYMENT_PERSISTENCE_UNAVAILABLE' };
  }
}

/** 退款回调只允许支付渠道签名调用；余额不足时事务拒绝并留给人工审核。 */
async function handleRefundCallbackAsync(raw, headers = {}) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicRechargeRefund !== 'function') {
    return { ok: false, status: 503, code: 'REFUND_NOT_CONFIGURED' };
  }
  const verified = verifiedCallback(raw, headers);
  if (!verified.ok) return verified;
  const event = verified.event || {};
  try {
    const result = await persistence.atomicRechargeRefund({
      orderId: event.orderId, provider: event.provider,
      providerRefundId: event.providerRefundId,
      providerRefundEventId: event.providerRefundEventId,
      reason: event.reason, callbackDigest: verified.callbackDigest,
    });
    if (!result || result.ok !== true) {
      Security.record('payment_refund_state_error', 'critical', null, {
        orderId: String(event.orderId || '').slice(0, 96),
        reason: String(result && (result.code || result.err) || 'atomic refund rejected').slice(0, 160),
      });
      return { ok: false, status: result && result.status || 409,
        code: result && (result.code || result.err) || 'REFUND_STATE_ERROR' };
    }
    if (result.wallet && typeof Gift.syncWalletBalance === 'function') {
      Gift.syncWalletBalance(result.order && result.order.uid, result.wallet);
    }
    return { ok: true, refunded: !result.duplicate, duplicate: !!result.duplicate,
      orderId: result.order && result.order.orderId,
      balance: result.wallet && result.wallet.available };
  } catch (e) {
    Security.record('payment_refund_state_error', 'critical', null, {
      orderId: String(event.orderId || '').slice(0, 96), reason: e.message,
    });
    return { ok: false, status: 503, code: 'REFUND_PERSISTENCE_UNAVAILABLE' };
  }
}

function makeHandler() {
  return function handleRecharge(ws, s, m) {
    switch (m.t) {
      case 'recharge_catalog':
        send(ws, { t: 'recharge_catalog', products: catalog(),
          configured: configured(), provider: configured()
            ? String(process.env.KM_PAYMENT_PROVIDER || 'gateway') : '' });
        return true;
      case 'recharge_create': {
        if (!s || !s.accountLoginId) {
          send(ws, { t: 'recharge_error', code: 'LOGIN_REQUIRED', msg: '请先登录或注册账号后再充值' });
          return true;
        }
        const clientOrderId = String(m.clientOrderId || '');
        if (!/^[A-Za-z0-9_-]{8,96}$/.test(clientOrderId)) {
          send(ws, { t: 'recharge_error', code: 'INVALID_ORDER_ID', msg: '充值订单号无效，请重试' }); return true;
        }
        const productId = String(m.productId || '');
        if (persistence.remoteAuthoritative === true) {
          createRemote(s.id, productId, clientOrderId, s.publicId || s.id).then(result => {
            send(ws, { t: 'recharge_order', duplicate: result.duplicate,
              order: result.order, message: '请在已配置的支付渠道完成付款' });
          }).catch(e => {
            send(ws, { t: 'recharge_error', code: e.code || 'CREATE_FAILED',
              msg: e.code === 'PAYMENT_NOT_CONFIGURED' ? '支付通道尚未配置，请联系管理员' : e.message });
          });
          return true;
        }
        try {
          const result = create(s.id, productId, clientOrderId);
          send(ws, { t: 'recharge_order', duplicate: result.duplicate,
            order: result.order, message: '请在已配置的支付渠道完成付款' });
        } catch (e) {
          send(ws, { t: 'recharge_error', code: e.code || 'CREATE_FAILED',
            msg: e.code === 'PAYMENT_NOT_CONFIGURED' ? '支付通道尚未配置，请联系管理员' : e.message });
        }
        return true;
      }
      case 'recharge_status': {
        if (!s || !s.accountLoginId) {
          send(ws, { t: 'recharge_error', code: 'LOGIN_REQUIRED', msg: '请先登录或注册账号后再查询充值订单' });
          return true;
        }
        if (persistence.remoteAuthoritative === true) {
          persistence.getRechargeOrder({ orderId: m.orderId, uid: s.id }).then(order => {
            if (!order) send(ws, { t: 'recharge_error', code: 'ORDER_NOT_FOUND', msg: '充值订单不存在' });
            else send(ws, { t: 'recharge_status', order });
          }).catch(() => send(ws, { t: 'recharge_error', code: 'STATUS_UNAVAILABLE', msg: '订单状态暂不可查询' }));
          return true;
        }
        const order = find(m.orderId);
        if (!order || order.uid !== s.id) { send(ws, { t: 'recharge_error', code: 'ORDER_NOT_FOUND', msg: '充值订单不存在' }); return true; }
        send(ws, { t: 'recharge_status', order }); return true;
      }
      default: return false;
    }
  };
}

module.exports = { makeHandler, catalog, configured, create, createRemote, find, handleCallback,
  handleCallbackAsync, handleRefundCallbackAsync, orders, ledger };
