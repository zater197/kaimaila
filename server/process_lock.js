/*
 * 权威 JSON 快照的单实例锁。
 *
 * store.js 的写入是进程内串行的；如果两个 Node 进程指向同一个快照，
 * 两条写链仍可能互相覆盖。本锁把这个边界显式化：本机/单机阶段宁可拒绝
 * 第二个进程，也不让运营在不知情的情况下丢账。未来多实例必须迁移到具备
 * 事务和锁语义的数据库，而不是关闭这个保护。
 */
'use strict';

const fs = require('fs');
const path = require('path');

function resolveDataFile(raw, baseDir = __dirname) {
  const value = String(raw || '').trim();
  return path.resolve(baseDir, value || path.join('data', 'store.json'));
}

function readLock(lockFile) {
  try { return JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch (_) { return null; }
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; }
  catch (error) { return error && error.code === 'EPERM'; }
}

function acquire(dataFile) {
  const resolved = resolveDataFile(dataFile);
  const lockFile = resolved + '.lock';
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  let fd;
  try {
    fd = fs.openSync(lockFile, 'wx');
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), dataFile: resolved }), 'utf8');
    fs.closeSync(fd);
    fd = null;
  } catch (error) {
    if (fd != null) { try { fs.closeSync(fd); } catch (_) {} }
    if (error && error.code !== 'EEXIST') throw error;
    const previous = readLock(lockFile);
    if (previous && pidAlive(previous.pid)) {
      const blocked = new Error(`权威快照正在被进程 ${previous.pid} 使用`);
      blocked.code = 'DATA_FILE_LOCKED';
      blocked.lockFile = lockFile;
      throw blocked;
    }
    // 只有确认锁内 PID 已退出后才清理残留锁；不接受“强制覆盖”。
    try { fs.unlinkSync(lockFile); } catch (_) {
      const blocked = new Error('无法清理权威快照残留锁');
      blocked.code = 'DATA_FILE_LOCKED';
      blocked.lockFile = lockFile;
      throw blocked;
    }
    return acquire(resolved);
  }

  let released = false;
  let detachSignals = () => {};
  const release = () => {
    if (released) return;
    released = true;
    detachSignals();
    const current = readLock(lockFile);
    if (current && Number(current.pid) === process.pid) {
      try { fs.unlinkSync(lockFile); } catch (_) {}
    }
  };

  // 让服务自身已注册的 SIGTERM/SIGINT 收尾处理先执行（例如 flush 钱包与快照）。
  // 若没有其他处理器，再由这里兜底退出并释放锁；不能抢先 process.exit，
  // 否则会绕过 server.js 的 gracefulExit，丢失最近的防抖写入。
  const deferExitIfUnhandled = (signal, code) => setImmediate(() => {
    if (process.listenerCount(signal) === 0) {
      release();
      process.exit(code);
    }
  });
  const onTerm = () => deferExitIfUnhandled('SIGTERM', 143);
  const onInt = () => deferExitIfUnhandled('SIGINT', 130);
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInt);
  detachSignals = () => {
    process.removeListener('SIGTERM', onTerm);
    process.removeListener('SIGINT', onInt);
  };
  process.once('exit', release);
  return Object.freeze({ dataFile: resolved, lockFile, release });
}

module.exports = { resolveDataFile, pidAlive, acquire };
