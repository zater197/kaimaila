/* 钱包审计 worker：告警去重、恢复、失败与并发保护。 */
'use strict';

const assert = require('assert');
const Worker = require('./ledger_audit_worker');

let pass = 0;
function ok(value, message) { assert.ok(value, message); pass++; console.log('  ✓ ' + message); }

function snapshot(withDebit) {
  return { state: { platform: {
    walletBuckets: { u1: { diamonds: 90, expirable: 0 } },
    walletLedger: withDebit ? [{ uid: 'u1', bucket: 'wallet', delta: -10,
      reference: 'gift:u1|order-1:debit' }] : [],
    orders: { g1: { order_id: 'u1|order-1', uid: 'u1', to_uid: '',
      cost: 10, cnt: 1, receiver_income_diamonds: 0 } },
    publicIds: { next: 1, byUid: { u1: '100001' }, byId: { '100001': 'u1' } },
  } } };
}

(async () => {
  console.log('==== 钱包周期审计 worker ====');
  ok(Worker.productionReady({ ok: true, coverageComplete: true }), '账本一致且覆盖完整才允许生产启动');
  ok(!Worker.productionReady({ ok: false, coverageComplete: true }), '账本存在关键异常时拒绝生产启动');
  ok(!Worker.productionReady({ ok: true, coverageComplete: false }), '历史覆盖不完整时拒绝生产启动');
  ok(!Worker.productionReady({ ok: false, errorCode: 'read_failed' }), '账本审计读取失败时拒绝生产启动');
  const events = [];
  let current = snapshot(false);
  const worker = Worker.create({
    getSnapshot: async () => current,
    security: { record: (...args) => events.push(args) },
    initialDiamonds: 100,
  });
  const first = await worker.run();
  const repeat = await worker.run();
  ok(!first.ok && !repeat.ok && events.filter(row => row[0] === 'wallet_ledger_inconsistent').length === 1,
    '同一账本异常只发一次告警');

  current = snapshot(true);
  const recovered = await worker.run();
  ok(recovered.ok && events.some(row => row[0] === 'wallet_audit_recovered'),
    '账本恢复后记录恢复事件并清除异常状态');

  current = snapshot(false);
  await worker.run();
  ok(events.filter(row => row[0] === 'wallet_ledger_inconsistent').length === 2,
    '恢复后再次出现的同类问题会重新告警');

  worker.stop();
  const stopped = await worker.run();
  ok(stopped.skipped === 'stopped', '停止后不会继续巡检');
  let deferredReads = 0;
  const scheduledWorker = Worker.create({ getSnapshot: () => { deferredReads++; return snapshot(true); },
    security: { record() {} }, initialDiamonds: 100 });
  const scheduled = await scheduledWorker.start({ immediate: false });
  scheduledWorker.stop();
  ok(scheduled.scheduled === true && deferredReads === 0, '生产初审后仅排定周期巡检，不重复扫描账本');

  const failureEvents = [];
  const failureWorker = Worker.create({
    getSnapshot: async () => { const error = new Error('db unavailable'); error.code = 'ECONNRESET'; throw error; },
    security: { record: (...args) => failureEvents.push(args) },
  });
  const failed = await failureWorker.run();
  await failureWorker.run();
  ok(!failed.ok && failureEvents.filter(row => row[0] === 'wallet_audit_failed').length === 1,
    '审计读取故障触发告警且相同故障去重');

  let resolveSnapshot;
  const overlapWorker = Worker.create({
    getSnapshot: () => new Promise(resolve => { resolveSnapshot = resolve; }),
    security: { record() {} },
    initialDiamonds: 100,
  });
  const pending = overlapWorker.run();
  const overlap = await overlapWorker.run();
  resolveSnapshot(snapshot(true));
  await pending;
  ok(overlap.skipped === 'already_running', '慢查询期间不会启动重叠巡检');

  const baselineEvents = [];
  let legacy = { state: { platform: {
    walletBuckets: { u1: { diamonds: 10030, expirable: 0 } },
    walletLedger: [{ uid: 'u1', bucket: 'diamonds', delta: 30, reference: 'legacy:credit' }],
    orders: {}, publicIds: { next: 1, byUid: { u1: '100001' }, byId: { '100001': 'u1' } },
  } } };
  const baselineWorker = Worker.create({ getSnapshot: () => legacy,
    security: { record: (...args) => baselineEvents.push(args) } });
  await baselineWorker.run(); await baselineWorker.run();
  ok(baselineEvents.filter(row => row[0] === 'wallet_audit_baseline_missing').length === 1,
    '历史钱包缺开户基线只发一次覆盖告警，不误报资产不平');
  legacy.state.platform.walletBuckets.u1.openingDiamonds = 10000;
  await baselineWorker.run();
  ok(baselineEvents.some(row => row[0] === 'wallet_audit_baseline_restored'),
    '账户基线补齐后留下覆盖恢复记录');

  const legacyEvents = [];
  const legacyCutoff = require('./ledger_audit').GIFT_LEDGER_CUTOFF_AT;
  const legacySnapshot = { state: { platform: {
    walletBuckets: { u1: { diamonds: 0, expirable: 0, openingDiamonds: 0 } },
    walletLedger: [],
    orders: { old: { order_id: 'u1|old', uid: 'u1', to_uid: '',
      cost: 1, cnt: 1, receiver_income_diamonds: 0, at: legacyCutoff - 1 } },
    publicIds: { next: 1, byUid: { u1: '100001' }, byId: { '100001': 'u1' } },
  } } };
  const legacyWorker = Worker.create({ getSnapshot: () => legacySnapshot,
    security: { record: (...args) => legacyEvents.push(args) } });
  const legacyFirst = await legacyWorker.run();
  await legacyWorker.run();
  ok(legacyFirst.ok && legacyFirst.legacyUnverifiedCount === 1
    && legacyEvents.filter(row => row[0] === 'wallet_ledger_legacy_unverifiable').length === 1
    && !legacyEvents.some(row => row[0] === 'wallet_ledger_inconsistent'),
    '历史旧订单单独告警并去重，不触发当前账本严重故障');

  overlapWorker.stop(); failureWorker.stop(); baselineWorker.stop(); legacyWorker.stop();

  console.log(`\n结果: ${pass}/14`);
})().catch(error => { console.error(error); process.exitCode = 1; });
