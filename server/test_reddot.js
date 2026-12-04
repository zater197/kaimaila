/*
 * 红点服务端统一下发测试：协议、聚合优先级、运营置位、过期自动灭。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-reddot.json');
process.env.KM_CLOUD = '0';
const R = require('./reddot');

let pass = 0, fail = 0;
function ok(c, n, d) {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); }
}

console.log('==== 红点统一下发单测 ====');

const dots = R.aggregate('rdUser');
ok(dots && typeof dots === 'object', '聚合返回 dots 对象');
ok('mission' in dots && 'sign' in dots, '包含任务/签到红点');
ok(typeof dots.mission.show === 'boolean', '红点 show 是布尔');
ok(dots.mission.priority > dots.intimacy.priority, '任务优先级高于亲密');

// 运营置位
R.mark('activity', true, 3, 5000);
let d2 = R.aggregate('rdUser');
ok(d2.activity.show === true && d2.activity.count === 3, '运营置位生效');

// 过期
R.mark('gift', true, 1, 20);
setTimeout(() => {
  let d3 = R.aggregate('rdUser');
  ok(d3.gift.show === false, '过期红点自动灭');
  finish();
}, 60);
function finish() {

// 协议
const sent = [];
const ws = { send: (x) => sent.push(JSON.parse(x)) };
const h = R.makeHandler();
ok(h(ws, { id: 'rdUser' }, { t: 'reddot_get_all' }) === true, 'reddot_get_all 命中');
ok(sent.some(x => x.t === 'reddot_all'), '下发 reddot_all');
ok(h(ws, { id: 'rdUser' }, { t: 'unknown' }) === false, '未知协议未命中');

console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
}
