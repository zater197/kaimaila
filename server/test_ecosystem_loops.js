/*
 * 生态闭环回归：陪伴房双人奖励 / 点赞宝箱 / 动态任务 / 免费礼物券 / 联盟签到扭蛋。
 * 这里验证的是服务端账本和幂等边界，不用客户端自报时长或奖励。
 */
'use strict';
const { spawnSync } = require('child_process');
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', `test-ecosystem-loops-${process.pid}.json`);
process.env.KM_CLOUD = '0';
// 运行在受限工作区时，测试不能覆盖仓库目录下的运行日志；生产默认路径仍由
// security_log.js 使用 server/data/security-events.jsonl。
process.env.KM_SECURITY_LOG = require('path').join(require('os').tmpdir(), 'kaimaila-ecosystem-security-' + process.pid + '.jsonl');
const P = require('./platform');
const Gift = require('./gift');
const store = require('./store');

let pass = 0, fail = 0;
function ok(c, n, d) {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); }
}
function reset(id) { delete store.state.platform.profiles[id]; }

console.log('==== 生态闭环单测 ===');
const realNow = Date.now;
const now = realNow();

// 1. 陪伴房必须有另一位真实成员；60分钟一次性解锁全部里程碑，重复结算幂等。
reset('loopCompA'); reset('loopCompB');
Date.now = () => now;
const solo = P.companionSessionEnd('loopCompA', 'compSolo', 3600, []);
ok(solo.ok && !solo.eligible && solo.rewards.length === 0, '单人陪伴房不发奖励');
const progress = P.companionStatus('loopCompA', 'compRoom', 4 * 60, ['loopCompB']);
ok(progress.ok && progress.eligible && progress.next && progress.next.id === 'companion5'
  && progress.next.remainingSeconds === 60
  && progress.partner && !Object.prototype.hasOwnProperty.call(progress, 'partnerUid')
  && progress.milestones.every(x => !Object.prototype.hasOwnProperty.call(x, 'uid')),
  '陪伴进度由服务端投影且不泄露内部身份');
const comp = P.companionSessionEnd('loopCompA', 'compRoom', 3600, ['loopCompB']);
ok(comp.ok && comp.eligible && comp.rewards.length === 4
  && comp.partner && !Object.prototype.hasOwnProperty.call(comp, 'partnerUid'),
  '双人停留60分钟解锁四档奖励且伙伴只返回公开号');
ok((Gift.walletOf('loopCompA').expirable || 0) >= 100, '陪伴奖励进入限时钻桶');
ok(P.viewProfile('loopCompA').temporaryAssets.some(x => x.id === 'companion_night_ring'), '60分钟奖励包含临时头像框');
const companionBalance = Gift.walletOf('loopCompA').expirable;
const compDup = P.companionSessionEnd('loopCompA', 'compRoom', 3600, ['loopCompB']);
ok(compDup.ok && compDup.duplicate && compDup.rewards.length === 4
  && Gift.walletOf('loopCompA').expirable === companionBalance
  && store.state.platform.walletLedger.filter(x => x.uid === 'loopCompA' && x.kind === 'companion_reward').length === 1,
  '陪伴请求重放返回缓存奖励但账本只发放一次');
ok(P.profile('loopCompA').companionDays === 1, '同一天跨多个陪伴里程碑只记为一个活跃日');
const progressiveUid = 'loopCompProgressive_' + process.pid;
reset(progressiveUid);
const sessionStartedAt = now - 600000;
const firstMilestone = P.companionSessionEnd(progressiveUid, 'compProgressive', 300, ['loopCompPartner'], sessionStartedAt);
const firstRetry = P.companionSessionEnd(progressiveUid, 'compProgressive', 300, ['loopCompPartner'], sessionStartedAt);
const nextMilestone = P.companionSessionEnd(progressiveUid, 'compProgressive', 600, ['loopCompPartner'], sessionStartedAt);
const nextRetry = P.companionSessionEnd(progressiveUid, 'compProgressive', 600, ['loopCompPartner'], sessionStartedAt);
ok(firstMilestone.rewards.length === 1 && firstMilestone.rewards[0].id === 'companion5'
  && firstRetry.duplicate && firstRetry.rewards.length === 1
  && nextMilestone.rewards.length === 1 && nextMilestone.rewards[0].id === 'companion10'
  && nextRetry.duplicate && Gift.walletOf(progressiveUid).expirable === 15,
  '同一陪伴会话分档结算、单档可重放且下一档独立发放');
ok(P.profile(progressiveUid).companionDays === 1, '分批领取里程碑不会重复累计陪伴天数');

// 关系成长来自真实同房时长，并有每日上限，避免反复进出房间刷亲密值。
const roomRelation = P.addIntimacy('loopRoomA', 'loopRoomB', 12, 'room_time');
P.addIntimacy('loopRoomA', 'loopRoomB', 12, 'room_time');
ok(roomRelation && P.relationView('loopRoomA', 'loopRoomB').score === 12,
  '同房亲密值按服务端计时且每日封顶');

// 礼物后置飞轮使用服务端事件引用幂等，重复投递不能重复升级房间/累计身份。
const Events = require('./events');
const flywheelRoom = 'loopFlywheelRoom_' + now;
const flywheelRef = 'test:gift-flywheel:' + now;
Events.emit('gift', { eventRef: flywheelRef, from: 'loopFlyFrom', to: 'loopFlyTo', giftId: 'flower', cost: 20, count: 1, roomId: flywheelRoom });
const flywheelBefore = P.viewProfile('loopFlyFrom').vipExp;
const flywheelLevel = P.roomLevelView(flywheelRoom).exp;
Events.emit('gift', { eventRef: flywheelRef, from: 'loopFlyFrom', to: 'loopFlyTo', giftId: 'flower', cost: 20, count: 1, roomId: flywheelRoom });
ok(P.viewProfile('loopFlyFrom').vipExp === flywheelBefore && P.roomLevelView(flywheelRoom).exp === flywheelLevel,
  '礼物后置飞轮重复投递只结算一次');

// 2. 房间升级后才能发点赞宝箱；贡献满额后按参与者领取且不可重复。
const roomId = 'loopLikeRoom';
P.addRoomExp(roomId, 1500);
const chest = P.roomLikeChestStart(roomId, 'loopHost', 4);
ok(chest.ok && chest.chest.target === 20, '4级房可发起20赞点赞宝箱');
for (let i = 0; i < 20; i++) P.roomLike(roomId, 'liker' + i);
const ready = P.roomLikeChestView(roomId);
ok(ready && ready.state === 'ready' && ready.progress === ready.target, '点赞达到目标后宝箱进入可领取状态');
const chestBefore = Gift.view('liker0').expirable;
const claim = P.roomLikeChestClaim(roomId, 'liker0');
ok(claim.ok && claim.amount > 0 && Gift.view('liker0').expirable === chestBefore + claim.amount
  && store.state.platform.walletLedger.some(x => x.uid === 'liker0' && x.kind === 'room_like_chest_claim'),
  '点赞宝箱状态、奖励和流水原子提交');
const chestReplay = P.roomLikeChestClaim(roomId, 'liker0');
ok(chestReplay.ok && chestReplay.duplicate && Gift.view('liker0').expirable === chestBefore + claim.amount,
  '点赞宝箱相同请求重放不重复发奖');
ok(P.roomLikeChestClaim(roomId, 'notParticipant').err === '你需要先为这个宝箱贡献点赞', '未参与者不能领取点赞宝箱');

// 3. 每日任务保留固定任务，同时稳定抽取两个动态任务。
const tasks = P.missionsView('loopCompA');
ok(tasks.length >= 8 && tasks.filter(x => x.random).length === 2, '每日任务包含固定任务和两个稳定动态任务');
ok(tasks.some(x => x.id === 'companion5' && x.done), '真实陪伴事件推进固定陪伴任务');

// 4. 免费礼物券每日一次，消耗由服务端扣减。
const freeUid = 'loopFree_' + process.pid;
reset(freeUid);
const free = P.freeGiftClaim(freeUid);
ok(free.ok && free.tickets === 3 && free.giftId === 'daily_rose'
  && Gift.view(freeUid).freeGiftTickets === 3
  && store.state.platform.walletBuckets[freeUid].freeGiftTickets === 3,
  '每日免费券领取同时更新档案、钱包投影和余额快照');
const freeReplay = P.freeGiftClaim(freeUid);
ok(freeReplay.ok && freeReplay.duplicate && freeReplay.tickets === 3,
  '每日免费券同请求重放返回原结果且不重复发放');
const recovered = spawnSync(process.execPath, ['-e',
  `const P=require('./platform'),G=require('./gift');const u=${JSON.stringify(freeUid)};process.stdout.write(JSON.stringify({profile:P.profile(u).freeGiftTickets,wallet:G.view(u).freeGiftTickets}));`,
], { cwd: __dirname, env: { ...process.env, KM_CLOUD: '0' }, encoding: 'utf8' });
let recoveredTickets = null;
try { recoveredTickets = JSON.parse(recovered.stdout).wallet; } catch (_) {}
ok(recovered.status === 0 && recoveredTickets === 3,
  '全新服务进程从落盘快照恢复免费券余额');
ok(P.consumeFreeGift(freeUid, 2).ok && P.profile(freeUid).freeGiftTickets === 1
  && Gift.view(freeUid).freeGiftTickets === 1
  && store.state.platform.walletBuckets[freeUid].freeGiftTickets === 1,
  '免费礼物消耗同步更新档案、钱包和余额投影');
ok(P.consumeFreeGift(freeUid, 2).err === '免费礼物券不足，请先完成每日任务', '免费礼物券不足时拒绝发送');

// 5. 火箭红包的创建账本保留内部作者，但所有房间广播读模型只返回红包展示字段。
const rocketRoom = 'loopRocketRoom';
P.addRoomExp(rocketRoom, 700);
const rocket = P.roomGiftEvent(rocketRoom, 'rocketSender', 'rocketTarget', 999, 'rocket');
ok(rocket.rocket && rocket.packet && !Object.prototype.hasOwnProperty.call(rocket.packet, 'createdBy'),
  '火箭红包广播不暴露创建者内部UID');
const publicPackets = P.roomRedPacketsView(rocketRoom);
ok(publicPackets.length === 1 && !Object.prototype.hasOwnProperty.call(publicPackets[0], 'createdBy'),
  '红包列表只返回公开展示字段');

// 6. 联盟签到比例 + 联盟币任务 + 公开概率扭蛋。
reset('loopFamilyHost'); reset('loopFamilyMember');
P.profile('loopFamilyHost').noble = true;
const family = P.familyCreate('loopFamilyHost', '星光联盟');
ok(family.ok, '贵族用户可创建联盟');
ok(P.familyJoin(family.id, 'loopFamilyMember').ok, '成员可加入联盟');
ok(P.familyJoin(family.id, 'loopFamilyMember2').ok, '联盟第三位成员可加入');
ok(P.familySign(family.id, 'loopFamilyHost').signedCount === 1, '联盟签到记录服务端人数');
ok(P.familySpin(family.id, 'loopFamilyHost').err === '今日签到人数不足，需要2人', '未达到半数签到不能扭蛋');
P.familySign(family.id, 'loopFamilyMember');
P.familyTaskTick('loopFamilyHost', 'like', 3);
P.familyTaskTick('loopFamilyHost', 'gift', 1);
P.familyTaskTick('loopFamilyMember', 'like', 3);
P.familyTaskTick('loopFamilyMember', 'gift', 1);
const fh = P.familyHome('loopFamilyHost');
ok(fh.signedCount === 2 && fh.coins >= 20, '联盟任务产出联盟币并满足扭蛋门槛');
ok(Array.isArray(fh.memberList) && fh.memberList.length === 3
  && fh.memberList.every(x => x.publicId && x.name && !Object.prototype.hasOwnProperty.call(x, 'id'))
  && !Object.prototype.hasOwnProperty.call(fh, 'host')
  && !Object.prototype.hasOwnProperty.call(fh, 'memberIds'),
  '联盟详情只返回公开成员投影，不下发内部UID');
ok(P.familyCreate('loopFamilyHost', '重复联盟').err === '你已经加入联盟，不能重复创建',
  '已在联盟中的用户不能重复创建联盟');
ok(P.familyJoin(family.id, 'loopFamilyMember').err === '你已经加入其他联盟',
  '已在联盟中的用户不能重复加入联盟');
const familyMessage = P.familyChatSend('loopFamilyHost', '联盟晚上一起开麦', 'client-msg-1');
ok(familyMessage.ok && familyMessage.message && familyMessage.message.fromPublicId
  && !Object.prototype.hasOwnProperty.call(familyMessage.message, 'from'),
  '联盟群聊消息只返回公开发送者投影');
const familyHistory = P.familyChatHistory(family.id, 'loopFamilyMember');
ok(familyHistory.ok && familyHistory.messages.length === 1
  && familyHistory.messages[0].text === '联盟晚上一起开麦', '联盟成员可以读取服务端群聊历史');
const duplicateFamilyMessage = P.familyChatSend('loopFamilyHost', '联盟晚上一起开麦', 'client-msg-1');
ok(duplicateFamilyMessage.ok && duplicateFamilyMessage.duplicate && duplicateFamilyMessage.message.messageId === familyMessage.message.messageId,
  '联盟群聊使用客户端消息编号幂等');
ok(P.familyChatSend('loopFamilyHost', '这里有色情服务', 'client-msg-block').code === 'content_blocked',
  '联盟群聊命中涉黄内容安全闸门');
ok(P.familyChatSend('loopFree', '不在联盟里不能发言', 'client-msg-out').err === '请先加入联盟',
  '非联盟成员不能写入群聊');
const spinKey = 'family-spin-loop-0001';
const spin = P.familySpin(family.id, 'loopFamilyHost', spinKey);
ok(spin.ok && spin.reward && spin.family.coins < 20, '联盟扭蛋扣除联盟币并返回服务端奖品');
const familyTaskAfterSpin = store.state.platform.familyTasks[family.id];
const walletAfterSpin = Gift.view('loopFamilyHost');
const spinReplay = P.familySpin(family.id, 'loopFamilyHost', spinKey);
const walletAfterReplay = Gift.view('loopFamilyHost');
ok(spinReplay.ok && spinReplay.duplicate
  && store.state.platform.familyTasks[family.id].coins === familyTaskAfterSpin.coins
  && store.state.platform.familyTasks[family.id].spins === familyTaskAfterSpin.spins
  && JSON.stringify(walletAfterReplay) === JSON.stringify(walletAfterSpin)
  && P.profile('loopFamilyHost').freeGiftTickets === walletAfterReplay.freeGiftTickets
  && store.state.platform.walletBuckets.loopFamilyHost.freeGiftTickets === walletAfterReplay.freeGiftTickets,
  '联盟扭蛋奖品、联盟币和钱包同快照提交，同请求重放不再抽奖');

Date.now = realNow;
console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
