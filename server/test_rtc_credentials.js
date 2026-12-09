'use strict';

const assert = require('assert');
const crypto = require('crypto');
const RtcCredentials = require('./rtc_credentials');

const env = { TURN_URL: 'turn:voice.example.test:3478', TURN_SHARED_SECRET: 'unit-secret', TURN_TTL_SECONDS: '900' };
const a = RtcCredentials.forSession('u-100', env, 1700000000);
assert.strictEqual(a.mode, 'shared_secret');
assert.strictEqual(a.expiresAt, 1700000900);
assert.strictEqual(a.turnUser, '1700000900:u-100');
assert.strictEqual(a.turnCred, crypto.createHmac('sha1', env.TURN_SHARED_SECRET).update(a.turnUser).digest('base64'));
const b = RtcCredentials.forSession('u-101', env, 1700000000);
assert.notStrictEqual(a.turnCred, b.turnCred);
const off = RtcCredentials.forSession('u-100', {}, 1700000000);
assert.strictEqual(off.mode, 'off');
const legacy = RtcCredentials.forSession('u-100', { TURN_URL: env.TURN_URL, TURN_USER: 'legacy', TURN_CRED: 'legacy-secret' }, 1700000000);
assert.strictEqual(legacy.mode, 'static_compat');
assert.strictEqual(legacy.expiresAt, 0);
console.log('rtc_credentials tests: 4/4');
