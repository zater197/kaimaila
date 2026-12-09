/* PostgreSQL 双币兑换事务边界：永久钻扣款、金币投影和幂等。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_exchange', { diamonds: 1200, expirable_diamonds: 300, free_gift_tickets: 0, expire_at: 4102444800000 }],
  ['u_exchange_empty', { diamonds: 2, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const idempotency = new Set();
const outbox = [];
const entries = [];
const state = { platform: { profiles: { u_exchange: { gold: 500 } } } };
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
  console.log('==== PostgreSQL 双币兑换事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const first = await adapter.atomicExchange({ uid: 'u_exchange', publicId: '100301', diamonds: 10, requestKey: 'exchange-001', at: 1000 });
  ok(first.ok && !first.duplicate && first.diamonds === 1190 && first.gold === 1500
    && wallets.get('u_exchange').expirable_diamonds === 300,
    '兑换在同一事务扣永久钻并增加金币，限时钻保持不动');
  const replay = await adapter.atomicExchange({ uid: 'u_exchange', publicId: '100301', diamonds: 10, requestKey: 'exchange-001', at: 2000 });
  ok(replay.ok && replay.duplicate && wallets.get('u_exchange').diamonds === 1190
    && state.platform.profiles.u_exchange.gold === 1500,
    '同一兑换请求重放不重复扣款或增加金币');
  const invalid = await adapter.atomicExchange({ uid: 'u_exchange', publicId: '100301', diamonds: 0, requestKey: 'exchange-002' });
  ok(!invalid.ok && wallets.get('u_exchange').diamonds === 1190, '非法兑换数量拒绝且不动钱包');
  const insufficient = await adapter.atomicExchange({ uid: 'u_exchange_empty', publicId: '100302', diamonds: 3, requestKey: 'exchange-003' });
  ok(!insufficient.ok && insufficient.err === '钻石不足' && wallets.get('u_exchange_empty').diamonds === 2,
    '余额不足拒绝且不写成功幂等');
  const second = await adapter.atomicExchange({ uid: 'u_exchange', publicId: '100301', diamonds: 5, requestKey: 'exchange-004', at: 3000 });
  ok(second.ok && !second.duplicate && second.diamonds === 1185 && second.gold === 2000,
    '新请求按服务端固定汇率继续兑换');
  ok(state.platform.profiles.u_exchange.gold === 2000, '服务端平台投影保留金币余额');
  ok(outbox.some(x => x.ref === 'wallet_exchange:u_exchange:exchange-001')
    && entries.some(x => x.bucket === 'wallet' && x.delta === -10),
    '兑换写入 outbox 和不可变钱包流水');
  console.log(`\n结果: ${pass}/7`);
})().catch(error => { console.error(error); process.exitCode = 1; });
