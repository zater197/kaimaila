'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const EconomyMode = require('./economy_mode');

assert.strictEqual(EconomyMode.isTestEconomyEnabled({}), false);
assert.strictEqual(EconomyMode.isTestEconomyEnabled({ KM_DATA_FILE: 'data/store.json' }), true);
assert.strictEqual(EconomyMode.isTestEconomyEnabled({ KM_CLOUD: '0' }), true);
assert.strictEqual(EconomyMode.isTestEconomyEnabled({
  KM_PRODUCTION: '1', KM_CLOUD: '0', KM_DATA_FILE: 'data/store.json',
}), false);
assert.strictEqual(EconomyMode.isTestEconomyEnabled({
  KM_PRODUCTION: '1', KM_TEST_ECONOMY: '1',
}), true);

function preflightEconomyLine(overrides, mode = '--production') {
  const env = {
    ...process.env,
    KM_PRODUCTION: '0',
    KM_TEST_ECONOMY: '0',
    KM_CLOUD: '1',
    KM_DATA_FILE: 'data/store.json',
    ...overrides,
  };
  const result = spawnSync(process.execPath, ['preflight.js', mode], {
    cwd: __dirname, env, encoding: 'utf8', timeout: 15000,
  });
  assert.strictEqual(result.error, undefined);
  const line = String(result.stdout || '').split(/\r?\n/)
    .find(value => value.includes('测试经济开关'));
  assert.ok(line, '生产预检必须报告测试经济状态');
  return line;
}

assert.match(preflightEconomyLine({}), /^\[FAIL\] 测试经济开关：/,
  'KM_DATA_FILE 导致测试钻石时，生产预检必须阻断');
assert.match(preflightEconomyLine({ KM_PRODUCTION: '1' }), /^\[OK\] 测试经济开关：/,
  '生产运行模式应关闭由本机数据文件触发的测试经济');
assert.match(preflightEconomyLine({ KM_PRODUCTION: '1', KM_TEST_ECONOMY: '1' }),
  /^\[FAIL\] 测试经济开关：/, '显式测试经济开关在生产预检中必须阻断');
assert.match(preflightEconomyLine({}, '--local'), /^\[WARN\] 测试经济开关：/,
  '本机测试钻余额应明确警告，但不把本机开发标成生产故障');

console.log('test_economy_mode: 9/9');
