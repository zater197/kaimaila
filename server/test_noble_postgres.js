/* PostgreSQL 贵族首开事务边界：幂等、永久钻扣款、爵位投影和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_noble', { diamonds: 12000, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
  ['u_empty', { diamonds: 100, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const idempotency = new Set();
const outbox = [];
const entries = [];
const state = { platform: { profiles: {} } };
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
  console.log('==== PostgreSQL 贵族首开事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const first = await adapter.atomicNobleOpen({ uid: 'u_noble', publicId: '100101', cost: 6000, requestKey: 'noble-001', at: 1000 });
  ok(first.ok && !first.duplicate && first.noble && first.nobleExp === 6000
    && first.signCards === 2 && wallets.get('u_noble').diamonds === 6000,
    '首开在同一事务扣永久钻并写入爵位与签到卡投影');
  const replay = await adapter.atomicNobleOpen({ uid: 'u_noble', cost: 6000, requestKey: 'noble-001', at: 2000 });
  ok(replay.ok && replay.duplicate && wallets.get('u_noble').diamonds === 6000
    && state.platform.profiles.u_noble.sign.cards === 2,
    '同一请求重放不重复扣款或重复发卡');
  const badCost = await adapter.atomicNobleOpen({ uid: 'u_noble', cost: 1, requestKey: 'noble-002' });
  ok(!badCost.ok && wallets.get('u_noble').diamonds === 6000, '客户端伪造价格被服务端拒绝');
  const already = await adapter.atomicNobleOpen({ uid: 'u_noble', cost: 6000, requestKey: 'noble-003' });
  ok(!already.ok && already.err === '已经是贵族' && wallets.get('u_noble').diamonds === 6000,
    '已开通贵族不能再次购买');
  const insufficient = await adapter.atomicNobleOpen({ uid: 'u_empty', cost: 6000, requestKey: 'noble-004' });
  ok(!insufficient.ok && insufficient.err === '钻石不足，需6000' && wallets.get('u_empty').diamonds === 100,
    '余额不足拒绝且不写成功幂等');
  ok(state.platform.profiles.u_noble.noble === true && state.platform.profiles.u_noble.nobleExp === 6000,
    '服务端投影保留贵族状态和经验');
  ok(outbox.some(x => x.ref === 'noble_open:u_noble:noble-001')
    && entries.some(x => x.bucket === 'diamonds' && x.delta === -6000),
    '贵族扣款写入 outbox 和不可变流水');
  console.log(`\n结果: ${pass}/7`);
})().catch(error => { console.error(error); process.exitCode = 1; });
