/*
 * PostgreSQL 生产候选演练闸门。
 *
 * 这个脚本只连接已经由部署环境提供的数据库，不自动执行 schema，不打印
 * 连接串，也不写业务表。它验证：目标表/列/唯一约束、PostgreSQL 15+、当前
 * 连接是主库、事务回滚、幂等唯一约束和双连接事务锁。通过只代表“数据库
 * 基础能力和迁移形状可演练”，不等同于支付供应商或全量业务上线。
 */
'use strict';

const crypto = require('crypto');

const REQUIRED_COLUMNS = Object.freeze({
  km_users: ['user_id', 'public_id', 'status'],
  km_profiles: ['user_id', 'display_name', 'avatar_ref', 'gender', 'birth_date_ciphertext', 'birth_date_key_version'],
  km_wallet_accounts: ['user_id', 'diamonds', 'expirable_diamonds', 'free_gift_tickets', 'version'],
  km_wallet_transactions: ['tx_id', 'idempotency_key', 'kind', 'source', 'status', 'occurred_at'],
  km_wallet_entries: ['entry_id', 'tx_id', 'user_id', 'bucket', 'delta', 'reference'],
  km_recharge_orders: ['order_id', 'user_id', 'client_order_id', 'product_id', 'provider', 'amount_minor', 'currency', 'diamonds', 'status'],
  km_gift_orders: ['order_id', 'client_order_id', 'sender_user_id', 'receiver_user_id', 'room_id', 'gift_id', 'gift_count', 'total_cost', 'status'],
  km_event_outbox: ['event_ref', 'event_type', 'status', 'payload', 'attempts', 'occurred_at', 'available_at'],
  km_idempotency_keys: ['scope', 'actor_user_id', 'request_key', 'response_digest', 'response_payload'],
  km_state_projections: ['projection_key', 'version', 'payload'],
});

const REQUIRED_UNIQUES = Object.freeze([
  ['km_users', ['public_id']],
  ['km_wallet_transactions', ['idempotency_key']],
  ['km_wallet_entries', ['user_id', 'bucket', 'reference']],
  ['km_recharge_orders', ['user_id', 'client_order_id']],
  ['km_gift_orders', ['sender_user_id', 'client_order_id']],
  ['km_event_outbox', ['event_ref']],
  ['km_idempotency_keys', ['scope', 'actor_user_id', 'request_key']],
]);

function text(value, max = 240) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function tableNames() {
  return Object.keys(REQUIRED_COLUMNS);
}

function keyFor(table, columns) {
  return `${table}:${columns.join(',')}`;
}

function schemaDiff(tableRows = [], columnRows = [], uniqueRows = []) {
  const tables = new Set(tableRows.map(row => text(row.table_name)));
  const columns = new Map();
  for (const row of columnRows) {
    const table = text(row.table_name);
    if (!columns.has(table)) columns.set(table, new Set());
    columns.get(table).add(text(row.column_name));
  }
  const uniqueKeys = new Set(uniqueRows.map(row => {
    const cols = Array.isArray(row.columns) ? row.columns.map(column => text(column)) : [];
    return keyFor(text(row.table_name), cols);
  }));
  const missingTables = tableNames().filter(table => !tables.has(table));
  const missingColumns = [];
  for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
    const found = columns.get(table) || new Set();
    for (const column of required) if (!found.has(column)) missingColumns.push(`${table}.${column}`);
  }
  const missingUniques = REQUIRED_UNIQUES
    .filter(([table, columnsForTable]) => !uniqueKeys.has(keyFor(table, columnsForTable)))
    .map(([table, columnsForTable]) => `${table}(${columnsForTable.join(',')})`);
  return { missingTables, missingColumns, missingUniques };
}

async function checkSchema(pool) {
  const names = tableNames();
  const [tables, columns, uniques] = await Promise.all([
    pool.query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
          AND table_name = ANY($1::text[])`, [names]),
    pool.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])`, [names]),
    pool.query(
      `SELECT tc.table_name, tc.constraint_type, kcu.constraint_name,
              array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_schema = tc.constraint_schema
          AND kcu.constraint_name = tc.constraint_name
          AND kcu.table_schema = tc.table_schema
          AND kcu.table_name = tc.table_name
        WHERE tc.table_schema = 'public'
          AND tc.table_name = ANY($1::text[])
          AND tc.constraint_type IN ('PRIMARY KEY', 'UNIQUE')
        GROUP BY tc.table_name, tc.constraint_type, kcu.constraint_name`, [names]),
  ]);
  const diff = schemaDiff(tables.rows || [], columns.rows || [], uniques.rows || []);
  const ok = !diff.missingTables.length && !diff.missingColumns.length && !diff.missingUniques.length;
  return {
    ok,
    detail: ok ? `核心 schema 已迁移（${names.length} 张表）`
      : `schema 不完整；缺表 ${diff.missingTables.length}、缺列 ${diff.missingColumns.length}、缺唯一约束 ${diff.missingUniques.length}`,
    diff,
  };
}

async function checkRuntime(pool) {
  const result = await pool.query(
    `SELECT current_setting('server_version_num') AS version_num,
            current_setting('transaction_isolation') AS isolation,
            pg_is_in_recovery() AS in_recovery`);
  const row = result.rows && result.rows[0] ? result.rows[0] : {};
  const version = Number(row.version_num || 0);
  const primary = row.in_recovery === false || String(row.in_recovery).toLowerCase() === 'f';
  const ok = version >= 150000 && primary;
  return {
    ok,
    detail: ok
      ? `PostgreSQL ${version} 主库，事务隔离 ${text(row.isolation) || 'unknown'}`
      : `需要 PostgreSQL 15+ 主库；当前版本 ${version || 'unknown'}，in_recovery=${String(row.in_recovery)}`,
  };
}

async function checkTransactionRollback(pool) {
  const client = await pool.connect();
  const suffix = crypto.randomBytes(6).toString('hex');
  const table = `km_rehearsal_${suffix}`;
  try {
    await client.query('BEGIN');
    await client.query(`CREATE TEMP TABLE ${table} (id INTEGER PRIMARY KEY, value TEXT) ON COMMIT DROP`);
    await client.query(`INSERT INTO ${table} (id, value) VALUES (1, 'rollback-only')`);
    await client.query('ROLLBACK');
    const result = await client.query(`SELECT to_regclass('pg_temp.${table}') AS table_name`);
    const ok = !result.rows[0] || result.rows[0].table_name == null;
    return { ok, detail: ok ? '事务回滚后临时写入未留下' : '事务回滚后仍能看到临时表' };
  } finally {
    try { await client.query('ROLLBACK'); } catch (_) {}
    client.release();
  }
}

async function checkIdempotencyConstraint(pool) {
  const client = await pool.connect();
  const suffix = crypto.randomBytes(6).toString('hex');
  const table = `km_rehearsal_idem_${suffix}`;
  try {
    await client.query('BEGIN');
    await client.query(`CREATE TEMP TABLE ${table} (
      scope TEXT NOT NULL,
      actor_user_id TEXT NOT NULL,
      request_key TEXT NOT NULL,
      PRIMARY KEY (scope, actor_user_id, request_key)
    ) ON COMMIT DROP`);
    const values = ['wedding_action', 'rehearsal-user', 'rehearsal-request'];
    await client.query(`INSERT INTO ${table} (scope, actor_user_id, request_key)
      VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, values);
    await client.query(`INSERT INTO ${table} (scope, actor_user_id, request_key)
      VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, values);
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
    const count = Number(result.rows[0] && result.rows[0].count);
    return { ok: count === 1, detail: count === 1 ? '重复请求只保留一条幂等键' : `重复请求产生 ${count} 条记录` };
  } finally {
    try { await client.query('ROLLBACK'); } catch (_) {}
    client.release();
  }
}

async function checkAdvisoryLock(pool) {
  const first = await pool.connect();
  const second = await pool.connect();
  const lockKey = -190092026;
  try {
    await first.query('BEGIN');
    await first.query('SELECT pg_advisory_xact_lock($1)', [lockKey]);
    await second.query('BEGIN');
    await second.query("SET LOCAL lock_timeout = '250ms'");
    let blocked = false;
    try {
      await second.query('SELECT pg_advisory_xact_lock($1)', [lockKey]);
    } catch (error) {
      blocked = error && error.code === '55P03';
      if (!blocked) throw error;
    }
    return { ok: blocked, detail: blocked ? '第二连接被事务锁按预期阻塞' : '第二连接未被事务锁阻塞' };
  } finally {
    try { await second.query('ROLLBACK'); } catch (_) {}
    try { await first.query('ROLLBACK'); } catch (_) {}
    second.release();
    first.release();
  }
}

async function runOne(name, fn) {
  try {
    const result = await fn();
    return { name, ok: !!result.ok, detail: text(result.detail, 400) };
  } catch (error) {
    return { name, ok: false, detail: text(error && error.message ? error.message : error, 400) };
  }
}

async function runRehearsal(pool) {
  const checks = [];
  checks.push(await runOne('数据库运行时', () => checkRuntime(pool)));
  checks.push(await runOne('核心 schema', () => checkSchema(pool)));
  checks.push(await runOne('事务回滚', () => checkTransactionRollback(pool)));
  checks.push(await runOne('幂等唯一约束', () => checkIdempotencyConstraint(pool)));
  checks.push(await runOne('双连接事务锁', () => checkAdvisoryLock(pool)));
  return { ok: checks.every(check => check.ok), checks };
}

function printReport(result) {
  console.log('开麦啦 PostgreSQL 生产候选演练');
  for (const check of result.checks || []) console.log(`[${check.ok ? 'OK' : 'FAIL'}] ${check.name}：${check.detail}`);
  console.log(`结果：${result.ok ? 'REHEARSAL_PASS' : 'REHEARSAL_FAIL'} · 仅表示数据库基础演练，不代表业务已上线`);
}

async function main() {
  const url = text(process.env.KM_PG_URL || process.env.DATABASE_URL, 2048);
  if (!url) {
    console.error('REHEARSAL_FAIL：未配置 KM_PG_URL/DATABASE_URL；不会把 fake pool 当成真实数据库。');
    process.exitCode = 2;
    return;
  }
  let Pool;
  try { ({ Pool } = require('pg')); } catch (_) {
    console.error('REHEARSAL_FAIL：未安装 pg 依赖。');
    process.exitCode = 2;
    return;
  }
  const ssl = String(process.env.KM_PG_SSL || '').toLowerCase() === 'require'
    ? { rejectUnauthorized: String(process.env.KM_PG_SSL_REJECT_UNAUTHORIZED || '1') !== '0' } : undefined;
  const pool = new Pool({
    connectionString: url,
    max: Math.max(2, Math.min(20, Number(process.env.KM_PG_POOL_MAX) || 4)),
    connectionTimeoutMillis: Math.max(1000, Math.min(10000, Number(process.env.KM_PG_CONNECT_TIMEOUT_MS) || 3000)),
    ssl,
  });
  try {
    const result = await runRehearsal(pool);
    printReport(result);
    process.exitCode = result.ok ? 0 : 1;
  } finally {
    await pool.end().catch(() => {});
  }
}

if (require.main === module) main().catch(error => {
  console.error(`REHEARSAL_FAIL：${text(error && error.message ? error.message : error)}`);
  process.exitCode = 1;
});

module.exports = {
  REQUIRED_COLUMNS,
  REQUIRED_UNIQUES,
  schemaDiff,
  checkSchema,
  runRehearsal,
};
