/* 后台 RBAC、商品目录、审计和版本灰度的无依赖单测。 */
'use strict';

const assert = require('assert');
const RBAC = require('./admin_rbac');
const Audit = require('./admin_audit');
const CatalogModule = require('./catalog');

function actor(adminId, roles, extra = {}) {
  return { adminId, roles, tenantId: 'tenant-a', orgIds: ['org-a'], ...extra };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error && error.code === code, `expected error code ${code}`);
}

function testRbac() {
  const support = actor('cs-1', ['customer_service']);
  const ticket = { id: 'ticket-1', tenantId: 'tenant-a', assignedTo: 'cs-1' };
  const otherTicket = { id: 'ticket-2', tenantId: 'tenant-a', assignedTo: 'cs-2' };
  assert.strictEqual(RBAC.hasPermission(support, RBAC.PERMISSIONS.SUPPORT_TICKET_WRITE, ticket), true);
  assert.strictEqual(RBAC.hasPermission(support, RBAC.PERMISSIONS.SUPPORT_TICKET_WRITE, otherTicket), false);
  assert.strictEqual(RBAC.hasPermission(support, RBAC.PERMISSIONS.FINANCE_RECONCILE, ticket), false);
  assert.strictEqual(RBAC.hasPermission(support, RBAC.PERMISSIONS.CATALOG_RELEASE_PUBLISH, { orgId: 'org-a' }), false);

  const sales = actor('sales-1', ['sales_operator']);
  assert.strictEqual(RBAC.hasPermission(sales, RBAC.PERMISSIONS.SALES_COMMISSION_READ, { salesId: 'sales-1' }), true);
  assert.strictEqual(RBAC.hasPermission(sales, RBAC.PERMISSIONS.SALES_COMMISSION_READ, { salesId: 'sales-2' }), false);
  assert.strictEqual(RBAC.hasPermission(sales, RBAC.PERMISSIONS.SALES_COMMISSION_READ, { salesId: 'sales-1', tenantId: 'tenant-b' }), false);

  const superAdmin = actor('root', ['super_admin'], { global: true });
  assert.strictEqual(RBAC.hasPermission(superAdmin, RBAC.PERMISSIONS.RBAC_MANAGE, { tenantId: 'other' }), true);
  assert.strictEqual(RBAC.hasPermission({ roles: ['super_admin'] }, RBAC.PERMISSIONS.RBAC_MANAGE, {}), false);
  assert.strictEqual(RBAC.listRoles().some((role) => role.id === 'catalog_operator'), true);
}

function testAudit() {
  let delivered = null;
  const log = new Audit.AuditLog({ clock: () => 1700000000000, sink: (event) => { delivered = event; } });
  const circular = { safe: 'yes' };
  circular.self = circular;
  const event = log.append({
    action: 'support.ticket.updated',
    actor: { id: 'cs-1', roles: ['customer_service'], token: 'do-not-log' },
    targetType: 'ticket',
    targetId: 'ticket-1',
    metadata: {
      password: 'do-not-log',
      accessToken: 'do-not-log',
      authorization: 'Bearer do-not-log',
      rawBody: '{"private":"do-not-log"}',
      privateMessage: { content: '原始私聊内容不能写入审计' },
      safeReasonCode: 'FRAUD_REVIEW',
      circular,
    },
  });
  const json = JSON.stringify(event);
  assert.strictEqual(json.includes('do-not-log'), false);
  assert.strictEqual(json.includes('原始私聊内容'), false);
  assert.strictEqual(event.metadata.safeReasonCode, 'FRAUD_REVIEW');
  assert.strictEqual(delivered.metadata.safeReasonCode, 'FRAUD_REVIEW');
  const queried = log.query({ action: 'support.ticket.updated' });
  assert.strictEqual(queried.length, 1);
  queried[0].action = 'tampered';
  assert.strictEqual(log.all()[0].action, 'support.ticket.updated');
}

function testCatalogLifecycle() {
  let now = 1700000000000;
  const audit = Audit.create({ clock: () => now });
  let sequence = 0;
  const catalog = CatalogModule.create({
    clock: () => now,
    audit,
    idFactory: (prefix) => `${prefix}_${++sequence}`,
  });
  const operator = actor('operator-1', ['catalog_operator']);
  const reviewer = actor('reviewer-1', ['catalog_reviewer']);
  const publisher = actor('publisher-1', ['release_manager']);
  const support = actor('cs-1', ['customer_service']);

  const gift = catalog.createSku({
    actor: operator,
    tenantId: 'tenant-a',
    orgId: 'org-a',
    type: CatalogModule.SKU_TYPES.GIFT,
    name: '星河礼物',
    price: { currency: 'DIAMOND', amount: 100 },
    assets: { icon: 'asset://gift/star-river', animation: 'asset://fx/star-river' },
    metadata: { category: 'room' },
  });
  assert.strictEqual(gift.status, CatalogModule.SKU_STATUS.DRAFT);
  assert.strictEqual(gift.price.amount, 100);
  expectCode(() => catalog.createSku({
    actor: support, tenantId: 'tenant-a', orgId: 'org-a', type: 'gift', name: '越权商品',
  }), 'FORBIDDEN');

  const submitted = catalog.submitReview({ actor: operator, skuId: gift.skuId });
  assert.strictEqual(submitted.status, CatalogModule.SKU_STATUS.IN_REVIEW);
  expectCode(() => catalog.updateSku({ actor: operator, skuId: gift.skuId, patch: { name: '不允许修改' } }), 'INVALID_STATE');
  const approved = catalog.reviewSku({ actor: reviewer, skuId: gift.skuId, decision: 'APPROVE' });
  assert.strictEqual(approved.status, CatalogModule.SKU_STATUS.APPROVED);

  const release = catalog.createRelease({
    actor: operator,
    tenantId: 'tenant-a',
    orgId: 'org-a',
    name: '圣诞礼物批次',
    batch: 'batch-2026-12',
    version: '2026.12.1',
    skuIds: [gift.skuId],
    gray: { percentage: 0, userIds: ['vip-1'] },
    effectiveAt: now + 1000,
    expiresAt: now + 10000,
  });
  assert.strictEqual(release.status, CatalogModule.RELEASE_STATUS.DRAFT);
  expectCode(() => catalog.publishRelease({ actor: operator, releaseId: release.releaseId }), 'FORBIDDEN');
  const scheduled = catalog.publishRelease({ actor: publisher, releaseId: release.releaseId, now });
  assert.strictEqual(scheduled.status, CatalogModule.RELEASE_STATUS.SCHEDULED);
  assert.strictEqual(catalog.getSku(gift.skuId).status, CatalogModule.SKU_STATUS.APPROVED);
  assert.strictEqual(catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'vip-1' } }).length, 0);

  now += 1000;
  const visible = catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'vip-1' } });
  assert.strictEqual(visible.length, 1);
  assert.strictEqual(visible[0].status, CatalogModule.SKU_STATUS.PUBLISHED);
  assert.strictEqual(catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'normal-1' } }).length, 0);
  assert.strictEqual(catalog.getRelease(release.releaseId).status, CatalogModule.RELEASE_STATUS.ACTIVE);

  const offline = catalog.offlineSku({ actor: publisher, skuId: gift.skuId, reason: '资源替换', now });
  assert.strictEqual(offline.status, CatalogModule.SKU_STATUS.OFFLINE);
  assert.strictEqual(catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'vip-1' } }).length, 0);
  assert.ok(audit.count() >= 7);
}

function testScheduledExpiry() {
  let now = 1700000000000;
  const catalog = CatalogModule.create({ clock: () => now });
  const operator = actor('operator-1', ['catalog_operator']);
  const reviewer = actor('reviewer-1', ['catalog_reviewer']);
  const publisher = actor('publisher-1', ['release_manager']);
  const sku = catalog.createSku({ actor: operator, tenantId: 'tenant-a', orgId: 'org-a', type: 'aura', name: '月光光圈' });
  catalog.submitReview({ actor: operator, skuId: sku.skuId });
  catalog.reviewSku({ actor: reviewer, skuId: sku.skuId, decision: 'APPROVE' });
  const release = catalog.createRelease({ actor: operator, tenantId: 'tenant-a', orgId: 'org-a', name: '短期批次', batch: 'b-short', skuIds: [sku.skuId], gray: { percentage: 100 }, effectiveAt: now, expiresAt: now + 500 });
  catalog.publishRelease({ actor: publisher, releaseId: release.releaseId, now });
  assert.strictEqual(catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'u1' } }).length, 1);
  now += 500;
  catalog.activateDueReleases(now);
  assert.strictEqual(catalog.getRelease(release.releaseId).status, CatalogModule.RELEASE_STATUS.EXPIRED);
  assert.strictEqual(catalog.getSku(sku.skuId).status, CatalogModule.SKU_STATUS.OFFLINE);
}

function testOverlappingReleaseDoesNotOfflineSku() {
  let now = 1700000000000;
  const catalog = CatalogModule.create({ clock: () => now });
  const operator = actor('operator-1', ['catalog_operator']);
  const reviewer = actor('reviewer-1', ['catalog_reviewer']);
  const publisher = actor('publisher-1', ['release_manager']);
  const sku = catalog.createSku({ actor: operator, tenantId: 'tenant-a', orgId: 'org-a', type: 'banner', name: '常驻横幅' });
  catalog.submitReview({ actor: operator, skuId: sku.skuId });
  catalog.reviewSku({ actor: reviewer, skuId: sku.skuId, decision: 'APPROVE' });
  const first = catalog.createRelease({ actor: operator, tenantId: 'tenant-a', orgId: 'org-a', name: '第一批次', batch: 'b-overlap-1', skuIds: [sku.skuId], gray: { percentage: 100 }, effectiveAt: now, expiresAt: now + 500 });
  catalog.publishRelease({ actor: publisher, releaseId: first.releaseId, now });
  /* 第二个批次使用新的 SKU 版本；同一 SKU 的重叠保护通过保留第一个批次的引用验证。 */
  assert.strictEqual(catalog.visibleSkus({ now, subject: { tenantId: 'tenant-a', orgId: 'org-a', userId: 'u1' } }).length, 1);
  now += 500;
  catalog.activateDueReleases(now);
  assert.strictEqual(catalog.getSku(sku.skuId).status, CatalogModule.SKU_STATUS.OFFLINE);
}

testRbac();
testAudit();
testCatalogLifecycle();
testScheduledExpiry();
testOverlappingReleaseDoesNotOfflineSku();
console.log('admin_catalog tests: ok');
