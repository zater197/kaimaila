/* 钱包账本审计：只读核对、重复业务引用和敏感字段不外泄。 */
'use strict';

const assert = require('assert');
const { audit } = require('./ledger_audit');

function storeOf(walletBuckets, walletLedger, publicId = '1024', orders = {}) {
  return {
    state: { platform: {
      walletBuckets,
      walletLedger,
      orders,
      publicIds: { next: 1025, byUid: { u1: publicId }, byId: { [publicId]: 'u1' } },
    } },
    saveSoon() {},
  };
}

let pass = 0;
function ok(value, message) { assert.ok(value, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 钱包账本审计 ===');
const clean = storeOf(
  { u1: { diamonds: 10020, expirable: 0 } },
  [
    { uid: 'u1', bucket: 'diamonds', delta: 30, reference: 'recharge:order-1', kind: 'recharge_credit' },
    { uid: 'u1', bucket: 'wallet', delta: -10, reference: 'gift:u1|order-1:debit', kind: 'gift_debit' },
  ],
);
const good = audit(clean, { initialDiamonds: 10000, publicId: '1024' });
ok(good.ok && good.scannedWallets === 1 && good.scannedEntries === 2, '正常钱包余额可由账本解释');
ok(good.issues.length === 0, '正常账本没有异常');
ok(!JSON.stringify(good).includes('u1') && !JSON.stringify(good).includes('order-1'), '审计结果不泄露内部 UID 或完整业务凭证');

const duplicate = storeOf(
  { u1: { diamonds: 10020, expirable: 0 } },
  [...clean.state.platform.walletLedger, { ...clean.state.platform.walletLedger[1] }],
);
const duplicateResult = audit(duplicate, { initialDiamonds: 10000 });
ok(!duplicateResult.ok, '重复业务引用会使审计失败');
ok(duplicateResult.issues.some(x => x.type === 'duplicate_business_reference'), '重复引用有明确异常类型');

const orphan = storeOf({}, [{ uid: 'u1', bucket: 'diamonds', delta: 20, reference: 'recharge:orphan', kind: 'recharge_credit' }]);
const orphanResult = audit(orphan, { initialDiamonds: 0 });
ok(!orphanResult.ok && orphanResult.issues.some(x => x.type === 'ledger_without_wallet'), '没有钱包投影的流水会被拦截');

const orderClean = storeOf(
  { u1: { diamonds: 9990, expirable: 0 }, u2: { diamonds: 10005, expirable: 0 } },
  [
    { uid: 'u1', bucket: 'wallet', delta: -10, reference: 'gift:u1|order-2:debit', kind: 'gift_debit' },
    { uid: 'u2', bucket: 'diamonds', delta: 5, reference: 'gift:u1|order-2:income:u2', kind: 'gift_income' },
  ], '1024', {
    g2: { order_id: 'u1|order-2', uid: 'u1', to_uid: 'u2', cost: 10, cnt: 2, receiver_income_diamonds: 5 },
  },
);
const orderGood = audit(orderClean, { initialDiamonds: 10000 });
ok(orderGood.ok && orderGood.scannedOrders === 1, '礼物订单与扣款/收礼流水可互相解释');

const orderBroken = storeOf(
  { u1: { diamonds: 9990, expirable: 0 } },
  [], '1024', {
    g3: { order_id: 'u1|order-3', uid: 'u1', to_uid: 'u2', cost: 10, cnt: 1, receiver_income_diamonds: 5 },
  },
);
const orderBrokenResult = audit(orderBroken, { initialDiamonds: 10000 });
ok(!orderBrokenResult.ok && orderBrokenResult.issues.some(x => x.type === 'gift_order_without_debit_ledger')
  && orderBrokenResult.issues.some(x => x.type === 'gift_order_without_income_ledger'),
  '礼物订单缺少资产流水会触发明确审计异常');

console.log(`\n结果: ${pass}/8`);
