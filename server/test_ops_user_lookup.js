/* 运营用户摘要：权限上下文和隐私最小投影回归。 */
'use strict';

const assert = require('assert');
const { OpsCenter } = require('./ops_center');
const PublicId = require('./public_id');

const store = {
  state: {
    users: { u2: { name: '测试用户', avatar: 'avatar://one', lastSeen: 1234 } },
    reports: [],
    platform: {
      accounts: {
        account_2: {
          uid: 'u2', accountId: 'account_2', name: '测试用户',
          createdAt: 1000, identityBindings: { phone: { hash: 'never-project' } },
        },
      },
      profiles: {
        u2: { name: '测试用户', gender: 'male', birthDate: '2000-01-01' },
      },
    },
  },
  saveSoon() {},
};
const ops = new OpsCenter(store);
const publicId = PublicId.ensure(store, 'u2', 1000);
store.state.reports.push({ reportId: 'r1', targetPublicId: publicId, status: 'open' });

const root = { adminId: 'root', roles: ['super_admin'], global: true };
const rootView = ops.lookupUser(root, publicId);
assert.strictEqual(rootView.publicId, publicId);
assert.strictEqual(rootView.name, '测试用户');
assert.strictEqual(rootView.status, 'active');
assert.strictEqual(rootView.openReportCount, 1);
assert.deepStrictEqual(rootView.identityProviders, ['phone']);
assert.ok(!Object.prototype.hasOwnProperty.call(rootView, 'birthDate'));
assert.ok(!Object.prototype.hasOwnProperty.call(rootView, 'diamonds'));
assert.ok(!Object.prototype.hasOwnProperty.call(rootView, 'uid'));

const ticket = ops.openTicket({
  userId: 'u2', orgId: 'kaimaila', category: 'account', subject: '登录问题',
});
const customerService = {
  adminId: 'cs-1', roles: ['customer_service'],
  tenantId: 'kaimaila', orgIds: ['kaimaila'],
};
assert.throws(() => ops.lookupUser(customerService, publicId), error => error && error.code === 'USER_CONTEXT_REQUIRED');
const csView = ops.lookupUser(customerService, publicId, ticket.ticketId);
assert.strictEqual(csView.publicId, publicId);
assert.ok(!Object.prototype.hasOwnProperty.call(csView, 'openReportCount'));

const otherTicket = ops.openTicket({
  userId: 'u3', orgId: 'kaimaila', category: 'account', subject: '其他用户',
});
assert.throws(() => ops.lookupUser(customerService, publicId, otherTicket.ticketId),
  error => error && error.code === 'USER_SCOPE_FORBIDDEN');
assert.throws(() => ops.lookupUser(root, '999999'), error => error && error.code === 'USER_NOT_FOUND');

console.log('ops_user_lookup tests: ok');
