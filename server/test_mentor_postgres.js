/* PostgreSQL 师徒出师事务：关系状态、一次性毕业标记、限时钻、幂等、流水和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_mentor', { diamonds: 2, expirable_diamonds: 3, free_gift_tickets: 0, expire_at: 9000000000 }],
]);
const state = { platform: {
  mentors: { u_mentor: { level: 0, exp: 50, apprentices: ['u_apprentice'],
    since: { u_apprentice: 1 }, accepted: { u_apprentice: true }, graduated: [] } },
  mentorGraduates: {},
} };
const idempotency = new Map();
const entries = [];
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) {
      return { rows: [{ payload: clone(state), version: 1 }] };
    }
    if (q.includes('UPDATE km_state_projections')) {
      const next = JSON.parse(String(params[0]));
      state.platform = next.platform;
      return { rows: [] };
    }
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const wallet = wallets.get(String(params[0]));
      return { rows: wallet ? [{ ...wallet }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const wallet = wallets.get(String(params[0]));
      if (wallet) {
        wallet.diamonds = Number(params[1]);
        wallet.expirable_diamonds = Number(params[2]);
        wallet.free_gift_tickets = Number(params[3]);
        wallet.expire_at = Number(params[4]) || 0;
      }
      return { rows: [] };
    }
    if (q.includes('SELECT response_payload FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      const row = idempotency.get(key);
      return { rows: row ? [{ response_payload: clone(row.response) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.set(key, { response: JSON.parse(String(params[4])) });
      return { rows: [{ request_key: params[2] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) {
      entries.push({ bucket: 'expirable', delta: params[3], reference: params[4], metadata: JSON.parse(String(params[5])) });
      return { rows: [] };
    }
    if (q.includes('INSERT INTO km_event_outbox')) {
      outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) });
      return { rows: [] };
    }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 师徒出师事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedMentor = clone(state.platform.mentors.u_mentor);
  const nextMentor = clone(expectedMentor);
  nextMentor.apprentices = [];
  nextMentor.graduated = ['u_apprentice'];
  nextMentor.exp = 100;
  const input = { uid: 'u_mentor', publicId: '101001', mentorId: 'u_mentor', apprenticeId: 'u_apprentice',
    apprenticePublicId: '101002', requestKey: 'mentor_done_001', expectedMentor, nextMentor,
    expectedGraduated: false, nextGraduated: true, amount: 100, at: 1000,
    response: { ok: true, exp: 100, level: 1, rewardDiamonds: 100, requestId: 'mentor_done_001' } };
  const first = await adapter.atomicMentorComplete(input);
  ok(first.ok && !first.duplicate && first.wallet.expirable === 103, '出师奖励进入限时钻桶');
  ok(state.platform.mentors.u_mentor.apprentices.length === 0 && state.platform.mentors.u_mentor.exp === 100,
    '师徒关系和师父经验同事务保存');
  ok(state.platform.mentorGraduates.u_apprentice === true, '全局毕业标记同事务保存');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 100), '出师写入不可变流水');
  ok(outbox.some(x => x.ref === 'mentor_complete:u_mentor:u_apprentice:mentor_done_001'),
    '出师写入专用 outbox');
  ok(outbox.find(x => x.ref === 'mentor_complete:u_mentor:u_apprentice:mentor_done_001').payload.apprenticePublicId === '101002',
    '出师 outbox 只记录公开身份');
  const replay = await adapter.atomicMentorComplete(input);
  ok(replay.ok && replay.duplicate && wallets.get('u_mentor').expirable_diamonds === 103,
    '出师重放不重复发奖');
  const stale = await adapter.atomicMentorComplete({ ...input, requestKey: 'mentor_done_002',
    expectedMentor: { exp: 50, apprentices: ['u_apprentice'] } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧师徒状态不能覆盖已出师状态');
  const invalidPlan = await adapter.atomicMentorComplete({ ...input, requestKey: 'mentor_done_003',
    expectedMentor: clone(state.platform.mentors.u_mentor), nextMentor: { ...clone(state.platform.mentors.u_mentor), graduated: ['u_apprentice'], exp: 151 }, amount: 100 });
  ok(!invalidPlan.ok && /状态已变化|计划已失效/.test(invalidPlan.err), '服务端校验出师状态变更计划');
  ok(idempotency.size === 1, '出师按请求号唯一幂等');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
