/* 钱包账本周期巡检：只读，不修账；异常摘要不包含 UID 或完整订单号。 */
'use strict';

const crypto = require('crypto');
const LedgerAudit = require('./ledger_audit');

function fingerprint(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8')
    .digest('hex').slice(0, 24);
}

function create(options = {}) {
  const getSnapshot = typeof options.getSnapshot === 'function'
    ? options.getSnapshot : () => options.store;
  const security = options.security && typeof options.security.record === 'function'
    ? options.security : { record() {} };
  const initialDiamonds = options.initialDiamonds == null ? null
    : Number.isSafeInteger(Number(options.initialDiamonds)) ? Number(options.initialDiamonds) : null;
  const intervalMs = Math.max(10000, Math.min(24 * 60 * 60 * 1000,
    Math.trunc(Number(options.intervalMs) || 60000)));
  let timer = null;
  let running = false;
  let stopped = false;
  let lastState = null;
  let lastBaselineFingerprint = '';
  let lastLegacyFingerprint = '';

  async function run() {
    if (stopped) return { ok: false, skipped: 'stopped' };
    if (running) return { ok: true, skipped: 'already_running' };
    running = true;
    try {
      const snapshot = await getSnapshot();
      const result = LedgerAudit.audit(snapshot, { initialDiamonds });
      const legacyIssues = result.issues.filter(row => row.type === 'legacy_gift_order_unverifiable');
      if (legacyIssues.length > 0) {
        const legacyKeys = legacyIssues.map(row => [row.uidDigest, row.orderIdDigest].join(':')).sort();
        const legacyFingerprint = fingerprint(legacyKeys.join('|'));
        if (legacyFingerprint !== lastLegacyFingerprint) {
          security.record('wallet_ledger_legacy_unverifiable', 'warn', null, {
            legacyOrderCount: legacyIssues.length,
            scannedOrders: result.scannedOrders,
            fingerprint: legacyFingerprint,
          });
        }
        lastLegacyFingerprint = legacyFingerprint;
      } else {
        lastLegacyFingerprint = '';
      }
      if (result.unbaselinedWallets > 0) {
        const baselineFingerprint = fingerprint('unbaselined:' + result.unbaselinedWallets);
        if (baselineFingerprint !== lastBaselineFingerprint) {
          security.record('wallet_audit_baseline_missing', 'warn', null, {
            unbaselinedWallets: result.unbaselinedWallets,
            scannedWallets: result.scannedWallets,
            fingerprint: baselineFingerprint,
          });
        }
        lastBaselineFingerprint = baselineFingerprint;
      } else if (lastBaselineFingerprint) {
        security.record('wallet_audit_baseline_restored', 'info', null, {
          fingerprint: lastBaselineFingerprint,
        });
        lastBaselineFingerprint = '';
      }
      if (!result.ok) {
        const issueKeys = result.issues.map(row => [row.type, row.uidDigest, row.referenceType].join(':')).sort();
        const issueFingerprint = fingerprint(issueKeys.join('|'));
        if (!lastState || lastState.status !== 'inconsistent'
            || lastState.fingerprint !== issueFingerprint) {
          security.record('wallet_ledger_inconsistent', 'critical', null, {
            issueCount: result.issueCount,
            criticalCount: result.criticalCount,
            scannedWallets: result.scannedWallets,
            scannedEntries: result.scannedEntries,
            scannedOrders: result.scannedOrders,
            fingerprint: issueFingerprint,
          });
        }
        lastState = { status: 'inconsistent', fingerprint: issueFingerprint };
      } else {
        if (lastState) {
          security.record('wallet_audit_recovered', 'info', null, {
            previousStatus: lastState.status,
            fingerprint: lastState.fingerprint,
          });
        }
        lastState = null;
      }
      return result;
    } catch (error) {
      const code = String(error && (error.code || error.name) || 'audit_error').slice(0, 48);
      const errorFingerprint = fingerprint(code);
      if (!lastState || lastState.status !== 'failed' || lastState.fingerprint !== errorFingerprint) {
        security.record('wallet_audit_failed', 'critical', null, {
          errorCode: code,
          fingerprint: errorFingerprint,
        });
      }
      lastState = { status: 'failed', fingerprint: errorFingerprint };
      return { ok: false, errorCode: code };
    } finally {
      running = false;
    }
  }

  function start(options = {}) {
    if (stopped) return Promise.resolve({ ok: false, skipped: 'stopped' });
    if (!timer) {
      timer = setInterval(() => { run(); }, intervalMs);
      if (timer.unref) timer.unref();
    }
    return options.immediate === false
      ? Promise.resolve({ ok: true, scheduled: true }) : run();
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { run, start, stop, intervalMs };
}

function productionReady(result) {
  return !!result && result.ok === true && result.coverageComplete === true;
}

module.exports = { create, productionReady };
