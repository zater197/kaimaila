/*
 * 平台变现系统测试：双币/三重等级/称号/亲密值/粉丝团/师徒/家族/守护/房间等级/签到任务/全服广播
 * 独立进程 + 独立数据文件，不污染正式数据。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', `test-platform-${process.pid}.json`);
process.env.KM_CLOUD = '0';
const WebSocket = require('ws');
const Platform = require('./platform');
const events = require('./events');
const store = require('./store');
const Gift = require('./gift');
const PublicId = require('./public_id');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.log('  ✗', name); }
}

console.log('==== 平台系统单测 ====');

// --- 等级换算 ---
ok(Platform.levelOf(Platform.VIP_LEVELS, 0) === 0, 'VIP Lv0 at 0');
ok(Platform.levelOf(Platform.VIP_LEVELS, 100) === 1, 'VIP Lv1 at 100');
ok(Platform.levelOf(Platform.VIP_LEVELS, 12000) === 7, 'VIP Lv7 at 12000');
ok(Platform.nextOf(Platform.ROOM_LEVELS, 520) === 700, '房间下一级 700');

// --- 档案 / 双币 ---
const p = Platform.profile('pUser');
ok(p && typeof p.gold === 'number', '档案创建 gold=0');
const w = Gift.walletOf('pUser'); w.diamonds = 100000;
const ex = Platform.exchange('pUser', 1000);
ok(ex.ok && ex.gained === 100000 && ex.diamonds === 99000, '双币兑换 1000钻=100000金币');
ok(Platform.exchange('pUser', 99001).err === '钻石不足', '余额不足拒绝兑换');
ok(Platform.exchange('pUser', -5).err === '兑换数量无效', '负数兑换拒绝');
const exchangeReplayFirst = Platform.exchange('exchangeReplay', 10, 'exchange-replay-001');
const exchangeReplayAgain = Platform.exchange('exchangeReplay', 10, 'exchange-replay-001');
ok(exchangeReplayFirst.ok && exchangeReplayAgain.ok && exchangeReplayAgain.duplicate
  && exchangeReplayAgain.gold === exchangeReplayFirst.gold
  && Gift.walletOf('exchangeReplay').diamonds === Gift.START_DIAMONDS - 10,
  '钻石兑换扣款、金币发放和请求幂等原子提交');

// --- 一次付费三重回报 ---
Gift.walletOf('sA').diamonds = 200000;
Gift.walletOf('rB');
events.emit('gift', { from: 'sA', to: 'rB', cost: 520, count: 1, roomId: 'R520', giftId: 'crown' });
ok(Platform.profile('sA').vipExp === 520, '送礼人 VIP 经验 +520');
ok(Platform.profile('rB').popularity === 520, '收礼人 人气 +520');
ok(Platform.roomLevelView('R520').exp === 520, '房间经验 +520');
ok(Platform.relationView('sA', 'rB').score === 52, '亲密值 +52');
ok(Platform.profile('sA').activity >= 1, '送礼人活跃度增加');
ok(Platform.profile('sA').titles.includes('送礼达人'), '送礼达人称号授予');
ok(Platform.profile('rB').titles.includes('人气王'), '人气王称号授予');
// 重放幂等由 gift.js 保证，这里只验证事件本身累加正确（重复 emit 会加，属于事件语义）
const before = Platform.profile('sA').vipExp;
events.emit('gift', { from: 'sA', to: 'rB', cost: 100, count: 1, roomId: 'R520' });
ok(Platform.profile('sA').vipExp === before + 100, '事件可被多次派发累加（业务层幂等单独保证）');

// --- 亲密值 ---
const scoreBeforeSignin = Platform.relationView('sA', 'rB').score;
ok(Platform.signinRoom('sA', 'rB').ok, '个人房签到成功');
ok(Platform.signinRoom('sA', 'rB').err === '今天已经签到过了', '同日重复签到拒绝');
const scoreAfterSignin = Platform.addIntimacy('sA', 'rB', 200, 'gift').score;
ok(scoreAfterSignin === scoreBeforeSignin + 5 + 200, '亲密值累加（签到+5，送礼+200）');
ok(Platform.relationView('sA', 'rB').canPropose === true, '亲密199可求婚');
ok(Platform.addIntimacy('x', 'x', 10, 'gift') === null, '自加亲密被拒绝');
ok(Platform.relationView('sA', 'rB').degreeName === '亲密', '亲密档位名正确');

// --- 关系公开投影：内部 UID 只留在服务端账本 ---
const relationKey = Platform.key2('sA', 'rB');
store.state.platform.bonds[relationKey] = {
  key: relationKey, requester: 'sA', target: 'rB', type: 'cp', status: 'active',
  createdAt: Date.now(), expiresAt: Date.now() + 86400000,
};
const relationPublic = Platform.relationshipView('sA', 'rB');
ok(!Object.prototype.hasOwnProperty.call(relationPublic, 'key'), '关系详情不下发内部组合键');
const profilePublic = Platform.publicProfile('sA');
const bondPublic = (profilePublic.relationships || [])[0] || {};
ok(!Object.prototype.hasOwnProperty.call(bondPublic, 'target') && !!bondPublic.targetPublicId,
  '公开资料关系只下发目标开麦号');
delete store.state.platform.bonds[relationKey];

// --- 房间等级权益 ---
ok(Platform.roomLevelView('R520').level === 2, '房间等级2');
ok(Platform.roomLevelView('R520').benefits.setAdmin === true, 'Lv2 解锁设管理员');
ok(Platform.roomLevelView('R520').benefits.giftLock === false, 'Lv2 未解锁礼物锁');
Platform.addRoomExp('R520', 3000);
ok(Platform.roomLevelView('R520').benefits.giftLock === true, '升级后解锁礼物锁');

// --- 签到 ---
const signBefore = Gift.view('sA').expirable;
const sd = Platform.signDo('sA', 'sign-platform-test-001');
ok(sd.ok && sd.reward === 10 && sd.streak === 1, '首日签到 +10 钻');
const signReplay = Platform.signDo('sA', 'sign-platform-test-001');
ok(signReplay.ok && signReplay.duplicate && Gift.view('sA').expirable === signBefore + 10
  && store.state.platform.walletBuckets.sA.expirable === signBefore + 10
  && store.state.platform.walletLedger.some(x => x.uid === 'sA'
    && x.reference === 'daily_reward:sA:sign-platform-test-001:expirable'),
  '签到奖励、领取标记、账本与请求重放原子提交');
ok(Platform.signDo('sA', 'sign-platform-test-002').err === '今天已经签到过了', '新请求重复签到仍被拒绝');
ok(Platform.signReSign('sA', 5).ok && Platform.profile('sA').sign.streak === 5, '补签提升连续天数');
ok(Platform.profile('sA').sign.cards === 1, '补签卡消耗');
const reSignUid = 'resign-atomic';
const reSignFirst = Platform.signReSign(reSignUid, 4, 'resign-platform-test-001');
const reSignReplay = Platform.signReSign(reSignUid, 4, 'resign-platform-test-001');
ok(reSignFirst.ok && reSignReplay.ok && reSignReplay.duplicate
  && Platform.profile(reSignUid).sign.cards === 1
  && Platform.profile(reSignUid).sign.total === 1,
  '补签卡扣减与累计签到变更原子提交且重放不重复消费');
const missionUid = 'mission-atomic';
Platform.missionTick(missionUid, 'like3', 3);
const missionBefore = Gift.view(missionUid).expirable;
const missionClaim = Platform.missionClaim(missionUid, 'like3', 'mission-platform-test-001');
const missionReplay = Platform.missionClaim(missionUid, 'like3', 'mission-platform-test-001');
ok(missionClaim.ok && missionReplay.ok && missionReplay.duplicate
  && Gift.view(missionUid).expirable === missionBefore + 35
  && Platform.profile(missionUid).mission.claimed.like3 === true,
  '每日任务奖励与领取标记同快照保存且重放不重复发放');
const chestUid = 'chest-atomic';
Platform.profile(chestUid).sign.total = 7;
const chestBefore = Gift.view(chestUid).expirable;
const chestClaim = Platform.chestClaim(chestUid, 'small', 'chest-platform-test-001');
const chestReplay = Platform.chestClaim(chestUid, 'small', 'chest-platform-test-001');
ok(chestClaim.ok && chestReplay.ok && chestReplay.duplicate
  && Gift.view(chestUid).expirable === chestBefore + chestClaim.reward
  && Platform.profile(chestUid).sign.claimed.includes('s7'),
  '签到宝箱奖励与里程领取标记原子提交且重放防重');

// --- 粉丝团 ---
ok(Platform.fansJoin('R520', 'fanX', '小红').ok, '入粉丝团');
ok(Platform.fansSign('R520', 'fanX').ok, '粉丝签到');
ok(Platform.fansSign('R520', 'fanX').err === '今天已签到', '粉丝重复签到拒绝');
ok(Platform.fansRank('R520')[0].points === 10 && Platform.fansRank('R520')[0].publicId
  && !Object.prototype.hasOwnProperty.call(Platform.fansRank('R520')[0], 'uid'), '粉丝榜积分与公开身份正确');

// --- 师徒 ---
Gift.walletOf('master').diamonds = 10000;
// 先刷荣耀到可收徒（活跃）
for (let i = 0; i < 10; i++) Platform.touchActivity('master', 30);
ok(Platform.mentorApply('master', 'disciple').ok, '拜师成功');
ok(Platform.mentorApply('master', 'disciple').err === '已经是师徒关系', '重复拜师拒绝');
for (let i = 0; i < 10; i++) Platform.touchActivity('otherMaster', 30);
ok(Platform.mentorApply('otherMaster', 'disciple').err === '该玩家已有师父', '同一徒弟不能被两位师父认领');
ok(Platform.mentorComplete('master', 'disciple').err === '徒弟还未同意拜师', '师父不能代徒弟确认');
ok(Platform.mentorAccept('disciple', 'master').ok, '徒弟本人同意拜师');
ok(Platform.mentorAccept('disciple', 'master').err === '已经同意过了', '重复同意拒绝');
ok(Platform.mentorComplete('master', 'disciple').err === '师徒关系需满6小时才能出师', '秒出师刷钻被拒');
// 模拟徒弟真实活跃满6小时
require('./store').state.platform.mentors.master.since.disciple = Date.now() - 7 * 3600 * 1000;
Platform.touchActivity('disciple', 60);
const mc = Platform.mentorComplete('master', 'disciple');
ok(mc.ok && mc.level >= 0, '出师成功');
const mw = Gift.walletOf('master');
ok(mw.diamonds + (mw.expirable || 0) === 10100 && mw.expirable === 100,
  '出师奖励 +100 钻（进限时桶）');
ok(Platform.mentorApply('master', 'disciple').err === '该徒弟已出师，不能重复领取奖励', '同一师徒组合不能循环刷钻');
ok(Platform.mentorApply('otherMaster', 'disciple').err === '该徒弟已出师，不能重复领取奖励', '换师父也不能再次毕业刷钻');

// --- 家族 ---
ok(Platform.familyCreate('noNoble', '测试家族').err === '需要开通贵族才能创建家族', '非贵族不能建家族');
Platform.profile('noNoble').noble = true;
const fam = Platform.familyCreate('noNoble', '测试家族');
ok(fam.ok && fam.id, '贵族创建家族成功');
ok(Platform.familyJoin(fam.id, 'memberY').ok, '加入家族');
ok(Platform.familyJoin('nonexist', 'memberY').err === '家族不存在', '加入不存在家族拒绝');

// --- 守护 ---
Gift.walletOf('guardA').diamonds = 10000;
const gs = Platform.guardSet('guardA', 'guardB', 7);
ok(gs.ok && gs.cost === 700, '守护7天消费700钻');
ok(Gift.walletOf('guardA').diamonds === 9300, '守护扣款正确');
ok(Platform.guardView('guardB').some(g => g.fromPublicId && g.toPublicId
  && !Object.prototype.hasOwnProperty.call(g, 'from')), '守护关系只返回公开身份');
ok(Platform.guardSet('guardA', 'guardB', 2).err === '请选择1/7/30天', '非法天数拒绝');
Gift.walletOf('guardReplay').diamonds = 10000;
const guardOnce = Platform.guardSet('guardReplay', 'guardB', 1, 'guard-repeat-0001');
const guardReplay = Platform.guardSet('guardReplay', 'guardB', 1, 'guard-repeat-0001');
ok(guardOnce.ok && guardReplay.ok && guardReplay.duplicate
  && guardReplay.until === guardOnce.until && Gift.walletOf('guardReplay').diamonds === 9900,
  '守护扣款和期限原子提交且同请求重放不会重复扣款或延长');
store.state.users.youthGuard = { birthDate: '2014-01-01' };
Gift.walletOf('youthGuard').diamonds = 10000;
const youthGuardBefore = Gift.walletOf('youthGuard').diamonds;
const youthGuardCount = Object.keys(store.state.platform.guards || {}).length;
const youthGuard = Platform.guardSet('youthGuard', 'guardB', 1, 'youth-guard-0001');
ok(youthGuard.code === 'youth_relationship_blocked'
  && Gift.walletOf('youthGuard').diamonds === youthGuardBefore
  && Object.keys(store.state.platform.guards || {}).length === youthGuardCount,
  '青少年模式守护关系被服务端拒绝且不扣款');

// --- 称号 ---
ok(Platform.titleWear('sA', 'home', '送礼达人').ok, '佩戴称号到个人主页');
ok(Platform.titleWear('sA', 'wolf', '未获得').err === '尚未获得该称号', '未获得称号不能佩戴');
ok(Platform.titleWear('sA', 'zoneX', '送礼达人').err === '展示区无效', '非法展示区拒绝');
ok(Platform.profile('sA').wearing.home === '送礼达人', '称号佩戴生效');

// --- 贵族 ---
Gift.walletOf('nobleU').diamonds = 10000;
const no = Platform.nobleOpen('nobleU');
ok(no.ok && no.diamonds === 4000, '开通贵族扣6000钻');
ok(Platform.profile('nobleU').noble === true, '贵族状态生效');
ok(Platform.nobleOpen('nobleU').err === '已经是贵族', '重复开贵族拒绝');
Gift.walletOf('nobleReplay').diamonds = 10000;
const nobleReplayFirst = Platform.nobleOpen('nobleReplay', 'noble-replay-0001');
const nobleReplayAgain = Platform.nobleOpen('nobleReplay', 'noble-replay-0001');
ok(nobleReplayFirst.ok && nobleReplayAgain.ok && nobleReplayAgain.duplicate
  && nobleReplayAgain.signCards === nobleReplayFirst.signCards
  && Gift.walletOf('nobleReplay').diamonds === 4000,
  '贵族扣款、身份发放和请求幂等原子提交');

// --- 协议处理器 ---
const handler = Platform.makeHandler(new Map());
const sent = [];
const fakeWs = { send: (x) => sent.push(JSON.parse(x)) };
const fakeS = { id: 'pUser', name: '玩家', roomId: 'R520' };
ok(handler(fakeWs, fakeS, { t: 'mentor_accept', uid: 'master' }) === true, 'mentor_accept 协议命中');
ok(handler(fakeWs, fakeS, { t: 'platform_home' }) === true, 'platform_home 命中');
ok(sent.some(x => x.t === 'platform_home'), 'platform_home 回包正确');
const ph = sent.find(x => x.t === 'platform_home');
ok(ph && ph.profile && ph.profile.wearing && ph.profile.wearing.home !== undefined,
  '分区称号 wearing 字段真实下发（非 undefined）');
ok(handler(fakeWs, fakeS, { t: 'unknown_xyz' }) === false, '未知协议未命中');

const publicTarget = PublicId.ensure(store, 'rB');
const publicSent = [];
const publicWs = { send: (x) => publicSent.push(JSON.parse(x)) };
ok(handler(publicWs, { id: 'sA', name: '发送者', roomId: '' },
  { t: 'intimacy_get', publicId: publicTarget }) === true
  && publicSent[0] && publicSent[0].publicId === publicTarget,
  '亲密关系协议接受公开开麦号');
const beforeProtocolExchange = Gift.walletOf('pUser').diamonds;
const beforeProtocolGold = Platform.profile('pUser').gold;
const protocolStart = publicSent.length;
handler(publicWs, fakeS, { t: 'wallet_exchange', diamonds: 1 });
const noRequestId = publicSent[protocolStart];
handler(publicWs, fakeS, { t: 'wallet_exchange', diamonds: 1, clientOrderId: 'wallet-exchange-protocol-01' });
handler(publicWs, fakeS, { t: 'wallet_exchange', diamonds: 1, clientOrderId: 'wallet-exchange-protocol-01' });
const exchangeResponses = publicSent.slice(protocolStart + 1);
ok(noRequestId && noRequestId.t === 'err'
  && exchangeResponses.length === 2 && exchangeResponses.every(x => x.t === 'wallet_exchange_ok')
  && exchangeResponses[1].duplicate === true
  && Gift.walletOf('pUser').diamonds === beforeProtocolExchange - 1
  && Platform.profile('pUser').gold === beforeProtocolGold + 100,
  '本机兑换协议要求请求号，重复网络请求只结算一次');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
