/* PostgreSQL 陪伴房奖励事务：里程、临时装扮、每日任务、联盟任务和钱包。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_companion', { diamonds: 3, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const state = { platform: {
  profiles: { u_companion: {
    companionRewards: {}, temporaryAssets: {}, companionDays: 0,
    mission: { day: '2026-12-09', done: {}, claimed: {}, random: [] },
    activity: 0, activityPoints: 0, gloryExp: 0, chestTier: 0,
  } },
  familyTasks: { fam_companion: { day: '2026-12-09', coins: 0, signins: {},
    members: { u_companion: { done: {}, claimed: {} } }, spins: 0 } },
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
  console.log('==== PostgreSQL 陪伴房奖励事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedProfile = clone(state.platform.profiles.u_companion);
  const nextProfile = clone(expectedProfile);
  nextProfile.companionRewards['2026-12-09'] = {
    companion5: { at: 1000, roomId: 'comp_room', partner: 'u_partner' },
  };
  nextProfile.temporaryAssets.companion_night_ring = {
    id: 'companion_night_ring', name: '夜伴星环', type: 'frame', expiresAt: 86401000,
  };
  nextProfile.companionDays = 1;
  nextProfile.mission.done.companion5 = 1;
  nextProfile.activity = 5; nextProfile.activityPoints = 5; nextProfile.gloryExp = 5;
  const expectedFamilyState = clone(state.platform.familyTasks.fam_companion);
  const nextFamilyState = clone(expectedFamilyState);
  nextFamilyState.members.u_companion.done.companion = 1;
  nextFamilyState.members.u_companion.claimed.companion = 1000;
  nextFamilyState.coins = 5;
  const input = { uid: 'u_companion', publicId: '100701', requestKey: 'companion_test_001',
    expectedProfile, nextProfile, operation: 'companion', reward: { diamonds: 5 },
    response: { ok: true, rewards: [{ id: 'companion5', diamonds: 5 }] }, at: 1000,
    familyId: 'fam_companion', expectedFamilyState, nextFamilyState,
    metadata: { roomId: 'comp_room', partnerPublicId: '100702' } };
  const first = await adapter.atomicCompanionReward(input);
  ok(first.ok && !first.duplicate && first.wallet.expirable === 5, '陪伴奖励进入限时钻桶');
  ok(state.platform.profiles.u_companion.temporaryAssets.companion_night_ring,
    '临时头像框与陪伴状态同事务保存');
  ok(state.platform.familyTasks.fam_companion.coins === 5
    && state.platform.familyTasks.fam_companion.members.u_companion.done.companion === 1,
    '联盟陪伴任务同事务推进');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 5), '陪伴奖励写入不可变流水');
  ok(outbox.some(x => x.ref === 'companion_reward:u_companion:companion_test_001'),
    '陪伴奖励写入专用 outbox');
  ok(outbox.find(x => x.ref === 'companion_reward:u_companion:companion_test_001').payload.partnerPublicId === '100702',
    '陪伴 outbox 只记录公开伙伴标识');
  const replay = await adapter.atomicCompanionReward(input);
  ok(replay.ok && replay.duplicate && wallets.get('u_companion').expirable_diamonds === 5,
    '陪伴结算重放不重复发奖');
  const stale = await adapter.atomicCompanionReward({ ...input, requestKey: 'companion_test_002',
    expectedProfile: { companionRewards: {} } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧陪伴状态不能覆盖已提交结算');
  ok(idempotency.size === 1, '陪伴结算按请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
