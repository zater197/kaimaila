/* 只读迁移预检：node ledger_migration_check.js [--strict] [--uid <uid>] */
'use strict';

const fs = require('fs');
const path = require('path');
const store = require('./store');
const { exportLedger, validateExport } = require('./ledger_export');
const { replay } = require('./ledger_replay');

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const uidIndex = args.indexOf('--uid');
const uid = uidIndex >= 0 ? String(args[uidIndex + 1] || '') : '';
const approvalIndex = args.indexOf('--approved-opening');
const approvalFile = approvalIndex >= 0 ? String(args[approvalIndex + 1] || '') : '';
const result = exportLedger(store, { uid });
let approvalError = '';
let approvedOpeningCount = 0;
if (approvalFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve(approvalFile), 'utf8'));
    const rows = Array.isArray(raw)
      ? raw.map(row => [row && row.ownerUid, row && row.available])
      : Object.entries(raw && typeof raw === 'object' ? raw : {});
    const map = new Map();
    for (const [ownerUid, available] of rows) {
      const key = String(ownerUid || '').trim();
      const value = Number(available);
      if (!key || !Number.isSafeInteger(value) || value < 0) throw new Error('开户基线必须是非负整数');
      map.set(key, value);
    }
    for (const row of result.openingBalances) {
      if (!map.has(row.ownerUid)) continue;
      row.available = map.get(row.ownerUid);
      row.source = 'approved';
      row.approvalRef = path.basename(path.resolve(approvalFile)).slice(0, 128);
      approvedOpeningCount += 1;
    }
  } catch (error) {
    approvalError = error && error.message ? String(error.message).slice(0, 256) : '开户基线文件无效';
  }
}
const validation = validateExport(result);
const replayResult = replay(result, { requireApprovedOpening: strict });
const criticalWarnings = result.warnings.filter(row => [
  'invalid_ledger_row', 'duplicate_business_reference', 'ledger_without_wallet',
].includes(row.type));
const output = {
  ok: !approvalError && validation.ok && replayResult.ok
    && (!strict ? true : replayResult.migrationReady)
    && (!strict || criticalWarnings.length === 0),
  strict, approvedOpeningFile: approvalFile ? path.basename(path.resolve(approvalFile)) : '',
  approvedOpeningCount, approvalError, validation, replay: { ok: replayResult.ok, errors: replayResult.errors,
    migrationReady: replayResult.migrationReady,
    warningTypes: [...new Set(replayResult.warnings.map(row => row.type))], summary: replayResult.summary },
  summary: result.summary,
  warningTypes: [...new Set(result.warnings.map(row => row.type))],
  criticalWarningCount: criticalWarnings.length,
};
console.log(JSON.stringify(output, null, 2));
if (!output.ok) process.exitCode = 1;
