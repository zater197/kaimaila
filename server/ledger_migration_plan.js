/*
 * 数据库迁移导入计划（只读、数据库无关）。
 *
 * 重要边界：不把 JSON 里的 current balance 直接当成生产入库余额；它只
 * 作为 expectedSnapshotBalance 留在审计投影。真正开户必须使用人工批准的
 * opening balance 分录，再在目标数据库事务里回放 journal entries。
 */
'use strict';

const { validateExport } = require('./ledger_export');

const PLAN_VERSION = 1;
const ORDER = Object.freeze([
  'wallet_accounts',
  'wallet_transactions',
  'wallet_entries',
  'recharge_orders',
  'gift_orders',
]);

function list(value) { return Array.isArray(value) ? value : []; }
function text(value, max = 256) { return String(value == null ? '' : value).trim().slice(0, max); }

function build(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const exportCheck = validateExport(source);
  if (!exportCheck.ok) return { ok: false, errors: exportCheck.errors };

  const accountById = new Map();
  const accounts = list(source.accounts).map(row => {
    const accountId = text(row.accountId, 160);
    const projected = {
      accountId,
      ownerUid: text(row.ownerUid, 128),
      bucket: text(row.bucket, 48),
      currency: text(row.currency, 32),
      // 迁移导入时不写 current balance；先建账户，再由开户/分录事务回放。
      version: 0,
      expectedSnapshotBalance: Number(row.balance) || 0,
      expectedExpireAt: Number(row.expireAt) || 0,
    };
    accountById.set(accountId, projected);
    return projected;
  });

  const txByEntry = new Map();
  const transactions = list(source.transactions).map(row => {
    const transaction = {
      txId: text(row.txId, 160),
      idempotencyKey: text(row.idempotencyKey, 192),
      kind: text(row.kind, 64),
      status: text(row.status, 32),
      source: text(row.source, 64),
      createdAt: Number(row.createdAt) || 0,
    };
    for (const entryId of list(row.entryIds)) txByEntry.set(text(entryId, 160), transaction.txId);
    return transaction;
  });

  const entries = list(source.journalEntries).map(row => ({
    entryId: text(row.entryId, 160),
    txId: txByEntry.get(text(row.entryId, 160)) || '',
    accountId: text(row.accountId, 160),
    delta: Number(row.delta),
    reference: text(row.reference, 192),
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    occurredAt: Number(row.occurredAt) || 0,
  }));

  const rechargeOrders = list(source.rechargeOrders).map(row => ({ ...row }));
  const giftOrders = list(source.giftOrders).map(row => ({ ...row }));
  const openingBalances = list(source.openingBalances).map(row => ({
    ownerUid: text(row.ownerUid, 128),
    available: Number(row.available) || 0,
    source: text(row.source, 64),
    approvalRef: text(row.approvalRef, 128),
    expectedSnapshotBalance: Number(row.currentAvailable) || 0,
  }));

  return {
    ok: true,
    planVersion: PLAN_VERSION,
    order: [...ORDER],
    accounts,
    transactions,
    entries,
    rechargeOrders,
    giftOrders,
    // 不进入自动导入步骤；只有人工批准后才能转成开户事务。
    openingBalances,
  };
}

function validate(plan) {
  const source = plan && typeof plan === 'object' ? plan : {};
  const errors = [];
  if (source.planVersion !== PLAN_VERSION) errors.push('unsupported_plan_version');
  if (JSON.stringify(source.order || []) !== JSON.stringify(ORDER)) errors.push('invalid_import_order');

  const accountIds = new Set();
  for (const row of list(source.accounts)) {
    if (!row.accountId || accountIds.has(row.accountId)) errors.push('duplicate_account');
    accountIds.add(row.accountId);
    if (!row.ownerUid || !row.bucket || row.currency !== 'diamonds') errors.push('invalid_account');
    if (!Number.isSafeInteger(Number(row.version)) || Number(row.version) < 0) errors.push('invalid_account_version');
    if (!Number.isSafeInteger(Number(row.expectedSnapshotBalance)) || Number(row.expectedSnapshotBalance) < 0) {
      errors.push('invalid_expected_balance');
    }
  }

  const txIds = new Set();
  const idempotencyKeys = new Set();
  for (const row of list(source.transactions)) {
    if (!row.txId || txIds.has(row.txId)) errors.push('duplicate_transaction');
    if (!row.idempotencyKey || idempotencyKeys.has(row.idempotencyKey)) errors.push('duplicate_idempotency_key');
    txIds.add(row.txId); idempotencyKeys.add(row.idempotencyKey);
    if (row.status !== 'posted') errors.push('transaction_not_posted');
  }

  const entryIds = new Set();
  for (const row of list(source.entries)) {
    if (!row.entryId || entryIds.has(row.entryId)) errors.push('duplicate_entry');
    entryIds.add(row.entryId);
    if (!txIds.has(row.txId)) errors.push('entry_missing_transaction');
    if (!accountIds.has(row.accountId)) errors.push('entry_missing_account');
    if (!Number.isSafeInteger(Number(row.delta)) || Number(row.delta) === 0) errors.push('invalid_entry_delta');
    if (!row.reference) errors.push('entry_missing_reference');
  }

  for (const row of list(source.openingBalances)) {
    if (!row.ownerUid || !Number.isSafeInteger(Number(row.available)) || Number(row.available) < 0) {
      errors.push('invalid_opening_balance');
    }
    if (row.source === 'approved' && !row.approvalRef) errors.push('approved_opening_missing_reference');
  }

  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

module.exports = { PLAN_VERSION, ORDER, build, validate };
