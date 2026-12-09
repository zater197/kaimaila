/* PostgreSQL 联盟任务进度事务：进度、达标联盟币、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { platform: {
  families: { f_task: { id: 'f_task', name: '任务联盟', members: ['u_task', 'u_member'] } },
  familyTasks: { f_task: { day: '2026-12-09', coins: 0, signins: {},
    members: { u_task: { done: {}, claimed: {} } }, spins: 0 } },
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
  console.log('==== PostgreSQL 联盟任务事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expected1 = clone(state.platform.familyTasks.f_task);
  const next1 = clone(expected1); next1.members.u_task.done.like = 1;
  const firstInput = { uid: 'u_task', publicId: '303001', familyId: 'f_task', taskId: 'like', delta: 1,
    requestKey: 'family_task_001', expectedFamilyState: expected1, nextFamilyState: next1,
    response: { ok: true, requestId: 'family_task_001' }, at: 1000 };
  const first = await adapter.atomicFamilyTaskTick(firstInput);
  ok(first.ok && first.responsePayload.progress === 1 && first.responsePayload.coins === 0,
    '联盟任务进度同事务保存');
  const expected2 = clone(state.platform.familyTasks.f_task);
  const next2 = clone(expected2); next2.members.u_task.done.like = 3;
  next2.members.u_task.claimed.like = 3000; next2.coins = 3;
  const second = await adapter.atomicFamilyTaskTick({ ...firstInput, requestKey: 'family_task_002', delta: 2,
    expectedFamilyState: expected2, nextFamilyState: next2, at: 3000,
    response: { ok: true, requestId: 'family_task_002' } });
  ok(second.ok && second.responsePayload.progress === 3 && second.responsePayload.coins === 3,
    '任务达标只发一次联盟币');
  ok(outbox.length === 2 && outbox[1].payload.publicId === '303001', '任务 outbox 带公开身份');
  const replay = await adapter.atomicFamilyTaskTick(firstInput);
  ok(replay.ok && replay.duplicate && state.platform.familyTasks.f_task.coins === 3,
    '联盟任务重放不重复加币');
  const forged = clone(state.platform.familyTasks.f_task); forged.coins = 999;
  const invalid = await adapter.atomicFamilyTaskTick({ ...firstInput, requestKey: 'family_task_003',
    expectedFamilyState: clone(state.platform.familyTasks.f_task), nextFamilyState: forged });
  ok(!invalid.ok && /计划已失效/.test(invalid.err), '服务端拒绝伪造联盟币');
  const stale = await adapter.atomicFamilyTaskTick({ ...firstInput, requestKey: 'family_task_004',
    expectedFamilyState: expected1, nextFamilyState: next1 });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧任务状态不能覆盖新进度');
  ok(idempotency.size === 2, '联盟任务请求号唯一幂等');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
