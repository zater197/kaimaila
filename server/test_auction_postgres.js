/* PostgreSQL 关系拍卖资金边界：冻结、换手退还、幂等、取消退款和结算。 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_bidder_a', { diamonds: 300, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
  ['u_bidder_b', { diamonds: 200, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
]);
const idempotency = new Set();
const outbox = [];
const ledger = [];
const profileKey = Buffer.alloc(32, 0x5a);
function encryptBirthDate(uid, birthDate) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', profileKey, iv);
  cipher.setAAD(Buffer.from(`km_profiles:${uid}:birth_date:test_v1`, 'utf8'));
  const body = Buffer.concat([cipher.update(birthDate, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
const privateProfiles = new Map(['u_bidder_a', 'u_target'].map(uid => [uid, {
  birth_date_ciphertext: encryptBirthDate(uid, uid === 'u_target' ? '1993-06-01' : '1990-01-01'),
  birth_date_key_version: 'test_v1',
}]));
const pairKey = ['u_bidder_a', 'u_target'].sort().join('|');
const state = { follows: { u_bidder_a: ['u_target'], u_target: ['u_bidder_a'] }, blocks: {},
  platform: { bonds: {}, relations: { [pairKey]: { score: 800 } }, publicIds: { byUid: {
    u_bidder_a: '100001', u_target: '100003',
  } }, relationAuctions: {
  ra_cancel: { auctionId: 'ra_cancel', title: '取消测试', relationType: 'title', status: 'ACTIVE',
    startAt: 1, endAt: 9999999999999, minBid: 100, step: 20, currentBid: 0,
    currentBidderUid: '', hold: null, history: [], targetUid: '' },
  ra_settle: { auctionId: 'ra_settle', title: '结算测试', relationType: 'cp', status: 'ACTIVE',
    startAt: 1, endAt: 9999999999999, minBid: 100, step: 20, currentBid: 0,
    currentBidderUid: '', hold: null, history: [], targetUid: 'u_target' },
} } };

const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('FROM km_profiles') && q.includes('birth_date_ciphertext')) {
      const profile = privateProfiles.get(String(params[0]));
      return { rows: profile ? [{ ...profile, user_id: String(params[0]) }] : [] };
    }
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: state, version: 1 }] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('UPDATE km_state_projections')) { Object.assign(state, JSON.parse(String(params[0]))); return { rows: [] }; }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const w = wallets.get(String(params[0]));
      return { rows: w ? [{ ...w }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const w = wallets.get(String(params[0]));
      if (w) {
        w.diamonds = Number(params[1]); w.expirable_diamonds = Number(params[2]);
        w.free_gift_tickets = Number(params[3]); w.expire_at = Number(params[4]) || 0;
      }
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
    if (q.includes('INSERT INTO km_wallet_transactions')) { ledger.push({ kind: params[2], reference: params[1] }); return { rows: [] }; }
    if (q.includes('INSERT INTO km_wallet_entries')) { ledger.push({ bucket: params[3], delta: params[4], reference: params[5] }); return { rows: [] }; }
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 关系拍卖资金事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true,
    birthDateKey: profileKey, birthDateKeyVersion: 'test_v1' });
  const first = await adapter.atomicAuctionBid({ uid: 'u_bidder_a', publicId: '100001', auctionId: 'ra_cancel', amount: 120, clientOrderId: 'bid-a-1', at: 1000 });
  ok(first.ok && !first.duplicate && first.auction.currentBid === 120 && wallets.get('u_bidder_a').diamonds === 180,
    '首次竞价冻结金额并推进拍卖投影');
  const replay = await adapter.atomicAuctionBid({ uid: 'u_bidder_a', publicId: '100001', auctionId: 'ra_cancel', amount: 120, clientOrderId: 'bid-a-1', at: 1001 });
  ok(replay.ok && replay.duplicate && wallets.get('u_bidder_a').diamonds === 180,
    '同一竞价请求重放不重复冻结');
  const second = await adapter.atomicAuctionBid({ uid: 'u_bidder_b', publicId: '100002', auctionId: 'ra_cancel', amount: 140, clientOrderId: 'bid-b-1', at: 1002 });
  ok(second.ok && second.outbidUid === 'u_bidder_a' && wallets.get('u_bidder_b').diamonds === 60
    && wallets.get('u_bidder_a').diamonds === 300,
    '换手竞价原冻结退还并只冻结新最高价');
  const tooLow = await adapter.atomicAuctionBid({ uid: 'u_bidder_a', publicId: '100001', auctionId: 'ra_cancel', amount: 140, clientOrderId: 'bid-a-low', at: 1003 });
  ok(!tooLow.ok && wallets.get('u_bidder_a').diamonds === 300, '低于加价幅度不改变钱包');
  const cancelled = await adapter.atomicAuctionCancel({ auctionId: 'ra_cancel', at: 1004 });
  ok(cancelled.ok && cancelled.auction.status === 'CANCELLED' && wallets.get('u_bidder_b').diamonds === 200,
    '取消拍卖原子退还最高价冻结');
  const cancelReplay = await adapter.atomicAuctionCancel({ auctionId: 'ra_cancel', at: 1005 });
  ok(cancelReplay.ok && cancelReplay.idempotent && wallets.get('u_bidder_b').diamonds === 200,
    '取消拍卖重放不重复退款');
  const third = await adapter.atomicAuctionBid({ uid: 'u_bidder_a', publicId: '100001', auctionId: 'ra_settle', amount: 100, clientOrderId: 'bid-a-2', at: 1000 });
  ok(third.ok && wallets.get('u_bidder_a').diamonds === 200, '第二场竞价独立锁定账户');
  const settled = await adapter.atomicAuctionSettle({ auctionId: 'ra_settle', at: 10000000000000 });
  ok(settled.ok && settled.auction.status === 'SETTLED' && settled.auction.winnerUid === 'u_bidder_a'
    && settled.auction.claim.status === 'PENDING_TARGET_CONSENT', '到期结算保留赢家冻结并生成目标同意凭证');
  const pendingClaim = await adapter.atomicAuctionClaim({ uid: 'u_bidder_a', publicId: '100001',
    auctionId: 'ra_settle', requestKey: 'claim-pending-001', at: 10000000000001 });
  ok(pendingClaim.ok && pendingClaim.waiting
    && pendingClaim.auction.claim.status === 'PENDING_TARGET_CONSENT', '目标未同意时赢家只能等待，不能提前领取关系');
  privateProfiles.set('u_target', { birth_date_ciphertext: encryptBirthDate('u_target', '2010-01-01'),
    birth_date_key_version: 'test_v1' });
  const youthConsent = await adapter.atomicAuctionRespond({ uid: 'u_target', publicId: '100003',
    auctionId: 'ra_settle', requestKey: 'respond-youth-001', accept: true, at: 10000000000002 });
  ok(!youthConsent.ok && youthConsent.code === 'youth_relationship_blocked'
    && state.platform.relationAuctions.ra_settle.claim.status === 'PENDING_TARGET_CONSENT',
    '未成年人同意关系被服务端密文年龄策略拒绝');
  privateProfiles.set('u_target', { birth_date_ciphertext: encryptBirthDate('u_target', '1993-06-01'),
    birth_date_key_version: 'test_v1' });
  const consent = await adapter.atomicAuctionRespond({ uid: 'u_target', publicId: '100003',
    auctionId: 'ra_settle', requestKey: 'respond-accept-001', accept: true, at: 10000000000003 });
  ok(consent.ok && consent.auction.claim.status === 'ACCEPTED' && consent.bond
    && consent.bond.status === 'active' && state.platform.bonds[pairKey].requester === 'u_bidder_a',
    'CP 同意、关系创建和拍卖凭证在同一数据库事务完成');
  const consentReplay = await adapter.atomicAuctionRespond({ uid: 'u_target', publicId: '100003',
    auctionId: 'ra_settle', requestKey: 'respond-accept-001', accept: true, at: 10000000000004 });
  ok(consentReplay.ok && consentReplay.duplicate && state.platform.bonds[pairKey].status === 'active',
    '同意请求重放不会重复创建关系或重复写状态');
  const claimed = await adapter.atomicAuctionClaim({ uid: 'u_bidder_a', publicId: '100001',
    auctionId: 'ra_settle', requestKey: 'claim-after-consent-001', at: 10000000000005 });
  ok(claimed.ok && !claimed.waiting && claimed.auction.claim.status === 'CLAIMED', '双方同意后赢家才可领取关系凭证');
  const settleReplay = await adapter.atomicAuctionSettle({ auctionId: 'ra_settle', at: 10000000000001 });
  ok(settleReplay.ok && settleReplay.idempotent && wallets.get('u_bidder_a').diamonds === 200,
    '结算重放不重复扣款或改变赢家');
  ok(outbox.some(x => x.ref === 'auction_bid:ra_cancel:bid-b-1')
    && outbox.some(x => x.ref === 'auction_cancel:ra_cancel')
    && outbox.some(x => x.ref === 'auction_settle:ra_settle')
    && outbox.some(x => x.ref === 'auction_respond:ra_settle:respond-accept-001')
    && outbox.some(x => x.ref === 'auction_relationship:ra_settle:respond-accept-001')
    && outbox.some(x => x.ref === 'auction_claim:ra_settle:claim-after-consent-001')
    && ledger.some(x => x.bucket === 'diamonds' && x.delta === 120),
    '竞价、退款、结算、同意和关系创建均写入 outbox 与不可变流水');
  console.log(`\n结果: ${pass}/15`);
})().catch(error => { console.error(error); process.exitCode = 1; });
