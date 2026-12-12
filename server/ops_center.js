/*
 * 开麦啦运营中心门面。
 *
 * 商品、活动和销售归因都只在服务端运行；Android 端只能拿到受控读模型。
 * 这里负责把领域模块接到持久化快照和 RBAC，HTTP 接入层不直接碰内部 Map。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');
const Audit = require('./admin_audit');
const Security = require('./security_log');
const { Catalog } = require('./catalog');
const { makeActivityEngine } = require('./activity_engine');
const { makePromotionEngine } = require('./promotion_engine');
const { makeCommission } = require('./commission');
const { SupportTickets } = require('./support_tickets');
const Privacy = require('./account_privacy');
const Account = require('./account');
const RelationAuction = require('./relation_auction');
const PublicId = require('./public_id');
const Approval = require('./approval_engine');
const { CaseManager } = require('./case_manager');
const { AppealManager } = require('./appeal_manager');

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function securityAlertView(row) {
  const out = { ...(row || {}) };
  const subject = text(out.subject, 256);
  delete out.bucketKey;
  out.subject = subject
    ? 'hash:' + crypto.createHash('sha256').update(subject, 'utf8').digest('hex').slice(0, 16)
    : '';
  return out;
}

function securityEventView(row) {
  const out = {};
  for (const [key, value] of Object.entries(row || {})) {
    if (/password|token|secret|signature|raw|authorization|uid|userid|accountid|loginid|deviceid|devicetoken|bucketkey/i.test(key)) continue;
    if (value == null || typeof value === 'function') continue;
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else out[key] = text(value, 180);
  }
  return out;
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function actorOrg(actor) {
  const value = actor && (actor.orgId || (Array.isArray(actor.orgIds) && actor.orgIds[0]));
  return text(value || '', 128);
}

function reportRisk(row) {
  const source = `${row && row.reason || ''} ${row && row.context || ''}`;
  if (/(未成年|儿童|色情|涉黄|裸|政治|诈骗|自杀|暴力|勒索)/i.test(source)) return 'high';
  if (/(骚扰|辱骂|广告|刷屏|作弊|诱导)/i.test(source)) return 'medium';
  return 'normal';
}

function ensureState(store) {
  const platform = store.state.platform || (store.state.platform = {});
  if (!platform.ops || typeof platform.ops !== 'object') platform.ops = {};
  const ops = platform.ops;
  if (!ops.catalog || typeof ops.catalog !== 'object') ops.catalog = {};
  if (!Array.isArray(ops.catalog.skus)) ops.catalog.skus = [];
  if (!Array.isArray(ops.catalog.releases)) ops.catalog.releases = [];
  if (!ops.activities || typeof ops.activities !== 'object') ops.activities = {};
  if (!ops.promotions || typeof ops.promotions !== 'object') ops.promotions = {};
  if (!ops.approvals || typeof ops.approvals !== 'object') ops.approvals = {};
  if (!ops.approvals.requests || typeof ops.approvals.requests !== 'object') ops.approvals.requests = {};
  if (!ops.commissions || typeof ops.commissions !== 'object') ops.commissions = {};
  if (!Array.isArray(ops.supportTickets)) ops.supportTickets = [];
  if (!Array.isArray(ops.accountDeletionRequests)) ops.accountDeletionRequests = [];
  if (!Array.isArray(ops.auditEvents)) ops.auditEvents = [];
  if (!Array.isArray(ops.cases)) ops.cases = [];
  if (!Array.isArray(ops.appeals)) ops.appeals = [];
  if (!ops.securityAlertAcks || typeof ops.securityAlertAcks !== 'object'
    || Array.isArray(ops.securityAlertAcks)) ops.securityAlertAcks = {};
  return ops;
}

class OpsCenter {
  constructor(store, options = {}) {
    this.store = store;
    this.roomAction = typeof options.roomAction === 'function' ? options.roomAction : null;
    this.contentAction = typeof options.contentAction === 'function' ? options.contentAction : null;
    this.userAction = typeof options.userAction === 'function' ? options.userAction : null;
    this.state = ensureState(store);
    this.audit = Audit.create({ maxEntries: 5000 });
    for (const event of this.state.auditEvents.slice(-5000)) {
      if (event && typeof event === 'object') this.audit.events.push(clone(event));
    }
    this.catalog = new Catalog({ audit: this.audit });
    for (const sku of this.state.catalog.skus) {
      if (sku && sku.skuId) this.catalog.skus.set(String(sku.skuId), clone(sku));
    }
    for (const release of this.state.catalog.releases) {
      if (release && release.releaseId) this.catalog.releases.set(String(release.releaseId), clone(release));
    }
    this.activity = makeActivityEngine(this.state.activities, { grantReward: options.activityGrant });
    this.promotions = makePromotionEngine(this.state.promotions);
    this.approvals = Approval.makeApprovalEngine(this.state.approvals);
    this.commission = makeCommission(this.state.commissions);
    this.tickets = new SupportTickets({ state: store.state, audit: this.audit });
    this.cases = new CaseManager({ state: store.state, audit: this.audit,
      onSlaBreach: row => Security.record('case_sla_breached', 'critical', null, {
        caseId: row.caseId, sourceType: row.sourceType, priority: row.priority,
      }) });
    this.appeals = new AppealManager({ state: store.state, audit: this.audit });
  }

  persist() {
    this.state.catalog.skus = [...this.catalog.skus.values()].map(clone);
    this.state.catalog.releases = [...this.catalog.releases.values()].map(clone);
    this.state.auditEvents = this.audit.all().slice(-5000);
    this.state.approvals = this.approvals.state;
    this.state.cases = this.cases.all();
    this.state.appeals = this.appeals.all();
    this.store.saveSoon();
  }

  _must(actor, permission, resource) {
    return RBAC.assertPermission(actor, permission, resource);
  }

  _approvalRequired() {
    return process.env.KM_REQUIRE_DUAL_APPROVAL === '1';
  }

  _approvalGate(actor, actionType, target, summary, force = false) {
    if (!this._approvalRequired() && !force) return null;
    this._must(actor, RBAC.PERMISSIONS.APPROVAL_REQUEST, { orgId: actorOrg(actor), type: 'approval', id: target });
    this.approvals.expire();
    const rows = Object.values(this.approvals.state.requests || {}).filter(item => item
      && (actor.global || !item.orgId || item.orgId === actorOrg(actor))
      && item.actionType === actionType && item.target === target
      && item.requestedBy && item.requestedBy.adminId === actor.adminId);
    const approved = rows.find(item => item.status === Approval.STATUS.APPROVED && !item.consumedAt);
    if (approved) {
      approved.consumedAt = Date.now();
      this.audit.append({ action: 'approval.consumed', actor,
        target: { type: 'approval', id: approved.approvalId },
        metadata: { actionType, resource: target } });
      this.persist();
      return null;
    }
    const row = rows.find(item => item.status === Approval.STATUS.PENDING);
    if (row) return { ok: false, pendingApproval: true, msg: '已提交，等待第二名管理员审批', approval: row };
    const approval = this.approvals.create({ actor, actionType, target, summary, orgId: actorOrg(actor) });
    this.audit.append({ action: 'approval.requested', actor, target: { type: 'approval', id: approval.approvalId }, metadata: { actionType, resource: target } });
    this.persist();
    return { ok: false, pendingApproval: true, msg: '高风险操作需要第二名管理员审批', approval };
  }

  requestApproval(actor, actionType, target, summary) {
    this._must(actor, RBAC.PERMISSIONS.APPROVAL_REQUEST, { orgId: actorOrg(actor), type: 'approval', id: target });
    const approval = this.approvals.create({ actor, actionType, target, summary, orgId: actorOrg(actor) });
    this.audit.append({ action: 'approval.requested', actor, target: { type: 'approval', id: approval.approvalId }, metadata: { actionType, resource: target } });
    this.persist();
    return approval;
  }

  listApprovals(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.APPROVAL_READ, { orgId: actorOrg(actor), type: 'approval_queue' });
    return this.approvals.list({ ...filter, orgId: actorOrg(actor) });
  }

  approveApproval(actor, approvalId, note) {
    this._must(actor, RBAC.PERMISSIONS.APPROVAL_APPROVE, { orgId: actorOrg(actor), type: 'approval', id: approvalId });
    const current = this.approvals.get(approvalId);
    if (!current) { const error = new Error('审批不存在'); error.code = 'NOT_FOUND'; throw error; }
    if (!actor.global && current.orgId && current.orgId !== actorOrg(actor)) {
      const error = new Error('审批不属于当前组织'); error.code = 'FORBIDDEN'; throw error;
    }
    const row = this.approvals.approve({ actor, approvalId, note });
    this.audit.append({ action: 'approval.approved', actor, target: { type: 'approval', id: approvalId }, metadata: { actionType: row.actionType, resource: row.target } });
    this.persist();
    return row;
  }

  rejectApproval(actor, approvalId, note) {
    this._must(actor, RBAC.PERMISSIONS.APPROVAL_REJECT, { orgId: actorOrg(actor), type: 'approval', id: approvalId });
    const current = this.approvals.get(approvalId);
    if (!current) { const error = new Error('审批不存在'); error.code = 'NOT_FOUND'; throw error; }
    if (!actor.global && current.orgId && current.orgId !== actorOrg(actor)) {
      const error = new Error('审批不属于当前组织'); error.code = 'FORBIDDEN'; throw error;
    }
    const row = this.approvals.reject({ actor, approvalId, note });
    this.audit.append({ action: 'approval.rejected', actor, target: { type: 'approval', id: approvalId }, metadata: { actionType: row.actionType, resource: row.target } });
    this.persist();
    return row;
  }

  _auctionScope(actor, auctionId) {
    const row = RelationAuction.adminView(auctionId);
    if (!row) { const error = new Error('关系拍卖不存在'); error.code = 'NOT_FOUND'; throw error; }
    return row;
  }

  overview(actor, rooms = []) {
    this._must(actor, RBAC.PERMISSIONS.USER_READ_BASIC, {
      tenantId: actor.tenantId || '', orgId: actorOrg(actor), assignedTo: actor.adminId, type: 'overview',
    });
    const orgId = actorOrg(actor);
    const reportScope = { tenantId: actor.tenantId || '', orgId, assignedTo: actor.adminId, type: 'report' };
    const canReadReports = RBAC.hasPermission(actor, RBAC.PERMISSIONS.REPORT_READ, reportScope);
    let openReports = [];
    if (canReadReports) {
      const reports = Array.isArray(this.store.state.reports) ? this.store.state.reports : [];
      openReports = reports.filter((row) => row && (!row.status || ['open', 'escalated'].includes(row.status))
        && (actor.global || (row.orgId || orgId) === orgId)
        && (actor.global || !actor.roles.includes('customer_service') || !row.assignedTo || row.assignedTo === actor.adminId));
    }
    const ticketScope = { tenantId: actor.tenantId || '', orgId: actorOrg(actor), type: 'ticket_queue' };
    const ticketRows = RBAC.hasPermission(actor, RBAC.PERMISSIONS.SUPPORT_TICKET_READ, ticketScope)
      ? this.tickets.list(actor) : [];
    const caseStats = this.caseStats(actor);
    const outbox = this.store.state.platform && this.store.state.platform.eventOutbox || {};
    const outboxCounts = Object.values(outbox).reduce((result, row) => {
      const status = text(row && row.status, 32);
      if (status) result[status] = (result[status] || 0) + 1;
      return result;
    }, {});
    const canAuditOutbox = RBAC.hasPermission(actor, RBAC.PERMISSIONS.AUDIT_READ,
      { orgId: actorOrg(actor), type: 'event_outbox' });
    const canReadRooms = RBAC.hasPermission(actor, RBAC.PERMISSIONS.ROOM_READ,
      { id: 'live-rooms', orgId: orgId || 'kaimaila', type: 'room_queue' });
    const visibleRooms = canReadRooms ? this.listLiveRooms(actor, rooms) : [];
    const catalogScope = { tenantId: actor.tenantId || '', orgId: orgId || '', type: 'catalog' };
    const canReadCatalog = RBAC.hasPermission(actor, RBAC.PERMISSIONS.CATALOG_READ, catalogScope);
    const catalogSkus = canReadCatalog ? this.listCatalog(actor, catalogScope).skus : [];
    const canReadActivities = RBAC.hasPermission(actor, RBAC.PERMISSIONS.CAMPAIGN_READ,
      { orgId, type: 'activity' });
    const activityRows = canReadActivities ? this.listActivities(actor) : [];
    const canReadPromotions = RBAC.hasPermission(actor, RBAC.PERMISSIONS.PROMOTION_READ,
      { orgId, type: 'promotion' });
    const promotionRows = canReadPromotions ? this.listPromotions(actor) : [];
    const auctionScope = { tenantId: actor.tenantId || '', orgId, type: 'relation_auction' };
    const canReadAuctions = RBAC.hasPermission(actor, RBAC.PERMISSIONS.RELATION_AUCTION_READ, auctionScope)
      || RBAC.hasPermission(actor, RBAC.PERMISSIONS.RELATION_AUCTION_SETTLE, auctionScope);
    const auctionRows = canReadAuctions ? this.listRelationAuctions(actor, auctionScope) : [];
    const canReadAudit = RBAC.hasPermission(actor, RBAC.PERMISSIONS.AUDIT_READ,
      { orgId, type: 'audit' });
    return {
      rooms: visibleRooms.length,
      activeRooms: visibleRooms.filter((room) => room && room.playing).length,
      reports: openReports.length,
      highRiskReports: openReports.filter((row) => reportRisk(row) === 'high').length,
      supportOpen: ticketRows.filter((row) => !['RESOLVED', 'CLOSED'].includes(row.status)).length,
      supportUrgent: ticketRows.filter((row) => row.priority === 'URGENT' && !['RESOLVED', 'CLOSED'].includes(row.status)).length,
      openCases: caseStats.open,
      urgentCases: caseStats.urgent,
      breachedCases: caseStats.breached,
      casesDueSoon: caseStats.dueSoon,
      catalogDrafts: catalogSkus.filter((item) => item && item.status === 'DRAFT').length,
      catalogReview: catalogSkus.filter((item) => item && item.status === 'IN_REVIEW').length,
      catalogPublished: catalogSkus.filter((item) => item && item.status === 'PUBLISHED').length,
      activeActivities: activityRows.filter((item) => item && item.status === 'published').length,
      activePromotions: promotionRows.filter((item) => item && item.status === 'published' && this.promotions.isLive(item)).length,
      activeRelationAuctions: auctionRows.filter((item) => item && item.status === 'ACTIVE').length,
      pendingApprovals: RBAC.hasPermission(actor, RBAC.PERMISSIONS.APPROVAL_READ,
        { orgId: actorOrg(actor), type: 'approval_queue' })
        ? this.approvals.list({ status: Approval.STATUS.PENDING, orgId: actorOrg(actor) }).length : 0,
      privacyOpen: RBAC.hasPermission(actor, RBAC.PERMISSIONS.PRIVACY_REQUEST_READ,
        { tenantId: actor.tenantId || '', orgId: actorOrg(actor), type: 'privacy_queue' })
        ? Privacy.list(actor, this.store).filter((item) => ['PENDING', 'APPROVED'].includes(item.status)).length : 0,
      eventOutboxRetry: canAuditOutbox ? Number(outboxCounts.retry) || 0 : 0,
      eventOutboxUncertain: canAuditOutbox ? Number(outboxCounts.uncertain) || 0 : 0,
      auditEvents: canReadAudit ? this.audit.count() : 0,
    };
  }

  listTickets(actor, filter) {
    return this.tickets.list(actor, filter);
  }

  _syncCases() {
    return this.cases.sync({
      reports: Array.isArray(this.store.state.reports) ? this.store.state.reports.map((row, index) => ({
        ...row, reportId: row && row.reportId || 'legacy_' + index, risk: reportRisk(row),
      })) : [],
      tickets: this.tickets.rows,
      alerts: Security.listAlerts(1000),
      appeals: this.appeals.rows,
    });
  }

  _sweepCases() {
    const result = this.cases.sweep();
    if (result.breached) this.persist();
    return result;
  }

  listCases(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, { orgId: actorOrg(actor), assignedTo: actor.adminId, type: 'case_queue' });
    const synced = this._syncCases();
    if (synced.created) this.persist();
    this._sweepCases();
    return this.cases.list(actor, filter);
  }

  listCasePage(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, { orgId: actorOrg(actor), assignedTo: actor.adminId, type: 'case_queue' });
    const synced = this._syncCases();
    if (synced.created) this.persist();
    this._sweepCases();
    return this.cases.listPage(actor, filter);
  }

  caseStats(actor) {
    const scope = { orgId: actorOrg(actor), assignedTo: actor.adminId, type: 'case_queue' };
    if (!RBAC.hasPermission(actor, RBAC.PERMISSIONS.CASE_READ, scope)) {
      return { open: 0, urgent: 0, breached: 0, dueSoon: 0 };
    }
    const synced = this._syncCases();
    if (synced.created) this.persist();
    this._sweepCases();
    return this.cases.stats(actor);
  }

  claimCase(actor, caseId) {
    const result = this.cases.claim(actor, caseId);
    this.persist();
    return result;
  }

  updateCase(actor, caseId, patch) {
    const result = this.cases.update(actor, caseId, patch);
    this.persist();
    return result;
  }

  listCaseLinks(actor, caseId) {
    return this.cases.listLinks(actor, caseId);
  }

  addCaseLink(actor, caseId, input) {
    const result = this.cases.addLink(actor, caseId, input);
    this.persist();
    return result;
  }

  captureCaseEvidence(actor, caseId, input) {
    const result = this.cases.addEvidence(actor, caseId, input);
    this.persist();
    return result;
  }

  openAppeal(input) {
    const result = this.appeals.create(input);
    if (!result.duplicate && this.store && typeof this.store.notify === 'function') {
      this.store.notify(input.userId, 'appeal_created', {
        appealId: result.appealId, targetType: result.targetType, targetId: result.targetId,
        status: result.status, createdAt: result.createdAt,
      });
    }
    this.persist();
    return result;
  }

  listAppeals(actor, filter = {}) {
    return this.appeals.list(actor, filter, uid => PublicId.publicIdOf(this.store, uid));
  }

  claimAppeal(actor, appealId) {
    const row = this.appeals.claim(actor, appealId);
    this.persist();
    return this._appealPublic(row);
  }

  reviewAppeal(actor, appealId, decision, code, note) {
    const appeal = this.appeals.rows.find(item => item && item.appealId === text(appealId, 128));
    const priorReviewerIds = new Set();
    if (appeal && appeal.targetType === 'report') {
      const reports = Array.isArray(this.store.state.reports) ? this.store.state.reports : [];
      const sourceReport = reports.find(item => item && item.reportId === appeal.targetId);
      if (sourceReport && sourceReport.reviewedBy) priorReviewerIds.add(text(sourceReport.reviewedBy, 128));
    }
    if (appeal) {
      for (const caseRow of this.cases.rows) {
        for (const link of Array.isArray(caseRow && caseRow.links) ? caseRow.links : []) {
          if (!link || link.kind !== 'action') continue;
          const sameTarget = (link.targetType === appeal.targetType && link.targetId === appeal.targetId)
            || (link.refType === appeal.targetType && link.refId === appeal.targetId);
          if (sameTarget && link.createdBy) priorReviewerIds.add(text(link.createdBy, 128));
        }
      }
    }
    let row;
    try {
      row = this.appeals.review(actor, appealId, decision, code, note, {
        priorReviewerIds: [...priorReviewerIds],
      });
    } catch (error) {
      if (error && error.code === 'APPEAL_REVIEW_CONFLICT') this.persist();
      throw error;
    }
    if (this.store && typeof this.store.notify === 'function') {
      this.store.notify(row.userId, 'appeal_reviewed', {
        appealId: row.appealId, targetType: row.targetType, targetId: row.targetId,
        status: row.status, decisionCode: row.decisionCode, reviewedAt: row.reviewedAt,
      });
    }
    this.persist();
    return this._appealPublic(row);
  }

  _appealPublic(row) {
    return {
      appealId: row.appealId, tenantId: row.tenantId, orgId: row.orgId,
      userPublicId: PublicId.publicIdOf(this.store, row.userId),
      targetType: row.targetType, targetId: row.targetId, status: row.status,
      assignedTo: row.assignedTo, decisionCode: row.decisionCode,
      reviewerId: row.reviewerId, createdAt: row.createdAt, updatedAt: row.updatedAt,
      reviewedAt: row.reviewedAt, reason: row.reason,
    };
  }

  lookupUser(actor, publicId, ticketId = '') {
    const requested = PublicId.normalize(publicId);
    if (!requested) {
      const error = new Error('开麦号无效');
      error.code = 'INVALID_PUBLIC_ID';
      throw error;
    }
    const uid = PublicId.lookup(this.store, requested);
    if (!uid) {
      const error = new Error('没有找到这个用户');
      error.code = 'USER_NOT_FOUND';
      throw error;
    }
    const orgId = actorOrg(actor) || process.env.KM_ORG_ID || 'kaimaila';
    let visibleTicket = null;
    if (actor.roles.includes('customer_service')) {
      const wantedTicket = text(ticketId, 160);
      if (!wantedTicket) {
        const error = new Error('客服查询用户必须提供工单号');
        error.code = 'USER_CONTEXT_REQUIRED';
        throw error;
      }
      visibleTicket = this.tickets.list(actor).find(row => row.ticketId === wantedTicket && row.userId === uid);
      if (!visibleTicket) {
        const error = new Error('工单不属于当前客服可见范围，不能查询该用户');
        error.code = 'USER_SCOPE_FORBIDDEN';
        throw error;
      }
    }
    this._must(actor, RBAC.PERMISSIONS.USER_READ_BASIC, {
      tenantId: actor.tenantId || 'kaimaila',
      orgId,
      id: uid,
      assignedTo: visibleTicket ? (visibleTicket.assignedTo || actor.adminId) : actor.adminId,
      type: 'user',
    });

    const state = this.store.state || {};
    const user = state.users && state.users[uid] || {};
    const platform = state.platform && state.platform || {};
    const profile = platform.profiles && platform.profiles[uid] || {};
    const accounts = platform.accounts && platform.accounts || {};
    const account = Object.values(accounts).find(row => row && row.uid === uid) || null;
    const tickets = Array.isArray(this.tickets.rows) ? this.tickets.rows.filter(row => row && row.userId === uid) : [];
    const reports = Array.isArray(state.reports) ? state.reports.filter(row => row && (
      row.targetPublicId === requested || row.publicId === requested || row.target === uid || row.from === uid
    )) : [];
    const identityBindings = account && account.identityBindings && typeof account.identityBindings === 'object'
      ? Object.keys(account.identityBindings).filter(name => ['phone', 'wechat', 'qq'].includes(name))
      : [];
    const result = {
      publicId: requested,
      name: text(user.name || account && account.name || profile.name || '玩家', 16),
      avatar: text(user.avatar || profile.avatar || '', 512),
      status: account && account.disabled ? 'disabled' : 'active',
      profileComplete: !!(profile.gender && profile.birthDate),
      lastSeen: Number(user.lastSeen) || 0,
      accountCreatedAt: Number(account && account.createdAt) || 0,
      identityProviders: identityBindings,
      supportTicketCount: tickets.length,
      openSupportTicketCount: tickets.filter(row => !['RESOLVED', 'CLOSED'].includes(row.status)).length,
    };
    if (actor.global || actor.roles.some(role => ['content_moderator', 'room_moderator', 'privacy_operator'].includes(role))) {
      result.openReportCount = reports.filter(row => !row.status || ['open', 'escalated'].includes(row.status)).length;
    }
    this.audit.append({
      action: 'ops.user.lookup',
      actor,
      target: { type: 'user', id: requested },
      metadata: { ticketId: visibleTicket ? visibleTicket.ticketId : '', fields: Object.keys(result).sort() },
    });
    this.persist();
    return result;
  }

  claimTicket(actor, ticketId) {
    const result = this.tickets.claim(actor, ticketId);
    this.persist();
    return result;
  }

  updateTicket(actor, ticketId, patch) {
    const result = this.tickets.update(actor, ticketId, patch);
    this.persist();
    return result;
  }

  listPrivacyRequests(actor, filter) {
    return Privacy.list(actor, this.store, filter);
  }

  reviewPrivacyRequest(actor, requestId, decision, note) {
    const result = Privacy.review(actor, this.store, requestId, decision, note, this.audit);
    this.persist();
    return result;
  }

  executePrivacyRequest(actor, requestId) {
    const gate = this._approvalGate(actor, 'privacy.request.execute', text(requestId, 160), { requestId: text(requestId, 160) });
    if (gate) return gate;
    const result = Privacy.execute(actor, this.store, requestId, {
      audit: this.audit,
      anonymize: (row, now) => Account.anonymizeAccount(this.store, row, now),
    });
    this.persist();
    return result;
  }

  openTicket(input) {
    const result = this.tickets.create(input);
    this.persist();
    return result;
  }

  _reportPublicId(uid) {
    const raw = text(uid, 128);
    if (!raw) return '';
    const platform = this.store.state.platform || {};
    const byUid = platform.publicIds && platform.publicIds.byUid || {};
    const publicId = PublicId.normalize(byUid[raw]);
    if (!publicId) return '';
    return PublicId.lookup(this.store, publicId) === raw ? publicId : '';
  }

  _reportView(row, index, actor) {
    const reportId = text(row && row.reportId, 128) || 'legacy_' + index;
    const rawTarget = text(row && row.to, 256);
    let targetType = 'user', targetRef = '', targetPublicId = '';
    if (rawTarget.startsWith('moment:')) {
      targetType = 'moment';
      targetRef = text(rawTarget.slice(7), 128);
    } else if (rawTarget.startsWith('room:')) {
      targetType = 'room';
      targetRef = text(rawTarget.slice(5), 64);
    } else if (rawTarget.startsWith('bot_')) {
      targetType = 'bot';
    } else if (rawTarget === 'platform') {
      targetType = 'platform';
    } else {
      targetPublicId = this._reportPublicId(rawTarget);
    }

    const orgId = text(row && row.orgId, 128) || 'kaimaila';
    const roomId = text(row && row.roomId, 64) || (targetType === 'room' ? targetRef : '');
    const scope = { id: reportId, orgId, type: 'report' };
    const canWriteReport = RBAC.hasPermission(actor, RBAC.PERMISSIONS.REPORT_WRITE,
      { ...scope, assignedTo: text(actor && actor.adminId, 128) });
    const availableActions = canWriteReport ? ['none', 'manual_review'] : [];
    const canRequestApproval = !this._approvalRequired() || RBAC.hasPermission(actor,
      RBAC.PERMISSIONS.APPROVAL_REQUEST, { id: reportId, orgId, type: 'approval' });
    if (canWriteReport && canRequestApproval && targetType === 'moment' && targetRef
      && RBAC.hasPermission(actor, RBAC.PERMISSIONS.MODERATION_ACTION,
        { id: targetRef, orgId, type: 'content' })) {
      availableActions.push('remove_content', 'restore_content');
    }
    if (canWriteReport && canRequestApproval && targetType === 'room' && roomId
      && RBAC.hasPermission(actor, RBAC.PERMISSIONS.ROOM_MODERATE,
        { id: roomId, orgId, type: 'room' })) {
      availableActions.push('freeze_room');
    }
    if (this.userAction && canWriteReport && canRequestApproval && targetType === 'user' && targetPublicId
      && RBAC.hasPermission(actor, RBAC.PERMISSIONS.USER_MODERATE,
        { id: rawTarget, orgId, type: 'user' })) {
      availableActions.push('warn', 'mute', 'block');
    }

    const storedAction = text(row && row.action, 32).toLowerCase();
    const actionExecutedAt = Number(row && row.actionExecutedAt) || 0;
    const legacyUnenforced = ['warn', 'mute', 'block'].includes(storedAction) && !actionExecutedAt;
    const assignedTo = text(row && row.assignedTo, 128);
    const canClaimPermission = RBAC.hasPermission(actor, RBAC.PERMISSIONS.REPORT_CLAIM, scope);
    const openForWork = ['open', 'escalated'].includes(String(row && row.status || 'open').toLowerCase());
    const canTakeEscalated = openForWork && row && String(row.status || '').toLowerCase() === 'escalated'
      && RBAC.hasPermission(actor, RBAC.PERMISSIONS.MODERATION_ACTION,
        { id: reportId, orgId, type: 'content' });
    return {
      reportId,
      reporterPublicId: this._reportPublicId(row && row.from),
      targetType,
      targetPublicId,
      targetRef,
      roomId,
      categoryLabel: targetType === 'moment' ? '广场动态'
        : targetType === 'room' ? '语音房'
          : targetType === 'bot' ? 'AI账号'
            : targetType === 'platform' ? '平台' : '用户',
      reason: text(row && row.reason, 80),
      risk: reportRisk(row),
      status: text(row && row.status, 32) || 'open',
      decision: text(row && row.decision, 32),
      action: legacyUnenforced ? 'legacy_unenforced' : storedAction,
      legacyUnenforced,
      actionExecutedAt,
      durationMs: Math.max(0, Number(row && row.durationMs) || 0),
      actionExpiresAt: Number(row && row.actionExpiresAt) || 0,
      assigned: !!assignedTo,
      assignedToMe: !!assignedTo && assignedTo === text(actor && actor.adminId, 128),
      canClaim: !!openForWork && !!canClaimPermission && (!assignedTo || assignedTo === text(actor && actor.adminId, 128)
        || (!!canTakeEscalated && assignedTo !== text(actor && actor.adminId, 128))),
      canReview: !!openForWork && !!canWriteReport && (!!(actor && actor.global) || (!!assignedTo && assignedTo === text(actor && actor.adminId, 128))),
      availableActions,
      contextLabel: row && row.category === 'moment' ? '动态举报'
        : row && row.category === 'room' ? '房间举报'
          : row && row.category === 'user' ? '用户举报'
            : '用户提交',
      createdAt: Number(row && row.at) || 0,
      claimedAt: Number(row && row.claimedAt) || 0,
      reviewedAt: Number(row && row.reviewedAt) || 0,
    };
  }

  listReports(actor) {
    this._must(actor, RBAC.PERMISSIONS.REPORT_READ, {
      assignedTo: actor.adminId, orgId: actorOrg(actor), type: 'report',
    });
    const all = Array.isArray(this.store.state.reports) ? this.store.state.reports : [];
    const start = Math.max(0, all.length - 2000);
    const source = all.slice(start);
    const rows = source.map((row, index) => ({
      row, index: start + index,
      reportId: row && row.reportId ? row.reportId : 'legacy_' + (start + index),
      orgId: row && row.orgId || actorOrg(actor) || 'kaimaila',
    })).reverse();
    let visible = rows;
    if (!actor.global && actor.roles.includes('customer_service')) {
      visible = rows.filter(item => item.row && item.orgId === actorOrg(actor)
        && (!item.row.assignedTo || item.row.assignedTo === actor.adminId));
    } else if (!actor.global && !actor.roles.includes('super_admin')) {
      visible = rows.filter(item => item.row && item.orgId === actorOrg(actor));
    }
    return clone(visible.map(item => this._reportView(
      { ...item.row, reportId: item.reportId, orgId: item.orgId }, item.index, actor)));
  }

  reviewReport(actor, reportId, decision, action, note, durationMs = 0) {
    const rows = Array.isArray(this.store.state.reports) ? this.store.state.reports : [];
    const key = text(reportId, 128);
    let index = rows.findIndex(row => row && row.reportId === key);
    if (index < 0 && key.startsWith('legacy_')) {
      const legacyIndex = Number(key.slice('legacy_'.length));
      if (Number.isInteger(legacyIndex) && legacyIndex >= 0 && legacyIndex < rows.length) index = legacyIndex;
    }
    if (index < 0 || !rows[index]) throw new Error('举报记录不存在');
    const existing = rows[index];
    const reportOrg = existing.orgId || actorOrg(actor) || 'kaimaila';
    this._must(actor, RBAC.PERMISSIONS.REPORT_WRITE, {
      id: key, assignedTo: actor.adminId, orgId: reportOrg, type: 'report',
    });
    if (!actor.global && existing.assignedTo !== actor.adminId) {
      throw new Error(existing.assignedTo ? '举报已由其他工作人员领取' : '请先领取举报后再处理');
    }
    const nextDecision = text(decision, 32).toLowerCase();
    const nextAction = text(action || 'none', 32).toLowerCase();
    const noteText = text(note, 500);
    const target = text(existing.to, 256);
    const isMoment = target.startsWith('moment:');
    const isRoom = target.startsWith('room:');
    const roomId = isRoom ? text(target.slice(5), 64) : text(existing.roomId, 64);
    const allowedDecision = new Set(['confirmed', 'dismissed', 'escalated', 'resolved']);
    const allowedAction = new Set(['none', 'manual_review', 'remove_content', 'restore_content',
      'freeze_room', 'warn', 'mute', 'block']);
    let executedDurationMs = 0;
    let executedUntil = 0;
    if (!['open', 'escalated'].includes(String(existing.status || 'open').toLowerCase())) {
      throw new Error('举报已结案，请通过案件或申诉流程复核');
    }
    if (!allowedDecision.has(nextDecision)) throw new Error('举报处理结论无效');
    if (!allowedAction.has(nextAction)) throw new Error('举报处置动作无效');
    if (noteText.length < 4) throw new Error('请填写至少 4 个字的处理说明');
    if (nextAction === 'none' && nextDecision !== 'dismissed') {
      throw new Error('无执行动作只能用于驳回举报');
    }
    if (nextAction === 'manual_review' && nextDecision !== 'escalated') {
      throw new Error('转交复核时结论必须选择“升级审核”');
    }
    if (nextDecision === 'escalated' && nextAction !== 'manual_review') {
      throw new Error('升级审核必须转交内容审核');
    }
    if (nextAction === 'remove_content' && (!isMoment || !['confirmed', 'resolved'].includes(nextDecision))) {
      throw new Error('下架动态只能用于已确认的动态举报');
    }
    if (nextAction === 'restore_content' && (!isMoment || !['dismissed', 'resolved'].includes(nextDecision))) {
      throw new Error('恢复动态只能用于驳回或复核通过的动态举报');
    }
    if (nextAction === 'freeze_room' && (!isRoom || !['confirmed', 'resolved'].includes(nextDecision))) {
      throw new Error('冻结房间只能用于已确认的房间举报');
    }
    const isUser = !isMoment && !isRoom && !target.startsWith('bot_') && target !== 'platform';
    if (['warn', 'mute', 'block'].includes(nextAction)) {
      if (!isUser || !['confirmed', 'resolved'].includes(nextDecision)
          || !this._reportPublicId(target)) {
        throw new Error('用户处罚只能用于已确认且身份有效的用户举报');
      }
      this._must(actor, RBAC.PERMISSIONS.USER_MODERATE,
        { id: target, orgId: reportOrg, type: 'user' });
      if (!this.userAction) throw new Error('用户处置服务未连接');
      if (nextAction === 'block') {
        const gate = this._approvalGate(actor, 'report.user.block', key, {
          reportId: key, targetType: 'user', action: nextAction,
        }, true);
        if (gate) return gate;
      }
    }

    if (nextAction === 'remove_content' || nextAction === 'restore_content') {
      this._must(actor, RBAC.PERMISSIONS.MODERATION_ACTION, {
        id: target.slice('moment:'.length), orgId: reportOrg, type: 'content',
      });
      const gate = this._approvalGate(actor, 'report.' + nextAction, key, {
        reportId: key, targetType: 'moment', action: nextAction,
      });
      if (gate) return gate;
      if (!this.contentAction) throw new Error('内容处置服务未连接');
      const contentResult = this.contentAction({
        target, action: nextAction, actor, report: existing, note: noteText,
      });
      if (!contentResult || contentResult.ok === false) {
        throw new Error(contentResult && contentResult.msg || '内容处置失败');
      }
    } else if (nextAction === 'freeze_room') {
      this._must(actor, RBAC.PERMISSIONS.ROOM_MODERATE, {
        id: roomId, orgId: reportOrg, type: 'room',
      });
      const gate = this._approvalGate(actor, 'report.freeze_room', key, {
        reportId: key, targetType: 'room', roomId, action: nextAction,
      });
      if (gate) return gate;
      const roomResult = this.moderateRoom(actor, roomId, 'freeze', { reason: noteText });
      if (!roomResult || roomResult.ok === false) {
        throw new Error(roomResult && roomResult.msg || '房间冻结失败');
      }
    } else if (['warn', 'mute', 'block'].includes(nextAction)) {
      const result = this.userAction({ targetUid: target, action: nextAction,
        durationMs: Number(durationMs) || 0, actor, reportId: key, note: noteText });
      if (!result || result.ok === false) {
        throw new Error(result && result.msg || '用户处置失败');
      }
      executedDurationMs = Math.max(0, Number(result.durationMs) || 0);
      executedUntil = Math.max(0, Number(result.until) || 0);
    }

    const row = rows[index];
    row.reportId = row.reportId || key;
    row.status = nextDecision;
    row.decision = nextDecision;
    row.action = nextAction;
    row.actionExecutedAt = ['warn', 'mute', 'block'].includes(nextAction) ? Date.now() : 0;
    row.durationMs = ['mute', 'block'].includes(nextAction) ? executedDurationMs : 0;
    row.actionExpiresAt = ['mute', 'block'].includes(nextAction) ? executedUntil : 0;
    row.note = noteText;
    row.reviewedAt = Date.now();
    row.reviewedBy = text(actor.adminId, 128);
    this.audit.append({ action: 'report.reviewed', actor,
      target: { type: 'report', id: row.reportId },
      metadata: { decision: nextDecision, action: nextAction } });
    this.persist();
    return this._reportView(row, index, actor);
  }

  claimReport(actor, reportId) {
    const rows = Array.isArray(this.store.state.reports) ? this.store.state.reports : [];
    const key = text(reportId, 128);
    let index = rows.findIndex((item) => item && item.reportId === key);
    if (index < 0 && key.startsWith('legacy_')) {
      const legacyIndex = Number(key.slice('legacy_'.length));
      if (Number.isInteger(legacyIndex) && legacyIndex >= 0 && legacyIndex < rows.length) index = legacyIndex;
    }
    const row = index >= 0 ? rows[index] : null;
    if (!row) throw new Error('举报记录不存在');
    if (!['open', 'escalated'].includes(String(row.status || 'open').toLowerCase())) {
      throw new Error('举报已结案，不能再次领取');
    }
    this._must(actor, RBAC.PERMISSIONS.REPORT_CLAIM, {
      id: key, orgId: row.orgId || actorOrg(actor) || 'kaimaila', type: 'report',
    });
    const actorId = text(actor.adminId, 128);
    const priorAssignee = text(row.assignedTo, 128);
    const canTakeEscalated = String(row.status || '').toLowerCase() === 'escalated' && RBAC.hasPermission(actor,
      RBAC.PERMISSIONS.MODERATION_ACTION, {
        id: key, orgId: row.orgId || actorOrg(actor) || 'kaimaila', type: 'content',
      });
    if (priorAssignee && priorAssignee !== actorId && !actor.global && !canTakeEscalated) {
      throw new Error('该举报已被其他工作人员领取');
    }
    if (priorAssignee !== actorId) {
      row.assignedTo = actorId;
      row.claimedAt = Date.now();
    }
    this.audit.append({ action: 'report.claimed', actor,
      target: { type: 'report', id: key },
      metadata: { orgId: row.orgId || 'kaimaila', handoff: !!priorAssignee && priorAssignee !== actorId } });
    this.persist();
    return this._reportView(row, index, actor);
  }

  listLiveRooms(actor, rooms = []) {
    this._must(actor, RBAC.PERMISSIONS.ROOM_READ, {
      id: 'live-rooms', orgId: actorOrg(actor) || 'kaimaila', type: 'room_queue',
    });
    const rows = Array.isArray(rooms) ? rooms : [];
    if (actor.global) return clone(rows);
    return clone(rows.filter((row) => row && (row.orgId || actorOrg(actor) || 'kaimaila') === actorOrg(actor)));
  }

  moderateRoom(actor, roomId, action, payload = {}) {
    const id = text(roomId, 128);
    const nextAction = text(action, 32).toLowerCase();
    this._must(actor, RBAC.PERMISSIONS.ROOM_MODERATE, {
      id, orgId: actorOrg(actor) || 'kaimaila', type: 'room',
    });
    if (!this.roomAction) throw new Error('房间处置服务未连接');
    if (!['mute', 'unmute', 'kick', 'freeze', 'unfreeze'].includes(nextAction)) {
      throw new Error('房间处置动作无效');
    }
    const reason = text(payload.reason, 300);
    if (reason.length < 4) throw new Error('必须填写至少 4 个字的处置原因');
    const result = this.roomAction(id, nextAction, {
      targetId: text(payload.targetId, 128),
      durationMs: Number(payload.durationMs) || 0,
      reason,
      actorId: actor.adminId,
    });
    this.audit.append({ action: `room.${nextAction}`, actor,
      target: { type: 'room', id }, metadata: {
        targetId: text(payload.targetId, 128), reason,
        durationMs: Number(payload.durationMs) || 0,
      } });
    return clone(result);
  }

  listCatalog(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.CATALOG_READ, { tenantId: filter.tenantId || actor.tenantId || '', orgId: filter.orgId || '', type: 'catalog' });
    return { skus: this.catalog.listSkus(filter), releases: this.catalog.listReleases(filter) };
  }

  visibleCatalog(actor, subject = {}) {
    this._must(actor, RBAC.PERMISSIONS.CATALOG_READ, { tenantId: subject.tenantId || actor.tenantId || '', orgId: subject.orgId || '', type: 'catalog' });
    return this.catalog.visibleSkus({ subject });
  }

  createSku(actor, input) {
    const result = this.catalog.createSku({ ...object(input), actor });
    this.persist();
    return result;
  }

  updateSku(actor, skuId, patch) {
    const result = this.catalog.updateSku({ actor, skuId, patch });
    this.persist();
    return result;
  }

  submitSku(actor, skuId) {
    const result = this.catalog.submitReview({ actor, skuId });
    this.persist();
    return result;
  }

  reviewSku(actor, skuId, decision, reason) {
    const result = this.catalog.reviewSku({ actor, skuId, decision, reason });
    this.persist();
    return result;
  }

  createRelease(actor, input) {
    const result = this.catalog.createRelease({ ...object(input), actor });
    this.persist();
    return result;
  }

  publishRelease(actor, releaseId) {
    const gate = this._approvalGate(actor, 'catalog.release.publish', text(releaseId, 160), { releaseId: text(releaseId, 160) });
    if (gate) return gate;
    const result = this.catalog.publishRelease({ actor, releaseId });
    this.persist();
    return result;
  }

  offlineSku(actor, skuId, reason) {
    const gate = this._approvalGate(actor, 'catalog.sku.offline', text(skuId, 160), { skuId: text(skuId, 160), reason: text(reason, 300) });
    if (gate) return gate;
    const result = this.catalog.offlineSku({ actor, skuId, reason });
    this.persist();
    return result;
  }

  publishActivity(actor, definition) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_PUBLISH, { orgId: definition && definition.orgId || actorOrg(actor), type: 'activity' });
    const result = this.activity.publish({
      ...object(definition),
      tenantId: definition && definition.tenantId || actor.tenantId || '',
      orgId: definition && definition.orgId || actorOrg(actor),
    });
    if (!result.ok) return result;
    this.audit.append({ action: 'campaign.published', actor, target: { type: 'activity', id: result.activity.id }, metadata: { version: result.activity.version } });
    this.persist();
    return result;
  }

  listActivities(actor) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_READ, { orgId: actorOrg(actor), type: 'activity' });
    return this.activity.list({ tenantId: actor.tenantId || '', orgId: actorOrg(actor) });
  }

  listRelationAuctions(actor, filter = {}) {
    const scope = {
      tenantId: filter.tenantId || actor.tenantId || '', orgId: filter.orgId || actorOrg(actor), type: 'relation_auction',
    };
    // 财务需要读取结算目标和状态，但不应获得关系草稿的发布/编辑权限。
    if (!RBAC.hasPermission(actor, RBAC.PERMISSIONS.RELATION_AUCTION_READ, scope)) {
      this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_SETTLE, scope);
    }
    const rows = RelationAuction.adminList(actor, filter);
    if (actor && (actor.global || (Array.isArray(actor.roles) && actor.roles.includes('super_admin')))) return rows;
    return rows.filter((row) => (!row.tenantId || row.tenantId === (actor.tenantId || ''))
      && (!row.orgId || !actorOrg(actor) || row.orgId === actorOrg(actor)));
  }

  createRelationAuction(actor, input) {
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_WRITE, {
      tenantId: input && input.tenantId || actor.tenantId || '', orgId: input && input.orgId || actorOrg(actor), type: 'relation_auction',
    });
    const result = RelationAuction.createDraft({ ...object(input), tenantId: input && input.tenantId || actor.tenantId || '', orgId: input && input.orgId || actorOrg(actor) }, actor);
    if (result.ok) this.audit.append({ action: 'relation.auction.created', actor, target: { type: 'relation_auction', id: result.auction.auctionId }, metadata: { relationType: result.auction.relationType } });
    this.persist();
    return result;
  }

  publishRelationAuction(actor, auctionId) {
    const scope = this._auctionScope(actor, auctionId);
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_PUBLISH, scope);
    const result = RelationAuction.publish(auctionId, actor);
    if (result.ok) this.audit.append({ action: 'relation.auction.published', actor, target: { type: 'relation_auction', id: auctionId } });
    this.persist();
    return result;
  }

  cancelRelationAuction(actor, auctionId) {
    const scope = this._auctionScope(actor, auctionId);
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_WRITE, scope);
    const result = RelationAuction.cancel(auctionId, actor);
    if (result.ok) this.audit.append({ action: 'relation.auction.cancelled', actor, target: { type: 'relation_auction', id: auctionId } });
    this.persist();
    return result;
  }

  async cancelRelationAuctionAsync(actor, auctionId) {
    const scope = this._auctionScope(actor, auctionId);
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_WRITE, scope);
    const result = await RelationAuction.cancelAsync(auctionId, actor);
    if (result.ok) this.audit.append({ action: 'relation.auction.cancelled', actor, target: { type: 'relation_auction', id: auctionId } });
    this.persist();
    return result;
  }

  settleRelationAuction(actor, auctionId) {
    const scope = this._auctionScope(actor, auctionId);
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_SETTLE, scope);
    const result = RelationAuction.settle(auctionId);
    if (result.ok) this.audit.append({ action: 'relation.auction.settled', actor, target: { type: 'relation_auction', id: auctionId } });
    this.persist();
    return result;
  }

  async settleRelationAuctionAsync(actor, auctionId) {
    const scope = this._auctionScope(actor, auctionId);
    this._must(actor, RBAC.PERMISSIONS.RELATION_AUCTION_SETTLE, scope);
    const result = await RelationAuction.settleAsync(auctionId);
    if (result.ok) this.audit.append({ action: 'relation.auction.settled', actor, target: { type: 'relation_auction', id: auctionId } });
    this.persist();
    return result;
  }

  _activityForActor(actor, activityId) {
    const snapshot = this.activity.snapshot('', activityId);
    const activity = snapshot && snapshot.activity;
    if (!activity) return null;
    if (actor && (actor.global || (Array.isArray(actor.roles) && actor.roles.includes('super_admin')))) return activity;
    if (activity.tenantId && activity.tenantId !== (actor.tenantId || '')) {
      const error = new Error('活动不属于当前租户'); error.code = 'FORBIDDEN'; throw error;
    }
    if (activity.orgId && activity.orgId !== actorOrg(actor)) {
      const error = new Error('活动不属于当前组织'); error.code = 'FORBIDDEN'; throw error;
    }
    return activity;
  }

  activitySnapshot(actor, uid, activityId) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_READ, { orgId: actorOrg(actor), type: 'activity' });
    this._activityForActor(actor, activityId);
    return this.activity.snapshot(uid, activityId);
  }

  activityProgress(actor, uid, activityId, taskId, delta) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_WRITE, { orgId: actorOrg(actor), type: 'activity' });
    this._activityForActor(actor, activityId);
    const result = this.activity.progress(uid, activityId, taskId, delta);
    if (result.ok) this.persist();
    return result;
  }

  activityClaim(actor, uid, activityId, taskId, requestId) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_WRITE, { orgId: actorOrg(actor), type: 'activity' });
    this._activityForActor(actor, activityId);
    const result = this.activity.claim(uid, activityId, taskId, Date.now(), requestId);
    if (result.ok) this.persist();
    return result;
  }

  activityDraw(actor, uid, activityId, requestId) {
    this._must(actor, RBAC.PERMISSIONS.CAMPAIGN_WRITE, { orgId: actorOrg(actor), type: 'activity' });
    this._activityForActor(actor, activityId);
    const result = this.activity.draw(uid, activityId, Date.now(), requestId);
    if (result.ok) this.persist();
    return result;
  }

  publishPromotion(actor, definition) {
    this._must(actor, RBAC.PERMISSIONS.PROMOTION_PUBLISH, {
      orgId: definition && definition.orgId || actorOrg(actor), type: 'promotion',
    });
    const result = this.promotions.publish({
      ...object(definition),
      tenantId: definition && definition.tenantId || actor.tenantId || '',
      orgId: definition && definition.orgId || actorOrg(actor),
    });
    if (!result.ok) return result;
    this.audit.append({ action: 'promotion.published', actor,
      target: { type: 'promotion', id: result.promotion.id },
      metadata: { version: result.promotion.version, actionType: result.promotion.actionType } });
    this.persist();
    return result;
  }

  listPromotions(actor) {
    this._must(actor, RBAC.PERMISSIONS.PROMOTION_READ, { orgId: actorOrg(actor), type: 'promotion' });
    return this.promotions.list({ tenantId: actor.tenantId || '', orgId: actorOrg(actor) });
  }

  archivePromotion(actor, promotionId) {
    const row = this.promotions.get(promotionId);
    if (!row) { const error = new Error('推广不存在'); error.code = 'NOT_FOUND'; throw error; }
    this._must(actor, RBAC.PERMISSIONS.PROMOTION_WRITE, {
      tenantId: row.tenantId || actor.tenantId || '', orgId: row.orgId || actorOrg(actor), type: 'promotion',
    });
    const result = this.promotions.archive(promotionId);
    if (result.ok) this.audit.append({ action: 'promotion.archived', actor,
      target: { type: 'promotion', id: promotionId } });
    this.persist();
    return result;
  }

  publicPromotions(uid, options = {}) {
    return this.promotions.home(uid, options);
  }

  recordPromotionEvent(uid, promotionId, event, context = {}) {
    const result = this.promotions.track(uid, promotionId, event, Date.now(), context);
    if (result.ok && !result.duplicate) this.persist();
    return result;
  }

  setCommissionPlan(actor, agentId, plan) {
    this._must(actor, RBAC.PERMISSIONS.FINANCE_COMMISSION_APPROVE, { orgId: actorOrg(actor), type: 'commission' });
    const result = this.commission.setPlan(agentId, plan);
    this.audit.append({ action: 'sales.commission.plan_set', actor, target: { type: 'sales_agent', id: agentId },
      metadata: { rateBps: result.rateBps, holdMs: result.holdMs, enabled: result.enabled !== false } });
    this.persist();
    return result;
  }

  resolveCommissionUser(value) {
    const raw = text(value, 128);
    if (!raw) return '';
    const fromPublicId = PublicId.lookup(this.store, raw);
    if (fromPublicId) return fromPublicId;
    const state = this.store.state || {};
    const profiles = state.platform && state.platform.profiles;
    const accounts = state.platform && state.platform.accounts;
    const known = (state.users && state.users[raw]) || (profiles && profiles[raw])
      || (accounts && Object.values(accounts).some((row) => row && String(row.uid || '') === raw));
    return known ? raw : '';
  }

  publicCommissionUser(value) {
    const raw = text(value, 128);
    if (!raw) return '';
    if (PublicId.lookup(this.store, raw)) return PublicId.normalize(raw);
    const state = this.store.state || {};
    const profiles = state.platform && state.platform.profiles;
    const accounts = state.platform && state.platform.accounts;
    const known = (state.users && state.users[raw]) || (profiles && profiles[raw])
      || (accounts && Object.values(accounts).some((row) => row && String(row.uid || '') === raw));
    return known ? PublicId.publicIdOf(this.store, raw) : '';
  }

  bindSales(actor, agentId, userId, code) {
    this._must(actor, RBAC.PERMISSIONS.SALES_READ, { ownerId: actor.adminId, type: 'commission' });
    const resolvedUserId = this.resolveCommissionUser(userId);
    const result = resolvedUserId
      ? this.commission.bind(agentId, resolvedUserId, code)
      : { ok: false, err: '用户不存在，请填写有效开麦号' };
    this.audit.append({ action: 'sales.attribution.bind', actor,
      target: { type: 'user', id: this.publicCommissionUser(resolvedUserId) || text(userId, 128) },
      result: result.ok ? 'success' : 'rejected',
      metadata: { agentId: text(agentId, 128), hasCode: !!text(code, 64), reason: result.ok ? '' : text(result.err, 128) } });
    if (result.ok) this.persist();
    return result;
  }

  recordOrder(actor, orderId, userId, gross) {
    this._must(actor, RBAC.PERMISSIONS.FINANCE_RECONCILE, { orgId: actorOrg(actor), type: 'order' });
    const resolvedUserId = this.resolveCommissionUser(userId);
    const result = resolvedUserId
      ? this.commission.order(orderId, resolvedUserId, gross)
      : { ok: false, err: '用户不存在，请填写有效开麦号' };
    this.audit.append({ action: 'sales.commission.order_record', actor,
      target: { type: 'order', id: text(orderId, 160) },
      result: result.ok ? 'success' : 'rejected',
      metadata: { publicId: this.publicCommissionUser(resolvedUserId) || text(userId, 128), reason: result.ok ? '' : text(result.err, 128) } });
    if (result.ok) this.persist();
    return result;
  }

  voidOrder(actor, orderId, reason) {
    this._must(actor, RBAC.PERMISSIONS.FINANCE_RECONCILE, { orgId: actorOrg(actor), type: 'order' });
    const result = this.commission.voidOrder(orderId, reason);
    this.audit.append({ action: 'sales.commission.order_void', actor,
      target: { type: 'order', id: text(orderId, 160) },
      result: result.ok ? 'success' : 'rejected',
      metadata: { reason: text(reason || (result.entry && result.entry.voidReason), 128) } });
    if (result.ok) this.persist();
    return result;
  }

  releaseCommission(actor, entryId) {
    const gate = this._approvalGate(actor, 'sales.commission.release', text(entryId, 160), { entryId: text(entryId, 160) });
    if (gate) return gate;
    this._must(actor, RBAC.PERMISSIONS.FINANCE_COMMISSION_APPROVE, { orgId: actorOrg(actor), type: 'commission' });
    const result = this.commission.release(entryId);
    this.audit.append({ action: 'sales.commission.release', actor,
      target: { type: 'commission_entry', id: text(entryId, 160) },
      result: result.ok ? 'success' : 'rejected',
      metadata: { reason: result.ok ? '' : text(result.err, 128) } });
    if (result.ok) this.persist();
    return result;
  }

  commissionSummary(actor, agentId) {
    this._must(actor, RBAC.PERMISSIONS.SALES_COMMISSION_READ, { ownerId: agentId, type: 'commission' });
    return this.commission.summary(agentId);
  }

  walletLedger(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.FINANCE_READ, { orgId: actorOrg(actor), type: 'wallet_ledger' });
    const persistence = require('./persistence');
    const requestedPublicId = text(filter.publicId, 128);
    const uid = requestedPublicId ? PublicId.lookup(this.store, requestedPublicId) : '';
    const rows = persistence.listWalletLedger({ uid, limit: filter.limit });
    return {
      publicId: requestedPublicId || '',
      rows: rows.map(row => ({
        ledgerId: text(row.ledgerId, 128),
        publicId: PublicId.publicIdOf(this.store, row.uid) || '',
        counterpartPublicId: row.counterpartUid
          ? (PublicId.publicIdOf(this.store, row.counterpartUid) || '') : '',
        bucket: text(row.bucket, 48),
        delta: Number(row.delta) || 0,
        kind: text(row.kind, 64),
        // reference 可能包含内部 uid / 客户端幂等键，后台只返回类型，
        // 财务如需定位原单走受控订单/审计接口，不把凭证扩散到页面。
        referenceType: text(row.reference, 192).split(':')[0] || 'unknown',
        meta: row.meta && typeof row.meta === 'object' ? clone(row.meta) : {},
        at: Number(row.at) || 0,
      })),
    };
  }

  walletAudit(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.FINANCE_RECONCILE, { orgId: actorOrg(actor), type: 'wallet_audit' });
    const LedgerAudit = require('./ledger_audit');
    const result = LedgerAudit.audit(this.store, {
      publicId: text(filter.publicId, 128),
      limit: filter.limit,
    });
    if (result.criticalCount > 0) {
      Security.record('wallet_ledger_inconsistent', 'critical', null, {
        subject: 'wallet_ledger_audit', count: result.criticalCount,
      });
    }
    this.audit.append({ action: 'finance.wallet_ledger_audit', actor,
      target: { type: 'wallet_ledger', id: result.requestedPublicId || 'all' },
      result: result.ok && result.coverageComplete ? 'success' : 'warning',
      metadata: {
        ok: result.ok, coverageComplete: result.coverageComplete,
        unbaselinedWallets: result.unbaselinedWallets,
        legacyUnverifiedCount: result.legacyUnverifiedCount,
        scannedWallets: result.scannedWallets,
        scannedEntries: result.scannedEntries, issueCount: result.issueCount,
        criticalCount: result.criticalCount,
      } });
    this.persist();
    return result;
  }

  eventOutbox(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.AUDIT_READ, { orgId: actorOrg(actor), type: 'event_outbox' });
    const Outbox = require('./event_outbox');
    const rows = Outbox.list({ status: text(filter.status, 32), limit: filter.limit }, this.store);
    const counts = {};
    for (const row of Object.values(this.store.state.platform && this.store.state.platform.eventOutbox || {})) {
      const status = text(row && row.status, 32) || 'unknown';
      counts[status] = (counts[status] || 0) + 1;
    }
    this.audit.append({ action: 'audit.event_outbox_query', actor,
      target: { type: 'event_outbox', id: text(filter.status, 32) || 'all' },
      result: 'success', metadata: { status: text(filter.status, 32), rowCount: rows.length, counts } });
    this.persist();
    return { counts, rows };
  }

  auditQuery(actor, filter) {
    this._must(actor, RBAC.PERMISSIONS.AUDIT_READ, { orgId: actorOrg(actor), type: 'audit' });
    return this.audit.query(filter);
  }

  securityAlerts(actor, limit) {
    this._must(actor, RBAC.PERMISSIONS.AUDIT_READ, { orgId: actorOrg(actor), type: 'security_alert' });
    const acks = this.state.securityAlertAcks || {};
    const alerts = Security.listAlerts(limit).map(row => {
      const ack = acks[row.id];
      const delivery = Security.deliveryStatus(row.id);
      const deliveryLabel = delivery.status === 'delivered' ? '已送达'
        : delivery.status === 'unknown' ? '历史状态未知'
          : delivery.lastError === 'webhook_not_configured' ? '仅本机留存'
            : ['invalid_endpoint', 'https_required'].includes(delivery.lastError) ? '通道配置错误'
              : '重试中';
      return { ...securityAlertView(row),
        deliveryLabel,
        deliveryAttempts: delivery.attempt,
        acknowledged: !!ack,
        acknowledgedAt: ack ? Number(ack.at) || 0 : 0,
        acknowledgedBy: ack ? text(ack.adminId, 128) : '',
      };
    });
    return { alerts, events: Security.recentEvents(limit).map(securityEventView) };
  }

  acknowledgeSecurityAlert(actor, alertId, note = '') {
    this._must(actor, RBAC.PERMISSIONS.SECURITY_ALERT_ACK,
      { orgId: actorOrg(actor), type: 'security_alert', id: text(alertId, 128) });
    const id = text(alertId, 128);
    const alert = Security.listAlerts(1000).find(row => row && row.id === id);
    if (!alert) throw Object.assign(new Error('安全告警不存在或已超出可确认范围'), { code: 'SECURITY_ALERT_NOT_FOUND' });
    const acks = this.state.securityAlertAcks;
    if (acks[id]) {
      return { ...securityAlertView(alert), acknowledged: true, acknowledgedAt: Number(acks[id].at) || 0,
        acknowledgedBy: text(acks[id].adminId, 128), duplicate: true };
    }
    const at = Date.now();
    acks[id] = { alertId: id, at, adminId: text(actor.adminId, 128), note: text(note, 240) };
    const ids = Object.keys(acks);
    if (ids.length > 2000) ids.slice(0, ids.length - 2000).forEach(key => delete acks[key]);
    this.audit.append({ action: 'security.alert_acknowledged', actor,
      target: { type: 'security_alert', id },
      metadata: { level: text(alert.level, 24), type: text(alert.type, 80), note: text(note, 240) } });
    this.persist();
    return { ...securityAlertView(alert), acknowledged: true, acknowledgedAt: at,
      acknowledgedBy: text(actor.adminId, 128), duplicate: false };
  }
}

module.exports = { OpsCenter, ensureState };
