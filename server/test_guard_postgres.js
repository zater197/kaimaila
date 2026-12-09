/* PostgreSQL 守护关系资金边界：幂等、续期、余额不足和服务端投影。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_guard_a', { diamonds: 2000, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
  ['u_guard_b', { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const idempotency = new Set();
const outbox = [];
const entries = [];
const state = { platform: { guards: {} } };
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: state, version: 1 }] };
    if (q.includes('UPDATE km_state_projections')) { Object.assign(state, JSON.parse(String(params[0]))); return { rows: [] }; }
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const w = wallets.get(String(params[0])); return { rows: w ? [{ ...w }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const w = wallets.get(String(params[0]));
      if (w) { w.diamonds = Number(params[1]); w.expirable_diamonds = Number(params[2]); w.free_gift_tickets = Number(params[3]); w.expire_at = Number(params[4]) || 0; }
      return { rows: [] };
    }
    if (q.includes('FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      return { rows: idempotency.has(key) ? [{ request_key: params[1] }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.add(key); return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) { entries.push({ bucket: params[3], delta: params[4], reference: params[5] }); return { rows: [] }; }
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 守护关系事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const first = await adapter.atomicGuardSet({ fromUid: 'u_guard_a', toUid: 'u_guard_b', fromPublicId: '100001', toPublicId: '100002', days: 7, requestKey: 'guard-001', at: 1000 });
  ok(first.ok && !first.duplicate && first.cost === 700 && wallets.get('u_guard_a').diamonds === 1300,
    '首次守护在同一事务扣款并写入关系投影');
  const replay = await adapter.atomicGuardSet({ fromUid: 'u_guard_a', toUid: 'u_guard_b', days: 7, requestKey: 'guard-001', at: 2000 });
  ok(replay.ok && replay.duplicate && wallets.get('u_guard_a').diamonds === 1300,
    '守护请求重放不重复扣款或续期');
  const extend = await adapter.atomicGuardSet({ fromUid: 'u_guard_a', toUid: 'u_guard_b', days: 1, requestKey: 'guard-002', at: 2000 });
  ok(extend.ok && !extend.duplicate && wallets.get('u_guard_a').diamonds === 1200
    && extend.until > first.until, '新请求只追加有效期并保留原关系');
  const invalid = await adapter.atomicGuardSet({ fromUid: 'u_guard_a', toUid: 'u_guard_b', days: 2, requestKey: 'guard-bad', at: 3000 });
  ok(!invalid.ok && wallets.get('u_guard_a').diamonds === 1200, '非法守护时长拒绝且不动钱包');
  wallets.get('u_guard_a').diamonds = 50;
  const insufficient = await adapter.atomicGuardSet({ fromUid: 'u_guard_a', toUid: 'u_guard_b', days: 1, requestKey: 'guard-003', at: 3000 });
  ok(!insufficient.ok && insufficient.err === '钻石不足' && wallets.get('u_guard_a').diamonds === 50,
    '余额不足拒绝且不写成功幂等');
  const guard = state.platform.guards['u_guard_a|u_guard_b'];
  ok(guard && guard.from === 'u_guard_a' && guard.to === 'u_guard_b' && guard.until === extend.until,
    '服务端投影保留内部关系状态且客户端无需接收内部键');
  ok(outbox.some(x => x.ref === 'guard_set:u_guard_a|u_guard_b:guard-001')
    && outbox.some(x => x.ref === 'guard_set:u_guard_a|u_guard_b:guard-002')
    && entries.some(x => x.bucket === 'diamonds' && x.delta === -700),
    '守护扣款写入 outbox 和不可变流水');
  console.log(`\n结果: ${pass}/7`);
})().catch(error => { console.error(error); process.exitCode = 1; });
