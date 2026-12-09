/* PostgreSQL 粉丝团加入/签到事务：积分、活跃度、身份映射、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const state = { platform: {
  publicIds: { byUid: { u_fan: '202601' } },
  profiles: { u_fan: { publicId: '202601', activityDay: '2026-12-10', activity: 0,
    activityPoints: 0, gloryExp: 0, chestTier: 0 } },
  fans: {}, fanActionRequests: {},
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
  console.log('==== PostgreSQL 粉丝团加入/签到事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const joinInput = { uid: 'u_fan', publicId: '202601', roomId: 'room_fan_1', action: 'join',
    requestKey: 'fan_join_001', expectedFan: null,
    nextFan: { points: 0, label: '早鸟粉', joinedAt: 1000, signed: '' },
    day: '2026-12-10', activityDay: '2026-12-10',
    response: { ok: true, requestId: 'fan_join_001' }, at: 1000 };
  const joined = await adapter.atomicFanAction(joinInput);
  ok(joined.ok && !joined.duplicate && state.platform.fans.room_fan_1.u_fan.points === 0,
    '加入粉丝团写入服务端投影');
  ok(state.platform.fans.room_fan_1.u_fan.label === '早鸟粉', '加入时生成服务端粉丝铭牌');
  ok(outbox.some(x => x.ref === 'fan:join:room_fan_1:u_fan:fan_join_001'
    && x.payload.publicId === '202601'), '加入只向 outbox 写公开身份');
  const replay = await adapter.atomicFanAction(joinInput);
  ok(replay.ok && replay.duplicate && state.platform.fans.room_fan_1.u_fan.points === 0,
    '加入重放不重复创建积分');

  const expectedFan = clone(state.platform.fans.room_fan_1.u_fan);
  const nextFan = clone(expectedFan);
  nextFan.points += 10;
  nextFan.signed = '2026-12-10';
  const expectedProfile = clone(state.platform.profiles.u_fan);
  const nextProfile = clone(expectedProfile);
  nextProfile.activity = 2; nextProfile.activityPoints = 2; nextProfile.gloryExp = 2;
  const signInput = { uid: 'u_fan', publicId: '202601', roomId: 'room_fan_1', action: 'sign',
    requestKey: 'fan_sign_001', expectedFan, nextFan, expectedProfile, nextProfile,
    day: '2026-12-10', activityDay: '2026-12-10',
    response: { ok: true, requestId: 'fan_sign_001' }, at: 2000 };
  const signed = await adapter.atomicFanAction(signInput);
  ok(signed.ok && state.platform.fans.room_fan_1.u_fan.points === 10, '签到积分由服务端原子增加');
  ok(state.platform.profiles.u_fan.activity === 2 && state.platform.profiles.u_fan.gloryExp === 2,
    '签到活跃度与荣耀同事务落库');
  const currentSignedFan = clone(state.platform.fans.room_fan_1.u_fan);
  const duplicateDay = await adapter.atomicFanAction({ ...signInput, requestKey: 'fan_sign_002',
    expectedFan: currentSignedFan, nextFan: currentSignedFan,
    expectedProfile: clone(state.platform.profiles.u_fan), nextProfile: clone(state.platform.profiles.u_fan) });
  ok(!duplicateDay.ok && /今天已签到/.test(duplicateDay.err), '同一天签到不能通过更换请求号重复领取');
  const forged = await adapter.atomicFanAction({ ...signInput, requestKey: 'fan_sign_003', publicId: '999999' });
  ok(!forged.ok && /身份映射/.test(forged.err), '服务端拒绝伪造公开身份');
  ok(idempotency.size === 2, '加入和签到各自按请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
