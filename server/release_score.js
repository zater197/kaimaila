/*
 * 统一发布评分：运行全部测试套件 + 检查 P0 交付物 + 真机验收标记。
 * 满分 100，低于 95 直接以退出码 1 失败，防止“没达标就交付”。
 * 用法：node release_score.js        （未做真机验收，最多 85 分）
 *       DEVICE_VERIFIED=1 node release_score.js
 */
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// 注：test_fake.js 是需房间参数的假人压测脚本、test_werewolf_rules.js 是被
// test_werewolf.js 内部调用的断言模块，二者都不是独立断言套件，不纳入自动评分。
const SUITES = [
  ['社交基础', 'test_social.js'],
  ['陪玩机器人', 'test_bots.js'],
  ['上线闭环', 'test_profile.js'],
  ['俄罗斯方块', 'test_tetris.js'],
  ['狼人杀', 'test_werewolf.js'],
  ['异常压测', 'test_chaos.js'],
  ['掉线专项', 'test_disconnect.js'],
  ['随机性', 'test_random.js'],
  ['隐私终局', 'test_privacy_end.js'],
  ['狼人密语', 'test_wolf_chat.js'],
  ['礼物系统', 'test_gift.js'],
  ['麦位情绪互动', 'test_seat_emotion.js'],
  ['本机权威持久化', 'test_persistence.js'],
  ['PostgreSQL 持久化适配器边界', 'test_persistence_postgres.js'],
  ['PostgreSQL 充值/退款原子账务', 'test_recharge_postgres.js'],
  ['远端充值协议桥接', 'test_recharge_remote_handler.js'],
  ['PostgreSQL 关系戒指事务', 'test_ring_assets_postgres.js'],
  ['PostgreSQL 关系拍卖资金事务', 'test_auction_postgres.js'],
  ['关系拍卖远端领取/同意路由', 'test_auction_remote_handler.js'],
  ['PostgreSQL 守护关系事务', 'test_guard_postgres.js'],
  ['PostgreSQL 贵族首开事务', 'test_noble_postgres.js'],
  ['PostgreSQL 装扮购买事务', 'test_asset_postgres.js'],
  ['PostgreSQL 双币兑换事务', 'test_exchange_postgres.js'],
  ['PostgreSQL 资料更新事务', 'test_profile_postgres.js'],
  ['权威快照单实例锁', 'test_process_lock.js'],
  ['生产部署安全闸门', 'test_deployment_guard.js'],
  ['测试经济与生产预检', 'test_economy_mode.js'],
  ['账户登录与会话', 'test_account.js'],
  ['账户安全核心', 'test_account_core.js'],
  ['账户隐私注销', 'test_privacy_requests.js'],
  ['第三方身份登录核心', 'test_identity_login.js'],
  ['手机号验证码登录', 'test_phone_otp.js'],
  ['服务端脚本陪玩', 'test_ai_bots.js'],
  ['说话光圈', 'test_voice_state.js'],
  ['安全加固', 'test_hardening.js'],
  ['安全告警持久化', 'test_security_alerts.js'],
  ['平台变现系统', 'test_platform.js'],
  ['一起看电影', 'test_watch.js'],
  ['手机街机厅', 'test_arcade.js'],
  ['屏幕共享', 'test_screen.js'],
  ['狼人积分反作弊', 'test_wolf_score.js'],
  ['全局排行榜', 'test_leaderboard.js'],
  ['限时钻石双桶', 'test_expirable.js'],
  ['每日任务中心', 'test_mission.js'],
  ['运营活动用户闭环', 'test_activity_engine.js'],
  ['首页推广位服务端闭环', 'test_promotion_engine.js'],
  ['红点统一下发', 'test_reddot.js'],
  ['身份凭证与防抢注', 'test_identity.js'],
  ['P0关键行为验收', 'test_p0_behavior.js'],
  ['狼人杀法官语音', 'test_wolf_voice.js'],
  ['AI凑人数满员开局', 'test_ai_fill_wolf.js'],
  ['充值状态机', 'test_recharge.js'],
  ['媒体白名单', 'test_media_policy.js'],
  ['TURN短时凭证', 'test_rtc_credentials.js'],
  ['内容安全闸门', 'test_content_policy.js'],
  ['内容安全协议', 'test_content_moderation.js'],
  ['青少年模式保护', 'test_age_policy.js'],
  ['生态闭环', 'test_ecosystem_loops.js'],
  ['联盟群聊协议', 'test_family_chat.js'],
  ['联盟成员治理协议', 'test_family_governance.js'],
  ['关系与婚礼系统', 'test_relationship_system.js'],
  ['关系拍卖冻结与同意', 'test_relation_auction.js'],
  ['资料规则', 'test_profile_rules.js'],
  ['PostgreSQL 活动奖励事务', 'test_activity_postgres.js'],
  ['PostgreSQL 每日奖励事务', 'test_daily_rewards_postgres.js'],
  ['PostgreSQL 陪伴房奖励事务', 'test_companion_postgres.js'],
  ['PostgreSQL 点赞宝箱事务', 'test_room_chest_postgres.js'],
  ['PostgreSQL 火箭红包事务', 'test_red_packet_postgres.js'],
  ['PostgreSQL 师徒出师事务', 'test_mentor_postgres.js'],
  ['PostgreSQL 师徒申请/接受事务', 'test_mentor_action_postgres.js'],
  ['PostgreSQL 粉丝团加入/签到事务', 'test_fan_action_postgres.js'],
  ['PostgreSQL 社交关系事务', 'test_social_relation_postgres.js'],
  ['PostgreSQL 朋友圈动态事务', 'test_moment_action_postgres.js'],
  ['PostgreSQL 举报事务', 'test_report_postgres.js'],
  ['PostgreSQL 联盟签到事务', 'test_family_sign_postgres.js'],
  ['PostgreSQL 联盟任务事务', 'test_family_task_postgres.js'],
  ['PostgreSQL 联盟创建/加入事务', 'test_family_membership_postgres.js'],
  ['PostgreSQL 联盟成员治理事务', 'test_family_governance_postgres.js'],
  ['PostgreSQL 关系申请事务', 'test_relationship_postgres.js'],
  ['PostgreSQL 婚礼状态机事务', 'test_wedding_postgres.js'],
  ['PostgreSQL 房间点赞事务', 'test_room_like_postgres.js'],
  ['PostgreSQL 演练闸门契约', 'test_postgres_rehearsal.js'],
  ['PostgreSQL 联盟群聊事务', 'test_family_chat_postgres.js'],
  ['PostgreSQL 联盟扭蛋事务', 'test_family_spin_postgres.js'],
  ['联盟远端协议桥接', 'test_family_remote_handler.js'],
  ['房间点赞远端桥接', 'test_room_like_remote_handler.js'],
  ['师徒申请/接受远端桥接', 'test_mentor_remote_handler.js'],
  ['粉丝团远端桥接', 'test_fan_remote_handler.js'],
  ['社交关系远端桥接', 'test_social_relation_remote_handler.js'],
  ['朋友圈远端桥接', 'test_moment_remote_handler.js'],
  ['举报远端桥接', 'test_report_remote_handler.js'],
  ['资料同步', 'test_profile_sync.js'],
  ['客服工单', 'test_ops_support.js'],
  ['管理员审核', 'test_admin_moderation.js'],
  ['动态内容审核', 'test_moment_moderation.js'],
  ['运营 HTTP 权限边界', 'test_ops_http.js'],
  ['钱包账本审计', 'test_wallet_audit.js'],
  ['账本迁移契约', 'test_ledger_export.js'],
  ['账本迁移导入计划', 'test_ledger_migration_plan.js'],
  ['账本离线回放', 'test_ledger_replay.js'],
  ['统一安全案件', 'test_case_manager.js'],
  ['用户申诉闭环', 'test_appeal_manager.js'],
  ['申诉协议', 'test_appeal_protocol.js'],
  ['运营中心', 'test_ops_center.js'],
  ['商品目录', 'test_admin_catalog.js'],
  ['装扮资产与服务端穿戴', 'test_asset_wardrobe.js'],
  ['后台商品进入装扮目录', 'test_asset_catalog_bridge.js'],
  ['后台礼物进入房间目录', 'test_gift_catalog_bridge.js'],
  ['后台戒指进入关系商城', 'test_ring_catalog_bridge.js'],
  // 关系/房间专项测试使用独立端口与临时快照，纳入发布门禁，避免
  // “代码存在但专项协议没有进入最终评分”的覆盖盲区。
  ['一起玩过关系', 'test_played_together.js'],
  ['房间治理协议', 'test_room_governance.js'],
  ['房型与麦位约束', 'test_room_types.js'],
  ['安全关系协议', 'test_safety_relations.js'],
  ['房间动态时间线', 'test_room_activity.js'],
  ['房间经营闭环', 'test_room_economy.js'],
  ['俄罗斯方块准备页协议', 'test_tetris_lobby.js'],
  ['安全告警外部投递', 'test_security_alert_webhook.js'],
  ['安全告警传输协议', 'test_security_alert_transport_policy.js'],
  ['安全告警失败恢复与重试', 'test_security_alert_delivery_retry.js'],
  ['本机事件 outbox', 'test_event_outbox.js'],
  ['婚礼仪式房协议', 'test_wedding_room.js'],
];
// 记录每个套件的真实运行结果，P0 里可以断言"行为验收确实通过"，
// 而不是只 grep 源码里的字符串。
const suiteResults = {};

function parseResult(out) {
  let m = out.match(/汇总：通过\s*(\d+)\s*\/\s*失败\s*(\d+)/);
  if (m) return { pass: +m[1], fail: +m[2], valid: true };
  m = out.match(/结果:\s*(\d+)\s*通过\s*\/\s*(\d+)\s*失败/);
  if (m) return { pass: +m[1], fail: +m[2], valid: true };
  m = out.match(/成绩：\s*(\d+)\s*\/\s*(\d+)/);
  if (m) return { pass: +m[1], fail: +m[2] - +m[1], valid: true };
  m = out.match(/结果:\s*(\d+)\s*\/\s*(\d+)/);
  if (m) return { pass: +m[1], fail: +m[2] - +m[1], valid: true };
  m = out.match(/tests?\s*:\s*(\d+)\s*\/\s*(\d+)/i);
  if (m) return { pass: +m[1], fail: +m[2] - +m[1], valid: true };
  m = out.match(/tests?\s*:\s*ok\b/i);
  if (m) return { pass: 1, fail: 0, valid: true };
  m = out.match(/通过\s*(\d+)\s*\/\s*(\d+)[，,]?\s*失败\s*(\d+)/);
  if (m) return { pass: +m[1], fail: +m[3], valid: true };
  const ok = (out.match(/✓|✅/g) || []).length;
  const bad = (out.match(/✗|❌/g) || []).length;
  // 修复「空通过」漏洞：既没有汇总行、也数不到任何用例标记，
  // 说明套件没真正跑起来（如 ECONNREFUSED 导致 0 用例），必须判失败，
  // 否则 pass=0/fail=0 会被算作 PASS 且不计入分母，虚高通过率。
  return { pass: ok, fail: bad, valid: ok + bad > 0 };
}

function read(rel) {
  const p = path.join(__dirname, '..', rel);
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return ''; }
}

function p0Checks() {
  const behaviorPassed = suiteResults['test_p0_behavior.js'] === true;
  const main = read('app/app/src/main/java/com/kaimaila/app/MainActivity.java');
  const social = read('server/social.js');
  const room = read('app/app/src/main/res/layout/activity_room.xml');
  return [
    ['关键行为端到端验收（非字符串检查）', behaviorPassed],
    ['稳定身份 + 自定义头像', fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/Avatar.java'))
      && main.includes('avatar_set') && main.includes('myUid') && social.includes("case 'avatar_set'")],
    ['社交关系闭环', social.includes("case 'unfollow'") && main.includes('toggleFollow') && read('app/app/src/main/res/layout/tab_me.xml').includes('meFollowNum')],
    ['数据持久化', fs.existsSync(path.join(__dirname, 'store.js')) && social.includes("require('./store')")],
    ['房间筛选与搜索', main.includes('applyRoomFilter') && main.includes('roomQuery') && main.includes('roomKind')],
    ['一键 AI 陪玩', main.includes('room_fill_bots') || read('app/app/src/main/java/com/kaimaila/app/RoomActivity.java').includes('room_fill_bots')],
    ['屠边胜负规则', read('server/werewolf.js').includes('godsGone')
      && read('server/werewolf.js').includes('villagersGone')],
    ['狼人密语与夜间语音隔离', read('server/werewolf.js').includes('wolfVoice')
      && read('server/server.js').includes("case 'ww_wolf_signal'")
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('ww_wolf_chat')],
    ['头像全端一致性', read('app/app/src/main/java/com/kaimaila/app/Avatar.java').includes('rememberFrom')
      && main.includes('refreshAllAvatars')
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('Avatar.apply')],
    ['礼物系统独立', fs.existsSync(path.join(__dirname, 'gift.js'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/GiftManager.java'))
      && read('server/server.js').includes('Gift.makeHandler')
      && read('server/gift.js').includes('clientOrderId')
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('GiftManager')],
    ['对话系统独立', fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/ChatManager.java'))
      && read('app/app/src/main/java/com/kaimaila/app/ChatManager.java').includes('sendWolfSecret')],
    ['语音核心增强', read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('echoCancellation')
      && read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('turnUrl')
      && read('server/server.js').includes("case 'rtc_config'")],
    ['麦位语音房改造', fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/res/layout/activity_voice_room.xml'))
      && read('app/app/src/main/java/com/kaimaila/app/RoomActivity.java').includes('SeatAdapter')],
    ['本机服务端权威持久化', fs.existsSync(path.join(__dirname, 'persistence.js'))
      && read('server/persistence.js').includes('local_authoritative')
      && read('server/store.js').includes('persistence.upsertUser')
      && read('server/gift.js').includes('persistence.insertOrder')
      && read('server/server.js').includes('persistence.hydrate')],
    ['服务端 AI 陪伴透明且无虚假互动', (() => {
      const bots = read('server/social_bots.js');
      const server = read('server/server.js');
      return server.includes("enabled: process.env.SOCIAL_BOTS === '1'")
        && bots.includes('this.enabled = options.enabled === true;')
        && bots.includes('automated: true')
        && bots.includes("accountLabel: 'AI陪伴'")
        && bots.includes('我是 AI 陪伴账号，不是真人用户。')
        && bots.includes('onConnect() {}')
        && bots.includes('onFollow() {}')
        && bots.includes('onMomentPost() {}');
    })()],
    ['说话光圈（音量检测→广播→渲染）',
      fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/SpeakRing.java'))
      && read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('startLevelMonitor')
      && read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('voice_state')
      && read('server/server.js').includes("case 'voice_state'")
      && read('server/werewolf.js').includes('wolfVoiceState')
      && read('app/app/src/main/res/layout/item_voice_seat.xml').includes('vsSpeakRing')
      && read('app/app/src/main/res/layout/ww_seat.xml').includes('seatSpeakRing')
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/res/drawable/voice_speak_ring.xml'))],
    ['狼人夜间语音真隔离', read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('roomTrack')
      && read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('wolfTrack')
      && read('app/app/src/main/java/com/kaimaila/app/VoiceManager.java').includes('"silent"')
      && read('server/server.js').includes('狼人夜间不能连接公麦')],
    // 礼物目录现在是静态 Map + 已审核发布 SKU 的服务端读模型；
    // giftById 仍在同一安全边界内解析，不再要求旧的 BY_ID.get 字面量。
    ['礼物原型链防绕过', read('server/gift.js').includes('new Map(CATALOG')
      && read('server/gift.js').includes('function giftById')
      && read('server/gift.js').includes('giftCatalog()')
      && read('app/app/src/main/java/com/kaimaila/app/GiftManager.java').includes('pendingOrderId')],
    ['本机快照恢复', read('server/persistence.js').includes('walletBuckets')
      && read('server/persistence.js').includes('loadOrderKeys')
      && read('server/store.js').includes('await fs.promises.writeFile')],
    ['安全加固测试', fs.existsSync(path.join(__dirname, 'test_hardening.js'))
      && SUITES.some(x => x[1] === 'test_hardening.js')],
    ['平台变现飞轮（等级/称号/亲密/粉丝团/守护/师徒/家族）',
      fs.existsSync(path.join(__dirname, 'platform.js'))
      && fs.existsSync(path.join(__dirname, 'events.js'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/GrowthActivity.java'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/PlatformManager.java'))
      && read('server/server.js').includes('handlePlatform')
      && (read('server/gift.js').includes("EventOutbox.publish('gift'")
        || read('server/gift.js').includes("events.emit('gift'"))
      && read('server/event_outbox.js').includes('function publish')
      && read('app/app/src/main/java/com/kaimaila/app/GrowthActivity.java').includes('titleWear')
      && read('app/app/src/main/AndroidManifest.xml').includes('.GrowthActivity')],
    ['身份资产触屏 UI（我的页 + 成长中心）',
      read('app/app/src/main/res/layout/tab_me.xml').includes('btnGrowth')
      && read('app/app/src/main/res/layout/tab_me.xml').includes('btnSignIn')
      && read('app/app/src/main/res/layout/activity_growth.xml').includes('btnFamilyCreate')
      && read('app/app/src/main/java/com/kaimaila/app/MainActivity.java').includes('PlatformManager.get().onMessage')],
    ['一起看电影（同步时间轴 + 回声分离）',
      fs.existsSync(path.join(__dirname, 'watch.js'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/WatchActivity.java'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/res/layout/activity_watch.xml'))
      && read('server/server.js').includes('handleWatch')
      && read('server/watch.js').includes('positionAt')
      && read('app/app/src/main/java/com/kaimaila/app/WatchActivity.java').includes('STREAM_MUSIC')
      && read('app/app/src/main/res/layout/activity_voice_room.xml').includes('vrWatch')
      && read('app/app/src/main/AndroidManifest.xml').includes('.WatchActivity')],
    ['手机街机厅（内置 H5 + 权威榜单）',
      fs.existsSync(path.join(__dirname, 'arcade.js'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/ArcadeActivity.java'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/res/layout/activity_arcade.xml'))
      && read('server/server.js').includes('handleArcade')
      && read('server/arcade.js').includes('BUILTIN_GAMES')
      && read('app/app/src/main/java/com/kaimaila/app/ArcadeActivity.java').includes('onScore')
      && read('app/app/src/main/java/com/kaimaila/app/ArcadeActivity.java').includes('onDrawStroke')
      && read('server/arcade.js').includes('drawguess_start')
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/assets/games/snake.html'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/assets/games/tetris.html'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/assets/games/drawguess.html'))
      && read('app/app/src/main/res/layout/activity_voice_room.xml').includes('vrArcade')
      && read('app/app/src/main/AndroidManifest.xml').includes('.ArcadeActivity')],
    ['屏幕共享（跨地区二进制帧中继）',
      fs.existsSync(path.join(__dirname, 'screen.js'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/ScreenShareService.java'))
      && fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/ScreenViewActivity.java'))
      && read('server/server.js').includes('handleScreen.handle')
      && read('server/server.js').includes('isBinary')
      && read('server/screen.js').includes('FRAME_MAGIC')
      && read('app/app/src/main/AndroidManifest.xml').includes('FOREGROUND_SERVICE')
      && read('app/app/src/main/res/layout/activity_voice_room.xml').includes('vrScreen')],
    ['增长飞轮五齿轮（反作弊/限时钻/任务/身份可视化/红点）',
      fs.existsSync(path.join(__dirname, 'wolf_score.js'))
      && fs.existsSync(path.join(__dirname, 'reddot.js'))
      && read('server/gift.js').includes('grantExpirable')
      && read('server/platform.js').includes('missionClaim')
      && read('server/werewolf.js').includes('settleScore')
      && read('server/server.js').includes('handleReddot')
      && read('app/app/src/main/java/com/kaimaila/app/ReddotManager.java').includes('reddot_get_all')
      && read('app/app/src/main/res/layout/item_voice_seat.xml').includes('vsLevelBubble')
      && read('app/app/src/main/res/layout/activity_growth.xml').includes('gvMissionList')],
    ['签到宝箱真实可领（7天/30天幂等）',
      read('server/platform.js').includes('function chestClaim')
      && read('server/platform.js').includes('bigChestAt = total')
      && read('server/platform.js').includes("case 'chest_claim'")
      && read('server/server.js').includes("'mission_claim', 'chest_claim'")
      && read('app/app/src/main/java/com/kaimaila/app/PlatformManager.java').includes('claimChest')
      && read('app/app/src/main/res/layout/activity_growth.xml').includes('btnChestBig')],
    ['身份防抢注（token + 安装凭证 + 随机 uid）',
      read('server/server.js').includes('KM_STRICT_UID')
      && read('server/server.js').includes('randomUid')
      && (read('server/server.js').includes('rec.deviceToken')
        || read('server/server.js').includes('deviceTokenHash'))
      && read('app/app/src/main/java/com/kaimaila/app/MainActivity.java').includes('putString("deviceToken"')
      && read('app/app/src/main/java/com/kaimaila/app/Net.java').includes('myDeviceToken')],
    ['师徒奖励防刷（本人同意 + 全局一次毕业）',
      read('server/platform.js').includes('function mentorAccept')
      && read('server/platform.js').includes("case 'mentor_accept'")
      && read('server/platform.js').includes('mentorGraduates()[aid]')
      && read('app/app/src/main/res/layout/activity_growth.xml').includes('btnMentorAccept')],
    ['本机持久化 + 优雅退出',
      read('server/persistence.js').includes('local_authoritative')
      && read('server/store.js').includes('await fs.promises.writeFile')
      && read('server/server.js').includes('Promise.resolve(store.save())')],
    ['狼人杀法官语音提示（内置音频 + TTS 兜底）',
      fs.existsSync(path.join(__dirname, '..', 'app/app/src/main/java/com/kaimaila/app/WerewolfVoice.java'))
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('WerewolfVoice.init')
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('playForText(text)')
      && read('app/app/src/main/java/com/kaimaila/app/WerewolfActivity.java').includes('playForAct(act)')
      && fs.readdirSync(path.join(__dirname, '..', 'app/app/src/main/assets/voice'))
        .some(f => f.endsWith('.wav'))],
    ['屏幕共享观看断线重订阅',
      read('app/app/src/main/java/com/kaimaila/app/ScreenViewActivity.java').includes('watchSent')
      && read('app/app/src/main/java/com/kaimaila/app/ScreenViewActivity.java').includes('Net.get().isOpen()')],
    ['本机快照双桶/凭证持久化',
      read('server/persistence.js').includes('walletBuckets')
      && read('server/server.js').includes('deviceTokenHash')
      && read('server/store.js').includes('walletBuckets')
      && SUITES.some(x => x[1] === 'test_persistence.js')],
    ['账号登录与服务端会话',
      fs.existsSync(path.join(__dirname, 'account.js'))
      && fs.existsSync(path.join(__dirname, 'account_core.js'))
      && read('server/server.js').includes('Account.sessionForToken')
      && read('server/account.js').includes('passwordVerifier')
      && read('app/app/src/main/java/com/kaimaila/app/LoginActivity.java').includes('account_register')
      && read('app/app/src/main/java/com/kaimaila/app/Net.java').includes('myAccountToken')],
  ];
}

let totalPass = 0, totalFail = 0;
console.log('================ 开麦啦上线测试版发布评分 ================\n');
console.log('[1/3] 自动化测试');
for (const [label, file] of SUITES) {
  const r = spawnSync(process.execPath, [file], {
    cwd: __dirname, encoding: 'utf8', timeout: 240000,
    env: { ...process.env },
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const parsed = parseResult(out);
  // 关键：进程退出码非0 或超时 = 整个套件失败，绝不能按输出里的 ✓ 数计入通过，
  // 否则"打印若干✓后崩溃"会被虚高计分（独立审计指出的评分器漏洞）。
  const crashed = r.status !== 0 || r.error || (out.match(/✗|❌/g) || []).length > 0;
  if (!parsed.valid || crashed) {
    // 崩溃套件按"全部用例失败"计入分母，杜绝崩溃前输出抬高分数
    totalFail += parsed.valid ? Math.max(1, parsed.pass + parsed.fail) : 1;
  } else {
    totalPass += parsed.pass; totalFail += parsed.fail;
  }
  const status = parsed.valid && parsed.fail === 0 && !crashed ? 'PASS' : 'FAIL';
  suiteResults[file] = status === 'PASS';
  const shown = parsed.valid ? `${parsed.pass} 通过 / ${parsed.fail} 失败` : '未跑出任何用例（判失败）';
  console.log(`  ${status}  ${label.padEnd(8)} ${shown}`);
  if (status === 'FAIL') console.log(out.split('\n').filter(x => /✗|❌|Error|失败/.test(x)).slice(0, 6).join('\n'));
}
const totalCases = totalPass + totalFail;
const automation = totalCases ? 60 * totalPass / totalCases : 0;

console.log('\n[2/3] P0 交付物');
const p0 = p0Checks();
const p0Done = p0.filter(x => x[1]).length;
p0.forEach(([name, done]) => console.log(`  ${done ? '✓' : '✗'} ${name}`));
const p0Score = p0Done * 25 / p0.length;

console.log('\n[3/3] 真机验收');
const verified = process.env.DEVICE_VERIFIED === '1';
console.log(`  ${verified ? '✓' : '✗'} 装机 / 头像 / 关注 / 动态 / 游戏闭环${verified ? '' : '（未设置 DEVICE_VERIFIED=1）'}`);
const deviceScore = verified ? 15 : 0;

const score = Math.round((automation + p0Score + deviceScore) * 10) / 10;
console.log('\n----------------------------------------------------------');
console.log(`自动化通过率：${totalPass}/${totalCases}  → ${automation.toFixed(1)}/60`);
console.log(`P0 交付完成：${p0Done}/${p0.length}          → ${p0Score.toFixed(1)}/25`);
console.log(`真机闭环验收：${verified ? '已验收' : '未验收'}      → ${deviceScore}/15`);
console.log(`总分：${score}/100  （门槛 95）`);
console.log(score >= 95 ? '✅ 达到交付门槛' : '❌ 未达交付门槛，禁止交付');
process.exit(score >= 95 ? 0 : 1);
