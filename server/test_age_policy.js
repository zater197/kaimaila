/* 年龄分层专项：青少年模式必须在服务端限制经济和关系资产，不能只靠客户端标签。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DATA = path.join(require('os').tmpdir(), 'kaimaila-age-policy-' + process.pid + '.json');
process.env.KM_DATA_FILE = DATA;
process.env.KM_CLOUD = '0';
try { fs.rmSync(DATA, { force: true }); } catch (_) {}

const store = require('./store');
const AgePolicy = require('./age_policy');
function setBirth(uid, birthDate) {
  const p = store.touchUser(uid, uid);
  p.birthDate = birthDate;
}
let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

try {
  console.log('==== 青少年模式服务端保护 ====');
  setBirth('minor', '2010-12-09');
  setBirth('adult', '2000-01-01');
  ok(AgePolicy.status(store, 'minor').youthMode, '未满18岁由服务端重新计算为青少年模式');
  ok(AgePolicy.status(store, 'adult').isAdult, '成年状态由服务端重新计算');
  ok(!AgePolicy.status(store, 'future').known, '缺失或无效出生日期不被误判成年');
  ok(!AgePolicy.giftGate(store, 'minor', 'adult').ok, '青少年不能送礼');
  ok(!AgePolicy.giftGate(store, 'adult', 'minor').ok, '成年人不能向青少年送礼');
  ok(AgePolicy.giftGate(store, 'adult', 'adult').ok, '成年人之间的礼物不被误伤');
  ok(!AgePolicy.relationshipGate(store, 'minor', 'adult').ok, '青少年不能建立关系资产');
  ok(!AgePolicy.auctionGate(store, 'minor', 'adult').ok, '青少年不能参与关系拍卖');
  ok(AgePolicy.auctionGate(store, 'adult', 'adult').ok, '成年关系拍卖仍可正常使用');
  console.log(`\n结果: ${pass}/9`);
} finally {
  try { fs.rmSync(DATA, { force: true }); } catch (_) {}
}
