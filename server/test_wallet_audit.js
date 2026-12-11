/* 钱包账本审计：只读核对、重复业务引用和敏感字段不外泄。 */
'use strict';

const assert = require('assert');
const { audit, GIFT_LEDGER_CUTOFF_AT } = require('./ledger_audit');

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
ok(good.coverageComplete, '已知开户基线和流水覆盖完整时标记审计覆盖完整');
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

const postgresOrder = storeOf(
  { u1: { diamonds: 9996, expirable: 0 }, u2: { diamonds: 10005, expirable: 0 } },
  [
    { uid: 'u1', bucket: 'expirable', delta: 6, reference: 'task:grant-1', kind: 'task_reward' },
    { uid: 'u1', bucket: 'expirable', delta: -6, reference: 'gift:u1|pg-1:debit:expirable', kind: 'gift_debit' },
    { uid: 'u1', bucket: 'diamonds', delta: -4, reference: 'gift:u1|pg-1:debit:diamonds', kind: 'gift_debit' },
    { uid: 'u2', bucket: 'diamonds', delta: 5, reference: 'gift:u1|pg-1:income:u2', kind: 'gift_income' },
  ], '1024', {
    pg1: { order_id: 'gift:u1|pg-1', uid: 'u1', to_uid: 'u2', cost: 10, cnt: 2, receiver_income_diamonds: 5 },
  },
);
const postgresGood = audit(postgresOrder, { initialDiamonds: 10000 });
ok(postgresGood.ok, 'PostgreSQL 规范化桶的拆分扣款能与订单、50%收礼分成对账');
ok(audit(postgresOrder, { initialDiamonds: 10000, publicId: '1024' }).ok,
  '按送礼人单独审计时仍能校验收礼人的入账流水');

const postgresFree = storeOf(
  { u1: { diamonds: 10000, expirable: 0 } },
  [{ uid: 'u1', bucket: 'free_gift_ticket', delta: -2,
    reference: 'gift:u1|pg-free:debit', kind: 'free_gift_debit' }],
  '1024', {
    pgFree: { order_id: 'gift:u1|pg-free', uid: 'u1', to_uid: '', cost: 0, cnt: 2, receiver_income_diamonds: 0 },
  },
);
ok(audit(postgresFree, { initialDiamonds: 10000 }).ok, 'PostgreSQL 免费礼物券流水可以匹配订单');

const legacyNoBaseline = storeOf(
  { u1: { diamonds: 10030, expirable: 0 } },
  [{ uid: 'u1', bucket: 'diamonds', delta: 30, reference: 'legacy:credit-1' }],
);
const legacyResult = audit(legacyNoBaseline);
ok(legacyResult.ok && legacyResult.unbaselinedWallets === 1,
  '没有可靠开户基线的历史钱包不误报余额篡改，并暴露未覆盖数量');
ok(!legacyResult.coverageComplete, '缺少开户基线时不能把审计标为覆盖完整');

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

const legacyGift = storeOf(
  { u1: { diamonds: 0, expirable: 0, openingDiamonds: 0 } },
  [], '1024', {
    legacy: { order_id: 'u1|legacy-gift', uid: 'u1', to_uid: '', cost: 1, cnt: 1,
      receiver_income_diamonds: 0, at: GIFT_LEDGER_CUTOFF_AT - 1 },
  },
);
const legacyGiftResult = audit(legacyGift);
ok(legacyGiftResult.ok && legacyGiftResult.legacyUnverifiedCount === 1
  && legacyGiftResult.issues.some(x => x.type === 'legacy_gift_order_unverifiable')
  && !JSON.stringify(legacyGiftResult).includes('legacy-gift'),
  '账本上线前的旧订单保留为脱敏待核账警告，不冒充已对平');

const postCutoffGift = storeOf(
  { u1: { diamonds: 0, expirable: 0, openingDiamonds: 0 } },
  [], '1024', {
    recent: { order_id: 'u1|recent-gift', uid: 'u1', to_uid: '', cost: 1, cnt: 1,
      receiver_income_diamonds: 0, at: GIFT_LEDGER_CUTOFF_AT + 1 },
  },
);
const postCutoffResult = audit(postCutoffGift);
ok(!postCutoffResult.ok && postCutoffResult.issues.some(x => x.type === 'gift_order_without_debit_ledger'),
  '账本上线后的订单缺少扣款流水仍按严重异常处理');

console.log(`\n结果: ${pass}/16`);
