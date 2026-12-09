/*
 * 充值核心：只处理订单状态、幂等和账本规则，不绑定具体支付渠道。
 *
 * 生产接入约束：
 *  - 客户端只能提交 productId，金额/钻石数来自 PRODUCTS；
 *  - 所有金额使用整数分，禁止浮点；
 *  - 只有服务端验签后的 provider 事件才能入账；
 *  - 同一个 providerEventId / orderId 只能产生一次账本入账；
 *  - 退款只能从 PAID/CREDITED 转 REFUNDED，不允许重复扣回。
 */
'use strict';

const crypto = require('crypto');

const PRODUCTS = Object.freeze({
  diamonds_60:  { priceFen: 600,  diamonds: 60,   title: '60钻石' },
  diamonds_330: { priceFen: 3000, diamonds: 330,  title: '330钻石' },
  diamonds_1080:{ priceFen: 9800, diamonds: 1080, title: '1080钻石' },
});

const STATUS = Object.freeze({
  CREATED: 'CREATED',
  PENDING: 'PENDING',
  PAID: 'PAID',
  CREDITED: 'CREDITED',
  REFUNDED: 'REFUNDED',
  CLOSED: 'CLOSED',
});

function text(v, max = 128) { return String(v == null ? '' : v).trim().slice(0, max); }
function product(productId) { return PRODUCTS[text(productId, 64)] || null; }

function createOrder({ uid, productId, clientOrderId, now = Date.now(), orderId }) {
  const user = text(uid, 96);
  const clientKey = text(clientOrderId, 96);
  const p = product(productId);
  if (!user) throw new Error('未登录用户不能充值');
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(clientKey)) throw new Error('充值订单号无效');
  if (!p) throw new Error('充值商品不存在');
  const id = orderId || ('p_' + crypto.randomBytes(16).toString('hex'));
  return {
    orderId: id, clientOrderId: clientKey, uid: user, productId: text(productId, 64),
    priceFen: p.priceFen, diamonds: p.diamonds, currency: 'CNY',
    status: STATUS.CREATED, provider: '', providerTradeId: '', providerEventId: '',
    createdAt: now, updatedAt: now, creditedAt: 0, refundedAt: 0,
  };
}

function signEvent(raw, secret, timestamp) {
  const body = `${timestamp}.${raw}`;
  return crypto.createHmac('sha256', String(secret || '')).update(body, 'utf8').digest('hex');
}

function verifyEvent({ raw, secret, timestamp, signature, now = Date.now(), toleranceMs = 5 * 60 * 1000 }) {
  const ts = Number(timestamp);
  if (!raw || !secret || !Number.isFinite(ts) || Math.abs(now - ts) > toleranceMs) return false;
  const expected = signEvent(raw, secret, ts);
  const supplied = String(signature || '');
  return supplied.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

function markPending(order, now = Date.now()) {
  if (!order || order.status !== STATUS.CREATED) throw new Error('订单状态不允许发起支付');
  order.status = STATUS.PENDING; order.updatedAt = now; return order;
}

function applyPaidEvent(order, event, now = Date.now()) {
  if (!order || !event) throw new Error('支付事件无效');
  if (![STATUS.PENDING, STATUS.PAID, STATUS.CREDITED].includes(order.status)) {
    if (order.status === STATUS.REFUNDED) throw new Error('已退款订单不能再次入账');
    throw new Error('订单状态不允许入账');
  }
  const eventProvider = text(event.provider, 32);
  const providerTradeId = text(event.providerTradeId, 128);
  const providerEventId = text(event.providerEventId, 128);
  if (!eventProvider || !providerTradeId || !providerEventId) {
    throw new Error('支付回调凭证缺失');
  }
  if (order.provider && eventProvider !== order.provider) {
    throw new Error('支付渠道不匹配');
  }
  if (String(event.orderId) !== String(order.orderId)
      || String(event.productId) !== String(order.productId)
      || Number(event.amountFen) !== order.priceFen
      || String(event.currency || '') !== order.currency) throw new Error('支付金额或商品不匹配');
  if (order.status === STATUS.CREDITED) return { order, credited: false, duplicate: true };
  if (order.status === STATUS.PAID) {
    // PAID 是入账事务的中间态：同一 providerEventId 重试不能再次进入发放逻辑。
    if (providerEventId === String(order.providerEventId || '')) {
      return { order, credited: false, duplicate: true };
    }
    throw new Error('订单正在入账，请稍后查询状态');
  }
  order.status = STATUS.PAID;
  order.provider = eventProvider;
  order.providerTradeId = providerTradeId;
  order.providerEventId = providerEventId;
  order.updatedAt = now;
  return { order, credited: true, duplicate: false };
}

function markCredited(order, now = Date.now()) {
  if (!order || order.status !== STATUS.PAID) throw new Error('只有已支付订单才能入账');
  order.status = STATUS.CREDITED; order.creditedAt = now; order.updatedAt = now; return order;
}

function markRefunded(order, now = Date.now()) {
  if (!order || ![STATUS.PAID, STATUS.CREDITED].includes(order.status)) {
    throw new Error('只有已支付订单才能退款');
  }
  if (order.status === STATUS.REFUNDED) return { order, refunded: false, duplicate: true };
  order.status = STATUS.REFUNDED; order.refundedAt = now; order.updatedAt = now;
  return { order, refunded: true, duplicate: false };
}

function ledgerCredit(order, now = Date.now()) {
  if (!order || ![STATUS.PAID, STATUS.CREDITED].includes(order.status)) {
    throw new Error('未支付订单不能生成充值分录');
  }
  return {
    reference: 'recharge:' + order.orderId,
    uid: order.uid, currency: order.currency, amountFen: order.priceFen,
    diamonds: order.diamonds, debit: 'provider_clearing', credit: 'user_diamonds', at: now,
  };
}

module.exports = {
  PRODUCTS, STATUS, product, createOrder, signEvent, verifyEvent,
  markPending, applyPaidEvent, markCredited, markRefunded, ledgerCredit,
};
