/*
 * 用户申诉服务端状态机。
 *
 * 用户可以对举报/内容/房间/账号提交一次申诉；原始说明只保存在受保护的
 * 服务端申诉记录里，统一案件只引用 appealId，不把说明复制进案件或审计。
 * 所有审核动作由后台 RBAC 控制，客户端永远不能自行改变申诉结论。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');

const STATUS = Object.freeze({ OPEN: 'OPEN', IN_REVIEW: 'IN_REVIEW', APPROVED: 'APPROVED', REJECTED: 'REJECTED' });
const TARGET_TYPES = new Set(['report', 'content', 'room', 'account', 'ticket']);
const DECISIONS = new Set(['APPROVE', 'REJECT']);
const RATE_LIMIT_MS = 60 * 1000;

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }

function safeId(value, max = 192) {
  const next = text(value, max);
  return /^[A-Za-z0-9:_-]{1,192}$/.test(next) ? next : '';
}

function requestId(value) {
  const next = text(value, 96);
  return /^[A-Za-z0-9:_-]{8,96}$/.test(next) ? next : '';
}

function ensureState(state) {
  if (!state.platform || typeof state.platform !== 'object') state.platform = {};
  if (!state.platform.ops || typeof state.platform.ops !== 'object') state.platform.ops = {};
  if (!Array.isArray(state.platform.ops.appeals)) state.platform.ops.appeals = [];
  return state.platform.ops.appeals;
}

function orgOf(actor) {
  return text(actor && (actor.orgId || actor.orgIds && actor.orgIds[0]), 128) || 'kaimaila';
}

function resource(row) {
  return { id: row.appealId, tenantId: row.tenantId, orgId: row.orgId, assignedTo: row.assignedTo, type: 'appeal' };
}

function canSee(actor, row) {
  if (actor.global) return true;
  if (row.orgId && row.orgId !== orgOf(actor)) return false;
  if (actor.roles.includes('customer_service')) return !row.assignedTo || row.assignedTo === actor.adminId;
  return true;
}

function publicRow(row, publicIdOf) {
  return {
    appealId: row.appealId, tenantId: row.tenantId, orgId: row.orgId,
    userPublicId: typeof publicIdOf === 'function' ? publicIdOf(row.userId) : '',
    targetType: row.targetType, targetId: row.targetId, status: row.status,
    assignedTo: row.assignedTo, decisionCode: row.decisionCode,
    reviewerId: row.reviewerId, createdAt: row.createdAt, updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
    // 申诉正文只返回给经过后台权限检查的运营读模型，不进入案件/审计。
    reason: row.reason,
  };
}

class AppealManager {
  constructor(options = {}) {
    this.rows = ensureState(options.state || {});
    this.audit = options.audit && typeof options.audit.append === 'function' ? options.audit : null;
    this.clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  }

  _find(id) { return this.rows.find(row => row && row.appealId === text(id, 128)) || null; }

  _audit(action, actor, row, metadata = {}) {
    if (!this.audit) return;
    this.audit.append({ action, actor, target: { type: 'appeal', id: row.appealId }, metadata });
  }

  create(input = {}) {
    const userId = text(input.userId, 128);
    const targetType = text(input.targetType, 32).toLowerCase();
    const targetId = safeId(input.targetId);
    const reason = text(input.reason, 2000);
    const now = Number(input.now) || this.clock();
    const reqId = requestId(input.requestId);
    if (!userId || !TARGET_TYPES.has(targetType) || !targetId || reason.length < 4) {
      throw Object.assign(new Error('申诉信息不完整'), { code: 'APPEAL_INVALID' });
    }
    if (reqId) {
      const duplicate = this.rows.find(row => row && row.userId === userId && row.requestId === reqId);
      if (duplicate) return { ...this.summary(duplicate), duplicate: true };
    }
    const active = this.rows.find(row => row && row.userId === userId
      && row.targetType === targetType && row.targetId === targetId
      && [STATUS.OPEN, STATUS.IN_REVIEW].includes(row.status));
    if (active) return { ...this.summary(active), duplicate: true };
    const recent = this.rows.find(row => row && row.userId === userId
      && Number(row.createdAt) >= now - RATE_LIMIT_MS && Number(row.createdAt) <= now);
    if (recent) {
      throw Object.assign(new Error('申诉提交太频繁，请稍后再试'), { code: 'APPEAL_RATE_LIMITED' });
    }
    const appealId = 'appeal_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
    const row = {
      appealId, tenantId: text(input.tenantId, 128) || 'kaimaila',
      orgId: text(input.orgId, 128) || 'kaimaila', userId,
      targetType, targetId, reason, status: STATUS.OPEN,
      assignedTo: '', decisionCode: '', reviewerId: '', reviewNote: '',
      createdAt: now, updatedAt: now, reviewedAt: 0, requestId: reqId,
    };
    this.rows.push(row);
    if (this.rows.length > 5000) this.rows.splice(0, this.rows.length - 5000);
    this._audit('appeal.created', { adminId: userId, roles: ['user'] }, row,
      { targetType, status: row.status });
    return this.summary(row);
  }

  summary(row) {
    return {
      appealId: row.appealId, targetType: row.targetType,
      targetId: row.targetId, status: row.status,
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  list(actor, filter = {}, publicIdOf) {
    RBAC.assertPermission(actor, RBAC.PERMISSIONS.APPEAL_READ, {
      tenantId: actor.tenantId || '', orgId: orgOf(actor), assignedTo: actor.adminId, type: 'appeal_queue',
    });
    const wantedStatus = text(filter.status, 32).toUpperCase();
    return this.rows.filter(row => row && canSee(actor, row)
      && (!wantedStatus || row.status === wantedStatus))
      .slice(-1000).reverse().map(row => publicRow(row, publicIdOf));
  }

  claim(actor, id) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('申诉不存在'), { code: 'APPEAL_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('申诉不属于当前工作人员可见范围'), { code: 'APPEAL_SCOPE_FORBIDDEN' });
    RBAC.assertPermission(actor, RBAC.PERMISSIONS.APPEAL_CLAIM, resource(row));
    if ([STATUS.APPROVED, STATUS.REJECTED].includes(row.status)) {
      throw Object.assign(new Error('申诉已经结案，不能重复领取'), { code: 'APPEAL_FINALIZED' });
    }
    if (row.assignedTo && row.assignedTo !== actor.adminId && !actor.global
      && !RBAC.hasPermission(actor, RBAC.PERMISSIONS.APPEAL_REVIEW, resource(row))) {
      throw Object.assign(new Error('该申诉已被其他工作人员领取'), { code: 'APPEAL_ASSIGNED' });
    }
    row.assignedTo = text(actor.adminId, 128);
    if (row.status === STATUS.OPEN) row.status = STATUS.IN_REVIEW;
    row.updatedAt = this.clock();
    this._audit('appeal.claimed', actor, row, { status: row.status });
    return clone(row);
  }

  review(actor, id, decision, code, note, options = {}) {
    const row = this._find(id);
    if (!row) throw Object.assign(new Error('申诉不存在'), { code: 'APPEAL_NOT_FOUND' });
    if (!canSee(actor, row)) throw Object.assign(new Error('申诉不属于当前工作人员可见范围'), { code: 'APPEAL_SCOPE_FORBIDDEN' });
    RBAC.assertPermission(actor, RBAC.PERMISSIONS.APPEAL_REVIEW, resource(row));
    if ([STATUS.APPROVED, STATUS.REJECTED].includes(row.status)) {
      throw Object.assign(new Error('申诉已经结案，不能重复复核'), { code: 'APPEAL_FINALIZED' });
    }
    if (!actor.global && row.assignedTo && row.assignedTo !== actor.adminId
      && !RBAC.hasPermission(actor, RBAC.PERMISSIONS.APPEAL_REVIEW, resource(row))) {
      throw Object.assign(new Error('申诉不属于当前工作人员'), { code: 'APPEAL_SCOPE_FORBIDDEN' });
    }
    const nextDecision = text(decision, 16).toUpperCase();
    const decisionCode = text(code, 64).toUpperCase();
    if (!DECISIONS.has(nextDecision) || decisionCode.length < 2) {
      throw Object.assign(new Error('申诉结论或解决码无效'), { code: 'APPEAL_DECISION_INVALID' });
    }
    const priorReviewerIds = new Set((Array.isArray(options.priorReviewerIds) ? options.priorReviewerIds : [])
      .map(value => text(value, 128)).filter(Boolean));
    if (priorReviewerIds.has(text(actor.adminId, 128))) {
      this._audit('appeal.review.conflict_blocked', actor, row, { reason: 'prior_action_reviewer' });
      throw Object.assign(new Error('为保证复核独立性，原处置人员不能审核这条申诉'), {
        code: 'APPEAL_REVIEW_CONFLICT',
      });
    }
    const now = this.clock();
    row.status = nextDecision === 'APPROVE' ? STATUS.APPROVED : STATUS.REJECTED;
    row.decisionCode = decisionCode;
    row.reviewNote = text(note, 500);
    row.reviewerId = text(actor.adminId, 128);
    row.assignedTo = text(actor.adminId, 128);
    row.reviewedAt = now;
    row.updatedAt = now;
    this._audit('appeal.reviewed', actor, row, { status: row.status, decisionCode });
    return clone(row);
  }

  all() { return this.rows.map(clone); }
}

module.exports = { STATUS, TARGET_TYPES, AppealManager, ensureState };
