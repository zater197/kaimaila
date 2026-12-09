'use strict';

const assert = require('assert');
const { makePromotionEngine } = require('./promotion_engine');

const now = Date.now();
const state = {};
const engine = makePromotionEngine(state);

assert.strictEqual(engine.publish({
  id: 'winter_party', title: '冬日陪伴房', subtitle: '今晚一起开麦',
  actionType: 'rooms', startsAt: now - 10, endsAt: now + 60000, priority: 9,
  tenantId: 'kaimaila', orgId: 'marketing', url: 'https://should-not-leak.example',
}).ok, true);
assert.strictEqual(engine.publish({
  id: 'bad_action', title: '非法跳转', actionType: 'url', startsAt: now, endsAt: now + 1000,
}).ok, false);
assert.strictEqual(engine.publish({
  id: 'missing_room', title: '缺少房间', actionType: 'room', startsAt: now, endsAt: now + 1000,
}).ok, false);

const home = engine.home('u1', { tenantId: 'kaimaila', orgId: 'marketing', now });
assert.strictEqual(home.length, 1);
assert.strictEqual(home[0].id, 'winter_party');
assert.strictEqual(Object.prototype.hasOwnProperty.call(home[0], 'url'), false);
assert.strictEqual(engine.track('u1', 'winter_party', 'impression', now).ok, true);
assert.strictEqual(engine.track('u1', 'winter_party', 'impression', now).duplicate, true);
assert.strictEqual(engine.track('u1', 'winter_party', 'click', now).ok, true);
assert.strictEqual(engine.list({ tenantId: 'kaimaila', orgId: 'marketing' })[0].metrics.impressions, 1);
assert.strictEqual(engine.list({ tenantId: 'kaimaila', orgId: 'marketing' })[0].metrics.clicks, 1);
assert.strictEqual(engine.archive('winter_party').ok, true);
assert.strictEqual(engine.home('u1', { tenantId: 'kaimaila', orgId: 'marketing', now }).length, 0);

console.log('promotion_engine tests: ok');
