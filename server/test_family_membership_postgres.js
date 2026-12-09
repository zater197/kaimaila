/* PostgreSQL 联盟创建/加入事务：资格、满员、跨联盟、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));
const state = { platform: {
  profiles: { u_create: { noble: true }, u_join: {}, u_cross: {} },
  families: { f_join_12345678: { id: 'f_join_12345678', name: '已有联盟', host: 'u_host', members: ['u_host'], gold: 0, coins: 0, active: 0 } },
  familyTasks: {}, familyMembershipRequests: {},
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
  console.log('==== PostgreSQL 联盟创建/加入事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const createInput = { uid: 'u_create', publicId: '510001', familyId: 'f_create_12345678', name: '星光联盟',
    requestKey: 'family_create_001', at: 1000, response: { ok: true, id: 'f_create_12345678', name: '星光联盟' } };
  const created = await adapter.atomicFamilyCreate(createInput);
  ok(created.ok && !created.duplicate && created.family.host === 'u_create', '贵族创建联盟与成员投影同事务保存');
  ok(created.familyTask && created.familyTask.coins === 0 && state.platform.familyTasks.f_create_12345678,
    '创建联盟同时初始化任务投影');
  ok(outbox[0].ref === 'family_create:u_create:family_create_001'
    && outbox[0].payload.publicId === '510001' && !outbox[0].payload.uid, '创建 outbox 只发公开身份引用');
  const replay = await adapter.atomicFamilyCreate(createInput);
  ok(replay.ok && replay.duplicate && Object.keys(state.platform.families).length === 2, '创建请求重放不重复建联盟');
  const sameRequestOtherUser = await adapter.atomicFamilyCreate({ ...createInput, uid: 'u_cross', publicId: '510003' });
  ok(!sameRequestOtherUser.ok && /资格已变化/.test(sameRequestOtherUser.err), '不同用户复用请求号不会越权复用联盟编号');

  const expectedFamily = clone(state.platform.families.f_join_12345678);
  const nextFamily = clone(expectedFamily); nextFamily.members.push('u_join');
  const joinInput = { uid: 'u_join', publicId: '510002', familyId: 'f_join_12345678', requestKey: 'family_join_001',
    expectedFamily, nextFamily, at: 1000, response: { ok: true, id: 'f_join_12345678', name: '已有联盟' } };
  const joined = await adapter.atomicFamilyJoin(joinInput);
  ok(joined.ok && !joined.duplicate && joined.responsePayload.members === 2, '加入联盟按服务端计划提交成员变更');
  ok(state.platform.families.f_join_12345678.members.includes('u_join'), '加入成员进入服务端联盟投影');
  ok(outbox.some(x => x.ref === 'family_join:f_join_12345678:u_join:family_join_001'), '加入联盟写入公开 outbox');
  const joinReplay = await adapter.atomicFamilyJoin(joinInput);
  ok(joinReplay.ok && joinReplay.duplicate && state.platform.families.f_join_12345678.members.length === 2,
    '加入请求重放不重复追加成员');
  const stale = await adapter.atomicFamilyJoin({ ...joinInput, requestKey: 'family_join_002' });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧联盟成员窗口不能覆盖新状态');
  const cross = await adapter.atomicFamilyJoin({ ...joinInput, uid: 'u_create', publicId: '510001', requestKey: 'family_join_003' });
  ok(!cross.ok && /状态已变化/.test(cross.err), '已有其它联盟成员不能跨联盟加入');
  ok(idempotency.size === 2, '创建与加入请求各自唯一幂等');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
