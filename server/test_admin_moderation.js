/* 真人管理后台回归：最小权限、举报脱敏/交接、真实处置与审计。 */
'use strict';
const assert = require('assert');
const { OpsCenter } = require('./ops_center');
const RBAC = require('./admin_rbac');
const originalApprovalMode = process.env.KM_REQUIRE_DUAL_APPROVAL;
delete process.env.KM_REQUIRE_DUAL_APPROVAL;

const store = {
  state: {
    platform: { publicIds: { byUid: { u1: '100001', u2: '100002', u3: '100003' } } },
    reports: [{
      reportId: 'r_1', from: 'u1', to: 'u2', reason: '骚扰疑似内容',
      context: '敏感私聊正文不应进入后台列表', orgId: 'kaimaila',
      roomId: '100001', status: 'open', assignedTo: '',
    }],
    moments: [{ id: 'm1', from: 'u3' }],
  },
  saveSoon() {},
};
const actions = [];
const contentActions = [];
const userActions = [];
const ops = new OpsCenter(store, {
  roomAction(roomId, action, payload) {
    actions.push({ roomId, action, payload });
    return { ok: true, roomId, action };
  },
  contentAction(payload) {
    contentActions.push(payload);
    return { ok: true, status: payload.action === 'remove_content' ? 'hidden' : 'visible' };
  },
  userAction(payload) {
    userActions.push(payload);
    return { ok: true, action: payload.action,
      durationMs: payload.action === 'warn' ? 0 : payload.durationMs || 0,
      until: payload.action === 'warn' ? 0 : Date.now() + (payload.durationMs || 0) };
  },
});
const cs = { adminId: 'cs-01', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const mod = { adminId: 'mod-01', roles: ['room_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const contentMod = { adminId: 'content-01', roles: ['content_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const approvalOfficer = { adminId: 'approve-01', roles: ['approval_officer'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };

const rooms = [{ id: '100001', orgId: 'kaimaila', name: '晚间聊天', members: [{ id: 'u2', name: '用户2' }] }];
assert.strictEqual(RBAC.hasPermission(cs, RBAC.PERMISSIONS.ROOM_READ, { orgId: 'kaimaila' }), true);
assert.strictEqual(RBAC.hasPermission(cs, RBAC.PERMISSIONS.ROOM_MODERATE, { orgId: 'kaimaila' }), false);
assert.strictEqual(ops.listLiveRooms(cs, rooms).length, 1);
assert.throws(() => ops.moderateRoom(cs, '100001', 'freeze', { reason: '违规内容' }), /缺少后台权限/);

const listed = ops.listReports(cs)[0];
assert.strictEqual(listed.reporterPublicId, '100001');
assert.strictEqual(listed.targetPublicId, '100002');
assert.strictEqual(listed.canClaim, true);
assert.strictEqual(listed.canReview, false);
assert.ok(!listed.availableActions.includes('block'), '客服不能直接处罚用户');
for (const forbidden of ['from', 'to', 'context', 'note', 'assignedTo', 'reviewedBy']) {
  assert.strictEqual(Object.prototype.hasOwnProperty.call(listed, forbidden), false, '举报视图不应返回 ' + forbidden);
}
const serialized = JSON.stringify(listed);
assert.ok(!serialized.includes('u1') && !serialized.includes('u2'));
assert.ok(!serialized.includes('敏感私聊正文'));

const claimed = ops.claimReport(cs, 'r_1');
assert.strictEqual(claimed.assignedToMe, true);
assert.strictEqual(claimed.canReview, true);
assert.ok(!claimed.availableActions.includes('warn'));
assert.ok(!claimed.availableActions.includes('mute'));
assert.ok(!claimed.availableActions.includes('block'));
const escalated = ops.reviewReport(cs, 'r_1', 'escalated', 'manual_review', '转交内容审核员');
assert.strictEqual(escalated.status, 'escalated');
const modQueueItem = ops.listReports(contentMod).find(row => row.reportId === 'r_1');
assert.strictEqual(modQueueItem.canClaim, true);
assert.strictEqual(modQueueItem.canReview, false);
const handedOff = ops.claimReport(contentMod, 'r_1');
assert.strictEqual(handedOff.assignedToMe, true);
assert.ok(handedOff.availableActions.includes('warn'));
assert.ok(handedOff.availableActions.includes('mute'));
assert.ok(handedOff.availableActions.includes('block'));
const warned = ops.reviewReport(contentMod, 'r_1', 'confirmed', 'warn', '确认骚扰并提醒用户');
assert.strictEqual(warned.action, 'warn');
assert.ok(warned.actionExecutedAt > 0);
assert.strictEqual(userActions[0].targetUid, 'u2');
assert.strictEqual(userActions[0].action, 'warn');

store.state.reports.push({ reportId: 'r_user_mute', from: 'u1', to: 'u2', reason: '持续骚扰',
  orgId: 'kaimaila', status: 'open', assignedTo: '' });
ops.claimReport(contentMod, 'r_user_mute');
const muted = ops.reviewReport(contentMod, 'r_user_mute', 'confirmed', 'mute', '确认持续骚扰并限制文字', 6 * 60 * 60 * 1000);
assert.strictEqual(muted.action, 'mute');
assert.strictEqual(muted.durationMs, 6 * 60 * 60 * 1000);
assert.strictEqual(userActions[1].action, 'mute');
assert.strictEqual(userActions[1].durationMs, 6 * 60 * 60 * 1000);

store.state.reports.push({
  reportId: 'r_moment', from: 'u1', to: 'moment:m1', reason: '动态举报：诈骗引流',
  context: '广场动态正文不返回列表', orgId: 'kaimaila', category: 'moment',
  status: 'open', assignedTo: '',
});
assert.throws(() => ops.reviewReport(contentMod, 'r_moment', 'confirmed', 'remove_content', '确认违规动态'), /请先领取/);
ops.claimReport(contentMod, 'r_moment');
const hidden = ops.reviewReport(contentMod, 'r_moment', 'confirmed', 'remove_content', '确认违规动态并下架');
assert.strictEqual(hidden.action, 'remove_content');
assert.strictEqual(contentActions[0].target, 'moment:m1');
assert.strictEqual(JSON.stringify(hidden).includes('u3'), false);
const closedMoment = ops.listReports(contentMod).find(row => row.reportId === 'r_moment');
assert.strictEqual(closedMoment.canReview, false);
assert.strictEqual(closedMoment.canClaim, false);
assert.throws(() => ops.claimReport(contentMod, 'r_moment'), /已结案/);
store.state.reports.push({ reportId: 'r_moment_block', from: 'u1', to: 'moment:m1', reason: '动态举报',
  orgId: 'kaimaila', category: 'moment', status: 'open', assignedTo: '' });
ops.claimReport(contentMod, 'r_moment_block');
assert.throws(() => ops.reviewReport(contentMod, 'r_moment_block', 'confirmed', 'block', '冻结非用户举报对象'),
  /用户处罚只能用于已确认且身份有效的用户举报/);

store.state.reports.push({
  reportId: 'r_room', from: 'u2', to: 'room:100001', reason: '房间违规',
  context: '用户传入上下文', orgId: 'kaimaila', roomId: '100001',
  category: 'room', status: 'open', assignedTo: '',
});
const roomItem = ops.listReports(mod).find(row => row.reportId === 'r_room');
assert.ok(roomItem.availableActions.includes('freeze_room'));
ops.claimReport(mod, 'r_room');
const previousApprovalMode = process.env.KM_REQUIRE_DUAL_APPROVAL;
process.env.KM_REQUIRE_DUAL_APPROVAL = '1';
try {
  assert.strictEqual(RBAC.hasPermission(mod, RBAC.PERMISSIONS.APPROVAL_REQUEST, { orgId: 'kaimaila', type: 'approval' }), true);
  const pending = ops.reviewReport(mod, 'r_room', 'confirmed', 'freeze_room', '经核查确认违规并冻结');
  assert.strictEqual(pending.pendingApproval, true);
  assert.strictEqual(actions.length, 0);
  const request = ops.listApprovals(approvalOfficer, { status: 'PENDING' }).find(row => row.actionType === 'report.freeze_room');
  assert.ok(request && request.approvalId);
  ops.approveApproval(approvalOfficer, request.approvalId, '第二人复核通过');
  const frozen = ops.reviewReport(mod, 'r_room', 'confirmed', 'freeze_room', '经核查确认违规并冻结');
  assert.strictEqual(frozen.action, 'freeze_room');

  store.state.reports.push({ reportId: 'r_user_block', from: 'u1', to: 'u2', reason: '严重违规',
    orgId: 'kaimaila', status: 'open', assignedTo: '' });
  ops.claimReport(contentMod, 'r_user_block');
  const pendingUserBlock = ops.reviewReport(contentMod, 'r_user_block', 'confirmed', 'block',
    '确认严重违规并临时冻结', 24 * 60 * 60 * 1000);
  assert.strictEqual(pendingUserBlock.pendingApproval, true);
  assert.strictEqual(userActions.length, 2);
  const blockRequest = ops.listApprovals(approvalOfficer, { status: 'PENDING' })
    .find(row => row.actionType === 'report.user.block');
  assert.ok(blockRequest && blockRequest.approvalId);
  ops.approveApproval(approvalOfficer, blockRequest.approvalId, '复核证据后批准冻结');
  const blocked = ops.reviewReport(contentMod, 'r_user_block', 'confirmed', 'block',
    '确认严重违规并临时冻结', 24 * 60 * 60 * 1000);
  assert.strictEqual(blocked.action, 'block');
  assert.strictEqual(userActions[2].action, 'block');
} finally {
  if (previousApprovalMode === undefined) delete process.env.KM_REQUIRE_DUAL_APPROVAL;
  else process.env.KM_REQUIRE_DUAL_APPROVAL = previousApprovalMode;
}
assert.strictEqual(actions[0].action, 'freeze');
assert.strictEqual(actions[0].roomId, '100001');

store.state.reports.push({
  from: 'unknown_user', to: 'unknown_target', reason: '广告', context: '历史快照',
  orgId: 'kaimaila', status: 'open', assignedTo: '',
});
const legacy = ops.claimReport(cs, 'legacy_6');
assert.strictEqual(legacy.reportId, 'legacy_6');
assert.strictEqual(legacy.reporterPublicId, '');
assert.strictEqual(Object.prototype.hasOwnProperty.call(legacy, 'from'), false);
store.state.reports.push({ reportId: 'r_legacy_block', from: 'u1', to: 'u2', reason: '历史记录', context: '旧快照', orgId: 'kaimaila', status: 'resolved', action: 'block' });
const oldBlock = ops.listReports(contentMod).find(row => row.reportId === 'r_legacy_block');
assert.strictEqual(oldBlock.legacyUnenforced, true);
assert.strictEqual(oldBlock.action, 'legacy_unenforced');
assert.ok(ops.auditQuery({ adminId: 'root', roles: ['super_admin'], global: true })
  .some(x => x.action === 'room.freeze'));
if (originalApprovalMode !== undefined) process.env.KM_REQUIRE_DUAL_APPROVAL = originalApprovalMode;
console.log('admin_moderation tests: ok');
