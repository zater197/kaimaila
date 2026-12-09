/*
 * 账号隐私请求：申请注销、撤回、后台审核、冷静期后执行匿名化。
 *
 * 这里不直接删除钱包/订单/审计流水。执行时只撤销登录凭证、清除个人资料和
 * 第三方绑定，并把用户记录改为不可逆的“已注销用户”，保证财务对账与风控链
 * 仍然可追溯，同时不继续暴露原手机号、邮箱或昵称。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');

const COOLING_MS = 7 * 24 * 3600 * 1000;
const STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  EXECUTED: 'EXECUTED',
});

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function id() {
  if (typeof crypto.randomUUID === 'function') return `del_${crypto.randomUUID()}`;
  return `del_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

function actorOrg(actor) {
  return text(actor && (actor.orgId || (Array.isArray(actor.orgIds) && actor.orgIds[0])), 128);
}

function ensureState(store) {
  const platform = store.state.platform || (store.state.platform = {});
  if (!platform.ops || typeof platform.ops !== 'object') platform.ops = {};
  if (!Array.isArray(platform.ops.accountDeletionRequests)) platform.ops.accountDeletionRequests = [];
  return platform.ops.accountDeletionRequests;
}

function resource(row) {
  return { id: row.requestId, tenantId: row.tenantId, orgId: row.orgId, type: 'privacy_request' };
}

function publicRow(row) {
  if (!row) return null;
  return {
    requestId: row.requestId,
    tenantId: row.tenantId,
    orgId: row.orgId,
    accountId: row.accountId,
    uid: row.uid,
    publicId: row.publicId || '',
    status: row.status,
    createdAt: row.createdAt,
    coolingUntil: row.coolingUntil,
    reviewedAt: row.reviewedAt || 0,
    reviewedBy: row.reviewedBy || '',
    note: row.note || '',
    executedAt: row.executedAt || 0,
  };
}

function userRow(row) {
  if (!row) return null;
  return {
    requestId: row.requestId,
    status: row.status,
    createdAt: row.createdAt,
    coolingUntil: row.coolingUntil,
  };
}

function active(row) {
  return row && (row.status === STATUS.PENDING || row.status === STATUS.APPROVED);
}

function find(rows, requestId) {
  const key = text(requestId, 160);
  return rows.find(row => row && row.requestId === key) || null;
}

function request(store, account, input = {}, auditFn) {
  const rows = ensureState(store);
  if (!account || !account.accountId || !account.uid) {
    throw Object.assign(new Error('当前没有可注销的登录账号'), { code: 'ACCOUNT_REQUIRED' });
  }
  if (account.disabled) {
    throw Object.assign(new Error('账号已经不可用'), { code: 'ACCOUNT_DISABLED' });
  }
  const old = rows.find(row => row && row.accountId === account.accountId && active(row));
  if (old) {
    throw Object.assign(new Error('账号注销申请已在处理中'), { code: 'ACCOUNT_DELETION_PENDING' });
  }
  const createdAt = Number(input.now) || Date.now();
  const row = {
    requestId: id(),
    tenantId: text(input.tenantId, 128) || 'kaimaila',
    orgId: text(input.orgId, 128) || 'kaimaila',
    accountId: text(account.accountId, 128),
    uid: text(account.uid, 128),
    publicId: text(account.publicId, 64),
    status: STATUS.PENDING,
    createdAt,
    coolingUntil: createdAt + COOLING_MS,
    reviewedAt: 0,
    reviewedBy: '',
    note: text(input.note, 500),
    executedAt: 0,
  };
  rows.push(row);
  if (rows.length > 5000) rows.splice(0, rows.length - 5000);
  if (typeof auditFn === 'function') {
    auditFn('account_deletion_requested', 'info', input.ws, {
      requestId: row.requestId, accountId: row.accountId, uid: row.uid,
    });
  }
  return clone(userRow(row));
}

function status(store, accountId) {
  const rows = ensureState(store);
  const row = rows.slice().reverse().find(item => item && item.accountId === text(accountId, 128) && active(item));
  return clone(userRow(row));
}

function cancel(store, account, requestId, auditFn, ws) {
  const rows = ensureState(store);
  const row = find(rows, requestId);
  if (!row || row.accountId !== text(account && account.accountId, 128)) {
    throw Object.assign(new Error('注销申请不存在'), { code: 'ACCOUNT_DELETION_NOT_FOUND' });
  }
  if (!active(row)) throw Object.assign(new Error('该注销申请已结束'), { code: 'ACCOUNT_DELETION_CLOSED' });
  row.status = STATUS.CANCELLED;
  row.updatedAt = Date.now();
  if (typeof auditFn === 'function') {
    auditFn('account_deletion_cancelled', 'info', ws, {
      requestId: row.requestId, accountId: row.accountId, uid: row.uid,
    });
  }
  return clone(userRow(row));
}

function list(actor, store, filter = {}) {
  const rows = ensureState(store);
  RBAC.assertPermission(actor, RBAC.PERMISSIONS.PRIVACY_REQUEST_READ, {
    tenantId: actor.tenantId || '', orgId: actorOrg(actor), type: 'privacy_queue',
  });
  const wanted = text(filter.status, 32).toUpperCase();
  const wantedOrg = text(filter.orgId, 128);
  return rows.filter(row => row
    && (!wanted || row.status === wanted)
    && (!wantedOrg || row.orgId === wantedOrg)
    && (actor.global || (!actor.tenantId || row.tenantId === actor.tenantId)
      && (!actorOrg(actor) || row.orgId === actorOrg(actor))))
    .slice(-1000).reverse().map(publicRow);
}

function review(actor, store, requestId, decision, note, audit) {
  const rows = ensureState(store);
  const row = find(rows, requestId);
  if (!row) throw Object.assign(new Error('隐私请求不存在'), { code: 'PRIVACY_REQUEST_NOT_FOUND' });
  RBAC.assertPermission(actor, RBAC.PERMISSIONS.PRIVACY_REQUEST_REVIEW, resource(row));
  if (row.status !== STATUS.PENDING) {
    throw Object.assign(new Error('只有待审核请求可以审核'), { code: 'PRIVACY_REQUEST_NOT_PENDING' });
  }
  const next = text(decision, 32).toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(next)) {
    throw Object.assign(new Error('审核结论必须是 APPROVE 或 REJECT'), { code: 'PRIVACY_DECISION_INVALID' });
  }
  row.status = next === 'APPROVE' ? STATUS.APPROVED : STATUS.REJECTED;
  row.reviewedAt = Date.now();
  row.reviewedBy = text(actor.adminId, 128);
  row.note = text(note, 500);
  if (audit && typeof audit.append === 'function') {
    audit.append({ action: 'privacy.deletion.reviewed', actor,
      target: { type: 'privacy_request', id: row.requestId },
      metadata: { decision: next, status: row.status } });
  }
  return clone(publicRow(row));
}

function execute(actor, store, requestId, options = {}) {
  const rows = ensureState(store);
  const row = find(rows, requestId);
  if (!row) throw Object.assign(new Error('隐私请求不存在'), { code: 'PRIVACY_REQUEST_NOT_FOUND' });
  RBAC.assertPermission(actor, RBAC.PERMISSIONS.PRIVACY_REQUEST_EXECUTE, resource(row));
  if (row.status !== STATUS.APPROVED) {
    throw Object.assign(new Error('只有审核通过的请求可以执行'), { code: 'PRIVACY_REQUEST_NOT_APPROVED' });
  }
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const now = Number(clock()) || Date.now();
  if (now < Number(row.coolingUntil)) {
    throw Object.assign(new Error('注销冷静期尚未结束'), { code: 'PRIVACY_COOLING_PERIOD', coolingUntil: row.coolingUntil });
  }
  if (typeof options.anonymize !== 'function') {
    throw Object.assign(new Error('缺少服务端匿名化执行器'), { code: 'PRIVACY_EXECUTOR_MISSING' });
  }
  const result = options.anonymize(row, now) || {};
  row.status = STATUS.EXECUTED;
  row.executedAt = now;
  row.updatedAt = now;
  if (options.audit && typeof options.audit.append === 'function') {
    options.audit.append({ action: 'privacy.deletion.executed', actor,
      target: { type: 'privacy_request', id: row.requestId },
      metadata: { status: row.status, retainedLedger: true } });
  }
  return { ...clone(publicRow(row)), anonymized: true, retainedLedger: true, result };
}

module.exports = { COOLING_MS, STATUS, ensureState, request, status, cancel, list, review, execute };
