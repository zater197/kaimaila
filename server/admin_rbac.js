/*
 * 开麦啦后台 RBAC 最小领域模型。
 *
 * 这个文件只描述“谁可以对哪类后台资源做什么”，不连接 HTTP/WebSocket，
 * 也不读取客户端传来的 token。接入层应先完成管理员认证，再把可信的
 * principal 传给 authorize/assertPermission。
 */
'use strict';

const PERMISSIONS = Object.freeze({
  USER_READ_BASIC: 'user.read.basic',
  SUPPORT_TICKET_READ: 'support.ticket.read',
  SUPPORT_TICKET_CLAIM: 'support.ticket.claim',
  SUPPORT_TICKET_WRITE: 'support.ticket.write',
  PRIVACY_REQUEST_READ: 'privacy.request.read',
  PRIVACY_REQUEST_REVIEW: 'privacy.request.review',
  PRIVACY_REQUEST_EXECUTE: 'privacy.request.execute',
  REPORT_READ: 'report.read',
  REPORT_WRITE: 'report.write',
  REPORT_CLAIM: 'report.claim',
  CASE_READ: 'case.read',
  CASE_CLAIM: 'case.claim',
  CASE_WRITE: 'case.write',
  CASE_ESCALATE: 'case.escalate',
  EVIDENCE_WRITE: 'case.evidence.write',
  APPEAL_READ: 'appeal.read',
  APPEAL_CLAIM: 'appeal.claim',
  APPEAL_REVIEW: 'appeal.review',
  MODERATION_ACTION: 'moderation.action',
  USER_MODERATE: 'user.moderate',
  CONTENT_REVIEW: 'content.review',
  ROOM_READ: 'room.read',
  ROOM_MODERATE: 'room.moderate',
  CATALOG_READ: 'catalog.sku.read',
  CATALOG_WRITE: 'catalog.sku.write',
  CATALOG_SUBMIT: 'catalog.sku.submit',
  CATALOG_REVIEW: 'catalog.sku.review',
  CATALOG_OFFLINE: 'catalog.sku.offline',
  CATALOG_RELEASE_READ: 'catalog.release.read',
  CATALOG_RELEASE_WRITE: 'catalog.release.write',
  CATALOG_RELEASE_PUBLISH: 'catalog.release.publish',
  ASSET_WRITE: 'catalog.asset.write',
  CAMPAIGN_READ: 'campaign.read',
  CAMPAIGN_WRITE: 'campaign.write',
  CAMPAIGN_PUBLISH: 'campaign.publish',
  PROMOTION_READ: 'promotion.read',
  PROMOTION_WRITE: 'promotion.write',
  PROMOTION_PUBLISH: 'promotion.publish',
  APPROVAL_READ: 'approval.read',
  APPROVAL_REQUEST: 'approval.request',
  APPROVAL_APPROVE: 'approval.approve',
  APPROVAL_REJECT: 'approval.reject',
  RELATION_AUCTION_READ: 'relation.auction.read',
  RELATION_AUCTION_WRITE: 'relation.auction.write',
  RELATION_AUCTION_PUBLISH: 'relation.auction.publish',
  RELATION_AUCTION_SETTLE: 'relation.auction.settle',
  SALES_READ: 'sales.read',
  SALES_COMMISSION_READ: 'sales.commission.read',
  FINANCE_READ: 'finance.read',
  FINANCE_RECONCILE: 'finance.reconcile',
  FINANCE_COMMISSION_APPROVE: 'finance.commission.approve',
  AUDIT_READ: 'audit.read',
  SECURITY_ALERT_ACK: 'security.alert.ack',
  RBAC_MANAGE: 'rbac.manage',
  SYSTEM_CONFIG_PUBLISH: 'system.config.publish',
});

const SCOPES = Object.freeze({
  ALL: 'all',
  GLOBAL: 'global',
  TENANT: 'tenant',
  ORG: 'org',
  ASSIGNED: 'assigned',
  SELF: 'self',
  IDS: 'ids',
});

function grant(permission, scope) {
  return Object.freeze({ permission, scope });
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

/*
 * 角色刻意拆细：客服可以处理工单，但不能改商品；商品运营可以提交商品，
 * 但不能自己审核/发布；销售只能看自己的归因数据；财务不拥有游戏权限。
 */
const ROLE_DEFINITIONS = deepFreeze({
  customer_service: {
    label: '客服',
    grants: [
      grant(PERMISSIONS.USER_READ_BASIC, SCOPES.ASSIGNED),
      // 读取只限本组织的未分派/本人队列，具体过滤由工单领域模型执行。
      grant(PERMISSIONS.SUPPORT_TICKET_READ, SCOPES.ORG),
      grant(PERMISSIONS.SUPPORT_TICKET_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.SUPPORT_TICKET_WRITE, SCOPES.ASSIGNED),
      grant(PERMISSIONS.PRIVACY_REQUEST_READ, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_READ, SCOPES.ASSIGNED),
      grant(PERMISSIONS.REPORT_WRITE, SCOPES.ASSIGNED),
      grant(PERMISSIONS.REPORT_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_READ, SCOPES.ORG),
      grant(PERMISSIONS.CASE_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_WRITE, SCOPES.ASSIGNED),
      grant(PERMISSIONS.CASE_ESCALATE, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_READ, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.ROOM_READ, SCOPES.ORG),
    ],
  },
  content_moderator: {
    label: '内容审核员',
    grants: [
      grant(PERMISSIONS.USER_READ_BASIC, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_READ, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_READ, SCOPES.ORG),
      grant(PERMISSIONS.CASE_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.CASE_ESCALATE, SCOPES.ORG),
      grant(PERMISSIONS.EVIDENCE_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_READ, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_REVIEW, SCOPES.ORG),
      grant(PERMISSIONS.CONTENT_REVIEW, SCOPES.ORG),
      grant(PERMISSIONS.MODERATION_ACTION, SCOPES.ORG),
      grant(PERMISSIONS.USER_MODERATE, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REQUEST, SCOPES.ORG),
      grant(PERMISSIONS.ROOM_MODERATE, SCOPES.ORG),
      grant(PERMISSIONS.ROOM_READ, SCOPES.ORG),
    ],
  },
  privacy_operator: {
    label: '隐私管理员',
    grants: [
      grant(PERMISSIONS.USER_READ_BASIC, SCOPES.ORG),
      grant(PERMISSIONS.PRIVACY_REQUEST_READ, SCOPES.ORG),
      grant(PERMISSIONS.PRIVACY_REQUEST_REVIEW, SCOPES.ORG),
      grant(PERMISSIONS.PRIVACY_REQUEST_EXECUTE, SCOPES.ORG),
      grant(PERMISSIONS.AUDIT_READ, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REQUEST, SCOPES.ORG),
    ],
  },
  room_moderator: {
    label: '房间审核员',
    grants: [
      grant(PERMISSIONS.USER_READ_BASIC, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_READ, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.REPORT_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_READ, SCOPES.ORG),
      grant(PERMISSIONS.CASE_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.CASE_WRITE, SCOPES.ASSIGNED),
      grant(PERMISSIONS.CASE_ESCALATE, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_READ, SCOPES.ORG),
      grant(PERMISSIONS.APPEAL_CLAIM, SCOPES.ORG),
      grant(PERMISSIONS.ROOM_READ, SCOPES.ORG),
      grant(PERMISSIONS.ROOM_MODERATE, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REQUEST, SCOPES.ORG),
    ],
  },
  catalog_operator: {
    label: '商品运营',
    grants: [
      grant(PERMISSIONS.CATALOG_READ, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_SUBMIT, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_READ, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.ASSET_WRITE, SCOPES.ORG),
    ],
  },
  catalog_reviewer: {
    label: '商品审核员',
    grants: [
      grant(PERMISSIONS.CATALOG_READ, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_REVIEW, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_READ, SCOPES.ORG),
    ],
  },
  release_manager: {
    label: '发布管理员',
    grants: [
      grant(PERMISSIONS.CATALOG_READ, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_READ, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_PUBLISH, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_OFFLINE, SCOPES.ORG),
      grant(PERMISSIONS.SYSTEM_CONFIG_PUBLISH, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REQUEST, SCOPES.ORG),
    ],
  },
  activity_operator: {
    label: '活动运营',
    grants: [
      grant(PERMISSIONS.CAMPAIGN_READ, SCOPES.ORG),
      grant(PERMISSIONS.CAMPAIGN_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.CAMPAIGN_PUBLISH, SCOPES.ORG),
      grant(PERMISSIONS.PROMOTION_READ, SCOPES.ORG),
      grant(PERMISSIONS.PROMOTION_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.PROMOTION_PUBLISH, SCOPES.ORG),
      grant(PERMISSIONS.CATALOG_RELEASE_READ, SCOPES.ORG),
    ],
  },
  approval_officer: {
    label: '审批管理员',
    grants: [
      grant(PERMISSIONS.APPROVAL_READ, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_APPROVE, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REJECT, SCOPES.ORG),
    ],
  },
  relation_operator: {
    label: '关系运营',
    grants: [
      grant(PERMISSIONS.RELATION_AUCTION_READ, SCOPES.ORG),
      grant(PERMISSIONS.RELATION_AUCTION_WRITE, SCOPES.ORG),
      grant(PERMISSIONS.RELATION_AUCTION_PUBLISH, SCOPES.ORG),
    ],
  },
  sales_operator: {
    label: '销售',
    grants: [
      grant(PERMISSIONS.SALES_READ, SCOPES.SELF),
      grant(PERMISSIONS.SALES_COMMISSION_READ, SCOPES.SELF),
    ],
  },
  finance_operator: {
    label: '财务',
    grants: [
      grant(PERMISSIONS.FINANCE_READ, SCOPES.ORG),
      grant(PERMISSIONS.FINANCE_RECONCILE, SCOPES.ORG),
      grant(PERMISSIONS.FINANCE_COMMISSION_APPROVE, SCOPES.ORG),
      grant(PERMISSIONS.RELATION_AUCTION_SETTLE, SCOPES.ORG),
      grant(PERMISSIONS.APPROVAL_REQUEST, SCOPES.ORG),
    ],
  },
  auditor: {
    label: '审计员',
    grants: [grant(PERMISSIONS.AUDIT_READ, SCOPES.ORG), grant(PERMISSIONS.SECURITY_ALERT_ACK, SCOPES.ORG), grant(PERMISSIONS.CASE_READ, SCOPES.ORG), grant(PERMISSIONS.APPEAL_READ, SCOPES.ORG)],
  },
  super_admin: {
    label: '超级管理员',
    global: true,
    grants: [grant('*', SCOPES.GLOBAL)],
  },
});

class AuthorizationError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
    this.detail = detail || {};
  }
}

function text(value, max = 128) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function uniqueText(values, max = 128) {
  const input = Array.isArray(values) ? values : values == null ? [] : [values];
  return [...new Set(input.map((value) => text(value, max)).filter(Boolean))];
}

function normalizePrincipal(input) {
  const source = input && typeof input === 'object' ? input : {};
  const roles = uniqueText(source.roles || source.role, 64);
  return {
    adminId: text(source.adminId || source.id, 128),
    roles,
    tenantId: text(source.tenantId, 128),
    orgIds: uniqueText(source.orgIds || source.orgId, 128),
    allowedIds: uniqueText(source.allowedIds, 128),
    scope: source.scope && typeof source.scope === 'object'
      ? { kind: text(source.scope.kind, 32), ids: uniqueText(source.scope.ids, 128) }
      : { kind: '', ids: [] },
    global: source.global === true || roles.some((role) => ROLE_DEFINITIONS[role] && ROLE_DEFINITIONS[role].global),
  };
}

function getRole(role) {
  const name = text(role, 64);
  return ROLE_DEFINITIONS[name] || null;
}

function listRoles() {
  return Object.entries(ROLE_DEFINITIONS).map(([id, definition]) => ({
    id,
    label: definition.label,
    global: definition.global === true,
    grants: definition.grants.map((item) => ({ ...item })),
  }));
}

function hasPermissionName(granted, asked) {
  return granted === '*' || granted === asked
    || (granted.endsWith('.*') && asked.startsWith(granted.slice(0, -1)));
}

function resourceId(resource) {
  if (!resource || typeof resource !== 'object') return '';
  return text(resource.id || resource.resourceId || resource.targetId, 128);
}

function valueFromResource(resource, names) {
  for (const name of names) {
    const value = resource && resource[name];
    if (Array.isArray(value)) {
      const values = uniqueText(value);
      if (values.length) return values;
    } else if (value != null && text(value)) {
      return [text(value)];
    }
  }
  return [];
}

function principalScopeAllows(principal, resource) {
  if (principal.global) return true;
  const target = resource && typeof resource === 'object' ? resource : {};
  const principalTenant = principal.tenantId;
  const targetTenant = text(target.tenantId, 128);
  if (principalTenant && targetTenant && principalTenant !== targetTenant) return false;

  const principalScope = principal.scope && principal.scope.kind;
  if (principalScope === SCOPES.ORG) {
    const targetOrgs = valueFromResource(target, ['orgId', 'orgIds']);
    if (!targetOrgs.length || !targetOrgs.some((id) => principal.orgIds.includes(id))) return false;
  } else if (principalScope === SCOPES.IDS) {
    const id = resourceId(target);
    if (!id || !principal.scope.ids.includes(id)) return false;
  } else if (principalScope === SCOPES.ASSIGNED) {
    const assigned = valueFromResource(target, ['assignedTo', 'assigneeId', 'ownerId']);
    if (!assigned.includes(principal.adminId)) return false;
  } else if (principalScope === SCOPES.SELF) {
    const owner = valueFromResource(target, ['ownerId', 'uid', 'salesId', 'adminId']);
    if (!owner.includes(principal.adminId)) return false;
  }
  return true;
}

function scopeMatches(scope, principal, resource) {
  const target = resource && typeof resource === 'object' ? resource : {};
  const scopeName = scope || SCOPES.ALL;
  if (!principalScopeAllows(principal, target)) return false;
  if (principal.global && (scopeName === SCOPES.GLOBAL || scopeName === SCOPES.ALL)) return true;

  const targetTenant = text(target.tenantId, 128);
  if (scopeName === SCOPES.GLOBAL) return false;
  if (scopeName === SCOPES.ALL) return true;
  if (scopeName === SCOPES.TENANT) {
    return !!principal.tenantId && !!targetTenant && principal.tenantId === targetTenant;
  }
  if (scopeName === SCOPES.ORG) {
    const targetOrgs = valueFromResource(target, ['orgId', 'orgIds']);
    return targetOrgs.length > 0 && targetOrgs.some((id) => principal.orgIds.includes(id));
  }
  if (scopeName === SCOPES.ASSIGNED) {
    return valueFromResource(target, ['assignedTo', 'assigneeId']).includes(principal.adminId);
  }
  if (scopeName === SCOPES.SELF) {
    return valueFromResource(target, ['ownerId', 'uid', 'salesId', 'adminId']).includes(principal.adminId);
  }
  if (scopeName === SCOPES.IDS) {
    const id = resourceId(target);
    return !!id && principal.allowedIds.includes(id);
  }
  return false;
}

function authorize(input, permission, resource) {
  const principal = normalizePrincipal(input);
  const asked = text(permission, 128);
  if (!principal.adminId) return { allowed: false, reason: 'UNAUTHENTICATED', permission: asked };
  if (!asked) return { allowed: false, reason: 'INVALID_PERMISSION', permission: asked };

  for (const role of principal.roles) {
    const definition = ROLE_DEFINITIONS[role];
    if (!definition) continue;
    for (const item of definition.grants) {
      if (hasPermissionName(item.permission, asked) && scopeMatches(item.scope, principal, resource)) {
        return { allowed: true, reason: 'GRANTED', permission: asked, role, scope: item.scope };
      }
    }
  }
  return { allowed: false, reason: 'FORBIDDEN', permission: asked };
}

function hasPermission(input, permission, resource) {
  return authorize(input, permission, resource).allowed;
}

function assertPermission(input, permission, resource) {
  const result = authorize(input, permission, resource);
  if (!result.allowed) {
    const message = result.reason === 'UNAUTHENTICATED'
      ? '后台管理员身份无效'
      : `缺少后台权限: ${result.permission}`;
    throw new AuthorizationError(result.reason, message, result);
  }
  return result;
}

module.exports = {
  PERMISSIONS,
  SCOPES,
  ROLE_DEFINITIONS,
  AuthorizationError,
  normalizePrincipal,
  getRole,
  listRoles,
  authorize,
  hasPermission,
  assertPermission,
};
