/* PostgreSQL 活动奖励事务边界：任务/抽奖状态、双桶钱包、金币、免费券和幂等。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_activity', { diamonds: 20, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const state = {
  platform: {
    ops: { userActivities: {
      u_activity: { progress: { 'spring:task1': 1 }, claims: {}, draws: [], requests: {} },
    } },
    profiles: { u_activity: { gold: 10, freeGiftTickets: 0 } },
  },
};
const idempotency = new Map();
const entries = [];
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: state, version: 1 }] };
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
      const wallet = wallets.get(String(params[0])); return { rows: wallet ? [{ ...wallet }] : [] };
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
      return { rows: row ? [{ response_payload: clone(row) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.set(key, JSON.parse(String(params[3])));
      return { rows: [{ request_key: params[1] }] };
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
  console.log('==== PostgreSQL 活动奖励事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expected = clone(state.platform.ops.userActivities.u_activity);
  const next = clone(expected);
  next.claims['spring:task1'] = { at: 1000, reward: { diamonds: 30, gold: 5, tickets: 2 } };
  const input = { uid: 'u_activity', publicId: '100501', requestKey: 'activity-001', operation: 'claim',
    activityId: 'spring', taskId: 'task1', expectedUser: expected, nextUser: next,
    reward: { diamonds: 30, gold: 5, tickets: 2 }, response: { ok: true, reward: { diamonds: 30, gold: 5, tickets: 2 } }, at: 1000 };
  const first = await adapter.atomicActivityReward(input);
  ok(first.ok && !first.duplicate && first.responsePayload.granted.wallet.expirable === 30
    && wallets.get('u_activity').free_gift_tickets === 2
    && wallets.get('u_activity').expirable_diamonds === 30
    && state.platform.profiles.u_activity.gold === 15,
  '活动奖励同时更新限时钻、免费券、金币和活动状态');
  ok(state.platform.ops.userActivities.u_activity.claims['spring:task1'], '领取记录进入服务端活动投影');
  ok(state.platform.ops.userActivities.u_activity.requests['activity-001'].granted.gold === 5,
    '活动请求回放响应随状态一起持久化');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 30)
    && entries.some(x => x.bucket === 'gold' && x.delta === 5)
    && entries.some(x => x.bucket === 'free_gift_ticket' && x.delta === 2),
  '活动奖励按资产桶写入不可变流水');
  ok(outbox.some(x => x.ref === 'activity_reward:u_activity:activity-001'), '活动奖励写入 outbox');
  const replay = await adapter.atomicActivityReward(input);
  ok(replay.ok && replay.duplicate && wallets.get('u_activity').expirable_diamonds === 30
    && replay.responsePayload.granted.gold === 5, '同一活动请求重放不重复发奖');
  const stale = await adapter.atomicActivityReward({ ...input, requestKey: 'activity-002',
    nextUser: { progress: {}, claims: {}, draws: [], requests: {} } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '并发旧活动状态不能覆盖新状态');
  const drawExpected = clone(state.platform.ops.userActivities.u_activity);
  const drawNext = clone(drawExpected);
  drawNext.draws.push({ at: 2000, activityId: 'spring', rewardId: 'gold5', reward: { gold: 5 } });
  const draw = await adapter.atomicActivityReward({ uid: 'u_activity', publicId: '100501', requestKey: 'activity-003',
    operation: 'draw', activityId: 'spring', expectedUser: drawExpected, nextUser: drawNext,
    reward: { gold: 5 }, response: { ok: true, result: { rewardId: 'gold5' } }, at: 2000 });
  ok(draw.ok && draw.responsePayload.granted.gold === 5 && state.platform.profiles.u_activity.gold === 20,
    '抽奖奖励复用同一服务端事务边界');
  ok(idempotency.size === 2, '活动事务幂等键按请求号独立记录');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
