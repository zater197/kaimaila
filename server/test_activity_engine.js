/* 活动引擎回归：服务端进度、一次领取和抽奖结果。 */
'use strict';
const { makeActivityEngine } = require('./activity_engine');
const e = makeActivityEngine({});
const now = 1700000000000;
const a = e.publish({ id: 'new_user', title: '新人任务', startsAt: now - 100, endsAt: now + 10000,
  tasks: [{ id: 'play1', target: 1, reward: { coins: 100 } }],
  pool: [{ id: 'small', weight: 9, reward: { coins: 20 } }, { id: 'rare', weight: 1, reward: { frame: 'frame_rare' } }] });
const check = (n, ok) => { console.log((ok ? '  ✓ ' : '  ✗ ') + n); if (!ok) process.exitCode = 1; };
check('发布活动', a.ok);
check('记录真实进度', e.progress('u1', 'new_user', 'play1', 1, now).ok);
const c = e.claim('u1', 'new_user', 'play1', now, 'claim_req_1'); check('领取任务奖励', c.ok && c.reward.coins === 100);
check('禁止重复领取', !e.claim('u1', 'new_user', 'play1', now).ok);
const d = e.draw('u1', 'new_user', now, 'draw_req_1'); check('服务端抽奖', d.ok);
const dReplay = e.draw('u1', 'new_user', now, 'draw_req_1'); check('抽奖请求重试幂等', dReplay.ok && dReplay.duplicate && dReplay.result.rewardId === d.result.rewardId);
check('抽奖次数受服务端限制', !e.draw('u1', 'new_user', now).ok);

const e2 = makeActivityEngine({});
e2.publish({ id: 'event_loop', title: '事件闭环', startsAt: now - 100, endsAt: now + 10000,
  tasks: [{ id: 'gift_task', event: 'gift', target: 1, reward: { diamonds: 7 } }] });
check('公开活动只返回进行中任务', e2.home('u2', {}, now).length === 1 && e2.home('u2', {}, now)[0].tasks[0].progress === 0);
check('业务事件推进活动进度', e2.progressEvent('u2', 'gift', {}, now).length === 1
  && e2.publicSnapshot('u2', 'event_loop', now).tasks[0].progress === 1);
check('未配置账本回调仍不自动发奖', e2.claim('u2', 'event_loop', 'gift_task', now).ok);

let grantCalls = 0;
// 账本回调失败时不写入领取状态，重试仍可领取。
const e4 = makeActivityEngine({}, { grantReward: () => { grantCalls++; return { ok: false, err: '账本拒绝' }; } });
e4.publish({ id: 'grant_fail', title: '失败重试', startsAt: now - 100, endsAt: now + 10000,
  tasks: [{ id: 'sign_task', event: 'sign', target: 1, reward: { diamonds: 8 } }] });
e4.progressEvent('u3', 'sign', {}, now);
check('账本拒绝不标记已领取', !e4.claim('u3', 'grant_fail', 'sign_task', now).ok && grantCalls === 1
  && e4.publicSnapshot('u3', 'grant_fail', now).tasks[0].claimed === false);
