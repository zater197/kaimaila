/* 关系拍卖领取与同意必须走远端原子入口，且响应只下发公开身份。 */
'use strict';

const assert = require('assert');
const persistence = require('./persistence');
const store = require('./store');
const Platform = require('./platform');

const previousRemote = persistence.remoteAuthoritative;
const previousClaim = persistence.atomicAuctionClaim;
const previousRespond = persistence.atomicAuctionRespond;
const previousSave = store.saveSoon;
const sent = [];
let claimInput = null;
let respondInput = null;
const auctionId = 'ra_remote_consent';
const auction = {
  auctionId, title: '关系邀请测试', description: '', relationType: 'title', targetUid: 'u_target',
  startAt: 1, endAt: 2, status: 'SETTLED', minBid: 1, step: 1, currentBid: 20,
  currentBidderUid: 'u_winner', winnerUid: 'u_winner', history: [],
  claim: { status: 'PENDING_TARGET_CONSENT', relationType: 'title', winnerUid: 'u_winner',
    targetUid: 'u_target', createdAt: 3, acceptedAt: 0 },
};

function check(value, message) { assert.ok(value, message); }

(async () => {
  try {
    persistence.remoteAuthoritative = true;
    store.saveSoon = () => {};
    store.state.users = { u_winner: { name: '竞得者' }, u_target: { name: '受邀者' } };
    store.state.platform = {
      ...(store.state.platform || {}), relationAuctions: { [auctionId]: auction }, bonds: {},
      publicIds: { next: 10, byUid: { u_winner: '100001', u_target: '100002' }, byId: {} },
    };
    persistence.atomicAuctionClaim = async input => {
      claimInput = input;
      return { ok: true, waiting: true, auction };
    };
    persistence.atomicAuctionRespond = async input => {
      respondInput = input;
      const accepted = { ...auction, claim: { ...auction.claim, status: 'ACCEPTED', acceptedAt: 4 } };
      const bond = { key: 'u_target|u_winner', requester: 'u_winner', target: 'u_target',
        type: 'cp', status: 'active', createdAt: 4, acceptedAt: 4, expiresAt: 5 };
      return { ok: true, auction: accepted, bond };
    };

    const handler = Platform.makeHandler({}, new Map());
    const winnerSession = { id: 'u_winner', name: '竞得者' };
    handler({ send: raw => sent.push(JSON.parse(raw)) }, winnerSession,
      { t: 'auction_claim', auctionId, requestId: 'claim-remote-001' });
    await winnerSession.auctionConsentTail;
    check(claimInput && claimInput.uid === 'u_winner' && claimInput.requestKey === 'claim-remote-001',
      '领取路由把身份与幂等请求交给远端事务');
    check(sent.at(-1).t === 'auction_claim_ok' && sent.at(-1).waiting,
      '领取路由保留等待受邀者同意的状态');

    const targetSession = { id: 'u_target', name: '受邀者' };
    handler({ send: raw => sent.push(JSON.parse(raw)) }, targetSession,
      { t: 'auction_offer_respond', auctionId, requestId: 'respond-remote-001', accept: true });
    await targetSession.auctionConsentTail;
    check(respondInput && respondInput.uid === 'u_target' && respondInput.accept === true
      && respondInput.requestKey === 'respond-remote-001', '同意路由走远端原子响应入口');
    check(sent.at(-1).t === 'auction_offer_respond_ok'
      && !JSON.stringify(sent.at(-1)).includes('u_winner') && !JSON.stringify(sent.at(-1)).includes('u_target'),
      '响应只返回公开拍卖视图，不泄露内部用户 ID');
    check(store.state.platform.bonds['u_target|u_winner'].status === 'active',
      '远端事务返回的关系投影同步到当前读模型');
    console.log('结果: 5/5');
  } finally {
    persistence.remoteAuthoritative = previousRemote;
    persistence.atomicAuctionClaim = previousClaim;
    persistence.atomicAuctionRespond = previousRespond;
    store.saveSoon = previousSave;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
