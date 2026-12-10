/*
 * P0 行为验收：不再靠"源码里有某字符串"判断交付物，而是真的执行关键链路。
 * 覆盖：签到宝箱、粉丝团空房间拒绝、师徒防刷、称号字段、补签累计、限时钻桶。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-p0-behavior-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
const P = require('./platform');
const Gift = require('./gift');
const store = require('./store');

let pass = 0, fail = 0;
const ok = (c, n, d) => {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); }
};

console.log('==== P0 行为端到端验收 ====');

// 清理上轮残留
for (const uid of ['p0Chest', 'p0Master', 'p0Other', 'p0Apprentice']) {
  delete store.state.platform.profiles[uid];
}
delete store.state.platform.mentors['p0Master'];
delete store.state.platform.mentors['p0Other'];
if (store.state.platform.mentorGraduates) delete store.state.platform.mentorGraduates['p0Apprentice'];

// 1. 签到宝箱：累计7天 → 可领 → 奖励进限时桶 → 不能重复领
P.profile('p0Chest').sign.total = 7;
ok(P.chestProgress('p0Chest').smallReady, '签到宝箱显示可领');
const before = Gift.walletOf('p0Chest').expirable || 0;
const got = P.chestClaim('p0Chest', 'small');
ok(got.ok && got.reward === 60, '宝箱真实领取成功');
ok(Gift.walletOf('p0Chest').expirable === before + 60, '宝箱奖励进限时钻桶');
const replay = P.chestClaim('p0Chest', 'small');
ok(replay.ok && replay.duplicate && Gift.walletOf('p0Chest').expirable === before + 60,
  '宝箱重放幂等且不重复发奖');

// 2. 粉丝团：无房间必须拒绝，不能写 fans['']
ok(P.fansJoin('', 'p0Chest', '粉丝').err === '请先进入房间再加入粉丝团', '空房间不能加粉丝团');
ok(!store.state.platform.fans[''], '没有产生 fans[""] 脏数据');

// 3. 师徒：本人同意 + 6小时 + 活跃门槛 + 全局只毕业一次
for (let i = 0; i < 10; i++) { P.touchActivity('p0Master', 30); P.touchActivity('p0Other', 30); }
ok(P.mentorApply('p0Master', 'p0Apprentice').ok, '师父发出收徒邀请');
ok(P.mentorComplete('p0Master', 'p0Apprentice').err === '徒弟还未同意拜师', '师父不能代徒弟确认');
ok(P.mentorAccept('p0Apprentice', 'p0Master').ok, '徒弟本人确认');
ok(P.mentorComplete('p0Master', 'p0Apprentice').err === '师徒关系需满6小时才能出师', '秒出师被拒');
store.state.platform.mentors.p0Master.since.p0Apprentice = Date.now() - 7 * 3600 * 1000;
P.touchActivity('p0Apprentice', 60);
ok(P.mentorComplete('p0Master', 'p0Apprentice').ok, '满足条件后可出师');
ok(P.mentorApply('p0Other', 'p0Apprentice').err === '该徒弟已出师，不能重复领取奖励', '换师父不能重复刷钻');

// 4. 称号字段真实下发
const view = P.viewProfile('p0Chest');
ok(view.wearing && view.wearing.home !== undefined, 'wearing 分区称号字段非 undefined');

// 5. 补签同步累计天数，同一档不可重复
const totalBefore = P.profile('p0Chest').sign.total || 0;
ok(P.signReSign('p0Chest', 3).ok, '补签成功');
ok(P.profile('p0Chest').sign.total === totalBefore + 1, '补签同步累计天数');
ok(P.signReSign('p0Chest', 3).err === '这个天数已经补签过了', '同档补签不可重复');

console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
