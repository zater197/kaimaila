/* PostgreSQL 联盟成员治理事务：管理员、踢出、退出、权限和幂等。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));
const state = { platform: {
  profiles: {
    u_host: { publicId: '520001' }, u_admin: { publicId: '520002' },
    u_member: { publicId: '520003' }, u_other: { publicId: '520004' },
  },
  publicIds: { byUid: { u_host: '520001', u_admin: '520002', u_member: '520003', u_other: '520004' } },
  families: { f_govern_12345678: { id: 'f_govern_12345678', name: '治理联盟', host: 'u_host',
    members: ['u_host', 'u_admin', 'u_member', 'u_other'], admins: [], gold: 0, coins: 0, active: 0 } },
  familyMembershipRequests: {},
} };
const idempotency = new Map();
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: clone(state), version: 1 }] };
    if (q.includes('UPDATE km_state_projections')) { state.platform = JSON.parse(String(params[0])).platform; return { rows: [] }; }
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
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 联盟成员治理事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const familyId = 'f_govern_12345678';
  const expectedAdd = clone(state.platform.families[familyId]);
  const nextAdd = clone(expectedAdd); nextAdd.admins = ['u_admin'];
  const addInput = { uid: 'u_host', publicId: '520001', familyId, action: 'admin_add', targetUid: 'u_admin', targetPublicId: '520002',
    requestKey: 'family_admin_add_001', expectedFamily: expectedAdd, nextFamily: nextAdd, at: 1000,
    response: { ok: true, familyId, action: 'admin_add', targetPublicId: '520002' } };
  const added = await adapter.atomicFamilyMemberAction(addInput);
  ok(added.ok && !added.duplicate && state.platform.families[familyId].admins[0] === 'u_admin', '房主设置管理员进入事务投影');
  ok(outbox[0].ref === 'family_member:' + familyId + ':family_admin_add_001'
    && outbox[0].payload.publicId === '520001' && outbox[0].payload.targetPublicId === '520002'
    && !outbox[0].payload.uid, '成员治理 outbox 只发公开身份');

  const expectedKick = clone(state.platform.families[familyId]);
  const nextKick = clone(expectedKick); nextKick.members = nextKick.members.filter(x => x !== 'u_other');
  const kickInput = { uid: 'u_admin', publicId: '520002', familyId, action: 'kick', targetUid: 'u_other', targetPublicId: '520004',
    requestKey: 'family_admin_kick_001', expectedFamily: expectedKick, nextFamily: nextKick, at: 1000,
    response: { ok: true, familyId, action: 'kick', targetPublicId: '520004' } };
  const kicked = await adapter.atomicFamilyMemberAction(kickInput);
  ok(kicked.ok && state.platform.families[familyId].members.indexOf('u_other') < 0, '联盟管理员可以踢出普通成员');
  const replay = await adapter.atomicFamilyMemberAction(kickInput);
  ok(replay.ok && replay.duplicate && state.platform.families[familyId].members.indexOf('u_other') < 0, '踢出请求重放不重复变更');

  const denied = await adapter.atomicFamilyMemberAction({ ...kickInput, uid: 'u_member', publicId: '520003', targetUid: 'u_admin', targetPublicId: '520002', requestKey: 'family_bad_kick_001' });
  ok(!denied.ok && /权限/.test(denied.err), '普通成员不能执行踢出');

  const expectedLeave = clone(state.platform.families[familyId]);
  const nextLeave = clone(expectedLeave); nextLeave.members = nextLeave.members.filter(x => x !== 'u_member');
  const leaveInput = { uid: 'u_member', publicId: '520003', familyId, action: 'leave', targetUid: 'u_member', targetPublicId: '520003',
    requestKey: 'family_leave_001', expectedFamily: expectedLeave, nextFamily: nextLeave, at: 1000,
    response: { ok: true, familyId, action: 'leave', targetPublicId: '520003' } };
  const left = await adapter.atomicFamilyMemberAction(leaveInput);
  ok(left.ok && state.platform.families[familyId].members.indexOf('u_member') < 0, '普通成员退出联盟可落库');
  ok(idempotency.size === 3 && outbox.length === 3, '成员治理幂等与 outbox 一一对应');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
