/* 仅供自有服务端使用的运营 API：默认拒绝，管理员令牌不进客户端。 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');

// 运营后台令牌是高价值凭证：错误尝试只在内存中按来源限速，不记录令牌本身。
const AUTH_FAIL_WINDOW_MS = 60 * 1000;
const AUTH_FAIL_LIMIT = 20;
const authFailures = new Map();

function send(res, status, body) {
  const payload = JSON.stringify(body == null ? {} : body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(payload);
  return true;
}

function authSource(req) {
  return String(req.socket && req.socket.remoteAddress || 'unknown').slice(0, 96);
}

function authAllowed(req) {
  const key = authSource(req), now = Date.now();
  const row = authFailures.get(key);
  if (!row || now - row.startedAt >= AUTH_FAIL_WINDOW_MS) {
    authFailures.delete(key);
    return true;
  }
  return row.count < AUTH_FAIL_LIMIT;
}

function authFailed(req) {
  const key = authSource(req), now = Date.now();
  const row = authFailures.get(key);
  if (!row || now - row.startedAt >= AUTH_FAIL_WINDOW_MS) {
    authFailures.set(key, { startedAt: now, count: 1 });
  } else {
    row.count += 1;
  }
}

function authSucceeded(req) {
  authFailures.delete(authSource(req));
}

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function parsePrincipals() {
  const rows = [];
  const raw = text(process.env.KM_ADMIN_PRINCIPALS, 200000);
  if (raw) {
    try {
      const input = JSON.parse(raw);
      const list = Array.isArray(input) ? input : Object.values(input || {});
      for (const item of list) {
        if (!item || typeof item !== 'object' || !item.token) continue;
        rows.push({ token: String(item.token), ...item });
      }
    } catch (_) { /* 启动时不暴露配置解析细节，所有请求继续拒绝 */ }
  }
  if (process.env.KM_ADMIN_TOKEN) {
    rows.push({ token: String(process.env.KM_ADMIN_TOKEN), adminId: 'local-super-admin', roles: ['super_admin'], global: true });
  }
  return rows;
}

function principalFor(req) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : String(req.headers['x-admin-token'] || '').trim();
  if (!token) return null;
  const equalSecret = (expected, supplied) => {
    const a = Buffer.from(String(expected || ''), 'utf8');
    const b = Buffer.from(String(supplied || ''), 'utf8');
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
  };
  const row = parsePrincipals().find((item) => equalSecret(item.token, token));
  if (!row) return null;
  return RBAC.normalizePrincipal(row);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total <= 256 * 1024) chunks.push(chunk);
      else reject(new Error('请求体过大'));
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { reject(new Error('JSON 请求体无效')); }
    });
    req.on('error', reject);
  });
}

function idFrom(parts, index) { return decodeURIComponent(String(parts[index] || '')); }

function createHandler({ ops, roomList, roomSnapshot }) {
  return async function handle(req, res) {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!pathname.startsWith('/ops/')) return false;
    if (!process.env.KM_ADMIN_TOKEN && !process.env.KM_ADMIN_PRINCIPALS) {
      send(res, 503, { ok: false, code: 'OPS_AUTH_NOT_CONFIGURED', msg: '请先配置 KM_ADMIN_TOKEN 或 KM_ADMIN_PRINCIPALS' });
      return true;
    }
    if (!authAllowed(req)) {
      res.setHeader('Retry-After', '60');
      send(res, 429, { ok: false, code: 'AUTH_RATE_LIMITED', msg: '后台登录尝试过多，请稍后再试' });
      return true;
    }
    const actor = principalFor(req);
    if (!actor) {
      authFailed(req);
      send(res, 401, { ok: false, code: 'UNAUTHENTICATED', msg: '后台管理员身份无效' });
      return true;
    }
    authSucceeded(req);
    const method = String(req.method || 'GET').toUpperCase();
    const parts = pathname.split('/').filter(Boolean);
    try {
      if (method === 'GET' && pathname === '/ops/overview') return send(res, 200, { ok: true, data: ops.overview(actor, typeof roomList === 'function' ? roomList() : []) });
      if (method === 'GET' && pathname === '/ops/users/lookup') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.lookupUser(actor, query.get('publicId'), query.get('ticketId')) });
      }
      if (method === 'GET' && pathname === '/ops/me') return send(res, 200, { ok: true, data: {
        adminId: actor.adminId, roles: actor.roles, tenantId: actor.tenantId,
        orgIds: actor.orgIds, global: actor.global,
        roleLabels: actor.roles.map((role) => {
          const item = RBAC.getRole(role); return item ? item.label : role;
        }),
      } });
      if (method === 'GET' && pathname === '/ops/reports') return send(res, 200, { ok: true, data: ops.listReports(actor) });
      if (method === 'GET' && pathname === '/ops/tickets') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listTickets(actor, {
          status: query.get('status') || '', category: query.get('category') || '',
        }) });
      }
      if (method === 'GET' && (pathname === '/ops/cases' || pathname === '/ops/cases/page')) {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listCasePage(actor, {
          status: query.get('status') || '', sourceType: query.get('sourceType') || '',
          slaState: query.get('slaState') || '', cursor: query.get('cursor') || '',
          limit: query.get('limit') || '', activeOnly: query.get('active') === '1',
        }) });
      }
      if (method === 'POST' && pathname === '/ops/cases/claim') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.claimCase(actor, body.caseId) });
      }
      if (method === 'POST' && pathname === '/ops/cases/update') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.updateCase(actor, body.caseId, body) });
      }
      if (method === 'GET' && pathname === '/ops/cases/links') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listCaseLinks(actor, query.get('caseId') || '') });
      }
      if (method === 'POST' && pathname === '/ops/cases/link') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.addCaseLink(actor, body.caseId, body) });
      }
      if (method === 'POST' && pathname === '/ops/cases/evidence') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.captureCaseEvidence(actor, body.caseId, body) });
      }
      if (method === 'GET' && pathname === '/ops/appeals') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listAppeals(actor, { status: query.get('status') || '' }) });
      }
      if (method === 'POST' && pathname === '/ops/appeals/claim') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.claimAppeal(actor, body.appealId) });
      }
      if (method === 'POST' && pathname === '/ops/appeals/review') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.reviewAppeal(actor, body.appealId,
          body.decision, body.decisionCode, body.note) });
      }
      if (method === 'POST' && pathname === '/ops/tickets/claim') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.claimTicket(actor, body.ticketId) });
      }
      if (method === 'POST' && pathname === '/ops/tickets/update') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.updateTicket(actor, body.ticketId, body) });
      }
      if (method === 'GET' && pathname === '/ops/privacy/deletion-requests') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listPrivacyRequests(actor, {
          status: query.get('status') || '', orgId: query.get('orgId') || '',
        }) });
      }
      if (method === 'POST' && pathname === '/ops/privacy/deletion-requests/review') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.reviewPrivacyRequest(actor,
          body.requestId, body.decision, body.note) });
      }
      if (method === 'POST' && pathname === '/ops/privacy/deletion-requests/execute') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.executePrivacyRequest(actor, body.requestId) });
      }
      if (method === 'POST' && pathname === '/ops/reports/claim') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.claimReport(actor, body.reportId) });
      }
      if (method === 'POST' && pathname === '/ops/reports/review') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.reviewReport(actor, body.reportId,
          body.decision, body.action, body.note, body.durationMs) });
      }
      if (method === 'GET' && pathname === '/ops/catalog') return send(res, 200, { ok: true, data: ops.listCatalog(actor) });
      if (method === 'GET' && pathname === '/ops/catalog/visible') return send(res, 200, { ok: true, data: ops.visibleCatalog(actor) });
      if (method === 'GET' && pathname === '/ops/auctions') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listRelationAuctions(actor, {
          status: query.get('status') || '', tenantId: query.get('tenantId') || '', orgId: query.get('orgId') || '',
        }) });
      }
      if (method === 'POST' && pathname === '/ops/auctions') return send(res, 200, { ok: true, data: ops.createRelationAuction(actor, await readBody(req)) });
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'auctions' && parts[3] === 'publish') {
        return send(res, 200, { ok: true, data: ops.publishRelationAuction(actor, idFrom(parts, 2)) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'auctions' && parts[3] === 'cancel') {
        return send(res, 200, { ok: true, data: await ops.cancelRelationAuctionAsync(actor, idFrom(parts, 2)) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'auctions' && parts[3] === 'settle') {
        return send(res, 200, { ok: true, data: await ops.settleRelationAuctionAsync(actor, idFrom(parts, 2)) });
      }
      if (method === 'GET' && pathname === '/ops/audit') return send(res, 200, { ok: true, data: ops.auditQuery(actor) });
      if (method === 'GET' && pathname === '/ops/security/alerts') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.securityAlerts(actor, query.get('limit')) });
      }
      if (method === 'GET' && pathname === '/ops/audit/event-outbox') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.eventOutbox(actor, {
          status: query.get('status') || '', limit: query.get('limit') || 100,
        }) });
      }
      if (method === 'POST' && pathname === '/ops/security/alerts/ack') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.acknowledgeSecurityAlert(actor, body.alertId, body.note) });
      }
      if (method === 'GET' && pathname === '/ops/approvals') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.listApprovals(actor, { status: query.get('status') || '', limit: query.get('limit') || 100 }) });
      }
      if (method === 'POST' && pathname === '/ops/approvals/request') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.requestApproval(actor, body.actionType, body.target, body.summary) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'approvals' && parts[3] === 'approve') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.approveApproval(actor, idFrom(parts, 2), body.note) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'approvals' && parts[3] === 'reject') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.rejectApproval(actor, idFrom(parts, 2), body.note) });
      }
      if (method === 'GET' && pathname === '/ops/rooms') {
        const rows = typeof roomSnapshot === 'function' ? roomSnapshot() : (typeof roomList === 'function' ? roomList() : []);
        return send(res, 200, { ok: true, data: ops.listLiveRooms(actor, rows) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'rooms' && parts[3] === 'action') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.moderateRoom(actor, idFrom(parts, 2), body.action, body) });
      }

      if (method === 'POST' && pathname === '/ops/catalog/sku') return send(res, 200, { ok: true, data: ops.createSku(actor, await readBody(req)) });
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'catalog' && parts[2] === 'sku' && parts[4] === 'submit') {
        return send(res, 200, { ok: true, data: ops.submitSku(actor, idFrom(parts, 3)) });
      }
      if (method === 'PATCH' && parts[0] === 'ops' && parts[1] === 'catalog' && parts[2] === 'sku') {
        return send(res, 200, { ok: true, data: ops.updateSku(actor, idFrom(parts, 3), await readBody(req)) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'catalog' && parts[2] === 'sku' && parts[4] === 'review') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.reviewSku(actor, idFrom(parts, 3), body.decision, body.reason) });
      }
      if (method === 'POST' && pathname === '/ops/catalog/release') return send(res, 200, { ok: true, data: ops.createRelease(actor, await readBody(req)) });
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'catalog' && parts[2] === 'release' && parts[4] === 'publish') {
        return send(res, 200, { ok: true, data: ops.publishRelease(actor, idFrom(parts, 3)) });
      }
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'catalog' && parts[2] === 'sku' && parts[4] === 'offline') {
        const body = await readBody(req);
        return send(res, 200, { ok: true, data: ops.offlineSku(actor, idFrom(parts, 3), body.reason) });
      }

      if (method === 'POST' && pathname === '/ops/activity/publish') return send(res, 200, { ok: true, data: ops.publishActivity(actor, await readBody(req)) });
      if (method === 'GET' && pathname === '/ops/activity') return send(res, 200, { ok: true, data: ops.listActivities(actor) });
      if (method === 'GET' && parts[0] === 'ops' && parts[1] === 'activity' && parts[2] === 'snapshot') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.activitySnapshot(actor, query.get('uid'), query.get('activityId')) });
      }
      if (method === 'POST' && pathname === '/ops/activity/progress') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.activityProgress(actor, b.uid, b.activityId, b.taskId, b.delta) }); }
      if (method === 'POST' && pathname === '/ops/activity/claim') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.activityClaim(actor, b.uid, b.activityId, b.taskId) }); }
      if (method === 'POST' && pathname === '/ops/activity/draw') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.activityDraw(actor, b.uid, b.activityId) }); }

      if (method === 'GET' && pathname === '/ops/promotions') return send(res, 200, { ok: true, data: ops.listPromotions(actor) });
      if (method === 'POST' && pathname === '/ops/promotion/publish') return send(res, 200, { ok: true, data: ops.publishPromotion(actor, await readBody(req)) });
      if (method === 'POST' && parts[0] === 'ops' && parts[1] === 'promotions' && parts[3] === 'archive') {
        return send(res, 200, { ok: true, data: ops.archivePromotion(actor, idFrom(parts, 2)) });
      }

      if (method === 'POST' && pathname === '/ops/commission/plan') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.setCommissionPlan(actor, b.agentId, b.plan) }); }
      if (method === 'POST' && pathname === '/ops/commission/bind') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.bindSales(actor, b.agentId, b.publicId || b.userId, b.code) }); }
      if (method === 'POST' && pathname === '/ops/commission/order') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.recordOrder(actor, b.orderId, b.publicId || b.userId, b.gross) }); }
      if (method === 'POST' && pathname === '/ops/commission/void') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.voidOrder(actor, b.orderId, b.reason) }); }
      if (method === 'POST' && pathname === '/ops/commission/release') { const b = await readBody(req); return send(res, 200, { ok: true, data: ops.releaseCommission(actor, b.entryId) }); }
      if (method === 'GET' && pathname === '/ops/commission/summary') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.commissionSummary(actor, query.get('agentId') || actor.adminId) });
      }
      if (method === 'GET' && pathname === '/ops/finance/wallet-ledger') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.walletLedger(actor, {
          publicId: query.get('publicId') || '', limit: query.get('limit') || 100,
        }) });
      }
      if (method === 'GET' && pathname === '/ops/finance/wallet-audit') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return send(res, 200, { ok: true, data: ops.walletAudit(actor, {
          publicId: query.get('publicId') || '', limit: query.get('limit') || 200,
        }) });
      }
      send(res, 404, { ok: false, code: 'NOT_FOUND', msg: '运营接口不存在' });
    } catch (error) {
      const status = error && error.code === 'UNAUTHENTICATED' ? 401
        : error && error.code === 'NOT_FOUND' ? 404
        : error && (error.code === 'FORBIDDEN' || error.name === 'AuthorizationError') ? 403 : 400;
      send(res, status, { ok: false, code: text(error && error.code, 64) || 'OPS_ERROR', msg: text(error && error.message, 256) || '运营操作失败' });
    }
    return true;
  };
}

module.exports = { createHandler, principalFor };
