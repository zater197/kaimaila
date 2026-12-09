/* 关系拍卖：冻结/原桶退还/幂等/结算/目标同意与公开投影专项。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, 'data', 'test-relation-auction-' + process.pid + '.json');
try { fs.unlinkSync(DATA); } catch (_) {}
process.env.KM_DATA_FILE = DATA;
process.env.KM_TEST_ECONOMY = '1';

const store = require('./store');
const PublicId = require('./public_id');
const Gift = require('./gift');
const Auction = require('./relation_auction');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('✓', name); }
  catch (e) { fail++; console.error('✗', name, e.message); }
}
function total(uid) {
  return Gift.view(uid).available;
}
function user(uid, name) {
  store.touchUser(uid, name);
  const id = PublicId.ensure(store, uid, Date.now());
  return id;
}

const u1 = user('auction-user-1', '竞买人甲');
const u2 = user('auction-user-2', '竞买人乙');
const u3 = user('auction-user-3', '目标用户');

check('RBAC关系拍卖角色边界由模块外验证', () => {
  const RBAC = require('./admin_rbac');
  assert.strictEqual(RBAC.hasPermission({ adminId: 'r1', roles: ['relation_operator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] }, RBAC.PERMISSIONS.RELATION_AUCTION_WRITE, { orgId: 'kaimaila' }), true);
  assert.strictEqual(RBAC.hasPermission({ adminId: 'cs1', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] }, RBAC.PERMISSIONS.RELATION_AUCTION_WRITE, { orgId: 'kaimaila' }), false);
});

const now = Date.now();
const draft = Auction.createDraft({
  title: '本周 CP 关系称号', description: '竞得后仍需目标用户同意', relationType: 'cp',
  targetPublicId: u3, startAt: now - 1000, endAt: now + 60000, minBid: 100, step: 20,
}, { adminId: 'relation-op', tenantId: 'kaimaila', orgIds: ['kaimaila'] });
assert.strictEqual(draft.ok, true);
const aid = draft.auction.auctionId;
assert.strictEqual(Auction.publish(aid, { adminId: 'relation-op' }, now).ok, true);

check('首次出价冻结服务端钱包', () => {
  const before = total('auction-user-1');
  const r = Auction.bid('auction-user-1', aid, 100, 'order-1', now + 1);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(total('auction-user-1'), before - 100);
});

check('被超越后按原钻石桶退还', () => {
  const before = total('auction-user-1');
  const r = Auction.bid('auction-user-2', aid, 120, 'order-2', now + 2);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(total('auction-user-1'), before + 100);
  assert.strictEqual(total('auction-user-2'), 10000 - 120);
});

check('同一竞买人加价只保留一笔冻结', () => {
  const r = Auction.bid('auction-user-2', aid, 160, 'order-3', now + 3);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(total('auction-user-2'), 10000 - 160);
});

check('幂等重试不会重复扣款', () => {
  const before = total('auction-user-2');
  const r = Auction.bid('auction-user-2', aid, 160, 'order-3', now + 4);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.duplicate, true);
  assert.strictEqual(total('auction-user-2'), before);
});

check('公开投影不泄露内部 uid 和冻结桶', () => {
  const raw = JSON.stringify(Auction.getPublic(aid, now + 5));
  assert.strictEqual(raw.includes('auction-user-2'), false);
  assert.strictEqual(raw.includes('hold'), false);
  assert.strictEqual(raw.includes('currentBid'), true);
});

check('结算不自动强制建立 CP', () => {
  const r = Auction.settle(aid, now + 61000, false);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.auction.claim.status, 'PENDING_TARGET_CONSENT');
  assert.strictEqual(total('auction-user-2'), 10000 - 160);
  assert.ok(Auction.list({}).some((item) => item.auctionId === aid && item.status === 'SETTLED'));
});

check('目标同意通过回调交给关系领域落地', () => {
  const r = Auction.respond('auction-user-3', aid, true, () => ({ ok: true, relation: 'pending-or-active' }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.claim.status, 'ACCEPTED');
});

check('限时钻退还仍保留限时桶', () => {
  const granted = Gift.grantExpirable('auction-user-1', 300);
  assert.strictEqual(granted.ok, true);
  const start = Gift.view('auction-user-1');
  const draft2 = Auction.createDraft({ title: '限时钻测试', relationType: 'title', startAt: now - 1000, endAt: now + 60000, minBid: 200, step: 20 }, { adminId: 'relation-op' });
  Auction.publish(draft2.auction.auctionId, { adminId: 'relation-op' }, now);
  const bid = Auction.bid('auction-user-1', draft2.auction.auctionId, 200, 'order-exp', now + 1);
  assert.strictEqual(bid.ok, true);
  const outbid = Auction.bid('auction-user-3', draft2.auction.auctionId, 220, 'order-exp-2', now + 2);
  assert.strictEqual(outbid.ok, true);
  const end = Gift.view('auction-user-1');
  assert.strictEqual(end.expirable, start.expirable);
});

check('取消拍卖退还最高价冻结', () => {
  const draft3 = Auction.createDraft({ title: '取消退款测试', relationType: 'title', startAt: now - 1000, endAt: now + 60000, minBid: 200, step: 20 }, { adminId: 'relation-op' });
  Auction.publish(draft3.auction.auctionId, { adminId: 'relation-op' }, now);
  const before = total('auction-user-1');
  assert.strictEqual(Auction.bid('auction-user-1', draft3.auction.auctionId, 200, 'order-cancel', now + 1).ok, true);
  assert.strictEqual(Auction.cancel(draft3.auction.auctionId, { adminId: 'relation-op' }, now + 2).ok, true);
  assert.strictEqual(total('auction-user-1'), before);
});

try { fs.unlinkSync(DATA); } catch (_) {}
console.log(`汇总：通过 ${pass} / 失败 ${fail}`);
if (fail) process.exitCode = 1;
