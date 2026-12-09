/*
 * 迁移前离线回放器。
 *
 * 它把 ledger_export 的不可变分录按 occurredAt/entryId 顺序重放，检查中间余额
 * 是否出现负数，以及最终余额是否仍等于快照余额。openingBalances 明确标注为
 * 从当前快照倒推的基线；正式数据库迁移时必须把它替换为经过财务确认的开户分录。
 */
'use strict';

const { validateExport } = require('./ledger_export');

const MONETARY_BUCKETS = new Set(['diamonds', 'expirable', 'wallet']);

function integer(value, fallback = 0) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function replay(snapshot, options = {}) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const validation = validateExport(source);
  const errors = [...validation.errors];
  const accounts = Array.isArray(source.accounts) ? source.accounts : [];
  const entries = (Array.isArray(source.journalEntries) ? source.journalEntries : [])
    .filter(row => row && MONETARY_BUCKETS.has(String(row.bucket || '')))
    .slice()
    .sort((a, b) => integer(a.occurredAt) - integer(b.occurredAt)
      || String(a.entryId).localeCompare(String(b.entryId)));
  const opening = new Map((Array.isArray(source.openingBalances) ? source.openingBalances : [])
    .map(row => [String(row && row.ownerUid || ''), row]));
  const expected = new Map();
  for (const row of accounts) {
    const uid = String(row && row.ownerUid || '');
    expected.set(uid, (expected.get(uid) || 0) + integer(row && row.balance));
  }
  const replayed = new Map();
  for (const [uid, row] of opening.entries()) replayed.set(uid, integer(row && row.available));
  const entryCounts = new Map();
  const warnings = [];
  const unverifiedOpening = [];
  for (const [uid, row] of opening.entries()) {
    if (row && row.source !== 'approved' && integer(row.entryCount) > 0) {
      unverifiedOpening.push(uid);
      warnings.push({ type: 'opening_balance_unverified', ownerUid: uid });
    }
  }
  if (options.requireApprovedOpening && unverifiedOpening.length) {
    errors.push('unapproved_opening_balance');
  }
  for (const row of entries) {
    const uid = String(row.ownerUid || '');
    if (!replayed.has(uid)) {
      errors.push('missing_opening_balance');
      replayed.set(uid, 0);
    }
    const next = replayed.get(uid) + integer(row.delta);
    replayed.set(uid, next);
    entryCounts.set(uid, (entryCounts.get(uid) || 0) + 1);
    if (next < 0) warnings.push({ type: 'negative_replay_balance', ownerUid: uid, entryId: row.entryId });
  }
  const uids = new Set([...expected.keys(), ...replayed.keys()]);
  const rows = [...uids].map(uid => {
    const actual = expected.get(uid) || 0;
    const replayedAvailable = replayed.get(uid) || 0;
    const difference = replayedAvailable - actual;
    if (difference !== 0) warnings.push({ type: 'replay_balance_mismatch', ownerUid: uid, difference });
    return {
      ownerUid: uid,
      openingAvailable: integer(opening.get(uid) && opening.get(uid).available),
      replayedAvailable,
      expectedAvailable: actual,
      difference,
      entryCount: entryCounts.get(uid) || 0,
    };
  });
  return {
    ok: errors.length === 0 && !warnings.some(row =>
      ['negative_replay_balance', 'replay_balance_mismatch'].includes(row.type)),
    migrationReady: errors.length === 0 && warnings.length === 0,
    unverifiedOpening,
    validation,
    errors: [...new Set(errors)],
    warnings,
    rows,
    summary: { accountCount: accounts.length, entryCount: entries.length, userCount: rows.length },
  };
}

module.exports = { replay };
