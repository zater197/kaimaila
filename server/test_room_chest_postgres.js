/* PostgreSQL 点赞宝箱事务：房间状态、限时钻、幂等、流水和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_chest', { diamonds: 2, expirable_diamonds: 3, free_gift_tickets: 0, expire_at: 9000000000 }],
]);
const state = { platform: { roomStats: {
  room_chest: { likeChest: { id: 'lc_001', roomId: 'room_chest', target: 20, progress: 20,
    participants: { u_chest: 2, u_other: 1 }, claimed: {}, state: 'ready',
    rewardTotal: 100, perUser: 33, startedAt: 100, expiresAt: 9000000000 } },
} } };
const idempotency = new Map();
const entries = [];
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
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const wallet = wallets.get(String(params[0]));
      return { rows: wallet ? [{ ...wallet }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const wallet = wallets.get(String(params[0]));
      if (wallet) {
        wallet.diamonds = Number(params[1]);
        wallet.expirable_diamonds = Number(params[2]);
        wallet.free_gift_tickets = Number(params[3]);
        wallet.expire_at = Number(params[4]) || 0;
      }
      return { rows: [] };
    }
    if (q.includes('SELECT response_payload FROM km_idempotency_keys')) {
      const row = idempotency.get(String(params[0]) + '|' + String(params[1]));
      return { rows: row ? [{ response_payload: clone(row.response) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.set(key, { response: JSON.parse(String(params[3])) });
      return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) {
      entries.push({ bucket: 'expirable', delta: params[3], reference: params[4] });
      return { rows: [] };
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
  console.log('==== PostgreSQL 点赞宝箱事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedChest = clone(state.platform.roomStats.room_chest.likeChest);
  const nextChest = clone(expectedChest);
  nextChest.claimed.u_chest = 1000;
  const input = { uid: 'u_chest', publicId: '100801', roomId: 'room_chest',
    requestKey: 'lc_claim_001', expectedChest, nextChest, amount: 33, at: 1000,
    response: { ok: true, amount: 33, chest: { id: 'lc_001', state: 'ready' } } };
  const first = await adapter.atomicRoomLikeChestClaim(input);
  ok(first.ok && !first.duplicate && first.wallet.expirable === 36, '点赞宝箱奖励进入限时钻桶');
  ok(state.platform.roomStats.room_chest.likeChest.claimed.u_chest === 1000,
    '房间宝箱领取状态同事务保存');
  ok(state.platform.roomStats.room_chest.rewardRequests.lc_claim_001,
    '房间状态保存请求回放响应');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 33), '点赞宝箱写入不可变流水');
  ok(outbox.some(x => x.ref === 'room_like_chest:room_chest:lc_claim_001'),
    '点赞宝箱写入专用 outbox');
  ok(outbox.find(x => x.ref === 'room_like_chest:room_chest:lc_claim_001').payload.publicId === '100801',
    '点赞宝箱 outbox 记录公开用户标识');
  const replay = await adapter.atomicRoomLikeChestClaim(input);
  ok(replay.ok && replay.duplicate && wallets.get('u_chest').expirable_diamonds === 36,
    '点赞宝箱重放不重复发奖');
  const stale = await adapter.atomicRoomLikeChestClaim({ ...input, requestKey: 'lc_claim_002',
    expectedChest: { id: 'lc_001', claimed: {} } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧房间宝箱状态不能覆盖已领取状态');
  ok(idempotency.size === 1, '点赞宝箱按请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
