/*
 * 生产持久化适配器能力契约。
 *
 * deployment_guard 不能只相信 KM_PERSISTENCE_ADAPTER 的字符串；
 * 生产账务至少需要数据库事务、账户锁、唯一幂等和同事务 outbox。
 * 本模块只做能力检查，不连接数据库，也不改变本机 JSON 运行链路。
 */
'use strict';

const REQUIRED_FLAGS = [
  'available',
  'transactional',
  'outboxAtomic',
  'accountLocks',
  'uniqueIdempotency',
  // 生产用户资料中的生日必须进入经过配置的字段级加密边界。
  'privateProfileCryptoConfigured',
  // 数据库有事务不等于业务已经使用事务；应用级流程完成前仍必须拒绝生产启动。
  'applicationAtomicFlows',
];

const REQUIRED_METHODS = [
  'hydrate',
  'flush',
  'transaction',
  'appendWalletLedger',
  'insertOrder',
  'listWalletLedger',
  'walletAuditSnapshot',
  'loadState',
  'saveState',
  // 资产变更必须把余额、流水、订单和 outbox 放进同一数据库事务。
  'atomicGift',
  'atomicFreeGiftClaim',
  'atomicRingBuy',
  // 充值/退款必须把支付订单、钱包、不可变流水和 outbox 放进同一事务。
  'atomicRechargeCreate',
  'atomicRechargeCredit',
  'atomicRechargeRefund',
  'getRechargeOrder',
  'atomicRingBind',
  'atomicRingUpgrade',
  'atomicRingDrop',
  'atomicAuctionBid',
  'atomicAuctionCancel',
  'atomicAuctionSettle',
  'atomicAuctionClaim',
  'atomicAuctionRespond',
  'atomicGuardSet',
  'atomicNobleOpen',
  'atomicAssetBuy',
  'atomicExchange',
  'atomicProfileUpdate',
  'atomicActivityReward',
  'atomicDailyReward',
  'atomicCompanionReward',
  'atomicRoomLike',
  'atomicRoomLikeChestClaim',
  'atomicRedPacketOpen',
  'atomicMentorAction',
  'atomicFanAction',
  'atomicSocialRelationAction',
  'atomicMomentAction',
  'atomicReportCreate',
  'atomicMentorComplete',
  'atomicFamilyCreate',
  'atomicFamilyJoin',
  'atomicFamilyMemberAction',
  'atomicRelationshipAction',
  'atomicWeddingAction',
  'atomicFamilySign',
  'atomicFamilyTaskTick',
  'atomicFamilyChatSend',
  'atomicFamilySpin',
  'drainOutbox',
];

function inspect(adapter) {
  const source = adapter && typeof adapter === 'object' ? adapter : {};
  const missingFlags = REQUIRED_FLAGS.filter(key => source[key] !== true);
  const missingMethods = REQUIRED_METHODS.filter(key => typeof source[key] !== 'function');
  const local = source.local === true;
  return {
    ok: !local && missingFlags.length === 0 && missingMethods.length === 0,
    local,
    missingFlags,
    missingMethods,
  };
}

module.exports = { REQUIRED_FLAGS, REQUIRED_METHODS, inspect };
