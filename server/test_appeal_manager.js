/* 用户申诉：创建、幂等、客服领取、内容审核接管复核和权限边界。 */
'use strict';

const assert = require('assert');
const { AppealManager } = require('./appeal_manager');

const state = { platform: { ops: { appeals: [] } } };
const audits = [];
let now = 1000;
const manager = new AppealManager({ state, audit: { append(row) { audits.push(row); } }, clock: () => ++now });
const cs = { adminId: 'cs-1', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const mod = { adminId: 'mod-1', roles: ['content_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const other = { adminId: 'cs-2', roles: ['customer_service'], tenantId: 'other', orgIds: ['other'] };

let pass = 0;
function ok(value, message) { assert.ok(value, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 用户申诉闭环 ====');
const created = manager.create({ userId: 'u1', targetType: 'report', targetId: 'r_1',
  reason: '我认为这条处置有误，请人工复核', requestId: 'appeal_req_1', now });
ok(created.appealId && created.status === 'OPEN' && !created.reason, '用户回包不包含申诉原文');
const duplicate = manager.create({ userId: 'u1', targetType: 'report', targetId: 'r_1',
  reason: '重复提交', requestId: 'appeal_req_2', now });
ok(duplicate.duplicate === true && duplicate.appealId === created.appealId, '同一目标的开放申诉幂等');
assert.throws(() => manager.create({ userId: 'u1', targetType: 'room', targetId: 'room_2',
  reason: '我还要申诉另一个目标', requestId: 'appeal_req_3', now }), error => error && error.code === 'APPEAL_RATE_LIMITED');
ok(true, '跨连接仍按账号维度限流');
const rows = manager.list(cs, {}, () => '4016');
ok(rows.length === 1 && rows[0].userPublicId === '4016' && rows[0].reason.includes('人工复核'), '客服按组织读取受控申诉摘要');
manager.claim(cs, created.appealId);
ok(manager.list(cs)[0].status === 'IN_REVIEW', '客服领取申诉进入复核中');
assert.throws(() => manager.review(cs, created.appealId, 'APPROVE', 'RESTORED', '客服不能裁决'), error => error && error.code === 'FORBIDDEN');
ok(true, '客服不能越权裁决申诉');
manager.claim(mod, created.appealId);
const reviewed = manager.review(mod, created.appealId, 'APPROVE', 'CONTENT_REVIEWED', '内容审核员复核通过');
ok(reviewed.status === 'APPROVED' && reviewed.reviewerId === 'mod-1', '内容审核员可以接管并裁决申诉');
assert.throws(() => manager.claim(mod, created.appealId), error => error && error.code === 'APPEAL_FINALIZED');
ok(true, '申诉结案后不能重复领取或裁决');
ok(manager.list(other).length === 0, '跨组织申诉不可见');
ok(audits.some(row => row.action === 'appeal.created') && audits.some(row => row.action === 'appeal.reviewed'), '申诉创建和裁决写入审计');
console.log(`\n结果: ${pass}/10`);
