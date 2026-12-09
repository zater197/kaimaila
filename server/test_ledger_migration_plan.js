/* 迁移导入计划：顺序、关联和“不开余额直写”边界。 */
'use strict';

const assert = require('assert');
const Plan = require('./ledger_migration_plan');

const snapshot = {
  schemaVersion: 1, currency: 'diamonds',
  accounts: [{ accountId: 'wallet:u1:diamonds', ownerUid: 'u1', bucket: 'diamonds', currency: 'diamonds', balance: 100 }],
  journalEntries: [{ entryId: 'e1', accountId: 'wallet:u1:diamonds', ownerUid: 'u1', bucket: 'diamonds',
    currency: 'diamonds', delta: 100, reference: 'recharge:o1', referenceType: 'recharge', kind: 'recharge_credit', metadata: {}, occurredAt: 1 }],
  transactionSchemaVersion: 1,
  transactions: [{ txId: 'tx1', idempotencyKey: 'ledger:recharge:o1', kind: 'recharge', status: 'posted', source: 'recharge_order', createdAt: 1, entryIds: ['e1'] }],
  openingBalances: [{ ownerUid: 'u1', available: 0, source: 'derived_from_snapshot', currentAvailable: 100 }],
  rechargeOrders: [], giftOrders: [], warnings: [],
};

const built = Plan.build(snapshot);
assert.strictEqual(built.ok, true);
assert.deepStrictEqual(built.order, ['wallet_accounts', 'wallet_transactions', 'wallet_entries', 'recharge_orders', 'gift_orders']);
assert.strictEqual(Plan.validate(built).ok, true);
assert.strictEqual(Object.prototype.hasOwnProperty.call(built.accounts[0], 'balance'), false);
assert.strictEqual(built.accounts[0].expectedSnapshotBalance, 100);

const broken = JSON.parse(JSON.stringify(built));
broken.entries[0].txId = 'missing';
assert.strictEqual(Plan.validate(broken).ok, false);
assert.ok(Plan.validate(broken).errors.includes('entry_missing_transaction'));
console.log('结果: 6/6');
