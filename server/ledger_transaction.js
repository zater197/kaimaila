/*
 * 钱包迁移事务契约（数据库无关）。
 *
 * 当前本机快照只保存 walletLedger 分录，没有独立的 wallet_transactions
 * 表。本模块把同一业务引用的分录稳定地归并为一笔“已提交投影事务”，
 * 供迁移导出和目标库预检使用；它不执行扣款、不改余额，也不宣称替代
 * PostgreSQL/MySQL 的真实事务。
 */
'use strict';

const crypto = require('crypto');

const STATUS = 'posted';

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function integer(value, fallback = 0) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function referenceType(reference) {
  return text(reference, 192).split(':')[0] || 'unknown';
}

// gift:<uid|clientOrderId>:debit / :income:<uid> / :ticket 属于同一业务事务。
// 其它引用暂按完整引用归组，避免把未知历史流水错误合并。
function transactionReference(reference) {
  const ref = text(reference, 192);
  if (ref.startsWith('gift:')) {
    const parts = ref.split(':');
    if (parts.length >= 2 && parts[1]) return `gift:${parts[1]}`;
  }
  return ref;
}

function kindOf(rows) {
  const kinds = new Set(rows.map(row => text(row && row.kind, 64)));
  if ([...kinds].some(kind => kind === 'gift_debit' || kind === 'gift_income'
    || kind === 'gift_ticket_spend')) return 'gift';
  if ([...kinds].some(kind => kind === 'recharge_credit')) return 'recharge';
  return 'wallet_change';
}

function sourceOf(kind) {
  if (kind === 'gift') return 'gift_order';
  if (kind === 'recharge') return 'recharge_order';
  return 'wallet';
}

function buildTransactions(journalEntries) {
  const groups = new Map();
  for (const row of Array.isArray(journalEntries) ? journalEntries : []) {
    if (!row || typeof row !== 'object') continue;
    const groupKey = transactionReference(row.reference);
    if (!groupKey) continue;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(row);
  }

  return [...groups.entries()].map(([groupKey, rows]) => {
    const kind = kindOf(rows);
    const ordered = rows.slice().sort((a, b) =>
      integer(a.occurredAt) - integer(b.occurredAt)
      || text(a.entryId, 160).localeCompare(text(b.entryId, 160)));
    const firstAt = integer(ordered[0] && ordered[0].occurredAt, 0);
    const txDigest = digest(groupKey);
    return {
      txId: 'tx_' + txDigest,
      idempotencyKey: 'ledger:' + txDigest,
      kind,
      status: STATUS,
      source: sourceOf(kind),
      createdAt: firstAt,
      referenceType: referenceType(groupKey),
      entryIds: ordered.map(row => text(row.entryId, 160)),
      ownerUids: [...new Set(ordered.map(row => text(row.ownerUid, 128)).filter(Boolean))],
    };
  }).sort((a, b) => a.createdAt - b.createdAt || a.txId.localeCompare(b.txId));
}

function validateTransactions(transactions, journalEntries) {
  const errors = [];
  const txIds = new Set();
  const idempotencyKeys = new Set();
  const entryIds = new Set((Array.isArray(journalEntries) ? journalEntries : [])
    .map(row => text(row && row.entryId, 160)).filter(Boolean));
  const linkedEntries = new Set();
  if (!Array.isArray(transactions)) return { ok: false, errors: ['missing_transaction_contract'] };

  for (const tx of transactions) {
    const txId = text(tx && tx.txId, 160);
    const idempotencyKey = text(tx && tx.idempotencyKey, 192);
    const refs = Array.isArray(tx && tx.entryIds) ? tx.entryIds.map(x => text(x, 160)) : [];
    if (!txId || txIds.has(txId)) errors.push('invalid_or_duplicate_transaction');
    if (txId) txIds.add(txId);
    if (!idempotencyKey || idempotencyKeys.has(idempotencyKey)) errors.push('invalid_or_duplicate_idempotency_key');
    if (idempotencyKey) idempotencyKeys.add(idempotencyKey);
    if (!refs.length) errors.push('transaction_missing_entries');
    for (const entryId of refs) {
      if (!entryIds.has(entryId)) errors.push('transaction_references_unknown_entry');
      if (linkedEntries.has(entryId)) errors.push('entry_linked_to_multiple_transactions');
      linkedEntries.add(entryId);
    }
    if (!['gift', 'recharge', 'wallet_change'].includes(text(tx && tx.kind, 64))) {
      errors.push('invalid_transaction_kind');
    }
    if (text(tx && tx.status, 32) !== STATUS) errors.push('invalid_transaction_status');
  }
  for (const entryId of entryIds) {
    if (!linkedEntries.has(entryId)) errors.push('entry_missing_transaction');
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

module.exports = { STATUS, transactionReference, buildTransactions, validateTransactions };
