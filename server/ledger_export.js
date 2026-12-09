/*
 * JSON 权威快照 -> 生产数据库迁移契约。
 *
 * 这里不写数据库、不改余额，只把当前本机快照投影成稳定的账户、分录、
 * 充值订单和送礼订单结构，供未来 PostgreSQL/MySQL 迁移与离线回放使用。
 * 迁移器必须先校验本输出，再在目标库事务中导入；客户端永远不能调用本模块。
 */
'use strict';

const crypto = require('crypto');
const LedgerTransaction = require('./ledger_transaction');

const SCHEMA_VERSION = 1;
const CURRENCY = 'diamonds';
const MONETARY_BUCKETS = new Set(['diamonds', 'expirable', 'wallet']);

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function integer(value, fallback = 0) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function clone(value) {
  if (value == null) return value;
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return {}; }
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8')
    .digest('hex').slice(0, 24);
}

function platformOf(store) {
  return store && store.state && store.state.platform && typeof store.state.platform === 'object'
    ? store.state.platform : {};
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function accountId(uid, bucket) {
  return 'wallet:' + text(uid, 128) + ':' + text(bucket, 48);
}

function entryId(row, index) {
  const explicit = text(row && row.ledgerId, 128);
  if (explicit) return explicit;
  return 'legacy_' + digest(JSON.stringify({
    uid: text(row && row.uid, 128), bucket: text(row && row.bucket, 48),
    delta: integer(row && row.delta, NaN), reference: text(row && row.reference, 192),
    at: integer(row && row.at, 0), index,
  }));
}

function referenceType(reference) {
  return text(reference, 192).split(':')[0] || 'unknown';
}

function safeMetadata(value) {
  const source = object(value);
  const out = {};
  for (const [key, item] of Object.entries(source).slice(0, 32)) {
    const k = text(key, 64);
    if (!k || /password|token|secret|signature|authorization/i.test(k)) continue;
    if (item == null || typeof item === 'function') continue;
    if (typeof item === 'string') out[k] = item.slice(0, 256);
    else if (typeof item === 'number' || typeof item === 'boolean') out[k] = item;
    else if (Array.isArray(item)) out[k] = item.slice(0, 16).map(x => text(x, 128));
    else out[k] = clone(item);
  }
  return out;
}

function exportLedger(store, options = {}) {
  const platform = platformOf(store);
  const wallets = object(platform.walletBuckets);
  const sourceLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
  const requestedUid = text(options.uid, 128);
  const selectedUids = new Set(Object.keys(wallets).filter(uid => !requestedUid || uid === requestedUid));
  for (const row of sourceLedger) {
    const uid = text(row && row.uid, 128);
    if (uid && (!requestedUid || uid === requestedUid)) selectedUids.add(uid);
  }

  const warnings = [];
  const accounts = [];
  const accountKeys = new Set();
  for (const uid of selectedUids) {
    const wallet = object(wallets[uid]);
    const accountBuckets = ['diamonds', 'expirable'];
    for (const bucket of accountBuckets) {
      const key = accountId(uid, bucket);
      accountKeys.add(key);
      accounts.push({
        accountId: key, ownerUid: uid, bucket, currency: CURRENCY,
        balance: Math.max(0, integer(wallet[bucket], 0)),
        expireAt: bucket === 'expirable' ? Math.max(0, Number(wallet.expireAt) || 0) : 0,
        sent: bucket === 'diamonds' ? Math.max(0, integer(wallet.sent, 0)) : 0,
        received: bucket === 'diamonds' ? Math.max(0, integer(wallet.received, 0)) : 0,
        giftIncomeDiamonds: bucket === 'diamonds'
          ? Math.max(0, integer(wallet.giftIncomeDiamonds, 0)) : 0,
      });
    }
  }

  const journalEntries = [];
  const seenBusinessKeys = new Set();
  for (let index = 0; index < sourceLedger.length; index += 1) {
    const row = sourceLedger[index];
    if (!row || typeof row !== 'object') {
      warnings.push({ type: 'invalid_ledger_row', index });
      continue;
    }
    const uid = text(row.uid, 128);
    const bucket = text(row.bucket, 48);
    const reference = text(row.reference, 192);
    const delta = Number(row.delta);
    if (requestedUid && uid !== requestedUid) continue;
    if (!uid || !bucket || !reference || !Number.isSafeInteger(delta) || delta === 0) {
      warnings.push({ type: 'invalid_ledger_row', index });
      continue;
    }
    const businessKey = uid + '\u0000' + bucket + '\u0000' + reference;
    if (seenBusinessKeys.has(businessKey)) {
      warnings.push({ type: 'duplicate_business_reference', uid, bucket, referenceType: referenceType(reference) });
    }
    seenBusinessKeys.add(businessKey);
    if (!wallets[uid]) warnings.push({ type: 'ledger_without_wallet', uid, bucket, referenceType: referenceType(reference) });
    const account = accountId(uid, bucket);
    const counterpartUid = text(row.counterpartUid, 128);
    journalEntries.push({
      entryId: entryId(row, index), accountId: account, ownerUid: uid,
      bucket, currency: CURRENCY, delta, direction: delta >= 0 ? 'credit' : 'debit',
      reference, referenceType: referenceType(reference), kind: text(row.kind || 'wallet_change', 64),
      counterpartAccountId: counterpartUid ? accountId(counterpartUid, bucket) : '',
      metadata: safeMetadata(row.meta), occurredAt: integer(row.at, 0),
    });
  }

  for (const uid of selectedUids) {
    const hasEntries = journalEntries.some(row => row.ownerUid === uid && MONETARY_BUCKETS.has(row.bucket));
    if (!hasEntries && wallets[uid]) warnings.push({ type: 'wallet_without_ledger', uid });
  }

  const transactions = LedgerTransaction.buildTransactions(journalEntries);

  const rechargeOrders = Object.values(object(platform.rechargeOrders))
    .filter(row => row && (!requestedUid || String(row.uid || '') === requestedUid))
    .map(row => ({
      orderId: text(row.orderId, 160), uid: text(row.uid, 128),
      provider: text(row.provider, 48), providerEventId: text(row.providerEventId, 160),
      productId: text(row.productId, 96), priceFen: integer(row.priceFen, 0),
      diamonds: integer(row.diamonds, 0), status: text(row.status, 32),
      clientOrderId: text(row.clientOrderId, 96), createdAt: integer(row.createdAt, 0),
      paidAt: integer(row.paidAt, 0), creditedAt: integer(row.creditedAt, 0),
    }));
  const giftOrders = Object.values(object(platform.orders))
    .filter(row => row && (!requestedUid || String(row.uid || '') === requestedUid || String(row.to_uid || '') === requestedUid))
    .map(row => ({
      orderId: text(row.order_id, 192), uid: text(row.uid, 128), toUid: text(row.to_uid, 128),
      giftId: text(row.gift_id, 160), cost: integer(row.cost, 0), count: integer(row.cnt, 0),
      receiverIncomeDiamonds: integer(row.receiver_income_diamonds, 0), createdAt: integer(row.created_at, 0),
    }));

  const openingBalances = [];
  for (const uid of selectedUids) {
    const current = accounts.filter(row => row.ownerUid === uid)
      .reduce((sum, row) => sum + integer(row.balance, 0), 0);
    const entries = journalEntries.filter(row => row.ownerUid === uid && MONETARY_BUCKETS.has(row.bucket));
    const deltaSum = entries.reduce((sum, row) => sum + integer(row.delta, 0), 0);
    openingBalances.push({
      ownerUid: uid,
      available: current - deltaSum,
      source: entries.length ? 'derived_from_snapshot' : 'snapshot_current',
      currentAvailable: current,
      ledgerDelta: deltaSum,
      entryCount: entries.length,
    });
    if (entries.length) warnings.push({ type: 'opening_balance_derived', uid });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    currency: CURRENCY,
    source: 'kaimaila-json-snapshot',
    generatedAt: Date.now(),
    accounts,
    openingBalances,
    journalEntries,
    transactionSchemaVersion: 1,
    transactions,
    rechargeOrders,
    giftOrders,
    warnings,
    summary: {
      accountCount: accounts.length,
      openingBalanceCount: openingBalances.length,
      journalEntryCount: journalEntries.length,
      transactionCount: transactions.length,
      rechargeOrderCount: rechargeOrders.length,
      giftOrderCount: giftOrders.length,
      warningCount: warnings.length,
      referencedAccountCount: accountKeys.size,
    },
  };
}

function validateExport(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const errors = [];
  if (source.schemaVersion !== SCHEMA_VERSION) errors.push('unsupported_schema_version');
  if (source.currency !== CURRENCY) errors.push('unsupported_currency');
  const ids = new Set();
  for (const row of Array.isArray(source.accounts) ? source.accounts : []) {
    if (!row || !row.accountId || ids.has(row.accountId)) errors.push('invalid_or_duplicate_account');
    ids.add(row && row.accountId);
    if (!Number.isSafeInteger(Number(row && row.balance)) || Number(row.balance) < 0) errors.push('invalid_account_balance');
  }
  const entryIds = new Set();
  for (const row of Array.isArray(source.journalEntries) ? source.journalEntries : []) {
    if (!row || !row.entryId || entryIds.has(row.entryId)) errors.push('invalid_or_duplicate_entry');
    entryIds.add(row && row.entryId);
    if (!Number.isSafeInteger(Number(row && row.delta)) || Number(row.delta) === 0) errors.push('invalid_entry_delta');
    if (!row.accountId || !row.reference) errors.push('entry_missing_identity');
  }
  if (source.transactionSchemaVersion !== 1) errors.push('unsupported_transaction_schema_version');
  const transactionValidation = LedgerTransaction.validateTransactions(
    source.transactions, source.journalEntries,
  );
  errors.push(...transactionValidation.errors);
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

module.exports = { SCHEMA_VERSION, CURRENCY, exportLedger, validateExport, accountId };
