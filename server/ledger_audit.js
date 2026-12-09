/*
 * 服务端钱包账本审计。
 *
 * walletBuckets 是当前余额读模型，walletLedger 是业务变更的不可变投影。
 * 本模块只读，不参与扣款/发放，避免审计逻辑反过来影响资产；它负责发现
 * 余额与账本无法解释、重复业务引用、损坏金额以及没有钱包投影的流水。
 * 返回值只包含开麦号、类型和不可逆指纹，不把内部 uid 或完整业务凭证交给后台页面。
 */
'use strict';

const crypto = require('crypto');
const PublicId = require('./public_id');

function text(value, max = 128) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function int(value) {
  return Number.isSafeInteger(Number(value)) ? Number(value) : NaN;
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8')
    .digest('hex').slice(0, 16);
}

function referenceType(reference) {
  return text(reference, 192).split(':')[0] || 'unknown';
}

function issue(type, row, extra = {}) {
  const uid = text(row && row.uid, 128);
  return {
    type,
    publicId: extra.publicId || '',
    uidDigest: digest(uid),
    bucket: text(row && row.bucket, 48),
    referenceType: referenceType(row && row.reference),
    ...extra,
  };
}

function walletRows(store) {
  const platform = store && store.state && store.state.platform;
  const buckets = platform && platform.walletBuckets;
  return buckets && typeof buckets === 'object' && !Array.isArray(buckets) ? buckets : {};
}

function ledgerRows(store) {
  const platform = store && store.state && store.state.platform;
  return platform && Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
}

function publicId(store, uid) {
  try { return PublicId.publicIdOf(store, uid) || ''; } catch (_) { return ''; }
}

/**
 * @param {object} store 当前服务端 store
 * @param {object} options { initialDiamonds, publicId, limit }
 */
function audit(store, options = {}) {
  const buckets = walletRows(store);
  const requestedPublicId = text(options.publicId, 128);
  const requestedUid = requestedPublicId ? PublicId.lookup(store, requestedPublicId) : '';
  const initialDiamonds = Number.isSafeInteger(Number(options.initialDiamonds))
    ? Number(options.initialDiamonds) : 0;
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(options.limit) || 200)));
  const rows = ledgerRows(store).filter(row => row && (!requestedUid || String(row.uid || '') === requestedUid));
  const issues = [];
  const seen = new Set();
  const sums = new Map();
  const touched = new Set();

  const push = (row, type, extra = {}) => {
    if (issues.length >= limit) return;
    const uid = text(row && row.uid, 128);
    issues.push(issue(type, row, {
      publicId: publicId(store, uid),
      ...extra,
    }));
  };

  for (const row of rows) {
    const uid = text(row.uid, 128);
    const bucket = text(row.bucket, 48);
    const reference = text(row.reference, 192);
    const delta = int(row.delta);
    if (!uid || !bucket || !reference || !Number.isInteger(delta) || delta === 0) {
      push(row, 'invalid_ledger_row');
      continue;
    }
    const key = uid + '\u0000' + bucket + '\u0000' + reference;
    if (seen.has(key)) push(row, 'duplicate_business_reference');
    seen.add(key);
    touched.add(uid);
    const byBucket = sums.get(uid) || {};
    byBucket[bucket] = (byBucket[bucket] || 0) + delta;
    sums.set(uid, byBucket);
    if (!buckets[uid] || typeof buckets[uid] !== 'object') {
      push(row, 'ledger_without_wallet');
    }
  }

  for (const [uid, wallet] of Object.entries(buckets)) {
    if (requestedUid && uid !== requestedUid) continue;
    const diamonds = int(wallet && wallet.diamonds);
    const expirable = int(wallet && wallet.expirable);
    if (!Number.isInteger(diamonds) || !Number.isInteger(expirable)
      || diamonds < 0 || expirable < 0) {
      push({ uid, bucket: 'wallet', reference: 'wallet_snapshot' }, 'invalid_wallet_snapshot', {
        actual: Number.isInteger(diamonds) && Number.isInteger(expirable) ? diamonds + expirable : null,
      });
      continue;
    }
    const deltaByBucket = sums.get(uid);
    // 没有任何账本记录的旧钱包只能标记为“待建立基线”，不能把历史余额误报成篡改。
    if (!deltaByBucket) {
      continue;
    }
    const expected = initialDiamonds
      + Number(deltaByBucket.diamonds || 0)
      + Number(deltaByBucket.expirable || 0)
      + Number(deltaByBucket.wallet || 0);
    const actual = diamonds + expirable;
    if (actual !== expected) {
      push({ uid, bucket: 'wallet', reference: 'wallet_reconcile' }, 'balance_mismatch', {
        expected, actual, difference: actual - expected,
      });
    }
  }

  // 账本中出现、但快照没有钱包的用户，已在逐行扫描中记录；这里补上没有行的
  // 请求用户信息，避免后台误以为“没有流水”就是“审计通过”。
  if (requestedUid && !touched.has(requestedUid) && !buckets[requestedUid]) {
    push({ uid: requestedUid, bucket: 'wallet', reference: 'wallet_lookup' }, 'wallet_not_found');
  }

  const criticalTypes = new Set([
    'invalid_ledger_row', 'duplicate_business_reference', 'ledger_without_wallet',
    'invalid_wallet_snapshot', 'balance_mismatch', 'wallet_not_found',
  ]);
  const criticalCount = issues.filter(row => criticalTypes.has(row.type)).length;
  return {
    ok: criticalCount === 0,
    requestedPublicId,
    initialDiamonds,
    scannedWallets: requestedUid ? (buckets[requestedUid] ? 1 : 0) : Object.keys(buckets).length,
    scannedEntries: rows.length,
    issueCount: issues.length,
    criticalCount,
    generatedAt: Date.now(),
    issues,
  };
}

module.exports = { audit, digest, referenceType };
