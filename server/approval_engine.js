/*
 * 高风险后台动作的二次审批账本。
 *
 * 只保存最小化的动作摘要，不保存后台令牌、支付密钥或用户隐私正文。
 * 发起人自动成为第一名确认人，必须由另一名管理员确认后才进入 APPROVED。
 * 具体业务是否强制启用由 OpsCenter 通过 KM_REQUIRE_DUAL_APPROVAL 控制。
 */
'use strict';

const crypto = require('crypto');

const STATUS = Object.freeze({ PENDING: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED', EXPIRED: 'EXPIRED' });

function text(value, max = 160) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function safeSummary(value, depth = 0) {
  if (depth > 2) return '[已省略]';
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return typeof value === 'string' ? text(value, 240) : value;
  }
  if (Array.isArray(value)) return value.slice(0, 12).map(item => safeSummary(item, depth + 1));
  if (typeof value !== 'object') return '[已省略]';
  const out = {};
  for (const key of Object.keys(value).slice(0, 24)) {
    if (/token|secret|password|openid|unionid|device|wallet|private/i.test(key)) continue;
    out[text(key, 48)] = safeSummary(value[key], depth + 1);
  }
  return out;
}

function actorView(actor) {
  const source = actor && typeof actor === 'object' ? actor : {};
  return {
    adminId: text(source.adminId || source.id, 128),
    roles: Array.isArray(source.roles) ? source.roles.map(role => text(role, 64)).filter(Boolean).slice(0, 12) : [],
    orgId: text(source.orgId || (Array.isArray(source.orgIds) ? source.orgIds[0] : ''), 128),
  };
}

function makeId(now) {
  return `apr_${now}_${crypto.randomBytes(5).toString('hex')}`;
}

function makeApprovalEngine(state = {}, options = {}) {
  if (!state || typeof state !== 'object') state = {};
  if (!state.requests || typeof state.requests !== 'object') state.requests = {};
  const ttlMs = Math.max(10 * 60 * 1000, Number(options.ttlMs) || 24 * 60 * 60 * 1000);

  function expire(now = Date.now()) {
    for (const row of Object.values(state.requests)) {
      if (row && row.status === STATUS.PENDING && Number(row.expiresAt || 0) <= now) row.status = STATUS.EXPIRED;
    }
  }

  function create(input = {}) {
    const actor = actorView(input.actor);
    if (!actor.adminId) { const error = new Error('缺少审批发起人'); error.code = 'INVALID_ACTOR'; throw error; }
    const actionType = text(input.actionType, 160);
    const target = text(input.target, 240);
    if (!actionType || !target) { const error = new Error('审批动作和目标不能为空'); error.code = 'INVALID_APPROVAL'; throw error; }
    const now = Number(input.now) || Date.now();
    expire(now);
    const duplicate = Object.values(state.requests).find(row => row
      && row.status === STATUS.PENDING
      && row.requestedBy && row.requestedBy.adminId === actor.adminId
      && row.actionType === actionType && row.target === target);
    if (duplicate) return clone(duplicate);
    const row = {
      approvalId: makeId(now), actionType, target,
      orgId: text(input.orgId || actor.orgId, 128),
      summary: safeSummary(input.summary || input.payload || {}),
      status: STATUS.PENDING, requestedAt: now, expiresAt: now + ttlMs,
      requestedBy: actor,
      approvals: [{ adminId: actor.adminId, roles: actor.roles, orgId: actor.orgId, at: now, decision: 'REQUESTED' }],
      rejection: null,
    };
    state.requests[row.approvalId] = row;
    return clone(row);
  }

  function get(approvalId, now = Date.now()) {
    expire(now);
    const row = state.requests[text(approvalId, 160)];
    return row ? clone(row) : null;
  }

  function approve(input = {}) {
    const actor = actorView(input.actor);
    const now = Number(input.now) || Date.now();
    expire(now);
    const id = text(input.approvalId, 160);
    const row = state.requests[id];
    if (!row) { const error = new Error('审批不存在'); error.code = 'NOT_FOUND'; throw error; }
    if (row.status !== STATUS.PENDING) { const error = new Error('审批已结束或已过期'); error.code = 'INVALID_STATE'; throw error; }
    if (!actor.adminId || actor.adminId === row.requestedBy.adminId
        || row.approvals.some(item => item && item.adminId === actor.adminId)) {
      const error = new Error('发起人不能自审，且审批人不能重复'); error.code = 'SELF_APPROVAL_FORBIDDEN'; throw error;
    }
    row.approvals.push({ adminId: actor.adminId, roles: actor.roles, orgId: actor.orgId,
      at: now, decision: 'APPROVED', note: text(input.note, 300) });
    row.status = STATUS.APPROVED;
    row.approvedAt = now;
    return clone(row);
  }

  function reject(input = {}) {
    const actor = actorView(input.actor);
    const now = Number(input.now) || Date.now();
    expire(now);
    const id = text(input.approvalId, 160);
    const row = state.requests[id];
    if (!row) { const error = new Error('审批不存在'); error.code = 'NOT_FOUND'; throw error; }
    if (row.status !== STATUS.PENDING) { const error = new Error('审批已结束或已过期'); error.code = 'INVALID_STATE'; throw error; }
    if (!actor.adminId || actor.adminId === row.requestedBy.adminId) {
      const error = new Error('发起人不能驳回自己的审批'); error.code = 'SELF_APPROVAL_FORBIDDEN'; throw error;
    }
    const note = text(input.note, 300);
    if (note.length < 4) { const error = new Error('驳回必须填写原因'); error.code = 'INVALID_REASON'; throw error; }
    row.status = STATUS.REJECTED;
    row.rejection = { adminId: actor.adminId, roles: actor.roles, orgId: actor.orgId, at: now, note };
    return clone(row);
  }

  function list(filter = {}) {
    const now = Number(filter.now) || Date.now();
    expire(now);
    const rows = Object.values(state.requests).filter(Boolean)
      .filter(row => !filter.status || row.status === text(filter.status, 32))
      .filter(row => !filter.orgId || row.orgId === text(filter.orgId, 128))
      .sort((a, b) => Number(b.requestedAt || 0) - Number(a.requestedAt || 0));
    return clone(rows.slice(0, Math.max(1, Math.min(500, Number(filter.limit) || 100))));
  }

  return { state, STATUS, create, get, approve, reject, list, expire };
}

module.exports = { STATUS, makeApprovalEngine, safeSummary };
