/* 生产模式不能误用本机 JSON；本机模式保持可启动。 */
'use strict';

const assert = require('assert');
const Guard = require('./deployment_guard');
const Contract = require('./persistence_contract');

const previous = process.env.KM_PRODUCTION;
try {
  delete process.env.KM_PRODUCTION;
  const local = Guard.check();
  assert.strictEqual(local.ok, true);
  assert.strictEqual(local.mode, 'local');

  process.env.KM_PRODUCTION = '1';
  delete process.env.KM_PERSISTENCE_ADAPTER;
  const production = Guard.check();
  assert.strictEqual(production.ok, false);
  assert.strictEqual(production.code, 'production_persistence_unavailable');
  assert.ok(production.detail.includes('transactional'));
  const explicitProduction = Guard.check({ production: true });
  assert.strictEqual(explicitProduction.ok, false);
  assert.strictEqual(explicitProduction.code, 'production_persistence_unavailable');

  const fakeReady = {
    available: true, local: false, transactional: true, outboxAtomic: true,
    accountLocks: true, uniqueIdempotency: true, applicationAtomicFlows: true,
    privateProfileCryptoConfigured: true,
    hydrate() {}, flush() {}, transaction() {}, appendWalletLedger() {},
    insertOrder() {}, listWalletLedger() {}, loadState() {}, saveState() {},
    walletAuditSnapshot() {},
    atomicGift() {}, atomicFreeGiftClaim() {}, atomicRingBuy() {}, drainOutbox() {},
    atomicRechargeCreate() {}, atomicRechargeCredit() {}, atomicRechargeRefund() {}, getRechargeOrder() {},
    atomicRingBind() {}, atomicRingUpgrade() {},
    atomicRingDrop() {}, atomicAuctionBid() {}, atomicAuctionCancel() {}, atomicAuctionSettle() {}, atomicAuctionClaim() {}, atomicAuctionRespond() {}, atomicGuardSet() {}, atomicNobleOpen() {}, atomicAssetBuy() {}, atomicExchange() {}, atomicProfileUpdate() {}, atomicActivityReward() {}, atomicDailyReward() {}, atomicCompanionReward() {}, atomicRoomLike() {}, atomicRoomLikeChestClaim() {}, atomicRedPacketOpen() {}, atomicMentorAction() {}, atomicFanAction() {}, atomicSocialRelationAction() {}, atomicMomentAction() {}, atomicReportCreate() {}, atomicMentorComplete() {}, atomicFamilyCreate() {}, atomicFamilyJoin() {}, atomicFamilyMemberAction() {}, atomicRelationshipAction() {}, atomicWeddingAction() {}, atomicFamilySign() {}, atomicFamilyTaskTick() {}, atomicFamilyChatSend() {}, atomicFamilySpin() {},
  };
  const accepted = Contract.inspect(fakeReady);
  assert.strictEqual(accepted.ok, true);
  const missing = Contract.inspect({ available: true, local: false });
  assert.strictEqual(missing.ok, false);
  assert.ok(missing.missingFlags.includes('outboxAtomic'));
  assert.ok(missing.missingFlags.includes('applicationAtomicFlows'));
  const missingPrivateCrypto = Contract.inspect({ ...fakeReady, privateProfileCryptoConfigured: false });
  assert.strictEqual(missingPrivateCrypto.ok, false);
  assert.ok(missingPrivateCrypto.missingFlags.includes('privateProfileCryptoConfigured'));
  console.log('结果: 9/9');
} finally {
  if (previous == null) delete process.env.KM_PRODUCTION;
  else process.env.KM_PRODUCTION = previous;
}
