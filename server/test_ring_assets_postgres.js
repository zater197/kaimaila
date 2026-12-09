/* PostgreSQL 关系戒指绑定/升级事务测试：fake pool，不连接外部数据库。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const ring = { id: 'ring_pg_001', name: '月光银戒', grade: 'C', level: 0,
  owner: 'u_ring_a', boundTo: '', expiresAt: Date.now() + 86400000, createdAt: Date.now() };
let projectionPayload = { platform: {
  bonds: { 'u_ring_a|u_ring_b': { key: 'u_ring_a|u_ring_b', requester: 'u_ring_a', target: 'u_ring_b',
    type: 'cp', status: 'active', expiresAt: Date.now() + 86400000 } },
  ringInventories: { u_ring_a: { items: [ring], fragments: 10 } }, profiles: {},
} };
const idempotency = new Set();
const calls = [];

const fake = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    calls.push({ q, params });
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes("INSERT INTO km_state_projections") && q.includes("VALUES ('app_state', 0")) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) {
      return { rows: [{ payload: projectionPayload, version: 1 }] };
    }
    if (q.includes('UPDATE km_state_projections SET')) {
      projectionPayload = JSON.parse(String(params[0])); return { rows: [] };
    }
    if (q.includes('SELECT request_key FROM km_idempotency_keys')) {
      const key = 'ring_upgrade|' + String(params[0]) + '|' + String(params[1]);
      return { rows: idempotency.has(key) ? [{ request_key: params[1] }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const scope = q.includes("'ring_bind'") ? 'ring_bind'
        : q.includes("'ring_drop'") ? 'ring_drop' : 'ring_upgrade';
      const key = scope + '|' + String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.add(key); return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')
      || q.includes('INSERT INTO km_wallet_entries')
      || q.includes('INSERT INTO km_event_outbox')) return { rows: [] };
    return { rows: [] };
  },
  async connect() { return { query: (...args) => fake.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 关系戒指事务 ===');
  const adapter = Adapter.create(fake, { available: true, applicationAtomicFlows: true });
  const bound = await adapter.atomicRingBind({ uid: 'u_ring_a', publicId: '300001', partnerUid: 'u_ring_b',
    ringId: 'ring_pg_001', requestKey: 'bind_pg_001' });
  ok(bound.ok && !bound.duplicate && bound.ring.boundTo === 'u_ring_a|u_ring_b'
    && bound.bond.ringId === 'ring_pg_001', '绑定关系、戒指和双方展示资产在同一事务更新');
  const boundReplay = await adapter.atomicRingBind({ uid: 'u_ring_a', publicId: '300001', partnerUid: 'u_ring_b',
    ringId: 'ring_pg_001', requestKey: 'bind_pg_001' });
  ok(boundReplay.ok && boundReplay.duplicate, '绑定请求重放幂等');

  const upgraded = await adapter.atomicRingUpgrade({ uid: 'u_ring_a', publicId: '300001', partnerUid: 'u_ring_b',
    ringId: 'ring_pg_001', requestKey: 'upgrade_pg_001' });
  ok(upgraded.ok && !upgraded.duplicate && upgraded.ring.grade === 'B'
    && upgraded.fragments === 0, '升级锁定关系投影并扣减碎片');
  const upgradeReplay = await adapter.atomicRingUpgrade({ uid: 'u_ring_a', publicId: '300001', partnerUid: 'u_ring_b',
    ringId: 'ring_pg_001', requestKey: 'upgrade_pg_001' });
  ok(upgradeReplay.ok && upgradeReplay.duplicate && upgradeReplay.fragments === 0,
    '升级请求重放不会再次扣碎片');
  ok(calls.some(x => x.q.includes('FOR UPDATE'))
    && calls.some(x => x.q.includes("bucket, delta") && x.q.includes("'ring_fragment'"))
    && calls.some(x => x.q.includes('ring_upgraded')), '升级包含投影锁、碎片流水和 outbox');

  projectionPayload.platform.ringInventories.u_ring_a.fragments = 0;
  const insufficient = await adapter.atomicRingUpgrade({ uid: 'u_ring_a', publicId: '300001', partnerUid: 'u_ring_b',
    ringId: 'ring_pg_001', requestKey: 'upgrade_pg_002' });
  ok(!insufficient.ok && String(insufficient.err).includes('碎片不足'), '碎片不足时拒绝升级且不写入幂等成功记录');
  ok(projectionPayload.platform.ringInventories.u_ring_a.items[0].grade === 'B', '升级失败不回退或篡改已提交等级');
  const dropped = await adapter.atomicRingDrop({ fromUid: 'u_ring_a', toUid: 'u_ring_b', giftId: 'heart',
    count: 1, eventRef: 'gift:ring-drop-pg-001' });
  ok(dropped.ok && !dropped.duplicate && dropped.pityTarget === 1000,
    '特殊礼物掉落在服务端投影事务内推进保底与碎片');
  const dropReplay = await adapter.atomicRingDrop({ fromUid: 'u_ring_a', toUid: 'u_ring_b', giftId: 'heart',
    count: 1, eventRef: 'gift:ring-drop-pg-001' });
  ok(dropReplay.ok && dropReplay.duplicate, '特殊礼物掉落事件重放不重复发放');
  ok(calls.some(x => x.q.includes('ring_dropped'))
    && projectionPayload.platform.ringDrops['u_ring_a|u_ring_b|heart'].giftCount === 1,
    '掉落结果写 outbox 且累计次数保留在权威投影');
  console.log(`\n结果: ${pass}/10`);
})().catch(error => { console.error(error); process.exitCode = 1; });
