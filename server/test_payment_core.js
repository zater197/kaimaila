'use strict';

const assert = require('assert');
const P = require('./payment_core');

let pass = 0;
function ok(condition, name) { assert.ok(condition, name); pass++; console.log('  ✓ ' + name); }

console.log('==== 充值核心单测 ====');
const order = P.createOrder({ uid: 'u_pay_001', productId: 'diamonds_60',
  clientOrderId: 'client_order_001', orderId: 'p_test_001', now: 1000 });
ok(order.priceFen === 600 && order.diamonds === 60, '商品金额与钻石数由服务端目录决定');
P.markPending(order, 1100);
ok(order.status === P.STATUS.PENDING, '订单进入待支付');
const raw = JSON.stringify({ orderId: order.orderId, productId: order.productId,
  amountFen: order.priceFen, currency: order.currency });
const sig = P.signEvent(raw, 'secret', 2000);
ok(P.verifyEvent({ raw, secret: 'secret', timestamp: 2000, signature: sig, now: 2100 }), '支付回调签名与时间窗校验');
ok(!P.verifyEvent({ raw, secret: 'wrong', timestamp: 2000, signature: sig, now: 2100 }), '错误密钥回调被拒');
ok(!P.verifyEvent({ raw, secret: 'secret', timestamp: 0, signature: sig, now: 999999 }), '过期回调被拒');
const paid = P.applyPaidEvent(order, { orderId: order.orderId, productId: order.productId,
  amountFen: 600, currency: 'CNY', provider: 'test', providerTradeId: 'trade_1', providerEventId: 'evt_1' }, 2200);
ok(paid.credited === true && order.status === P.STATUS.PAID, '匹配金额的回调将订单标记为已支付');
assert.throws(() => P.applyPaidEvent({ ...order, status: P.STATUS.PENDING }, {
  orderId: order.orderId, productId: order.productId, amountFen: 600, currency: 'CNY',
  provider: 'test', providerEventId: 'evt_missing_trade',
}), /凭证缺失/);
ok(true, '缺失供应商交易凭证的回调被拒');
const ledger = P.ledgerCredit(order, 2300);
ok(ledger.amountFen === 600 && ledger.diamonds === 60 && ledger.debit && ledger.credit, '生成整数金额的充值分录');
P.markCredited(order, 2400);
const duplicate = P.applyPaidEvent(order, { orderId: order.orderId, productId: order.productId,
  amountFen: 600, currency: 'CNY', provider: 'test', providerTradeId: 'trade_1', providerEventId: 'evt_1' }, 2500);
ok(duplicate.duplicate === true, '支付回调重放不会再次入账');
const refund = P.markRefunded(order, 2600);
ok(refund.refunded === true && order.status === P.STATUS.REFUNDED, '退款只能从已入账订单进入退款态');
console.log(`\n结果: ${pass}/10`);
