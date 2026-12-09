/* PostgreSQL 火箭红包事务：红包状态、限时钻、幂等、流水和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));

const wallets = new Map([
  ['u_packet', { diamonds: 2, expirable_diamonds: 3, free_gift_tickets: 0, expire_at: 9000000000 }],
]);
const state = { platform: { roomStats: {
  room_packet: { redPackets: {
    rp_001: { id: 'rp_001', roomId: 'room_packet', total: 100, remaining: 100,
      openedCount: 0, maxRecipients: 5, createdBy: 'u_sender', opened: {}, expiresAt: 9000000000 },
  } },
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
  console.log('==== PostgreSQL 火箭红包事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedPacket = clone(state.platform.roomStats.room_packet.redPackets.rp_001);
  const nextPacket = clone(expectedPacket);
  nextPacket.opened.u_packet = 20;
  nextPacket.openedCount = 1;
  nextPacket.remaining = 80;
  const input = { uid: 'u_packet', publicId: '100901', roomId: 'room_packet', packetId: 'rp_001',
    requestKey: 'rp_claim_001', expectedPacket, nextPacket, amount: 20, at: 1000,
    response: { ok: true, requestId: 'rp_claim_001' } };
  const first = await adapter.atomicRedPacketOpen(input);
  ok(first.ok && !first.duplicate && first.wallet.expirable === 23, '红包奖励进入限时钻桶');
  ok(state.platform.roomStats.room_packet.redPackets.rp_001.opened.u_packet === 20,
    '红包领取状态同事务保存');
  ok(outbox.some(x => x.ref === 'red_packet:room_packet:rp_001:rp_claim_001'),
    '红包写入专用 outbox');
  ok(outbox.find(x => x.ref === 'red_packet:room_packet:rp_001:rp_claim_001').payload.publicId === '100901',
    '红包 outbox 记录公开用户标识');
  ok(entries.some(x => x.bucket === 'expirable' && x.delta === 20), '红包写入不可变流水');
  const replay = await adapter.atomicRedPacketOpen(input);
  ok(replay.ok && replay.duplicate && wallets.get('u_packet').expirable_diamonds === 23,
    '红包重放不重复发奖');
  const stale = await adapter.atomicRedPacketOpen({ ...input, requestKey: 'rp_claim_002',
    expectedPacket: { id: 'rp_001', remaining: 100, opened: {} } });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧红包状态不能覆盖已领取状态');
  const wrongAmount = await adapter.atomicRedPacketOpen({ ...input, uid: 'u_other', publicId: '100902', requestKey: 'rp_claim_003',
    expectedPacket: clone(state.platform.roomStats.room_packet.redPackets.rp_001),
    nextPacket: { ...clone(state.platform.roomStats.room_packet.redPackets.rp_001), opened: { u_packet: 20, u_packet_2: 99 }, openedCount: 2, remaining: 1 }, amount: 99 });
  ok(!wrongAmount.ok && /计划已失效/.test(wrongAmount.err), '服务端重算红包金额');
  ok(idempotency.size === 1, '红包按请求号唯一幂等');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
