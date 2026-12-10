/*
 * 关系拍卖（服务端权威、可审计、非强制关系）。
 *
 * 竞价不是普通送礼：最高价必须先冻结，换人出价时原冻结按原钻石桶退回，
 * 到期结算后才消费。拍卖本身只产生“关系邀请凭证”，不会绕过双方关注、
 * 亲密值和目标用户同意；真正关系仍由 platform 的关系规则落地。
 */
'use strict';

const crypto = require('crypto');
const store = require('./store');
const persistence = require('./persistence');
const Gift = require('./gift');
const PublicId = require('./public_id');
const AgePolicy = require('./age_policy');

const RELATION_TYPES = Object.freeze({
  cp: 'CP',
  brother: '兄弟',
  mentor: '师徒',
  guard: '守护',
  title: '关系称号',
});
const STATUSES = Object.freeze({ DRAFT: 'DRAFT', ACTIVE: 'ACTIVE', SETTLED: 'SETTLED', CANCELLED: 'CANCELLED' });
const MAX_DURATION_MS = 72 * 3600 * 1000;
const MAX_BID = 100000000;
const MAX_HISTORY = 500;

function platform() {
  if (!store.state.platform || typeof store.state.platform !== 'object') store.state.platform = {};
  if (!store.state.platform.relationAuctions || typeof store.state.platform.relationAuctions !== 'object') {
    store.state.platform.relationAuctions = {};
  }
  return store.state.platform;
}

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function integer(value, fallback = 0) {
  const n = Number(value);
  return Number.isInteger(n) ? n : fallback;
}

function nowOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function auctionId() {
  return 'ra_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
}

function bidId() {
  return 'rab_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
}

function validRelationType(value) {
  const type = text(value, 24).toLowerCase();
  return Object.prototype.hasOwnProperty.call(RELATION_TYPES, type) ? type : '';
}

function publicId(uid) {
  return uid ? PublicId.publicIdOf(store, String(uid)) : '';
}

function publicName(uid) {
  const profile = uid ? (store.getProfile(String(uid)) || {}) : {};
  return text(profile.name || '玩家', 24) || '玩家';
}

function targetUidFor(input) {
  if (!input) return '';
  const supplied = text(input, 64);
  if (!supplied) return '';
  // 后台只允许传公开开麦号；内部 uid 不作为公开 API 输入。
  return PublicId.lookup(store, supplied) || '';
}

function wallet(uid) {
  const w = Gift.walletOf(String(uid));
  Gift.sweepExpired(w, String(uid));
  return w;
}

function persistWallet(uid, w) {
  persistence.upsertWallet(String(uid), w);
}

function holdFromWallet(uid, amount, reference = '') {
  const n = integer(amount, -1);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_BID) return null;
  const w = wallet(uid);
  const available = (Number(w.diamonds) || 0) + (Number(w.expirable) || 0);
  if (available < n) return null;
  // 与礼物消费保持一致：先用限时钻，未过期桶的过期时间随冻结记录保留。
  const expirable = Math.min(Number(w.expirable) || 0, n);
  const diamonds = n - expirable;
  const expireAt = expirable > 0 ? Number(w.expireAt) || 0 : 0;
  w.expirable = (Number(w.expirable) || 0) - expirable;
  w.diamonds = (Number(w.diamonds) || 0) - diamonds;
  if (!w.expirable) w.expireAt = 0;
  Gift.recordLedger({ uid, bucket: 'wallet', delta: -n,
    reference: reference || `auction_hold:${uid}:${Date.now()}:${n}`, kind: 'auction_hold' });
  persistWallet(uid, w);
  return { amount: n, expirable, diamonds, expireAt, heldAt: Date.now() };
}

function releaseHold(uid, hold, at, reference = '') {
  if (!hold || !uid) return { amount: 0, expired: 0 };
  const w = wallet(uid);
  const expired = hold.expirable > 0 && hold.expireAt > 0 && nowOf(at) >= hold.expireAt;
  const expirable = expired ? 0 : Math.max(0, integer(hold.expirable, 0));
  const diamonds = Math.max(0, integer(hold.diamonds, 0));
  if (diamonds > 0) w.diamonds = (Number(w.diamonds) || 0) + diamonds;
  if (expirable > 0) {
    // 多个冻结不能覆盖更早的限时钻到期时间。
    w.expirable = (Number(w.expirable) || 0) + expirable;
    const oldExpire = Number(w.expireAt) || 0;
    w.expireAt = oldExpire && oldExpire < hold.expireAt ? oldExpire : hold.expireAt;
  }
  const restored = diamonds + expirable;
  if (restored > 0) Gift.recordLedger({ uid, bucket: 'wallet', delta: restored,
    reference: reference || `auction_release:${uid}:${hold.heldAt}:${hold.amount}`, kind: 'auction_hold_release' });
  persistWallet(uid, w);
  return { amount: restored, expired: expired ? Math.max(0, integer(hold.expirable, 0)) : 0 };
}

function takeExactHold(uid, hold) {
  // 同一事件循环内用于“同一竞买人加价失败后的回滚”，不接受客户端输入。
  const w = wallet(uid);
  const expirable = Math.max(0, integer(hold && hold.expirable, 0));
  const diamonds = Math.max(0, integer(hold && hold.diamonds, 0));
  if ((Number(w.expirable) || 0) < expirable || (Number(w.diamonds) || 0) < diamonds) return false;
  w.expirable -= expirable;
  w.diamonds -= diamonds;
  if (!w.expirable) w.expireAt = 0;
  Gift.recordLedger({ uid, bucket: 'wallet', delta: -(expirable + diamonds),
    reference: `auction_rollback:${uid}:${hold && hold.heldAt}:${hold && hold.amount}`, kind: 'auction_hold_rollback' });
  persistWallet(uid, w);
  return true;
}

function holdView(hold) {
  if (!hold) return null;
  return { amount: integer(hold.amount), heldAt: integer(hold.heldAt), expiresAt: integer(hold.expireAt) };
}

function publicBid(row) {
  return {
    bidId: text(row.bidId, 96), publicId: publicId(row.uid), name: publicName(row.uid),
    amount: integer(row.amount), at: integer(row.at),
  };
}

function publicAuction(row, includeHistory = true) {
  if (!row) return null;
  const current = row.currentBidderUid ? {
    publicId: publicId(row.currentBidderUid), name: publicName(row.currentBidderUid),
  } : null;
  const out = {
    auctionId: text(row.auctionId, 96), title: text(row.title, 64), description: text(row.description, 240),
    relationType: text(row.relationType, 24), relationName: RELATION_TYPES[row.relationType] || row.relationType,
    targetPublicId: row.targetUid ? publicId(row.targetUid) : '',
    targetName: row.targetUid ? publicName(row.targetUid) : '',
    startAt: integer(row.startAt), endAt: integer(row.endAt), status: text(row.status, 16),
    minBid: integer(row.minBid), step: integer(row.step), currentBid: integer(row.currentBid), current,
    winner: row.winnerUid ? { publicId: publicId(row.winnerUid), name: publicName(row.winnerUid) } : null,
    claim: row.claim ? {
      status: text(row.claim.status, 32), relationType: text(row.claim.relationType, 24),
      winnerPublicId: publicId(row.claim.winnerUid), targetPublicId: publicId(row.claim.targetUid),
      acceptedAt: integer(row.claim.acceptedAt),
    } : null,
  };
  if (includeHistory) out.history = (Array.isArray(row.history) ? row.history : []).slice(-20).map(publicBid);
  return out;
}

function get(auctionIdValue) {
  return platform().relationAuctions[text(auctionIdValue, 96)] || null;
}

function expired(row, at) {
  return row && row.status === STATUSES.ACTIVE && nowOf(at) >= Number(row.endAt);
}

function settle(auctionIdValue, at, force = false) {
  const row = get(auctionIdValue);
  if (!row) return { err: '关系拍卖不存在' };
  if (row.status !== STATUSES.ACTIVE) return { ok: true, auction: publicAuction(row), idempotent: true };
  const now = nowOf(at);
  if (!force && now < row.endAt) return { err: '拍卖尚未结束' };
  row.status = STATUSES.SETTLED;
  row.settledAt = now;
  row.winnerUid = row.currentBidderUid || '';
  row.claim = row.winnerUid ? {
    status: row.targetUid && row.targetUid !== row.winnerUid ? 'PENDING_TARGET_CONSENT' : 'READY',
    relationType: row.relationType,
    winnerUid: row.winnerUid,
    targetUid: row.targetUid || '',
    createdAt: now,
    acceptedAt: 0,
  } : null;
  // winner 的冻结成为最终消费；保留内部 hold 作为审计记录，但不再可退款。
  if (row.currentBidderUid && row.hold) row.hold.settledAt = now;
  store.saveSoon();
  if (row.winnerUid) {
    store.notify(row.winnerUid, 'auction_settled', {
      auctionId: row.auctionId, publicId: publicId(row.targetUid), status: row.claim.status,
    });
  }
  if (row.targetUid && row.targetUid !== row.winnerUid) {
    store.notify(row.targetUid, 'auction_relation_offer', {
      auctionId: row.auctionId, fromPublicId: publicId(row.winnerUid), relationType: row.relationType,
    });
  }
  return { ok: true, auction: publicAuction(row) };
}

function sweep(at) {
  const now = nowOf(at);
  let changed = false;
  for (const row of Object.values(platform().relationAuctions)) {
    if (!expired(row, now)) continue;
    settle(row.auctionId, now, false);
    changed = true;
  }
  if (changed) store.saveSoon();
}

function list(filter = {}, at) {
  sweep(at);
  const status = text(filter.status, 16).toUpperCase();
  const allowed = filter.includeDraft === true
    ? null
    : (status ? new Set([STATUSES.ACTIVE, STATUSES.SETTLED, STATUSES.CANCELLED]) : new Set([STATUSES.ACTIVE, STATUSES.SETTLED]));
  return Object.values(platform().relationAuctions)
    .filter(row => row && (!status || row.status === status) && (!allowed || allowed.has(row.status)))
    .sort((a, b) => Number(b.startAt) - Number(a.startAt))
    .slice(0, 100)
    .map(row => publicAuction(row, false));
}

function getPublic(auctionIdValue, at) {
  sweep(at);
  return publicAuction(get(auctionIdValue));
}

function createDraft(input = {}, actor = {}) {
  const relationType = validRelationType(input.relationType || 'title');
  if (!relationType) return { err: '关系类型无效' };
  const title = text(input.title, 64);
  if (!title) return { err: '拍卖标题不能为空' };
  const minBid = integer(input.minBid, 0), step = integer(input.step, 0);
  if (minBid <= 0 || minBid > MAX_BID || step <= 0 || step > MAX_BID) return { err: '起拍价或加价幅度无效' };
  const startAt = nowOf(input.startAt);
  const endAt = integer(input.endAt, 0);
  if (endAt <= startAt || endAt - startAt > MAX_DURATION_MS) return { err: '拍卖时长必须在72小时内' };
  const targetUid = targetUidFor(input.targetPublicId);
  if (['cp', 'brother', 'mentor', 'guard'].includes(relationType) && !targetUid) return { err: '该关系拍卖必须指定目标用户' };
  const id = auctionId();
  const row = {
    auctionId: id, title, description: text(input.description, 240), relationType,
    targetUid, startAt, endAt, minBid, step, status: STATUSES.DRAFT,
    creatorId: text(actor.adminId || actor.id, 128), tenantId: text(actor.tenantId || 'kaimaila', 128),
    orgId: text(actor.orgId || (Array.isArray(actor.orgIds) ? actor.orgIds[0] : '') || 'kaimaila', 128),
    createdAt: Date.now(), currentBid: 0, currentBidderUid: '', hold: null,
    history: [], winnerUid: '', claim: null,
  };
  platform().relationAuctions[id] = row;
  store.saveSoon();
  return { ok: true, auction: publicAuction(row), admin: { auctionId: id, status: row.status } };
}

function publish(auctionIdValue, actor = {}, at) {
  const row = get(auctionIdValue);
  if (!row) return { err: '关系拍卖不存在' };
  if (row.status !== STATUSES.DRAFT) return { err: '只有草稿可以发布' };
  const now = nowOf(at);
  if (row.endAt <= now) return { err: '拍卖结束时间已过' };
  row.status = STATUSES.ACTIVE;
  row.publishedAt = now;
  row.publishedBy = text(actor.adminId || actor.id, 128);
  store.saveSoon();
  return { ok: true, auction: publicAuction(row) };
}

function cancel(auctionIdValue, actor = {}, at) {
  const row = get(auctionIdValue);
  if (!row) return { err: '关系拍卖不存在' };
  if (![STATUSES.DRAFT, STATUSES.ACTIVE].includes(row.status)) return { err: '当前状态不能取消' };
  if (row.hold && row.currentBidderUid) releaseHold(row.currentBidderUid, row.hold, at);
  row.hold = null;
  row.status = STATUSES.CANCELLED;
  row.cancelledAt = nowOf(at);
  row.cancelledBy = text(actor.adminId || actor.id, 128);
  store.saveSoon();
  return { ok: true, auction: publicAuction(row) };
}

function bid(uid, auctionIdValue, amountValue, clientOrderId, at) {
  const userId = text(uid, 128);
  const row = get(auctionIdValue);
  if (!userId || !row) return { err: '关系拍卖不存在' };
  const order = text(clientOrderId, 96);
  if (!order) return { err: '缺少出价幂等号' };
  const previous = (row.history || []).find(item => item.uid === userId && item.clientOrderId === order);
  if (previous) return { ok: true, duplicate: true, auction: publicAuction(row), wallet: Gift.view(userId) };
  const now = nowOf(at);
  if (row.status === STATUSES.ACTIVE && now >= row.endAt) settle(row.auctionId, now, false);
  if (row.status !== STATUSES.ACTIVE) return { err: '拍卖已结束或不可竞价', auction: publicAuction(row) };
  if (now < row.startAt) return { err: '拍卖尚未开始' };
  const ageGate = AgePolicy.auctionGate(store, userId, row.targetUid);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const amount = integer(amountValue, -1);
  if (row.targetUid && row.targetUid === userId) return { err: '不能竞拍与自己的关系' };
  const minimum = row.currentBid > 0 ? row.currentBid + row.step : row.minBid;
  if (amount < minimum || amount > MAX_BID) return { err: `出价至少为${minimum}钻` };

  const oldUid = row.currentBidderUid;
  const oldHold = row.hold;
  let nextHold;
  if (oldUid === userId && oldHold) {
    releaseHold(userId, oldHold, now);
    nextHold = holdFromWallet(userId, amount, `auction:${row.auctionId}:hold:${userId}:${order}`);
    if (!nextHold) {
      // 同步回滚；如果限时桶在极端时间边界已经过期，只恢复仍然有效的部分，
      // 并让本次加价失败，不会凭空制造资产。
      takeExactHold(userId, oldHold);
      return { err: '钻石不足，原出价保持不变', auction: publicAuction(row), wallet: Gift.view(userId) };
    }
  } else {
    nextHold = holdFromWallet(userId, amount, `auction:${row.auctionId}:hold:${userId}:${order}`);
    if (!nextHold) return { err: '钻石不足', wallet: Gift.view(userId) };
    if (oldUid && oldHold) releaseHold(oldUid, oldHold, now);
  }
  row.currentBid = amount;
  row.currentBidderUid = userId;
  row.hold = nextHold;
  const bid = { bidId: bidId(), uid: userId, amount, at: now, clientOrderId: order };
  row.history = Array.isArray(row.history) ? row.history : [];
  row.history.push(bid);
  if (row.history.length > MAX_HISTORY) row.history = row.history.slice(-MAX_HISTORY);
  store.saveSoon();
  if (oldUid && oldUid !== userId) {
    store.notify(oldUid, 'auction_outbid', {
      auctionId: row.auctionId, publicId: publicId(userId), amount,
    });
  }
  return { ok: true, auction: publicAuction(row), wallet: Gift.view(userId), bid: publicBid(bid) };
}

/**
 * 远端权威模式的异步竞价入口：冻结、换手退还和拍卖投影必须由数据库事务完成。
 * 本机模式继续复用上面的同步实现，方便局域网验收和现有测试。
 */
async function bidAsync(uid, auctionIdValue, amountValue, clientOrderId, at) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicAuctionBid !== 'function') {
    return bid(uid, auctionIdValue, amountValue, clientOrderId, at);
  }
  const userId = text(uid, 128);
  const id = text(auctionIdValue, 96);
  const order = text(clientOrderId, 96);
  const row = get(id);
  if (!userId || !row) return { err: '关系拍卖不存在' };
  const ageGate = AgePolicy.auctionGate(store, userId, row.targetUid);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  const result = await persistence.atomicAuctionBid({
    uid: userId, publicId: publicId(userId), auctionId: id,
    amount: amountValue, clientOrderId: order, at,
  });
  if (result && result.auction) platform().relationAuctions[id] = result.auction;
  if (result && result.outbidUid) {
    store.notify(result.outbidUid, 'auction_outbid', {
      auctionId: id, publicId: publicId(userId), amount: integer(amountValue),
    });
  }
  if (result && result.code === 'AUCTION_ENDED') {
    const settled = await settleAsync(id, at, false);
    if (settled && settled.auction) result.auction = settled.auction;
    result.err = '拍卖已结束';
  }
  if (result && result.auction) result.auction = publicAuction(result.auction);
  if (result && result.bid) result.bid = publicBid(result.bid);
  if (result && result.wallet) result.wallet = { ...result.wallet,
    available: integer(result.wallet.diamonds) + integer(result.wallet.expirable) };
  return result;
}

async function cancelAsync(auctionIdValue, actor = {}, at) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicAuctionCancel !== 'function') {
    return cancel(auctionIdValue, actor, at);
  }
  const id = text(auctionIdValue, 96);
  const result = await persistence.atomicAuctionCancel({ auctionId: id, at, actorId: actor.adminId || actor.id || '' });
  if (result && result.auction) {
    platform().relationAuctions[id] = result.auction;
    result.auction = publicAuction(result.auction);
  }
  if (result && result.wallet) result.wallet = { ...result.wallet,
    available: integer(result.wallet.diamonds) + integer(result.wallet.expirable) };
  return result;
}

async function settleAsync(auctionIdValue, at, force = false) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicAuctionSettle !== 'function') {
    return settle(auctionIdValue, at, force);
  }
  const id = text(auctionIdValue, 96);
  const result = await persistence.atomicAuctionSettle({ auctionId: id, at, force });
  if (result && result.auction) {
    platform().relationAuctions[id] = result.auction;
    const row = result.auction;
    if (row.winnerUid) store.notify(row.winnerUid, 'auction_settled', {
      auctionId: id, publicId: publicId(row.targetUid), status: row.claim && row.claim.status,
    });
    if (row.targetUid && row.targetUid !== row.winnerUid) store.notify(row.targetUid, 'auction_relation_offer', {
      auctionId: id, fromPublicId: publicId(row.winnerUid), relationType: row.relationType,
    });
    result.auction = publicAuction(row);
  }
  return result;
}

async function claimAsync(uid, auctionIdValue, requestKeyValue, at) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicAuctionClaim !== 'function') {
    return claim(uid, auctionIdValue);
  }
  const userId = text(uid, 128);
  const id = text(auctionIdValue, 96);
  const providedKey = text(requestKeyValue, 96);
  const requestKey = providedKey || ('claim_' + crypto.createHash('sha256')
    .update(`${userId}:${id}:claim`).digest('hex').slice(0, 32));
  if (!userId || !id || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { err: '领取请求无效，请重试' };
  const result = await persistence.atomicAuctionClaim({
    uid: userId, publicId: publicId(userId), auctionId: id, requestKey, at,
  });
  if (!result || !result.ok) return { err: result && result.err || '关系领取失败，请稍后重试' };
  if (result.auction) platform().relationAuctions[id] = result.auction;
  store.saveSoon();
  const auction = publicAuction(result.auction || get(id));
  return { ok: true, duplicate: !!result.duplicate, waiting: !!result.waiting,
    auction, claim: auction && auction.claim };
}

async function respondAsync(uid, auctionIdValue, acceptValue, requestKeyValue, at) {
  if (!persistence.remoteAuthoritative || typeof persistence.atomicAuctionRespond !== 'function') {
    return respond(uid, auctionIdValue, acceptValue !== false);
  }
  const userId = text(uid, 128);
  const id = text(auctionIdValue, 96);
  const accept = acceptValue !== false;
  const providedKey = text(requestKeyValue, 96);
  const requestKey = providedKey || ('respond_' + crypto.createHash('sha256')
    .update(`${userId}:${id}:${accept ? 'accept' : 'decline'}`).digest('hex').slice(0, 32));
  if (!userId || !id || !/^[A-Za-z0-9:_-]{8,96}$/.test(requestKey)) return { err: '关系响应请求无效，请重试' };
  const result = await persistence.atomicAuctionRespond({
    uid: userId, publicId: publicId(userId), auctionId: id, accept, requestKey, at,
  });
  if (!result || !result.ok) return { err: result && result.err || '关系邀请处理失败，请稍后重试', code: result && result.code };
  if (result.auction) platform().relationAuctions[id] = result.auction;
  if (result.bond && result.bond.key) {
    if (!platform().bonds || typeof platform().bonds !== 'object') platform().bonds = {};
    platform().bonds[result.bond.key] = result.bond;
  }
  store.saveSoon();
  const auction = publicAuction(result.auction || get(id));
  return { ok: true, duplicate: !!result.duplicate, auction, claim: auction && auction.claim,
    relationshipCreated: !!result.bond };
}

function claim(uid, auctionIdValue) {
  const row = get(auctionIdValue);
  const userId = text(uid, 128);
  if (!row || !row.claim) return { err: '没有可领取的关系凭证' };
  if (row.claim.winnerUid !== userId) return { err: '只有竞得者可以领取' };
  if (row.claim.status === 'PENDING_TARGET_CONSENT') return { ok: true, claim: publicAuction(row).claim, waiting: true };
  if (!['READY', 'CONSENTED', 'ACCEPTED'].includes(row.claim.status)) return { err: '关系凭证当前不可领取' };
  row.claim.status = 'CLAIMED';
  row.claim.claimedAt = Date.now();
  store.saveSoon();
  return { ok: true, claim: publicAuction(row).claim };
}

function respond(uid, auctionIdValue, accept, onAccepted) {
  const row = get(auctionIdValue);
  const userId = text(uid, 128);
  if (!row || !row.claim || row.claim.targetUid !== userId) return { err: '你不是这段关系的受邀对象' };
  if (row.claim.status !== 'PENDING_TARGET_CONSENT') return { err: '这份关系邀请已处理' };
  const ageGate = AgePolicy.relationshipGate(store, row.claim.winnerUid, row.claim.targetUid);
  if (!ageGate.ok) return { err: ageGate.err, code: ageGate.code };
  if (accept === false) {
    row.claim.status = 'DECLINED'; row.claim.respondedAt = Date.now(); store.saveSoon();
    return { ok: true, claim: publicAuction(row).claim };
  }
  const result = typeof onAccepted === 'function' ? onAccepted({
    winnerUid: row.claim.winnerUid, targetUid: row.claim.targetUid, relationType: row.claim.relationType,
  }) : { ok: true };
  if (!result || result.ok !== true) return { err: result && result.err ? result.err : '关系规则未满足，暂不能建立关系' };
  row.claim.status = 'ACCEPTED'; row.claim.acceptedAt = Date.now();
  store.saveSoon();
  return { ok: true, claim: publicAuction(row).claim, result };
}

function adminList(actor, filter = {}) {
  const rows = list({ ...filter, includeDraft: true });
  return rows.map(row => ({ ...row, tenantId: text((get(row.auctionId) || {}).tenantId, 128), orgId: text((get(row.auctionId) || {}).orgId, 128) }));
}

function adminView(auctionIdValue) {
  const row = get(auctionIdValue);
  if (!row) return null;
  return {
    ...publicAuction(row), tenantId: text(row.tenantId, 128), orgId: text(row.orgId, 128),
    creatorId: text(row.creatorId, 128), status: text(row.status, 16),
  };
}

module.exports = {
  RELATION_TYPES, STATUSES, MAX_DURATION_MS,
  list, getPublic, createDraft, publish, cancel, settle, bid, bidAsync, cancelAsync, settleAsync,
  claim, claimAsync, respond, respondAsync,
  adminList, adminView, publicAuction,
};
