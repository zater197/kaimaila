'use strict';

const assert = require('assert');
const Privacy = require('./account_privacy');
const Account = require('./account');
const { OpsCenter } = require('./ops_center');

const store = {
  state: {
    users: { u1: { name: '隐私测试', avatar: 'data:image/jpeg;base64,old', publicId: 'KM000001' } },
    notifications: { u1: [{ id: 1 }] },
    platform: {
      profiles: { u1: { bio: 'private' } },
      accounts: {},
      ops: { accountDeletionRequests: [] },
      walletBuckets: { u1: { diamond: 1234 } },
      orders: { order1: { uid: 'u1', amount: 99 } },
    },
  },
  saveSoon() {},
};
const rec = {
  accountId: 'a1', uid: 'u1', loginId: 'person@example.com', publicId: 'KM000001',
  name: '隐私测试', passwordVerifier: 'scrypt-secret', identityBindings: { wechat: { hash: 'x' } },
  sessions: [{ tokenHash: 'hash' }], disabled: false,
};
store.state.platform.accounts[rec.loginId] = rec;

const root = { adminId: 'root', roles: ['super_admin'], global: true };
const privacy = { adminId: 'privacy-1', roles: ['privacy_operator'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const customer = { adminId: 'cs-1', roles: ['customer_service'], tenantId: 'kaimaila', orgIds: ['kaimaila'] };
const otherOrg = { adminId: 'privacy-2', roles: ['privacy_operator'], tenantId: 'kaimaila', orgIds: ['other'] };

const created = Privacy.request(store, rec, { tenantId: 'kaimaila', orgId: 'kaimaila', now: Date.now() });
assert.strictEqual(created.status, 'PENDING');
assert.ok(created.coolingUntil > created.createdAt);
assert.strictEqual(Object.prototype.hasOwnProperty.call(created, 'accountId'), false);
assert.throws(() => Privacy.request(store, rec, { now: created.createdAt + 1 }), e => e.code === 'ACCOUNT_DELETION_PENDING');
assert.strictEqual(Privacy.list(customer, store).length, 1);
assert.strictEqual(Privacy.list(otherOrg, store).length, 0);

const ops = new OpsCenter(store);
assert.strictEqual(ops.reviewPrivacyRequest(privacy, created.requestId, 'APPROVE', '身份已核验').status, 'APPROVED');
assert.throws(() => ops.executePrivacyRequest(privacy, created.requestId), e => e.code === 'PRIVACY_COOLING_PERIOD');
const row = store.state.platform.ops.accountDeletionRequests[0];
row.coolingUntil = Date.now() - 1;
const executed = ops.executePrivacyRequest(privacy, created.requestId);
assert.strictEqual(executed.status, 'EXECUTED');
assert.strictEqual(executed.retainedLedger, true);
assert.strictEqual(rec.disabled, true);
assert.strictEqual(rec.name, '已注销用户');
assert.strictEqual(store.state.users.u1.name, '已注销用户');
assert.strictEqual(store.state.users.u1.avatar, '');
assert.strictEqual(store.state.platform.walletBuckets.u1.diamond, 1234);
assert.ok(store.state.platform.orders.order1);
assert.strictEqual(store.state.platform.profiles.u1, undefined);
assert.strictEqual(store.state.notifications.u1, undefined);
assert.strictEqual(Account.locate(store, 'person@example.com'), null);
assert.ok(Account.locate(store, 'deleted_a1'));
assert.ok(ops.auditQuery(root).some(x => x.action === 'privacy.deletion.executed'));
console.log('privacy_request tests: ok');
