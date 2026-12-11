/*
 * 统一安全案件：把举报、客服工单和安全告警接成一条可追踪的处置链。
 *
 * 案件只保存来源引用、风险摘要和工作人员处置事件，不复制动态正文、私聊
 * 原文、语音或支付凭证。原始业务仍由 reports/supportTickets/security_log 各自
 * 保留；这里提供跨部门领取、升级、解决和复核所需的最小协调层。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');

const STATUS = Object.freeze({
  OPEN: 'OPEN', IN_PROGRESS: 'IN_PROGRESS', ESCALATED: 'ESCALATED',
  RESOLVED: 'RESOLVED', CLOSED: 'CLOSED',
});
const PRIORITY = Object.freeze({ LOW: 'LOW', NORMAL: 'NORMAL', HIGH: 'HIGH', URGENT: 'URGENT' });
const SLA_STATE = Object.freeze({ ON_TRACK: 'ON_TRACK', DUE_SOON: 'DUE_SOON', BREACHED: 'BREACHED', RESOLVED: 'RESOLVED', UNKNOWN: 'UNKNOWN' });
const SOURCES = new Set(['report', 'ticket', 'security_alert', 'appeal']);
const LINK_KINDS = new Set(['evidence', 'action', 'appeal', 'review']);
const LINK_STATUSES = new Set(['ATTACHED', 'REQUESTED', 'EXECUTED', 'FAILED', 'OPEN', 'PENDING', 'APPROVED', 'REJECTED']);
const LINK_REF_TYPES = new Set(['report', 'ticket', 'security_alert', 'content', 'user', 'room', 'audit', 'appeal', 'review']);
const MODERATION_ACTIONS = new Set(['WARN', 'MUTE', 'BLOCK', 'REMOVE_CONTENT', 'RESTORE_CONTENT']);
const ACTION_CODES = new Set([...MODERATION_ACTIONS, 'MANUAL_REVIEW', 'ESCALATE', 'REQUEST_REVIEW']);
const EVIDENCE_CONTENT_TYPES = new Set(['image', 'video', 'audio', 'text', 'metadata', 'other']);
const EVIDENCE_DEFAULT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const SLA_MS = Object.freeze({
  [PRIORITY.LOW]: 24 * 60 * 60 * 1000,
  [PRIORITY.NORMAL]: 4 * 60 * 60 * 1000,
  [PRIORITY.HIGH]: 60 * 60 * 1000,
  [PRIORITY.URGENT]: 15 * 60 * 1000,
});

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function enumValue(value, values, fallback) {
  const next = text(value, 32).toUpperCase();
  return Object.values(values).includes(next) ? next : fallback;
}

function caseId(sourceType, sourceId) {
  const digest = crypto.createHash('sha256')
    .update(String(sourceType) + '\u0000' + String(sourceId), 'utf8')
    .digest('hex').slice(0, 24);
  return 'case_' + digest;
}

function linkId(caseIdValue, input) {
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([caseIdValue, input.kind, input.refType, input.refId,
      input.actionCode || '', input.status || '']), 'utf8')
    .digest('hex').slice(0, 24);
  return 'case_link_' + digest;
}

function riskPriority(risk) {
  return risk === 'high' ? PRIORITY.URGENT : risk === 'medium' ? PRIORITY.HIGH : PRIORITY.NORMAL;
}

function slaWindow(priority) { return SLA_MS[priority] || SLA_MS[PRIORITY.NORMAL]; }

function slaState(row, now = Date.now()) {
  if (row.status === STATUS.RESOLVED || row.status === STATUS.CLOSED) return SLA_STATE.RESOLVED;
  const dueAt = Number(row.slaDueAt) || 0;
  if (!dueAt) return SLA_STATE.UNKNOWN;
  if (now >= dueAt) return SLA_STATE.BREACHED;
  const window = slaWindow(row.priority);
  return dueAt - now <= window * 0.25 ? SLA_STATE.DUE_SOON : SLA_STATE.ON_TRACK;
}

function encodeCaseCursor(row) {
  return Buffer.from(JSON.stringify({ createdAt: Number(row.createdAt) || 0, caseId: row.caseId }), 'utf8')
    .toString('base64url');
}

function decodeCaseCursor(value) {
  const cursor = text(value, 512);
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!parsed || !Number.isSafeInteger(parsed.createdAt) || parsed.createdAt < 0
      || !/^case_[a-f0-9]{24}$/.test(String(parsed.caseId || ''))) throw new Error('invalid');
    return { createdAt: parsed.createdAt, caseId: parsed.caseId };
  } catch (_) {
    throw Object.assign(new Error('案件分页游标无效，请刷新后重试'), { code: 'CASE_CURSOR_INVALID' });
  }
}

function ensureState(state) {
  if (!state.platform || typeof state.platform !== 'object') state.platform = {};
  if (!state.platform.ops || typeof state.platform.ops !== 'object') state.platform.ops = {};
  if (!Array.isArray(state.platform.ops.cases)) state.platform.ops.cases = [];
  return state.platform.ops.cases;
}

function orgOf(actor) {
  return text(actor && (actor.orgId || actor.orgIds && actor.orgIds[0]), 128) || 'kaimaila';
}

function canSee(actor, row) {
  if (actor.global) return true;
  if (row.orgId && row.orgId !== orgOf(actor)) return false;
  if (row.sourceType === 'security_alert'
    && !actor.roles.some(role => ['auditor', 'content_moderator'].includes(role))) return false;
  if (actor.roles.includes('customer_service') || actor.roles.includes('room_moderator')) {
    return !row.assignedTo || row.assignedTo === actor.adminId;
  }
  return true;
}

function resource(row) {
  return { id: row.caseId, orgId: row.orgId, assignedTo: row.assignedTo, type: 'case' };
}

function eventRow(action, actor, note, at) {
  return {
    action: text(action, 48), actorId: text(actor && actor.adminId, 128),
    note: text(note, 500), at: Number(at) || Date.now(),
  };
}

function normalizedLinkInput(input = {}) {
  const kind = text(input.kind, 24).toLowerCase();
  const refType = text(input.refType, 32).toLowerCase();
  const refId = text(input.refId, 192);
  const actionCode = text(input.actionCode, 48).toUpperCase();
  const status = text(input.status, 32).toUpperCase();
  if (!LINK_KINDS.has(kind)) throw Object.assign(new Error('案件关联类型无效'), { code: 'CASE_LINK_KIND_INVALID' });
  if (!LINK_REF_TYPES.has(refType) || !/^[A-Za-z0-9:_-]{1,192}$/.test(refId)) {
    throw Object.assign(new Error('案件关联只能引用受控记录编号'), { code: 'CASE_LINK_REFERENCE_INVALID' });
  }
  if (!LINK_STATUSES.has(status)) throw Object.assign(new Error('案件关联状态无效'), { code: 'CASE_LINK_STATUS_INVALID' });
  if (kind === 'action' && (!actionCode || !ACTION_CODES.has(actionCode))) {
    throw Object.assign(new Error('处置关联必须带动作码'), { code: 'CASE_LINK_ACTION_REQUIRED' });
  }
  if (kind !== 'action' && actionCode) {
    throw Object.assign(new Error('非处置关联不能带动作码'), { code: 'CASE_LINK_ACTION_INVALID' });
  }
  const targetType = text(input.targetType, 32).toLowerCase();
  const targetId = text(input.targetId, 192);
  const evidenceDigest = text(input.evidenceDigest || input.digest, 64).toLowerCase();
  const capturedAt = Number(input.capturedAt) || 0;
  const retentionUntil = Number(input.retentionUntil) || 0;
  const contentType = text(input.contentType, 32).toLowerCase();
  const hasEvidenceFields = Boolean(evidenceDigest || capturedAt || retentionUntil || contentType
    || Object.prototype.hasOwnProperty.call(input, 'legalHold'));
  if (kind !== 'evidence' && hasEvidenceFields) {
    throw Object.assign(new Error('只有证据关联可以带证据清单字段'), { code: 'CASE_LINK_EVIDENCE_FIELDS_INVALID' });
  }
  if (kind === 'evidence' && evidenceDigest && !/^[a-f0-9]{64}$/.test(evidenceDigest)) {
    throw Object.assign(new Error('证据清单必须提供 64 位 SHA-256 摘要'), { code: 'CASE_EVIDENCE_DIGEST_INVALID' });
  }
  if (kind === 'evidence' && contentType && !EVIDENCE_CONTENT_TYPES.has(contentType)) {
    throw Object.assign(new Error('证据内容类型无效'), { code: 'CASE_EVIDENCE_CONTENT_TYPE_INVALID' });
  }
  if (kind === 'evidence' && (capturedAt < 0 || retentionUntil < 0 ||
    (retentionUntil && capturedAt && retentionUntil < capturedAt))) {
    throw Object.assign(new Error('证据留存时间无效'), { code: 'CASE_EVIDENCE_RETENTION_INVALID' });
  }
  if (targetType && !/^[a-z0-9_:-]{1,32}$/.test(targetType)) {
    throw Object.assign(new Error('处置目标类型无效'), { code: 'CASE_LINK_TARGET_INVALID' });
  }
  if (targetId && !/^[A-Za-z0-9:_-]{1,192}$/.test(targetId)) {
    throw Object.assign(new Error('处置目标只能引用受控记录编号'), { code: 'CASE_LINK_TARGET_INVALID' });
  }
  const output = {
    kind, refType, refId, actionCode,
    targetType, targetId,
    status, note: text(input.note, 240),
  };
  if (kind === 'evidence' && hasEvidenceFields) {
    output.evidenceDigest = evidenceDigest;
    output.capturedAt = capturedAt;
    output.retentionUntil = retentionUntil;
    output.contentType = contentType || 'other';
    output.legalHold = input.legalHold === true;
  }
  return output;
}

class CaseManager {
  constructor(options = {}) {
    this.rows = ensureState(options.state || {});
    this.audit = options.audit && typeof options.audit.append === 'function' ? options.audit : null;
    this.clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
    this.onSlaBreach = typeof options.onSlaBreach === 'function' ? options.onSlaBreach : null;
  }

  _must(actor, permission, row) { return RBAC.assertPermission(actor, permission, resource(row)); }

  _audit(action, actor, row, metadata = {}) {
    if (!this.audit) return;
    this.audit.append({ action, actor, target: { type: 'case', id: row.caseId }, metadata });
  }

  _find(id) { return this.rows.find(row => row && row.caseId === text(id, 128)) || null; }

  _upsert(source, now) {
    if (!source || !SOURCES.has(source.sourceType) || !text(source.sourceId, 192)) return false;
    const id = caseId(source.sourceType, source.sourceId);
    let row = this._find(id);
    const risk = text(source.risk, 16).toLowerCase() || 'normal';
    if (!row) {
      const createdAt = Number(source.createdAt) || now;
      const priority = enumValue(source.priority, PRIORITY, riskPriority(risk));
      row = {
        caseId: id, sourceType: source.sourceType, sourceId: text(source.sourceId, 192),
        orgId: text(source.orgId, 128) || 'kaimaila',
        title: text(source.title, 160) || '安全案件', risk,
        priority,
        status: STATUS.OPEN, sourceStatus: text(source.sourceStatus, 32),
        assignedTo: '', escalatedTo: '', resolutionCode: '',
        createdAt, updatedAt: now,
        resolvedAt: 0, closedAt: 0, firstResponseAt: 0, slaBreachedAt: 0,
        slaDueAt: createdAt + slaWindow(priority),
        links: [], events: [eventRow('created', { adminId: 'system' }, '', now)],
      };
      this.rows.push(row);
      return true;
    }
    row.sourceStatus = text(source.sourceStatus, 32) || row.sourceStatus;
    row.risk = risk || row.risk;
    if (!Number(row.slaDueAt)) {
      const priority = enumValue(row.priority, PRIORITY, riskPriority(row.risk));
      row.slaDueAt = (Number(row.createdAt) || now) + slaWindow(priority);
    }
    if (!Number(row.firstResponseAt)) row.firstResponseAt = 0;
    if (!Number(row.slaBreachedAt)) row.slaBreachedAt = 0;
    if (!Array.isArray(row.links)) row.links = [];
    row.updatedAt = Math.max(Number(row.updatedAt) || 0, now);
    return false;
  }

  sync({ reports = [], tickets = [], alerts = [], appeals = [] } = {}) {
    const now = this.clock();
    let created = 0;
    const reportRows = Array.isArray(reports) ? reports : [];
    reportRows.forEach((row, index) => {
      const id = text(row && row.reportId, 128) || 'legacy_' + index;
      if (this._upsert({ sourceType: 'report', sourceId: id,
        orgId: row && row.orgId, title: '举报案件 · ' + (text(row && row.risk, 16).toLowerCase() === 'high' ? '高风险' : '人工核查'),
        risk: text(row && row.risk, 16), sourceStatus: row && row.status,
        createdAt: row && row.createdAt }, now)) created += 1;
    });
    (Array.isArray(tickets) ? tickets : []).forEach(row => {
      if (this._upsert({ sourceType: 'ticket', sourceId: row && row.ticketId,
        orgId: row && row.orgId, title: '客服案件 · ' + text(row && row.category, 32),
        priority: row && row.priority, sourceStatus: row && row.status,
        createdAt: row && row.createdAt }, now)) created += 1;
    });
    (Array.isArray(alerts) ? alerts : []).forEach(row => {
      if (this._upsert({ sourceType: 'security_alert', sourceId: row && row.id,
        orgId: 'kaimaila', title: '安全告警 · ' + text(row && row.type, 64),
        priority: row && row.level === 'critical' ? PRIORITY.URGENT : PRIORITY.HIGH,
        risk: row && row.level === 'critical' ? 'high' : 'medium',
        sourceStatus: 'ALERT', createdAt: row && row.at }, now)) created += 1;
    });
    (Array.isArray(appeals) ? appeals : []).forEach(row => {
      if (this._upsert({ sourceType: 'appeal', sourceId: row && row.appealId,
        orgId: row && row.orgId, title: '用户申诉 · ' + text(row && row.targetType, 24),
        priority: PRIORITY.HIGH, risk: 'medium', sourceStatus: row && row.status,
        createdAt: row && row.createdAt }, now)) created += 1;
    });
    return { created, total: this.rows.length };
  }

  /**
   * 由服务端请求路径触发的 SLA 扫描。只在第一次发现逾期时落事件和告警，
   * 不自动替工作人员改变案件结论；这样既能及时报警，也不绕过人工处置权限。
   */
  sweep(now = this.clock()) {
    const at = Number(now) || this.clock();
    let breached = 0;
    for (const row of this.rows) {
      if (!row || [STATUS.RESOLVED, STATUS.CLOSED].includes(row.status)
        || Number(row.slaBreachedAt) || !Number(row.slaDueAt) || at < Number(row.slaDueAt)) continue;
      row.slaBreachedAt = at;
      row.updatedAt = Math.max(Number(row.updatedAt) || 0, at);
      if (!Array.isArray(row.events)) row.events = [];
      row.events.push(eventRow('sla_breached', { adminId: 'system' }, '案件 SLA 已逾期', at));
      this._audit('case.sla_breached', { adminId: 'system', roles: ['system'] }, row, {
        sourceType: row.sourceType, priority: row.priority, slaDueAt: row.slaDueAt,
      });
      breached += 1;
      if (this.onSlaBreach) {
        try { this.onSlaBreach(clone(row)); } catch (_) { /* 告警故障不能阻断案件读取 */ }
      }
    }
    return { breached };
  }

  list(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, { orgId: orgOf(actor), assignedTo: actor.adminId, type: 'case_queue' });
    const wantedStatus = enumValue(filter.status, STATUS, '');
    const wantedSource = text(filter.sourceType, 32);
    const wantedSla = enumValue(filter.slaState, SLA_STATE, '');
    const now = this.clock();
    return this.rows.filter(row => row && canSee(actor, row)
      && (!wantedStatus || row.status === wantedStatus)
      && (!wantedSource || row.sourceType === wantedSource)
      && (!wantedSla || slaState(row, now) === wantedSla))
      .reverse().map(row => ({ ...clone(row), links: clone(row.links || []), slaState: slaState(row, now) }));
  }

  listPage(actor, filter = {}) {
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, { orgId: orgOf(actor), assignedTo: actor.adminId, type: 'case_queue' });
    const wantedStatus = enumValue(filter.status, STATUS, '');
    const wantedSource = text(filter.sourceType, 32);
    const wantedSla = enumValue(filter.slaState, SLA_STATE, '');
    const activeOnly = filter.activeOnly === true;
    const rawLimit = Number(filter.limit);
    const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 100;
    const cursor = decodeCaseCursor(filter.cursor);
    const now = this.clock();
    const compare = (a, b) => {
      const timeDelta = (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
      if (timeDelta) return timeDelta;
      const left = String(a.caseId || ''), right = String(b.caseId || '');
      return left === right ? 0 : (right > left ? 1 : -1);
    };
    const matches = this.rows.filter(row => row && canSee(actor, row)
      && (!activeOnly || ![STATUS.RESOLVED, STATUS.CLOSED].includes(row.status))
      && (!wantedStatus || row.status === wantedStatus)
      && (!wantedSource || row.sourceType === wantedSource)
      && (!wantedSla || slaState(row, now) === wantedSla)).sort(compare);
    const total = matches.length;
    const remaining = cursor ? matches.filter(row => {
      const createdAt = Number(row.createdAt) || 0;
      return createdAt < cursor.createdAt
        || (createdAt === cursor.createdAt && String(row.caseId) < cursor.caseId);
    }) : matches;
    const selected = remaining.slice(0, limit);
    const items = selected.map(row => ({ ...clone(row), links: clone(row.links || []), slaState: slaState(row, now) }));
    const hasMore = remaining.length > selected.length;
    return {
      items, total, hasMore,
      nextCursor: hasMore && selected.length ? encodeCaseCursor(selected[selected.length - 1]) : '',
    };
  }

  stats(actor) {
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, { orgId: orgOf(actor), assignedTo: actor.adminId, type: 'case_queue' });
    const now = this.clock();
    const visible = this.rows.filter(row => row && canSee(actor, row));
    const active = visible.filter(row => ![STATUS.RESOLVED, STATUS.CLOSED].includes(row.status));
    return {
      open: active.length,
      urgent: active.filter(row => row.priority === PRIORITY.URGENT).length,
      breached: active.filter(row => slaState(row, now) === SLA_STATE.BREACHED).length,
      dueSoon: active.filter(row => slaState(row, now) === SLA_STATE.DUE_SOON).length,
    };
  }

  listLinks(actor, id) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('案件不存在'), { code: 'CASE_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('案件不属于当前工作人员可见范围'), { code: 'CASE_SCOPE_FORBIDDEN' });
    this._must(actor, RBAC.PERMISSIONS.CASE_READ, row);
    return clone(Array.isArray(row.links) ? row.links : []);
  }

  addLink(actor, id, input = {}) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('案件不存在'), { code: 'CASE_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('案件不属于当前工作人员可见范围'), { code: 'CASE_SCOPE_FORBIDDEN' });
    this._must(actor, RBAC.PERMISSIONS.CASE_WRITE, row);
    if (!actor.global && row.assignedTo && row.assignedTo !== actor.adminId) {
      throw Object.assign(new Error('案件不属于当前工作人员'), { code: 'CASE_SCOPE_FORBIDDEN' });
    }
    const normalized = normalizedLinkInput(input);
    if (normalized.kind === 'action' && MODERATION_ACTIONS.has(normalized.actionCode)) {
      this._must(actor, RBAC.PERMISSIONS.MODERATION_ACTION, {
        id: normalized.targetId || normalized.refId, orgId: row.orgId, type: normalized.targetType || normalized.refType,
      });
    }
    const record = {
      linkId: linkId(row.caseId, normalized), ...normalized,
      createdAt: this.clock(), createdBy: text(actor.adminId, 128),
    };
    if (!Array.isArray(row.links)) row.links = [];
    const duplicate = row.links.find(item => item && item.linkId === record.linkId);
    if (duplicate) return { ...clone(duplicate), duplicate: true };
    row.links.push(record);
    row.updatedAt = record.createdAt;
    if (!Array.isArray(row.events)) row.events = [];
    row.events.push(eventRow('link_added', actor, '', record.createdAt));
    this._audit('case.linked', actor, row, {
      linkId: record.linkId, kind: record.kind, refType: record.refType,
      status: record.status, actionCode: record.actionCode,
    });
    return clone(record);
  }

  /**
   * 登记受控证据清单：只保存来源引用、SHA-256 摘要、类型和留存策略，
   * 不接收原文、附件 URL、token 或联系方式。原始证据由受保护的证据服务保存。
   */
  addEvidence(actor, id, input = {}) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('案件不存在'), { code: 'CASE_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('案件不属于当前工作人员可见范围'), { code: 'CASE_SCOPE_FORBIDDEN' });
    this._must(actor, RBAC.PERMISSIONS.EVIDENCE_WRITE, row);
    this._must(actor, RBAC.PERMISSIONS.CASE_WRITE, row);
    if (!actor.global && row.assignedTo && row.assignedTo !== actor.adminId) {
      throw Object.assign(new Error('案件不属于当前工作人员'), { code: 'CASE_SCOPE_FORBIDDEN' });
    }
    const evidenceDigest = text(input.evidenceDigest || input.digest, 64).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(evidenceDigest)) {
      throw Object.assign(new Error('登记证据必须提供 64 位 SHA-256 摘要'), { code: 'CASE_EVIDENCE_DIGEST_REQUIRED' });
    }
    const capturedAt = Number(input.capturedAt) || this.clock();
    const retentionUntil = Number(input.retentionUntil) || capturedAt + EVIDENCE_DEFAULT_RETENTION_MS;
    if (!Number.isSafeInteger(capturedAt) || !Number.isSafeInteger(retentionUntil)
      || retentionUntil < capturedAt) {
      throw Object.assign(new Error('证据留存时间无效'), { code: 'CASE_EVIDENCE_RETENTION_INVALID' });
    }
    const normalized = normalizedLinkInput({
      ...input, kind: 'evidence', status: input.status || 'ATTACHED',
      evidenceDigest, capturedAt, retentionUntil,
      contentType: input.contentType || 'other', legalHold: input.legalHold === true,
    });
    const existing = (Array.isArray(row.links) ? row.links : []).find(item => item
      && item.kind === 'evidence' && item.refType === normalized.refType && item.refId === normalized.refId);
    if (existing) {
      if (existing.evidenceDigest && existing.evidenceDigest !== normalized.evidenceDigest) {
        throw Object.assign(new Error('同一证据来源的摘要不一致，拒绝覆盖'), { code: 'CASE_EVIDENCE_DIGEST_CONFLICT' });
      }
      if (existing.evidenceDigest) return { ...clone(existing), duplicate: true };
      Object.assign(existing, {
        evidenceDigest: normalized.evidenceDigest, capturedAt: normalized.capturedAt,
        retentionUntil: normalized.retentionUntil, contentType: normalized.contentType,
        legalHold: normalized.legalHold, sealedAt: this.clock(),
      });
      if (normalized.note) existing.note = normalized.note;
      row.updatedAt = existing.sealedAt;
      if (!Array.isArray(row.events)) row.events = [];
      row.events.push(eventRow('evidence_sealed', actor, '受控证据清单已封存', existing.sealedAt));
      this._audit('case.evidence.sealed', actor, row, {
        linkId: existing.linkId, refType: existing.refType, status: existing.status,
      });
      return clone(existing);
    }
    return this.addLink(actor, id, normalized);
  }

  claim(actor, id) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('案件不存在'), { code: 'CASE_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('案件不属于当前工作人员可见范围'), { code: 'CASE_SCOPE_FORBIDDEN' });
    this._must(actor, RBAC.PERMISSIONS.CASE_CLAIM, row);
    if (row.assignedTo && row.assignedTo !== actor.adminId && !actor.global) {
      throw Object.assign(new Error('该案件已被其他工作人员领取'), { code: 'CASE_ASSIGNED' });
    }
    row.assignedTo = text(actor.adminId, 128);
    if (row.status === STATUS.OPEN) row.status = STATUS.IN_PROGRESS;
    row.updatedAt = this.clock();
    if (!Number(row.firstResponseAt)) row.firstResponseAt = row.updatedAt;
    if (slaState(row, row.updatedAt) === SLA_STATE.BREACHED && !Number(row.slaBreachedAt)) row.slaBreachedAt = row.updatedAt;
    if (!Array.isArray(row.events)) row.events = [];
    row.events.push(eventRow('claimed', actor, '', row.updatedAt));
    this._audit('case.claimed', actor, row, { sourceType: row.sourceType, status: row.status });
    return clone(row);
  }

  update(actor, id, patch = {}) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('案件不存在'), { code: 'CASE_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('案件不属于当前工作人员可见范围'), { code: 'CASE_SCOPE_FORBIDDEN' });
    const nextStatus = enumValue(patch.status, STATUS, row.status);
    this._must(actor, nextStatus === STATUS.ESCALATED
      ? RBAC.PERMISSIONS.CASE_ESCALATE : RBAC.PERMISSIONS.CASE_WRITE, row);
    if (!actor.global && row.assignedTo && row.assignedTo !== actor.adminId) {
      throw Object.assign(new Error('案件不属于当前工作人员'), { code: 'CASE_SCOPE_FORBIDDEN' });
    }
    if ((nextStatus === STATUS.RESOLVED || nextStatus === STATUS.CLOSED)
      && text(patch.resolutionCode, 64).length < 2) {
      throw Object.assign(new Error('解决或关闭案件必须填写解决码'), { code: 'CASE_RESOLUTION_REQUIRED' });
    }
    const now = this.clock();
    row.status = nextStatus;
    row.priority = enumValue(patch.priority, PRIORITY, row.priority);
    row.resolutionCode = text(patch.resolutionCode, 64) || row.resolutionCode;
    row.escalatedTo = text(patch.escalatedTo, 128) || row.escalatedTo;
    row.updatedAt = now;
    if (nextStatus === STATUS.ESCALATED) row.priority = PRIORITY.URGENT;
    if (nextStatus === STATUS.RESOLVED) row.resolvedAt = now;
    if (nextStatus === STATUS.CLOSED) row.closedAt = now;
    if (slaState(row, now) === SLA_STATE.BREACHED && !Number(row.slaBreachedAt)) row.slaBreachedAt = now;
    if (!Array.isArray(row.events)) row.events = [];
    row.events.push(eventRow(nextStatus.toLowerCase(), actor, patch.note, now));
    this._audit('case.updated', actor, row, {
      status: row.status, priority: row.priority, resolutionCode: row.resolutionCode,
    });
    return clone(row);
  }

  all() { return this.rows.map(clone); }
}

module.exports = { STATUS, PRIORITY, SLA_STATE, SLA_MS, SOURCES, LINK_KINDS, LINK_STATUSES,
  LINK_REF_TYPES, EVIDENCE_CONTENT_TYPES, EVIDENCE_DEFAULT_RETENTION_MS,
  CaseManager, ensureState, caseId, slaState, linkId };
