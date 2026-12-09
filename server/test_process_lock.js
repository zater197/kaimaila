/* 权威快照单实例锁：重复启动必须拒绝，残留锁只有在 PID 已退出后才能清理。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Lock = require('./process_lock');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kaimaila-lock-'));
const data = path.join(root, 'store.json');
let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
try {
  console.log('==== 权威快照单实例锁 ====');
  const first = Lock.acquire(data);
  ok(fs.existsSync(data + '.lock'), '首次启动创建数据锁');
  assert.throws(() => Lock.acquire(data), error => error && error.code === 'DATA_FILE_LOCKED');
  pass++; console.log('  ✓ 同一快照的第二个进程被拒');
  first.release();
  ok(!fs.existsSync(data + '.lock'), '正常释放时删除数据锁');
  fs.writeFileSync(data + '.lock', JSON.stringify({ pid: 999999999, startedAt: Date.now() }), 'utf8');
  const recovered = Lock.acquire(data);
  ok(fs.existsSync(data + '.lock'), '确认旧 PID 已退出后可恢复残留锁');
  recovered.release();
  console.log(`\n结果: ${pass}/4`);
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
}
