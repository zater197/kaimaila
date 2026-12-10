'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const http = require('http');

const prefix = path.join(os.tmpdir(), 'kaimaila-alert-retry-' + process.pid);
const alertFile = prefix + '.jsonl';
const logFile = prefix + '.events.jsonl';
const deliveryFile = prefix + '.delivery.json';
const secret = 'alert-retry-secret-0123456789-abcdef';
const moduleFile = path.join(__dirname, 'security_log.js');
const received = [];
let retryChild;
let alertServer;

function clean() {
  for (const file of [alertFile, alertFile + '.1', logFile, logFile + '.1', deliveryFile, deliveryFile + '.tmp']) {
    try { fs.unlinkSync(file); } catch (_) {}
  }
}

function baseEnv(extra = {}) {
  return { ...process.env, KM_ALERT_LOG: alertFile, KM_SECURITY_LOG: logFile,
    KM_ALERT_DELIVERY_FILE: deliveryFile, KM_ALERT_WEBHOOK_SECRET: secret, ...extra };
}

function waitFor(predicate, timeoutMs = 8000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('等待告警重试超时'));
      setTimeout(poll, 25);
    };
    poll();
  });
}

async function main() {
  clean();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (received.length === 1) { res.writeHead(503); res.end(); }
      else { res.writeHead(204); res.end(); }
    });
  });
  alertServer = server;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/alert';

  const createCode = `const s=require(${JSON.stringify(moduleFile)}); for(let i=0;i<5;i++) s.record('auth_bad_credentials','critical',null,{uid:'private-user'});`;
  const create = spawnSync(process.execPath, ['-e', createCode], {
    cwd: __dirname, env: baseEnv({ KM_ALERT_WEBHOOK_URL: '' }), encoding: 'utf8', timeout: 5000,
  });
  assert.strictEqual(create.status, 0, create.stderr || '首次进程应成功写入待投告警');
  const initial = JSON.parse(fs.readFileSync(deliveryFile, 'utf8'));
  const [alertId, initialDelivery] = Object.entries(initial.deliveries)[0] || [];
  assert.ok(alertId && initialDelivery.status === 'pending', '告警先持久化为待投状态');
  assert.strictEqual(initialDelivery.attempt, 0, '未配置通道时不虚报投递尝试');
  assert.ok(initialDelivery.fingerprint && !JSON.stringify(initialDelivery).includes('private-user'),
    '待投队列只保存不可逆指纹，不保存内部用户号');
  fs.unlinkSync(alertFile); // 验证恢复发送不依赖告警历史文件仍完整存在。

  const resumeCode = `require(${JSON.stringify(moduleFile)}); setInterval(()=>{},1000);`;
  retryChild = spawn(process.execPath, ['-e', resumeCode], {
    cwd: __dirname, env: baseEnv({ KM_ALERT_WEBHOOK_URL: endpoint }),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  retryChild.stderr.on('data', chunk => { stderr += chunk.toString(); });
  await waitFor(() => received.length >= 2);

  const first = received[0];
  const second = received[1];
  assert.strictEqual(first.headers['x-kaimaila-alert-id'], alertId, '重启后恢复相同告警编号');
  assert.strictEqual(second.headers['x-kaimaila-alert-id'], alertId, '重试沿用稳定幂等编号');
  assert.strictEqual(JSON.parse(first.body).id, alertId);
  assert.ok(!second.body.includes('private-user'), '投递正文不包含内部用户号');
  const timestamp = second.headers['x-kaimaila-alert-timestamp'];
  const expected = require('crypto').createHmac('sha256', secret)
    .update(timestamp + '.' + second.body).digest('hex');
  assert.strictEqual(second.headers['x-kaimaila-alert-signature'], expected, '重试请求仍使用 HMAC 签名');

  await waitFor(() => {
    const state = JSON.parse(fs.readFileSync(deliveryFile, 'utf8'));
    return state.deliveries[alertId] && state.deliveries[alertId].status === 'delivered';
  });
  const finalState = JSON.parse(fs.readFileSync(deliveryFile, 'utf8')).deliveries[alertId];
  assert.strictEqual(finalState.attempt, 2, '503 后只在第二次成功时结束重试');
  assert.strictEqual(finalState.lastHttpStatus, 204);
  assert.ok(!stderr.includes('private-user'), '服务端错误日志不包含内部用户号');
  console.log('security alert delivery retry tests: ok');

  retryChild.kill();
  await new Promise(resolve => retryChild.once('close', resolve));
  retryChild = null;
  await new Promise(resolve => server.close(resolve));
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}).finally(() => {
  if (retryChild) retryChild.kill();
  if (alertServer && alertServer.listening) alertServer.close();
  clean();
});
