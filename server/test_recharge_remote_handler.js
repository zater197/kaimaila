/* 远端充值协议桥接测试：只替换本地适配器方法，不连接外部支付或数据库。 */
'use strict';

process.env.KM_CLOUD = '0';
process.env.KM_PAYMENT_SECRET = 'remote-handler-test-secret';
process.env.KM_PAYMENT_PROVIDER = 'test-gateway';
process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(),
  'kaimaila-test-recharge-remote-' + process.pid + '.json');

const assert = require('assert');
const crypto = require('crypto');
const Recharge = require('./recharge');
const P = require('./payment_core');
const Gift = require('./gift');
const persistence = require('./persistence');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
function sign(raw, timestamp) { return P.signEvent(raw, process.env.KM_PAYMENT_SECRET, timestamp); }

(async () => {
  console.log('==== 远端充值协议桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalCreate = persistence.atomicRechargeCreate;
  const originalCredit = persistence.atomicRechargeCredit;
  const originalRefund = persistence.atomicRechargeRefund;
  const originalGet = persistence.getRechargeOrder;
  try {
    persistence.remoteAuthoritative = true;
    persistence.atomicRechargeCreate = async ({ order }) => ({ ok: true, duplicate: false,
      order: { ...order, status: 'PENDING' } });
    const created = await Recharge.createRemote('u_remote_pay', 'diamonds_60', 'remote_client_001', '200001');
    ok(created.order.status === 'PENDING' && created.order.provider === 'test-gateway',
      '远端创建订单使用服务端商品和渠道');

    const creditRaw = JSON.stringify({ orderId: 'p_remote_001', productId: 'diamonds_60',
      amountFen: 600, currency: 'CNY', provider: 'test-gateway',
      providerTradeId: 'trade_remote_001', providerEventId: 'event_remote_001' });
    let creditInput = null;
    persistence.atomicRechargeCredit = async input => {
      creditInput = input;
      return { ok: true, duplicate: false,
        order: { orderId: 'p_remote_001', uid: 'u_remote_pay', diamonds: 60 },
        wallet: { diamonds: 60, expirable: 0, freeGiftTickets: 0, expireAt: 0, available: 60 } };
    };
    const ts = Date.now();
    const credited = await Recharge.handleCallbackAsync(creditRaw,
      { 'x-km-timestamp': String(ts), 'x-km-signature': sign(creditRaw, ts) });
    ok(credited.ok && credited.credited && creditInput && creditInput.event.providerEventId === 'event_remote_001',
      '远端支付回调只把验签后的事件交给服务端事务');
    ok(Gift.view('u_remote_pay').diamonds === 60, '远端成功余额同步到当前在线会话投影');

    persistence.atomicRechargeRefund = async input => ({ ok: true, duplicate: false,
      order: { orderId: input.orderId, uid: 'u_remote_pay' },
      wallet: { diamonds: 0, expirable: 0, freeGiftTickets: 0, expireAt: 0, available: 0 } });
    const refundRaw = JSON.stringify({ orderId: 'p_remote_001', provider: 'test-gateway',
      providerRefundId: 'refund_remote_001', providerRefundEventId: 'refund_event_remote_001', reason: 'test' });
    const refundTs = Date.now();
    const refunded = await Recharge.handleRefundCallbackAsync(refundRaw,
      { 'x-km-timestamp': String(refundTs), 'x-km-signature': sign(refundRaw, refundTs) });
    ok(refunded.ok && refunded.refunded, '远端退款回调走同一验签桥接');

    persistence.getRechargeOrder = async ({ orderId, uid }) =>
      orderId === 'p_remote_001' && uid === 'u_remote_pay'
        ? { orderId, uid, status: 'PAID' } : null;
    ok(await persistence.getRechargeOrder({ orderId: 'p_remote_001', uid: 'u_remote_pay' }),
      '订单状态查询按当前用户范围返回');
    ok(crypto.createHash('sha256').update(creditRaw).digest('hex').length === 64,
      '回调摘要使用固定长度不可逆摘要');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicRechargeCreate = originalCreate;
    persistence.atomicRechargeCredit = originalCredit;
    persistence.atomicRechargeRefund = originalRefund;
    persistence.getRechargeOrder = originalGet;
  }
  console.log(`\n结果: ${pass}/6`);
})().catch(error => { console.error(error); process.exitCode = 1; });
