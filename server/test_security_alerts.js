'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
process.env.KM_SECURITY_LOG = path.join(os.tmpdir(), 'kaimaila-security-alert-test.jsonl');
process.env.KM_ALERT_LOG = path.join(os.tmpdir(), 'kaimaila-security-alert-test-alerts.jsonl');
process.env.KM_ALERT_DELIVERY_FILE = path.join(os.tmpdir(), 'kaimaila-security-alert-test-delivery.json');
try { fs.unlinkSync(process.env.KM_SECURITY_LOG); } catch (_) {}
try { fs.unlinkSync(process.env.KM_ALERT_LOG); } catch (_) {}
try { fs.unlinkSync(process.env.KM_ALERT_DELIVERY_FILE); } catch (_) {}
const Security = require('./security_log');

const ws = { _socket: { remoteAddress: '127.0.0.1' } };
for (let i = 0; i < 5; i++) Security.record('auth_bad_credentials', 'warn', ws, { uid: 'risk-user', token: 'must-not-log' });
Security.record('case_sla_breached', 'critical', null, { caseId: 'case_sla_test', sourceType: 'appeal' });
Security.record('wallet_ledger_legacy_unverifiable', 'warn', null, { legacyOrderCount: 1 });
const alerts = Security.listAlerts();
const events = Security.recentEvents();
assert.ok(alerts.some(x => x.type === 'auth_bad_credentials' && x.subject === 'risk-user'));
assert.ok(alerts.some(x => x.type === 'case_sla_breached'));
assert.ok(alerts.some(x => x.type === 'wallet_ledger_legacy_unverifiable' && x.level === 'warn'));
assert.strictEqual(Security.deliveryStatus(alerts.find(x => x.type === 'case_sla_breached').id).lastError,
  'webhook_not_configured', '未配置外部通道时明确保持本机留存');
assert.ok(events.every(x => !Object.prototype.hasOwnProperty.call(x, 'token')));
assert.ok(fs.readFileSync(process.env.KM_ALERT_LOG, 'utf8').includes('auth_bad_credentials'));
console.log('security_alert tests: ok');
