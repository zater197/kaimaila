/* 真人管理后台回归：最小权限、举报领取、实时房间处置和审计。 */
'use strict';
const assert = require('assert');
const { OpsCenter } = require('./ops_center');
const RBAC = require('./admin_rbac');

const store = {
  state: {
    platform: {},
    reports: [{ reportId: 'r_1', from: 'u1', to: 'u2', reason: '涉黄疑似内容', context: '房间内举报', orgId: 'kaimaila', roomId: '100001', status: 'open', assignedTo: '' }],
  },
  saveSoon() {},
};
const actions = [];
const contentActions = [];
const ops = new OpsCenter(store, {
  roomAction(roomId, action, payload) { actions.push({ roomId, action, payload }); return { ok: true, roomId, action }; },
  contentAction(payload) { contentActions.push(payload); return { ok: true, status: payload.action === 'remove_content' ? 'hidden' : 'visible' }; },
});
const cs = { adminId: 'cs-01', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const mod = { adminId: 'mod-01', roles: ['room_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const contentMod = { adminId: 'content-01', roles: ['content_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };

const rooms = [{ id: '100001', orgId: 'kaimaila', name: '晚间聊天', members: [{ id: 'u2', name: '用户2' }] }];
assert.strictEqual(RBAC.hasPermission(cs, RBAC.PERMISSIONS.ROOM_READ, { orgId: 'kaimaila' }), true);
assert.strictEqual(RBAC.hasPermission(cs, RBAC.PERMISSIONS.ROOM_MODERATE, { orgId: 'kaimaila' }), false);
assert.strictEqual(ops.listLiveRooms(cs, rooms).length, 1);
assert.strictEqual(ops.overview(mod, rooms).supportOpen, 0);
assert.throws(() => ops.moderateRoom(cs, '100001', 'freeze', { reason: '违规内容' }), /缺少后台权限/);

const claimed = ops.claimReport(cs, 'r_1');
assert.strictEqual(claimed.assignedTo, 'cs-01');
const reviewed = ops.reviewReport(cs, 'r_1', 'escalated', 'manual_review', '转交内容审核员');
assert.strictEqual(reviewed.status, 'escalated');
store.state.reports.push({ reportId: 'r_moment', from: 'u1', to: 'moment:m1', reason: '动态违规', context: '广场举报', orgId: 'kaimaila', status: 'open', assignedTo: '' });
assert.throws(() => ops.reviewReport(cs, 'r_moment', 'confirmed', 'remove_content', '违规动态'), /缺少后台权限/);
const hidden = ops.reviewReport(contentMod, 'r_moment', 'confirmed', 'remove_content', '确认违规动态');
assert.strictEqual(hidden.action, 'remove_content');
assert.strictEqual(contentActions[0].target, 'moment:m1');
store.state.reports.push({ from: 'u3', to: 'u4', reason: '广告', context: '历史快照', orgId: 'kaimaila', status: 'open', assignedTo: '' });
const legacyClaimed = ops.claimReport(cs, 'legacy_1');
assert.strictEqual(legacyClaimed.assignedTo, 'cs-01');
const moderated = ops.moderateRoom(mod, '100001', 'freeze', { reason: '确认存在违规内容' });
assert.strictEqual(moderated.ok, true);
assert.strictEqual(actions[0].action, 'freeze');
assert.ok(ops.auditQuery({ adminId: 'root', roles: ['super_admin'], global: true }).some(x => x.action === 'room.freeze'));
console.log('admin_moderation tests: ok');
