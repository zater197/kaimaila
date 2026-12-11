/* 运营 HTTP 边界回归：后台令牌、角色回包和越权处置必须在接入层生效。 */
'use strict';

const assert = require('assert');
const http = require('http');
const OpsHttp = require('./ops_http');

const previous = {
  token: process.env.KM_ADMIN_TOKEN,
  principals: process.env.KM_ADMIN_PRINCIPALS,
};
delete process.env.KM_ADMIN_TOKEN;
process.env.KM_ADMIN_PRINCIPALS = JSON.stringify([
  { token: 'cs-secret', adminId: 'cs-01', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] },
  { token: 'mod-secret', adminId: 'mod-01', roles: ['room_moderator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] },
  { token: 'activity-secret', adminId: 'activity-01', roles: ['activity_operator'], tenantId: 'kaimaila', orgIds: ['activity'] },
  { token: 'privacy-secret', adminId: 'privacy-01', roles: ['privacy_operator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] },
  { token: 'finance-secret', adminId: 'finance-01', roles: ['finance_operator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] },
  { token: 'auditor-secret', adminId: 'auditor-01', roles: ['auditor'], tenantId: 'kaimaila', orgIds: ['kaimaila'] },
]);

const calls = [];
const ops = {
  overview(actor, rooms) { return { actor: actor.adminId, rooms: rooms.length }; },
  lookupUser(actor, publicId, ticketId) { return { actor: actor.adminId, publicId, ticketId }; },
  listLiveRooms(actor, rooms) { return rooms; },
  listActivities(actor) { return [{ actor: actor.adminId, scope: actor.orgIds[0] }]; },
  listPromotions(actor) { return [{ actor: actor.adminId, scope: actor.orgIds[0] }]; },
  publishPromotion(actor, body) { return { actor: actor.adminId, promotion: { id: body.id || 'promo-1' } }; },
  archivePromotion(actor, id) { return { actor: actor.adminId, id, status: 'archived' }; },
  listPrivacyRequests(actor) { return [{ actor: actor.adminId, status: 'PENDING' }]; },
  reviewPrivacyRequest(actor, requestId, decision) { return { actor: actor.adminId, requestId, decision }; },
  executePrivacyRequest(actor, requestId) { return { actor: actor.adminId, requestId, status: 'EXECUTED' }; },
  walletLedger(actor, filter) { return { actor: actor.adminId, publicId: filter.publicId || '', rows: [] }; },
  walletAudit(actor, filter) { return { actor: actor.adminId, publicId: filter.publicId || '', ok: true, issues: [] }; },
  eventOutbox(actor, filter) { return { actor: actor.adminId, status: filter.status || '', counts: {}, rows: [] }; },
  securityAlerts(actor) { return { actor: actor.adminId, alerts: [{ id: 'sa-1', acknowledged: false }] }; },
  acknowledgeSecurityAlert(actor, alertId, note) { return { actor: actor.adminId, alertId, note, acknowledged: true }; },
  listCases(actor) { return [{ actor: actor.adminId, status: 'OPEN' }]; },
  listCasePage(actor, filter) { return { actor: actor.adminId, filter,
    items: [{ actor: actor.adminId, status: 'OPEN' }], total: 1, hasMore: false, nextCursor: '' }; },
  claimCase(actor, caseId) { return { actor: actor.adminId, caseId, status: 'IN_PROGRESS' }; },
  updateCase(actor, caseId, patch) { return { actor: actor.adminId, caseId, status: patch.status }; },
  listCaseLinks(actor, caseId) { return [{ actor: actor.adminId, caseId, kind: 'evidence' }]; },
  addCaseLink(actor, caseId, input) { return { actor: actor.adminId, caseId, kind: input.kind, status: input.status }; },
  captureCaseEvidence(actor, caseId, input) { return { actor: actor.adminId, caseId, kind: 'evidence', digest: input.evidenceDigest, status: 'ATTACHED' }; },
  listAppeals(actor) { return [{ actor: actor.adminId, status: 'OPEN' }]; },
  claimAppeal(actor, appealId) { return { actor: actor.adminId, appealId, status: 'IN_REVIEW' }; },
  reviewAppeal(actor, appealId, decision) { return { actor: actor.adminId, appealId, status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' }; },
  moderateRoom(actor, roomId, action) {
    if (!actor.roles.includes('room_moderator')) {
      const e = new Error('缺少后台权限'); e.code = 'FORBIDDEN'; throw e;
    }
    calls.push({ actor: actor.adminId, roomId, action });
    return { ok: true, roomId, action };
  },
};

const handler = OpsHttp.createHandler({
  ops,
  roomList: () => [{ id: 'room-1', orgId: 'kaimaila', name: '测试房' }],
  roomSnapshot: () => [{ id: 'room-1', orgId: 'kaimaila', name: '测试房', members: [] }],
});
const server = http.createServer((req, res) => Promise.resolve(handler(req, res)).catch((error) => {
  res.statusCode = 500; res.end(String(error && error.message || error));
}));

function request(port, path, token, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}) };
    if (token != null) headers.Authorization = 'Bearer ' + token;
    const req = http.request({ port, path, method: options.method || 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(body); } catch (_) {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const noAuth = await request(port, '/ops/me');
    assert.strictEqual(noAuth.status, 401);
    const badAuth = await request(port, '/ops/me', 'wrong-secret');
    assert.strictEqual(badAuth.status, 401);

    const me = await request(port, '/ops/me', 'cs-secret');
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.json.data.adminId, 'cs-01');
    assert.ok(me.json.data.roles.includes('customer_service'));

    const overview = await request(port, '/ops/overview', 'cs-secret');
    assert.strictEqual(overview.status, 200);
    assert.strictEqual(overview.json.data.rooms, 1);

    const userLookup = await request(port, '/ops/users/lookup?publicId=4016&ticketId=ticket-1', 'cs-secret');
    assert.strictEqual(userLookup.status, 200);
    assert.strictEqual(userLookup.json.data.actor, 'cs-01');
    assert.strictEqual(userLookup.json.data.publicId, '4016');

    const activities = await request(port, '/ops/activity', 'activity-secret');
    assert.strictEqual(activities.status, 200);
    assert.strictEqual(activities.json.data[0].actor, 'activity-01');

    const promotions = await request(port, '/ops/promotions', 'activity-secret');
    assert.strictEqual(promotions.status, 200);
    assert.strictEqual(promotions.json.data[0].actor, 'activity-01');

    const finance = await request(port, '/ops/finance/wallet-ledger?publicId=4016&limit=10', 'finance-secret');
    assert.strictEqual(finance.status, 200);
    assert.strictEqual(finance.json.data.actor, 'finance-01');
    assert.strictEqual(finance.json.data.publicId, '4016');
    const financeAudit = await request(port, '/ops/finance/wallet-audit?publicId=4016&limit=20', 'finance-secret');
    assert.strictEqual(financeAudit.status, 200);
    assert.strictEqual(financeAudit.json.data.actor, 'finance-01');
    assert.strictEqual(financeAudit.json.data.publicId, '4016');
    const outbox = await request(port, '/ops/audit/event-outbox?status=uncertain&limit=10', 'auditor-secret');
    assert.strictEqual(outbox.status, 200);
    assert.strictEqual(outbox.json.data.actor, 'auditor-01');
    assert.strictEqual(outbox.json.data.status, 'uncertain');
    const alerts = await request(port, '/ops/security/alerts?limit=10', 'auditor-secret');
    assert.strictEqual(alerts.status, 200);
    assert.strictEqual(alerts.json.data.actor, 'auditor-01');
    const acknowledged = await request(port, '/ops/security/alerts/ack', 'auditor-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alertId: 'sa-1', note: '已接收' }),
    });
    assert.strictEqual(acknowledged.status, 200);
    assert.strictEqual(acknowledged.json.data.acknowledged, true);
    const cases = await request(port, '/ops/cases?status=OPEN', 'cs-secret');
    assert.strictEqual(cases.status, 200);
    assert.strictEqual(cases.json.data.items[0].actor, 'cs-01');
    const noCasePageAuth = await request(port, '/ops/cases?limit=50&active=1');
    assert.strictEqual(noCasePageAuth.status, 401);
    const casePage = await request(port, '/ops/cases?limit=50&active=1&cursor=opaque-cursor', 'cs-secret');
    assert.strictEqual(casePage.status, 200);
    assert.strictEqual(casePage.json.data.actor, 'cs-01');
    assert.strictEqual(casePage.json.data.filter.limit, '50');
    assert.strictEqual(casePage.json.data.filter.activeOnly, true);
    assert.strictEqual(casePage.json.data.filter.cursor, 'opaque-cursor');
    const claimedCase = await request(port, '/ops/cases/claim', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: 'case-1' }),
    });
    assert.strictEqual(claimedCase.status, 200);
    assert.strictEqual(claimedCase.json.data.status, 'IN_PROGRESS');
    const updatedCase = await request(port, '/ops/cases/update', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: 'case-1', status: 'RESOLVED', resolutionCode: 'MANUAL_REVIEWED', note: '已核验' }),
    });
    assert.strictEqual(updatedCase.status, 200);
    assert.strictEqual(updatedCase.json.data.status, 'RESOLVED');
    const links = await request(port, '/ops/cases/links?caseId=case-1', 'cs-secret');
    assert.strictEqual(links.status, 200);
    assert.strictEqual(links.json.data[0].kind, 'evidence');
    const linkedCase = await request(port, '/ops/cases/link', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: 'case-1', kind: 'evidence', refType: 'report', refId: 'r-1', status: 'ATTACHED' }),
    });
    assert.strictEqual(linkedCase.status, 200);
    assert.strictEqual(linkedCase.json.data.status, 'ATTACHED');
    const capturedEvidence = await request(port, '/ops/cases/evidence', 'mod-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId: 'case-1', refType: 'report', refId: 'r-1', evidenceDigest: 'a'.repeat(64), contentType: 'metadata' }),
    });
    assert.strictEqual(capturedEvidence.status, 200);
    assert.strictEqual(capturedEvidence.json.data.kind, 'evidence');
    const appeals = await request(port, '/ops/appeals', 'cs-secret');
    assert.strictEqual(appeals.status, 200);
    assert.strictEqual(appeals.json.data[0].status, 'OPEN');
    const claimedAppeal = await request(port, '/ops/appeals/claim', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appealId: 'appeal-1' }),
    });
    assert.strictEqual(claimedAppeal.status, 200);
    assert.strictEqual(claimedAppeal.json.data.status, 'IN_REVIEW');
    const reviewedAppeal = await request(port, '/ops/appeals/review', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appealId: 'appeal-1', decision: 'REJECT', decisionCode: 'REVIEWED', note: '已复核' }),
    });
    assert.strictEqual(reviewedAppeal.status, 200);
    assert.strictEqual(reviewedAppeal.json.data.status, 'REJECTED');
    const published = await request(port, '/ops/promotion/publish', 'activity-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'promo-1' }),
    });
    assert.strictEqual(published.status, 200);
    const archived = await request(port, '/ops/promotions/promo-1/archive', 'activity-secret', { method: 'POST' });
    assert.strictEqual(archived.status, 200);

    const privacy = await request(port, '/ops/privacy/deletion-requests', 'privacy-secret');
    assert.strictEqual(privacy.status, 200);
    assert.strictEqual(privacy.json.data[0].status, 'PENDING');
    const privacyReview = await request(port, '/ops/privacy/deletion-requests/review', 'privacy-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'del-1', decision: 'APPROVE', note: '已核验' }),
    });
    assert.strictEqual(privacyReview.status, 200);
    const privacyExecute = await request(port, '/ops/privacy/deletion-requests/execute', 'privacy-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'del-1' }),
    });
    assert.strictEqual(privacyExecute.status, 200);

    const forbidden = await request(port, '/ops/rooms/room-1/action', 'cs-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'freeze', reason: '违规房间' }),
    });
    assert.strictEqual(forbidden.status, 403);

    const allowed = await request(port, '/ops/rooms/room-1/action', 'mod-secret', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'freeze', reason: '确认违规' }),
    });
    assert.strictEqual(allowed.status, 200);
    assert.strictEqual(calls[0].actor, 'mod-01');

    for (let i = 0; i < 20; i++) await request(port, '/ops/me', 'wrong-secret-' + i);
    const limited = await request(port, '/ops/me', 'wrong-secret-final');
    assert.strictEqual(limited.status, 429);
    console.log('ops_http tests: ok');
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (previous.token == null) delete process.env.KM_ADMIN_TOKEN;
    else process.env.KM_ADMIN_TOKEN = previous.token;
    if (previous.principals == null) delete process.env.KM_ADMIN_PRINCIPALS;
    else process.env.KM_ADMIN_PRINCIPALS = previous.principals;
  }
})().catch((error) => {
  console.error(error && error.stack || error);
  try { server.close(); } catch (_) {}
  process.exitCode = 1;
});
