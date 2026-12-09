/* 本机事件 outbox：成功、失败重试、崩溃中断告警状态。 */
'use strict';

const path = require('path');
const assert = require('assert');
const pid = process.pid;
process.env.KM_DATA_FILE = path.join(require('os').tmpdir(), `kaimaila-test-outbox-${pid}.json`);
process.env.KM_SECURITY_LOG = path.join(require('os').tmpdir(), `kaimaila-test-outbox-${pid}.security.jsonl`);
process.env.KM_ALERT_LOG = path.join(require('os').tmpdir(), `kaimaila-test-outbox-${pid}.alerts.jsonl`);

const Events = require('./events');
const Outbox = require('./event_outbox');

let pass = 0;
function ok(condition, message) { assert.ok(condition, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 事件 outbox ===');
let mode = 'done';
let calls = 0;
const off = Events.on((type, payload) => {
  if (type !== 'test_outbox') return;
  calls += 1;
  if (mode === 'done') Outbox.complete(payload.eventRef);
  if (mode === 'retry') Outbox.fail(payload.eventRef, new Error('模拟暂时失败'));
});

const first = Outbox.publish('test_outbox', { eventRef: 'outbox_ok_001', secret: 'not-persisted' });
ok(first.status === 'done' && calls === 1, '事件成功派发并落为 done');
const duplicate = Outbox.publish('test_outbox', { eventRef: 'outbox_ok_001', secret: 'other' });
ok(duplicate.duplicate === true && duplicate.status === 'done' && calls === 1, '同一事件引用不会重复派发');

mode = 'retry';
const failed = Outbox.publish('test_outbox', { eventRef: 'outbox_retry_001' });
ok(failed.status === 'retry' && Outbox.get('outbox_retry_001').attempts === 1, '监听器失败进入 retry 而不是静默丢失');
mode = 'done';
const recovered = Outbox.recoverPending();
ok(recovered.resumed === 1 && Outbox.get('outbox_retry_001').status === 'done', 'retry 事件可在恢复阶段再次派发');

mode = 'leave';
const uncertain = Outbox.publish('test_outbox', { eventRef: 'outbox_uncertain_001' });
const afterRestart = Outbox.recoverPending();
ok(uncertain.status === 'processing' && afterRestart.uncertain === 1
  && Outbox.get('outbox_uncertain_001').status === 'uncertain',
  'processing 中断会标记不确定并告警，不盲目重复发放');
ok(!JSON.stringify(Outbox.list()).includes('outbox_uncertain_001'), '后台列表只返回不可逆事件摘要');

off();
console.log(`\n结果: ${pass}/6`);
