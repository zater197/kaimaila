/* PostgreSQL 房间点赞事务：冷却、房间等级、宝箱进度、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const response = { ok: true, roomId: 'room_like', likes: 1,
  room: { exp: 100, level: 1, next: 300 }, levelUp: true, requestId: 'room_like_001' };
const state = { platform: {
  roomStats: { room_like: { likes: 0, users: {}, likeCounts: {}, giftCounts: {},
    receivedCounts: {}, redPackets: {}, rewardRequests: {}, likeChest: null, activity: [], giftTotal: 0 } },
  roomLevels: { room_like: { exp: 99, level: 0 } },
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
  console.log('==== PostgreSQL 房间点赞事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedRoom = clone(state.platform.roomStats.room_like);
  const nextRoom = clone(expectedRoom);
  nextRoom.users.u_like = 1000;
  nextRoom.likes = 1;
  nextRoom.likeCounts.u_like = 1;
  nextRoom.rewardRequests['room_like:room_like_001'] = clone(response);
  const expectedRoomLevel = clone(state.platform.roomLevels.room_like);
  const nextRoomLevel = { exp: 100, level: 1 };
  const input = { uid: 'u_like', publicId: '100901', roomId: 'room_like', requestKey: 'room_like_001',
    expectedRoom, nextRoom, expectedRoomLevel, nextRoomLevel, response, at: 1000 };
  const first = await adapter.atomicRoomLike(input);
  ok(first.ok && !first.duplicate && first.responsePayload.likes === 1, '首次点赞成功并返回服务端结果');
  ok(state.platform.roomStats.room_like.likes === 1 && state.platform.roomLevels.room_like.exp === 100,
    '点赞和房间经验同事务保存');
  ok(outbox.some(x => x.ref === 'room_like:room_like:room_like_001'), '房间点赞写入专用 outbox');
  ok(outbox[0].payload.publicId === '100901', '房间点赞 outbox 只记录公开身份');
  const replay = await adapter.atomicRoomLike(input);
  ok(replay.ok && replay.duplicate && state.platform.roomStats.room_like.likes === 1,
    '点赞重放不重复增加房间经验');
  const stale = await adapter.atomicRoomLike({ ...input, requestKey: 'room_like_002',
    expectedRoom: { ...expectedRoom, likes: 0 }, nextRoom: { ...nextRoom, likes: 2 },
    response: { ...response, requestId: 'room_like_002' } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧房间点赞状态不能覆盖新状态');
  const cooldown = await adapter.atomicRoomLike({ ...input, requestKey: 'room_like_003',
    expectedRoom: clone(state.platform.roomStats.room_like), nextRoom: clone(state.platform.roomStats.room_like),
    expectedRoomLevel: clone(state.platform.roomLevels.room_like), nextRoomLevel: clone(state.platform.roomLevels.room_like),
    response: { ...response, requestId: 'room_like_003' } });
  ok(!cooldown.ok && /点赞太快/.test(cooldown.err), '服务端强制五分钟点赞冷却');
  ok(idempotency.size === 1, '房间点赞按请求号唯一幂等');
  console.log(`\n结果: ${pass}/8`);
})().catch(error => { console.error(error); process.exitCode = 1; });
