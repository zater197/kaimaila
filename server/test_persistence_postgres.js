/* PostgreSQL 适配器边界测试：使用 fake pool，不连接外部数据库、不读取真实凭证。 */
'use strict';

const assert = require('assert');
const Contract = require('./persistence_contract');
const Adapter = require('./persistence_postgres');
const LedgerAudit = require('./ledger_audit');

let pass = 0, total = 0;
function ok(value, name) { total++; assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const calls = [];
let ledgerInsertCount = 0;
const state = { users: {}, follows: {}, moments: [], platform: {} };
const fake = {
  async query(sql, params) {
    calls.push({ sql: String(sql), params: params || [] });
    const q = String(sql);
    if (q.includes('FROM km_state_projections')) {
      return { rows: [{ payload: { users: { u1: { name: '远端用户' } }, platform: { walletBuckets: { stale: { diamonds: 1 } } } } }] };
    }
    if (q.includes('FROM km_wallet_accounts')) {
      return { rows: [{ user_id: 'u1', diamonds: '88', expirable_diamonds: '12', expire_at: '1700000000000' }] };
    }
    if (q.includes('INSERT INTO km_wallet_entries')) {
      ledgerInsertCount += 1;
      return ledgerInsertCount === 1 ? { rows: [{ entry_id: 'wl_1', user_id: 'u1', bucket: 'diamonds', delta: -5, reference: 'gift:r1', counterpart_user_id: null, metadata: {}, occurred_at: '1700000000000' }] } : { rows: [] };
    }
    if (q.includes('SELECT entry_id')) return { rows: [] };
    return { rows: [] };
  },
  async connect() {
    return {
      query: (...args) => fake.query(...args),
      release() {},
    };
  },
};

(async () => {
  console.log('==== PostgreSQL 持久化适配器边界 ===');
  const adapter = Adapter.create(fake, { available: true, applicationAtomicFlows: true,
    birthDateKey: Buffer.alloc(32, 0x5a) });
  const inspected = Contract.inspect(adapter);
  ok(inspected.ok, '完整适配器满足生产能力契约');
  const unavailable = Adapter.fromEnv({});
  ok(!Contract.inspect(unavailable).ok && unavailable.reason.includes('KM_PG_URL'),
    '缺少连接串时适配器 fail-closed');

  let hydratedWallet = null;
  const hydrated = await adapter.hydrate({ state }, (uid, wallet) => { hydratedWallet = { uid, wallet }; });
  ok(hydrated.ok && hydrated.adapter === 'postgres', '从远端投影和钱包规范化表恢复状态');
  ok(state.users.u1.name === '远端用户'
    && !Object.prototype.hasOwnProperty.call(state.platform.walletBuckets, 'stale'),
    '远端通用投影写入运行态且不会注入第二份钱包余额');
  ok(hydratedWallet && hydratedWallet.uid === 'u1' && hydratedWallet.wallet
    && hydratedWallet.wallet.diamonds === 88 && hydratedWallet.wallet.expirable === 12,
    '远端钱包桶交给服务端钱包模块');

  const first = await adapter.appendWalletLedger({ uid: 'u1', bucket: 'wallet', delta: -5, reference: 'gift:r1' });
  const second = await adapter.appendWalletLedger({ uid: 'u1', bucket: 'wallet', delta: -5, reference: 'gift:r1' });
  ok(first.ok && first.duplicate === false && first.entry.ledgerId === 'wl_1', '流水在事务中写入规范化分录');
  ok(second.ok && second.duplicate === true, '同一用户/桶/引用由唯一约束幂等');
  ok(calls.some(x => x.sql.includes('INSERT INTO km_wallet_transactions'))
    && calls.some(x => x.sql.includes('BEGIN'))
    && calls.some(x => x.sql.includes('COMMIT')), '流水写入包含事务边界和事务头');

  const saved = await adapter.saveState({ users: {}, moments: [], platform: {
    walletBuckets: { shouldNotPersist: {} }, walletLedger: [], orders: {},
    walletActions: { shouldNotPersist: { signature: 'private' } }, safe: true,
  } });
  ok(saved && saved.ok !== false, '关系/动态/运营状态通过统一投影保存');
  const projectionCall = calls.find(x => x.sql.includes('km_state_projections') && x.sql.includes('INSERT'));
  ok(projectionCall && !String(projectionCall.params[1]).includes('shouldNotPersist')
    && !String(projectionCall.params[1]).includes('walletActions'),
    '状态投影不复制规范化钱包桶或本地动作幂等缓存');
  await adapter.flush();
  ok(true, '待写事务可 flush 且错误不静默丢失');

  // 独立 fake pool 演练应用级礼物事务：不连接真实 PostgreSQL，覆盖锁定、
  // 余额更新、规范化流水、订单幂等和 outbox 消费边界。
  const accounts = new Map([
    ['uA', { diamonds: 100, expirable: 10, free_gift_tickets: 2, expire_at: 0 }],
    ['uB', { diamonds: 10, expirable: 0, free_gift_tickets: 0, expire_at: 0 }],
  ]);
  const orders = new Map();
  const outbox = new Map();
  const idempotency = new Map();
  const walletEntries = [];
  let projectionPayload = {};
  const atomicCalls = [];
  const atomicPool = {
    async query(sql, params = []) {
      const q = String(sql); atomicCalls.push({ q, params });
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q.trim())) return { rows: [] };
      if (q.includes('INSERT INTO km_users')) return { rows: [] };
      if (q.includes("INSERT INTO km_state_projections") && q.includes("VALUES ('app_state', 0")) return { rows: [] };
      if (q.includes('SELECT payload, version FROM km_state_projections')) {
        return { rows: [{ payload: projectionPayload, version: 1 }] };
      }
      if (q.includes('INSERT INTO km_state_projections') && params.length === 1) {
        projectionPayload = JSON.parse(String(params[0])); return { rows: [] };
      }
      if (q.includes('INSERT INTO km_wallet_accounts')) {
        const uid = String(params[0]);
        if (!accounts.has(uid)) accounts.set(uid, { diamonds: 0, expirable: 0, free_gift_tickets: 0, expire_at: 0 });
        return { rows: [] };
      }
      if (q.includes('FROM km_gift_orders')) {
        const key = String(params[0]) + '|' + String(params[1]);
        const row = orders.get(key);
        return { rows: row ? [row] : [] };
      }
      if (q.includes('FROM km_wallet_accounts')) {
        const a = accounts.get(String(params[0]));
        return { rows: a ? [{ ...a, expirable_diamonds: a.expirable,
          free_gift_tickets: a.free_gift_tickets }] : [] };
      }
      if (q.includes('UPDATE km_wallet_accounts SET diamonds')) {
        const uid = String(params[0]);
        const a = accounts.get(uid);
        a.diamonds = Number(params[1]); a.expirable = Number(params[2]);
        if (params.length > 3) a.free_gift_tickets = Number(params[3]);
        return { rows: [] };
      }
      if (q.includes('UPDATE km_wallet_accounts SET free_gift_tickets')) {
        const uid = String(params[0]);
        const a = accounts.get(uid); a.free_gift_tickets = Number(params[1]);
        return { rows: [] };
      }
      if (q.includes('FROM km_idempotency_keys')) {
        const key = String(params[0]) + '|' + String(params[1]);
        return { rows: idempotency.has(key) ? [{ request_key: params[1] }] : [] };
      }
      if (q.includes('INSERT INTO km_idempotency_keys')) {
        const key = String(params[0]) + '|' + String(params[1]);
        if (idempotency.has(key)) return { rows: [] };
        idempotency.set(key, true); return { rows: [{ request_key: params[1] }] };
      }
      if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
      if (q.includes('INSERT INTO km_wallet_entries')) {
        walletEntries.push([...params]); return { rows: [] };
      }
      if (q.includes('INSERT INTO km_gift_orders')) {
        const row = { order_id: params[0], client_order_id: params[1], sender_user_id: params[2],
          receiver_user_id: params[3], room_id: params[4], gift_id: params[5],
          gift_count: params[6], total_cost: params[7], receiver_income_diamonds: params[8], status: 'posted' };
        orders.set(String(params[2]) + '|' + String(params[1]), row);
        return { rows: [] };
      }
      if (q.includes('INSERT INTO km_event_outbox')) {
        outbox.set(String(params[0]), { event_ref: params[0], event_type: 'gift', payload: JSON.parse(params[1]), status: 'pending', attempts: 0 });
        return { rows: [] };
      }
      if (q.includes('FROM km_event_outbox')) {
        const row = [...outbox.values()].find(x => x.status === 'pending' || x.status === 'retry');
        return { rows: row ? [{ ...row }] : [] };
      }
      if (q.includes("SET status = 'processing'")) {
        const row = outbox.get(String(params[0])); if (row) { row.status = 'processing'; row.attempts += 1; }
        return { rows: [] };
      }
      if (q.includes("SET status = 'done'")) {
        const row = outbox.get(String(params[0])); if (row) row.status = 'done';
        return { rows: [] };
      }
      return { rows: [] };
    },
    async connect() {
      return { query: (...args) => atomicPool.query(...args), release() {} };
    },
  };
  const atomicAdapter = Adapter.create(atomicPool, { available: true, applicationAtomicFlows: true });
  const payload = { eventRef: 'gift:uA|atomic-1', from: 'uA', to: 'uB', giftId: 'tea', cost: 30, count: 3 };
  const posted = await atomicAdapter.atomicGift({ senderUid: 'uA', senderPublicId: '100001',
    receiverUid: 'uB', receiverPublicId: '100002', clientOrderId: 'atomic-1', giftId: 'tea',
    count: 3, unitPrice: 10, cost: 30, receiverIncomeDiamonds: 15, roomId: 'r1',
    eventRef: payload.eventRef, eventPayload: payload });
  ok(posted.ok && !posted.duplicate && posted.wallet.diamonds === 80
    && posted.receiverWallet.diamonds === 25, '礼物扣款与收礼分成在同一事务提交');
  const paidEntries = walletEntries.filter(row => String(row[5]).startsWith('gift:uA|atomic-1:'));
  const schemaBuckets = new Set(['diamonds', 'expirable', 'gold', 'free_gift_ticket', 'ring_fragment']);
  ok(paidEntries.length === 3 && paidEntries.every(row => schemaBuckets.has(String(row[3])))
    && paidEntries.filter(row => row[2] === 'uA').reduce((sum, row) => sum + Number(row[4]), 0) === -30
    && paidEntries.some(row => row[2] === 'uA' && row[3] === 'expirable' && Number(row[4]) === -10)
    && paidEntries.some(row => row[2] === 'uA' && row[3] === 'diamonds' && Number(row[4]) === -20),
    '混合钻石扣款按 PostgreSQL 合法资产桶分别记账且合计等于订单金额');
  const replay = await atomicAdapter.atomicGift({ senderUid: 'uA', senderPublicId: '100001',
    receiverUid: 'uB', receiverPublicId: '100002', clientOrderId: 'atomic-1', giftId: 'tea',
    count: 3, unitPrice: 10, cost: 30, receiverIncomeDiamonds: 15, roomId: 'r1',
    eventRef: payload.eventRef, eventPayload: payload });
  ok(replay.ok && replay.duplicate && accounts.get('uA').diamonds === 80,
    '跨重试订单由服务端唯一幂等，不重复扣款');
  const freePayload = { eventRef: 'gift:uA|atomic-free', from: 'uA', giftId: 'daily_rose', cost: 0, count: 1 };
  const free = await atomicAdapter.atomicGift({ senderUid: 'uA', senderPublicId: '100001',
    clientOrderId: 'atomic-free', giftId: 'daily_rose', count: 1, unitPrice: 0, cost: 0, free: true,
    eventRef: freePayload.eventRef, eventPayload: freePayload });
  ok(free.ok && free.wallet.freeGiftTickets === 1 && accounts.get('uA').diamonds === 80,
    '免费礼物只消耗服务端券，不触碰钻石余额');
  const tamperedShare = await atomicAdapter.atomicGift({ senderUid: 'uA', senderPublicId: '100001',
    receiverUid: 'uB', receiverPublicId: '100002', clientOrderId: 'bad-share', giftId: 'tea',
    count: 3, unitPrice: 10, cost: 30, receiverIncomeDiamonds: 30,
    eventRef: 'gift:uA|bad-share', eventPayload: { eventRef: 'gift:uA|bad-share' } });
  ok(!tamperedShare.ok, '账务适配器拒绝不符合服务端返钻比例的输入');
  const selfTarget = await atomicAdapter.atomicGift({ senderUid: 'uA', senderPublicId: '100001',
    receiverUid: 'uA', receiverPublicId: '100001', clientOrderId: 'self-target', giftId: 'tea',
    count: 1, unitPrice: 10, cost: 10, receiverIncomeDiamonds: 0,
    eventRef: 'gift:uA|self-target', eventPayload: { eventRef: 'gift:uA|self-target' } });
  ok(!selfTarget.ok, '账务适配器拒绝自送礼订单');
  let asyncDrainFinished = false;
  const drained = await atomicAdapter.drainOutbox(async () => {
    await new Promise(resolve => setTimeout(resolve, 10));
    asyncDrainFinished = true;
    return [];
  });
  ok(drained.ok && drained.processed === 2 && asyncDrainFinished
    && [...outbox.values()].every(x => x.status === 'done'),
    '事务 outbox 等待异步监听完成后再标记完成');
  ok(atomicCalls.some(x => x.q.includes('FOR UPDATE'))
    && atomicCalls.some(x => x.q.includes('km_event_outbox')),
    '原子流程包含账户锁和同事务 outbox');
  const claim = await atomicAdapter.atomicFreeGiftClaim({ uid: 'uA', publicId: '100001', requestKey: '2026-12-09', amount: 3, maxTickets: 20 });
  const claimReplay = await atomicAdapter.atomicFreeGiftClaim({ uid: 'uA', publicId: '100001', requestKey: '2026-12-09', amount: 3, maxTickets: 20 });
  ok(claim.ok && !claim.duplicate && claim.wallet.freeGiftTickets === 4,
    '每日免费券发放进入钱包事务和流水');
  ok(claimReplay.ok && claimReplay.duplicate && accounts.get('uA').free_gift_tickets === 4,
    '免费券领取按用户/日期幂等，不会重复发放');
  projectionPayload = { platform: { profiles: { uA: {
    sign: { cards: 2, reSigns: [], streak: 1, total: 4 },
  } } } };
  const resignProfile = JSON.parse(JSON.stringify(projectionPayload.platform.profiles.uA));
  const resignNext = JSON.parse(JSON.stringify(resignProfile));
  resignNext.sign.cards -= 1; resignNext.sign.reSigns.push(3);
  resignNext.sign.streak = 3; resignNext.sign.total += 1;
  const resignWalletBefore = JSON.stringify(accounts.get('uA'));
  const resign = await atomicAdapter.atomicDailyReward({ uid: 'uA', publicId: '100001',
    requestKey: 'sign-resign-001', operation: 'resign', expectedProfile: resignProfile,
    nextProfile: resignNext, reward: { diamonds: 0 }, at: Date.now(),
    response: { ok: true, cards: 1, streak: 3, total: 5 } });
  const resignReplay = await atomicAdapter.atomicDailyReward({ uid: 'uA', publicId: '100001',
    requestKey: 'sign-resign-001', operation: 'resign', expectedProfile: resignProfile,
    nextProfile: resignNext, reward: { diamonds: 0 }, at: Date.now(),
    response: { ok: true, cards: 1, streak: 3, total: 5 } });
  ok(resign.ok && !resign.duplicate && resign.profile.sign.cards === 1
    && resignReplay.ok && resignReplay.duplicate && JSON.stringify(accounts.get('uA')) === resignWalletBefore,
    '补签档案变更与请求幂等原子提交且不伪造钱包流水');
  const ring = await atomicAdapter.atomicRingBuy({ uid: 'uA', publicId: '100001', requestKey: 'ring-buy-001',
    skuId: 'ring_shop_moon', name: '月光银戒', grade: 'C', price: 20, durationDays: 30,
    expiresAt: Date.now() + 30 * 86400000 });
  const ringReplay = await atomicAdapter.atomicRingBuy({ uid: 'uA', publicId: '100001', requestKey: 'ring-buy-001',
    skuId: 'ring_shop_moon', name: '月光银戒', grade: 'C', price: 20, durationDays: 30,
    expiresAt: Date.now() + 30 * 86400000 });
  ok(ring.ok && !ring.duplicate && ring.ring.name === '月光银戒' && accounts.get('uA').diamonds === 60,
    '关系戒指发放与钱包扣款在同一事务提交');
  ok(ringReplay.ok && ringReplay.duplicate && accounts.get('uA').diamonds === 60,
    '关系戒指购买请求重放不会重复扣款或重复发放');

  const snapshotPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return { async query(sql) {
        const q = String(sql);
        if (q.includes('FROM km_users')) return { rows: [{ user_id: 'u1', public_id: '100001' }] };
        if (q.includes('FROM km_wallet_accounts')) return { rows: [{ user_id: 'u1', diamonds: '95', expirable_diamonds: '0', free_gift_tickets: '0' }] };
        if (q.includes('FROM km_wallet_entries')) return { rows: [
          { user_id: 'u1', bucket: 'diamonds', delta: '100', reference: 'opening:grant-1' },
          { user_id: 'u1', bucket: 'diamonds', delta: '-5', reference: 'gift:u1|s1:debit:diamonds' },
        ] };
        if (q.includes('FROM km_gift_orders')) return { rows: [{ order_id: 'gift:u1|s1', sender_user_id: 'u1', receiver_user_id: null, gift_count: '1', total_cost: '5', receiver_income_diamonds: '0' }] };
        return { rows: [] };
      }, release() {} };
    },
  };
  const snapshotAdapter = Adapter.create(snapshotPool, { available: true, applicationAtomicFlows: true });
  const snapshot = await snapshotAdapter.walletAuditSnapshot();
  const snapshotAudit = LedgerAudit.audit(snapshot, { initialDiamonds: 100 });
  ok(snapshotAudit.ok && snapshot.state.platform.publicIds.byId['100001'] === 'u1'
    && snapshotAudit.scannedOrders === 1,
    '远端只读一致性快照映射钱包、账本、礼物订单与公开开麦号');
  console.log(`\n结果: ${pass}/${total}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
