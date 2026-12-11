/* 统一安全案件：来源同步、RBAC、领取、升级、解决和跨角色可见性。 */
'use strict';

const assert = require('assert');
const { CaseManager, caseId } = require('./case_manager');

const state = { platform: { ops: { cases: [] } } };
const auditRows = [];
const breachRows = [];
let now = 1000000;
const manager = new CaseManager({ state, audit: { append(row) { auditRows.push(row); } }, clock: () => now,
  onSlaBreach(row) { breachRows.push(row); } });
const cs = { adminId: 'cs-1', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const cs2 = { adminId: 'cs-2', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const mod = { adminId: 'mod-1', roles: ['content_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };

let pass = 0;
function ok(value, message) { assert.ok(value, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 统一安全案件 ===');
const synced = manager.sync({
  reports: [{ reportId: 'r1', orgId: 'kaimaila', reason: '涉黄', risk: 'high', status: 'open', createdAt: 1 }],
  tickets: [{ ticketId: 't1', orgId: 'kaimaila', category: 'payment', priority: 'HIGH', status: 'OPEN', createdAt: 10 }],
  alerts: [{ id: 'a1', type: 'payment_invalid_signature', level: 'critical', at: 11 }],
});
ok(synced.created === 3, '举报、客服工单、安全告警各生成一个案件');
const csCases = manager.list(cs);
ok(csCases.length === 2 && csCases.every(row => row.sourceType !== 'security_alert'), '客服看不到安全告警案件，只看组织内业务队列');
const csStats = manager.stats(cs);
ok(csStats.open === 2 && csStats.urgent === 1 && csStats.breached === 1, '案件总览统计开放、紧急和逾期 SLA');
const swept = manager.sweep(now);
ok(swept.breached === 2 && breachRows.length === 2 && manager.list(mod).some(row => row.slaBreachedAt === now),
  '首次发现 SLA 逾期会写事件链并触发值班告警');
const reportCaseId = caseId('report', 'r1');
manager.claim(cs, reportCaseId);
ok(manager.list(cs).find(row => row.caseId === reportCaseId).status === 'IN_PROGRESS', '案件领取后进入处理中');
assert.throws(() => manager.claim(cs2, reportCaseId), error => error && error.code === 'CASE_SCOPE_FORBIDDEN');
const resolved = manager.update(cs, reportCaseId, { status: 'RESOLVED', resolutionCode: 'CONTENT_REVIEWED', note: '已转内容审核' });
ok(resolved.status === 'RESOLVED' && resolved.events.length >= 3, '案件解决必须带解决码并留下事件链');

const modCases = manager.list(mod);
const alertCase = modCases.find(row => row.sourceType === 'security_alert');
ok(!!alertCase, '内容审核员可以看到安全告警案件');
assert.throws(() => manager.claim(cs, alertCase.caseId), error => error && error.code === 'CASE_SCOPE_FORBIDDEN');
const evidence = manager.addLink(mod, alertCase.caseId, {
  kind: 'evidence', refType: 'security_alert', refId: 'a1', status: 'ATTACHED', note: '仅引用告警编号',
});
ok(evidence.linkId && manager.listLinks(mod, alertCase.caseId).length === 1, '案件可以追加受控证据引用，不保存原文');
const duplicateEvidence = manager.addLink(mod, alertCase.caseId, {
  kind: 'evidence', refType: 'security_alert', refId: 'a1', status: 'ATTACHED', note: '仅引用告警编号',
});
ok(duplicateEvidence.duplicate === true, '重复证据引用幂等');
assert.throws(() => manager.addLink(mod, alertCase.caseId, {
  kind: 'evidence', refType: 'security_alert', refId: 'https://example.invalid/raw', status: 'ATTACHED',
}), error => error && error.code === 'CASE_LINK_REFERENCE_INVALID');
ok(true, '案件关联拒绝原文 URL');
assert.throws(() => manager.addLink(cs, reportCaseId, {
  kind: 'action', refType: 'report', refId: 'r1', actionCode: 'BLOCK', status: 'EXECUTED',
}), error => error && error.code === 'FORBIDDEN');
ok(true, '客服不能越权记录内容处罚动作');
manager.claim(mod, alertCase.caseId);
const evidenceManifest = manager.addEvidence(mod, alertCase.caseId, {
  refType: 'security_alert', refId: 'a1', evidenceDigest: 'a'.repeat(64),
  contentType: 'metadata', capturedAt: now, retentionUntil: now + 86400000,
  legalHold: true, note: '仅登记摘要，不保存原文',
});
ok(evidenceManifest.evidenceDigest === 'a'.repeat(64) && evidenceManifest.legalHold === true,
  '受控证据只登记摘要、类型和留存策略');
const duplicateManifest = manager.addEvidence(mod, alertCase.caseId, {
  refType: 'security_alert', refId: 'a1', evidenceDigest: 'a'.repeat(64),
  contentType: 'metadata', capturedAt: now, retentionUntil: now + 86400000, legalHold: true,
});
ok(duplicateManifest.duplicate === true, '受控证据清单重复登记幂等');
assert.throws(() => manager.addEvidence(mod, alertCase.caseId, {
  refType: 'security_alert', refId: 'a1', evidenceDigest: 'b'.repeat(64), contentType: 'metadata',
}), error => error && error.code === 'CASE_EVIDENCE_DIGEST_CONFLICT');
ok(true, '同一来源摘要不一致时拒绝覆盖');
assert.throws(() => manager.addEvidence(mod, alertCase.caseId, {
  refType: 'security_alert', refId: 'a1', evidenceDigest: 'not-a-digest', contentType: 'metadata',
}), error => error && error.code === 'CASE_EVIDENCE_DIGEST_REQUIRED');
ok(true, '受控证据拒绝无效摘要');
assert.throws(() => manager.addEvidence(cs, reportCaseId, {
  refType: 'report', refId: 'r1', evidenceDigest: 'b'.repeat(64), contentType: 'metadata',
}), error => error && error.code === 'FORBIDDEN');
ok(true, '客服不能登记正式证据');
const escalated = manager.update(mod, alertCase.caseId, { status: 'ESCALATED', note: '升级安全值班' });
ok(escalated.priority === 'URGENT' && escalated.status === 'ESCALATED', '高风险案件可升级为紧急处置');
ok(auditRows.some(row => row.action === 'case.claimed') && auditRows.some(row => row.action === 'case.updated'), '领取和处置均写入审计');

for (let i = 0; i < 105; i++) {
  manager.addLink(mod, alertCase.caseId, {
    kind: 'review', refType: 'audit', refId: 'review_' + i, status: 'OPEN',
  });
}
const retainedLinks = manager.listLinks(mod, alertCase.caseId);
const retainedCase = manager.list(mod).find(row => row.caseId === alertCase.caseId);
ok(retainedLinks.length > 100 && retainedLinks.some(row => row.refId === 'a1'),
  '超过一百条关联仍保留早期证据引用');
ok(retainedCase.events.length > 100 && retainedCase.events[0].action === 'created',
  '超过一百条事件仍保留案件创建与完整处理时间线');

const bulkState = { platform: { ops: { cases: [] } } };
const bulkManager = new CaseManager({ state: bulkState, clock: () => now });
const bulkReports = Array.from({ length: 5001 }, (_, i) => ({
  reportId: 'bulk_report_' + i, orgId: 'kaimaila', risk: 'low', status: 'open', createdAt: now + i,
}));
const bulkSync = bulkManager.sync({ reports: bulkReports });
ok(bulkSync.total === 5001 && bulkManager.list(mod).length === 5001,
  '案件超过五千条后仍全部保留并可从后台队列读取');
const firstPage = bulkManager.listPage(mod, { activeOnly: true, limit: 200 });
ok(firstPage.items.length === 200 && firstPage.total === 5001 && firstPage.hasMore
    && !!firstPage.nextCursor,
  '案件队列分页返回上限、总数和下一游标');
const pagedIds = new Set(firstPage.items.map(row => row.caseId));
let cursor = firstPage.nextCursor;
while (cursor) {
  const nextPage = bulkManager.listPage(mod, { activeOnly: true, limit: 200, cursor });
  for (const item of nextPage.items) {
    assert.ok(!pagedIds.has(item.caseId), '稳定游标分页不得重复返回案件');
    pagedIds.add(item.caseId);
  }
  cursor = nextPage.nextCursor;
}
ok(pagedIds.size === 5001, '连续翻页能完整读取全部五千零一条未结案件');
assert.throws(() => bulkManager.listPage(mod, { cursor: 'not-a-cursor' }),
  error => error && error.code === 'CASE_CURSOR_INVALID');
ok(true, '无效案件游标会被拒绝并要求刷新');
console.log(`\n结果: ${pass} 项检查通过`);
