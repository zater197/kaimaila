/*
 * 真实 WebSocket 协议回归：敏感公屏文字不能广播，服务端返回审核错误。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(err => err ? reject(err) : resolve(port));
    });
  });
}
async function waitHealth(port) {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return true; } catch (_) {}
    await sleep(100);
  }
  return false;
}
function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const queue = [];
  ws.on('error', () => {});
  ws.on('message', raw => { try { queue.push(JSON.parse(raw)); } catch (_) {} });
  const wait = (type, timeout = 2500) => new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const index = queue.findIndex(row => row.t === type);
      if (index >= 0) { clearInterval(timer); resolve(queue.splice(index, 1)[0]); return; }
      if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(`wait ${type} timeout`)); }
    }, 15);
  });
  const drain = () => queue.splice(0, queue.length);
  return { ws, wait, drain, queue };
}

(async () => {
  const port = await freePort();
  const dataFile = path.join(os.tmpdir(), `kaimaila-content-${process.pid}.json`);
  try { fs.unlinkSync(dataFile); } catch (_) {}
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), KM_DATA_FILE: dataFile,
      KM_CLOUD: '0', KM_PRODUCTION: '0', KM_STRICT_UID: '0', SOCIAL_BOTS: '0' },
    stdio: 'ignore',
  });
  let c;
  let b;
  try {
    assert.strictEqual(await waitHealth(port), true, 'content moderation server did not start');
    c = client(port);
    await c.wait('welcome');
    c.ws.send(JSON.stringify({ t: 'hello', uid: 'content-test-user', name: '内容测试' }));
    const hello = await c.wait('hello_ok');
    assert.strictEqual(hello.id, 'content-test-user');
    b = client(port);
    await b.wait('welcome');
    b.ws.send(JSON.stringify({ t: 'hello', uid: 'content-target', name: '接收测试' }));
    assert.strictEqual((await b.wait('hello_ok')).id, 'content-target');
    c.ws.send(JSON.stringify({ t: 'room_create', name: '内容审核测试房', kind: 'chat' }));
    await c.wait('room_joined');
    c.drain();

    c.ws.send(JSON.stringify({ t: 'chat', text: '今晚一起开麦聊天' }));
    const normal = await c.wait('chat');
    assert.strictEqual(normal.text, '今晚一起开麦聊天');
    c.drain();

    c.ws.send(JSON.stringify({ t: 'chat', text: '这里有裸\u200b聊内容' }));
    const blocked = await c.wait('err');
    assert.strictEqual(blocked.code, 'content_blocked');
    assert.strictEqual(c.queue.some(row => row.t === 'chat'), false);
    c.drain();

    c.ws.send(JSON.stringify({ t: 'chat', text: '这是一段政治敏感内容' }));
    const review = await c.wait('err');
    assert.strictEqual(review.code, 'content_review');
    assert.strictEqual(c.queue.some(row => row.t === 'chat'), false);
    c.drain(); b.drain();

    c.ws.send(JSON.stringify({ t: 'dm_send', to: 'content-target', text: '请来裸\u200b聊' }));
    const privateBlocked = await c.wait('err');
    assert.strictEqual(privateBlocked.code, 'content_blocked');
    assert.strictEqual(b.queue.some(row => row.t === 'dm'), false);
    c.drain();

    c.ws.send(JSON.stringify({ t: 'profile_update', bio: '这是一段政治敏感内容' }));
    const bioReview = await c.wait('err');
    assert.strictEqual(bioReview.code, 'content_review');
    c.drain();

    c.ws.send(JSON.stringify({ t: 'moment_post', text: '这里有裸\u200b聊内容' }));
    const momentBlocked = await c.wait('err');
    assert.strictEqual(momentBlocked.code, 'content_blocked');
    assert.strictEqual(c.queue.some(row => row.t === 'moment_list'), false);
    console.log('content_moderation tests: 6/6');
  } finally {
    try { if (c) c.ws.close(); } catch (_) {}
    try { if (b) b.ws.close(); } catch (_) {}
    server.kill();
    try { fs.unlinkSync(dataFile); } catch (_) {}
  }
})().catch(err => { console.error(err.stack || err); process.exit(1); });
