/* PostgreSQL 婚礼状态机事务：创建、请柬、角色确认、仪式启动和幂等。 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));
const digest = value => crypto.createHash('sha256').update(JSON.stringify(clone(value) || {})).digest('hex').slice(0, 64);
const weddingId = 'wed_pg_12345678';
const state = {
  follows: { u_a: ['u_b', 'u_o'], u_b: ['u_a'], u_o: ['u_a'] }, blocks: {},
  platform: {
    profiles: { u_a: { publicId: '540001' }, u_b: { publicId: '540002' }, u_o: { publicId: '540003' } },
    publicIds: { byUid: { u_a: '540001', u_b: '540002', u_o: '540003' } },
    bonds: { 'u_a|u_b': { key: 'u_a|u_b', requester: 'u_a', target: 'u_b', type: 'cp', status: 'active', expiresAt: 0 } },
    weddings: {},
  },
};
const idempotency = new Map();
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: clone(state), version: 1 }] };
    if (q.includes('UPDATE km_state_projections')) {
      const next = JSON.parse(String(params[0])); state.platform = next.platform; state.follows = next.follows; state.blocks = next.blocks;
      return { rows: [] };
    }
    if (q.includes('SELECT response_payload FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      const row = idempotency.get(key); return { rows: row ? [{ response_payload: clone(row.response) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.set(key, { response: JSON.parse(String(params[4])) }); return { rows: [{ request_key: params[2] }] };
    }
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 婚礼状态机事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const createdWedding = { id: weddingId, bondKey: 'u_a|u_b', pair: ['u_a', 'u_b'], status: 'planning', createdAt: 1000,
    ceremonyRoomId: '', startedAt: 0, roles: {}, invites: {} };
  const createInput = { actorUid: 'u_a', uid: 'u_a', publicId: '540001', action: 'create', weddingId,
    requestKey: 'wedding_create_001', expectedWeddingsDigest: digest(state.platform.weddings), expectedWedding: null,
    nextWedding: createdWedding, at: 1000, response: { ok: true } };
  const created = await adapter.atomicWeddingAction(createInput);
  ok(created.ok && !created.duplicate && state.platform.weddings[weddingId].status === 'planning', '婚礼计划创建进入事务投影');
  ok(outbox[0].payload.actorPublicId === '540001' && !outbox[0].payload.uid, '婚礼 outbox 只发公开身份');
  const replay = await adapter.atomicWeddingAction(createInput);
  ok(replay.ok && replay.duplicate, '婚礼创建重放不重复创建');

  const invited = clone(state.platform.weddings[weddingId]);
  invited.invites.u_o = { uid: 'u_o', role: 'officiant', invitedBy: 'u_a', status: 'pending', at: 2000 };
  const invite = await adapter.atomicWeddingAction({ actorUid: 'u_a', uid: 'u_a', publicId: '540001', action: 'invite', weddingId,
    targetUid: 'u_o', targetPublicId: '540003', role: 'officiant', requestKey: 'wedding_invite_001',
    expectedWeddingsDigest: digest(state.platform.weddings), expectedWedding: clone(state.platform.weddings[weddingId]), nextWedding: invited, at: 2000,
    response: { ok: true } });
  ok(invite.ok && state.platform.weddings[weddingId].invites.u_o.status === 'pending', '主持人请柬进入事务投影');

  const responded = clone(state.platform.weddings[weddingId]);
  responded.invites.u_o = { ...responded.invites.u_o, status: 'accepted', respondedAt: 3000 };
  const response = await adapter.atomicWeddingAction({ actorUid: 'u_o', uid: 'u_o', publicId: '540003', action: 'respond', weddingId,
    requestKey: 'wedding_respond_001', expectedWeddingsDigest: digest(state.platform.weddings), expectedWedding: clone(state.platform.weddings[weddingId]),
    nextWedding: responded, at: 3000, response: { ok: true } });
  ok(response.ok && state.platform.weddings[weddingId].invites.u_o.status === 'accepted', '主持人确认进入事务投影');

  const started = clone(state.platform.weddings[weddingId]);
  started.status = 'ceremony'; started.startedAt = 4000; started.ceremonyRoomId = 'wroom_' + weddingId.slice(4);
  const start = await adapter.atomicWeddingAction({ actorUid: 'u_a', uid: 'u_a', publicId: '540001', action: 'start', weddingId,
    requestKey: 'wedding_start_001', expectedWeddingsDigest: digest(state.platform.weddings), expectedWedding: clone(state.platform.weddings[weddingId]),
    nextWedding: started, at: 4000, response: { ok: true } });
  ok(start.ok && state.platform.weddings[weddingId].status === 'ceremony'
    && state.platform.weddings[weddingId].ceremonyRoomId === 'wroom_pg_12345678', '仪式启动生成受邀私有房号');
  ok(idempotency.size === 4 && outbox.length === 4, '婚礼四步幂等与 outbox 一一对应');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
