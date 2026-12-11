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
const GiftOrderIdentity = require('./gift_order_idempotency');
const AgePolicy = require('./age_policy');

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

function parseBirthDateKey(value) {
  if (Buffer.isBuffer(value)) {
    if (value.length !== 32) throw new Error('profile birth-date key must be 32 bytes');
    return Buffer.from(value);
  }
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  if (!/^[A-Fa-f0-9]{64}$/.test(raw)) {
    throw new Error('KM_PROFILE_BIRTHDATE_KEY must be 64 hexadecimal characters');
  }
  return Buffer.from(raw, 'hex');
}

function familyStateForExpectedDay(current, expected) {
  if (!current || !expected || !expected.day || current.day === expected.day) return current;
  if (Number(current.coins || 0) !== Number(expected.coins || 0)
    || Number(current.spins || 0) !== Number(expected.spins || 0)
    || Object.keys(expected.signins || {}).length !== 0
    || Object.keys(expected.members || {}).length !== 0) return current;
  return clone(expected);
}

function taskDayForAt(at) {
  const t = Number(at || Date.now()) + 8 * 3600 * 1000 - 5 * 3600 * 1000;
  return new Date(t).toISOString().slice(0, 10);
}

// 与 platform.js 的公开奖池保持同一白名单；随机结果只能由服务端计划传入，
// 持久化层仍会重新校验 SKU、类型和数量，拒绝客户端伪造奖励。
const FAMILY_SPIN_REWARD_RULES = Object.freeze({
  diamonds20: Object.freeze({ kind: 'diamonds', amount: 20, oddsBps: 5000 }),
  diamonds60: Object.freeze({ kind: 'diamonds', amount: 60, oddsBps: 2500 }),
  freeGift2: Object.freeze({ kind: 'tickets', amount: 2, oddsBps: 2000 }),
  familyBadge: Object.freeze({ kind: 'badge', amount: 24 * 3600 * 1000, oddsBps: 500 }),
});
const FAMILY_TASK_RULES = Object.freeze({
  sign: Object.freeze({ target: 1, coins: 3 }),
  like: Object.freeze({ target: 3, coins: 3 }),
  chat: Object.freeze({ target: 3, coins: 3 }),
  gift: Object.freeze({ target: 1, coins: 5 }),
  companion: Object.freeze({ target: 1, coins: 5 }),
});
const RELATION_BOND_RULES = Object.freeze({
  cp: Object.freeze({ minScore: 520 }),
  brother: Object.freeze({ minScore: 199 }),
});
const ROOM_LEVELS = Object.freeze([0, 100, 300, 700, 1500, 3000, 6000, 12000, 30000, 100000]);

function roomLevelFor(exp) {
  const value = Math.max(0, integer(exp, 0));
  let level = 0;
  for (let i = 0; i < ROOM_LEVELS.length; i++) if (value >= ROOM_LEVELS[i]) level = i;
  return level;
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
    atomicGift: reject, atomicFreeGiftClaim: reject, atomicRingBuy: reject,
    atomicRechargeCreate: reject, atomicRechargeCredit: reject, atomicRechargeRefund: reject,
    getRechargeOrder: reject, atomicRingBind: reject, atomicRingUpgrade: reject, atomicRingDrop: reject,
    atomicAuctionBid: reject, atomicAuctionCancel: reject, atomicAuctionSettle: reject,
    atomicAuctionClaim: reject, atomicAuctionRespond: reject,
    atomicGuardSet: reject,
    atomicNobleOpen: reject,
    atomicAssetBuy: reject,
    atomicExchange: reject,
    atomicProfileUpdate: reject,
    privateProfileCryptoConfigured: false,
    atomicActivityReward: reject,
    atomicDailyReward: reject,
    atomicCompanionReward: reject,
    atomicRoomLike: reject,
    atomicRoomLikeChestClaim: reject,
    atomicRedPacketOpen: reject,
    atomicMentorAction: reject,
    atomicFanAction: reject,
    atomicSocialRelationAction: reject,
    atomicMomentAction: reject,
    atomicReportCreate: reject,
    atomicMentorComplete: reject,
    atomicFamilyCreate: reject,
    atomicFamilyJoin: reject,
    atomicFamilyMemberAction: reject,
    atomicRelationshipAction: reject,
    atomicWeddingAction: reject,
    atomicFamilySign: reject,
    atomicFamilyTaskTick: reject,
    atomicFamilyChatSend: reject,
    atomicFamilySpin: reject,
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
    // 生产 outbox 由 km_event_outbox 规范化表托管，JSON 投影不能再保留第二份。
    delete target.platform.eventOutbox;
  }
  return true;
}

function publicState(snapshot) {
  const out = clone(snapshot);
  if (!out || typeof out !== 'object') return {};
  // 出生日期只允许进入加密资料表；JSON 投影和所有一般状态快照都剥离明文。
  if (out.users && typeof out.users === 'object') {
    for (const user of Object.values(out.users)) {
      if (user && typeof user === 'object') delete user.birthDate;
    }
  }
  // 这些是规范化账务表的投影，不能靠 JSON 状态投影成为第二个余额来源。
  if (out.platform && typeof out.platform === 'object') {
    delete out.platform.walletBuckets;
    delete out.platform.walletLedger;
    delete out.platform.orders;
    delete out.platform.walletActions;
    delete out.platform.eventOutbox;
  }
  return out;
}

function create(pool, options = {}) {
  if (!pool || typeof pool.connect !== 'function' || typeof pool.query !== 'function') {
    return unavailable('pg pool is not available');
  }
  const pending = new Set();
  const failures = [];
  const birthDateKeyVersion = text(options.birthDateKeyVersion || process.env.KM_PROFILE_BIRTHDATE_KEY_VERSION || 'v1', 32) || 'v1';
  const birthDateKeys = new Map();
  const suppliedKeyRing = options.birthDateKeys && typeof options.birthDateKeys === 'object'
    ? options.birthDateKeys : (() => {
      const raw = String(options.birthDateKeysJson || process.env.KM_PROFILE_BIRTHDATE_KEYS_JSON || '').trim();
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('KM_PROFILE_BIRTHDATE_KEYS_JSON must be a version-to-key object');
      }
      return parsed;
    })();
  for (const [version, value] of Object.entries(suppliedKeyRing)) {
    const key = parseBirthDateKey(value);
    if (key) birthDateKeys.set(text(version, 32), key);
  }
  const currentBirthDateKey = parseBirthDateKey(options.birthDateKey || process.env.KM_PROFILE_BIRTHDATE_KEY);
  if (currentBirthDateKey) birthDateKeys.set(birthDateKeyVersion, currentBirthDateKey);
  const birthDateKey = birthDateKeys.get(birthDateKeyVersion) || null;
  function encryptBirthDate(value, uid) {
    if (!birthDateKey) throw new Error('profile birth-date encryption key is not configured');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', birthDateKey, iv);
    cipher.setAAD(Buffer.from(`km_profiles:${String(uid)}:birth_date:${birthDateKeyVersion}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(String(value == null ? '' : value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function decryptBirthDate(value, version, uid) {
    const key = birthDateKeys.get(String(version || ''));
    if (!key) {
      throw new Error('profile birth-date decryption key is unavailable');
    }
    const packed = Buffer.isBuffer(value) ? value : Buffer.from(value || []);
    if (packed.length < 28) throw new Error('encrypted profile birth date is invalid');
    const iv = packed.subarray(0, 12);
    const tag = packed.subarray(12, 28);
    const encrypted = packed.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`km_profiles:${String(uid)}:birth_date:${String(version)}`, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
  const adapter = {
    available: options.available !== false,
    local: false,
    remoteAuthoritative: true,
    transactional: true,
    outboxAtomic: true,
    accountLocks: true,
    uniqueIdempotency: true,
    applicationAtomicFlows: options.applicationAtomicFlows === true,
    privateProfileCryptoConfigured: !!birthDateKey,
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
    return result.rows && result.rows[0] ? publicState(result.rows[0].payload) : null;
  }

  // A single repeatable-read view prevents an account update racing its ledger
  // insert from appearing as a false discrepancy. This snapshot is internal
  // to server-side auditing and is never exposed through the client protocol.
  async function walletAuditSnapshot() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const users = await client.query('SELECT user_id, public_id FROM km_users');
      const wallets = await client.query(
        `SELECT user_id, diamonds, expirable_diamonds, free_gift_tickets
           FROM km_wallet_accounts`);
      const entries = await client.query(
        `SELECT user_id, bucket, delta, reference FROM km_wallet_entries`);
      const gifts = await client.query(
        `SELECT order_id, sender_user_id, receiver_user_id, gift_count, total_cost,
                receiver_income_diamonds
           FROM km_gift_orders WHERE status = 'posted'`);
      await client.query('COMMIT');

      const byUid = {};
      const byId = {};
      for (const row of users.rows || []) {
        const uid = String(row.user_id || '');
        const id = String(row.public_id || '');
        if (!uid || !id) continue;
        byUid[uid] = id; byId[id] = uid;
      }
      const walletBuckets = {};
      for (const row of wallets.rows || []) {
        const uid = String(row.user_id || '');
        if (!uid) continue;
        walletBuckets[uid] = {
          diamonds: integer(row.diamonds), expirable: integer(row.expirable_diamonds),
          freeGiftTickets: integer(row.free_gift_tickets), openingDiamonds: 0,
        };
      }
      const walletLedger = (entries.rows || []).map(row => ({
        uid: String(row.user_id || ''), bucket: String(row.bucket || ''),
        delta: integer(row.delta), reference: String(row.reference || ''),
      }));
      const orders = {};
      for (const row of gifts.rows || []) {
        const orderId = String(row.order_id || '');
        if (!orderId) continue;
        orders[orderId] = {
          order_id: orderId, uid: String(row.sender_user_id || ''),
          to_uid: String(row.receiver_user_id || ''), cost: integer(row.total_cost),
          cnt: integer(row.gift_count),
          receiver_income_diamonds: integer(row.receiver_income_diamonds),
        };
      }
      return { state: { platform: {
        walletBuckets, walletLedger, orders,
        publicIds: { next: 0, byUid, byId },
      } } };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (_) {}
      throw error;
    } finally {
      client.release();
    }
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
    await migrateLegacyBirthDates();
    const state = await loadState();
    if (state) applyState(store.state, state);
    const privateProfiles = await pool.query(
      `SELECT user_id, birth_date_ciphertext, birth_date_key_version FROM km_profiles`);
    for (const row of privateProfiles.rows || []) {
      const uid = String(row.user_id || '');
      if (!uid) continue;
      if (!store.state.users || typeof store.state.users !== 'object') store.state.users = {};
      if (!store.state.users[uid] || typeof store.state.users[uid] !== 'object') store.state.users[uid] = {};
      store.state.users[uid].birthDate = decryptBirthDate(row.birth_date_ciphertext, row.birth_date_key_version, uid);
    }
    const wallets = await pool.query(
      `SELECT user_id, diamonds, expirable_diamonds, free_gift_tickets,
              EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
         FROM km_wallet_accounts`);
    for (const row of wallets.rows || []) {
      if (walletHydrate) walletHydrate(row.user_id, {
        diamonds: integer(row.diamonds),
        expirable: integer(row.expirable_diamonds),
        freeGiftTickets: integer(row.free_gift_tickets),
        expireAt: Number(row.expire_at) || 0,
      });
    }
    return { ok: true, local: false, adapter: 'postgres', hydrated: (wallets.rows || []).length,
      privateProfiles: (privateProfiles.rows || []).length };
  }

  async function upsertWallet(uid, wallet) {
    const id = text(uid, 128);
    if (!id || !wallet) return { ok: false, err: 'wallet invalid' };
    return track(transaction(client => client.query(
      `INSERT INTO km_wallet_accounts
         (user_id, diamonds, expirable_diamonds, free_gift_tickets, expirable_expires_at, updated_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $5 > 0 THEN to_timestamp($5 / 1000.0) ELSE NULL END, now())
       ON CONFLICT (user_id) DO UPDATE SET
         diamonds = EXCLUDED.diamonds,
         expirable_diamonds = EXCLUDED.expirable_diamonds,
         free_gift_tickets = EXCLUDED.free_gift_tickets,
         expirable_expires_at = EXCLUDED.expirable_expires_at,
         version = km_wallet_accounts.version + 1,
         updated_at = now()`, [id, Math.max(0, integer(wallet.diamonds)),
      Math.max(0, integer(wallet.expirable)), Math.max(0, integer(wallet.freeGiftTickets)),
      Math.max(0, Number(wallet.expireAt) || 0)])));
  }

  function hash(value, length = 40) {
    return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex').slice(0, length);
  }

  async function ensureUser(client, uid, publicId) {
    const id = text(uid, 128);
    if (!id) throw new Error('user id required');
    const publicKey = text(publicId, 128) || id;
    await client.query(
      `INSERT INTO km_users (user_id, public_id, status)
       VALUES ($1, $2, 'active')
       ON CONFLICT (user_id) DO UPDATE SET public_id = COALESCE(NULLIF(EXCLUDED.public_id, ''), km_users.public_id)`,
      [id, publicKey]);
  }

  async function ensureWallet(client, uid) {
    await client.query(
      `INSERT INTO km_wallet_accounts (user_id, diamonds, expirable_diamonds, free_gift_tickets)
       VALUES ($1, 0, 0, 0) ON CONFLICT (user_id) DO NOTHING`, [uid]);
  }

  function walletViewRow(row) {
    return {
      diamonds: integer(row && row.diamonds),
      expirable: integer(row && row.expirable_diamonds),
      freeGiftTickets: integer(row && row.free_gift_tickets),
      expireAt: Number(row && row.expire_at) || 0,
    };
  }

  function rechargeViewRow(row) {
    if (!row) return null;
    return {
      orderId: String(row.order_id || ''),
      uid: String(row.user_id || ''),
      clientOrderId: String(row.client_order_id || ''),
      productId: String(row.product_id || ''),
      priceFen: integer(row.amount_minor),
      diamonds: integer(row.diamonds),
      currency: String(row.currency || ''),
      status: String(row.status || '').toUpperCase(),
      provider: String(row.provider || ''),
      providerTradeId: String(row.provider_order_id || ''),
      providerEventId: String(row.provider_event_id || ''),
      refundProviderId: String(row.refund_provider_order_id || ''),
      refundProviderEventId: String(row.refund_provider_event_id || ''),
      callbackDigest: String(row.callback_digest || ''),
      createdAt: Number(row.created_at_ms) || 0,
      paidAt: Number(row.paid_at_ms) || 0,
      refundedAt: Number(row.refunded_at_ms) || 0,
    };
  }

  const rechargeColumns = `
    order_id, user_id, client_order_id, product_id, provider,
    provider_order_id, provider_event_id, amount_minor, currency, diamonds, status,
    callback_digest, refund_provider_order_id, refund_provider_event_id,
    EXTRACT(EPOCH FROM created_at) * 1000 AS created_at_ms,
    EXTRACT(EPOCH FROM paid_at) * 1000 AS paid_at_ms,
    EXTRACT(EPOCH FROM refunded_at) * 1000 AS refunded_at_ms`;

  async function atomicRechargeCreate(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const order = source.order && typeof source.order === 'object' ? source.order : source;
    const orderId = text(order.orderId, 160);
    const uid = text(order.uid, 128);
    const clientOrderId = text(order.clientOrderId, 96);
    const productId = text(order.productId, 64);
    const provider = text(order.provider, 32);
    const currency = text(order.currency, 3);
    const priceFen = integer(order.priceFen);
    const diamonds = integer(order.diamonds);
    if (!orderId || !uid || !clientOrderId || !productId || !provider || currency !== 'CNY'
      || priceFen <= 0 || diamonds <= 0) return { ok: false, err: 'recharge order input invalid' };

    return transaction(async client => {
      await ensureUser(client, uid, source.publicId || uid);
      await ensureWallet(client, uid);
      const inserted = await client.query(
        `INSERT INTO km_recharge_orders
           (order_id, user_id, client_order_id, product_id, provider,
            amount_minor, currency, diamonds, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
         ON CONFLICT (user_id, client_order_id) DO NOTHING
         RETURNING order_id`,
        [orderId, uid, clientOrderId, productId, provider, priceFen, currency, diamonds]);
      const found = await client.query(
        `SELECT ${rechargeColumns} FROM km_recharge_orders
          WHERE user_id = $1 AND client_order_id = $2 FOR UPDATE`, [uid, clientOrderId]);
      const row = found.rows && found.rows[0];
      if (!row) throw new Error('recharge order unavailable');
      if (String(row.order_id) !== orderId || String(row.product_id) !== productId
        || integer(row.amount_minor) !== priceFen || integer(row.diamonds) !== diamonds
        || String(row.currency) !== currency || String(row.provider) !== provider) {
        return { ok: false, err: '充值订单参数冲突' };
      }
      return { ok: true, duplicate: !(inserted.rows && inserted.rows[0]), order: rechargeViewRow(row) };
    });
  }

  async function getRechargeOrder(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const orderId = text(source.orderId || source, 160);
    const uid = text(source.uid, 128);
    if (!orderId) return null;
    const params = uid ? [orderId, uid] : [orderId];
    const where = uid ? 'WHERE order_id = $1 AND user_id = $2' : 'WHERE order_id = $1';
    const result = await pool.query(`SELECT ${rechargeColumns} FROM km_recharge_orders ${where}`, params);
    return result.rows && result.rows[0] ? rechargeViewRow(result.rows[0]) : null;
  }

  async function atomicRechargeCredit(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const event = source.event && typeof source.event === 'object' ? source.event : source;
    const orderId = text(event.orderId, 160);
    const provider = text(event.provider, 32);
    const providerTradeId = text(event.providerTradeId, 128);
    const providerEventId = text(event.providerEventId, 128);
    const productId = text(event.productId, 64);
    const currency = text(event.currency, 3);
    const amountFen = integer(event.amountFen);
    const callbackDigest = text(source.callbackDigest, 128);
    if (!orderId || !provider || !providerTradeId || !providerEventId || !productId
      || currency !== 'CNY' || amountFen <= 0) return { ok: false, code: 'PAYMENT_CREDENTIAL_INVALID', err: '支付回调凭证缺失' };

    return transaction(async client => {
      const found = await client.query(
        `SELECT ${rechargeColumns} FROM km_recharge_orders WHERE order_id = $1 FOR UPDATE`, [orderId]);
      const row = found.rows && found.rows[0];
      if (!row) return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', err: '充值订单不存在' };
      const reused = await client.query(
        `SELECT order_id FROM km_recharge_orders
          WHERE provider = $1 AND provider_event_id = $2 AND order_id <> $3
          FOR UPDATE`, [provider, providerEventId, orderId]);
      if (reused.rows && reused.rows[0]) {
        return { ok: false, status: 409, code: 'PROVIDER_EVENT_REUSED', err: '支付事件已用于其他订单' };
      }
      if (String(row.provider) !== provider || String(row.product_id) !== productId
        || integer(row.amount_minor) !== amountFen || String(row.currency) !== currency) {
        return { ok: false, status: 409, code: 'PAYMENT_ORDER_MISMATCH', err: '支付金额或商品不匹配' };
      }
      if (String(row.status) === 'refunded') {
        return { ok: false, status: 409, code: 'ORDER_ALREADY_REFUNDED', err: '已退款订单不能再次入账' };
      }
      await ensureWallet(client, row.user_id);
      const locked = await client.query(
        `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
           FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [row.user_id]);
      const wallet = locked.rows && locked.rows[0];
      if (!wallet) throw new Error('wallet unavailable');
      if (String(row.status) === 'paid') {
        if (String(row.provider_event_id || '') !== providerEventId) {
          return { ok: false, status: 409, code: 'PAYMENT_EVENT_MISMATCH', err: '订单已绑定其他支付事件' };
        }
        const view = walletViewRow(wallet);
        return { ok: true, duplicate: true, order: rechargeViewRow(row),
          wallet: { ...view, available: view.diamonds + view.expirable } };
      }
      if (String(row.status) !== 'pending') {
        return { ok: false, status: 409, code: 'ORDER_STATE_INVALID', err: '订单状态不允许入账' };
      }
      const idempotencyKey = `recharge_credit:${orderId}`;
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('recharge_credit', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [row.user_id, orderId, hash((callbackDigest || providerEventId) + ':' + orderId, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, status: 409, code: 'RECHARGE_IDEMPOTENCY_CONFLICT', err: '充值幂等状态冲突，请人工核对' };
      }
      await client.query(
        `UPDATE km_wallet_accounts SET diamonds = diamonds + $2,
                version = version + 1, updated_at = now() WHERE user_id = $1`,
        [row.user_id, integer(row.diamonds)]);
      const reference = `recharge:${orderId}`;
      const txId = 'tx_' + hash(reference);
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'recharge_credit', 'payment_provider', 'posted', now())`,
        [txId, idempotencyKey]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'diamonds', $4, $5, $6::jsonb, now())`,
        ['wl_' + hash(reference), txId, row.user_id, integer(row.diamonds), reference,
          JSON.stringify({ orderId, productId, provider, providerTradeId, providerEventId })]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'recharge_credited', 'pending', $2::jsonb, 0, now(), now())`,
        ['recharge_credit:' + orderId, JSON.stringify({ orderId, uid: row.user_id, diamonds: integer(row.diamonds) })]);
      await client.query(
        `UPDATE km_recharge_orders
            SET status = 'paid', provider_order_id = $2, provider_event_id = $3,
                callback_digest = $4, paid_at = now()
          WHERE order_id = $1`, [orderId, providerTradeId, providerEventId, callbackDigest || null]);
      const view = walletViewRow(wallet);
      const nextWallet = { ...view, diamonds: view.diamonds + integer(row.diamonds) };
      return { ok: true, duplicate: false,
        order: rechargeViewRow({ ...row, status: 'paid', provider_order_id: providerTradeId,
          provider_event_id: providerEventId, callback_digest: callbackDigest }),
        wallet: { ...nextWallet, available: nextWallet.diamonds + nextWallet.expirable } };
    });
  }

  async function atomicRechargeRefund(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const orderId = text(source.orderId, 160);
    const provider = text(source.provider, 32);
    const refundProviderId = text(source.providerRefundId, 128);
    const refundProviderEventId = text(source.providerRefundEventId, 128);
    const reason = text(source.reason, 256);
    if (!orderId || !provider || !refundProviderId || !refundProviderEventId) {
      return { ok: false, code: 'REFUND_CREDENTIAL_INVALID', err: '退款凭证缺失' };
    }
    return transaction(async client => {
      const found = await client.query(
        `SELECT ${rechargeColumns} FROM km_recharge_orders WHERE order_id = $1 FOR UPDATE`, [orderId]);
      const row = found.rows && found.rows[0];
      if (!row) return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', err: '充值订单不存在' };
      if (String(row.provider) !== provider) return { ok: false, status: 409, code: 'PAYMENT_PROVIDER_MISMATCH', err: '退款渠道不匹配' };
      const reused = await client.query(
        `SELECT order_id FROM km_recharge_orders
          WHERE provider = $1 AND refund_provider_event_id = $2 AND order_id <> $3
          FOR UPDATE`, [provider, refundProviderEventId, orderId]);
      if (reused.rows && reused.rows[0]) {
        return { ok: false, status: 409, code: 'REFUND_EVENT_REUSED', err: '退款事件已用于其他订单' };
      }
      if (String(row.status) === 'refunded') {
        const walletRow = await client.query(
          `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                  EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
             FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [row.user_id]);
        const view = walletViewRow(walletRow.rows && walletRow.rows[0]);
        return { ok: true, duplicate: true, order: rechargeViewRow(row),
          wallet: { ...view, available: view.diamonds + view.expirable } };
      }
      if (String(row.status) !== 'paid') {
        return { ok: false, status: 409, code: 'ORDER_STATE_INVALID', err: '只有已入账订单才能退款' };
      }
      await ensureWallet(client, row.user_id);
      const locked = await client.query(
        `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
           FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [row.user_id]);
      const wallet = locked.rows && locked.rows[0];
      if (!wallet) throw new Error('wallet unavailable');
      const current = walletViewRow(wallet);
      if (current.diamonds < integer(row.diamonds)) {
        return { ok: false, status: 409, code: 'REFUND_BALANCE_INSUFFICIENT', err: '用户钻石余额不足，退款需人工审核' };
      }
      const idempotencyKey = `recharge_refund:${orderId}`;
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('recharge_refund', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [row.user_id, orderId, hash(refundProviderEventId, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, status: 409, code: 'REFUND_IDEMPOTENCY_CONFLICT', err: '退款幂等状态冲突，请人工核对' };
      }
      const reference = `refund:${orderId}`;
      const txId = 'tx_' + hash(reference);
      await client.query(
        `UPDATE km_wallet_accounts SET diamonds = diamonds - $2,
                version = version + 1, updated_at = now() WHERE user_id = $1`,
        [row.user_id, integer(row.diamonds)]);
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'recharge_refund', 'payment_provider', 'posted', now())`,
        [txId, idempotencyKey]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'diamonds', $4, $5, $6::jsonb, now())`,
        ['wl_' + hash(reference), txId, row.user_id, -integer(row.diamonds), reference,
          JSON.stringify({ orderId, provider, refundProviderId, refundProviderEventId, reason })]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'recharge_refunded', 'pending', $2::jsonb, 0, now(), now())`,
        ['recharge_refund:' + orderId, JSON.stringify({ orderId, uid: row.user_id, diamonds: integer(row.diamonds) })]);
      await client.query(
        `UPDATE km_recharge_orders
            SET status = 'refunded', refund_provider_order_id = $2,
                refund_provider_event_id = $3, refunded_at = now()
          WHERE order_id = $1`, [orderId, refundProviderId, refundProviderEventId]);
      const nextWallet = { ...current, diamonds: current.diamonds - integer(row.diamonds) };
      return { ok: true, duplicate: false,
        order: rechargeViewRow({ ...row, status: 'refunded',
          refund_provider_order_id: refundProviderId, refund_provider_event_id: refundProviderEventId }),
        wallet: { ...nextWallet, available: nextWallet.diamonds + nextWallet.expirable } };
    });
  }

  async function lockedAppProjection(client) {
    await client.query(
      `INSERT INTO km_state_projections (projection_key, version, payload, updated_at)
       VALUES ('app_state', 0, '{}'::jsonb, now()) ON CONFLICT (projection_key) DO NOTHING`);
    const found = await client.query(
      `SELECT payload, version FROM km_state_projections
        WHERE projection_key = 'app_state' FOR UPDATE`);
    let payload = found.rows && found.rows[0] ? clone(found.rows[0].payload) : {};
    if (!payload || typeof payload !== 'object') payload = {};
    if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
    return payload;
  }

  async function saveLockedAppProjection(client, payload) {
    await client.query(
      `UPDATE km_state_projections SET version = version + 1,
          payload = $1::jsonb, updated_at = now()
        WHERE projection_key = 'app_state'`, [JSON.stringify(publicState(payload))]);
  }

  async function migrateLegacyBirthDates() {
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      const users = payload.users && typeof payload.users === 'object' ? payload.users : {};
      const entries = Object.entries(users).filter(([, user]) => user && typeof user === 'object'
        && Object.prototype.hasOwnProperty.call(user, 'birthDate'));
      if (!entries.length) return 0;
      if (!birthDateKey) throw new Error('legacy profile data requires KM_PROFILE_BIRTHDATE_KEY before startup');
      for (const [uid, user] of entries) {
        const birthDate = String(user.birthDate == null ? '' : user.birthDate);
        if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
          throw new Error('legacy profile birth date cannot be migrated safely');
        }
        const existing = await client.query(
          `SELECT user_id FROM km_profiles WHERE user_id = $1 FOR UPDATE`, [uid]);
        if (!existing.rows || !existing.rows[0]) {
          const identity = await client.query(`SELECT public_id FROM km_users WHERE user_id = $1`, [uid]);
          if (!identity.rows || !identity.rows[0]) {
            throw new Error('legacy profile migration requires an existing server identity');
          }
          const gender = ['male', 'female', 'secret'].includes(String(user.gender || '')) ? String(user.gender) : '';
          await client.query(
            `INSERT INTO km_profiles
               (user_id, display_name, avatar_ref, gender, birth_date_ciphertext,
                birth_date_key_version, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, now())`,
            [uid, String(user.name || '玩家').slice(0, 16), String(user.avatar || ''), gender,
              encryptBirthDate(birthDate, uid), birthDateKeyVersion]);
        }
        delete user.birthDate;
      }
      await saveLockedAppProjection(client, payload);
      return entries.length;
    });
  }

  async function lockedWallet(client, uid) {
    await ensureWallet(client, uid);
    const found = await client.query(
      `SELECT diamonds, expirable_diamonds, free_gift_tickets,
              EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
         FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [uid]);
    const wallet = found.rows && found.rows[0];
    if (!wallet) throw new Error('wallet unavailable');
    return wallet;
  }

  async function saveWallet(client, uid, wallet) {
    await client.query(
      `UPDATE km_wallet_accounts
          SET diamonds = $2, expirable_diamonds = $3, free_gift_tickets = $4,
              expirable_expires_at = CASE WHEN $5 > 0 THEN to_timestamp($5 / 1000.0) ELSE NULL END,
              version = version + 1, updated_at = now()
        WHERE user_id = $1`,
      [uid, Math.max(0, integer(wallet.diamonds)), Math.max(0, integer(wallet.expirable_diamonds)),
        Math.max(0, integer(wallet.free_gift_tickets)), Math.max(0, Number(wallet.expire_at) || 0)]);
  }

  function restoreHeld(wallet, hold, at) {
    if (!wallet || !hold) return 0;
    const expirable = integer(hold.expirable) > 0 && Number(hold.expireAt) > 0 && Number(at) >= Number(hold.expireAt)
      ? 0 : Math.max(0, integer(hold.expirable));
    const diamonds = Math.max(0, integer(hold.diamonds));
    wallet.diamonds = integer(wallet.diamonds) + diamonds;
    wallet.expirable_diamonds = integer(wallet.expirable_diamonds) + expirable;
    if (expirable > 0) {
      const currentExpire = Number(wallet.expire_at) || 0;
      wallet.expire_at = currentExpire && currentExpire < Number(hold.expireAt) ? currentExpire : Number(hold.expireAt) || 0;
    } else if (!integer(wallet.expirable_diamonds)) {
      wallet.expire_at = 0;
    }
    return diamonds + expirable;
  }

  function takeHeld(wallet, amount, at) {
    const n = integer(amount, -1);
    if (!wallet || n <= 0 || integer(wallet.diamonds) + integer(wallet.expirable_diamonds) < n) return null;
    const expirable = Math.min(integer(wallet.expirable_diamonds), n);
    const diamonds = n - expirable;
    const expireAt = expirable > 0 ? Number(wallet.expire_at) || 0 : 0;
    wallet.expirable_diamonds = integer(wallet.expirable_diamonds) - expirable;
    wallet.diamonds = integer(wallet.diamonds) - diamonds;
    if (!integer(wallet.expirable_diamonds)) wallet.expire_at = 0;
    return { amount: n, expirable, diamonds, expireAt, heldAt: Number(at) || Date.now() };
  }

  async function insertLedger(client, uid, bucket, delta, kind, reference, metadata = {}) {
    const value = integer(delta);
    if (!uid || !bucket || !value || !reference) return;
    const txId = 'tx_' + hash(reference);
    await client.query(
      `INSERT INTO km_wallet_transactions
         (tx_id, idempotency_key, kind, source, status, occurred_at)
       VALUES ($1, $2, $3, 'relation_auction', 'posted', now())`,
      [txId, reference, kind]);
    await client.query(
      `INSERT INTO km_wallet_entries
         (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())`,
      ['wl_' + hash(reference), txId, uid, bucket, value, reference, JSON.stringify(metadata || {})]);
  }

  function pairKey(a, b) { return [String(a), String(b)].sort().join('|'); }

  async function atomicRingBind(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const partnerUid = text(source.partnerUid, 128);
    const publicId = text(source.publicId, 128);
    const ringId = text(source.ringId, 160);
    const requestKey = text(source.requestKey, 96);
    const relationKey = pairKey(uid, partnerUid);
    if (!uid || !partnerUid || uid === partnerUid || !ringId || !requestKey) {
      return { ok: false, err: 'ring bind input invalid' };
    }
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.bonds || typeof platform.bonds !== 'object') platform.bonds = {};
      if (!platform.ringInventories || typeof platform.ringInventories !== 'object') platform.ringInventories = {};
      const bond = platform.bonds[relationKey];
      const inventory = platform.ringInventories[uid];
      const ring = inventory && Array.isArray(inventory.items)
        ? inventory.items.find(item => item && String(item.id) === ringId) : null;
      if (!bond || bond.status !== 'active' || (bond.expiresAt && Number(bond.expiresAt) <= Date.now())) {
        return { ok: false, err: '需要先拥有有效关系' };
      }
      if (!ring) return { ok: false, err: '戒指不在你的库存中' };
      if (Number(ring.expiresAt) <= Date.now()) return { ok: false, err: '这枚戒指已过期' };
      if (ring.boundTo && String(ring.boundTo) !== relationKey) return { ok: false, err: '一枚戒指只能绑定一段关系' };
      if (bond.ringId && String(bond.ringId) !== ringId) {
        return { ok: false, err: '这段关系已经展示另一枚戒指' };
      }
      const idempotencyKey = `ring_bind:${requestKey}`;
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('ring_bind', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(relationKey + ':' + ringId, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, ring: clone(ring), bond: clone(bond) };
      }
      ring.boundTo = relationKey;
      bond.ringId = ring.id;
      bond.ringOwner = uid;
      if (!platform.profiles || typeof platform.profiles !== 'object') platform.profiles = {};
      for (const id of [uid, partnerUid]) {
        if (!platform.profiles[id] || typeof platform.profiles[id] !== 'object') platform.profiles[id] = {};
        if (!platform.profiles[id].assets || typeof platform.profiles[id].assets !== 'object') {
          platform.profiles[id].assets = {};
        }
        platform.profiles[id].assets.ring = String(ring.name || '关系戒指');
      }
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'ring_bound', 'pending', $2::jsonb, 0, now(), now())`,
        ['ring_bind:' + uid + ':' + requestKey,
          JSON.stringify({ uid, partnerUid, relationKey, ringId })]);
      return { ok: true, duplicate: false, ring: clone(ring), bond: clone(bond) };
    });
  }

  async function atomicRingUpgrade(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const partnerUid = text(source.partnerUid, 128);
    const publicId = text(source.publicId, 128);
    const ringId = text(source.ringId, 160);
    const requestKey = text(source.requestKey, 96);
    const relationKey = pairKey(uid, partnerUid);
    const grades = ['C', 'B', 'A', 'S', 'SS', 'SSS'];
    const costs = [10, 30, 90, 270, 810];
    if (!uid || !partnerUid || uid === partnerUid || !ringId || !requestKey) {
      return { ok: false, err: 'ring upgrade input invalid' };
    }
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.bonds || typeof platform.bonds !== 'object') platform.bonds = {};
      if (!platform.ringInventories || typeof platform.ringInventories !== 'object') platform.ringInventories = {};
      const bond = platform.bonds[relationKey];
      const inventory = platform.ringInventories[uid];
      const ring = inventory && Array.isArray(inventory.items)
        ? inventory.items.find(item => item && String(item.id) === ringId) : null;
      if (!bond || bond.status !== 'active' || (bond.expiresAt && Number(bond.expiresAt) <= Date.now())) {
        return { ok: false, err: '需要先拥有有效关系' };
      }
      if (!ring) return { ok: false, err: '戒指不在你的库存中' };
      if (ring.boundTo !== relationKey || String(bond.ringId || '') !== ringId) {
        return { ok: false, err: '只能升级已绑定这段关系的戒指' };
      }
      const idempotencyKey = `ring_upgrade:${requestKey}`;
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'ring_upgrade' AND actor_user_id = $1 AND request_key = $2`, [uid, requestKey]);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, ring: clone(ring), bond: clone(bond),
          fragments: Math.max(0, integer(inventory.fragments)) };
      }
      const idx = Math.max(0, grades.indexOf(String(ring.grade || 'C')));
      if (idx >= grades.length - 1) return { ok: false, err: '戒指已经达到最高级' };
      const cost = costs[idx];
      const fragments = Math.max(0, integer(inventory.fragments));
      if (fragments < cost) return { ok: false, err: `碎片不足，还需要${cost}枚` };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('ring_upgrade', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(relationKey + ':' + ringId + ':' + cost, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, ring: clone(ring), bond: clone(bond),
          fragments: Math.max(0, integer(inventory.fragments)) };
      }
      inventory.fragments = fragments - cost;
      ring.grade = grades[idx + 1];
      ring.level = idx + 1;
      const reference = `ringupgrade:${uid}:${requestKey}`;
      const txId = 'tx_' + hash(reference);
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'ring_upgrade', 'service', 'posted', now())`, [txId, idempotencyKey]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'ring_fragment', $4, $5, $6::jsonb, now())`,
        ['wl_' + hash(reference), txId, uid, -cost, reference,
          JSON.stringify({ ringId, relationKey, fromGrade: grades[idx], toGrade: grades[idx + 1], cost })]);
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'ring_upgraded', 'pending', $2::jsonb, 0, now(), now())`,
        ['ring_upgrade:' + uid + ':' + requestKey,
          JSON.stringify({ uid, partnerUid, relationKey, ringId, cost, grade: ring.grade })]);
      return { ok: true, duplicate: false, ring: clone(ring), bond: clone(bond), fragments: inventory.fragments };
    });
  }

  async function atomicRingDrop(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const fromUid = text(source.fromUid, 128);
    const toUid = text(source.toUid, 128);
    const giftId = text(source.giftId, 160);
    const eventRef = text(source.eventRef, 192);
    const count = Math.max(0, Math.min(99, integer(source.count)));
    const rule = { name: '心动星轨', grade: 'C', durationDays: 30, pity: 1000, chanceBps: 80, fragmentBps: 1200 };
    if (!fromUid || !toUid || fromUid === toUid || giftId !== 'heart' || !eventRef || count < 1) {
      return { ok: true, duplicate: false, drops: [], fragments: 0, pity: 0, pityTarget: rule.pity };
    }
    const relationKey = pairKey(fromUid, toUid);
    const dropKey = relationKey + '|' + giftId;
    const idempotencyKey = `ring_drop:${eventRef}`;
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.ringDrops || typeof platform.ringDrops !== 'object') platform.ringDrops = {};
      if (!platform.ringInventories || typeof platform.ringInventories !== 'object') platform.ringInventories = {};
      const rec = platform.ringDrops[dropKey]
        || (platform.ringDrops[dropKey] = { giftCount: 0, pity: 0, drops: 0, fragments: 0 });
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('ring_drop', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [fromUid, eventRef, hash(eventRef + ':' + count, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, drops: [], fragments: 0,
          pity: Math.max(0, integer(rec.pity)), pityTarget: rule.pity };
      }
      const inventory = platform.ringInventories[fromUid]
        || (platform.ringInventories[fromUid] = { items: [], fragments: 0 });
      if (!Array.isArray(inventory.items)) inventory.items = [];
      let fragments = 0;
      const drops = [];
      for (let i = 0; i < count; i++) {
        rec.giftCount = Math.max(0, integer(rec.giftCount)) + 1;
        rec.pity = Math.max(0, integer(rec.pity)) + 1;
        const hit = rec.pity >= rule.pity || crypto.randomInt(10000) < rule.chanceBps;
        if (hit) {
          const item = { id: 'ring_' + hash(fromUid + ':' + eventRef + ':' + i, 48),
            name: rule.name, grade: rule.grade, level: 0, source: 'gift', sourceGiftId: giftId,
            owner: fromUid, boundTo: '', fragments: 0,
            expiresAt: Date.now() + rule.durationDays * 86400000, createdAt: Date.now() };
          inventory.items.push(item);
          rec.drops = Math.max(0, integer(rec.drops)) + 1;
          rec.pity = 0;
          drops.push({ id: item.id, name: item.name, grade: item.grade, level: item.level,
            expiresAt: item.expiresAt, active: true });
        }
        if (crypto.randomInt(10000) < rule.fragmentBps) fragments++;
      }
      inventory.fragments = Math.max(0, integer(inventory.fragments)) + fragments;
      rec.fragments = Math.max(0, integer(rec.fragments)) + fragments;
      if (fragments > 0) {
        const reference = `ringdrop:${eventRef}`;
        const txId = 'tx_' + hash(reference);
        await client.query(
          `INSERT INTO km_wallet_transactions
             (tx_id, idempotency_key, kind, source, status, occurred_at)
           VALUES ($1, $2, 'ring_drop', 'service', 'posted', now())`, [txId, idempotencyKey]);
        await client.query(
          `INSERT INTO km_wallet_entries
             (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
           VALUES ($1, $2, $3, 'ring_fragment', $4, $5, $6::jsonb, now())`,
          ['wl_' + hash(reference), txId, fromUid, fragments, reference,
            JSON.stringify({ giftId, count, relationKey, pity: rec.pity })]);
      }
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'ring_dropped', 'pending', $2::jsonb, 0, now(), now())`,
        ['ring_drop:' + eventRef,
          JSON.stringify({ eventRef, fromUid, toUid, drops, fragments, pity: rec.pity, pityTarget: rule.pity })]);
      return { ok: true, duplicate: false, drops, fragments,
        pity: rec.pity, pityTarget: rule.pity };
    });
  }

  async function atomicAuctionBid(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const auctionId = text(source.auctionId, 96);
    const requestKey = text(source.clientOrderId || source.requestKey, 96);
    const amount = integer(source.amount, -1);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const maxBid = 100000000;
    if (!uid || !auctionId || !requestKey || amount <= 0 || amount > maxBid) {
      return { ok: false, err: 'auction bid input invalid' };
    }
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.relationAuctions || typeof platform.relationAuctions !== 'object') {
        platform.relationAuctions = {};
      }
      const row = platform.relationAuctions[auctionId];
      if (!row) return { ok: false, err: '关系拍卖不存在' };
      const idempotencyKey = `auction_bid:${auctionId}:${requestKey}`;
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'auction_bid' AND actor_user_id = $1 AND request_key = $2`,
        [uid, idempotencyKey]);
      if (already.rows && already.rows[0]) {
        const wallet = await lockedWallet(client, uid);
        return { ok: true, duplicate: true, auction: clone(row), wallet: walletViewRow(wallet) };
      }
      if (String(row.status) === 'ACTIVE' && at >= Number(row.endAt || 0)) {
        return { ok: false, code: 'AUCTION_ENDED', err: '拍卖已结束', auction: clone(row) };
      }
      if (String(row.status) !== 'ACTIVE') return { ok: false, err: '拍卖已结束或不可竞价', auction: clone(row) };
      if (at < Number(row.startAt || 0)) return { ok: false, err: '拍卖尚未开始', auction: clone(row) };
      if (String(row.targetUid || '') === uid) return { ok: false, err: '不能竞拍与自己的关系' };
      const minimum = Number(row.currentBid || 0) > 0
        ? Number(row.currentBid) + Math.max(1, integer(row.step)) : Math.max(1, integer(row.minBid));
      if (amount < minimum) return { ok: false, err: `出价至少为${minimum}钻` };
      const oldUid = text(row.currentBidderUid, 128);
      const lockIds = [...new Set([uid, oldUid].filter(Boolean))].sort();
      const wallets = {};
      for (const id of lockIds) wallets[id] = await lockedWallet(client, id);
      const working = {};
      for (const id of lockIds) working[id] = { ...wallets[id] };
      const oldHold = row.hold && typeof row.hold === 'object' ? { ...row.hold } : null;
      if (oldUid === uid && oldHold) restoreHeld(working[uid], oldHold, at);
      const nextHold = takeHeld(working[uid], amount, at);
      if (!nextHold) return { ok: false, err: oldUid === uid ? '钻石不足，原出价保持不变' : '钻石不足', wallet: walletViewRow(wallets[uid]) };
      if (oldUid && oldUid !== uid && oldHold) restoreHeld(working[oldUid], oldHold, at);
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('auction_bid', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(auctionId + ':' + amount, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, auction: clone(row), wallet: walletViewRow(wallets[uid]) };
      }
      for (const id of lockIds) await saveWallet(client, id, working[id]);
      const bid = { bidId: 'rab_' + hash(uid + ':' + auctionId + ':' + requestKey, 32), uid, amount, at, clientOrderId: requestKey };
      row.currentBid = amount;
      row.currentBidderUid = uid;
      row.hold = nextHold;
      row.history = Array.isArray(row.history) ? row.history : [];
      row.history.push(bid);
      if (row.history.length > 500) row.history = row.history.slice(-500);
      await saveLockedAppProjection(client, payload);
      const references = [];
      const holdReference = `auction_hold:${auctionId}:${requestKey}`;
      if (nextHold.diamonds) {
        await insertLedger(client, uid, 'diamonds', -nextHold.diamonds, 'auction_hold', holdReference + ':diamonds', { auctionId, amount, held: nextHold });
        references.push(holdReference + ':diamonds');
      }
      if (nextHold.expirable) {
        await insertLedger(client, uid, 'expirable', -nextHold.expirable, 'auction_hold', holdReference + ':expirable', { auctionId, amount, held: nextHold });
        references.push(holdReference + ':expirable');
      }
      if (oldUid && oldUid !== uid && oldHold) {
        const releaseReference = `auction_release:${auctionId}:${oldHold.heldAt}:${oldHold.amount}`;
        const expirable = oldHold.expirable > 0 && Number(oldHold.expireAt) > 0 && at < Number(oldHold.expireAt)
          ? integer(oldHold.expirable) : 0;
        const diamonds = Math.max(0, integer(oldHold.diamonds));
        if (diamonds) {
          await insertLedger(client, oldUid, 'diamonds', diamonds, 'auction_hold_release', releaseReference + ':diamonds', { auctionId, amount: diamonds });
          references.push(releaseReference + ':diamonds');
        }
        if (expirable) {
          await insertLedger(client, oldUid, 'expirable', expirable, 'auction_hold_release', releaseReference + ':expirable', { auctionId, amount: expirable });
          references.push(releaseReference + ':expirable');
        }
      }
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'auction_bid', 'pending', $2::jsonb, 0, now(), now())`,
        [`auction_bid:${auctionId}:${requestKey}`,
          JSON.stringify({ auctionId, uid, amount, oldUid, at, references })]);
      return { ok: true, duplicate: false, auction: clone(row), wallet: walletViewRow(working[uid]), bid: clone(bid), outbidUid: oldUid && oldUid !== uid ? oldUid : '' };
    });
  }

  async function atomicAuctionCancel(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const auctionId = text(source.auctionId, 96);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!auctionId) return { ok: false, err: 'auction id required' };
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      const row = platform.relationAuctions && platform.relationAuctions[auctionId];
      if (!row) return { ok: false, err: '关系拍卖不存在' };
      if (!['DRAFT', 'ACTIVE'].includes(String(row.status))) return { ok: true, idempotent: true, auction: clone(row) };
      const uid = text(row.currentBidderUid, 128);
      const hold = row.hold && typeof row.hold === 'object' ? { ...row.hold } : null;
      let wallet = null;
      if (uid && hold) {
        wallet = await lockedWallet(client, uid);
        const working = { ...wallet };
        const restored = restoreHeld(working, hold, at);
        await saveWallet(client, uid, working);
        if (restored > 0) {
          const reference = `auction_release:${auctionId}:${hold.heldAt}:${hold.amount}`;
          const expirable = hold.expirable > 0 && Number(hold.expireAt) > 0 && at < Number(hold.expireAt)
            ? integer(hold.expirable) : 0;
          const diamonds = Math.max(0, integer(hold.diamonds));
          if (diamonds) await insertLedger(client, uid, 'diamonds', diamonds, 'auction_hold_release', reference + ':diamonds', { auctionId, amount: diamonds });
          if (expirable) await insertLedger(client, uid, 'expirable', expirable, 'auction_hold_release', reference + ':expirable', { auctionId, amount: expirable });
          wallet = working;
        }
      }
      row.status = 'CANCELLED'; row.cancelledAt = at; row.hold = null;
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'auction_cancelled', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`auction_cancel:${auctionId}`, JSON.stringify({ auctionId, uid, at })]);
      return { ok: true, auction: clone(row), wallet: wallet ? walletViewRow(wallet) : null };
    });
  }

  async function atomicAuctionSettle(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const auctionId = text(source.auctionId, 96);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const force = source.force === true;
    if (!auctionId) return { ok: false, err: 'auction id required' };
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      const row = platform.relationAuctions && platform.relationAuctions[auctionId];
      if (!row) return { ok: false, err: '关系拍卖不存在' };
      if (String(row.status) !== 'ACTIVE') return { ok: true, idempotent: true, auction: clone(row) };
      if (!force && at < Number(row.endAt || 0)) return { ok: false, err: '拍卖尚未结束' };
      row.status = 'SETTLED'; row.settledAt = at; row.winnerUid = text(row.currentBidderUid, 128);
      row.claim = row.winnerUid ? { status: row.targetUid && row.targetUid !== row.winnerUid ? 'PENDING_TARGET_CONSENT' : 'READY',
        relationType: row.relationType, winnerUid: row.winnerUid, targetUid: text(row.targetUid, 128), createdAt: at, acceptedAt: 0 } : null;
      if (row.hold && row.winnerUid) row.hold.settledAt = at;
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'auction_settled', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`auction_settle:${auctionId}`, JSON.stringify({ auctionId, winnerUid: row.winnerUid, targetUid: row.targetUid || '', at })]);
      return { ok: true, auction: clone(row) };
    });
  }

  async function lockedRelationshipAgeGate(client, fromUid, toUid) {
    const profiles = {};
    for (const uid of [...new Set([String(fromUid), String(toUid)])].sort()) {
      const found = await client.query(
        `SELECT birth_date_ciphertext, birth_date_key_version
           FROM km_profiles WHERE user_id = $1 FOR SHARE`, [uid]);
      const row = found.rows && found.rows[0];
      if (!row) return { ok: false, err: '年龄资料不可用，请完善资料后重试', code: 'age_profile_required' };
      const birthDate = decryptBirthDate(row.birth_date_ciphertext, row.birth_date_key_version, uid);
      if (!AgePolicy.birthInfo(birthDate)) {
        return { ok: false, err: '年龄资料不可用，请完善资料后重试', code: 'age_profile_required' };
      }
      profiles[uid] = { birthDate };
    }
    return AgePolicy.relationshipGate({ getProfile: uid => profiles[String(uid)] || null }, fromUid, toUid);
  }

  async function atomicAuctionClaim(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const auctionId = text(source.auctionId, 96);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !auctionId || !requestKey || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '关系领取请求无效' };
    }
    const idempotencyKey = `auction_claim:${auctionId}:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const rows = payload.platform.relationAuctions;
      const row = rows && rows[auctionId];
      if (!row || !row.claim) return { ok: false, err: '没有可领取的关系凭证' };
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'auction_claim' AND actor_user_id = $1 AND request_key = $2 FOR UPDATE`,
        [uid, idempotencyKey]);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, auction: clone(row), waiting: row.claim.status === 'PENDING_TARGET_CONSENT' };
      }
      if (String(row.winnerUid || row.claim.winnerUid || '') !== uid) {
        return { ok: false, err: '只有竞得者可以领取' };
      }
      if (String(row.status) !== 'SETTLED' || String(row.claim.winnerUid || '') !== uid) {
        return { ok: false, err: '拍卖结算状态已变化，请刷新后重试' };
      }
      if (String(row.claim.status) === 'PENDING_TARGET_CONSENT') {
        return { ok: true, auction: clone(row), waiting: true };
      }
      if (String(row.claim.status) === 'CLAIMED') {
        return { ok: true, auction: clone(row), idempotent: true, waiting: false };
      }
      if (!['READY', 'CONSENTED', 'ACCEPTED'].includes(String(row.claim.status))) {
        return { ok: false, err: '关系凭证当前不可领取' };
      }
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('auction_claim', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(auctionId + ':' + uid + ':claim', 64)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '领取请求冲突，请刷新后重试' };
      row.claim.status = 'CLAIMED';
      row.claim.claimedAt = at;
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'auction_claimed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`auction_claim:${auctionId}:${requestKey}`,
          JSON.stringify({ auctionId, actorPublicId: publicId, at }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, auction: clone(row), waiting: false };
    });
  }

  async function atomicAuctionRespond(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const auctionId = text(source.auctionId, 96);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const accept = source.accept === true;
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !auctionId || !requestKey || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '关系邀请响应无效' };
    }
    const idempotencyKey = `auction_respond:${auctionId}:${accept ? 'accept' : 'decline'}:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const auctions = payload.platform.relationAuctions;
      const row = auctions && auctions[auctionId];
      if (!row || !row.claim) return { ok: false, err: '关系邀请不存在' };
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'auction_respond' AND actor_user_id = $1 AND request_key = $2 FOR UPDATE`,
        [uid, idempotencyKey]);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, auction: clone(row), bond: null };
      }
      const claim = row.claim;
      const winnerUid = text(claim.winnerUid, 128);
      const targetUid = text(claim.targetUid, 128);
      const relationType = text(claim.relationType, 24);
      if (String(row.status) !== 'SETTLED' || targetUid !== uid || !winnerUid
        || winnerUid === targetUid || winnerUid !== text(row.winnerUid, 128)
        || targetUid !== text(row.targetUid, 128) || relationType !== text(row.relationType, 24)
        || String(claim.status) !== 'PENDING_TARGET_CONSENT') {
        return { ok: false, err: '这份关系邀请已处理或状态已变化' };
      }

      let bond = null;
      let bondKey = '';
      if (accept) {
        const ageGate = await lockedRelationshipAgeGate(client, winnerUid, targetUid);
        if (!ageGate.ok) return ageGate;
        if (['cp', 'brother'].includes(relationType)) {
          if (!payload.platform.bonds || typeof payload.platform.bonds !== 'object') payload.platform.bonds = {};
          if (!payload.platform.relations || typeof payload.platform.relations !== 'object') payload.platform.relations = {};
          const bonds = payload.platform.bonds;
          const pair = [winnerUid, targetUid].sort();
          bondKey = pair.join('|');
          const follows = payload.follows && typeof payload.follows === 'object' ? payload.follows : {};
          const blocks = payload.blocks && typeof payload.blocks === 'object' ? payload.blocks : {};
          const followsBoth = Array.isArray(follows[winnerUid]) && follows[winnerUid].map(String).includes(targetUid)
            && Array.isArray(follows[targetUid]) && follows[targetUid].map(String).includes(winnerUid);
          const blocked = (from, to) => Array.isArray(blocks[from]) && blocks[from].map(String).includes(to);
          const score = Number(payload.platform.relations[bondKey] && payload.platform.relations[bondKey].score) || 0;
          const rule = RELATION_BOND_RULES[relationType];
          const currentBond = bonds[bondKey] && typeof bonds[bondKey] === 'object' ? bonds[bondKey] : null;
          const hasActiveCp = id => Object.values(bonds).some(item => item && item.status === 'active'
            && item.type === 'cp' && (!item.expiresAt || Number(item.expiresAt) > at)
            && (String(item.requester) === id || String(item.target) === id));
          if (!rule || !followsBoth || blocked(winnerUid, targetUid) || blocked(targetUid, winnerUid)
            || score < rule.minScore) return { ok: false, err: '关系申请条件已变化，请刷新后重试' };
          if (currentBond && currentBond.status === 'active'
            && (!currentBond.expiresAt || Number(currentBond.expiresAt) > at)) {
            return { ok: false, err: '你们已经有确认关系' };
          }
          if (currentBond && currentBond.status === 'pending') return { ok: false, err: '这段关系已经在等待确认' };
          if (relationType === 'cp' && (hasActiveCp(winnerUid) || hasActiveCp(targetUid))) {
            return { ok: false, err: '每人只能有一段CP关系' };
          }
          bond = { key: bondKey, requester: winnerUid, target: targetUid, type: relationType,
            status: 'active', createdAt: at, acceptedAt: at, expiresAt: at + 30 * 86400000 };
          bonds[bondKey] = bond;
        }
        claim.status = 'ACCEPTED';
        claim.acceptedAt = at;
        claim.respondedAt = at;
      } else {
        claim.status = 'DECLINED';
        claim.respondedAt = at;
      }

      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('auction_respond', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(auctionId + ':' + accept + ':' + requestKey, 64)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '关系响应请求冲突，请刷新后重试' };
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'auction_consent', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`auction_respond:${auctionId}:${requestKey}`,
          JSON.stringify({ auctionId, targetPublicId: publicId, decision: accept ? 'accepted' : 'declined', at }), at]);
      if (bond) {
        await client.query(
          `INSERT INTO km_event_outbox
             (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
           VALUES ($1, 'relationship_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
           ON CONFLICT (event_ref) DO NOTHING`,
          [`auction_relationship:${auctionId}:${requestKey}`,
            JSON.stringify({ auctionId, type: relationType, actorPublicId: publicId,
              targetPublicId: text(payload.platform.publicIds && payload.platform.publicIds.byUid
                ? payload.platform.publicIds.byUid[winnerUid] : '', 128), at }), at]);
      }
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, auction: clone(row), bond: clone(bond) };
    });
  }

  async function atomicGuardSet(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const fromUid = text(source.fromUid || source.uid, 128);
    const toUid = text(source.toUid || source.targetUid, 128);
    const fromPublicId = text(source.fromPublicId || source.publicId, 128);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const days = integer(source.days, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!fromUid || !toUid || fromUid === toUid || !requestKey || ![1, 7, 30].includes(days)) {
      return { ok: false, err: 'guard input invalid' };
    }
    const relationKey = pairKey(fromUid, toUid);
    const cost = days * 100;
    return transaction(async client => {
      await ensureUser(client, fromUid, fromPublicId || fromUid);
      await ensureUser(client, toUid, text(source.toPublicId, 128) || toUid);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.guards || typeof platform.guards !== 'object') platform.guards = {};
      const existing = platform.guards[relationKey];
      const idempotencyKey = `guard_set:${relationKey}:${requestKey}`;
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'guard_set' AND actor_user_id = $1 AND request_key = $2`,
        [fromUid, idempotencyKey]);
      const wallet = await lockedWallet(client, fromUid);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, guard: existing ? clone(existing) : null, wallet: walletViewRow(wallet) };
      }
      const currentUntil = existing ? Math.max(0, Number(existing.until) || 0) : 0;
      const guard = existing || (platform.guards[relationKey] = {
        from: fromUid, to: toUid, until: 0,
      });
      if (integer(wallet.diamonds) < cost) return { ok: false, err: '钻石不足' };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('guard_set', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [fromUid, idempotencyKey, hash(relationKey + ':' + days + ':' + currentUntil, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, guard: clone(guard), wallet: walletViewRow(wallet) };
      }
      const nextUntil = Math.max(currentUntil, at) + days * 86400000;
      guard.until = nextUntil;
      const nextWallet = { ...wallet, diamonds: integer(wallet.diamonds) - cost };
      await saveWallet(client, fromUid, nextWallet);
      const reference = `guard:${fromUid}:${toUid}:${requestKey}`;
      await insertLedger(client, fromUid, 'diamonds', -cost, 'guard_purchase', reference,
        { fromUid, toUid, days, until: nextUntil });
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'guard_set', 'pending', $2::jsonb, 0, now(), now())`,
        [`guard_set:${relationKey}:${requestKey}`,
          JSON.stringify({ fromUid, toUid, relationKey, days, cost, until: nextUntil })]);
      return { ok: true, duplicate: false, guard: clone(guard), wallet: walletViewRow(nextWallet), cost, until: nextUntil };
    });
  }

  async function atomicNobleOpen(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const cost = integer(source.cost, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    // 贵族首开价格是服务端配置，不接受客户端传入任意价格。
    if (!uid || !requestKey || cost !== 6000) return { ok: false, err: 'noble input invalid' };
    return transaction(async client => {
      await ensureUser(client, uid, publicId || uid);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.profiles || typeof platform.profiles !== 'object') platform.profiles = {};
      const p = platform.profiles[uid] || (platform.profiles[uid] = {});
      const idempotencyKey = `noble_open:${requestKey}`;
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'noble_open' AND actor_user_id = $1 AND request_key = $2`,
        [uid, idempotencyKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, noble: !!p.noble,
          nobleExp: Math.max(0, integer(p.nobleExp)), signCards: Math.max(0, integer(p.sign && p.sign.cards)),
          wallet: walletViewRow(wallet) };
      }
      if (p.noble) return { ok: false, err: '已经是贵族' };
      if (integer(wallet.diamonds) < cost) return { ok: false, err: '钻石不足，需' + cost };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('noble_open', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(uid + ':' + cost + ':' + at, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, noble: !!p.noble,
          nobleExp: Math.max(0, integer(p.nobleExp)), signCards: Math.max(0, integer(p.sign && p.sign.cards)),
          wallet: walletViewRow(wallet) };
      }
      if (!p.sign || typeof p.sign !== 'object') p.sign = {};
      p.noble = true;
      p.nobleExp = Math.max(integer(p.nobleExp), cost);
      p.sign.cards = Math.min(10, Math.max(0, integer(p.sign.cards)) + 2);
      const nextWallet = { ...wallet, diamonds: integer(wallet.diamonds) - cost };
      await saveWallet(client, uid, nextWallet);
      const reference = `noble:${uid}:${requestKey}`;
      await insertLedger(client, uid, 'diamonds', -cost, 'noble_purchase', reference,
        { cost, nobleExp: p.nobleExp, at });
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'noble_opened', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`noble_open:${uid}:${requestKey}`,
          JSON.stringify({ uid, cost, nobleExp: p.nobleExp, signCards: p.sign.cards, at })]);
      return { ok: true, duplicate: false, noble: true, nobleExp: p.nobleExp,
        signCards: p.sign.cards, wallet: walletViewRow(nextWallet) };
    });
  }

  async function atomicAssetBuy(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const assetId = text(source.assetId, 160);
    const slot = text(source.slot, 32);
    const name = text(source.name, 64);
    const icon = text(source.icon, 32);
    const description = text(source.description, 160);
    const assetSource = text(source.source, 32) || 'shop';
    const price = integer(source.price, -1);
    const activityDay = text(source.activityDay, 16);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !requestKey || !assetId || !name
      || !['frame', 'banner', 'mount', 'aura'].includes(slot) || price < 0 || price > 100000000) {
      return { ok: false, err: 'asset purchase input invalid' };
    }
    const idempotencyKey = `asset_buy:${assetId}:${requestKey}`;
    const reference = `asset:${uid}:${assetId}:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.assetInventories || typeof platform.assetInventories !== 'object') platform.assetInventories = {};
      if (!platform.profiles || typeof platform.profiles !== 'object') platform.profiles = {};
      const inventory = platform.assetInventories[uid]
        || (platform.assetInventories[uid] = { owned: ['frame_basic'], wearing: {} });
      if (!Array.isArray(inventory.owned)) inventory.owned = [];
      if (!inventory.owned.includes('frame_basic')) inventory.owned.unshift('frame_basic');
      if (!inventory.wearing || typeof inventory.wearing !== 'object') inventory.wearing = {};
      for (const currentSlot of ['frame', 'banner', 'mount', 'aura']) {
        if (inventory.wearing[currentSlot] == null) inventory.wearing[currentSlot] = currentSlot === 'frame' ? 'frame_basic' : '';
      }
      const p = platform.profiles[uid] || (platform.profiles[uid] = {});
      const wallet = await lockedWallet(client, uid);
      const alreadyOwned = inventory.owned.includes(assetId);
      if (alreadyOwned) {
        return { ok: true, duplicate: true, asset: { id: assetId, slot, name, icon, price, description, source: assetSource },
          inventory: clone(inventory), wallet: walletViewRow(wallet), profile: {
            vipExp: Math.max(0, integer(p.vipExp)), nobleExp: Math.max(0, integer(p.nobleExp)),
            activity: Math.max(0, integer(p.activity)), activityPoints: Math.max(0, integer(p.activityPoints)),
            gloryExp: Math.max(0, integer(p.gloryExp)), chestTier: Math.max(0, integer(p.chestTier)),
          } };
      }
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'asset_buy' AND actor_user_id = $1 AND request_key = $2`,
        [uid, idempotencyKey]);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, asset: { id: assetId, slot, name, icon, price, description, source: assetSource },
          inventory: clone(inventory), wallet: walletViewRow(wallet), profile: {
            vipExp: Math.max(0, integer(p.vipExp)), nobleExp: Math.max(0, integer(p.nobleExp)),
            activity: Math.max(0, integer(p.activity)), activityPoints: Math.max(0, integer(p.activityPoints)),
            gloryExp: Math.max(0, integer(p.gloryExp)), chestTier: Math.max(0, integer(p.chestTier)),
          } };
      }
      const current = walletViewRow(wallet);
      if (current.diamonds + current.expirable < price) return { ok: false, err: '钻石不足，需' + price + '钻石' };
      const useExpirable = Math.min(current.expirable, price);
      const nextExpirable = current.expirable - useExpirable;
      const nextDiamonds = current.diamonds - (price - useExpirable);
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('asset_buy', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(reference + ':' + price, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, asset: { id: assetId, slot, name, icon, price, description, source: assetSource },
          inventory: clone(inventory), wallet: walletViewRow(wallet), profile: {
            vipExp: Math.max(0, integer(p.vipExp)), nobleExp: Math.max(0, integer(p.nobleExp)),
            activity: Math.max(0, integer(p.activity)), activityPoints: Math.max(0, integer(p.activityPoints)),
            gloryExp: Math.max(0, integer(p.gloryExp)), chestTier: Math.max(0, integer(p.chestTier)),
          } };
      }
      if (price > 0) {
        const nextWallet = { ...wallet, diamonds: nextDiamonds,
          expirable_diamonds: nextExpirable, expire_at: nextExpirable > 0 ? current.expireAt : 0 };
        await saveWallet(client, uid, nextWallet);
        await insertLedger(client, uid, 'wallet', -price, 'asset_purchase', reference,
          { assetId, slot, price, usedExpirable: useExpirable, at });
      }
      p.vipExp = Math.min(999999999999, Math.max(0, integer(p.vipExp)) + price);
      if (p.noble) p.nobleExp = Math.min(999999999999, Math.max(0, integer(p.nobleExp)) + price);
      if (activityDay && p.activityDay !== activityDay) { p.activityDay = activityDay; p.activity = 0; }
      const activity = Math.max(0, Math.min(100, integer(source.activityDelta, 1)));
      p.activity = Math.min(9999, Math.max(0, integer(p.activity)) + activity);
      p.activityPoints = Math.min(999999999, Math.max(0, integer(p.activityPoints)) + activity);
      p.gloryExp = Math.min(999999999999, Math.max(0, integer(p.gloryExp)) + activity);
      const tiers = [20, 50, 100, 200];
      let tier = 0;
      for (let i = 0; i < tiers.length; i++) if (p.activity >= tiers[i]) tier = i + 1;
      p.chestTier = Math.max(0, integer(p.chestTier), tier);
      inventory.owned.push(assetId);
      const nextWallet = { ...wallet, diamonds: nextDiamonds,
        expirable_diamonds: nextExpirable, expire_at: nextExpirable > 0 ? current.expireAt : 0 };
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'asset_bought', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`asset_buy:${uid}:${assetId}:${requestKey}`,
          JSON.stringify({ uid, assetId, slot, price, at })]);
      return { ok: true, duplicate: false,
        asset: { id: assetId, slot, name, icon, price, description, source: assetSource },
        inventory: clone(inventory), wallet: { ...walletViewRow(nextWallet), available: nextDiamonds + nextExpirable },
        profile: { vipExp: p.vipExp, nobleExp: Math.max(0, integer(p.nobleExp)), activity: p.activity,
          activityPoints: p.activityPoints, gloryExp: p.gloryExp, chestTier: p.chestTier } };
    });
  }

  async function atomicExchange(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const diamonds = integer(source.diamonds, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !requestKey || diamonds < 1 || diamonds > 100000) {
      return { ok: false, err: 'exchange input invalid' };
    }
    const idempotencyKey = `exchange:${diamonds}:${requestKey}`;
    const reference = `exchange:${uid}:${diamonds}:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      const platform = payload.platform;
      if (!platform.profiles || typeof platform.profiles !== 'object') platform.profiles = {};
      const p = platform.profiles[uid] || (platform.profiles[uid] = {});
      const wallet = await lockedWallet(client, uid);
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'wallet_exchange' AND actor_user_id = $1 AND request_key = $2`,
        [uid, idempotencyKey]);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, diamonds: Math.max(0, integer(wallet.diamonds)),
          gold: Math.max(0, integer(p.gold)), gained: diamonds * 100, wallet: walletViewRow(wallet) };
      }
      if (integer(wallet.diamonds) < diamonds) return { ok: false, err: '钻石不足' };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('wallet_exchange', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(reference + ':' + at, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, diamonds: Math.max(0, integer(wallet.diamonds)),
          gold: Math.max(0, integer(p.gold)), gained: diamonds * 100, wallet: walletViewRow(wallet) };
      }
      p.gold = Math.min(9007199254740991, Math.max(0, integer(p.gold)) + diamonds * 100);
      const nextWallet = { ...wallet, diamonds: integer(wallet.diamonds) - diamonds };
      await saveWallet(client, uid, nextWallet);
      await insertLedger(client, uid, 'wallet', -diamonds, 'diamond_exchange', reference,
        { diamonds, gained: diamonds * 100, at });
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'wallet_exchanged', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`wallet_exchange:${uid}:${requestKey}`,
          JSON.stringify({ uid, diamonds, gained: diamonds * 100, at })]);
      return { ok: true, duplicate: false, diamonds: nextWallet.diamonds, gold: p.gold,
        gained: diamonds * 100, wallet: walletViewRow(nextWallet) };
    });
  }

  async function atomicProfileUpdate(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.clientOrderId, 96);
    const requested = source.profile && typeof source.profile === 'object' ? source.profile : {};
    const genderCost = integer(source.genderCost, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !requestKey || ![0, 1000].includes(genderCost)) {
      return { ok: false, err: 'profile update input invalid' };
    }
    const allowed = ['name', 'avatar', 'bio', 'tags', 'profileStyle', 'gender', 'birthDate',
      'nameChangedDay', 'avatarChangedDay', 'genderChangeCount', 'updatedAt'];
    const patch = {};
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(requested, key)) patch[key] = clone(requested[key]);
    }
    if (typeof patch.name !== 'string' || !patch.name || patch.name.length > 16
      || typeof patch.gender !== 'string' || (patch.gender && !['male', 'female', 'secret'].includes(patch.gender))
      || typeof patch.birthDate !== 'string' || (patch.birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(patch.birthDate))
      || !Array.isArray(patch.tags) || patch.tags.length > 5
      || typeof patch.profileStyle !== 'string' || !patch.profileStyle) {
      return { ok: false, err: 'profile update fields invalid' };
    }
    const idempotencyKey = `profile_update:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.users || typeof payload.users !== 'object') payload.users = {};
      const user = payload.users[uid] || (payload.users[uid] = {});
      const already = await client.query(
        `SELECT request_key FROM km_idempotency_keys
          WHERE scope = 'profile_update' AND actor_user_id = $1 AND request_key = $2`,
        [uid, idempotencyKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        return { ok: true, duplicate: true, user: clone(user), wallet: walletViewRow(wallet), genderCost };
      }
      const currentGender = String(user.gender || '');
      const nextGender = String(patch.gender || '');
      const currentCount = Math.max(0, integer(user.genderChangeCount));
      const genderChanged = !!currentGender && nextGender !== currentGender;
      const expectedCost = genderChanged && currentCount >= 2 ? 1000 : 0;
      const expectedCount = currentCount + (nextGender && nextGender !== currentGender ? 1 : 0);
      if (expectedCost !== genderCost || integer(patch.genderChangeCount, -1) !== expectedCount) {
        return { ok: false, err: '资料状态已变化，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      if (current.diamonds + current.expirable < genderCost) {
        return { ok: false, err: '钻石不足，需' + genderCost + '钻石' };
      }
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('profile_update', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, idempotencyKey, hash(uid + ':' + requestKey + ':' + genderCost, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, user: clone(user), wallet: walletViewRow(wallet), genderCost };
      }
      const useExpirable = Math.min(current.expirable, genderCost);
      const nextExpirable = current.expirable - useExpirable;
      const nextDiamonds = current.diamonds - (genderCost - useExpirable);
      const nextWallet = { ...wallet, diamonds: nextDiamonds,
        expirable_diamonds: nextExpirable, expire_at: nextExpirable > 0 ? current.expireAt : 0 };
      Object.assign(user, patch);
      await client.query(
        `INSERT INTO km_profiles
           (user_id, display_name, avatar_ref, gender, birth_date_ciphertext,
            birth_date_key_version, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (user_id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           avatar_ref = EXCLUDED.avatar_ref,
           gender = EXCLUDED.gender,
           birth_date_ciphertext = EXCLUDED.birth_date_ciphertext,
           birth_date_key_version = EXCLUDED.birth_date_key_version,
           profile_revision = km_profiles.profile_revision + 1,
           updated_at = now()`,
        [uid, patch.name, patch.avatar || '', patch.gender || '', encryptBirthDate(patch.birthDate, uid), birthDateKeyVersion]);
      await saveWallet(client, uid, nextWallet);
      if (genderCost > 0) {
        await insertLedger(client, uid, 'wallet', -genderCost, 'gender_change', `profile:${uid}:${requestKey}`,
          { genderCost, gender: nextGender, genderChangeCount: expectedCount, at });
      }
      await saveLockedAppProjection(client, payload);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'profile_updated', 'pending', $2::jsonb, 0, now(), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`profile_update:${uid}:${requestKey}`,
          JSON.stringify({ uid, genderChanged, genderCost, genderChangeCount: expectedCount, at })]);
      return { ok: true, duplicate: false, user: clone(user), wallet: walletViewRow(nextWallet), genderCost };
    });
  }

  // 活动任务/抽奖奖励：活动状态、金币/免费券投影、规范化钱包、不可变流水和 outbox 一次提交。
  // activity_engine 先在服务端生成不可伪造的 nextUserActivity；这里再锁定投影并校验旧状态，
  // 防止多连接并发领奖把同一个任务或抽奖次数发放两次。
  async function atomicActivityReward(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const operation = text(source.operation, 16);
    const activityId = text(source.activityId, 128);
    const taskId = text(source.taskId, 128);
    const expectedUser = source.expectedUser && typeof source.expectedUser === 'object' ? source.expectedUser : {};
    const nextUser = source.nextUser && typeof source.nextUser === 'object' ? clone(source.nextUser) : null;
    const reward = source.reward && typeof source.reward === 'object' ? source.reward : {};
    const responseBase = source.response && typeof source.response === 'object' ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const diamonds = integer(reward.diamonds, 0);
    const gold = integer(reward.gold, 0);
    const tickets = integer(reward.tickets, 0);
    if (!uid || !publicId || !requestKey || !['claim', 'draw'].includes(operation)
      || !activityId || !nextUser || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)
      || diamonds < 0 || diamonds > 1000000 || gold < 0 || gold > 100000000
      || tickets < 0 || tickets > 20 || diamonds + gold + tickets <= 0) {
      return { ok: false, err: '活动奖励事务参数无效' };
    }
    const idempotencyKey = `activity_reward:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const defaultActivityUser = () => ({ progress: {}, claims: {}, draws: [], requests: {} });
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.ops || typeof payload.platform.ops !== 'object') payload.platform.ops = {};
      if (!payload.platform.ops.userActivities || typeof payload.platform.ops.userActivities !== 'object') {
        payload.platform.ops.userActivities = {};
      }
      if (!payload.platform.profiles || typeof payload.platform.profiles !== 'object') payload.platform.profiles = {};
      const currentUser = payload.platform.ops.userActivities[uid] || defaultActivityUser();
      const currentProfile = payload.platform.profiles[uid] && typeof payload.platform.profiles[uid] === 'object'
        ? payload.platform.profiles[uid] : (payload.platform.profiles[uid] = {});
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = 'activity_reward' AND actor_user_id = $1 AND request_key = $2
          FOR UPDATE`, [uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          wallet: walletViewRow(wallet), gold: Math.max(0, integer(currentProfile.gold)) };
      }
      if (digest(currentUser) !== digest(expectedUser)) {
        return { ok: false, err: '活动状态已变化，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextExpireAt = diamonds > 0
        ? (current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000)
        : current.expireAt;
      const nextWallet = {
        ...wallet,
        diamonds: current.diamonds,
        expirable_diamonds: current.expirable + diamonds,
        free_gift_tickets: Math.min(20, current.freeGiftTickets + tickets),
        expire_at: nextExpireAt,
      };
      const goldBalance = Math.min(999999999, Math.max(0, integer(currentProfile.gold)) + gold);
      const granted = {
        ok: true, diamonds, gold, tickets, goldBalance,
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + diamonds },
      };
      const responsePayload = { ...responseBase, granted };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ('activity_reward', $1, $2, $3, $4::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(uid + ':' + requestKey + ':' + operation, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '活动奖励幂等状态冲突，请刷新后重试' };
      }
      if (!nextUser.requests || typeof nextUser.requests !== 'object') nextUser.requests = {};
      nextUser.requests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(nextUser.requests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete nextUser.requests[key]);
      payload.platform.ops.userActivities[uid] = nextUser;
      currentProfile.gold = goldBalance;
      currentProfile.freeGiftTickets = granted.tickets
        ? Math.min(20, current.freeGiftTickets + tickets) : current.freeGiftTickets;
      await saveWallet(client, uid, nextWallet);
      const txId = 'tx_' + hash(idempotencyKey);
      const ledgerRows = [];
      if (diamonds > 0) ledgerRows.push(['expirable', diamonds]);
      if (gold > 0) ledgerRows.push(['gold', gold]);
      if (tickets > 0) ledgerRows.push(['free_gift_ticket', tickets]);
      for (const [bucket, delta] of ledgerRows) {
        const reference = `${idempotencyKey}:${bucket}`;
        await client.query(
          `INSERT INTO km_wallet_transactions
             (tx_id, idempotency_key, kind, source, status, occurred_at)
           VALUES ($1, $2, 'activity_reward', 'activity_engine', 'posted', to_timestamp($3 / 1000.0))
           ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
        await client.query(
          `INSERT INTO km_wallet_entries
             (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, to_timestamp($8 / 1000.0))
           ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
          ['wl_' + hash(reference), txId, uid, bucket, delta, reference,
            JSON.stringify({ activityId, taskId, operation, requestKey }), at]);
      }
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'activity_rewarded', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`activity_reward:${uid}:${requestKey}`,
          JSON.stringify({ uid, publicId, activityId, taskId, operation, requestKey, reward: { diamonds, gold, tickets } }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, wallet: granted.wallet, gold: goldBalance };
    });
  }

  /**
   * 每日奖励的应用级原子流程：档案、限时钻、流水、幂等和 outbox 一次提交。
   * 平台层只提交服务端生成的 nextProfile 和奖励额度，客户端不能决定数值。
   */
  // 签到、补签、每日任务和签到宝箱：档案状态、限时钻、流水、幂等和 outbox 一次提交。
  // 平台层先根据服务端当前投影生成 nextProfile；事务在锁内校验 expectedProfile，
  // 防止并发请求重复领奖或覆盖另一条已经提交的状态。
  async function atomicDailyReward(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const operation = text(source.operation, 24);
    const expectedProfile = source.expectedProfile && typeof source.expectedProfile === 'object'
      ? source.expectedProfile : {};
    const nextProfile = source.nextProfile && typeof source.nextProfile === 'object'
      ? clone(source.nextProfile) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const reward = source.reward && typeof source.reward === 'object' ? source.reward : {};
    const diamonds = integer(reward.diamonds, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !requestKey || !nextProfile
      || !['sign', 'mission', 'chest', 'companion', 'resign'].includes(operation)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)
      || (operation === 'resign' ? diamonds !== 0 : diamonds <= 0) || diamonds > 1000000) {
      return { ok: false, err: '每日奖励事务参数无效' };
    }
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const scope = operation === 'companion' ? 'companion_reward'
      : operation === 'resign' ? 'sign_resign' : 'daily_reward';
    const idempotencyKey = `${scope}:${operation}:${requestKey}`;
    const eventType = operation === 'companion' ? 'companion_rewarded'
      : operation === 'resign' ? 'sign_resigned' : 'daily_rewarded';
    const eventRef = `${scope}:${uid}:${requestKey}`;
    const metadata = source.metadata && typeof source.metadata === 'object' ? clone(source.metadata) : {};
    const familyId = text(source.familyId, 128);
    const expectedFamilyState = source.expectedFamilyState && typeof source.expectedFamilyState === 'object'
      ? source.expectedFamilyState : null;
    const nextFamilyState = source.nextFamilyState && typeof source.nextFamilyState === 'object'
      ? clone(source.nextFamilyState) : null;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
      if (!payload.platform.profiles || typeof payload.platform.profiles !== 'object') {
        payload.platform.profiles = {};
      }
      if (familyId) {
        if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') {
          payload.platform.familyTasks = {};
        }
        if (!nextFamilyState || !expectedFamilyState) {
          return { ok: false, err: '联盟任务状态缺失，请刷新后重试' };
        }
      }
      const currentProfile = payload.platform.profiles[uid]
        && typeof payload.platform.profiles[uid] === 'object'
        ? payload.platform.profiles[uid] : (payload.platform.profiles[uid] = {});
      const currentFamilyState = familyId ? (payload.platform.familyTasks[familyId] || {}) : null;
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = '${scope}' AND actor_user_id = $1 AND request_key = $2
          FOR UPDATE`, [uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          profile: clone(currentProfile), familyState: familyId ? clone(currentFamilyState) : null,
          wallet: walletViewRow(wallet) };
      }
      if (digest(currentProfile) !== digest(expectedProfile)) {
        return { ok: false, err: '每日奖励状态已变化，请刷新后重试' };
      }
      if (familyId && digest(currentFamilyState) !== digest(expectedFamilyState)) {
        return { ok: false, err: '联盟任务状态已变化，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextExpireAt = diamonds > 0
        ? (current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000)
        : current.expireAt;
      const nextWallet = {
        ...wallet,
        diamonds: current.diamonds,
        expirable_diamonds: current.expirable + diamonds,
        expire_at: nextExpireAt,
      };
      const granted = {
        ok: true, diamonds,
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + diamonds },
      };
      const responsePayload = { ...responseBase, granted };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ('${scope}', $1, $2, $3, $4::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '每日奖励幂等状态冲突，请刷新后重试' };
      }
      if (!nextProfile.dailyRewardRequests || typeof nextProfile.dailyRewardRequests !== 'object') {
        nextProfile.dailyRewardRequests = {};
      }
      nextProfile.dailyRewardRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(nextProfile.dailyRewardRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete nextProfile.dailyRewardRequests[key]);
      payload.platform.profiles[uid] = nextProfile;
      if (familyId) payload.platform.familyTasks[familyId] = nextFamilyState;
      if (diamonds > 0) {
        await saveWallet(client, uid, nextWallet);
        const txId = 'tx_' + hash(idempotencyKey);
        const reference = `${idempotencyKey}:expirable`;
        await client.query(
          `INSERT INTO km_wallet_transactions
             (tx_id, idempotency_key, kind, source, status, occurred_at)
           VALUES ($1, $2, '${operation === 'companion' ? 'companion_reward' : 'daily_reward'}', 'platform', 'posted', to_timestamp($3 / 1000.0))
           ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
        await client.query(
          `INSERT INTO km_wallet_entries
             (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
           VALUES ($1, $2, $3, 'expirable', $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))
           ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
          ['wl_' + hash(reference), txId, uid, diamonds, reference,
            JSON.stringify({ operation, requestKey, at, ...metadata }), at]);
      }
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, '${eventType}', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [eventRef,
          JSON.stringify({ uid, publicId, operation, requestKey, diamonds, ...metadata }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        profile: clone(nextProfile), familyState: familyId ? clone(nextFamilyState) : null,
        wallet: granted.wallet };
    });
  }

  async function atomicCompanionReward(input = {}) {
    return atomicDailyReward({ ...input, operation: 'companion' });
  }

  // 房间点赞：点赞冷却、房间经验/等级、宝箱参与进度、幂等和 outbox 一次提交。
  // 远端模式不再先改本机 roomStats，再把点赞任务异步补到数据库。
  async function atomicRoomLike(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const roomId = text(source.roomId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedRoom = source.expectedRoom && typeof source.expectedRoom === 'object'
      ? source.expectedRoom : null;
    const nextRoom = source.nextRoom && typeof source.nextRoom === 'object'
      ? clone(source.nextRoom) : null;
    const expectedRoomLevel = source.expectedRoomLevel && typeof source.expectedRoomLevel === 'object'
      ? source.expectedRoomLevel : null;
    const nextRoomLevel = source.nextRoomLevel && typeof source.nextRoomLevel === 'object'
      ? clone(source.nextRoomLevel) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !roomId || !requestKey || !expectedRoom || !nextRoom
      || !expectedRoomLevel || !nextRoomLevel
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '房间点赞事务参数无效' };
    }
    const scope = 'room_like';
    const idempotencyKey = `${scope}:${roomId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const stripReplay = value => {
      const out = clone(value) || {};
      delete out.rewardRequests;
      return out;
    };
    const roomView = level => ({ exp: integer(level.exp), level: integer(level.level),
      next: integer(level.level) >= ROOM_LEVELS.length - 1 ? null : ROOM_LEVELS[integer(level.level) + 1] });
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.roomStats || typeof payload.platform.roomStats !== 'object') {
        payload.platform.roomStats = {};
      }
      if (!payload.platform.roomLevels || typeof payload.platform.roomLevels !== 'object') {
        payload.platform.roomLevels = {};
      }
      const currentRoom = payload.platform.roomStats[roomId]
        && typeof payload.platform.roomStats[roomId] === 'object'
        ? payload.platform.roomStats[roomId] : (payload.platform.roomStats[roomId] = {});
      const currentRoomLevel = payload.platform.roomLevels[roomId]
        && typeof payload.platform.roomLevels[roomId] === 'object'
        ? payload.platform.roomLevels[roomId] : (payload.platform.roomLevels[roomId] = { exp: 0, level: 0 });
      if (!currentRoom.users || typeof currentRoom.users !== 'object') currentRoom.users = {};
      if (!currentRoom.likeCounts || typeof currentRoom.likeCounts !== 'object') currentRoom.likeCounts = {};
      if (!currentRoom.rewardRequests || typeof currentRoom.rewardRequests !== 'object') currentRoom.rewardRequests = {};
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          roomStats: clone(currentRoom), roomLevel: clone(currentRoomLevel) };
      }
      if (digest(currentRoom) !== digest(expectedRoom)
        || digest(currentRoomLevel) !== digest(expectedRoomLevel)) {
        return { ok: false, err: '房间点赞状态已变化，请刷新后重试' };
      }
      const last = integer(currentRoom.users[uid]);
      if (last > 0 && at - last < 5 * 60 * 1000) return { ok: false, err: '点赞太快了', cooldownMs: 5 * 60 * 1000 };

      const calculatedRoom = clone(currentRoom);
      calculatedRoom.users[uid] = at;
      calculatedRoom.likes = Math.min(999999999, integer(calculatedRoom.likes) + 1);
      calculatedRoom.likeCounts[uid] = Math.min(999999999, integer(calculatedRoom.likeCounts[uid]) + 1);
      const chest = calculatedRoom.likeChest;
      if (chest && Number(chest.expiresAt) > at && chest.state === 'active') {
        if (!chest.participants || typeof chest.participants !== 'object') chest.participants = {};
        chest.progress = Math.min(integer(chest.target), integer(chest.progress) + 1);
        chest.participants[uid] = integer(chest.participants[uid]) + 1;
        if (chest.progress >= integer(chest.target)) {
          chest.state = 'ready';
          const count = Math.max(1, Object.keys(chest.participants).length);
          chest.perUser = Math.max(1, Math.floor(integer(chest.rewardTotal) / count));
        }
      }
      const calculatedLevel = clone(currentRoomLevel);
      const beforeLevel = integer(calculatedLevel.level);
      calculatedLevel.exp = Math.min(999999999999, integer(calculatedLevel.exp) + 1);
      calculatedLevel.level = roomLevelFor(calculatedLevel.exp);
      if (digest(stripReplay(nextRoom)) !== digest(stripReplay(calculatedRoom))
        || digest(nextRoomLevel) !== digest(calculatedLevel)) {
        return { ok: false, err: '房间点赞计划已失效，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true, roomId,
        likes: calculatedRoom.likes, room: roomView(calculatedLevel),
        levelUp: calculatedLevel.level > beforeLevel, requestId: requestKey };
      const replayKey = `room_like:${requestKey}`;
      if (!nextRoom.rewardRequests || digest(nextRoom.rewardRequests[replayKey]) !== digest(responsePayload)) {
        return { ok: false, err: '房间点赞回放计划已失效，请刷新后重试' };
      }
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '房间点赞幂等状态冲突，请稍后重试' };
      payload.platform.roomStats[roomId] = nextRoom;
      payload.platform.roomLevels[roomId] = nextRoomLevel;
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'room_liked', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`room_like:${roomId}:${requestKey}`, JSON.stringify({ publicId, roomId, requestKey, likes: calculatedRoom.likes }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        roomStats: clone(nextRoom), roomLevel: clone(nextRoomLevel) };
    });
  }

  // 粉丝团加入/签到：团员状态、签到积分、活跃度、幂等和 outbox 一次提交。
  // 粉丝积分会影响团榜与用户成长，不能在远端模式下先改本机 JSON。
  async function atomicFanAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const roomId = text(source.roomId, 128);
    const action = text(source.action, 16);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const day = text(source.day, 16);
    const activityDay = text(source.activityDay || day, 16);
    const expectedFan = Object.prototype.hasOwnProperty.call(source, 'expectedFan')
      && source.expectedFan && typeof source.expectedFan === 'object' ? source.expectedFan : null;
    const nextFan = source.nextFan && typeof source.nextFan === 'object' ? clone(source.nextFan) : null;
    const expectedProfile = source.expectedProfile && typeof source.expectedProfile === 'object'
      ? source.expectedProfile : null;
    const nextProfile = source.nextProfile && typeof source.nextProfile === 'object'
      ? clone(source.nextProfile) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !roomId || !requestKey || !['join', 'sign'].includes(action)
      || !nextFan || (action === 'sign' && (!expectedProfile || !nextProfile))
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)
      || !/^\d{4}-\d{2}-\d{2}$/.test(day)
      || !/^\d{4}-\d{2}-\d{2}$/.test(activityDay)) {
      return { ok: false, err: '粉丝团事务参数无效' };
    }
    const scope = 'fan_action';
    const idempotencyKey = `${scope}:${roomId}:${action}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const normalizeFan = value => {
      if (!value || typeof value !== 'object') return null;
      return {
        points: Math.max(0, integer(value.points, 0)),
        label: text(value.label, 32),
        joinedAt: Math.max(0, Number(value.joinedAt) || 0),
        signed: text(value.signed, 16),
      };
    };
    const activityNext = current => {
      const out = clone(current) || {};
      if (String(out.activityDay || '') !== activityDay) {
        out.activityDay = activityDay;
        out.activity = 0;
      }
      const delta = 2;
      out.activity = Math.min(9999, (Number(out.activity) || 0) + delta);
      out.activityPoints = Math.min(999999999, (Number(out.activityPoints) || 0) + delta);
      out.gloryExp = Math.min(999999999999, (Number(out.gloryExp) || 0) + delta);
      const chestTiers = [20, 50, 100, 200];
      let tier = 0;
      for (let index = 0; index < chestTiers.length; index++) {
        if (Number(out.activity) >= chestTiers[index]) tier = index + 1;
      }
      out.chestTier = Math.max(Number(out.chestTier) || 0, tier);
      return out;
    };
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      if (!payload.platform.fans || typeof payload.platform.fans !== 'object') payload.platform.fans = {};
      if (!payload.platform.profiles || typeof payload.platform.profiles !== 'object') payload.platform.profiles = {};
      if (!payload.platform.fanActionRequests || typeof payload.platform.fanActionRequests !== 'object') {
        payload.platform.fanActionRequests = {};
      }
      const roomFans = payload.platform.fans[roomId] && typeof payload.platform.fans[roomId] === 'object'
        ? payload.platform.fans[roomId] : (payload.platform.fans[roomId] = {});
      const currentFan = roomFans[uid] && typeof roomFans[uid] === 'object' ? roomFans[uid] : null;
      const currentProfile = payload.platform.profiles[uid] && typeof payload.platform.profiles[uid] === 'object'
        ? payload.platform.profiles[uid] : (payload.platform.profiles[uid] = {});
      const knownActor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const actorProfile = currentProfile;
      const actorProfilePublicId = actorProfile && typeof actorProfile === 'object'
        ? text(actorProfile.publicId, 128) : '';
      if ((knownActor && knownActor !== publicId) || (actorProfilePublicId && actorProfilePublicId !== publicId)) {
        return { ok: false, err: '粉丝团身份映射已变化，请刷新后重试' };
      }
      await ensureUser(client, uid, publicId);
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          fan: clone(currentFan), profile: action === 'sign' ? clone(currentProfile) : null };
      }
      if (digest(currentFan ? normalizeFan(currentFan) : null) !== digest(expectedFan ? normalizeFan(expectedFan) : null)) {
        return { ok: false, err: '粉丝团状态已变化，请刷新后重试' };
      }
      let calculatedFan;
      let calculatedProfile = null;
      if (action === 'join') {
        calculatedFan = currentFan ? normalizeFan(currentFan) : normalizeFan(nextFan);
        if (!calculatedFan || calculatedFan.points < 0 || !calculatedFan.joinedAt) {
          return { ok: false, err: '加入粉丝团计划无效，请刷新后重试' };
        }
        if (digest(calculatedFan) !== digest(normalizeFan(nextFan))) {
          return { ok: false, err: '加入粉丝团计划已失效，请刷新后重试' };
        }
      } else {
        if (!currentFan) return { ok: false, err: '还未加入粉丝团' };
        if (normalizeFan(currentFan).signed === day) return { ok: false, err: '今天已签到' };
        if (digest(currentProfile) !== digest(expectedProfile)) {
          return { ok: false, err: '用户成长状态已变化，请刷新后重试' };
        }
        calculatedFan = normalizeFan(currentFan);
        calculatedFan.points = Math.min(999999999, calculatedFan.points + 10);
        calculatedFan.signed = day;
        calculatedProfile = activityNext(currentProfile);
        if (digest(calculatedFan) !== digest(normalizeFan(nextFan))
          || digest(calculatedProfile) !== digest(nextProfile)) {
          return { ok: false, err: '粉丝签到计划已失效，请刷新后重试' };
        }
      }
      const responsePayload = { ...responseBase, ok: true,
        points: calculatedFan.points, label: calculatedFan.label, requestId: requestKey };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '粉丝团请求幂等状态冲突，请稍后重试' };
      roomFans[uid] = clone(calculatedFan);
      payload.platform.fanActionRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.fanActionRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.fanActionRequests[key]);
      if (action === 'sign') payload.platform.profiles[uid] = clone(calculatedProfile);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'fan_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`fan:${action}:${roomId}:${uid}:${requestKey}`,
          JSON.stringify({ action, publicId, roomId, requestKey, points: calculatedFan.points }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        fan: clone(calculatedFan), profile: action === 'sign' ? clone(calculatedProfile) : null };
    });
  }

  // 关注/取关/拉黑/解除拉黑：关系投影、幂等、公开身份和 outbox 一次提交。
  // block 会同时撤销双方关注，避免“已拉黑但仍是好友”的半状态。
  async function atomicSocialRelationAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const targetUid = text(source.targetUid, 128);
    const targetPublicId = text(source.targetPublicId, 128);
    const action = text(source.action, 16);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedRelation = source.expectedRelation && typeof source.expectedRelation === 'object'
      ? source.expectedRelation : null;
    const nextRelation = source.nextRelation && typeof source.nextRelation === 'object'
      ? clone(source.nextRelation) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !targetUid || !targetPublicId || uid === targetUid
      || !['follow', 'unfollow', 'block', 'unblock'].includes(action)
      || !requestKey || !expectedRelation || !nextRelation
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '社交关系事务参数无效' };
    }
    const scope = 'social_relation';
    const idempotencyKey = `${scope}:${uid}:${targetUid}:${action}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const list = value => [...new Set(Array.isArray(value) ? value.map(x => String(x)).filter(Boolean) : [])];
    const relationView = (follows, blocks) => ({
      actorFollowing: list(follows[uid]),
      targetFollowing: list(follows[targetUid]),
      actorBlocks: list(blocks[uid]),
      targetBlocks: list(blocks[targetUid]),
    });
    const remove = (items, value) => list(items).filter(x => x !== String(value));
    const add = (items, value) => list(items).includes(String(value))
      ? list(items) : [...list(items), String(value)];
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      if (!payload.follows || typeof payload.follows !== 'object') payload.follows = {};
      if (!payload.blocks || typeof payload.blocks !== 'object') payload.blocks = {};
      if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
      const knownActor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const knownTarget = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[targetUid], 128) : '';
      const actorUser = payload.users && payload.users[uid];
      const targetUser = payload.users && payload.users[targetUid];
      const actorStoredId = actorUser && typeof actorUser === 'object' ? text(actorUser.publicId, 128) : '';
      const targetStoredId = targetUser && typeof targetUser === 'object' ? text(targetUser.publicId, 128) : '';
      if ((knownActor && knownActor !== publicId) || (actorStoredId && actorStoredId !== publicId)
        || (knownTarget && knownTarget !== targetPublicId) || (targetStoredId && targetStoredId !== targetPublicId)) {
        return { ok: false, err: '社交关系身份映射已变化，请刷新后重试' };
      }
      // 先完成公开身份校验，再写入用户行；伪造公开号不能留下 upsert 副作用。
      await ensureUser(client, uid, publicId);
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        const current = relationView(payload.follows, payload.blocks);
        return { ok: true, duplicate: true, responsePayload: clone(stored), relation: current };
      }
      const current = relationView(payload.follows, payload.blocks);
      if (digest(current) !== digest(expectedRelation)) {
        return { ok: false, err: '社交关系状态已变化，请刷新后重试' };
      }
      if (action === 'follow' && (current.actorBlocks.includes(targetUid) || current.targetBlocks.includes(uid))) {
        return { ok: false, err: '该用户暂时不可操作' };
      }
      const calculated = clone(current);
      if (action === 'follow') calculated.actorFollowing = add(calculated.actorFollowing, targetUid);
      if (action === 'unfollow') calculated.actorFollowing = remove(calculated.actorFollowing, targetUid);
      if (action === 'block') {
        calculated.actorBlocks = add(calculated.actorBlocks, targetUid);
        calculated.actorFollowing = remove(calculated.actorFollowing, targetUid);
        calculated.targetFollowing = remove(calculated.targetFollowing, uid);
      }
      if (action === 'unblock') calculated.actorBlocks = remove(calculated.actorBlocks, targetUid);
      if (digest(calculated) !== digest(nextRelation)) {
        return { ok: false, err: '社交关系操作计划已失效，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true, action, targetPublicId,
        following: calculated.actorFollowing.includes(targetUid), blocked: calculated.actorBlocks.includes(targetUid),
        requestId: requestKey };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '社交关系请求幂等状态冲突，请稍后重试' };
      payload.follows[uid] = calculated.actorFollowing;
      payload.follows[targetUid] = calculated.targetFollowing;
      payload.blocks[uid] = calculated.actorBlocks;
      payload.blocks[targetUid] = calculated.targetBlocks;
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'social_relation_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`social_relation:${action}:${uid}:${targetUid}:${requestKey}`,
          JSON.stringify({ action, publicId, targetPublicId, requestKey }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, relation: calculated };
    });
  }

  // 朋友圈发布/点赞/评论：动态投影、幂等和公开身份 outbox 一次提交。
  // 客户端只提交意图；作者、时间、点赞集合和评论发送者由服务端计划并复核。
  async function atomicMomentAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const action = text(source.action, 16);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const momentId = text(source.momentId || (source.nextMoment && source.nextMoment.id), 128);
    const ownerPublicId = text(source.ownerPublicId || publicId, 128);
    const serverName = text(source.serverName || source.name, 16) || '玩家';
    const commentText = text(source.text, 200);
    const expectedMoment = Object.prototype.hasOwnProperty.call(source, 'expectedMoment')
      && source.expectedMoment && typeof source.expectedMoment === 'object' ? source.expectedMoment : null;
    const nextMoment = source.nextMoment && typeof source.nextMoment === 'object' ? clone(source.nextMoment) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !requestKey || !['post', 'like', 'comment'].includes(action)
      || !nextMoment || !/^[A-Za-z0-9:_-]{1,128}$/.test(momentId)
      || (action !== 'post' && !expectedMoment)
      || (action === 'comment' && !commentText)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '动态事务参数无效' };
    }
    const scope = 'moment_action';
    const idempotencyKey = `${scope}:${momentId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const list = value => [...new Set(Array.isArray(value) ? value.map(x => String(x)).filter(Boolean) : [])];
    const normalizeMoment = value => {
      if (!value || typeof value !== 'object') return null;
      const comments = Array.isArray(value.comments) ? value.comments.slice(0, 200).map(item => ({
        from: text(item && item.from, 128), name: text(item && item.name, 16) || '玩家',
        text: text(item && item.text, 200), time: Math.max(0, Number(item && item.time) || 0),
      })) : [];
      return {
        id: text(value.id, 128), from: text(value.from, 128), name: text(value.name, 16) || '玩家',
        text: text(value.text, 500), time: Math.max(0, Number(value.time) || 0), likes: list(value.likes),
        comments, moderation: value.moderation && typeof value.moderation === 'object' ? clone(value.moderation) : null,
      };
    };
    const add = (items, value) => list(items).includes(String(value)) ? list(items) : [...list(items), String(value)];
    const remove = (items, value) => list(items).filter(x => x !== String(value));
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      if (!Array.isArray(payload.moments)) payload.moments = [];
      if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
      if (!payload.platform.momentActionRequests || typeof payload.platform.momentActionRequests !== 'object') {
        payload.platform.momentActionRequests = {};
      }
      const knownActor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const actorUser = payload.users && payload.users[uid];
      const actorStoredId = actorUser && typeof actorUser === 'object' ? text(actorUser.publicId, 128) : '';
      if ((knownActor && knownActor !== publicId) || (actorStoredId && actorStoredId !== publicId)) {
        return { ok: false, err: '动态身份映射已变化，请刷新后重试' };
      }
      await ensureUser(client, uid, publicId);
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      const currentIndex = payload.moments.findIndex(item => String(item && item.id || '') === momentId);
      const currentMoment = currentIndex >= 0 ? normalizeMoment(payload.moments[currentIndex]) : null;
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), moment: currentMoment };
      }
      if (action === 'post' && currentMoment) return { ok: false, err: '动态编号冲突，请重新发布' };
      if (action !== 'post' && !currentMoment) return { ok: false, err: '动态不存在' };
      if (digest(currentMoment) !== digest(expectedMoment)) {
        return { ok: false, err: '动态状态已变化，请刷新后重试' };
      }
      let calculated;
      if (action === 'post') {
        calculated = normalizeMoment(nextMoment);
        if (!calculated || calculated.id !== momentId || calculated.from !== uid || calculated.name !== serverName
          || !calculated.text || calculated.likes.length || calculated.comments.length || calculated.time !== at) {
          return { ok: false, err: '动态发布计划已失效，请刷新后重试' };
        }
      } else if (action === 'like') {
        calculated = clone(currentMoment);
        calculated.likes = currentMoment.likes.includes(uid)
          ? remove(currentMoment.likes, uid) : add(currentMoment.likes, uid);
      } else {
        calculated = clone(currentMoment);
        calculated.comments.push({ from: uid, name: serverName, text: commentText, time: at });
        calculated.comments = calculated.comments.slice(-200);
      }
      if (digest(calculated) !== digest(normalizeMoment(nextMoment))) {
        return { ok: false, err: '动态操作计划已失效，请刷新后重试' };
      }
      const ownerUid = calculated.from;
      const knownOwner = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[ownerUid], 128) : '';
      if (knownOwner && ownerPublicId && knownOwner !== ownerPublicId) {
        return { ok: false, err: '动态作者身份映射已变化，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true, action, momentId, requestId: requestKey,
        likes: calculated.likes.length, liked: calculated.likes.includes(uid), comments: calculated.comments.length };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '动态请求幂等状态冲突，请稍后重试' };
      if (action === 'post') payload.moments.push(calculated);
      else payload.moments[currentIndex] = calculated;
      payload.platform.momentActionRequests[requestKey] = clone(responsePayload);
      const keys = Object.keys(payload.platform.momentActionRequests);
      if (keys.length > 200) keys.slice(0, keys.length - 200)
        .forEach(key => delete payload.platform.momentActionRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'moment_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`moment:${action}:${momentId}:${requestKey}`,
          JSON.stringify({ action, publicId, ownerPublicId: knownOwner || ownerPublicId, momentId, requestKey }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, moment: clone(calculated) };
    });
  }

  // 用户举报/动态举报：举报记录、幂等键和审核 outbox 一次提交。
  // targetRef 只保存在服务端投影，客户端和跨服务事件只接收公开身份。
  async function atomicReportCreate(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const targetRef = text(source.targetRef, 160);
    const targetPublicId = text(source.targetPublicId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const reason = text(source.reason || '其他', 80) || '其他';
    const context = text(source.context, 120);
    const roomId = text(source.roomId, 64);
    const orgId = text(source.orgId || 'kaimaila', 64) || 'kaimaila';
    const category = text(source.category, 64);
    const reportSource = text(source.source || 'user_report', 64);
    const risk = text(source.risk || 'review', 32) || 'review';
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const targetNeedsPublicId = !['platform', 'moment'].includes(targetRef)
      && !targetRef.startsWith('room:') && !targetRef.startsWith('family:');
    if (!uid || !publicId || !targetRef || (targetNeedsPublicId && !targetPublicId) || !requestKey
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '举报事务参数无效' };
    }
    const scope = 'report_create';
    const reportId = 'r_' + hash(uid + ':' + requestKey, 40);
    return transaction(async client => {
      const payload = await lockedAppProjection(client);
      if (!Array.isArray(payload.reports)) payload.reports = [];
      if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
      const byUid = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? payload.platform.publicIds.byUid : {};
      const knownActor = text(byUid[uid], 128);
      const actorUser = payload.users && payload.users[uid];
      const actorStoredId = actorUser && typeof actorUser === 'object' ? text(actorUser.publicId, 128) : '';
      if ((knownActor && knownActor !== publicId) || (actorStoredId && actorStoredId !== publicId)) {
        return { ok: false, err: '举报人身份映射已变化，请刷新后重试' };
      }
      // 动态举报还要在服务端核对动态作者公开身份，不能信任客户端提交的作者字段。
      if (targetRef.startsWith('moment:')) {
        const momentId = targetRef.slice('moment:'.length);
        const moment = Array.isArray(payload.moments)
          ? payload.moments.find(item => String(item && item.id || '') === momentId) : null;
        if (!moment) return { ok: false, err: '动态不存在' };
        const ownerUid = text(moment.from, 128);
        const knownOwner = text(byUid[ownerUid], 128);
        if (knownOwner && knownOwner !== targetPublicId) {
          return { ok: false, err: '动态作者身份映射已变化，请刷新后重试' };
        }
      } else {
        const knownTarget = text(byUid[targetRef], 128);
        const targetUser = payload.users && payload.users[targetRef];
        const targetStoredId = targetUser && typeof targetUser === 'object' ? text(targetUser.publicId, 128) : '';
        const syntheticBot = targetRef.startsWith('bot_') && targetPublicId === targetRef;
        if ((knownTarget && knownTarget !== targetPublicId) || (targetStoredId && targetStoredId !== targetPublicId)
          || (targetNeedsPublicId && !knownTarget && !targetStoredId && !syntheticBot)) {
          return { ok: false, err: '举报对象身份映射已变化，请刷新后重试' };
        }
      }
      // 公开身份校验必须先于用户 upsert，伪造公开号不能留下新用户副作用。
      await ensureUser(client, uid, publicId);
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        const existing = payload.reports.find(item => item && String(item.reportId || '') === reportId);
        return { ok: true, duplicate: true, responsePayload: clone(stored), report: existing ? clone(existing) : null };
      }
      const report = {
        reportId, from: uid, to: targetRef, reason, context, at, status: 'open', orgId, roomId,
        category, source: reportSource, risk, requestId: requestKey,
        assignedTo: '', reviewedAt: 0, reviewedBy: '', decision: '', action: '', note: '',
      };
      const responsePayload = { ...responseBase, ok: true, reportId, targetPublicId,
        requestId: requestKey };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + requestKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '举报请求幂等状态冲突，请稍后重试' };
      payload.reports.push(report);
      if (payload.reports.length > 2000) payload.reports.splice(0, payload.reports.length - 2000);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'report_created', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`report:${reportId}`, JSON.stringify({ publicId, targetPublicId, reportId, requestKey, category, risk }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, report: clone(report) };
    });
  }

  // 点赞宝箱领取：房间宝箱状态、限时钻、幂等、流水和 outbox 一次提交。
  async function atomicRoomLikeChestClaim(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const roomId = text(source.roomId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedChest = source.expectedChest && typeof source.expectedChest === 'object'
      ? source.expectedChest : null;
    const nextChest = source.nextChest && typeof source.nextChest === 'object'
      ? clone(source.nextChest) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const amount = integer(source.amount, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !roomId || !requestKey || !expectedChest || !nextChest
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey) || amount <= 0 || amount > 1000000) {
      return { ok: false, err: '点赞宝箱事务参数无效' };
    }
    const scope = 'room_like_chest_claim';
    const idempotencyKey = `${scope}:${roomId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.roomStats || typeof payload.platform.roomStats !== 'object') {
        payload.platform.roomStats = {};
      }
      const room = payload.platform.roomStats[roomId]
        && typeof payload.platform.roomStats[roomId] === 'object'
        ? payload.platform.roomStats[roomId] : (payload.platform.roomStats[roomId] = {});
      const currentChest = room.likeChest && typeof room.likeChest === 'object' ? room.likeChest : null;
      if (!room.rewardRequests || typeof room.rewardRequests !== 'object') room.rewardRequests = {};
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = '${scope}' AND actor_user_id = $1 AND request_key = $2
          FOR UPDATE`, [uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          roomChest: clone(currentChest), wallet: walletViewRow(wallet) };
      }
      if (digest(currentChest) !== digest(expectedChest)) {
        return { ok: false, err: '点赞宝箱状态已变化，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextExpireAt = current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000;
      const nextWallet = { ...wallet, diamonds: current.diamonds,
        expirable_diamonds: current.expirable + amount, expire_at: nextExpireAt };
      const granted = { ok: true, amount,
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + amount } };
      const responsePayload = { ...responseBase, granted };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ('${scope}', $1, $2, $3, $4::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '点赞宝箱幂等状态冲突，请刷新后重试' };
      }
      room.likeChest = nextChest;
      room.rewardRequests[requestKey] = clone(responsePayload);
      const keys = Object.keys(room.rewardRequests);
      if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(key => delete room.rewardRequests[key]);
      await saveWallet(client, uid, nextWallet);
      const txId = 'tx_' + hash(idempotencyKey);
      const reference = `${idempotencyKey}:expirable`;
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'room_like_chest', 'room_economy', 'posted', to_timestamp($3 / 1000.0))
         ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'expirable', $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))
         ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
        ['wl_' + hash(reference), txId, uid, amount, reference,
          JSON.stringify({ roomId, requestKey, amount, at }), at]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'room_like_chest_claimed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`room_like_chest:${roomId}:${requestKey}`,
          JSON.stringify({ uid, publicId, roomId, requestKey, amount }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        roomChest: clone(nextChest), wallet: granted.wallet };
    });
  }

  // 火箭红包领取：红包状态、限时钻、幂等、流水和 outbox 一次提交。
  async function atomicRedPacketOpen(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const roomId = text(source.roomId, 128);
    const packetId = text(source.packetId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedPacket = source.expectedPacket && typeof source.expectedPacket === 'object'
      ? source.expectedPacket : null;
    const nextPacket = source.nextPacket && typeof source.nextPacket === 'object'
      ? clone(source.nextPacket) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const amount = integer(source.amount, 0);
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !roomId || !packetId || !requestKey || !expectedPacket || !nextPacket
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey) || amount <= 0 || amount > 1000000) {
      return { ok: false, err: '火箭红包事务参数无效' };
    }
    const scope = 'red_packet_open';
    const idempotencyKey = `${scope}:${roomId}:${packetId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const packetView = packet => packet && typeof packet === 'object' ? {
      id: text(packet.id, 128), roomId: text(packet.roomId, 128),
      total: integer(packet.total), remaining: integer(packet.remaining),
      openedCount: integer(packet.openedCount), maxRecipients: integer(packet.maxRecipients),
      expiresAt: Number(packet.expiresAt) || 0,
    } : null;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.roomStats || typeof payload.platform.roomStats !== 'object') {
        payload.platform.roomStats = {};
      }
      const room = payload.platform.roomStats[roomId]
        && typeof payload.platform.roomStats[roomId] === 'object'
        ? payload.platform.roomStats[roomId] : (payload.platform.roomStats[roomId] = {});
      if (!room.redPackets || typeof room.redPackets !== 'object') room.redPackets = {};
      const currentPacket = room.redPackets[packetId]
        && typeof room.redPackets[packetId] === 'object' ? room.redPackets[packetId] : null;
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          packet: packetView(currentPacket), wallet: walletViewRow(wallet) };
      }
      if (!currentPacket || String(currentPacket.id || '') !== packetId
        || digest(currentPacket) !== digest(expectedPacket)) {
        return { ok: false, err: '火箭红包状态已变化，请刷新后重试' };
      }
      const opened = currentPacket.opened && typeof currentPacket.opened === 'object'
        ? currentPacket.opened : {};
      if (Number(currentPacket.expiresAt) <= at || integer(currentPacket.remaining) <= 0
        || integer(currentPacket.openedCount) >= integer(currentPacket.maxRecipients)) {
        return { ok: false, err: '红包已结束' };
      }
      if (Object.prototype.hasOwnProperty.call(opened, uid)) return { ok: false, err: '你已经抢过这个红包了' };
      const slots = Math.max(1, integer(currentPacket.maxRecipients) - integer(currentPacket.openedCount));
      const expectedAmount = slots === 1
        ? integer(currentPacket.remaining)
        : Math.max(1, Math.min(integer(currentPacket.remaining), Math.ceil(integer(currentPacket.remaining) / slots)));
      if (amount !== expectedAmount || integer(nextPacket.remaining) !== integer(currentPacket.remaining) - amount
        || integer(nextPacket.openedCount) !== integer(currentPacket.openedCount) + 1
        || !nextPacket.opened || integer(nextPacket.opened[uid]) !== amount) {
        return { ok: false, err: '红包领取计划已失效，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextExpireAt = current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000;
      const nextWallet = { ...wallet, diamonds: current.diamonds,
        expirable_diamonds: current.expirable + amount, expire_at: nextExpireAt };
      const responsePayload = { ...responseBase, ok: true, amount, expirable: amount,
        expireAt: nextExpireAt, packet: packetView(nextPacket) };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '红包幂等状态冲突，请稍后重试' };
      }
      room.redPackets[packetId] = nextPacket;
      await saveWallet(client, uid, nextWallet);
      const txId = 'tx_' + hash(idempotencyKey);
      const reference = `${idempotencyKey}:expirable`;
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'red_packet_open', 'rocket', 'posted', to_timestamp($3 / 1000.0))
         ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'expirable', $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))
         ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
        ['wl_' + hash(reference), txId, uid, amount, reference,
          JSON.stringify({ roomId, packetId, requestKey, amount, at }), at]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'red_packet_opened', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`red_packet:${roomId}:${packetId}:${requestKey}`,
          JSON.stringify({ uid, publicId, roomId, packetId, requestKey, amount }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        packet: packetView(nextPacket), wallet: { ...walletViewRow(nextWallet),
          available: current.diamonds + current.expirable + amount } };
    });
  }

  // 师徒申请/接受：邀请状态、关系投影、幂等和 outbox 一次提交。
  async function atomicMentorAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const mentorId = text(source.mentorId, 128);
    const mentorPublicId = text(source.mentorPublicId, 128);
    const apprenticeId = text(source.apprenticeId, 128);
    const apprenticePublicId = text(source.apprenticePublicId, 128);
    const action = text(source.action, 16);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedMentor = source.expectedMentor && typeof source.expectedMentor === 'object'
      ? source.expectedMentor : null;
    const nextMentor = source.nextMentor && typeof source.nextMentor === 'object'
      ? clone(source.nextMentor) : null;
    const expectedRelation = Object.prototype.hasOwnProperty.call(source, 'expectedRelation')
      && source.expectedRelation && typeof source.expectedRelation === 'object' ? source.expectedRelation : null;
    const nextRelation = Object.prototype.hasOwnProperty.call(source, 'nextRelation')
      && source.nextRelation && typeof source.nextRelation === 'object' ? clone(source.nextRelation) : null;
    const expectedGraduated = source.expectedGraduated === true;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !mentorId || !mentorPublicId || !apprenticeId || !apprenticePublicId
      || !action || !requestKey || !expectedMentor || !nextMentor
      || !['apply', 'accept'].includes(action)
      || (action === 'apply' && uid !== mentorId)
      || (action === 'accept' && uid !== apprenticeId)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '师徒事务参数无效' };
    }
    const scope = 'mentor_action';
    const idempotencyKey = `${scope}:${mentorId}:${apprenticeId}:${action}:${requestKey}`;
    const relationKey = [mentorId, apprenticeId].sort().join('|');
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    const normalizeMentor = value => {
      const record = value && typeof value === 'object' ? clone(value)
        : { level: 0, exp: 0, apprentices: [], since: {}, accepted: {}, graduated: [] };
      if (!Array.isArray(record.apprentices)) record.apprentices = [];
      if (!record.since || typeof record.since !== 'object') record.since = {};
      if (!record.accepted || typeof record.accepted !== 'object') record.accepted = {};
      if (!Array.isArray(record.graduated)) record.graduated = [];
      return record;
    };
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.mentors || typeof payload.platform.mentors !== 'object') payload.platform.mentors = {};
      if (!payload.platform.relations || typeof payload.platform.relations !== 'object') payload.platform.relations = {};
      if (!payload.platform.mentorGraduates || typeof payload.platform.mentorGraduates !== 'object') {
        payload.platform.mentorGraduates = {};
      }
      if (!payload.platform.mentorActionRequests || typeof payload.platform.mentorActionRequests !== 'object') {
        payload.platform.mentorActionRequests = {};
      }
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          mentor: clone(payload.platform.mentors[mentorId] || null),
          relation: clone(payload.platform.relations[relationKey] || null) };
      }
      const knownActor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const actorProfile = payload.platform.profiles && payload.platform.profiles[uid];
      const knownMentor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[mentorId], 128) : '';
      const knownApprentice = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[apprenticeId], 128) : '';
      const mentorProfile = payload.platform.profiles && payload.platform.profiles[mentorId];
      const apprenticeProfile = payload.platform.profiles && payload.platform.profiles[apprenticeId];
      const actorProfilePublicId = actorProfile && typeof actorProfile === 'object' ? text(actorProfile.publicId, 128) : '';
      const mentorProfilePublicId = mentorProfile && typeof mentorProfile === 'object' ? text(mentorProfile.publicId, 128) : '';
      const apprenticeProfilePublicId = apprenticeProfile && typeof apprenticeProfile === 'object'
        ? text(apprenticeProfile.publicId, 128) : '';
      if ((knownActor && knownActor !== publicId) || (actorProfilePublicId && actorProfilePublicId !== publicId)
        || (knownMentor && knownMentor !== mentorPublicId) || (mentorProfilePublicId && mentorProfilePublicId !== mentorPublicId)
        || (knownApprentice && knownApprentice !== apprenticePublicId)
        || (apprenticeProfilePublicId && apprenticeProfilePublicId !== apprenticePublicId)) {
        return { ok: false, err: '师徒身份映射已变化，请刷新后重试' };
      }
      const currentMentor = normalizeMentor(payload.platform.mentors[mentorId]);
      const currentGraduated = !!payload.platform.mentorGraduates[apprenticeId];
      if (digest(currentMentor) !== digest(expectedMentor) || currentGraduated !== expectedGraduated) {
        return { ok: false, err: '师徒状态已变化，请刷新后重试' };
      }
      const currentRelation = payload.platform.relations[relationKey]
        && typeof payload.platform.relations[relationKey] === 'object'
        ? payload.platform.relations[relationKey] : null;
      let computedMentor = null;
      let computedRelation = currentRelation;
      if (action === 'apply') {
        const glory = mentorProfile && typeof mentorProfile === 'object' ? Number(mentorProfile.gloryExp) || 0 : 0;
        const gloryLevels = [0, 30, 100, 250, 600, 1200, 2500];
        let gloryLevel = 0;
        for (let index = 0; index < gloryLevels.length; index++) if (glory >= gloryLevels[index]) gloryLevel = index;
        if (gloryLevel < 2) return { ok: false, err: '荣耀等级不足，暂不能收徒' };
        if (currentGraduated || currentMentor.graduated.includes(apprenticeId)) {
          return { ok: false, err: '该徒弟已出师，不能重复领取奖励' };
        }
        for (const [otherId, record] of Object.entries(payload.platform.mentors)) {
          if (otherId !== mentorId && record && Array.isArray(record.apprentices)
            && record.apprentices.map(String).includes(apprenticeId)) return { ok: false, err: '该玩家已有师父' };
        }
        if (currentMentor.apprentices.includes(apprenticeId)) return { ok: false, err: '已经是师徒关系' };
        if (currentMentor.apprentices.length >= 5) return { ok: false, err: '徒弟名额已满' };
        computedMentor = clone(currentMentor);
        computedMentor.apprentices.push(apprenticeId);
        computedMentor.since[apprenticeId] = at;
        computedMentor.accepted[apprenticeId] = false;
        computedRelation = currentRelation || { a: mentorId, b: apprenticeId, score: 0, days: 0,
          last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
        if (digest(currentRelation) !== digest(expectedRelation)) return { ok: false, err: '师徒关系状态已变化，请刷新后重试' };
        if (digest(computedRelation) !== digest(nextRelation)) return { ok: false, err: '拜师计划已失效，请刷新后重试' };
      } else {
        if (!currentMentor.apprentices.includes(apprenticeId)) return { ok: false, err: '没有收到拜师邀请' };
        if (currentMentor.accepted[apprenticeId]) return { ok: false, err: '已经同意过了' };
        computedMentor = clone(currentMentor);
        computedMentor.accepted[apprenticeId] = true;
      }
      if (digest(computedMentor) !== digest(nextMentor)) return { ok: false, err: '师徒操作计划已失效，请刷新后重试' };
      const responsePayload = action === 'apply'
        ? { ...responseBase, ok: true, apprentices: computedMentor.apprentices.length,
          mentorPublicId, apprenticePublicId, requestId: requestKey }
        : { ...responseBase, ok: true, mentor: mentorId, mentorPublicId, requestId: requestKey };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '师徒请求幂等状态冲突，请稍后重试' };
      payload.platform.mentors[mentorId] = computedMentor;
      if (action === 'apply') payload.platform.relations[relationKey] = computedRelation;
      payload.platform.mentorActionRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.mentorActionRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.mentorActionRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'mentor_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`mentor:${action}:${mentorId}:${apprenticeId}:${requestKey}`,
          JSON.stringify({ action, mentorPublicId, apprenticePublicId, requestKey }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        mentor: clone(computedMentor), relation: clone(computedRelation) };
    });
  }

  // 师徒出师：师徒状态、一次性毕业标记、限时钻、幂等、流水和 outbox 一次提交。
  async function atomicMentorComplete(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const mentorId = text(source.mentorId || uid, 128);
    const apprenticeId = text(source.apprenticeId, 128);
    const apprenticePublicId = text(source.apprenticePublicId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedMentor = source.expectedMentor && typeof source.expectedMentor === 'object'
      ? source.expectedMentor : null;
    const nextMentor = source.nextMentor && typeof source.nextMentor === 'object'
      ? clone(source.nextMentor) : null;
    const expectedGraduated = source.expectedGraduated === true;
    const nextGraduated = source.nextGraduated === true;
    const amount = integer(source.amount, 0);
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !mentorId || uid !== mentorId || !apprenticeId || !requestKey
      || !apprenticePublicId || !expectedMentor || !nextMentor || !nextGraduated
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey) || amount !== 100) {
      return { ok: false, err: '师徒出师事务参数无效' };
    }
    const scope = 'mentor_complete';
    const idempotencyKey = `${scope}:${mentorId}:${apprenticeId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.mentors || typeof payload.platform.mentors !== 'object') payload.platform.mentors = {};
      if (!payload.platform.mentorGraduates || typeof payload.platform.mentorGraduates !== 'object') {
        payload.platform.mentorGraduates = {};
      }
      if (!payload.platform.mentorCompleteRequests || typeof payload.platform.mentorCompleteRequests !== 'object') {
        payload.platform.mentorCompleteRequests = {};
      }
      const currentMentor = payload.platform.mentors[mentorId]
        && typeof payload.platform.mentors[mentorId] === 'object'
        ? payload.platform.mentors[mentorId] : null;
      const currentGraduated = !!payload.platform.mentorGraduates[apprenticeId];
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          mentor: clone(currentMentor), graduated: currentGraduated, wallet: walletViewRow(wallet) };
      }
      if (!currentMentor || digest(currentMentor) !== digest(expectedMentor)
        || currentGraduated !== expectedGraduated) {
        return { ok: false, err: '师徒状态已变化，请刷新后重试' };
      }
      const currentApprentices = Array.isArray(currentMentor.apprentices) ? currentMentor.apprentices : [];
      const nextApprentices = Array.isArray(nextMentor.apprentices) ? nextMentor.apprentices : [];
      const nextGraduatedList = Array.isArray(nextMentor.graduated) ? nextMentor.graduated : [];
      if (!currentApprentices.includes(apprenticeId) || nextApprentices.includes(apprenticeId)
        || !nextGraduatedList.includes(apprenticeId)
        || integer(nextMentor.exp) !== integer(currentMentor.exp) + 50) {
        return { ok: false, err: '师徒出师计划已失效，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextExpireAt = current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000;
      const nextWallet = { ...wallet, diamonds: current.diamonds,
        expirable_diamonds: current.expirable + amount, expire_at: nextExpireAt };
      const responsePayload = { ...responseBase, ok: true, rewardDiamonds: amount,
        expirable: amount, expireAt: nextExpireAt,
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + amount } };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '师徒出师幂等状态冲突，请稍后重试' };
      }
      payload.platform.mentors[mentorId] = nextMentor;
      payload.platform.mentorGraduates[apprenticeId] = true;
      payload.platform.mentorCompleteRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.mentorCompleteRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.mentorCompleteRequests[key]);
      await saveWallet(client, uid, nextWallet);
      const txId = 'tx_' + hash(idempotencyKey);
      const reference = `${idempotencyKey}:expirable`;
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'mentor_complete', 'mentorship', 'posted', to_timestamp($3 / 1000.0))
         ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'expirable', $4, $5, $6::jsonb, to_timestamp($7 / 1000.0))
         ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
        ['wl_' + hash(reference), txId, uid, amount, reference,
          JSON.stringify({ mentorPublicId: publicId, apprenticePublicId, amount, at }), at]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'mentor_completed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`mentor_complete:${mentorId}:${apprenticeId}:${requestKey}`,
          JSON.stringify({ mentorPublicId: publicId, apprenticePublicId, requestKey, rewardDiamonds: amount }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        mentor: clone(nextMentor), graduated: true,
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + amount } };
    });
  }

  // 联盟创建：成员资格、家族投影、任务种子、幂等和 outbox 一次提交。
  async function atomicFamilyCreate(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const name = text(source.name, 8);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true, id: familyId, name };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !name || !requestKey
      || name.length < 2 || !/^f[A-Za-z0-9_-]{8,95}$/.test(familyId)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '联盟创建事务参数无效' };
    }
    const scope = 'family_create';
    const idempotencyKey = `${scope}:${uid}:${requestKey}`;
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') payload.platform.familyTasks = {};
      if (!payload.platform.familyMembershipRequests || typeof payload.platform.familyMembershipRequests !== 'object') {
        payload.platform.familyMembershipRequests = {};
      }
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          family: clone(payload.platform.families[familyId]),
          familyTask: clone(payload.platform.familyTasks[familyId]) };
      }
      const currentProfile = payload.platform.profiles && payload.platform.profiles[uid]
        && typeof payload.platform.profiles[uid] === 'object' ? payload.platform.profiles[uid] : {};
      const alreadyMember = Object.values(payload.platform.families).some(f => f && Array.isArray(f.members)
        && f.members.includes(uid));
      if (!currentProfile.noble || alreadyMember) return { ok: false, err: '联盟创建资格已变化，请刷新后重试' };
      if (payload.platform.families[familyId]) return { ok: false, err: '联盟编号冲突，请重试' };
      const family = { id: familyId, name, host: uid, members: [uid], admins: [], gold: 0, coins: 0, active: 0 };
      const familyTask = { day: taskDayForAt(at), coins: 0, signins: {}, members: {}, spins: 0 };
      const responsePayload = { ...responseBase, ok: true, id: familyId, name };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '联盟创建幂等状态冲突，请稍后重试' };
      payload.platform.families[familyId] = family;
      payload.platform.familyTasks[familyId] = familyTask;
      payload.platform.familyMembershipRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familyMembershipRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familyMembershipRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_created', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_create:${uid}:${requestKey}`, JSON.stringify({ publicId, familyId, name }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, family: clone(family), familyTask: clone(familyTask) };
    });
  }

  // 联盟加入：锁定联盟投影，防止满员/跨联盟竞态，成员变更与幂等/outbox 同事务提交。
  async function atomicFamilyJoin(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedFamily = source.expectedFamily && typeof source.expectedFamily === 'object' ? source.expectedFamily : null;
    const nextFamily = source.nextFamily && typeof source.nextFamily === 'object' ? clone(source.nextFamily) : null;
    const responseBase = source.response && typeof source.response === 'object' ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !requestKey || !expectedFamily || !nextFamily
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { ok: false, err: '加入联盟事务参数无效' };
    const scope = 'family_join';
    const idempotencyKey = `${scope}:${familyId}:${uid}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') payload.platform.familyTasks = {};
      if (!payload.platform.familyMembershipRequests || typeof payload.platform.familyMembershipRequests !== 'object') {
        payload.platform.familyMembershipRequests = {};
      }
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          family: clone(payload.platform.families[familyId]),
          familyTask: clone(payload.platform.familyTasks[familyId]) };
      }
      const family = payload.platform.families[familyId];
      const alreadyMember = Object.values(payload.platform.families).some(f => f && Array.isArray(f.members)
        && f.members.includes(uid));
      if (!family || !Array.isArray(family.members) || family.members.length >= 20 || alreadyMember
        || digest(family) !== digest(expectedFamily)) return { ok: false, err: '联盟状态已变化，请刷新后重试' };
      const members = Array.isArray(nextFamily.members) ? nextFamily.members : [];
      if (nextFamily.id !== familyId || nextFamily.name !== family.name || nextFamily.host !== family.host
        || members.length !== family.members.length + 1 || members[members.length - 1] !== uid
        || new Set(members).size !== members.length
        || family.members.some((member, index) => members[index] !== member)
        || members.some(member => !family.members.includes(member) && member !== uid)) {
        return { ok: false, err: '加入联盟计划已失效，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true, id: familyId, name: family.name, members: members.length };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '加入联盟幂等状态冲突，请稍后重试' };
      payload.platform.families[familyId] = nextFamily;
      if (!payload.platform.familyTasks[familyId] || typeof payload.platform.familyTasks[familyId] !== 'object') {
        payload.platform.familyTasks[familyId] = { day: taskDayForAt(at), coins: 0, signins: {}, members: {}, spins: 0 };
      }
      payload.platform.familyMembershipRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familyMembershipRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familyMembershipRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_joined', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_join:${familyId}:${uid}:${requestKey}`, JSON.stringify({ publicId, familyId }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        family: clone(nextFamily), familyTask: clone(payload.platform.familyTasks[familyId]) };
    });
  }

  // 联盟成员治理：权限、目标成员、成员投影、幂等和 outbox 一次提交。
  async function atomicFamilyMemberAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const targetUid = text(source.targetUid, 128);
    const targetPublicId = text(source.targetPublicId, 128);
    const action = text(source.action, 32);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedFamily = source.expectedFamily && typeof source.expectedFamily === 'object' ? source.expectedFamily : null;
    const nextFamily = source.nextFamily && typeof source.nextFamily === 'object' ? clone(source.nextFamily) : null;
    const responseBase = source.response && typeof source.response === 'object' ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !targetUid || !targetPublicId || !requestKey || !expectedFamily || !nextFamily
      || !['admin_add', 'admin_remove', 'kick', 'leave'].includes(action)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { ok: false, err: '联盟成员事务参数无效' };
    const scope = 'family_member_action';
    const idempotencyKey = `${scope}:${familyId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyMembershipRequests || typeof payload.platform.familyMembershipRequests !== 'object') {
        payload.platform.familyMembershipRequests = {};
      }
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), family: clone(payload.platform.families[familyId]) };
      }
      const family = payload.platform.families[familyId];
      const admins = Array.isArray(family && family.admins) ? family.admins.map(String).filter(x => family.members.includes(x)) : [];
      const isHost = family && String(family.host) === uid;
      const isAdmin = admins.includes(uid);
      const targetKnownPublicId = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[targetUid], 128) : '';
      const targetProfile = payload.platform.profiles && payload.platform.profiles[targetUid];
      const profilePublicId = targetProfile && typeof targetProfile === 'object' ? text(targetProfile.publicId, 128) : '';
      if (!family || !Array.isArray(family.members) || !family.members.includes(uid) || !family.members.includes(targetUid)
        || (targetKnownPublicId && targetKnownPublicId !== targetPublicId)
        || (profilePublicId && profilePublicId !== targetPublicId)) return { ok: false, err: '联盟成员状态已变化，请刷新后重试' };
      if (action === 'leave' && (targetUid !== uid || isHost)) return { ok: false, err: '房主不能直接退出，请先移交联盟' };
      if ((action === 'admin_add' || action === 'admin_remove') && (!isHost || targetUid === String(family.host))) {
        return { ok: false, err: '只有联盟房主可以设置管理员' };
      }
      if (action === 'kick' && ((!isHost && !isAdmin) || (admins.includes(targetUid) && !isHost)
        || targetUid === String(family.host) || targetUid === uid)) {
        return { ok: false, err: '联盟成员没有执行该踢出操作的权限' };
      }
      if (action === 'admin_add' && (admins.includes(targetUid) || admins.length >= 3)) return { ok: false, err: '管理员名额或状态无效' };
      if (action === 'admin_remove' && !admins.includes(targetUid)) return { ok: false, err: '该成员不是管理员' };
      if (digest(family) !== digest(expectedFamily)) return { ok: false, err: '联盟状态已变化，请刷新后重试' };
      const expectedNext = clone(family);
      expectedNext.admins = admins.slice();
      if (action === 'admin_add') expectedNext.admins.push(targetUid);
      if (action === 'admin_remove' || action === 'kick' || action === 'leave') {
        expectedNext.admins = expectedNext.admins.filter(x => x !== targetUid);
      }
      if (action === 'kick' || action === 'leave') expectedNext.members = family.members.filter(x => x !== targetUid);
      if (digest(expectedNext) !== digest(nextFamily)) return { ok: false, err: '联盟成员操作计划已失效，请刷新后重试' };
      const responsePayload = { ...responseBase, ok: true, familyId, action, targetPublicId,
        members: nextFamily.members.length, admin: action === 'admin_add' };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '联盟成员操作幂等状态冲突，请稍后重试' };
      payload.platform.families[familyId] = nextFamily;
      payload.platform.familyMembershipRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familyMembershipRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familyMembershipRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_member_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_member:${familyId}:${requestKey}`, JSON.stringify({ publicId, targetPublicId, familyId, action }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, family: clone(nextFamily) };
    });
  }

  // 联盟签到：签到、联盟任务币、个人任务/活跃度、幂等和 outbox 一次提交。
  // 婚礼计划状态机：创建、请柬、角色确认和仪式启动一次提交。
  async function atomicWeddingAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.actorUid || source.uid, 128);
    const publicId = text(source.publicId, 128);
    const action = text(source.action, 16);
    const weddingId = text(source.weddingId, 160);
    const partnerUid = text(source.partnerUid, 128);
    const targetUid = text(source.targetUid, 128);
    const targetPublicId = text(source.targetPublicId, 128);
    const role = text(source.role, 32);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedWeddingsDigest = text(source.expectedWeddingsDigest, 128);
    const expectedWedding = Object.prototype.hasOwnProperty.call(source, 'expectedWedding')
      && source.expectedWedding && typeof source.expectedWedding === 'object' ? source.expectedWedding : null;
    const nextWedding = source.nextWedding && typeof source.nextWedding === 'object' ? clone(source.nextWedding) : null;
    const responseBase = source.response && typeof source.response === 'object' ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !action || !weddingId || !requestKey || !expectedWeddingsDigest || !nextWedding
      || !['create', 'invite', 'respond', 'start'].includes(action)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { ok: false, err: '婚礼事务参数无效' };
    const scope = 'wedding_action';
    const idempotencyKey = `${scope}:${weddingId}:${action}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.weddings || typeof payload.platform.weddings !== 'object') payload.platform.weddings = {};
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), wedding: clone(payload.platform.weddings[weddingId]) };
      }
      const knownActor = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const knownTarget = targetUid && payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[targetUid], 128) : '';
      if ((knownActor && knownActor !== publicId) || (knownTarget && targetPublicId && knownTarget !== targetPublicId)) {
        return { ok: false, err: '婚礼身份映射已变化，请刷新后重试' };
      }
      const weddings = payload.platform.weddings;
      const current = weddings[weddingId] && typeof weddings[weddingId] === 'object' ? weddings[weddingId] : null;
      if (digest(weddings) !== expectedWeddingsDigest || digest(current) !== digest(expectedWedding)) {
        return { ok: false, err: '婚礼状态已变化，请刷新后重试' };
      }
      const follows = payload.follows && typeof payload.follows === 'object' ? payload.follows : {};
      const blocks = payload.blocks && typeof payload.blocks === 'object' ? payload.blocks : {};
      const followsBoth = (a, b) => Array.isArray(follows[a]) && follows[a].map(String).includes(b)
        && Array.isArray(follows[b]) && follows[b].map(String).includes(a);
      const blocked = (a, b) => Array.isArray(blocks[a]) && blocks[a].map(String).includes(b);
      let computed = null;
      if (action === 'create') {
        const pair = Array.isArray(nextWedding.pair) ? nextWedding.pair.map(String) : [];
        const bond = payload.platform.bonds && payload.platform.bonds[nextWedding.bondKey];
        const existing = Object.values(weddings).some(row => row && row.status !== 'cancelled' && row.bondKey === nextWedding.bondKey);
        if (current || existing || pair.length !== 2 || pair[0] !== uid || pair[1] === uid
          || !bond || bond.status !== 'active' || bond.type !== 'cp'
          || (bond.expiresAt && Number(bond.expiresAt) <= at)) return { ok: false, err: '只有有效CP关系可以筹备婚礼' };
        computed = clone(nextWedding);
        if (computed.id !== weddingId || computed.status !== 'planning' || computed.createdAt !== at
          || computed.ceremonyRoomId !== '' || computed.startedAt !== 0
          || !computed.roles || typeof computed.roles !== 'object' || !computed.invites || typeof computed.invites !== 'object') {
          return { ok: false, err: '婚礼创建计划已失效，请刷新后重试' };
        }
      } else {
        if (!current || current.status !== 'planning') return { ok: false, err: '婚礼计划不存在或已开始' };
        computed = clone(current);
        if (action === 'invite') {
          if (!current.pair.includes(uid) || !targetUid || current.pair.includes(targetUid)
            || blocked(uid, targetUid) || blocked(targetUid, uid) || !followsBoth(uid, targetUid)
            || !['officiant', 'bridesmaid', 'groomsman'].includes(role)) {
            return { ok: false, err: '婚礼邀请条件已变化，请刷新后重试' };
          }
          if (current.invites && current.invites[targetUid] && current.invites[targetUid].status !== 'rejected') {
            return { ok: false, err: '这个好友已经有婚礼角色' };
          }
          const sameRole = Object.values(current.invites || {}).filter(x => x.role === role && x.status === 'accepted').length;
          if (sameRole >= (role === 'officiant' ? 1 : 2)) return { ok: false, err: '该角色名额已满' };
          const invite = nextWedding.invites && nextWedding.invites[targetUid];
          if (!invite || invite.uid !== targetUid || invite.role !== role || invite.invitedBy !== uid
            || invite.status !== 'pending' || invite.at !== at) return { ok: false, err: '婚礼请柬计划已失效，请刷新后重试' };
          computed = clone(nextWedding);
        } else if (action === 'respond') {
          const invite = current.invites && current.invites[uid];
          const nextInvite = nextWedding.invites && nextWedding.invites[uid];
          if (!invite || !nextInvite || nextInvite.uid !== uid || nextInvite.role !== invite.role
            || nextInvite.respondedAt !== at || !['accepted', 'rejected'].includes(nextInvite.status)) {
            return { ok: false, err: '没有找到婚礼请柬' };
          }
          computed = clone(nextWedding);
        } else {
          if (!current.pair.includes(uid)) return { ok: false, err: '只有新人可以开始婚礼' };
          const officiant = Object.values(current.invites || {}).find(x => x.role === 'officiant' && x.status === 'accepted');
          if (!officiant) return { ok: false, err: '请先确认主持人' };
          if (nextWedding.status !== 'ceremony' || nextWedding.startedAt !== at
            || nextWedding.ceremonyRoomId !== 'wroom_' + weddingId.slice(4)) return { ok: false, err: '婚礼启动计划已失效，请刷新后重试' };
          computed = clone(nextWedding);
        }
      }
      const responsePayload = { ...responseBase, ok: true, action, weddingId };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '婚礼操作幂等状态冲突，请稍后重试' };
      weddings[weddingId] = computed;
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'wedding_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`wedding:${action}:${weddingId}:${requestKey}`,
          JSON.stringify({ weddingId, action, actorPublicId: publicId,
            targetPublicId: targetPublicId || '', role }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, wedding: clone(computed) };
    });
  }

  // 联盟签到：签到、联盟任务币、个人任务/活跃度、幂等和 outbox 一次提交。
  // 关系申请/接受/拒绝：关系投影、幂等和 outbox 一次提交。
  async function atomicRelationshipAction(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const targetUid = text(source.targetUid, 128);
    const targetPublicId = text(source.targetPublicId, 128);
    const action = text(source.action, 16);
    const type = text(source.type, 32);
    const bondKey = text(source.bondKey, 256);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedBondsDigest = text(source.expectedBondsDigest, 128);
    const expectedBond = Object.prototype.hasOwnProperty.call(source, 'expectedBond')
      && source.expectedBond && typeof source.expectedBond === 'object' ? source.expectedBond : null;
    const nextBond = Object.prototype.hasOwnProperty.call(source, 'nextBond')
      && source.nextBond && typeof source.nextBond === 'object' ? clone(source.nextBond) : null;
    const responseBase = source.response && typeof source.response === 'object' ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !targetUid || !targetPublicId || !action || !bondKey || !requestKey
      || !expectedBondsDigest || !['apply', 'accept', 'reject'].includes(action)
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { ok: false, err: '关系事务参数无效' };
    const scope = 'relationship_action';
    const idempotencyKey = `${scope}:${bondKey}:${action}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.bonds || typeof payload.platform.bonds !== 'object') payload.platform.bonds = {};
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), type,
          bond: clone(payload.platform.bonds[bondKey] || null) };
      }
      const actorKnownPublicId = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[uid], 128) : '';
      const targetKnownPublicId = payload.platform.publicIds && payload.platform.publicIds.byUid
        ? text(payload.platform.publicIds.byUid[targetUid], 128) : '';
      const actorProfile = payload.platform.profiles && payload.platform.profiles[uid];
      const targetProfile = payload.platform.profiles && payload.platform.profiles[targetUid];
      const actorProfilePublicId = actorProfile && typeof actorProfile === 'object' ? text(actorProfile.publicId, 128) : '';
      const targetProfilePublicId = targetProfile && typeof targetProfile === 'object' ? text(targetProfile.publicId, 128) : '';
      if ((actorKnownPublicId && actorKnownPublicId !== publicId)
        || (actorProfilePublicId && actorProfilePublicId !== publicId)
        || (targetKnownPublicId && targetKnownPublicId !== targetPublicId)
        || (targetProfilePublicId && targetProfilePublicId !== targetPublicId)) {
        return { ok: false, err: '关系身份映射已变化，请刷新后重试' };
      }
      const bonds = payload.platform.bonds;
      const currentBond = bonds[bondKey] && typeof bonds[bondKey] === 'object' ? bonds[bondKey] : null;
      if (digest(bonds) !== expectedBondsDigest || digest(currentBond) !== digest(expectedBond)) {
        return { ok: false, err: '关系状态已变化，请刷新后重试' };
      }
      const follows = payload.follows && typeof payload.follows === 'object' ? payload.follows : {};
      const blocks = payload.blocks && typeof payload.blocks === 'object' ? payload.blocks : {};
      const following = id => Array.isArray(follows[id]) && follows[id].map(String).includes(targetUid);
      const follower = id => Array.isArray(follows[targetUid]) && follows[targetUid].map(String).includes(id);
      const blocked = (from, to) => Array.isArray(blocks[from]) && blocks[from].map(String).includes(to);
      const hasActiveCp = id => Object.values(bonds).some(row => row && row.status === 'active'
        && row.type === 'cp' && (!row.expiresAt || Number(row.expiresAt) > at)
        && (String(row.requester) === id || String(row.target) === id));
      let computed = null;
      let actualType = type;
      if (action === 'apply') {
        const rule = RELATION_BOND_RULES[type];
        const relation = payload.platform.relations && payload.platform.relations[bondKey];
        const score = Number(relation && relation.score) || 0;
        if (!rule || uid === targetUid || blocked(uid, targetUid) || blocked(targetUid, uid)
          || !following(uid) || !follower(uid) || score < rule.minScore) {
          return { ok: false, err: '关系申请条件已变化，请刷新后重试' };
        }
        if (currentBond && currentBond.status === 'active' && (!currentBond.expiresAt || Number(currentBond.expiresAt) > at)) {
          return { ok: false, err: '你们已经有确认关系' };
        }
        if (currentBond && currentBond.status === 'pending') return { ok: false, err: '这段关系已经在等待确认' };
        if (type === 'cp' && (hasActiveCp(uid) || hasActiveCp(targetUid))) return { ok: false, err: '每人只能有一段CP关系' };
        computed = { key: bondKey, requester: uid, target: targetUid, type, status: 'pending', createdAt: at, expiresAt: 0 };
      } else {
        if (!currentBond || currentBond.status !== 'pending' || String(currentBond.target) !== uid
          || String(currentBond.requester) !== targetUid) return { ok: false, err: '没有收到这段关系邀请' };
        actualType = String(currentBond.type || '');
        if (action === 'accept') {
          if (blocked(uid, targetUid) || blocked(targetUid, uid)) return { ok: false, err: '该用户暂时不可操作' };
          if (actualType === 'cp' && (hasActiveCp(uid) || hasActiveCp(targetUid))) return { ok: false, err: '每人只能有一段CP关系' };
          computed = { ...clone(currentBond), status: 'active', acceptedAt: at, expiresAt: at + 30 * 86400000 };
        }
      }
      if (digest(computed) !== digest(nextBond)) return { ok: false, err: '关系操作计划已失效，请刷新后重试' };
      const responsePayload = { ...responseBase, ok: true, action, type: actualType, targetPublicId };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64), JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) return { ok: false, err: '关系操作幂等状态冲突，请稍后重试' };
      if (computed) bonds[bondKey] = computed;
      else delete bonds[bondKey];
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'relationship_changed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`relationship:${action}:${bondKey}:${requestKey}`,
          JSON.stringify({ publicId, targetPublicId, action, type: actualType }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, type: actualType, bond: clone(computed) };
    });
  }

  // 联盟签到：签到、联盟任务币、个人任务/活跃度、幂等和 outbox 一次提交。
  async function atomicFamilySign(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedFamilyState = source.expectedFamilyState && typeof source.expectedFamilyState === 'object'
      ? source.expectedFamilyState : null;
    const nextFamilyState = source.nextFamilyState && typeof source.nextFamilyState === 'object'
      ? clone(source.nextFamilyState) : null;
    const expectedProfile = source.expectedProfile && typeof source.expectedProfile === 'object'
      ? source.expectedProfile : null;
    const nextProfile = source.nextProfile && typeof source.nextProfile === 'object'
      ? clone(source.nextProfile) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !requestKey || !expectedFamilyState || !nextFamilyState
      || !expectedProfile || !nextProfile || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '联盟签到事务参数无效' };
    }
    const scope = 'family_sign';
    const idempotencyKey = `${scope}:${familyId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') payload.platform.familyTasks = {};
      if (!payload.platform.profiles || typeof payload.platform.profiles !== 'object') payload.platform.profiles = {};
      if (!payload.platform.familySignRequests || typeof payload.platform.familySignRequests !== 'object') {
        payload.platform.familySignRequests = {};
      }
      const family = payload.platform.families[familyId];
      let currentFamilyState = payload.platform.familyTasks[familyId]
        && typeof payload.platform.familyTasks[familyId] === 'object'
        ? payload.platform.familyTasks[familyId] : null;
      const currentProfile = payload.platform.profiles[uid]
        && typeof payload.platform.profiles[uid] === 'object'
        ? payload.platform.profiles[uid] : (payload.platform.profiles[uid] = {});
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          familyState: clone(currentFamilyState), profile: clone(currentProfile) };
      }
      currentFamilyState = familyStateForExpectedDay(currentFamilyState, expectedFamilyState);
      if (!family || !Array.isArray(family.members) || !family.members.includes(uid)
        || !currentFamilyState || digest(currentFamilyState) !== digest(expectedFamilyState)
        || digest(currentProfile) !== digest(expectedProfile)) {
        return { ok: false, err: '联盟签到状态已变化，请刷新后重试' };
      }
      if (currentFamilyState.signins && currentFamilyState.signins[uid]) {
        return { ok: false, err: '今天已经签到过了' };
      }
      const currentMember = currentFamilyState.members && currentFamilyState.members[uid]
        && typeof currentFamilyState.members[uid] === 'object' ? currentFamilyState.members[uid] : {};
      const nextMember = nextFamilyState.members && nextFamilyState.members[uid]
        && typeof nextFamilyState.members[uid] === 'object' ? nextFamilyState.members[uid] : {};
      if (nextFamilyState.day !== currentFamilyState.day
        || Number(nextFamilyState.signins && nextFamilyState.signins[uid]) !== at
        || Number(nextFamilyState.coins) !== Number(currentFamilyState.coins || 0) + 3
        || Number(nextMember.done && nextMember.done.sign) !== Math.min(1, (Number(currentMember.done && currentMember.done.sign) || 0) + 1)
        || !nextMember.claimed || !nextMember.claimed.sign) {
        return { ok: false, err: '联盟签到计划已失效，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '联盟签到幂等状态冲突，请稍后重试' };
      }
      payload.platform.familyTasks[familyId] = nextFamilyState;
      payload.platform.profiles[uid] = nextProfile;
      payload.platform.familySignRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familySignRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familySignRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_signed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_sign:${familyId}:${requestKey}`, JSON.stringify({ uid, publicId, familyId, requestKey }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        familyState: clone(nextFamilyState), profile: clone(nextProfile) };
    });
  }

  // 联盟任务进度：任务达标时的联盟币、幂等和 outbox 一次提交；不接受客户端自报奖励数值。
  async function atomicFamilyTaskTick(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const taskId = text(source.taskId, 32);
    const rule = FAMILY_TASK_RULES[taskId];
    const delta = integer(source.delta, 0);
    const expectedFamilyState = source.expectedFamilyState && typeof source.expectedFamilyState === 'object'
      ? source.expectedFamilyState : null;
    const nextFamilyState = source.nextFamilyState && typeof source.nextFamilyState === 'object'
      ? clone(source.nextFamilyState) : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !requestKey || !taskId || !rule || delta < 1 || delta > 20
      || !expectedFamilyState || !nextFamilyState || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '联盟任务事务参数无效' };
    }
    const scope = 'family_task';
    const idempotencyKey = `${scope}:${familyId}:${taskId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') payload.platform.familyTasks = {};
      if (!payload.platform.familyTaskRequests || typeof payload.platform.familyTaskRequests !== 'object') {
        payload.platform.familyTaskRequests = {};
      }
      const family = payload.platform.families[familyId];
      let currentFamilyState = payload.platform.familyTasks[familyId]
        && typeof payload.platform.familyTasks[familyId] === 'object'
        ? payload.platform.familyTasks[familyId] : null;
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), familyState: clone(currentFamilyState) };
      }
      currentFamilyState = familyStateForExpectedDay(currentFamilyState, expectedFamilyState);
      if (!family || !Array.isArray(family.members) || !family.members.includes(uid)
        || !currentFamilyState || digest(currentFamilyState) !== digest(expectedFamilyState)) {
        return { ok: false, err: '联盟任务状态已变化，请刷新后重试' };
      }
      const currentMember = currentFamilyState.members && currentFamilyState.members[uid]
        && typeof currentFamilyState.members[uid] === 'object' ? currentFamilyState.members[uid] : {};
      const nextMember = nextFamilyState.members && nextFamilyState.members[uid]
        && typeof nextFamilyState.members[uid] === 'object' ? nextFamilyState.members[uid] : {};
      const currentDone = Number(currentMember.done && currentMember.done[taskId]) || 0;
      const expectedDone = Math.min(rule.target, currentDone + delta);
      const completedNow = expectedDone >= rule.target && !(currentMember.claimed && currentMember.claimed[taskId]);
      const expectedCoins = Number(currentFamilyState.coins || 0) + (completedNow ? rule.coins : 0);
      if (nextFamilyState.day !== currentFamilyState.day
        || Number(nextFamilyState.coins) !== expectedCoins
        || Number(nextMember.done && nextMember.done[taskId]) !== expectedDone
        || (completedNow && !(nextMember.claimed && nextMember.claimed[taskId]))) {
        return { ok: false, err: '联盟任务计划已失效，请刷新后重试' };
      }
      const responsePayload = { ...responseBase, ok: true, taskId,
        progress: expectedDone, target: rule.target, coins: expectedCoins };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '联盟任务幂等状态冲突，请稍后重试' };
      }
      payload.platform.familyTasks[familyId] = nextFamilyState;
      payload.platform.familyTaskRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familyTaskRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familyTaskRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_task_progressed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_task:${familyId}:${taskId}:${requestKey}`,
          JSON.stringify({ uid, publicId, familyId, taskId, requestKey, progress: expectedDone, coins: expectedCoins }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload, familyState: clone(nextFamilyState) };
    });
  }

  // 联盟群聊：成员资格、消息幂等、消息窗口和 outbox 一次提交；正文已在平台层过内容安全闸门。
  async function atomicFamilyChatSend(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedFamily = source.expectedFamily && typeof source.expectedFamily === 'object'
      ? source.expectedFamily : null;
    const nextFamily = source.nextFamily && typeof source.nextFamily === 'object'
      ? clone(source.nextFamily) : null;
    const message = source.message && typeof source.message === 'object' ? source.message : null;
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const messageText = message ? text(message.text, 200) : '';
    if (!uid || !publicId || !familyId || !requestKey || !expectedFamily || !nextFamily || !message
      || !text(message.messageId, 96) || message.from !== uid || !messageText
      || Number(message.at) !== at || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '联盟群聊事务参数无效' };
    }
    const scope = 'family_chat';
    const idempotencyKey = `${scope}:${familyId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyChatRequests || typeof payload.platform.familyChatRequests !== 'object') {
        payload.platform.familyChatRequests = {};
      }
      const family = payload.platform.families[familyId];
      const currentFamily = family && typeof family === 'object' ? family : null;
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored), family: clone(currentFamily) };
      }
      if (!currentFamily || !Array.isArray(currentFamily.members) || !currentFamily.members.includes(uid)
        || digest(currentFamily) !== digest(expectedFamily)) {
        return { ok: false, err: '联盟群聊状态已变化，请刷新后重试' };
      }
      const currentMessages = Array.isArray(currentFamily.messages) ? currentFamily.messages : [];
      const nextMessages = Array.isArray(nextFamily.messages) ? nextFamily.messages : [];
      if (nextFamily.id !== currentFamily.id || nextMessages.length < 1
        || nextMessages[nextMessages.length - 1].messageId !== message.messageId
        || nextMessages[nextMessages.length - 1].from !== uid
        || text(nextMessages[nextMessages.length - 1].text, 200) !== messageText
        || nextMessages.length > 200) {
        return { ok: false, err: '联盟群聊计划已失效，请刷新后重试' };
      }
      const clientMessageId = text(message.clientMessageId, 80);
      if (clientMessageId && currentMessages.some(row => row && row.clientMessageId === clientMessageId
        && row.from !== uid)) {
        return { ok: false, err: '消息编号已被占用' };
      }
      const responsePayload = { ...responseBase, ok: true };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '联盟群聊幂等状态冲突，请稍后重试' };
      }
      payload.platform.families[familyId] = nextFamily;
      payload.platform.familyChatRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familyChatRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familyChatRequests[key]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_chat_sent', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_chat:${familyId}:${requestKey}`,
          JSON.stringify({ publicId, familyId, requestKey, messageId: text(message.messageId, 96) }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        family: clone(nextFamily) };
    });
  }

  // 联盟扭蛋：联盟币、随机奖品投影、钱包/礼物券、幂等、流水和 outbox 一次提交。
  async function atomicFamilySpin(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const familyId = text(source.familyId, 128);
    const requestKey = text(source.requestKey || source.requestId, 96);
    const expectedFamilyState = source.expectedFamilyState && typeof source.expectedFamilyState === 'object'
      ? source.expectedFamilyState : null;
    const nextFamilyState = source.nextFamilyState && typeof source.nextFamilyState === 'object'
      ? clone(source.nextFamilyState) : null;
    const expectedProfile = source.expectedProfile && typeof source.expectedProfile === 'object'
      ? source.expectedProfile : null;
    const nextProfile = source.nextProfile && typeof source.nextProfile === 'object'
      ? clone(source.nextProfile) : null;
    const reward = source.reward && typeof source.reward === 'object' ? source.reward : {};
    const rewardId = text(reward.id, 64);
    const rule = FAMILY_SPIN_REWARD_RULES[rewardId];
    const responseBase = source.response && typeof source.response === 'object'
      ? clone(source.response) : { ok: true };
    const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
    if (!uid || !publicId || !familyId || !requestKey || !expectedFamilyState || !nextFamilyState
      || !expectedProfile || !nextProfile || !rule || reward.kind !== rule.kind
      || integer(reward.amount) !== rule.amount || integer(reward.oddsBps) !== rule.oddsBps
      || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) {
      return { ok: false, err: '联盟扭蛋事务参数无效' };
    }
    const scope = 'family_spin';
    const idempotencyKey = `${scope}:${familyId}:${requestKey}`;
    const digest = value => hash(JSON.stringify(clone(value) || {}), 64);
    return transaction(async client => {
      await ensureUser(client, uid, publicId);
      const payload = await lockedAppProjection(client);
      if (!payload.platform.families || typeof payload.platform.families !== 'object') payload.platform.families = {};
      if (!payload.platform.familyTasks || typeof payload.platform.familyTasks !== 'object') payload.platform.familyTasks = {};
      if (!payload.platform.profiles || typeof payload.platform.profiles !== 'object') payload.platform.profiles = {};
      if (!payload.platform.familySpinRequests || typeof payload.platform.familySpinRequests !== 'object') {
        payload.platform.familySpinRequests = {};
      }
      const family = payload.platform.families[familyId];
      let currentFamilyState = payload.platform.familyTasks[familyId]
        && typeof payload.platform.familyTasks[familyId] === 'object'
        ? payload.platform.familyTasks[familyId] : null;
      const currentProfile = payload.platform.profiles[uid]
        && typeof payload.platform.profiles[uid] === 'object'
        ? payload.platform.profiles[uid] : (payload.platform.profiles[uid] = {});
      const already = await client.query(
        `SELECT response_payload FROM km_idempotency_keys
          WHERE scope = $1 AND actor_user_id = $2 AND request_key = $3
          FOR UPDATE`, [scope, uid, requestKey]);
      const wallet = await lockedWallet(client, uid);
      if (already.rows && already.rows[0]) {
        const stored = already.rows[0].response_payload && typeof already.rows[0].response_payload === 'object'
          ? already.rows[0].response_payload : responseBase;
        return { ok: true, duplicate: true, responsePayload: clone(stored),
          familyState: clone(currentFamilyState), profile: clone(currentProfile), wallet: walletViewRow(wallet) };
      }
      currentFamilyState = familyStateForExpectedDay(currentFamilyState, expectedFamilyState);
      if (!family || !Array.isArray(family.members) || !family.members.includes(uid)
        || !currentFamilyState || digest(currentFamilyState) !== digest(expectedFamilyState)
        || digest(currentProfile) !== digest(expectedProfile)) {
        return { ok: false, err: '联盟状态已变化，请刷新后重试' };
      }
      const required = Math.max(1, Math.ceil(family.members.length * 0.5));
      const signedCount = family.members.filter(memberId => !!currentFamilyState.signins?.[memberId]).length;
      if (signedCount < required) return { ok: false, err: `今日签到人数不足，需要${required}人` };
      if (integer(currentFamilyState.coins) < 20) return { ok: false, err: '联盟币不足，请先完成联盟任务' };
      if (integer(nextFamilyState.coins) !== integer(currentFamilyState.coins) - 20
        || integer(nextFamilyState.spins) !== integer(currentFamilyState.spins) + 1) {
        return { ok: false, err: '联盟扭蛋计划已失效，请刷新后重试' };
      }
      const current = walletViewRow(wallet);
      const nextWallet = { ...wallet };
      const nextExpireAt = rule.kind === 'diamonds'
        ? (current.expireAt > at ? current.expireAt : at + 60 * 24 * 3600 * 1000)
        : current.expireAt;
      if (rule.kind === 'diamonds') {
        nextWallet.expirable_diamonds = current.expirable + rule.amount;
        nextWallet.expire_at = nextExpireAt;
      } else if (rule.kind === 'tickets') {
        const expectedTickets = Math.min(20, current.freeGiftTickets + rule.amount);
        if (integer(nextProfile.freeGiftTickets) !== expectedTickets
          || integer(currentProfile.freeGiftTickets) !== current.freeGiftTickets) {
          return { ok: false, err: '联盟扭蛋礼物券状态已变化，请刷新后重试' };
        }
        nextWallet.free_gift_tickets = expectedTickets;
      } else if (rule.kind === 'badge') {
        const badge = nextProfile.temporaryAssets && nextProfile.temporaryAssets.family_badge;
        if (!badge || badge.id !== 'family_badge' || Number(badge.expiresAt) !== at + rule.amount) {
          return { ok: false, err: '联盟徽章奖励计划已失效，请刷新后重试' };
        }
      }
      const responsePayload = { ...responseBase, ok: true,
        reward: { id: rewardId, name: text(reward.name, 64), oddsBps: rule.oddsBps },
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + (rule.kind === 'diamonds' ? rule.amount : 0) } };
      if (rule.kind === 'diamonds') {
        responsePayload.expirable = rule.amount; responsePayload.expireAt = nextExpireAt;
      } else if (rule.kind === 'tickets') {
        responsePayload.tickets = nextWallet.free_gift_tickets;
      } else {
        responsePayload.asset = clone(nextProfile.temporaryAssets.family_badge);
      }
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys
           (scope, actor_user_id, request_key, response_digest, response_payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [scope, uid, requestKey, hash(uid + ':' + idempotencyKey, 64),
          JSON.stringify(responsePayload)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '联盟扭蛋幂等状态冲突，请稍后重试' };
      }
      payload.platform.familyTasks[familyId] = nextFamilyState;
      payload.platform.profiles[uid] = nextProfile;
      payload.platform.familySpinRequests[requestKey] = clone(responsePayload);
      const requestKeys = Object.keys(payload.platform.familySpinRequests);
      if (requestKeys.length > 200) requestKeys.slice(0, requestKeys.length - 200)
        .forEach(key => delete payload.platform.familySpinRequests[key]);
      await saveWallet(client, uid, nextWallet);
      const txId = 'tx_' + hash(idempotencyKey);
      const ledgerRows = rule.kind === 'diamonds'
        ? [['expirable', rule.amount]] : rule.kind === 'tickets' ? [['free_gift_ticket', rule.amount]] : [];
      for (const [bucket, delta] of ledgerRows) {
        const reference = `${idempotencyKey}:${bucket}`;
        await client.query(
          `INSERT INTO km_wallet_transactions
             (tx_id, idempotency_key, kind, source, status, occurred_at)
           VALUES ($1, $2, 'family_spin', 'family', 'posted', to_timestamp($3 / 1000.0))
           ON CONFLICT (tx_id) DO NOTHING`, [txId, idempotencyKey, at]);
        await client.query(
          `INSERT INTO km_wallet_entries
             (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, to_timestamp($8 / 1000.0))
           ON CONFLICT (user_id, bucket, reference) DO NOTHING`,
          ['wl_' + hash(reference), txId, uid, bucket, delta, reference,
            JSON.stringify({ familyId, rewardId, amount: rule.amount, at }), at]);
      }
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'family_spin_completed', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())
         ON CONFLICT (event_ref) DO NOTHING`,
        [`family_spin:${familyId}:${requestKey}`,
          JSON.stringify({ uid, publicId, familyId, requestKey, rewardId }), at]);
      await saveLockedAppProjection(client, payload);
      return { ok: true, duplicate: false, responsePayload,
        familyState: clone(nextFamilyState), profile: clone(nextProfile),
        wallet: { ...walletViewRow(nextWallet), available: current.diamonds + current.expirable + (rule.kind === 'diamonds' ? rule.amount : 0) } };
    });
  }

  /**
   * 付费/免费礼物的应用级原子流程：余额、订单、流水、outbox 一次提交。
   * 这里只接受服务端已解析的 SKU/目标，客户端价格和收礼分成不会进入 SQL 决策。
   */
  async function atomicGift(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const senderUid = text(source.senderUid, 128);
    const receiverUid = text(source.receiverUid, 128);
    const clientOrderId = text(source.clientOrderId, 64);
    const giftId = text(source.giftId, 160);
    const count = integer(source.count);
    const unitPrice = integer(source.unitPrice);
    const cost = integer(source.cost);
    const free = source.free === true;
    const ticketCost = free ? count : 0;
    const income = Math.max(0, integer(source.receiverIncomeDiamonds));
    const expectedIncome = receiverUid && receiverUid !== senderUid && !free
      ? Math.floor(cost * 0.5) : 0;
    const eventRef = text(source.eventRef, 192);
    const eventPayload = clone(source.eventPayload && typeof source.eventPayload === 'object'
      ? source.eventPayload : {});
    if (!senderUid || !clientOrderId || !giftId || !eventRef || count < 1 || count > 99
      || unitPrice < 0 || cost !== unitPrice * count
      || (!free && unitPrice < 1) || (free && unitPrice !== 0)
      || (receiverUid && receiverUid === senderUid) || income !== expectedIncome) {
      return { ok: false, err: 'atomic gift input invalid' };
    }
    if (!Object.keys(eventPayload || {}).length) return { ok: false, err: 'gift event payload required' };
    const orderKey = `gift:${senderUid}|${clientOrderId}`;
    const txId = 'tx_' + hash(orderKey);
    const now = Number(source.at) > 0 ? Number(source.at) : Date.now();
    const metadata = JSON.stringify({
      giftId, count, roomId: text(source.roomId, 96), eventRef,
    });
    const result = await transaction(async client => {
      await ensureUser(client, senderUid, source.senderPublicId);
      if (receiverUid && receiverUid !== senderUid) await ensureUser(client, receiverUid, source.receiverPublicId);
      await ensureWallet(client, senderUid);
      if (receiverUid && receiverUid !== senderUid) await ensureWallet(client, receiverUid);

      const existing = await client.query(
        `SELECT order_id, client_order_id, sender_user_id, receiver_user_id, room_id,
                gift_id, gift_count, total_cost, receiver_income_diamonds, status
           FROM km_gift_orders WHERE sender_user_id = $1 AND client_order_id = $2
           FOR UPDATE`, [senderUid, clientOrderId]);
      if (existing.rows && existing.rows[0]) {
        if (!GiftOrderIdentity.matches(existing.rows[0], {
          senderUid, receiverUid, giftId, count, roomId: source.roomId,
        })) {
          return { ok: false, code: 'IDEMPOTENCY_KEY_REUSED', err: '订单号已用于另一笔礼物交易' };
        }
        const sender = await client.query(
          `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                  EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
             FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [senderUid]);
        return { ok: true, duplicate: true, order: existing.rows[0], wallet: walletViewRow(sender.rows[0]) };
      }

      const senderResult = await client.query(
        `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
           FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [senderUid]);
      const sender = senderResult.rows && senderResult.rows[0];
      if (!sender) throw new Error('sender wallet unavailable');
      const senderWallet = walletViewRow(sender);
      let nextDiamonds = senderWallet.diamonds;
      const expiredExpirable = senderWallet.expireAt > 0 && now >= senderWallet.expireAt
        ? senderWallet.expirable : 0;
      let nextExpirable = senderWallet.expirable - expiredExpirable;
      let nextTickets = senderWallet.freeGiftTickets;
      let debitBucket = '';
      let debitDelta = 0;
      let useExpirable = 0;
      let useDiamonds = 0;
      if (free) {
        if (nextTickets < ticketCost) return { ok: false, err: '免费礼物券不足，请先完成每日任务' };
        nextTickets -= ticketCost;
        debitBucket = 'free_gift_ticket';
        debitDelta = -ticketCost;
      } else {
        if (nextDiamonds + nextExpirable < cost) return { ok: false, err: '钻石不足，无法送出这份礼物' };
        useExpirable = Math.min(nextExpirable, cost);
        nextExpirable -= useExpirable;
        useDiamonds = cost - useExpirable;
        nextDiamonds -= useDiamonds;
      }
      await client.query(
        `UPDATE km_wallet_accounts SET diamonds = $2, expirable_diamonds = $3,
                free_gift_tickets = $4,
                expirable_expires_at = CASE WHEN $3 > 0 THEN expirable_expires_at ELSE NULL END,
                version = version + 1, updated_at = now() WHERE user_id = $1`,
        [senderUid, nextDiamonds, nextExpirable, nextTickets]);

      let receiverWallet = null;
      if (receiverUid && receiverUid !== senderUid) {
        const receiverResult = await client.query(
          `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                  EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
             FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [receiverUid]);
        const receiver = receiverResult.rows && receiverResult.rows[0];
        if (!receiver) throw new Error('receiver wallet unavailable');
        receiverWallet = walletViewRow(receiver);
        if (income > 0) {
          receiverWallet.diamonds += income;
          await client.query(
            `UPDATE km_wallet_accounts SET diamonds = $2, version = version + 1, updated_at = now()
             WHERE user_id = $1`, [receiverUid, receiverWallet.diamonds]);
        }
      }

      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'gift', 'service', 'posted', to_timestamp($3 / 1000.0))`,
        [txId, orderKey, now]);
      const addEntry = async (entryId, uid, bucket, delta, reference, counterpart) => {
        if (!delta) return;
        await client.query(
          `INSERT INTO km_wallet_entries
             (entry_id, tx_id, user_id, bucket, delta, reference, counterpart_user_id, metadata, occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, to_timestamp($9 / 1000.0))`,
          [entryId, txId, uid, bucket, delta, reference, counterpart || null, metadata, now]);
      };
      if (expiredExpirable > 0) {
        await addEntry('wl_' + hash(orderKey + ':expired'), senderUid, 'expirable', -expiredExpirable,
          `${orderKey}:expired`, '');
      }
      if (free) {
        await addEntry('wl_' + hash(orderKey + ':debit'), senderUid, debitBucket, debitDelta,
          `${orderKey}:debit`, receiverUid);
      } else {
        if (useExpirable > 0) {
          await addEntry('wl_' + hash(orderKey + ':debit:expirable'), senderUid, 'expirable', -useExpirable,
            `${orderKey}:debit:expirable`, receiverUid);
        }
        if (useDiamonds > 0) {
          await addEntry('wl_' + hash(orderKey + ':debit:diamonds'), senderUid, 'diamonds', -useDiamonds,
            `${orderKey}:debit:diamonds`, receiverUid);
        }
      }
      if (receiverUid && receiverUid !== senderUid && income > 0) {
        await addEntry('wl_' + hash(orderKey + ':income:' + receiverUid), receiverUid, 'diamonds', income,
          `${orderKey}:income:${receiverUid}`, senderUid);
      }
      await client.query(
        `INSERT INTO km_gift_orders
           (order_id, client_order_id, sender_user_id, receiver_user_id, room_id,
            gift_id, gift_count, total_cost, receiver_income_diamonds, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'posted')`,
        [orderKey, clientOrderId, senderUid, receiverUid || null, text(source.roomId, 96) || null,
          giftId, count, cost, income]);
      await client.query(
        `INSERT INTO km_event_outbox
           (event_ref, event_type, status, payload, attempts, occurred_at, available_at)
         VALUES ($1, 'gift', 'pending', $2::jsonb, 0, to_timestamp($3 / 1000.0), now())`,
        [eventRef, JSON.stringify(eventPayload), now]);
      return {
        ok: true, duplicate: false, order: { orderId: orderKey, clientOrderId, giftId, count, cost, receiverUid, income },
        wallet: { ...senderWallet, diamonds: nextDiamonds, expirable: nextExpirable, freeGiftTickets: nextTickets },
        receiverWallet,
      };
    });
    return result;
  }

  async function atomicFreeGiftClaim(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey, 96);
    const amount = Math.max(1, Math.min(20, integer(source.amount, 3)));
    const maxTickets = Math.max(amount, Math.min(100, integer(source.maxTickets, 20)));
    if (!uid || !requestKey) return { ok: false, err: 'free gift claim input invalid' };
    const idempotencyKey = `free_gift_claim:${requestKey}`;
    const txId = 'tx_' + hash(uid + ':' + idempotencyKey);
    const reference = `freegift:${uid}:${requestKey}`;
    const result = await transaction(async client => {
      await ensureUser(client, uid, publicId);
      await ensureWallet(client, uid);
      const locked = await client.query(
        `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
           FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [uid]);
      const wallet = locked.rows && locked.rows[0];
      if (!wallet) throw new Error('wallet unavailable');
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('free_gift_claim', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(reference + ':' + amount, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: true, duplicate: true, wallet: walletViewRow(wallet) };
      }
      const nextTickets = Math.min(maxTickets, integer(wallet.free_gift_tickets) + amount);
      await client.query(
        `UPDATE km_wallet_accounts SET free_gift_tickets = $2,
                version = version + 1, updated_at = now() WHERE user_id = $1`, [uid, nextTickets]);
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'free_gift_claim', 'service', 'posted', now())`, [txId, idempotencyKey]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'free_gift_ticket', $4, $5, $6::jsonb, now())`,
        ['wl_' + hash(reference), txId, uid, amount, reference, JSON.stringify({ amount, maxTickets })]);
      return { ok: true, duplicate: false,
        wallet: { ...walletViewRow(wallet), freeGiftTickets: nextTickets } };
    });
    return result;
  }

  async function atomicRingBuy(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const uid = text(source.uid, 128);
    const publicId = text(source.publicId, 128);
    const requestKey = text(source.requestKey, 96);
    const skuId = text(source.skuId, 160);
    const name = text(source.name, 64);
    const grade = text(source.grade, 8);
    const price = integer(source.price);
    const durationDays = Math.max(1, Math.min(365, integer(source.durationDays, 30)));
    const expiresAt = Math.max(Date.now() + 86400000, Number(source.expiresAt) || Date.now() + durationDays * 86400000);
    if (!uid || !publicId || !requestKey || !skuId || !name || !['C', 'B', 'A', 'S', 'SS', 'SSS'].includes(grade)
      || price <= 0) return { ok: false, err: 'ring purchase input invalid' };
    const idempotencyKey = `ring_buy:${requestKey}`;
    const ringId = 'ring_' + hash(uid + ':' + requestKey, 48);
    const reference = `ringbuy:${uid}:${requestKey}`;
    const result = await transaction(async client => {
      await ensureUser(client, uid, publicId);
      await ensureWallet(client, uid);
      // 目标库初始化时可能还没有 app_state 行；先插入空投影再锁行，
      // 避免“空结果无锁”导致两个并发购买同时覆盖库存。
      await client.query(
        `INSERT INTO km_state_projections (projection_key, version, payload, updated_at)
         VALUES ('app_state', 0, '{}'::jsonb, now()) ON CONFLICT (projection_key) DO NOTHING`);
      const projection = await client.query(
        `SELECT payload, version FROM km_state_projections
          WHERE projection_key = 'app_state' FOR UPDATE`);
      let payload = projection.rows && projection.rows[0] ? clone(projection.rows[0].payload) : {};
      if (!payload || typeof payload !== 'object') payload = {};
      if (!payload.platform || typeof payload.platform !== 'object') payload.platform = {};
      if (!payload.platform.ringInventories || typeof payload.platform.ringInventories !== 'object') {
        payload.platform.ringInventories = {};
      }
      const inventory = payload.platform.ringInventories[uid]
        || (payload.platform.ringInventories[uid] = { items: [], fragments: 0 });
      if (!Array.isArray(inventory.items)) inventory.items = [];
      const already = inventory.items.find(item => item && String(item.id) === ringId);
      const lockedWallet = await client.query(
        `SELECT diamonds, expirable_diamonds, free_gift_tickets,
                EXTRACT(EPOCH FROM expirable_expires_at) * 1000 AS expire_at
           FROM km_wallet_accounts WHERE user_id = $1 FOR UPDATE`, [uid]);
      const wallet = lockedWallet.rows && lockedWallet.rows[0];
      if (!wallet) throw new Error('wallet unavailable');
      if (already) return { ok: true, duplicate: true, ring: already, wallet: walletViewRow(wallet) };
      const inserted = await client.query(
        `INSERT INTO km_idempotency_keys (scope, actor_user_id, request_key, response_digest)
         VALUES ('ring_buy', $1, $2, $3)
         ON CONFLICT (scope, actor_user_id, request_key) DO NOTHING
         RETURNING request_key`, [uid, requestKey, hash(reference, 64)]);
      if (!inserted.rows || !inserted.rows[0]) {
        return { ok: false, err: '戒指购买请求正在处理，请稍后查询库存' };
      }
      const walletView = walletViewRow(wallet);
      if (walletView.diamonds + walletView.expirable < price) return { ok: false, err: '钻石不足' };
      const useExpirable = Math.min(walletView.expirable, price);
      const nextExpirable = walletView.expirable - useExpirable;
      const nextDiamonds = walletView.diamonds - (price - useExpirable);
      await client.query(
        `UPDATE km_wallet_accounts SET diamonds = $2, expirable_diamonds = $3,
                expirable_expires_at = CASE WHEN $3 > 0 THEN expirable_expires_at ELSE NULL END,
                version = version + 1, updated_at = now() WHERE user_id = $1`,
        [uid, nextDiamonds, nextExpirable]);
      const txId = 'tx_' + hash(reference);
      await client.query(
        `INSERT INTO km_wallet_transactions
           (tx_id, idempotency_key, kind, source, status, occurred_at)
         VALUES ($1, $2, 'ring_buy', 'service', 'posted', now())`, [txId, idempotencyKey]);
      await client.query(
        `INSERT INTO km_wallet_entries
           (entry_id, tx_id, user_id, bucket, delta, reference, metadata, occurred_at)
         VALUES ($1, $2, $3, 'wallet', $4, $5, $6::jsonb, now())`,
        ['wl_' + hash(reference), txId, uid, -price, reference, JSON.stringify({ skuId, price })]);
      const ring = { id: ringId, name, grade, level: 0, source: 'shop', owner: uid,
        boundTo: '', fragments: 0, expiresAt, createdAt: Date.now() };
      inventory.items.push(ring);
      const updated = await client.query(
        `INSERT INTO km_state_projections (projection_key, version, payload, updated_at)
         VALUES ('app_state', 1, $1::jsonb, now())
         ON CONFLICT (projection_key) DO UPDATE SET
           version = km_state_projections.version + 1,
           payload = EXCLUDED.payload, updated_at = now()`, [JSON.stringify(payload)]);
      void updated;
      return { ok: true, duplicate: false, ring,
        wallet: { ...walletView, diamonds: nextDiamonds, expirable: nextExpirable,
          expireAt: nextExpirable > 0 ? walletView.expireAt : 0 } };
    });
    return result;
  }

  async function claimOutbox() {
    return transaction(async client => {
      const found = await client.query(
        `SELECT event_ref, event_type, payload, attempts
           FROM km_event_outbox
          WHERE status IN ('pending', 'retry') AND available_at <= now()
          ORDER BY occurred_at ASC
          FOR UPDATE SKIP LOCKED LIMIT 1`);
      const row = found.rows && found.rows[0];
      if (!row) return null;
      await client.query(
        `UPDATE km_event_outbox SET status = 'processing', attempts = attempts + 1
          WHERE event_ref = $1`, [row.event_ref]);
      return { eventRef: row.event_ref, type: row.event_type, payload: row.payload, attempts: Number(row.attempts || 0) + 1 };
    });
  }

  async function drainOutbox(emit, limit = 50) {
    if (typeof emit !== 'function') return { ok: false, err: 'outbox emitter required' };
    let processed = 0, retried = 0;
    for (let i = 0; i < Math.max(1, Math.min(200, integer(limit, 50))); i++) {
      const entry = await claimOutbox();
      if (!entry) break;
      let errors = [];
      try { errors = await emit(entry.type, entry.payload) || []; } catch (error) { errors = [error]; }
      if (Array.isArray(errors) && errors.length) {
        retried += 1;
        await pool.query(
          `UPDATE km_event_outbox SET status = 'retry', available_at = now() + interval '10 seconds'
            WHERE event_ref = $1`, [entry.eventRef]);
      } else {
        processed += 1;
        await pool.query(
          `UPDATE km_event_outbox SET status = 'done', processed_at = now(), available_at = now()
            WHERE event_ref = $1`, [entry.eventRef]);
      }
    }
    return { ok: true, processed, retried };
  }

  async function appendWalletLedger(entry) {
    const source = entry && typeof entry === 'object' ? entry : {};
    const uid = text(source.uid, 128);
    const reference = text(source.reference, 192);
    const rawBucket = text(source.bucket, 48) || 'diamonds';
    const bucket = rawBucket === 'wallet' ? 'diamonds' : rawBucket;
    const delta = integer(source.delta);
    if (!uid || !reference || !['diamonds', 'expirable', 'gold', 'free_gift_ticket', 'ring_fragment'].includes(bucket)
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
    hydrate, flush, transaction, appendWalletLedger, insertOrder, listWalletLedger, walletAuditSnapshot,
    loadState, saveState, loadOrderKeys, upsertWallet, upsertUser,
    atomicGift, atomicFreeGiftClaim, atomicRingBuy,
    atomicRechargeCreate, atomicRechargeCredit, atomicRechargeRefund, getRechargeOrder,
    atomicRingBind, atomicRingUpgrade, atomicRingDrop,
    atomicAuctionBid, atomicAuctionCancel, atomicAuctionSettle, atomicAuctionClaim, atomicAuctionRespond,
    atomicGuardSet, atomicNobleOpen, atomicAssetBuy, atomicExchange, atomicProfileUpdate, atomicActivityReward, atomicDailyReward, atomicCompanionReward, atomicRoomLike, atomicRoomLikeChestClaim, atomicRedPacketOpen, atomicMentorAction, atomicFanAction, atomicSocialRelationAction, atomicMomentAction, atomicReportCreate, atomicMentorComplete, atomicFamilyCreate, atomicFamilyJoin, atomicFamilyMemberAction, atomicRelationshipAction, atomicWeddingAction, atomicFamilySign, atomicFamilyTaskTick, atomicFamilyChatSend, atomicFamilySpin,
    drainOutbox,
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
    birthDateKey: env.KM_PROFILE_BIRTHDATE_KEY,
    birthDateKeyVersion: env.KM_PROFILE_BIRTHDATE_KEY_VERSION || 'v1',
    birthDateKeysJson: env.KM_PROFILE_BIRTHDATE_KEYS_JSON,
  });
}

module.exports = { create, fromEnv, unavailable };
