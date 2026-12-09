/* 排行榜 WebSocket 协议回归：验证服务端 wiring 与客户端实际请求格式。 */
'use strict';
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

const PORT = 3324;
const DATA = path.join(__dirname, 'data', 'test-leaderboard-protocol.json');
try { fs.unlinkSync(DATA); } catch (_) {}
const waitMs = ms => new Promise(resolve => setTimeout(resolve, ms));

function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const q = [];
  ws.on('message', raw => { try { q.push(JSON.parse(raw.toString())); } catch (_) {} });
  const wait = (type, ms = 4000) => new Promise(resolve => {
    const end = Date.now() + ms;
    const tick = () => {
      const i = q.findIndex(x => x.t === type);
      if (i >= 0) return resolve(q.splice(i, 1)[0]);
      if (Date.now() > end) return resolve(null);
      setTimeout(tick, 15);
    };
    tick();
  });
  return { ws, wait };
}

(async () => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: DATA,
      KM_CLOUD: '0', SOCIAL_BOTS: '0', KM_STRICT_UID: '1' },
    stdio: 'ignore',
  });
  try {
    await waitMs(500);
    const c = connect();
    assert.ok(await c.wait('welcome'), '服务端握手');
    c.ws.send(JSON.stringify({ t: 'hello', uid: 'u' + 'c'.repeat(16), name: '榜单验收' }));
    assert.ok(await c.wait('hello_ok'), '身份握手');
    c.ws.send(JSON.stringify({ t: 'leaderboard_req', category: 'wealth', scope: 'day' }));
    const wealth = await c.wait('leaderboard');
    assert.ok(wealth && wealth.category === 'wealth' && wealth.scope === 'day', '财富榜请求');
    assert.ok(Array.isArray(wealth.board), '财富榜返回数组');
    c.ws.close();
    console.log('排行榜协议回归 4/4');
    console.log('结果: 4/4');
  } finally {
    server.kill();
  }
})().catch(e => { console.error('排行榜协议回归失败:', e.message); process.exitCode = 1; });
