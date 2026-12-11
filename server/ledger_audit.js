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

// 首个带礼物扣款/入账账本的本机版本：32ba0f1，2026-12-09 09:26:15 +08:00。
// 此前的历史订单没有可供审计的 walletLedger，必须作为待人工核对项保留，不能伪装成已对平。
const GIFT_LEDGER_CUTOFF_AT = Date.parse('2026-12-09T09:26:15+08:00');

function text(value, max = 128) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function int(value) {
  return Number.isSafeInteger(Number(value)) ? Number(value) : NaN;
}

function epochMillis(value) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isSafeInteger(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(String(value));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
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

function orderRows(store) {
  const platform = store && store.state && store.state.platform;
  const orders = platform && platform.orders;
  return orders && typeof orders === 'object' && !Array.isArray(orders)
    ? Object.values(orders).filter(row => row && typeof row === 'object') : [];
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
  const initialDiamonds = options.initialDiamonds == null ? null
    : Number.isSafeInteger(Number(options.initialDiamonds)) ? Number(options.initialDiamonds) : null;
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(options.limit) || 200)));
  const allRows = ledgerRows(store);
  const rows = allRows.filter(row => row && (!requestedUid || String(row.uid || '') === requestedUid));
  const orders = orderRows(store).filter(row => !requestedUid
    || String(row.uid || '') === requestedUid || String(row.to_uid || '') === requestedUid);
  const issues = [];
  const seen = new Set();
  const sums = new Map();
  const touched = new Set();
  let unbaselinedWallets = 0;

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

  // 订单是业务事实，walletLedger 是资产投影；两者必须能互相解释。
  // 这里只做只读核对，不尝试“补钱”或删除订单，避免审计模块反过来改变资产。
  for (const order of orders) {
    const orderId = text(order.order_id || order.orderId, 192);
    const uid = text(order.uid, 128);
    const toUid = text(order.to_uid || order.toUid, 128);
    const cost = int(order.cost);
    const count = int(order.cnt || order.count);
    const income = int(order.receiver_income_diamonds || order.receiverIncomeDiamonds);
    const orderAt = epochMillis(order.at ?? order.createdAt ?? order.created_at);
    if (!orderId || !uid || !Number.isInteger(cost) || cost < 0
      || !Number.isInteger(count) || count < 1) {
      push({ uid, bucket: 'wallet', reference: 'gift_order' }, 'invalid_gift_order', {
        orderIdDigest: digest(orderId),
      });
      continue;
    }
    const has = (ownerUid, bucket, reference, delta) => allRows.some(row => row
      && String(row.uid || '') === ownerUid
      && String(row.bucket || '') === bucket
      && String(row.reference || '') === reference
      && (delta == null || int(row.delta) === delta));
    if (cost > 0) {
      const debitReference = `gift:${orderId}:debit`;
      const postgresDebitPrefix = orderId.startsWith('gift:') ? `${orderId}:debit:` : '';
      const debits = allRows.filter(row => String(row.uid || '') === uid && (
        (String(row.bucket || '') === 'wallet' && String(row.reference || '') === debitReference)
        || (postgresDebitPrefix
          && ['diamonds', 'expirable'].includes(String(row.bucket || ''))
          && String(row.reference || '') === postgresDebitPrefix + String(row.bucket))));
      const debitTotal = debits.reduce((sum, row) => sum + int(row.delta), 0);
      if (!debits.length || debits.some(row => int(row.delta) >= 0) || debitTotal !== -cost) {
        if (orderAt != null && orderAt < GIFT_LEDGER_CUTOFF_AT) {
          push({ uid, bucket: 'wallet', reference: debitReference }, 'legacy_gift_order_unverifiable', {
            orderIdDigest: digest(orderId), occurredAt: orderAt,
            ledgerCutoffAt: GIFT_LEDGER_CUTOFF_AT,
          });
        } else {
          push({ uid, bucket: 'wallet', reference: debitReference }, 'gift_order_without_debit_ledger', {
            orderIdDigest: digest(orderId),
          });
        }
      }
    }
    const localTicketReference = `gift:${orderId}:ticket`;
    const postgresTicketReference = orderId.startsWith('gift:') ? `${orderId}:debit` : '';
    if (cost === 0 && !(
      has(uid, 'free_gift_ticket', localTicketReference, -count)
      || (postgresTicketReference && has(uid, 'free_gift_ticket', postgresTicketReference, -count)))) {
      push({ uid, bucket: 'free_gift_ticket', reference: `gift:${orderId}:ticket` },
        'gift_order_without_ticket_ledger', { orderIdDigest: digest(orderId) });
    }
    if (income > 0) {
      if (!toUid) {
        push({ uid, bucket: 'diamonds', reference: 'gift_order' }, 'gift_order_missing_receiver', {
          orderIdDigest: digest(orderId),
        });
      } else {
        const incomeReferences = [`gift:${orderId}:income:${toUid}`];
        if (orderId.startsWith('gift:')) incomeReferences.push(`${orderId}:income:${toUid}`);
        if (!incomeReferences.some(reference => has(toUid, 'diamonds', reference, income))) {
          const incomeReference = incomeReferences[0];
          push({ uid: toUid, bucket: 'diamonds', reference: incomeReference },
            'gift_order_without_income_ledger', { orderIdDigest: digest(orderId) });
        }
      }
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
    const actual = diamonds + expirable;
    const deltaByBucket = sums.get(uid) || {};
    const opening = wallet && wallet.openingDiamonds != null
      && Number.isSafeInteger(Number(wallet.openingDiamonds))
      ? Number(wallet.openingDiamonds) : initialDiamonds;
    // 旧账户没有可靠开户基线时不猜余额，避免把测试/迁移余额误报为篡改；
    // 同时把未覆盖账户数量显式交给巡检器和运营日志。
    if (opening == null) {
      if (actual > 0 || sums.has(uid)) unbaselinedWallets++;
      continue;
    }
    const expected = opening
      + Number(deltaByBucket.diamonds || 0)
      + Number(deltaByBucket.expirable || 0)
      + Number(deltaByBucket.wallet || 0);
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
    'invalid_wallet_snapshot', 'balance_mismatch', 'wallet_not_found', 'invalid_gift_order',
    'gift_order_without_debit_ledger', 'gift_order_without_ticket_ledger',
    'gift_order_missing_receiver', 'gift_order_without_income_ledger',
  ]);
  const criticalCount = issues.filter(row => criticalTypes.has(row.type)).length;
  const legacyUnverifiedCount = issues.filter(row => row.type === 'legacy_gift_order_unverifiable').length;
  const coverageComplete = unbaselinedWallets === 0 && legacyUnverifiedCount === 0;
  return {
    ok: criticalCount === 0,
    coverageComplete,
    requestedPublicId,
    initialDiamonds,
    scannedWallets: requestedUid ? (buckets[requestedUid] ? 1 : 0) : Object.keys(buckets).length,
    scannedEntries: rows.length,
    scannedOrders: orders.length,
    unbaselinedWallets,
    legacyUnverifiedCount,
    issueCount: issues.length,
    criticalCount,
    generatedAt: Date.now(),
    issues,
  };
}

module.exports = { audit, digest, referenceType, GIFT_LEDGER_CUTOFF_AT };
