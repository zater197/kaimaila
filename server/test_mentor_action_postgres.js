/* PostgreSQL 师徒申请/接受事务：权限、身份映射、关系投影、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { platform: {
  publicIds: { byUid: { u_mentor: '201001', u_apprentice: '201002' } },
  profiles: { u_mentor: { publicId: '201001', gloryExp: 100 }, u_apprentice: { publicId: '201002', gloryExp: 0 } },
  mentors: {}, mentorGraduates: {}, mentorActionRequests: {}, relations: {},
} };
const idempotency = new Map();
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
    if (q.includes('SELECT response_payload FROM km_idempotency_keys')) {
      const key = [params[0], params[1], params[2]].map(String).join('|');
      const row = idempotency.get(key);
      return { rows: row ? [{ response_payload: clone(row.response) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = [params[0], params[1], params[2]].map(String).join('|');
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
  console.log('==== PostgreSQL 师徒申请/接受事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedMentor = { level: 0, exp: 0, apprentices: [], since: {}, accepted: {}, graduated: [] };
  const nextMentor = clone(expectedMentor);
  nextMentor.apprentices.push('u_apprentice');
  nextMentor.since.u_apprentice = 1000;
  nextMentor.accepted.u_apprentice = false;
  const nextRelation = { a: 'u_mentor', b: 'u_apprentice', score: 0, days: 0, last: '', signedIn: '', giftSent: 0, giftRecv: 0 };
  const applyInput = { uid: 'u_mentor', publicId: '201001', mentorId: 'u_mentor', mentorPublicId: '201001',
    apprenticeId: 'u_apprentice', apprenticePublicId: '201002', action: 'apply', requestKey: 'mentor_apply_001',
    expectedMentor, nextMentor, expectedRelation: null, nextRelation, expectedGraduated: false,
    response: { ok: true, apprentices: 1, requestId: 'mentor_apply_001' }, at: 1000 };
  const applied = await adapter.atomicMentorAction(applyInput);
  ok(applied.ok && !applied.duplicate && applied.mentor.apprentices.includes('u_apprentice'), '申请写入师徒投影');
  ok(state.platform.relations['u_apprentice|u_mentor'] && state.platform.mentors.u_mentor.accepted.u_apprentice === false,
    '申请同时初始化关系和待确认状态');
  ok(outbox.some(x => x.ref === 'mentor:apply:u_mentor:u_apprentice:mentor_apply_001'
    && x.payload.mentorPublicId === '201001'), '申请 outbox 只记录公开身份');
  const replay = await adapter.atomicMentorAction(applyInput);
  ok(replay.ok && replay.duplicate && state.platform.mentors.u_mentor.apprentices.length === 1,
    '申请重放不重复增加徒弟');

  const expectedAccepted = clone(state.platform.mentors.u_mentor);
  const nextAccepted = clone(expectedAccepted);
  nextAccepted.accepted.u_apprentice = true;
  const acceptInput = { uid: 'u_apprentice', publicId: '201002', mentorId: 'u_mentor', mentorPublicId: '201001',
    apprenticeId: 'u_apprentice', apprenticePublicId: '201002', action: 'accept', requestKey: 'mentor_accept_001',
    expectedMentor: expectedAccepted, nextMentor: nextAccepted, expectedGraduated: false,
    response: { ok: true, mentor: 'u_mentor', requestId: 'mentor_accept_001' }, at: 2000 };
  const accepted = await adapter.atomicMentorAction(acceptInput);
  ok(accepted.ok && !accepted.duplicate && state.platform.mentors.u_mentor.accepted.u_apprentice === true,
    '徒弟确认同事务保存');
  ok(outbox.some(x => x.ref === 'mentor:accept:u_mentor:u_apprentice:mentor_accept_001'), '确认写入专用 outbox');
  const stale = await adapter.atomicMentorAction({ ...applyInput, requestKey: 'mentor_apply_002' });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧师徒状态不能覆盖已确认关系');
  const forged = await adapter.atomicMentorAction({ ...acceptInput, requestKey: 'mentor_accept_002', publicId: '999999' });
  ok(!forged.ok && /身份映射/.test(forged.err), '服务端拒绝伪造公开身份');
  ok(idempotency.size === 2, '申请和确认各自按请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
