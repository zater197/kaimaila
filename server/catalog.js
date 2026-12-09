/*
 * 后台商品目录与版本发布模型。
 *
 * 目录只保存 SKU 配置和资源引用，不保存二进制文件，也不提供任何客户端
 * 协议。Android/用户端未来只能通过受控的服务端读模型拿到“当前可展示”的
 * 商品快照；后台写操作必须经过 RBAC，所有状态变化都会产生审计事件。
 */
'use strict';

const crypto = require('crypto');
const RBAC = require('./admin_rbac');
const Audit = require('./admin_audit');

const SKU_TYPES = Object.freeze({
  GIFT: 'gift',
  AVATAR_FRAME: 'avatar_frame',
  BANNER: 'banner',
  MOUNT: 'mount',
  RING: 'ring',
  AURA: 'aura',
  TITLE: 'title',
  ROOM_THEME: 'room_theme',
  ENTRY_EFFECT: 'entry_effect',
});

const SKU_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  IN_REVIEW: 'IN_REVIEW',
  REJECTED: 'REJECTED',
  APPROVED: 'APPROVED',
  PUBLISHED: 'PUBLISHED',
  OFFLINE: 'OFFLINE',
});

const RELEASE_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SCHEDULED: 'SCHEDULED',
  ACTIVE: 'ACTIVE',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
});

class CatalogError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
    this.detail = detail || {};
  }
}

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function required(value, field) {
  const result = text(value);
  if (!result) throw new CatalogError('INVALID_INPUT', `${field}不能为空`, { field });
  return result;
}

function uniqueText(value, max = 256) {
  const list = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(list.map((item) => text(item, max)).filter(Boolean))].slice(0, 100);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function stableHash(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function defaultIdFactory(prefix) {
  if (typeof crypto.randomUUID === 'function') return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

function normalizeAssets(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output = {};
  for (const [key, item] of Object.entries(value).slice(0, 30)) {
    const name = text(key, 64);
    const asset = text(item, 512);
    if (name && asset && !/^data:/i.test(asset)) output[name] = asset;
  }
  return output;
}

function normalizeGray(value) {
  const source = value && typeof value === 'object' ? value : {};
  const percentage = Number(source.percentage == null ? 100 : source.percentage);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new CatalogError('INVALID_GRAY', '灰度百分比必须在 0 到 100 之间');
  }
  return {
    percentage: Math.round(percentage * 100) / 100,
    userIds: uniqueText(source.userIds, 128),
    roomIds: uniqueText(source.roomIds, 128),
    orgIds: uniqueText(source.orgIds, 128),
    appVersions: uniqueText(source.appVersions, 64),
  };
}

function normalizePrice(value) {
  if (value == null) return { currency: 'DIAMOND', amount: 0 };
  if (typeof value === 'number') return { currency: 'DIAMOND', amount: Math.max(0, Math.floor(value)) };
  const source = value && typeof value === 'object' ? value : {};
  const amount = Number(source.amount);
  if (!Number.isInteger(amount) || amount < 0 || amount > 1000000000) {
    throw new CatalogError('INVALID_PRICE', '商品价格必须是非负整数');
  }
  return { currency: text(source.currency, 32) || 'DIAMOND', amount };
}

function resourceForSku(sku) {
  return { id: sku.skuId, tenantId: sku.tenantId, orgId: sku.orgId, type: 'sku' };
}

function resourceForRelease(release) {
  return { id: release.releaseId, tenantId: release.tenantId, orgId: release.orgId, type: 'catalog_release' };
}

function ensureType(type) {
  const value = text(type, 64);
  if (!Object.values(SKU_TYPES).includes(value)) {
    throw new CatalogError('INVALID_SKU_TYPE', `不支持的商品类型: ${value}`);
  }
  return value;
}

class Catalog {
  constructor(options = {}) {
    this.clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
    this.audit = options.audit && typeof options.audit.append === 'function' ? options.audit : Audit.defaultLog;
    this.idFactory = typeof options.idFactory === 'function'
      ? options.idFactory
      : (prefix) => defaultIdFactory(prefix);
    this.skus = new Map();
    this.releases = new Map();
  }

  _now(value) {
    const at = value == null ? this.clock() : Number(value);
    if (!Number.isFinite(at)) throw new CatalogError('INVALID_TIME', '时间无效');
    return at;
  }

  _id(prefix) {
    return text(this.idFactory(prefix), 160) || defaultIdFactory(prefix);
  }

  _audit(action, actor, target, metadata, at) {
    return this.audit.append({
      action,
      actor,
      targetType: target && target.type,
      targetId: target && target.id,
      metadata,
      at,
    });
  }

  _must(actor, permission, resource) {
    return RBAC.assertPermission(actor, permission, resource);
  }

  createSku(input = {}) {
    const actor = input.actor;
    const tenantId = required(input.tenantId, 'tenantId');
    const orgId = required(input.orgId, 'orgId');
    const type = ensureType(input.type);
    const name = required(input.name, 'name');
    this._must(actor, RBAC.PERMISSIONS.CATALOG_WRITE, { tenantId, orgId, type: 'sku' });
    const now = this._now(input.now);
    const sku = {
      skuId: this._id('sku'),
      tenantId,
      orgId,
      type,
      name,
      description: text(input.description, 1000),
      price: normalizePrice(input.price),
      assets: normalizeAssets(input.assets),
      tags: uniqueText(input.tags, 64),
      metadata: normalizeAssets(input.metadata),
      status: SKU_STATUS.DRAFT,
      version: 1,
      review: { status: 'NOT_SUBMITTED', reason: '', by: '', at: 0 },
      releaseIds: [],
      createdBy: text(actor && (actor.adminId || actor.id), 128),
      updatedBy: text(actor && (actor.adminId || actor.id), 128),
      createdAt: now,
      updatedAt: now,
      publishedAt: 0,
      offlineAt: 0,
    };
    this.skus.set(sku.skuId, sku);
    this._audit('catalog.sku.created', actor, { type: 'sku', id: sku.skuId }, {
      skuType: sku.type, status: sku.status, version: sku.version,
    }, now);
    return clone(sku);
  }

  getSku(skuId) {
    const sku = this.skus.get(text(skuId, 160));
    return sku ? clone(sku) : null;
  }

  listSkus(filter = {}) {
    const status = text(filter.status, 32);
    const type = text(filter.type, 64);
    const orgId = text(filter.orgId, 128);
    return [...this.skus.values()]
      .filter((sku) => (!status || sku.status === status) && (!type || sku.type === type) && (!orgId || sku.orgId === orgId))
      .map(clone);
  }

  updateSku(input = {}) {
    const sku = this.skus.get(text(input.skuId, 160));
    if (!sku) throw new CatalogError('SKU_NOT_FOUND', '商品不存在');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_WRITE, resourceForSku(sku));
    if (![SKU_STATUS.DRAFT, SKU_STATUS.REJECTED].includes(sku.status)) {
      throw new CatalogError('INVALID_STATE', '只有草稿或被驳回的商品可以修改');
    }
    const patch = input.patch && typeof input.patch === 'object' ? input.patch : {};
    const allowed = ['name', 'description', 'price', 'assets', 'tags', 'metadata'];
    for (const field of allowed) {
      if (!(field in patch)) continue;
      if (field === 'name') sku.name = required(patch.name, 'name');
      else if (field === 'description') sku.description = text(patch.description, 1000);
      else if (field === 'price') sku.price = normalizePrice(patch.price);
      else if (field === 'assets') sku.assets = normalizeAssets(patch.assets);
      else if (field === 'metadata') sku.metadata = normalizeAssets(patch.metadata);
      else if (field === 'tags') sku.tags = uniqueText(patch.tags, 64);
    }
    const now = this._now(input.now);
    sku.version += 1;
    sku.updatedAt = now;
    sku.updatedBy = text(input.actor && (input.actor.adminId || input.actor.id), 128);
    sku.review = { status: 'NOT_SUBMITTED', reason: '', by: '', at: 0 };
    sku.status = SKU_STATUS.DRAFT;
    this._audit('catalog.sku.updated', input.actor, { type: 'sku', id: sku.skuId }, {
      status: sku.status, version: sku.version, changedFields: allowed.filter((field) => field in patch),
    }, now);
    return clone(sku);
  }

  submitReview(input = {}) {
    const sku = this.skus.get(text(input.skuId, 160));
    if (!sku) throw new CatalogError('SKU_NOT_FOUND', '商品不存在');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_SUBMIT, resourceForSku(sku));
    if (![SKU_STATUS.DRAFT, SKU_STATUS.REJECTED].includes(sku.status)) {
      throw new CatalogError('INVALID_STATE', '当前商品状态不能提交审核');
    }
    const now = this._now(input.now);
    sku.status = SKU_STATUS.IN_REVIEW;
    sku.review = { status: 'PENDING', reason: '', by: '', at: now };
    sku.updatedAt = now;
    sku.updatedBy = text(input.actor && (input.actor.adminId || input.actor.id), 128);
    this._audit('catalog.sku.submitted', input.actor, { type: 'sku', id: sku.skuId }, {
      status: sku.status, version: sku.version,
    }, now);
    return clone(sku);
  }

  reviewSku(input = {}) {
    const sku = this.skus.get(text(input.skuId, 160));
    if (!sku) throw new CatalogError('SKU_NOT_FOUND', '商品不存在');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_REVIEW, resourceForSku(sku));
    if (sku.status !== SKU_STATUS.IN_REVIEW) throw new CatalogError('INVALID_STATE', '只有审核中的商品可以审核');
    const decision = text(input.decision, 32).toUpperCase();
    if (!['APPROVE', 'REJECT'].includes(decision)) throw new CatalogError('INVALID_DECISION', '审核决定无效');
    const now = this._now(input.now);
    const reviewer = text(input.actor && (input.actor.adminId || input.actor.id), 128);
    if (decision === 'APPROVE') {
      sku.status = SKU_STATUS.APPROVED;
      sku.review = { status: 'APPROVED', reason: '', by: reviewer, at: now };
    } else {
      sku.status = SKU_STATUS.REJECTED;
      sku.review = { status: 'REJECTED', reason: text(input.reason, 500), by: reviewer, at: now };
    }
    sku.updatedAt = now;
    sku.updatedBy = reviewer;
    this._audit(`catalog.sku.review.${decision.toLowerCase()}`, input.actor, { type: 'sku', id: sku.skuId }, {
      status: sku.status, version: sku.version, reason: sku.review.reason,
    }, now);
    return clone(sku);
  }

  createRelease(input = {}) {
    const tenantId = required(input.tenantId, 'tenantId');
    const orgId = required(input.orgId, 'orgId');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_RELEASE_WRITE, { tenantId, orgId, type: 'catalog_release' });
    const skuIds = uniqueText(input.skuIds, 160);
    if (!skuIds.length) throw new CatalogError('INVALID_RELEASE', '发布批次至少需要一个 SKU');
    const missing = skuIds.filter((skuId) => !this.skus.has(skuId));
    if (missing.length) throw new CatalogError('SKU_NOT_FOUND', '发布批次包含不存在的 SKU', { missing });
    const notApproved = skuIds.filter((skuId) => {
      const sku = this.skus.get(skuId);
      return sku.status !== SKU_STATUS.APPROVED || sku.tenantId !== tenantId || sku.orgId !== orgId;
    });
    if (notApproved.length) throw new CatalogError('SKU_NOT_APPROVED', '只有同租户、同组织的已审核商品可以进入发布批次', { notApproved });
    const now = this._now(input.now);
    const effectiveAt = input.effectiveAt == null ? now : this._now(input.effectiveAt);
    const expiresAt = input.expiresAt == null ? 0 : this._now(input.expiresAt);
    if (expiresAt && expiresAt <= effectiveAt) throw new CatalogError('INVALID_TIME', '下线时间必须晚于生效时间');
    const release = {
      releaseId: this._id('rel'),
      batch: required(input.batch || input.version, 'batch'),
      tenantId,
      orgId,
      name: required(input.name, 'name'),
      version: text(input.version, 64) || text(input.batch, 64),
      skuIds,
      gray: normalizeGray(input.gray),
      effectiveAt,
      expiresAt,
      status: RELEASE_STATUS.DRAFT,
      createdBy: text(input.actor && (input.actor.adminId || input.actor.id), 128),
      createdAt: now,
      publishedAt: 0,
      updatedAt: now,
    };
    this.releases.set(release.releaseId, release);
    this._audit('catalog.release.created', input.actor, { type: 'catalog_release', id: release.releaseId }, {
      batch: release.batch, version: release.version, skuCount: release.skuIds.length,
      grayPercentage: release.gray.percentage, effectiveAt: release.effectiveAt,
    }, now);
    return clone(release);
  }

  getRelease(releaseId) {
    const release = this.releases.get(text(releaseId, 160));
    return release ? clone(release) : null;
  }

  listReleases(filter = {}) {
    const status = text(filter.status, 32);
    return [...this.releases.values()]
      .filter((release) => !status || release.status === status)
      .map(clone);
  }

  publishRelease(input = {}) {
    const release = this.releases.get(text(input.releaseId, 160));
    if (!release) throw new CatalogError('RELEASE_NOT_FOUND', '发布批次不存在');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_RELEASE_PUBLISH, resourceForRelease(release));
    if (release.status !== RELEASE_STATUS.DRAFT) throw new CatalogError('INVALID_STATE', '只有草稿发布批次可以发布');
    const now = this._now(input.now);
    const invalid = release.skuIds.filter((skuId) => {
      const sku = this.skus.get(skuId);
      return !sku || sku.status !== SKU_STATUS.APPROVED;
    });
    if (invalid.length) throw new CatalogError('SKU_NOT_APPROVED', '发布前发现未审核商品', { invalid });
    release.status = release.effectiveAt > now ? RELEASE_STATUS.SCHEDULED : RELEASE_STATUS.ACTIVE;
    release.publishedAt = now;
    release.updatedAt = now;
    for (const skuId of release.skuIds) {
      const sku = this.skus.get(skuId);
      if (!sku.releaseIds.includes(release.releaseId)) sku.releaseIds.push(release.releaseId);
      if (release.status === RELEASE_STATUS.ACTIVE) {
        sku.status = SKU_STATUS.PUBLISHED;
        sku.publishedAt = sku.publishedAt || now;
      }
      sku.updatedAt = now;
    }
    this._audit('catalog.release.published', input.actor, { type: 'catalog_release', id: release.releaseId }, {
      status: release.status, batch: release.batch, version: release.version,
      skuCount: release.skuIds.length, effectiveAt: release.effectiveAt,
    }, now);
    return clone(release);
  }

  _hasActiveReleaseForSku(skuId, at, excludedReleaseId) {
    for (const release of this.releases.values()) {
      if (release.releaseId === excludedReleaseId || release.status !== RELEASE_STATUS.ACTIVE) continue;
      if (!release.skuIds.includes(skuId) || release.effectiveAt > at) continue;
      if (!release.expiresAt || release.expiresAt > at) return true;
    }
    return false;
  }

  _refresh(now) {
    const at = this._now(now);
    for (const release of this.releases.values()) {
      if (release.status === RELEASE_STATUS.SCHEDULED && release.effectiveAt <= at) {
        release.status = RELEASE_STATUS.ACTIVE;
        release.updatedAt = at;
        for (const skuId of release.skuIds) {
          const sku = this.skus.get(skuId);
          if (sku && sku.status === SKU_STATUS.APPROVED) {
            sku.status = SKU_STATUS.PUBLISHED;
            sku.publishedAt = sku.publishedAt || at;
            sku.updatedAt = at;
          }
        }
        this._audit('catalog.release.activated', { adminId: 'system', roles: ['system'] }, {
          type: 'catalog_release', id: release.releaseId,
        }, { batch: release.batch, version: release.version }, at);
      }
      if (release.status === RELEASE_STATUS.ACTIVE && release.expiresAt && release.expiresAt <= at) {
        release.status = RELEASE_STATUS.EXPIRED;
        release.updatedAt = at;
        for (const skuId of release.skuIds) {
          const sku = this.skus.get(skuId);
          if (sku && sku.status === SKU_STATUS.PUBLISHED
            && !this._hasActiveReleaseForSku(skuId, at, release.releaseId)) {
            sku.status = SKU_STATUS.OFFLINE;
            sku.offlineAt = at;
            sku.updatedAt = at;
          }
        }
        this._audit('catalog.release.expired', { adminId: 'system', roles: ['system'] }, {
          type: 'catalog_release', id: release.releaseId,
        }, { batch: release.batch, version: release.version }, at);
      }
    }
    return at;
  }

  activateDueReleases(now) {
    this._refresh(now);
    return this.listReleases();
  }

  isInGray(release, subject = {}) {
    const gray = release && release.gray ? release.gray : normalizeGray({ percentage: 0 });
    const userId = text(subject.userId || subject.uid, 128);
    const roomId = text(subject.roomId, 128);
    const orgId = text(subject.orgId, 128);
    const appVersion = text(subject.appVersion, 64);
    if ((userId && gray.userIds.includes(userId)) || (roomId && gray.roomIds.includes(roomId))
      || (orgId && gray.orgIds.includes(orgId)) || (appVersion && gray.appVersions.includes(appVersion))) return true;
    if (gray.percentage <= 0) return false;
    if (gray.percentage >= 100) return true;
    const stableId = userId || roomId || text(subject.deviceId, 128);
    if (!stableId) return false;
    const bucket = parseInt(stableHash(`${release.releaseId}:${stableId}`).slice(0, 8), 16) % 10000;
    return bucket < Math.round(gray.percentage * 100);
  }

  visibleSkus(input = {}) {
    const now = this._refresh(input.now);
    const subject = input.subject && typeof input.subject === 'object' ? input.subject : {};
    const result = new Map();
    for (const release of this.releases.values()) {
      if (release.status !== RELEASE_STATUS.ACTIVE || release.effectiveAt > now) continue;
      if (release.expiresAt && release.expiresAt <= now) continue;
      if (subject.tenantId && release.tenantId !== text(subject.tenantId, 128)) continue;
      if (release.orgId && subject.orgId && release.orgId !== text(subject.orgId, 128)) continue;
      if (!this.isInGray(release, subject)) continue;
      for (const skuId of release.skuIds) {
        const sku = this.skus.get(skuId);
        if (sku && sku.status === SKU_STATUS.PUBLISHED) result.set(skuId, sku);
      }
    }
    return [...result.values()].map(clone);
  }

  offlineSku(input = {}) {
    const sku = this.skus.get(text(input.skuId, 160));
    if (!sku) throw new CatalogError('SKU_NOT_FOUND', '商品不存在');
    this._must(input.actor, RBAC.PERMISSIONS.CATALOG_OFFLINE, resourceForSku(sku));
    if (sku.status !== SKU_STATUS.PUBLISHED) throw new CatalogError('INVALID_STATE', '只有已发布商品可以下架');
    const now = this._now(input.now);
    sku.status = SKU_STATUS.OFFLINE;
    sku.offlineAt = now;
    sku.updatedAt = now;
    sku.updatedBy = text(input.actor && (input.actor.adminId || input.actor.id), 128);
    this._audit('catalog.sku.offline', input.actor, { type: 'sku', id: sku.skuId }, {
      reason: text(input.reason, 500), status: sku.status,
    }, now);
    return clone(sku);
  }
}

module.exports = {
  SKU_TYPES,
  SKU_STATUS,
  RELEASE_STATUS,
  CatalogError,
  Catalog,
  create: (options) => new Catalog(options),
};
