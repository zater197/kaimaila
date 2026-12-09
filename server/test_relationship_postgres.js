/* PostgreSQL 关系申请事务：申请、接受、拒绝、并发窗口、幂等和公开 outbox。 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));
const digest = value => crypto.createHash('sha256').update(JSON.stringify(clone(value) || {})).digest('hex').slice(0, 64);

const pair = 'u_a|u_b';
const pair2 = 'u_c|u_d';
const state = {
  follows: { u_a: ['u_b'], u_b: ['u_a'], u_c: ['u_d'], u_d: ['u_c'] },
  blocks: {},
  platform: {
    profiles: {
      u_a: { publicId: '530001' }, u_b: { publicId: '530002' },
      u_c: { publicId: '530003' }, u_d: { publicId: '530004' },
    },
    publicIds: { byUid: { u_a: '530001', u_b: '530002', u_c: '530003', u_d: '530004' } },
    relations: { [pair]: { score: 520 }, [pair2]: { score: 199 } },
    bonds: {},
  },
};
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
      state.follows = next.follows;
      state.blocks = next.blocks;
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
  console.log('==== PostgreSQL 关系申请事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const pending = { key: pair, requester: 'u_a', target: 'u_b', type: 'cp', status: 'pending', createdAt: 1000, expiresAt: 0 };
  const applyInput = { uid: 'u_a', publicId: '530001', targetUid: 'u_b', targetPublicId: '530002',
    action: 'apply', type: 'cp', bondKey: pair, requestKey: 'relation_apply_001',
    expectedBondsDigest: digest(state.platform.bonds), expectedBond: null, nextBond: pending, at: 1000,
    response: { ok: true, action: 'apply', targetPublicId: '530002' } };
  const applied = await adapter.atomicRelationshipAction(applyInput);
  ok(applied.ok && !applied.duplicate && state.platform.bonds[pair].status === 'pending', '关系申请进入事务投影');
  ok(outbox[0].ref === 'relationship:apply:' + pair + ':relation_apply_001'
    && outbox[0].payload.publicId === '530001' && outbox[0].payload.targetPublicId === '530002'
    && !outbox[0].payload.uid, '关系 outbox 只发公开身份');
  const replay = await adapter.atomicRelationshipAction(applyInput);
  ok(replay.ok && replay.duplicate && state.platform.bonds[pair].status === 'pending', '关系申请重放不重复写入');

  const active = { ...pending, status: 'active', acceptedAt: 2000, expiresAt: 2000 + 30 * 86400000 };
  const accepted = await adapter.atomicRelationshipAction({ uid: 'u_b', publicId: '530002', targetUid: 'u_a', targetPublicId: '530001',
    action: 'accept', type: 'cp', bondKey: pair, requestKey: 'relation_accept_001',
    expectedBondsDigest: digest(state.platform.bonds), expectedBond: clone(state.platform.bonds[pair]), nextBond: active, at: 2000,
    response: { ok: true, action: 'accept', targetPublicId: '530001' } });
  ok(accepted.ok && state.platform.bonds[pair].status === 'active', '关系接受原子激活 CP');
  const stale = await adapter.atomicRelationshipAction({ ...applyInput, requestKey: 'relation_apply_stale' });
  ok(!stale.ok && /状态已变化|确认关系/.test(stale.err), '旧关系窗口不能覆盖已激活关系');

  const pending2 = { key: pair2, requester: 'u_c', target: 'u_d', type: 'brother', status: 'pending', createdAt: 3000, expiresAt: 0 };
  const applied2 = await adapter.atomicRelationshipAction({ uid: 'u_c', publicId: '530003', targetUid: 'u_d', targetPublicId: '530004',
    action: 'apply', type: 'brother', bondKey: pair2, requestKey: 'relation_apply_002',
    expectedBondsDigest: digest(state.platform.bonds), expectedBond: null, nextBond: pending2, at: 3000, response: { ok: true } });
  ok(applied2.ok && state.platform.bonds[pair2].type === 'brother', '兄弟关系申请使用同一事务边界');
  const rejected = await adapter.atomicRelationshipAction({ uid: 'u_d', publicId: '530004', targetUid: 'u_c', targetPublicId: '530003',
    action: 'reject', type: 'brother', bondKey: pair2, requestKey: 'relation_reject_001',
    expectedBondsDigest: digest(state.platform.bonds), expectedBond: clone(state.platform.bonds[pair2]), nextBond: null, at: 4000, response: { ok: true } });
  ok(rejected.ok && !state.platform.bonds[pair2], '关系拒绝原子删除待确认关系');
  ok(idempotency.size === 4 && outbox.length === 4, '关系三类操作幂等与 outbox 一一对应');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
