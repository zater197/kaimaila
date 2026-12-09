/* 客服工单闭环：角色隔离、领取冲突、标准解决码和审计。 */
'use strict';

const assert = require('assert');
const Audit = require('./admin_audit');
const RBAC = require('./admin_rbac');
const { SupportTickets, STATUS } = require('./support_tickets');

function actor(adminId, roles, extra = {}) {
  return { adminId, roles, tenantId: 'tenant-a', orgIds: ['org-a'], ...extra };
}

const state = { platform: { ops: { supportTickets: [] } } };
const audit = Audit.create({ clock: () => 1700000000000 });
let now = 1700000000000;
const tickets = new SupportTickets({ state, audit, clock: () => now });
const created = tickets.create({ userId: 'u-1', tenantId: 'tenant-a', orgId: 'org-a', category: 'payment', subject: '充值不到账', description: '私密描述不应进入审计', requestId: 'support-request-1' });
const duplicateTicket = tickets.create({ userId: 'u-1', tenantId: 'tenant-a', orgId: 'org-a', category: 'payment', subject: '重复提交', description: '不应产生第二张工单', requestId: 'support-request-1' });
assert.strictEqual(duplicateTicket.duplicate, true);
assert.strictEqual(duplicateTicket.ticketId, created.ticketId);
const cs1 = actor('cs-1', ['customer_service']);
const cs2 = actor('cs-2', ['customer_service']);
const superAdmin = actor('root', ['super_admin'], { global: true });
assert.strictEqual(tickets.list(cs1).length, 1);
assert.strictEqual(tickets.claim(cs1, created.ticketId).status, STATUS.IN_PROGRESS);
assert.throws(() => tickets.claim(cs2, created.ticketId), (e) => e.code === 'TICKET_ASSIGNED');
assert.throws(() => tickets.update(cs1, created.ticketId, { status: STATUS.RESOLVED }), (e) => e.code === 'RESOLUTION_CODE_REQUIRED');
now += 1000;
const resolved = tickets.update(cs1, created.ticketId, { status: STATUS.RESOLVED, resolutionCode: 'PAYMENT_CHECK' });
assert.strictEqual(resolved.status, STATUS.RESOLVED);
assert.strictEqual(tickets.list(cs2).length, 0);
assert.strictEqual(tickets.list(superAdmin).length, 1);
assert.strictEqual(JSON.stringify(audit.all()).includes('私密描述'), false);
assert.ok(audit.query({ action: 'support.ticket.updated' }).length >= 1);
console.log('ops_support tests: 8/8');
