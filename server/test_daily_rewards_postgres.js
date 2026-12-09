/* PostgreSQL 每日奖励事务边界：签到、任务领奖、签到宝箱。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_daily', { diamonds: 10, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const state = { platform: { profiles: {
  u_daily: { sign: { streak: 0, last: '', total: 0, cards: 2, claimed: [] },
    mission: { day: '2026-12-09', done: { sign1: 0 }, claimed: {}, random: [] },
    activity: 0, activityPoints: 0, gloryExp: 0, chestTier: 0, noble: false },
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
      entries.push({ bucket: q.includes("'expirable'") ? 'expirable' : params[3], delta: params[3], reference: params[4] });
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
  console.log('==== PostgreSQL 每日奖励事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedSign = clone(state.platform.profiles.u_daily);
  const nextSign = clone(expectedSign);
  nextSign.sign = { streak: 1, last: '2026-12-09', total: 1, cards: 2, claimed: [] };
  nextSign.mission.done.sign1 = 1;
  nextSign.activity = 2; nextSign.activityPoints = 2; nextSign.gloryExp = 2;
  const signInput = { uid: 'u_daily', publicId: '100601', requestKey: 'sign_do_001', operation: 'sign',
    expectedProfile: expectedSign, nextProfile: nextSign, reward: { diamonds: 10 },
    response: { ok: true, reward: 10, streak: 1 }, at: 1000 };
  const sign = await adapter.atomicDailyReward(signInput);
  ok(sign.ok && !sign.duplicate && sign.wallet.expirable === 10, '签到奖励进入限时钻桶');
  ok(state.platform.profiles.u_daily.sign.last === '2026-12-09'
    && state.platform.profiles.u_daily.activity === 2, '签到状态和活跃度同事务保存');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 10), '每日奖励写入不可变流水');
  ok(outbox.some(x => x.ref === 'daily_reward:u_daily:sign_do_001'), '每日奖励写入 outbox');
  const replay = await adapter.atomicDailyReward(signInput);
  ok(replay.ok && replay.duplicate && wallets.get('u_daily').expirable_diamonds === 10,
    '签到请求重放不重复发奖');

  state.platform.profiles.u_daily.mission.done.like3 = 3;
  const expectedMission = clone(state.platform.profiles.u_daily);
  const nextMission = clone(expectedMission);
  nextMission.mission.claimed = { ...(nextMission.mission.claimed || {}), like3: true };
  const mission = await adapter.atomicDailyReward({ uid: 'u_daily', publicId: '100601',
    requestKey: 'mission_claim_001', operation: 'mission', expectedProfile: expectedMission,
    nextProfile: nextMission, reward: { diamonds: 35 }, response: { ok: true, reward: 35 }, at: 2000 });
  ok(mission.ok && state.platform.profiles.u_daily.mission.claimed.like3
    && wallets.get('u_daily').expirable_diamonds === 45, '任务领奖同步状态和钱包');
  const stale = await adapter.atomicDailyReward({ ...signInput, requestKey: 'sign_do_002',
    expectedProfile: { sign: { total: 0 } } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧档案不能覆盖已提交奖励');

  state.platform.profiles.u_daily.sign.total = 7;
  const expectedChest = clone(state.platform.profiles.u_daily);
  const nextChest = clone(expectedChest);
  nextChest.sign.claimed = ['s7'];
  const chest = await adapter.atomicDailyReward({ uid: 'u_daily', publicId: '100601',
    requestKey: 'chest_claim_001', operation: 'chest', expectedProfile: expectedChest,
    nextProfile: nextChest, reward: { diamonds: 60 }, response: { ok: true, tier: 'small', reward: 60 }, at: 3000 });
  ok(chest.ok && state.platform.profiles.u_daily.sign.claimed.includes('s7')
    && wallets.get('u_daily').expirable_diamonds === 105, '签到宝箱同步里程碑和奖励');
  ok(idempotency.size === 3, '签到、任务、宝箱各自拥有独立幂等键');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
