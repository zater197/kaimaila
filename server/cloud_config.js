/*
 * 云服务公开配置（来自 workbuddy_cloud_service 激活返回的 publicConfig）
 * 说明：publishableKey 本身不带权限、服务端按 Origin 匹配，可随应用源码分发；
 *       这里仅服务端持有，不下发给客户端，日志中也不要打印。
 * 重新部署后如域名变化，只需更新 endpoint。
 */
'use strict';

module.exports = {
  resourceId: 'wbcs_Xq3ilYFjmTvLD6yh4LPT7j',
  endpoint: 'https://kaimaila-test.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_CCZ7SM044qkLQ7MJ4CXNXk_bpgmbU29bLqq2oSwDi5M13GnU5ZufKjK',
  // 测试隔离：用独立 KM_DATA_FILE 的套件默认不连真实云，避免云端 hydrate
  // 把关注/余额/动态真实数据灌进测试夹具造成假失败。正式服务无此变量，仍启用云。
  // 需显式 KM_CLOUD=1 才能在测试里强制开云。
  enabled: process.env.KM_CLOUD === '1'
    || (process.env.KM_CLOUD !== '0' && !process.env.KM_DATA_FILE),
};
