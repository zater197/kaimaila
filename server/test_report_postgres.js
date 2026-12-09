/* PostgreSQL 举报事务：用户举报、动态举报、身份校验、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = {
  users: { u_me: { publicId: '202620' }, u_other: { publicId: '202621' } },
  moments: [{ id: 'm_001', from: 'u_other', name: '乙', text: '动态', time: 1000,
    likes: [], comments: [], moderation: null }],
  reports: [], platform: { publicIds: { byUid: { u_me: '202620', u_other: '202621' } } },
};
const idempotency = new Map();
const outbox = [];
let userUpserts = 0;
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) { userUpserts++; return { rows: [] }; }
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) {
      return { rows: [{ payload: clone(state), version: 1 }] };
    }
    if (q.includes('UPDATE km_state_projections')) {
      const next = JSON.parse(String(params[0]));
      Object.keys(state).forEach(key => delete state[key]);
      Object.assign(state, next);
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
  console.log('==== PostgreSQL 举报事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const userInput = { uid: 'u_me', publicId: '202620', targetRef: 'u_other', targetPublicId: '202621',
    requestKey: 'rp_user_test_01', reason: '骚扰辱骂', context: '私聊', roomId: 'room_1',
    category: 'user', source: 'user_report', risk: 'review', response: { ok: true }, at: 1000 };
  const userReport = await adapter.atomicReportCreate(userInput);
  ok(userReport.ok && !userReport.duplicate && state.reports.length === 1, '用户举报写入服务端投影');
  ok(outbox[0] && outbox[0].payload.publicId === '202620' && outbox[0].payload.targetPublicId === '202621'
    && !Object.prototype.hasOwnProperty.call(outbox[0].payload, 'uid')
    && !Object.prototype.hasOwnProperty.call(outbox[0].payload, 'targetRef'), '举报 outbox 只记录公开身份');
  const replay = await adapter.atomicReportCreate(userInput);
  ok(replay.ok && replay.duplicate && state.reports.length === 1, '用户举报重放不重复创建');

  const momentInput = { uid: 'u_me', publicId: '202620', targetRef: 'moment:m_001', targetPublicId: '202621',
    requestKey: 'rp_moment_test_01', reason: '动态举报：诈骗引流', context: '广场动态', category: 'moment',
    source: 'user_report', risk: 'review', response: { ok: true }, at: 2000 };
  const momentReport = await adapter.atomicReportCreate(momentInput);
  ok(momentReport.ok && !momentReport.duplicate && state.reports.length === 2, '动态举报写入服务端投影');
  ok(outbox.filter(item => item.payload && item.payload.targetPublicId === '202621').length === 2,
    '用户和动态举报各写一次审核事件');
  const forged = await adapter.atomicReportCreate({ ...userInput, requestKey: 'rp_forged_01', publicId: '999999' });
  ok(!forged.ok && /身份映射/.test(forged.err), '服务端拒绝伪造举报人身份');
  const wrongOwner = await adapter.atomicReportCreate({ ...momentInput, requestKey: 'rp_wrong_owner_01', targetPublicId: '999999' });
  ok(!wrongOwner.ok && /身份映射/.test(wrongOwner.err), '服务端拒绝伪造动态作者身份');
  const missingTarget = await adapter.atomicReportCreate({ ...userInput, targetRef: 'u_missing',
    targetPublicId: '202622', requestKey: 'rp_missing_target_01' });
  ok(!missingTarget.ok && /身份映射/.test(missingTarget.err) && userUpserts === 3,
    '不存在的目标被拒且不创建身份映射副作用');
  ok(idempotency.size === 2 && userUpserts === 3, '举报幂等键唯一且伪造身份未触发用户 upsert');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
