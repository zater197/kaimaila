/*
 * 开麦啦本机权威持久化层。
 * 所有钱包、关系、资料、订单和平台状态最终由 server/data/store.json 保存。
 * 本模块默认不连接任何数据库；显式选择 postgres 时才加载可选 PostgreSQL 适配器。
 * 本机 JSON 与生产远端投影不会在同一模式下并存为两个权威源。
 */
'use strict';

const crypto = require('crypto');

function storeRef() { return require('./store'); }
function platformOf(store) {
  const p = store.state.platform || (store.state.platform = {});
  if (!p.walletBuckets || typeof p.walletBuckets !== 'object') p.walletBuckets = {};
  if (!p.orders || typeof p.orders !== 'object') p.orders = {};
  return p;
}

function hydrate(store, walletHydrate) {
  const p = platformOf(store);
  if (walletHydrate) {
    for (const [uid, w] of Object.entries(p.walletBuckets)) {
      if (w && typeof w === 'object') walletHydrate(uid, w);
    }
  }
  return Promise.resolve({ ok: true, local: true, reason: 'local_authoritative' });
}

function flush() { return Promise.resolve(); }
function noop() {}
function upsertPlatform() {}
function loadState() { return Promise.resolve(null); }
function saveState() { return Promise.resolve({ ok: true, local: true }); }
function atomicGift(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const senderUid = String(source.senderUid || '').trim().slice(0, 128);
  const receiverUid = String(source.receiverUid || '').trim().slice(0, 128);
  const clientOrderId = String(source.clientOrderId || '').trim().slice(0, 64);
  const giftId = String(source.giftId || '').trim().slice(0, 160);
  const count = Math.trunc(Number(source.count));
  const unitPrice = Math.trunc(Number(source.unitPrice));
  const cost = Math.trunc(Number(source.cost));
  const free = source.free === true;
  const eventRef = String(source.eventRef || '').trim().slice(0, 192);
  let payload = null;
  try { payload = source.eventPayload && JSON.parse(JSON.stringify(source.eventPayload)); } catch (_) {}
  if (!senderUid || !clientOrderId || !/^[A-Za-z0-9_-]{1,64}$/.test(clientOrderId)
      || !giftId || !eventRef || !payload || count < 1 || count > 99
      || unitPrice < 0 || cost !== unitPrice * count
      || (free ? unitPrice !== 0 : unitPrice < 1)) {
    return { ok: false, err: 'atomic gift input invalid' };
  }
  if (receiverUid && receiverUid === senderUid) return { ok: false, err: '不能给自己送礼物' };
  const expectedIncome = receiverUid && !free ? Math.floor(cost * 0.5) : 0;
  const at = Number(source.at) > 0 ? Number(source.at) : Date.now();
  const orderKey = `${senderUid}|${clientOrderId}`;
  const eventDigest = crypto.createHash('sha256').update(eventRef, 'utf8').digest('hex').slice(0, 24);

  return storeRef().transactPlatformSync(platform => {
    platform.walletBuckets = platform.walletBuckets && typeof platform.walletBuckets === 'object'
      ? platform.walletBuckets : {};
    platform.profiles = platform.profiles && typeof platform.profiles === 'object'
      ? platform.profiles : {};
    platform.orders = platform.orders && typeof platform.orders === 'object' ? platform.orders : {};
    platform.walletLedger = Array.isArray(platform.walletLedger) ? platform.walletLedger : [];
    platform.eventOutbox = platform.eventOutbox && typeof platform.eventOutbox === 'object'
      ? platform.eventOutbox : {};
    const sender = { ...(platform.walletBuckets[senderUid] || {}) };
    const senderProfile = { ...(platform.profiles[senderUid] || {}) };
    const receiver = receiverUid ? { ...(platform.walletBuckets[receiverUid] || {}) } : null;
    const receiverProfile = receiverUid ? { ...(platform.profiles[receiverUid] || {}) } : null;
    const walletView = row => ({
      diamonds: Math.max(0, Math.trunc(Number(row && row.diamonds) || 0)),
      expirable: Math.max(0, Math.trunc(Number(row && row.expirable) || 0)),
      expireAt: Math.max(0, Number(row && row.expireAt) || 0),
      freeGiftTickets: Math.max(0, Math.trunc(Number(row && row.freeGiftTickets) || 0)),
      sent: Math.max(0, Math.trunc(Number(row && row.sent) || 0)),
      received: Math.max(0, Math.trunc(Number(row && row.received) || 0)),
      giftIncomeDiamonds: Math.max(0, Math.trunc(Number(row && row.giftIncomeDiamonds) || 0)),
    });
    const existing = platform.orders[orderKey];
    if (existing) return { ok: true, duplicate: true, order: existing, wallet: walletView(sender) };

    const senderWallet = walletView(sender);
    const receiverWallet = receiver ? walletView(receiver) : null;
    const tickets = Math.max(0, Math.trunc(Number(senderProfile.freeGiftTickets != null
      ? senderProfile.freeGiftTickets : senderWallet.freeGiftTickets) || 0));
    const expired = senderWallet.expireAt > 0 && at >= senderWallet.expireAt
      ? senderWallet.expirable : 0;
    let nextDiamonds = senderWallet.diamonds;
    let nextExpirable = senderWallet.expirable - expired;
    if (free) {
      if (tickets < count) return { ok: false, err: '免费礼物券不足，请先完成每日任务' };
    } else {
      if (nextDiamonds + nextExpirable < cost) return { ok: false, err: '钻石不足，无法送出这份礼物' };
      const fromExpirable = Math.min(nextExpirable, cost);
      nextExpirable -= fromExpirable;
      nextDiamonds -= cost - fromExpirable;
    }
    const nextSender = {
      ...sender, diamonds: nextDiamonds, expirable: nextExpirable,
      expireAt: nextExpirable > 0 ? senderWallet.expireAt : 0,
      freeGiftTickets: free ? tickets - count : tickets,
      sent: senderWallet.sent + count,
    };
    const nextReceiver = receiverWallet ? {
      ...receiver, diamonds: receiverWallet.diamonds + expectedIncome,
      received: receiverWallet.received + count,
      giftIncomeDiamonds: receiverWallet.giftIncomeDiamonds + expectedIncome,
    } : null;
    const metadata = { giftId, count, roomId: String(source.roomId || '').slice(0, 96) };
    const addLedger = (uid, bucket, delta, reference, kind, counterpartUid) => {
      if (!delta || platform.walletLedger.some(row => row && row.uid === uid
          && row.bucket === bucket && row.reference === reference)) return;
      platform.walletLedger.push({
        ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'), uid, bucket, delta,
        reference, kind, counterpartUid: counterpartUid || '', meta: metadata, at,
      });
    };
    if (expired > 0) addLedger(senderUid, 'expirable', -expired,
      `expire:${senderUid}:${senderWallet.expireAt}`, 'expirable_expired', '');
    if (free) addLedger(senderUid, 'free_gift_ticket', -count,
      `gift:${orderKey}:ticket`, 'gift_ticket_spend', receiverUid);
    else addLedger(senderUid, 'wallet', -cost,
      `gift:${orderKey}:debit`, 'gift_debit', receiverUid);
    if (receiverUid && expectedIncome > 0) addLedger(receiverUid, 'diamonds', expectedIncome,
      `gift:${orderKey}:income:${receiverUid}`, 'gift_income', senderUid);
    if (platform.walletLedger.length > 20000) platform.walletLedger.splice(0, platform.walletLedger.length - 20000);

    platform.walletBuckets[senderUid] = nextSender;
    senderProfile.freeGiftTickets = nextSender.freeGiftTickets;
    platform.profiles[senderUid] = senderProfile;
    if (receiverUid) {
      platform.walletBuckets[receiverUid] = nextReceiver;
      platform.profiles[receiverUid] = receiverProfile;
    }
    const order = {
      order_id: orderKey, uid: senderUid, to_uid: receiverUid,
      gift_id: giftId, cost, cnt: count, receiver_income_diamonds: expectedIncome,
      room_id: String(source.roomId || '').slice(0, 96), created_at: at,
    };
    platform.orders[orderKey] = order;
    if (!platform.eventOutbox[eventRef]) platform.eventOutbox[eventRef] = {
      eventRef, eventRefHash: eventDigest, type: 'gift', status: 'pending',
      payload, attempts: 0, createdAt: at, updatedAt: at, lastErrorHash: '',
    };
    const orderRows = Object.entries(platform.orders);
    if (orderRows.length > 5000) {
      orderRows.sort((a, b) => (Number(a[1].created_at) || 0) - (Number(b[1].created_at) || 0));
      for (const [key] of orderRows.slice(0, orderRows.length - 5000)) delete platform.orders[key];
    }
    return { ok: true, duplicate: false, order, wallet: { ...nextSender },
      receiverWallet: nextReceiver && { ...nextReceiver }, receiverIncomeDiamonds: expectedIncome };
  });
}
function atomicFreeGiftClaim() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database atomic free gift claim' }); }
function atomicRingBuy() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database atomic ring purchase' }); }
function atomicRechargeCreate() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database recharge flow' }); }
function atomicRechargeCredit() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database recharge flow' }); }
function atomicRechargeRefund() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database refund flow' }); }
function getRechargeOrder() { return Promise.resolve(null); }
function atomicRingBind() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database ring binding flow' }); }
function atomicRingUpgrade() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database ring upgrade flow' }); }
function atomicRingDrop() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database ring drop flow' }); }
function atomicAuctionBid() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database auction bid flow' }); }
function atomicAuctionCancel() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database auction cancel flow' }); }
function atomicAuctionSettle() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database auction settle flow' }); }
function atomicGuardSet() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database guard flow' }); }
function atomicNobleOpen() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database noble flow' }); }
function atomicAssetBuy() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database asset purchase flow' }); }
function atomicExchange() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database exchange flow' }); }
function atomicProfileUpdate() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database profile flow' }); }
function atomicActivityReward() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database activity reward flow' }); }
function atomicDailyReward() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database daily reward flow' }); }
function atomicCompanionReward() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database companion reward flow' }); }
function atomicRoomLike() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database room like flow' }); }
function atomicRoomLikeChestClaim() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database room chest flow' }); }
function atomicRedPacketOpen() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database red packet flow' }); }
function atomicMentorAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database mentor action flow' }); }
function atomicFanAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database fan action flow' }); }
function atomicSocialRelationAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database social relation flow' }); }
function atomicMomentAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database moment flow' }); }
function atomicReportCreate() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database report flow' }); }
function atomicMentorComplete() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database mentor flow' }); }
function atomicFamilyCreate() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family create flow' }); }
function atomicFamilyJoin() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family join flow' }); }
function atomicFamilyMemberAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family member flow' }); }
function atomicRelationshipAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database relationship flow' }); }
function atomicWeddingAction() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database wedding flow' }); }
function atomicFamilySign() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family sign flow' }); }
function atomicFamilyTaskTick() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family task flow' }); }
function atomicFamilyChatSend() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family chat flow' }); }
function atomicFamilySpin() { return Promise.resolve({ ok: false, err: 'local adapter does not provide database family spin flow' }); }
function drainOutbox() { return Promise.resolve({ ok: true, local: true, processed: 0 }); }

function upsertWallet(uid, wallet) {
  if (!uid || !wallet) return;
  const store = storeRef();
  const p = platformOf(store);
  p.walletBuckets[String(uid)] = {
    diamonds: Math.max(0, Math.trunc(Number(wallet.diamonds) || 0)),
    openingDiamonds: wallet.openingDiamonds != null && Number.isSafeInteger(Number(wallet.openingDiamonds))
      ? Number(wallet.openingDiamonds) : null,
    expirable: Math.max(0, Math.trunc(Number(wallet.expirable) || 0)),
    expireAt: Math.max(0, Number(wallet.expireAt) || 0),
    sent: Math.max(0, Math.trunc(Number(wallet.sent) || 0)),
    received: Math.max(0, Math.trunc(Number(wallet.received) || 0)),
    giftIncomeDiamonds: Math.max(0, Math.trunc(Number(wallet.giftIncomeDiamonds) || 0)),
    freeGiftTickets: Math.max(0, Math.trunc(Number(wallet.freeGiftTickets) || 0)),
  };
  store.saveSoon();
}

function insertOrder(orderId, uid, giftId, cost, cnt, toUid, receiverIncomeDiamonds = 0, roomId = '') {
  if (!orderId) return;
  const store = storeRef();
  const p = platformOf(store);
  p.orders[String(orderId)] = { order_id: String(orderId), uid: String(uid || ''),
    gift_id: String(giftId || ''), cost: Math.max(0, Number(cost) || 0),
    cnt: Math.max(0, Number(cnt) || 0), to_uid: String(toUid || ''),
    room_id: String(roomId || '').slice(0, 96),
    receiver_income_diamonds: Math.max(0, Math.trunc(Number(receiverIncomeDiamonds) || 0)),
    created_at: Date.now() };
  const entries = Object.entries(p.orders);
  if (entries.length > 5000) {
    entries.sort((a, b) => (Number(a[1].created_at) || 0) - (Number(b[1].created_at) || 0));
    for (const [key] of entries.slice(0, entries.length - 5000)) delete p.orders[key];
  }
  store.saveSoon();
}

/**
 * 统一钱包流水：只在服务端快照中保存，供财务/审计对账。
 *
 * 这里不把流水当作客户端余额来源；余额仍由 walletBuckets 投影，
 * 流水用于发现“钱包变化但没有业务来源”或“同一业务重复记账”。
 * reference + uid + bucket 是幂等键，进程重启/回调重放不会重复追加。
 */
function appendWalletLedger(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const uid = String(source.uid || '').trim();
  const reference = String(source.reference || '').trim().slice(0, 192);
  const bucket = String(source.bucket || 'diamonds').trim().slice(0, 48);
  const delta = Math.trunc(Number(source.delta));
  if (!uid || !reference || !bucket || !Number.isInteger(delta) || delta === 0) {
    return { ok: false, err: 'wallet ledger entry invalid' };
  }
  const store = storeRef();
  const p = platformOf(store);
  if (!Array.isArray(p.walletLedger)) p.walletLedger = [];
  const duplicate = p.walletLedger.find(row => row
    && String(row.uid || '') === uid
    && String(row.reference || '') === reference
    && String(row.bucket || '') === bucket);
  if (duplicate) return { ok: true, duplicate: true, entry: { ...duplicate } };
  let safeMeta = {};
  try {
    const encoded = JSON.stringify(source.meta && typeof source.meta === 'object' ? source.meta : {});
    if (encoded && encoded.length <= 2000) safeMeta = JSON.parse(encoded);
  } catch (_) { safeMeta = {}; }
  const row = {
    ledgerId: 'wl_' + crypto.randomBytes(12).toString('hex'),
    uid, bucket, delta, reference,
    kind: String(source.kind || 'wallet_change').trim().slice(0, 64),
    counterpartUid: String(source.counterpartUid || '').trim().slice(0, 96),
    meta: safeMeta,
    at: Number(source.at) > 0 ? Number(source.at) : Date.now(),
  };
  p.walletLedger.push(row);
  if (p.walletLedger.length > 20000) p.walletLedger.splice(0, p.walletLedger.length - 20000);
  store.saveSoon();
  return { ok: true, duplicate: false, entry: { ...row } };
}

function listWalletLedger(filter = {}) {
  const p = platformOf(storeRef());
  const uid = String(filter.uid || '').trim();
  const reference = String(filter.reference || '').trim();
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(filter.limit) || 100)));
  return p.walletLedger.filter(row => row
    && (!uid || String(row.uid || '') === uid)
    && (!reference || String(row.reference || '') === reference))
    .slice(-limit).reverse().map(row => ({ ...row, meta: row.meta && typeof row.meta === 'object' ? { ...row.meta } : {} }));
}

function loadOrderKeys() {
  const p = platformOf(storeRef());
  return Object.values(p.orders).filter(o => o && o.order_id)
    .map(o => ({ key: String(o.order_id), at: Number(o.created_at) || Date.now() }));
}

const localAdapter = {
  available: false, local: true, remoteAuthoritative: false,
  transactional: false, outboxAtomic: false, accountLocks: false,
  localGiftAtomic: true,
  uniqueIdempotency: false, applicationAtomicFlows: false,
  hydrate, flush, loadState, saveState, loadOrderKeys, atomicGift, atomicFreeGiftClaim, atomicRingBuy,
  atomicRechargeCreate, atomicRechargeCredit, atomicRechargeRefund, getRechargeOrder,
  atomicRingBind, atomicRingUpgrade, drainOutbox,
  atomicRingDrop,
  atomicAuctionBid, atomicAuctionCancel, atomicAuctionSettle,
  atomicGuardSet,
  atomicNobleOpen,
  atomicAssetBuy,
  atomicExchange,
  atomicProfileUpdate,
  atomicActivityReward,
  atomicDailyReward,
  atomicCompanionReward,
  atomicRoomLike,
  atomicRoomLikeChestClaim,
  atomicRedPacketOpen,
  atomicMentorAction,
  atomicFanAction,
  atomicSocialRelationAction,
  atomicMomentAction,
  atomicReportCreate,
  atomicMentorComplete,
  atomicFamilyCreate,
  atomicFamilyJoin,
  atomicFamilyMemberAction,
  atomicRelationshipAction,
  atomicWeddingAction,
  atomicFamilySign,
  atomicFamilyTaskTick,
  atomicFamilyChatSend,
  atomicFamilySpin,
  upsertUser: noop, upsertFollow: noop, deleteFollow: noop, upsertMoment: noop,
  upsertWallet, insertOrder, appendWalletLedger, listWalletLedger, upsertPlatform,
};

// 只有显式选择 postgres 才加载可选 pg 依赖；本机默认路径保持零数据库依赖。
const requested = String(process.env.KM_PERSISTENCE_ADAPTER || '').trim().toLowerCase();
if (requested === 'postgres' || requested === 'postgresql') {
  try { module.exports = require('./persistence_postgres').fromEnv(process.env); }
  catch (error) { module.exports = require('./persistence_postgres').unavailable(error.message); }
} else {
  module.exports = localAdapter;
}
