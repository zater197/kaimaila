/*
 * 客服工单最小闭环：创建/领取/处理/关闭。
 *
 * 工单正文只留在服务端业务快照中，审计只记录状态码、类别和操作者，
 * 不把用户描述、私聊原文或联系方式写入审计事件。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');

const STATUS = Object.freeze({
  OPEN: 'OPEN',
  IN_PROGRESS: 'IN_PROGRESS',
  WAITING_USER: 'WAITING_USER',
  RESOLVED: 'RESOLVED',
  CLOSED: 'CLOSED',
});

const PRIORITY = Object.freeze({ NORMAL: 'NORMAL', HIGH: 'HIGH', URGENT: 'URGENT' });
const CATEGORIES = new Set(['account', 'payment', 'room', 'content', 'game', 'privacy', 'other']);

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function requestId(value) {
  const id = text(value, 96);
  return /^[A-Za-z0-9:_-]{8,96}$/.test(id) ? id : '';
}

function ticketId() {
  if (typeof crypto.randomUUID === 'function') return `ticket_${crypto.randomUUID()}`;
  return `ticket_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeStatus(value, fallback = STATUS.OPEN) {
  const next = text(value, 32).toUpperCase();
  return Object.values(STATUS).includes(next) ? next : fallback;
}

function normalizePriority(value, fallback = PRIORITY.NORMAL) {
  const next = text(value, 32).toUpperCase();
  return Object.values(PRIORITY).includes(next) ? next : fallback;
}

function ensureState(state) {
  if (!state.platform || typeof state.platform !== 'object') state.platform = {};
  if (!state.platform.ops || typeof state.platform.ops !== 'object') state.platform.ops = {};
  if (!Array.isArray(state.platform.ops.supportTickets)) state.platform.ops.supportTickets = [];
  return state.platform.ops.supportTickets;
}

function resource(ticket) {
  return {
    id: ticket.ticketId,
    tenantId: ticket.tenantId,
    orgId: ticket.orgId,
    assignedTo: ticket.assignedTo,
    type: 'ticket',
  };
}

function canSee(actor, ticket) {
  if (actor.global) return true;
  const org = text(actor.orgId || (actor.orgIds && actor.orgIds[0]), 128);
  if (org && ticket.orgId !== org) return false;
  if (actor.roles.includes('customer_service')) {
    return !ticket.assignedTo || ticket.assignedTo === actor.adminId;
  }
  return true;
}

class SupportTickets {
  constructor(options = {}) {
    this.rows = ensureState(options.state || {});
    this.audit = options.audit && typeof options.audit.append === 'function' ? options.audit : null;
    this.clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  }

  _must(actor, permission, ticket) {
    return RBAC.assertPermission(actor, permission, resource(ticket));
  }

  _find(id) {
    const key = text(id, 160);
    return this.rows.find((row) => row && row.ticketId === key) || null;
  }

  _audit(action, actor, ticket, metadata = {}) {
    if (!this.audit) return;
    this.audit.append({ action, actor, target: { type: 'ticket', id: ticket.ticketId }, metadata });
  }

  create(input = {}) {
    const now = Number(input.now) || this.clock();
    const category = text(input.category, 32).toLowerCase();
    if (!CATEGORIES.has(category)) throw Object.assign(new Error('工单类别无效'), { code: 'INVALID_CATEGORY' });
    const userId = text(input.userId, 128);
    if (!userId) throw Object.assign(new Error('缺少用户'), { code: 'INVALID_USER' });
    const clientRequestId = requestId(input.requestId);
    if (clientRequestId) {
      const duplicate = this.rows.find(row => row && row.userId === userId
        && row.requestId === clientRequestId);
      if (duplicate) return { ...clone(duplicate), duplicate: true };
    }
    const ticket = {
      ticketId: ticketId(),
      tenantId: text(input.tenantId, 128) || 'kaimaila',
      orgId: text(input.orgId, 128) || 'kaimaila',
      userId,
      category,
      subject: text(input.subject, 120) || '用户咨询',
      description: text(input.description, 2000),
      priority: normalizePriority(input.priority),
      status: STATUS.OPEN,
      assignedTo: '',
      resolutionCode: '',
      createdAt: now,
      updatedAt: now,
      resolvedAt: 0,
      closedAt: 0,
      requestId: clientRequestId,
    };
    this.rows.push(ticket);
    if (this.rows.length > 5000) this.rows.splice(0, this.rows.length - 5000);
    this._audit('support.ticket.created', { adminId: userId, roles: ['user'] }, ticket, {
      category: ticket.category, priority: ticket.priority,
    });
    return clone(ticket);
  }

  list(actor, filter = {}) {
    RBAC.assertPermission(actor, RBAC.PERMISSIONS.SUPPORT_TICKET_READ, {
      tenantId: actor.tenantId || '', orgId: text(actor.orgId || (actor.orgIds && actor.orgIds[0]), 128), type: 'ticket_queue',
    });
    const wantedStatus = text(filter.status, 32).toUpperCase();
    const wantedCategory = text(filter.category, 32).toLowerCase();
    return this.rows.filter((row) => row && canSee(actor, row)
      && (!wantedStatus || row.status === wantedStatus)
      && (!wantedCategory || row.category === wantedCategory))
      .slice(-1000).reverse().map(clone);
  }

  claim(actor, id) {
    const ticket = this._find(id);
    if (!ticket) throw Object.assign(new Error('工单不存在'), { code: 'TICKET_NOT_FOUND' });
    this._must(actor, RBAC.PERMISSIONS.SUPPORT_TICKET_CLAIM, ticket);
    if (ticket.assignedTo && ticket.assignedTo !== actor.adminId && !actor.global) {
      throw Object.assign(new Error('该工单已被其他客服领取'), { code: 'TICKET_ASSIGNED' });
    }
    ticket.assignedTo = text(actor.adminId, 128);
    if (ticket.status === STATUS.OPEN) ticket.status = STATUS.IN_PROGRESS;
    ticket.updatedAt = this.clock();
    this._audit('support.ticket.claimed', actor, ticket, { status: ticket.status });
    return clone(ticket);
  }

  update(actor, id, patch = {}) {
    const ticket = this._find(id);
    if (!ticket) throw Object.assign(new Error('工单不存在'), { code: 'TICKET_NOT_FOUND' });
    this._must(actor, RBAC.PERMISSIONS.SUPPORT_TICKET_WRITE, ticket);
    const status = normalizeStatus(patch.status, ticket.status);
    const priority = normalizePriority(patch.priority, ticket.priority);
    if (status === STATUS.RESOLVED && !text(patch.resolutionCode, 64)) {
      throw Object.assign(new Error('关闭前必须填写标准解决码'), { code: 'RESOLUTION_CODE_REQUIRED' });
    }
    ticket.status = status;
    ticket.priority = priority;
    if (text(patch.resolutionCode, 64)) ticket.resolutionCode = text(patch.resolutionCode, 64);
    if (status === STATUS.RESOLVED) ticket.resolvedAt = this.clock();
    if (status === STATUS.CLOSED) ticket.closedAt = this.clock();
    ticket.updatedAt = this.clock();
    this._audit('support.ticket.updated', actor, ticket, {
      status: ticket.status, priority: ticket.priority, resolutionCode: ticket.resolutionCode,
    });
    return clone(ticket);
  }
}

module.exports = { STATUS, PRIORITY, CATEGORIES, SupportTickets, ensureState };
