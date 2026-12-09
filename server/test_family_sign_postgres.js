/* PostgreSQL 联盟签到事务：签到、联盟币、个人任务/活跃度、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { platform: {
  families: { f_sign: { id: 'f_sign', name: '签到联盟', members: ['u_sign', 'u_member'] } },
  familyTasks: { f_sign: { day: '2026-12-09', coins: 0, signins: {}, members: {}, spins: 0 } },
  profiles: { u_sign: { activity: 0, activityPoints: 0, gloryExp: 0,
    mission: { day: '2026-12-09', done: {}, claimed: {}, random: [] } } },
} };
const idempotency = new Map();
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) {
      return { rows: [{ payload: clone(state), version: 1 }] };
    }
    if (q.includes('UPDATE km_state_projections')) {
      const next = JSON.parse(String(params[0]));
      state.platform = next.platform;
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
    if (q.includes('INSERT INTO km_event_outbox')) {
      outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) });
      return { rows: [] };
    }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 联盟签到事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedFamilyState = clone(state.platform.familyTasks.f_sign);
  const nextFamilyState = clone(expectedFamilyState);
  nextFamilyState.signins.u_sign = 1000;
  nextFamilyState.members.u_sign = { done: { sign: 1 }, claimed: { sign: 1000 } };
  nextFamilyState.coins = 3;
  const expectedProfile = clone(state.platform.profiles.u_sign);
  const nextProfile = clone(expectedProfile);
  nextProfile.activity = 2; nextProfile.activityPoints = 2; nextProfile.gloryExp = 2;
  nextProfile.mission.done.familySign = 1;
  const input = { uid: 'u_sign', publicId: '202601', familyId: 'f_sign', requestKey: 'family_sign_001',
    expectedFamilyState, nextFamilyState, expectedProfile, nextProfile, at: 1000,
    response: { ok: true, requestId: 'family_sign_001' } };
  const first = await adapter.atomicFamilySign(input);
  ok(first.ok && !first.duplicate && first.familyState.coins === 3, '签到与联盟币同事务保存');
  ok(state.platform.familyTasks.f_sign.signins.u_sign === 1000
    && state.platform.familyTasks.f_sign.members.u_sign.claimed.sign === 1000,
  '签到状态与任务领取标记同事务保存');
  ok(state.platform.profiles.u_sign.activity === 2 && state.platform.profiles.u_sign.mission.done.familySign === 1,
    '个人活跃度和每日任务同事务保存');
  ok(outbox[0].ref === 'family_sign:f_sign:family_sign_001'
    && outbox[0].payload.publicId === '202601', '签到 outbox 带公开身份');
  const replay = await adapter.atomicFamilySign(input);
  ok(replay.ok && replay.duplicate && idempotency.size === 1, '签到重放不重复落库');
  const stale = await adapter.atomicFamilySign({ ...input, requestKey: 'family_sign_002', expectedFamilyState });
  ok(!stale.ok && /状态已变化|已经签到/.test(stale.err), '旧签到状态不能覆盖新状态');
  const invalid = await adapter.atomicFamilySign({ ...input, requestKey: 'bad', nextFamilyState: clone(expectedFamilyState) });
  ok(!invalid.ok && /参数无效/.test(invalid.err), '服务端拒绝无效签到请求');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
