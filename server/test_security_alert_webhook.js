'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const os = require('os');
const path = require('path');

const secret = 'webhook-test-secret-0123456789-abcdef';
const received = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(204); res.end();
  });
});

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

(async () => {
  const log = path.join(os.tmpdir(), 'kaimaila-security-webhook-' + process.pid + '.jsonl');
  const alerts = path.join(os.tmpdir(), 'kaimaila-security-webhook-alerts-' + process.pid + '.jsonl');
  const delivery = path.join(os.tmpdir(), 'kaimaila-security-webhook-delivery-' + process.pid + '.json');
  process.env.KM_SECURITY_LOG = log;
  process.env.KM_ALERT_LOG = alerts;
  process.env.KM_ALERT_DELIVERY_FILE = delivery;
  process.env.KM_ALERT_WEBHOOK_SECRET = secret;

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  process.env.KM_ALERT_WEBHOOK_URL = 'http://127.0.0.1:' + server.address().port + '/alert';
  const Security = require('./security_log');

  for (let i = 0; i < 5; i++) Security.record('auth_bad_credentials', 'critical', null, { uid: 'internal-user-should-not-leak' });
  for (let i = 0; i < 30 && !received.length; i++) await sleep(20);

  assert.strictEqual(received.length, 1, '告警应异步投递一次');
  const item = received[0];
  const timestamp = item.headers['x-kaimaila-alert-timestamp'];
  const signature = item.headers['x-kaimaila-alert-signature'];
  const expected = crypto.createHmac('sha256', secret).update(timestamp + '.' + item.body).digest('hex');
  assert.strictEqual(signature, expected, '告警 HMAC 签名正确');
  assert.ok(!item.body.includes('internal-user-should-not-leak'), '告警正文不暴露内部 UID');
  const body = JSON.parse(item.body);
  assert.strictEqual(body.type, 'auth_bad_credentials');
  assert.ok(body.fingerprint && body.fingerprint.length === 24);
  console.log('security alert webhook tests: ok');
})().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}).finally(() => {
  setTimeout(() => server.close(() => {}), 20);
});
