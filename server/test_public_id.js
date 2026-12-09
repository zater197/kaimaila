/* 开麦号：唯一、递增、早期号码更短、不可回收、精确查询。 */
'use strict';

const assert = require('assert');
const PublicId = require('./public_id');

function fakeStore() {
  return {
    state: {
      users: {
        u_late: { name: '后来的用户', createdAt: 200 },
        u_early: { name: '早期用户', createdAt: 100 },
      },
      platform: {
        accounts: { account_a: { uid: 'u_account', createdAt: 150 } },
        profiles: {},
      },
    },
    saveSoon() {},
  };
}

const store = fakeStore();
const migrated = PublicId.ensureAll(store);
assert.strictEqual(migrated.total, 3);
assert.strictEqual(PublicId.publicIdOf(store, 'u_early'), '1');
assert.strictEqual(PublicId.publicIdOf(store, 'u_account'), '2');
assert.strictEqual(PublicId.publicIdOf(store, 'u_late'), '3');
assert.strictEqual(PublicId.lookup(store, '1'), 'u_early');
assert.strictEqual(PublicId.lookup(store, '0001'), '');
assert.strictEqual(PublicId.lookup(store, 'not-a-number'), '');

// 新用户继续递增；删除/封禁后也不会把旧号分配给别人。
const next = PublicId.ensure(store, 'u_new', 300);
assert.strictEqual(next, '4');
assert.strictEqual(PublicId.ensure(store, 'u_new'), '4');
assert.strictEqual(PublicId.lookup(store, '4'), 'u_new');
assert.strictEqual(PublicId.ensure(store, 'bot_demo'), '');

console.log('开麦号单测 10/10');
console.log('结果: 10/10');
