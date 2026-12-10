/*
 * 任务中心三件套：5点切日、明日奖励预告、30天宝箱进度、事件驱动任务、限时钻奖励。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-mission-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
const P = require('./platform');
const Gift = require('./gift');
const events = require('./events');

let pass = 0, fail = 0;
function ok(c, n, d) {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); }
}

console.log('==== 任务中心三件套单测 ====');
// 清理上轮宝箱测试残留，保证重复领取断言稳定
delete require('./store').state.platform.profiles['chestUser'];

// 1. 5点切日
const k = P.dayKey();
ok(/^\d{4}-\d{2}-\d{2}$/.test(k), 'dayKey 格式正确', k);

// 2. 明日奖励预告
const r1 = P.tomorrowReward('mUser');
ok(r1 > 0, '明日签到奖励 >0', 'reward=' + r1);

// 3. 宝箱进度
const c1 = P.chestProgress('mUser');
ok(typeof c1.cycle === 'number' && c1.daysToNext > 0, '30天宝箱进度', JSON.stringify(c1));

// 4. 每日任务初始
let ms = P.missionsView('mUser');
ok(ms.length >= 8 && ms.every(m => m.progress === 0), '固定任务+动态任务初始进度0');

// 5. 事件驱动：点赞3次完成任务
events.emit('like', { from: 'mUser', to: 'someone' });
events.emit('like', { from: 'mUser', to: 'someone' });
events.emit('like', { from: 'mUser', to: 'someone' });
ms = P.missionsView('mUser');
const like3 = ms.find(m => m.id === 'like3');
ok(like3.progress === 3 && like3.done, '点赞3次任务事件驱动完成', 'progress=' + like3.progress);

// 6. 领取奖励进限时桶
const before = Gift.walletOf('mUser').expirable || 0;
const claim = P.missionClaim('mUser', 'like3');
ok(claim.ok && claim.reward === 35, '领取任务奖励成功');
ok(Gift.walletOf('mUser').expirable === before + 35, '奖励进限时钻桶');
const afterClaim = Gift.walletOf('mUser').expirable || 0;
const dup = P.missionClaim('mUser', 'like3');
ok(dup.ok && dup.duplicate && (Gift.walletOf('mUser').expirable || 0) === afterClaim,
  '相同请求重试返回缓存结果且不重复发奖');

// 7. 未完成任务不能领
const g = P.missionClaim('mUser', 'gift3');
ok(g.err === '任务未完成', '未完成任务拒绝领取');

// 8. 送礼事件推进 gift3
events.emit('gift', { from: 'mUser', to: 'other', cost: 10, count: 1, roomId: 'R1' });
ms = P.missionsView('mUser');
ok(ms.find(m => m.id === 'gift3').progress === 1, '送礼事件推进礼物任务');

// 9. 聊天事件推进 chat3
events.emit('chat', { from: 'mUser', to: 'other', text: 'hi' });
ms = P.missionsView('mUser');
ok(ms.find(m => m.id === 'chat3').progress === 1, '私聊事件推进聊天任务');

// 9c. 签到与完成游戏也进入每日任务，且服务端封顶防止异常事件刷进度
P.signDo('missionSign');
ok(P.missionsView('missionSign').find(m => m.id === 'sign1').progress === 1,
  '签到事件推进 sign1');
events.emit('game_end', { uid: 'missionGame', game: 'wolf', win: false });
ok(P.missionsView('missionGame').find(m => m.id === 'game1').progress === 1,
  '对局结束推进 game1');

// 9b. 补签同步累计天数，宝箱进度不再"补签成功但没变化"
const totalBefore = P.profile('mUser').sign.total || 0;
const rs = P.signReSign('mUser', 3);
ok(rs.ok && P.profile('mUser').sign.total === totalBefore + 1, '补签同步累计签到天数');
ok(P.signReSign('mUser', 3).err === '这个天数已经补签过了', '同一档补签不可重复刷天数');

// 10. 签到宝箱真实可领取（此前只有进度条，bigChestAt 从未写入）
const cu = 'chestUser';
P.profile(cu).sign.total = 6;
ok(P.chestClaim(cu, 'small').err === '累计签到满7天才能开启小宝箱', '未满7天不能领小宝箱');
P.profile(cu).sign.total = 7;
const cp = P.chestProgress(cu);
ok(cp.smallReady && cp.smallMilestone === 7, '满7天小宝箱就绪', JSON.stringify(cp));
const expBefore = Gift.walletOf(cu).expirable || 0;
const small = P.chestClaim(cu, 'small');
ok(small.ok && small.reward === 60, '小宝箱领取成功');
ok(Gift.walletOf(cu).expirable === expBefore + 60, '小宝箱奖励进限时钻桶');
const smallAfter = Gift.walletOf(cu).expirable || 0;
const smallReplay = P.chestClaim(cu, 'small');
ok(smallReplay.ok && smallReplay.duplicate && (Gift.walletOf(cu).expirable || 0) === smallAfter,
  '小宝箱相同请求重试不重复发奖');
P.profile(cu).sign.total = 14;
const smallNextMilestone = P.chestClaim(cu, 'small');
ok(smallNextMilestone.ok && smallNextMilestone.milestone === 14
  && P.profile(cu).sign.claimed.includes('s14'), '下一签到里程碑使用独立幂等键');

// 11. 30天大宝箱：写 bigChestAt，跨周期仍可再领
ok(P.chestClaim(cu, 'big').err === '累计签到满30天才能开启大宝箱', '未满30天不能领大宝箱');
P.profile(cu).sign.total = 30;
ok(P.chestProgress(cu).bigReady, '满30天大宝箱就绪');
const big = P.chestClaim(cu, 'big');
ok(big.ok && big.reward === 500, '大宝箱领取成功');
ok(P.profile(cu).sign.bigChestAt === 30, 'bigChestAt 已写入（不再只是进度条）');
const bigAfter = Gift.walletOf(cu).expirable || 0;
const bigReplay = P.chestClaim(cu, 'big');
ok(bigReplay.ok && bigReplay.duplicate && (Gift.walletOf(cu).expirable || 0) === bigAfter,
  '大宝箱相同请求重试不重复发奖');
P.profile(cu).sign.total = 60;
ok(P.chestProgress(cu).bigReady, '跨到下个30天周期再次就绪');
ok(P.chestClaim(cu, 'big').ok && P.profile(cu).sign.bigChestAt === 60, '跨周期大宝箱可领取且幂等键更新');
ok(P.chestClaim(cu, 'unknown').err === '宝箱类型无效', '非法宝箱类型被拒');

// 12. 端到端：连续7次真实 sign_do（可控时间），不直接改 sign.total
delete require('./store').state.platform.profiles['chestReal'];
const realNow = Date.now;
let signAllOk = true;
for (let i = 0; i < 7; i++) {
  // 北京时间每天 09:00，跨 7 个自然日
  const t = Date.UTC(2026, 0, 1 + i, 1, 0, 0);
  Date.now = () => t;
  const r = P.signDo('chestReal');
  if (!r.ok) signAllOk = false;
}
Date.now = realNow;
ok(signAllOk, '连续7天真实签到全部成功');
ok(P.profile('chestReal').sign.total === 7, '真实签到累计天数=7');
ok(P.chestProgress('chestReal').smallReady, '真实签到后小宝箱就绪');
ok(P.chestClaim('chestReal', 'small').ok, '真实签到链路可领取小宝箱');

console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
