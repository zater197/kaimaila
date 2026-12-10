'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const prefix = path.join(os.tmpdir(), 'kaimaila-alert-transport-' + process.pid);
process.env.KM_SECURITY_LOG = prefix + '.events.jsonl';
process.env.KM_ALERT_LOG = prefix + '.alerts.jsonl';
process.env.KM_ALERT_DELIVERY_FILE = prefix + '.delivery.json';
process.env.KM_ALERT_WEBHOOK_URL = 'http://alerts.example.invalid/hook';
process.env.KM_ALERT_WEBHOOK_SECRET = 'alert-transport-secret-0123456789-abcdef';

const Security = require('./security_log');
Security.record('case_sla_breached', 'critical', null, { caseId: 'transport-policy' });
const alert = Security.listAlerts().find(row => row.type === 'case_sla_breached');
assert.ok(alert, '应生成测试安全告警');
const delivery = Security.deliveryStatus(alert.id);
assert.strictEqual(delivery.status, 'pending');
assert.strictEqual(delivery.lastError, 'https_required', '外部 webhook 必须使用 HTTPS');
assert.strictEqual(delivery.attempt, 0, '不安全地址不得发起网络请求');
console.log('security alert transport policy tests: ok');

process.on('exit', () => {
  for (const file of [prefix + '.events.jsonl', prefix + '.alerts.jsonl', prefix + '.delivery.json']) {
    try { fs.unlinkSync(file); } catch (_) {}
  }
});
