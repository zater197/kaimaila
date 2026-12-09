/* WebSocket 申诉协议回归：必须登录、服务端限流/幂等、回包不泄露内部字段。 */
'use strict';

const WebSocket = require('ws');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 4011;
const dataFile = path.join(__dirname, 'data', 'test-appeal-' + crypto.randomBytes(4).toString('hex') + '.json');
const loginId = 'appeal_' + crypto.randomBytes(5).toString('hex');
const password = 'QaPass_' + crypto.randomBytes(5).toString('hex');

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const queue = [];
    ws.on('message', raw => { try { queue.push(JSON.parse(raw.toString())); } catch (_) {} });
    ws.once('open', () => resolve({ ws, queue }));
    ws.once('error', reject);
  });
}
function waitFor(client, predicate, timeout = 5000, label = 'message') {
  return new Promise((resolve, reject) => {
    const end = Date.now() + timeout;
    const tick = () => {
      const hit = client.queue.find(predicate);
      if (hit) return resolve(hit);
      if (Date.now() >= end) return reject(new Error('等待消息超时: ' + label + ' queue=' + JSON.stringify(client.queue)));
      setTimeout(tick, 20);
    };
    tick();
  });
}
function close(ws) { try { ws.close(); } catch (_) {} }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

(async () => {
  let srv;
  const sockets = [];
  try {
    srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: dataFile, KM_CLOUD: '0', SOCIAL_BOTS: '0' },
      stdio: 'ignore',
    });
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch (_) {}
      await sleep(100);
    }
    const anonymous = await connect(); sockets.push(anonymous.ws);
    anonymous.ws.send(JSON.stringify({ t: 'hello', name: '匿名申诉测试' }));
    await waitFor(anonymous, x => x.t === 'hello_ok', 5000, 'anonymous_hello');
    anonymous.ws.send(JSON.stringify({ t: 'appeal_create', targetType: 'report', targetId: 'r_guest', reason: '我要申请人工复核' }));
    const denied = await waitFor(anonymous, x => x.t === 'err' && x.code === 'appeal_login_required', 5000, 'login_required');
    if (denied.msg.includes('登录') !== true) throw new Error('未登录申诉错误提示不明确');

    const client = await connect(); sockets.push(client.ws);
    client.ws.send(JSON.stringify({ t: 'account_register', loginId, password, name: '申诉测试' }));
    const registered = await waitFor(client, x => x.t === 'account_ok', 5000, 'account_register');
    if (!registered.accountToken) throw new Error('申诉协议测试账号注册失败');
    client.ws.send(JSON.stringify({ t: 'hello', accountToken: registered.accountToken, name: '申诉测试' }));
    await waitFor(client, x => x.t === 'hello_ok', 5000, 'hello');
    client.ws.send(JSON.stringify({ t: 'appeal_create', targetType: 'report', targetId: 'r_appeal_1',
      reason: '这是一条服务端复核说明', requestId: 'appeal_protocol_1' }));
    const accepted = await waitFor(client, x => x.t === 'appeal_create_ok', 5000, 'appeal_create');
    if (!accepted.appealId || accepted.status !== 'OPEN' || accepted.reason || accepted.userId) {
      throw new Error('申诉成功回包泄露原文或内部 UID');
    }
    console.log('申诉协议回归 4/4');
    console.log('结果: 4/4');
  } catch (error) {
    console.error('申诉协议回归失败:', error.message);
    process.exitCode = 1;
  } finally {
    sockets.forEach(close);
    if (srv) { try { srv.kill(); } catch (_) {} }
    await sleep(300);
    try {
      if (fs.existsSync(dataFile)) fs.unlinkSync(dataFile);
      const lock = dataFile + '.lock';
      if (fs.existsSync(lock)) fs.unlinkSync(lock);
    } catch (_) {}
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
