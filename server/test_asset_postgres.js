/* PostgreSQL 装扮购买事务边界：钱包双桶、拥有权、成长投影和幂等。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_asset', { diamonds: 500, expirable_diamonds: 100, free_gift_tickets: 0, expire_at: 4102444800000 }],
  ['u_empty_asset', { diamonds: 10, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const idempotency = new Set();
const outbox = [];
const entries = [];
const state = { platform: { assetInventories: {}, profiles: {} } };
state.platform.profiles.u_asset = {
  noble: true, nobleExp: 6000, vipExp: 0, activityDay: '2026-12-09', activity: 19,
  activityPoints: 20, gloryExp: 20, chestTier: 0,
};
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: state, version: 1 }] };
    if (q.includes('UPDATE km_state_projections')) { Object.assign(state, JSON.parse(String(params[0]))); return { rows: [] }; }
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const w = wallets.get(String(params[0])); return { rows: w ? [{ ...w }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const w = wallets.get(String(params[0]));
      if (w) { w.diamonds = Number(params[1]); w.expirable_diamonds = Number(params[2]); w.free_gift_tickets = Number(params[3]); w.expire_at = Number(params[4]) || 0; }
      return { rows: [] };
    }
    if (q.includes('FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      return { rows: idempotency.has(key) ? [{ request_key: params[1] }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.add(key); return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) { entries.push({ bucket: params[3], delta: params[4], reference: params[5] }); return { rows: [] }; }
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 装扮购买事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const first = await adapter.atomicAssetBuy({ uid: 'u_asset', publicId: '100201', requestKey: 'asset-001',
    assetId: 'frame_moon', slot: 'frame', name: '月光边框', icon: '☾', description: '边框', source: 'shop',
    price: 199, activityDay: '2026-12-09', activityDelta: 1, at: 1000 });
  ok(first.ok && !first.duplicate && first.asset.id === 'frame_moon'
    && first.wallet.diamonds === 401 && first.wallet.expirable === 0
    && first.profile.vipExp === 199 && first.profile.nobleExp === 6199,
    '购买在同一事务消耗限时钻优先并更新拥有权与成长');
  ok(first.profile.activity === 20 && first.profile.chestTier === 1
    && state.platform.assetInventories.u_asset.owned.includes('frame_moon'),
    '装扮购买同时推进活跃度宝箱和服务端库存投影');
  const replay = await adapter.atomicAssetBuy({ uid: 'u_asset', publicId: '100201', requestKey: 'asset-001',
    assetId: 'frame_moon', slot: 'frame', name: '月光边框', price: 199, activityDay: '2026-12-09', activityDelta: 1 });
  ok(replay.ok && replay.duplicate && wallets.get('u_asset').diamonds === 401
    && state.platform.profiles.u_asset.vipExp === 199 && state.platform.profiles.u_asset.activity === 20,
    '相同装扮请求重放不重复扣款或重复成长');
  const bad = await adapter.atomicAssetBuy({ uid: 'u_asset', publicId: '100201', requestKey: 'asset-002',
    assetId: 'frame_bad', slot: 'frame', name: '伪造装扮', price: -1 });
  ok(!bad.ok && wallets.get('u_asset').diamonds === 401, '非法商品价格被事务边界拒绝');
  const insufficient = await adapter.atomicAssetBuy({ uid: 'u_empty_asset', publicId: '100202', requestKey: 'asset-003',
    assetId: 'mount_comet', slot: 'mount', name: '彗星座驾', price: 1314, activityDay: '2026-12-09', activityDelta: 1 });
  ok(!insufficient.ok && insufficient.err === '钻石不足，需1314钻石'
    && wallets.get('u_empty_asset').diamonds === 10, '余额不足不写库存、不写成长');
  const free = await adapter.atomicAssetBuy({ uid: 'u_asset', publicId: '100201', requestKey: 'asset-004',
    assetId: 'banner_free', slot: 'banner', name: '免费入场', price: 0, activityDay: '2026-12-09', activityDelta: 1 });
  ok(free.ok && !free.duplicate && free.wallet.diamonds === 401
    && state.platform.assetInventories.u_asset.owned.includes('banner_free'), '零价装扮仍需服务端幂等并写入拥有权');
  ok(outbox.some(x => x.ref === 'asset_buy:u_asset:frame_moon:asset-001')
    && entries.some(x => x.bucket === 'wallet' && x.delta === -199),
    '装扮购买写入 outbox 和不可变钱包流水');
  console.log(`\n结果: ${pass}/7`);
})().catch(error => { console.error(error); process.exitCode = 1; });
