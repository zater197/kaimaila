'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const securityLog = path.join(os.tmpdir(), 'kaimaila-ops-center-security-' + process.pid + '.jsonl');
const alertLog = path.join(os.tmpdir(), 'kaimaila-ops-center-alerts-' + process.pid + '.jsonl');
const alertDeliveryFile = path.join(os.tmpdir(), 'kaimaila-ops-center-alert-delivery-' + process.pid + '.json');
process.env.KM_SECURITY_LOG = securityLog;
process.env.KM_ALERT_LOG = alertLog;
process.env.KM_ALERT_DELIVERY_FILE = alertDeliveryFile;
process.on('exit', () => { try { fs.unlinkSync(securityLog); } catch (_) {} try { fs.unlinkSync(alertLog); } catch (_) {} try { fs.unlinkSync(alertDeliveryFile); } catch (_) {} });
const { OpsCenter } = require('./ops_center');
const PublicId = require('./public_id');
const Security = require('./security_log');

const sentNotifications = [];
const store = { state: { platform: {}, users: { u2: { createdAt: 1, name: '测试用户' } }, reports: [] },
  saveSoon() {}, notify(to, kind, data) { sentNotifications.push({ to, kind, data }); } };
const root = { adminId: 'root', roles: ['super_admin'], global: true };
const ops = new OpsCenter(store);
store.state.platform.eventOutbox = {
  pending_ref: { eventRefHash: 'hash-pending', type: 'gift', status: 'uncertain', attempts: 1, createdAt: 1, updatedAt: 2 },
};
const outboxView = ops.eventOutbox(root, { status: 'uncertain' });
assert.strictEqual(outboxView.counts.uncertain, 1);
assert.strictEqual(outboxView.rows.length, 1);
assert.strictEqual(outboxView.rows[0].eventRefHash, 'hash-pending');
assert.ok(ops.auditQuery(root, { action: 'audit.event_outbox_query' }).length >= 1);
assert.strictEqual(ops.overview(root, []).eventOutboxUncertain, 1);
assert.strictEqual(ops.overview({ adminId: 'cs-ops', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] }, []).eventOutboxUncertain, 0);
Security.record('case_sla_breached', 'critical', null, { caseId: 'case_alert_1', sourceType: 'report', priority: 'HIGH' });
const securityAlert = ops.securityAlerts(root).alerts.find(row => row.type === 'case_sla_breached');
assert.ok(securityAlert && securityAlert.id);
assert.strictEqual(securityAlert.deliveryLabel, '仅本机留存');
Security.record('case_sla_breached', 'critical', null, { uid: 'internal-user-should-not-leak', caseId: 'case_alert_private', sourceType: 'report', priority: 'HIGH' });
const privateAlert = ops.securityAlerts(root).alerts.find(row => row.type === 'case_sla_breached' && row.id !== securityAlert.id);
assert.ok(privateAlert && privateAlert.subject.startsWith('hash:'));
assert.ok(!Object.prototype.hasOwnProperty.call(privateAlert, 'bucketKey'));
const privateEvent = ops.securityAlerts(root).events.find(row => row.caseId === 'case_alert_private');
assert.ok(privateEvent && !Object.prototype.hasOwnProperty.call(privateEvent, 'uid'));
const acknowledgedAlert = ops.acknowledgeSecurityAlert(root, securityAlert.id, '已接收并开始核查');
assert.strictEqual(acknowledgedAlert.acknowledged, true);
assert.strictEqual(ops.securityAlerts(root).alerts.find(row => row.id === securityAlert.id).acknowledged, true);
const u2PublicId = PublicId.ensure(store, 'u2', 1);

const appeal = ops.openAppeal({ userId: 'u2', targetType: 'report', targetId: 'r_ops_1',
  reason: '请人工复核这条举报处理', requestId: 'appeal_ops_1', now: Date.now() });
assert.strictEqual(appeal.status, 'OPEN');
const appealView = ops.listAppeals(root).find(row => row.appealId === appeal.appealId);
assert.strictEqual(appealView.userPublicId, u2PublicId);
assert.strictEqual(Object.prototype.hasOwnProperty.call(appealView, 'userId'), false);
assert.ok(ops.listCases(root).some(row => row.sourceType === 'appeal' && row.sourceId === appeal.appealId));
const firstCasePage = ops.listCasePage(root, { activeOnly: true, limit: 1 });
assert.strictEqual(firstCasePage.items.length, 1);
assert.ok(firstCasePage.total >= 1);
if (firstCasePage.hasMore) {
  const secondCasePage = ops.listCasePage(root, { activeOnly: true, limit: 1, cursor: firstCasePage.nextCursor });
  assert.notStrictEqual(secondCasePage.items[0].caseId, firstCasePage.items[0].caseId);
}
assert.strictEqual(ops.reviewAppeal(root, appeal.appealId, 'APPROVE', 'MANUAL_REVIEWED', '已完成复核').status, 'APPROVED');
assert.ok(sentNotifications.some(row => row.to === 'u2' && row.kind === 'appeal_created'));
assert.ok(sentNotifications.some(row => row.to === 'u2' && row.kind === 'appeal_reviewed' && row.data.status === 'APPROVED'));

store.state.reports.push({ reportId: 'r_appeal_conflict', from: 'u1', to: 'u2',
  reason: '经核实存在违规内容', context: '后台处置记录', orgId: 'kaimaila',
  status: 'confirmed', action: 'remove_content', reviewedBy: 'moderator-original' });
const conflictAppeal = ops.openAppeal({ userId: 'u2', targetType: 'report', targetId: 'r_appeal_conflict',
  reason: '我认为原处置有误，请独立复核', requestId: 'appeal_conflict_1', now: Date.now() + 61_000 });
const originalModerator = { adminId: 'moderator-original', roles: ['content_moderator'],
  tenantId: 'kaimaila', orgIds: ['kaimaila'] };
assert.throws(() => ops.reviewAppeal(originalModerator, conflictAppeal.appealId,
  'REJECT', 'REVIEWED', '复核'), error => error && error.code === 'APPEAL_REVIEW_CONFLICT');
assert.strictEqual(ops.appeals.rows.find(row => row.appealId === conflictAppeal.appealId).status, 'OPEN');
assert.ok(store.state.platform.ops.auditEvents.some(row => row.action === 'appeal.review.conflict_blocked'));
const independentModerator = { adminId: 'moderator-independent', roles: ['content_moderator'],
  tenantId: 'kaimaila', orgIds: ['kaimaila'] };
assert.strictEqual(ops.reviewAppeal(independentModerator, conflictAppeal.appealId,
  'REJECT', 'INDEPENDENT_REVIEW', '由另一名审核员复核').status, 'REJECTED');

const sku = ops.createSku(root, {
  tenantId: 'kaimaila', orgId: 'product', type: 'gift', name: '星河礼物',
  price: { currency: 'DIAMOND', amount: 99 }, assets: { icon: 'asset://gift/star' },
});
assert.strictEqual(sku.status, 'DRAFT');
assert.strictEqual(ops.submitSku(root, sku.skuId).status, 'IN_REVIEW');
assert.strictEqual(ops.reviewSku(root, sku.skuId, 'APPROVE').status, 'APPROVED');
const release = ops.createRelease(root, {
  tenantId: 'kaimaila', orgId: 'product', name: '首发批次', batch: '2026.12.07', skuIds: [sku.skuId],
});
assert.strictEqual(ops.publishRelease(root, release.releaseId).status, 'ACTIVE');
assert.strictEqual(ops.visibleCatalog(root, { tenantId: 'kaimaila', userId: 'u1' }).length, 1);

const now = Date.now();
assert.strictEqual(ops.publishActivity(root, {
  id: 'first_topup', tenantId: 'kaimaila', orgId: 'activity', title: '首充活动', startsAt: now - 1,
  endsAt: now + 60000, tasks: [{ id: 'open', target: 1, reward: { diamonds: 10 } }],
  pool: [{ id: 'small', weight: 1, reward: { diamonds: 1 } }],
}).ok, true);
assert.strictEqual(ops.publishActivity(root, {
  id: 'first_topup', tenantId: 'kaimaila', orgId: 'activity', title: '重复活动', startsAt: now,
  endsAt: now + 60000, tasks: [{ id: 'open', target: 1, reward: { diamonds: 1 } }],
}).ok, false);
assert.strictEqual(ops.listActivities(root).length, 1);
assert.strictEqual(ops.activityProgress(root, 'u1', 'first_topup', 'open', 1).ok, true);
assert.strictEqual(ops.activityClaim(root, 'u1', 'first_topup', 'open').ok, true);
assert.strictEqual(ops.activityDraw(root, 'u1', 'first_topup').ok, true);
const activityOperator = { adminId: 'activity-1', roles: ['activity_operator'], tenantId: 'kaimaila', orgIds: ['activity'] };
assert.strictEqual(ops.activitySnapshot(activityOperator, 'u1', 'first_topup').activity.id, 'first_topup');
const otherTenant = { adminId: 'activity-2', roles: ['activity_operator'], tenantId: 'other', orgIds: ['activity'] };
assert.throws(() => ops.activitySnapshot(otherTenant, 'u1', 'first_topup'), error => error && error.code === 'FORBIDDEN');

const promo = ops.publishPromotion(root, {
  id: 'ops_home_promo', tenantId: 'kaimaila', orgId: 'marketing',
  title: '运营位测试', subtitle: '只进入成长中心', actionType: 'growth',
  startsAt: now - 1, endsAt: now + 60000,
});
assert.strictEqual(promo.ok, true);
const promoOperator = { adminId: 'marketing-1', roles: ['activity_operator'], tenantId: 'kaimaila', orgIds: ['marketing'] };
assert.strictEqual(ops.listPromotions(promoOperator).length, 1);
assert.strictEqual(ops.publicPromotions('u1', { tenantId: 'kaimaila', orgId: 'marketing', now }).length, 1);
assert.strictEqual(ops.recordPromotionEvent('u1', 'ops_home_promo', 'impression').ok, true);
assert.strictEqual(ops.archivePromotion(promoOperator, 'ops_home_promo').ok, true);

assert.strictEqual(ops.setCommissionPlan(root, 'sales-1', { rateBps: 500, holdMs: 0, enabled: true }).rateBps, 500);
assert.strictEqual(ops.bindSales(root, 'sales-1', u2PublicId, 'invite').ok, true);
assert.strictEqual(ops.recordOrder(root, 'order-1', u2PublicId, 10000).ok, true);
assert.strictEqual(ops.bindSales(root, 'sales-2', '999999', 'invite').ok, false);
assert.strictEqual(ops.recordOrder(root, 'order-ghost', '999999', 10000).ok, false);
assert.strictEqual(ops.commissionSummary(root, 'sales-1').pending, 500);

// 生产开关打开时，高风险发布必须先由另一名管理员审批，再由发起人重试一次消费批准。
const releaseSku2 = ops.createSku(root, {
  tenantId: 'kaimaila', orgId: 'product', type: 'gift', name: '审批礼物',
  price: { currency: 'DIAMOND', amount: 120 }, assets: { icon: 'asset://gift/approval' },
});
ops.submitSku(root, releaseSku2.skuId); ops.reviewSku(root, releaseSku2.skuId, 'APPROVE');
const release2 = ops.createRelease(root, {
  tenantId: 'kaimaila', orgId: 'product', name: '审批批次', batch: 'approval-1', skuIds: [releaseSku2.skuId],
});
const releaseManager = { adminId: 'release-1', roles: ['release_manager'], tenantId: 'kaimaila', orgIds: ['product'] };
const approvalOfficer = { adminId: 'approval-1', roles: ['approval_officer'], tenantId: 'kaimaila', orgIds: ['product'] };
const oldDualApproval = process.env.KM_REQUIRE_DUAL_APPROVAL;
process.env.KM_REQUIRE_DUAL_APPROVAL = '1';
const pending = ops.publishRelease(releaseManager, release2.releaseId);
assert.strictEqual(pending.pendingApproval, true);
assert.strictEqual(ops.approveApproval(approvalOfficer, pending.approval.approvalId, '已复核商品和价格').status, 'APPROVED');
assert.strictEqual(ops.publishRelease(releaseManager, release2.releaseId).status, 'ACTIVE');
if (oldDualApproval == null) delete process.env.KM_REQUIRE_DUAL_APPROVAL;
else process.env.KM_REQUIRE_DUAL_APPROVAL = oldDualApproval;

assert.ok(ops.auditQuery(root).length >= 5);
assert.ok(ops.auditQuery(root, { action: 'sales.attribution.bind' }).length >= 1);
assert.ok(ops.auditQuery(root, { action: 'sales.commission.order_record' }).length >= 1);

const financeStore = { state: { platform: {
  walletBuckets: { oldGuest: { diamonds: 10000, expirable: 0 } },
  walletLedger: [], orders: {},
  publicIds: { next: 1, byUid: { oldGuest: '700001' }, byId: { '700001': 'oldGuest' } },
}, users: {}, reports: [] }, saveSoon() {} };
const financeOps = new OpsCenter(financeStore);
const financeActor = { adminId: 'finance-audit', roles: ['finance_operator'],
  tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const walletAudit = financeOps.walletAudit(financeActor);
assert.strictEqual(walletAudit.ok, true, '缺少历史基线不会伪造余额不平');
assert.strictEqual(walletAudit.coverageComplete, false, '默认 10000 不能冒充历史账户开户基线');
assert.strictEqual(walletAudit.unbaselinedWallets, 1);
const auditEvent = financeOps.auditQuery(root, { action: 'finance.wallet_ledger_audit' })[0];
assert.strictEqual(auditEvent.result, 'warning', '未覆盖的财务审计在后台留为警告而非成功');
console.log('ops_center tests: ok');
