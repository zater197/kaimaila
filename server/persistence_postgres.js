/*
 * PostgreSQL 持久化适配器（生产候选边界）。
 *
 * 设计边界：
 * - 本文件不在本机模式加载 pg；没有 KM_PG_URL 或未安装 pg 时返回不可用适配器，
 *   由 deployment_guard 阻断生产启动。
 * - 钱包账户、不可变流水、礼物订单和全状态投影都走数据库；客户端永远不接触
 *   数据库连接串、管理员凭证或账务分录。
 * - applicationAtomicFlows 不是数据库能力，而是业务代码已经把扣款、订单、流水、
 *   outbox 放进同一事务的显式开关。未完成前不能把环境变量伪装成生产就绪。
 * - 真实迁移后仍需使用 create(pool) 做集成演练，再通过 KM_PG_APPLICATION_ATOMIC_FLOWS=1。
 */
'use strict';

const crypto = require('crypto');

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function integer(value, fallback = 0) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function clone(value) {
  try { return JSON.parse(JSON.stringify(value == null ? null : value)); } catch (_) { return null; }
}

function unavailable(reason) {
  const err = String(reason || 'postgres adapter unavailable').slice(0, 240);
  const reject = async () => { throw new Error(err); };
  return {
    available: false, local: false, remoteAuthoritative: false,
    transactional: false, outboxAtomic: false, accountLocks: false,
    uniqueIdempotency: false, applicationAtomicFlows: false,
    reason: err,
    hydrate: reject, flush: async () => {}, transaction: reject,
    appendWalletLedger: reject, insertOrder: reject, listWalletLedger: reject,
    loadState: reject, saveState: reject, loadOrderKeys: reject,
    ping: reject, close: async () => {},
    upsertUser: reject, upsertFollow: reject, deleteFollow: reject,
    upsertMoment: reject, upsertWallet: reject, upsertPlatform: reject,
  };
}

function applyState(target, raw) {
  if (!target || !raw || typeof raw !== 'object') return false;
  if (raw.users && typeof raw.users === 'object') target.users = raw.users;
  if (raw.follows && typeof raw.follows === 'object') target.follows = raw.follows;
  if (raw.playHistory && typeof raw.playHistory === 'object') target.playHistory = raw.playHistory;
  if (raw.blocks && typeof raw.blocks === 'object') target.blocks = raw.blocks;
  if (Array.isArray(raw.reports)) target.reports = raw.reports;
  if (raw.notifications && typeof raw.notifications === 'object') target.notifications = raw.notifications;
  if (Number.isSafeInteger(Number(raw.notificationSeq))) target.notificationSeq = Number(raw.notificationSeq);
  if (Array.isArray(raw.moments)) {
    target.moments = raw.moments.map(m => ({
      ...m,
      likes: new Set(Array.isArray(m && m.likes) ? m.likes : []),
      comments: Array.isArray(m && m.comments) ? m.comments : [],
    }));
  }
  if (raw.platform && typeof raw.platform === 'object') {
    target.platform = { ...(target.platform || {}), ...raw.platform };
    if (!Array.isArray(target.platform.walletLedger)) target.platform.walletLedger = [];
    if (!target.platform.walletBuckets || typeof target.platform.walletBuckets !== 'object') {
      target.platform.walletBuckets = {};
    }
  }
  return true;
}

function publicState(snapshot) {
  const out = clone(snapshot);
  if (!out || typeof out !== 'object') return {};
  // 这些是规范化账务表的投影，不能靠 JSON 状态投影成为第二个余额来源。
  if (out.platform && typeof out.platform === 'object') {
    delete out.platform.walletBuckets;
    delete out.platform.walletLedger;
    delete out.platform.orders;
  }
  return out;
}

function create(pool, options = {}) {
  if (!pool || typeof pool.connect !== 'function' || typeof pool.query !== 'function') {
    return unavailable('pg pool is not available');
  }
  const pending = new Set();
  const failures = [];
  const adapter = {
    available: options.available !== false,
    local: false,
    remoteAuthoritative: true,
    transactional: true,
    outboxAtomic: true,
    accountLocks: true,
    uniqueIdempotency: true,
    applicationAtomicFlows: options.applicationAtomicFlows === true,
    adapterName: 'postgres',
  };

  function track(work) {
    const task = Promise.resolve(work).catch(error => {
      failures.push(error);
      return { ok: false, err: error.message };
    });
    pending.add(task);
    task.finally(() => pending.delete(task)).catch(() => {});
    return task;
  }

  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function loadState() {
    const result = await pool.query(
      `SELECT payload
         FROM km_state_projections
        WHERE projection_key = $1`, ['app_state']);
    return result.rows && result.rows[0] ? result.rows[0].payload : null;
  }

  async function ping() {
    await pool.query('SELECT 1');
    return { ok: true, adapter: 'postgres' };
  }

  async function saveState(snapshot) {
    const payload = publicState(snapshot);
    return track(transaction(client => client.query(
      `INSERT INTO km_state_projections (projection_key, version, payload, updated_at)
       VALUES ($1, 1, $2::jsonb, now())
       ON CONFLICT (projection_key) DO UPDATE
         SET version = km_state_projections.version + 1,
             payload = EXCLUDED.payload,
             updated_at = now()`, ['app_state', JSON.stringify(payload)])));
  }

  async function hydrate(store, walletHydrate) {
    const state = await loadState();
    if (state) applyState(store.state, state);
    const wallets = await pool.query(
      `SELECT user_id, diamonds, expirable_diamonds,
              EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
         FROM km_wallet_accounts`);
    for (const row of wallets.rows || []) {
      if (walletHydrate) walletHydrate(row.user_id, {
        diamonds: integer(row.diamonds),
        expirable: integer(row.expirable_diamonds),
        expireAt: Number(row.expire_at) || 0,
      });
    }
    return { ok: true, local: false, adapter: 'postgres', hydrated: (wallets.rows || []).length };
  }

  async function upsertWallet(uid, wallet) {
    const id = text(uid, 128);
    if (!id || !wallet) return { ok: false, err: 'wallet invalid' };
    return track(transaction(client => client.query(
      `INSERT INTO km_wallet_accounts
         (user_id, diamonds, expirable_diamonds, expirable_expires_at, updated_at)
       VALUES ($1, $2, $3, CASE WHEN $4 > 0 THEN to_timestamp($4 / 1000.0) ELSE NULL END, now())
       ON CONFLICT (user_id) DO UPDATE SET
         diamonds = EXCLUDED.diamonds,
         expirable_diamonds = EXCLUDED.expirable_diamonds,
         expirable_expires_at = EXCLUDED.expirable_expires_at,
         version = km_wallet_accounts.version + 1,
         updated_at = now()`, [id, Math.max(0, integer(wallet.diamonds)),
      Math.max(0, integer(wallet.expirable)), Math.max(0, Number(wallet.expireAt) || 0)])));
  }

  async function appendWalletLedger(entry) {
    const source = entry && typeof entry === 'object' ? entry : {};
    const uid = text(source.uid, 128);
    const reference = text(source.reference, 192);
    const rawBucket = text(source.bucket, 48) || 'diamonds';
    const bucket = rawBucket === 'wallet' ? 'diamonds' : rawBucket;
    const delta = integer(source.delta);
    if (!uid || !reference || !['diamonds', 'expirable', 'gold', 'free_gift_ticket'].includes(bucket)
      || !delta) return { ok: false, err: 'wallet ledger entry invalid' };
    const metadata = clone(source.meta && typeof source.meta === 'object' ? source.meta : {}) || {};
    const entryId = 'wl_' + crypto.randomBytes(12).toString('hex');
    const txId = 'tx_' + crypto.createHash('sha256').update(reference).digest('hex').slice(0, 40);
    const result = await transaction(async client => {
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'wallet_change', 'service', 'posted', now())
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [txId, 'ledger:' + reference]);
      return client.query(
      `INSERT INTO km_wallet_entries
         (entry_id, tx_id, user_id, bucket, delta, reference, counterpart_user_id, metadata, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, COALESCE(to_timestamp($9 / 1000.0), now()))
       ON CONFLICT (user_id, bucket, reference) DO NOTHING
       RETURNING entry_id, user_id, bucket, delta, reference, counterpart_user_id, metadata,
                 EXTRACT(EPOCH FROM occurred_at) * 1000 AS occurred_at`,
      [entryId, txId, uid,
        bucket, delta, reference, text(source.counterpartUid, 128) || null,
        JSON.stringify(metadata), Number(source.at) || 0]);
    });
    const row = result.rows && result.rows[0];
    if (!row) return { ok: true, duplicate: true };
    return { ok: true, duplicate: false, entry: {
      ledgerId: row.entry_id, uid: row.user_id, bucket: row.bucket, delta: Number(row.delta),
      reference: row.reference, counterpartUid: row.counterpart_user_id || '',
      meta: row.metadata || {}, at: Number(row.occurred_at) || Date.now(),
    } };
  }

  async function insertOrder(orderId, uid, giftId, cost, count, toUid, income = 0, roomId = '') {
    const id = text(orderId, 192);
    if (!id) return { ok: false, err: 'order id required' };
    const sep = id.indexOf('|');
    const clientOrderId = sep >= 0 ? id.slice(sep + 1) : id;
    return track(pool.query(
      `INSERT INTO km_gift_orders
         (order_id, client_order_id, sender_user_id, receiver_user_id, room_id,
          gift_id, gift_count, total_cost, receiver_income_diamonds, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'posted')
       ON CONFLICT (sender_user_id, client_order_id) DO NOTHING`,
      [id, clientOrderId, text(uid, 128), text(toUid, 128) || null, text(roomId, 96) || null,
        text(giftId, 160), Math.max(1, integer(count)), Math.max(0, integer(cost)),
        Math.max(0, integer(income))]));
  }

  async function listWalletLedger(filter = {}) {
    const where = [];
    const params = [];
    if (text(filter.uid, 128)) { params.push(text(filter.uid, 128)); where.push(`user_id = $${params.length}`); }
    if (text(filter.reference, 192)) { params.push(text(filter.reference, 192)); where.push(`reference = $${params.length}`); }
    const limit = Math.max(1, Math.min(500, integer(filter.limit, 100)));
    params.push(limit);
    const result = await pool.query(
      `SELECT entry_id, user_id, bucket, delta, reference, counterpart_user_id, metadata,
              EXTRACT(EPOCH FROM occurred_at) * 1000 AS occurred_at
         FROM km_wallet_entries ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY occurred_at DESC LIMIT $${params.length}`, params);
    return (result.rows || []).map(row => ({
      ledgerId: row.entry_id, uid: row.user_id, bucket: row.bucket, delta: Number(row.delta),
      reference: row.reference, counterpartUid: row.counterpart_user_id || '',
      meta: row.metadata || {}, at: Number(row.occurred_at) || 0,
    }));
  }

  async function loadOrderKeys() {
    const result = await pool.query(
      `SELECT order_id AS key, EXTRACT(EPOCH FROM created_at) * 1000 AS at FROM km_gift_orders
       UNION ALL
       SELECT order_id AS key, EXTRACT(EPOCH FROM created_at) * 1000 AS at FROM km_recharge_orders
       ORDER BY at DESC LIMIT 5000`);
    return (result.rows || []).map(row => ({ key: String(row.key), at: Number(row.at) || Date.now() }));
  }

  async function upsertUser(uid, profile) {
    const id = text(uid, 128);
    if (!id) return { ok: false, err: 'user id required' };
    return track(pool.query(
      `INSERT INTO km_users (user_id, public_id, status)
       VALUES ($1, $2, 'active')
       ON CONFLICT (user_id) DO UPDATE SET public_id = COALESCE(NULLIF(EXCLUDED.public_id, ''), km_users.public_id)`,
      [id, text(profile && profile.publicId, 128) || id]));
  }

  async function flush() {
    await Promise.all([...pending]);
    if (failures.length) {
      const error = failures.shift();
      throw error;
    }
    return { ok: true, pending: 0 };
  }

  Object.assign(adapter, {
    hydrate, flush, transaction, appendWalletLedger, insertOrder, listWalletLedger,
    loadState, saveState, loadOrderKeys, upsertWallet, upsertUser,
    ping, close: () => pool.end(),
    // 关系/动态/平台状态统一通过 saveState 的单行投影保存；这些钩子只保留
    // 兼容面，避免旧模块在生产模式意外把本地 JSON 当第二个权威源。
    upsertFollow: () => Promise.resolve({ ok: true, projected: true }),
    deleteFollow: () => Promise.resolve({ ok: true, projected: true }),
    upsertMoment: () => Promise.resolve({ ok: true, projected: true }),
    upsertPlatform: () => Promise.resolve({ ok: true, projected: true }),
  });
  return adapter;
}

function fromEnv(env = process.env) {
  const url = text(env.KM_PG_URL || env.DATABASE_URL, 2048);
  if (!url) return unavailable('KM_PG_URL/DATABASE_URL missing');
  let Pool;
  try { ({ Pool } = require('pg')); } catch (_) { return unavailable('pg dependency missing'); }
  const ssl = String(env.KM_PG_SSL || '').toLowerCase() === 'require'
    ? { rejectUnauthorized: String(env.KM_PG_SSL_REJECT_UNAUTHORIZED || '1') !== '0' } : undefined;
  const pool = new Pool({ connectionString: url, max: Math.max(2, Math.min(50, integer(env.KM_PG_POOL_MAX, 10))),
    connectionTimeoutMillis: Math.max(1000, Math.min(10000, integer(env.KM_PG_CONNECT_TIMEOUT_MS, 3000))), ssl });
  return create(pool, {
    available: env.KM_PG_SCHEMA_READY === '1',
    applicationAtomicFlows: env.KM_PG_APPLICATION_ATOMIC_FLOWS === '1',
  });
}

module.exports = { create, fromEnv, unavailable };
