/* 生产模式不能误用本机 JSON；本机模式保持可启动。 */
'use strict';

const assert = require('assert');
const Guard = require('./deployment_guard');

const previous = process.env.KM_PRODUCTION;
try {
  delete process.env.KM_PRODUCTION;
  const local = Guard.check();
  assert.strictEqual(local.ok, true);
  assert.strictEqual(local.mode, 'local');

  process.env.KM_PRODUCTION = '1';
  delete process.env.KM_PERSISTENCE_ADAPTER;
  const production = Guard.check();
  assert.strictEqual(production.ok, false);
  assert.strictEqual(production.code, 'production_persistence_unavailable');
  console.log('结果: 2/2');
} finally {
  if (previous == null) delete process.env.KM_PRODUCTION;
  else process.env.KM_PRODUCTION = previous;
}
