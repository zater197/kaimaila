/* PostgreSQL 社交关系事务：关注、取关、拉黑、解除拉黑、幂等和公开身份。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { users: {}, follows: {}, blocks: {}, platform: {
  publicIds: { byUid: { u_me: '202610', u_other: '202611' } },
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
      state.users = next.users; state.follows = next.follows; state.blocks = next.blocks;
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
  console.log('==== PostgreSQL 社交关系事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const empty = { actorFollowing: [], targetFollowing: [], actorBlocks: [], targetBlocks: [] };
  const followed = { actorFollowing: ['u_other'], targetFollowing: [], actorBlocks: [], targetBlocks: [] };
  const followInput = { uid: 'u_me', publicId: '202610', targetUid: 'u_other', targetPublicId: '202611',
    action: 'follow', requestKey: 'social_follow_001', expectedRelation: empty, nextRelation: followed,
    response: { ok: true, action: 'follow', targetPublicId: '202611', requestId: 'social_follow_001' }, at: 1000 };
  const follow = await adapter.atomicSocialRelationAction(followInput);
  ok(follow.ok && !follow.duplicate && state.follows.u_me[0] === 'u_other', '关注写入服务端关系投影');
  ok(outbox.some(x => x.ref === 'social_relation:follow:u_me:u_other:social_follow_001'
    && x.payload.publicId === '202610' && x.payload.targetPublicId === '202611'), '关系 outbox 只记录公开身份');
  const replay = await adapter.atomicSocialRelationAction(followInput);
  ok(replay.ok && replay.duplicate && state.follows.u_me.length === 1, '关注重放不重复写入');

  const blocked = { actorFollowing: [], targetFollowing: [], actorBlocks: ['u_other'], targetBlocks: [] };
  const block = await adapter.atomicSocialRelationAction({ uid: 'u_me', publicId: '202610', targetUid: 'u_other',
    targetPublicId: '202611', action: 'block', requestKey: 'social_block_001',
    expectedRelation: followed, nextRelation: blocked,
    response: { ok: true, action: 'block', targetPublicId: '202611', requestId: 'social_block_001' }, at: 2000 });
  ok(block.ok && state.blocks.u_me[0] === 'u_other' && state.follows.u_me.length === 0,
    '拉黑同事务撤销好友关注关系');
  const unblock = await adapter.atomicSocialRelationAction({ uid: 'u_me', publicId: '202610', targetUid: 'u_other',
    targetPublicId: '202611', action: 'unblock', requestKey: 'social_unblock_001',
    expectedRelation: blocked, nextRelation: empty,
    response: { ok: true, action: 'unblock', targetPublicId: '202611', requestId: 'social_unblock_001' }, at: 3000 });
  ok(unblock.ok && state.blocks.u_me.length === 0, '解除拉黑恢复可操作关系');
  const stale = await adapter.atomicSocialRelationAction({ ...followInput, requestKey: 'social_follow_002',
    expectedRelation: followed, nextRelation: followed });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧关系窗口不能覆盖新状态');
  const forged = await adapter.atomicSocialRelationAction({ ...followInput, requestKey: 'social_follow_003', publicId: '999999' });
  ok(!forged.ok && /身份映射/.test(forged.err), '服务端拒绝伪造公开身份');
  const blockedFollow = await adapter.atomicSocialRelationAction({
    ...followInput, requestKey: 'social_follow_004', expectedRelation: blocked, nextRelation: blocked,
  });
  ok(!blockedFollow.ok && /状态已变化/.test(blockedFollow.err), '关系计划必须匹配服务端当前投影');
  ok(idempotency.size === 3 && outbox.length === 3, '关注/拉黑/解除拉黑各自单次幂等出站');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
