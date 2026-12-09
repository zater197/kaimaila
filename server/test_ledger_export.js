/* JSON 快照迁移契约：导出稳定结构，并在导入数据库前阻断重复/损坏分录。 */
'use strict';

const assert = require('assert');
const { exportLedger, validateExport } = require('./ledger_export');

const store = { state: { platform: {
  walletBuckets: { u1: { diamonds: 10020, expirable: 5, expireAt: 123, sent: 2, received: 1, giftIncomeDiamonds: 10 } },
  walletLedger: [
    { ledgerId: 'wl_1', uid: 'u1', bucket: 'diamonds', delta: 30, reference: 'recharge:order-1', kind: 'recharge_credit', at: 100 },
    { ledgerId: 'wl_2', uid: 'u1', bucket: 'wallet', delta: -10, reference: 'gift:u1|order-1:debit', kind: 'gift_debit', counterpartUid: 'u2', meta: { giftId: 'tea' }, at: 110 },
  ],
  rechargeOrders: { r1: { orderId: 'r1', uid: 'u1', productId: 'diamonds_60', priceFen: 600, diamonds: 60, status: 'CREDITED' } },
  orders: { g1: { order_id: 'u1|gift-1', uid: 'u1', to_uid: 'u2', gift_id: 'tea', cost: 10, cnt: 2, receiver_income_diamonds: 5 } },
} } };

const exported = exportLedger(store);
let pass = 0;
function ok(value, message) { assert.ok(value, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 账本迁移契约 ===');
ok(exported.schemaVersion === 1 && exported.currency === 'diamonds', '导出包含稳定版本与币种');
ok(exported.accounts.length === 2 && exported.journalEntries.length === 2, '钱包和分录按账户/桶拆分');
ok(exported.rechargeOrders[0].status === 'CREDITED' && exported.giftOrders[0].receiverIncomeDiamonds === 5, '充值与送礼订单进入独立迁移表');
ok(exported.transactionSchemaVersion === 1 && exported.transactions.length === 2, '分录归并为稳定的迁移事务');
ok(exported.transactions.every(row => row.idempotencyKey && row.entryIds.length > 0), '每笔迁移事务都有幂等键并关联分录');
ok(validateExport(exported).ok, '正常导出可通过目标库前校验');
ok(exported.journalEntries[1].direction === 'debit' && exported.journalEntries[1].counterpartAccountId, '分录保留方向与对手账户');

const broken = { ...exported, journalEntries: [...exported.journalEntries, { ...exported.journalEntries[0] }] };
ok(!validateExport(broken).ok && validateExport(broken).errors.includes('invalid_or_duplicate_entry'), '重复分录在迁移前被阻断');
const brokenLink = { ...exported, transactions: exported.transactions.map((row, index) =>
  index === 0 ? { ...row, entryIds: [] } : row) };
ok(!validateExport(brokenLink).ok && validateExport(brokenLink).errors.includes('transaction_missing_entries'), '事务缺少分录关联时被阻断');
console.log(`\n结果: ${pass}/9`);
