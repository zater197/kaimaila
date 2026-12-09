/* PostgreSQL 联盟扭蛋事务：联盟币、随机奖品、档案/钱包、幂等、流水和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_spin', { diamonds: 2, expirable_diamonds: 3, free_gift_tickets: 0, expire_at: 9000000000 }],
]);
const state = { platform: {
  families: {
    f_spin: { id: 'f_spin', name: '星光联盟', members: ['u_spin', 'u_member', 'u_member2'] },
    f_badge: { id: 'f_badge', name: '徽章联盟', members: ['u_spin', 'u_member'] },
  },
  familyTasks: {
    f_spin: { day: '2026-12-09', coins: 40, signins: { u_spin: 1, u_member: 2 }, members: {}, spins: 2 },
    f_badge: { day: '2026-12-09', coins: 20, signins: { u_spin: 1 }, members: {}, spins: 0 },
  },
  profiles: { u_spin: { freeGiftTickets: 0, temporaryAssets: {} } },
} };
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
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) {
      entries.push({ bucket: params[3], delta: params[4], reference: params[5] });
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
  console.log('==== PostgreSQL 联盟扭蛋事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const family1 = clone(state.platform.familyTasks.f_spin);
  const next1 = clone(family1); next1.coins = 20; next1.spins = 3;
  const profile0 = clone(state.platform.profiles.u_spin);
  const diamondInput = { uid: 'u_spin', publicId: '101101', familyId: 'f_spin', requestKey: 'family_spin_001',
    expectedFamilyState: family1, nextFamilyState: next1, expectedProfile: profile0, nextProfile: clone(profile0),
    reward: { id: 'diamonds20', name: '限时钻石×20', kind: 'diamonds', amount: 20, oddsBps: 5000 }, at: 1000,
    response: { ok: true, requestId: 'family_spin_001' } };
  const first = await adapter.atomicFamilySpin(diamondInput);
  ok(first.ok && !first.duplicate && first.wallet.expirable === 23, '限时钻奖励进入钱包双桶');
  ok(state.platform.familyTasks.f_spin.coins === 20 && state.platform.familyTasks.f_spin.spins === 3,
    '联盟币和扭蛋次数同事务保存');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 20), '扭蛋钻石写入不可变流水');
  ok(outbox.find(x => x.ref === 'family_spin:f_spin:family_spin_001').payload.publicId === '101101',
    '扭蛋 outbox 只记录公开身份');
  const replay = await adapter.atomicFamilySpin(diamondInput);
  ok(replay.ok && replay.duplicate && wallets.get('u_spin').expirable_diamonds === 23,
    '扭蛋重放不重复发奖');

  const family2 = clone(state.platform.familyTasks.f_spin);
  const next2 = clone(family2); next2.coins = 0; next2.spins = 4;
  const profile2 = clone(state.platform.profiles.u_spin);
  const ticketProfile = { ...profile2, freeGiftTickets: 2, temporaryAssets: {} };
  const ticketInput = { ...diamondInput, requestKey: 'family_spin_002', expectedFamilyState: family2,
    nextFamilyState: next2, expectedProfile: profile2, nextProfile: ticketProfile,
    reward: { id: 'freeGift2', name: '免费礼物券×2', kind: 'tickets', amount: 2, oddsBps: 2000 },
    response: { ok: true, requestId: 'family_spin_002' } };
  const ticket = await adapter.atomicFamilySpin(ticketInput);
  ok(ticket.ok && ticket.responsePayload.tickets === 2 && wallets.get('u_spin').free_gift_tickets === 2,
    '免费礼物券奖励与钱包券余额同步');
  ok(state.platform.profiles.u_spin.freeGiftTickets === 2, '扭蛋档案奖励同事务保存');

  const family3 = clone(state.platform.familyTasks.f_badge);
  const next3 = clone(family3); next3.coins = 0; next3.spins = 1;
  const profile3 = clone(state.platform.profiles.u_spin);
  const badgeProfile = clone(profile3);
  badgeProfile.temporaryAssets.family_badge = { id: 'family_badge', name: '联盟徽章', type: 'badge', expiresAt: 3000 + 24 * 3600 * 1000 };
  const badgeInput = { ...diamondInput, familyId: 'f_badge', requestKey: 'family_spin_003', expectedFamilyState: family3,
    nextFamilyState: next3, expectedProfile: profile3, nextProfile: badgeProfile,
    reward: { id: 'familyBadge', name: '联盟徽章24小时', kind: 'badge', amount: 24 * 3600 * 1000, oddsBps: 500 }, at: 3000,
    response: { ok: true, requestId: 'family_spin_003' } };
  const badge = await adapter.atomicFamilySpin(badgeInput);
  ok(badge.ok && state.platform.profiles.u_spin.temporaryAssets.family_badge.expiresAt > 3000,
    '限时联盟徽章同事务保存');
  const stale = await adapter.atomicFamilySpin({ ...ticketInput, requestKey: 'family_spin_004',
    expectedFamilyState: family1 });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧联盟状态不能覆盖已扭蛋状态');
  const invalid = await adapter.atomicFamilySpin({ ...ticketInput, requestKey: 'family_spin_005',
    reward: { id: 'diamonds20', name: '伪造奖励', kind: 'diamonds', amount: 999, oddsBps: 1 } });
  ok(!invalid.ok && /参数无效/.test(invalid.err), '服务端白名单拒绝伪造奖品');
  ok(idempotency.size === 3, '联盟扭蛋按请求号唯一幂等');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
