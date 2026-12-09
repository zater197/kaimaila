/* PostgreSQL 朋友圈动态事务：发布、点赞、评论、身份映射、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { users: { u_me: { publicId: '202620' }, u_other: { publicId: '202621' } }, moments: [], platform: {
  publicIds: { byUid: { u_me: '202620', u_other: '202621' } }, momentActionRequests: {},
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
      state.users = next.users; state.moments = next.moments; state.platform = next.platform;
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
  console.log('==== PostgreSQL 朋友圈动态事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const posted = { id: 'm_001', from: 'u_me', name: '甲', text: '一起玩', time: 1000,
    likes: [], comments: [], moderation: null };
  const postInput = { uid: 'u_me', publicId: '202620', ownerPublicId: '202620', action: 'post',
    requestKey: 'moment_post_001', momentId: 'm_001', serverName: '甲', nextMoment: posted,
    response: { ok: true, action: 'post', momentId: 'm_001', requestId: 'moment_post_001' }, at: 1000 };
  const post = await adapter.atomicMomentAction(postInput);
  ok(post.ok && !post.duplicate && state.moments.length === 1, '发布动态写入服务端投影');
  ok(outbox.some(x => x.ref === 'moment:post:m_001:moment_post_001'
    && x.payload.publicId === '202620' && x.payload.ownerPublicId === '202620'), '动态 outbox 只记录公开身份');
  const replay = await adapter.atomicMomentAction(postInput);
  ok(replay.ok && replay.duplicate && state.moments.length === 1, '发布重放不重复创建动态');

  const expectedLike = clone(state.moments[0]);
  const nextLike = clone(expectedLike); nextLike.likes = ['u_other'];
  const like = await adapter.atomicMomentAction({ uid: 'u_other', publicId: '202621', ownerPublicId: '202620',
    action: 'like', requestKey: 'moment_like_001', momentId: 'm_001', expectedMoment: expectedLike,
    nextMoment: nextLike, response: { ok: true, action: 'like', momentId: 'm_001' }, at: 2000 });
  ok(like.ok && state.moments[0].likes.includes('u_other'), '点赞由服务端计算并持久化');
  const expectedComment = clone(state.moments[0]);
  const nextComment = clone(expectedComment);
  nextComment.comments.push({ from: 'u_other', name: '乙', text: '我来了', time: 3000 });
  const comment = await adapter.atomicMomentAction({ uid: 'u_other', publicId: '202621', ownerPublicId: '202620',
    action: 'comment', requestKey: 'moment_comment_001', momentId: 'm_001', serverName: '乙', text: '我来了',
    expectedMoment: expectedComment, nextMoment: nextComment,
    response: { ok: true, action: 'comment', momentId: 'm_001' }, at: 3000 });
  ok(comment.ok && state.moments[0].comments.length === 1, '评论发送者和内容同事务落库');
  ok(outbox.filter(x => x.payload && x.payload.momentId === 'm_001').length === 3, '发布/点赞/评论各写一次动态事件');
  const stale = await adapter.atomicMomentAction({ uid: 'u_other', publicId: '202621', ownerPublicId: '202620',
    action: 'like', requestKey: 'moment_like_002', momentId: 'm_001', expectedMoment: expectedLike, nextMoment: nextLike,
    response: { ok: true }, at: 4000 });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧动态窗口不能覆盖新点赞和评论');
  const forged = await adapter.atomicMomentAction({ ...postInput, requestKey: 'moment_post_002', publicId: '999999' });
  ok(!forged.ok && /身份映射/.test(forged.err), '服务端拒绝伪造动态作者身份');
  ok(idempotency.size === 3, '动态操作按用户和请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
