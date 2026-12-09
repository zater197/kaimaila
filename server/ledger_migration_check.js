/* 只读迁移预检：node ledger_migration_check.js [--strict] [--uid <uid>] */
'use strict';

const store = require('./store');
const { exportLedger, validateExport } = require('./ledger_export');

const args = process.argv.slice(2);
const strict = args.includes('--strict');
const uidIndex = args.indexOf('--uid');
const uid = uidIndex >= 0 ? String(args[uidIndex + 1] || '') : '';
const result = exportLedger(store, { uid });
const validation = validateExport(result);
const criticalWarnings = result.warnings.filter(row => [
  'invalid_ledger_row', 'duplicate_business_reference', 'ledger_without_wallet',
].includes(row.type));
const output = {
  ok: validation.ok && (!strict || criticalWarnings.length === 0),
  strict, validation, summary: result.summary,
  warningTypes: [...new Set(result.warnings.map(row => row.type))],
  criticalWarningCount: criticalWarnings.length,
};
console.log(JSON.stringify(output, null, 2));
if (!output.ok) process.exitCode = 1;
