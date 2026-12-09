/* 开麦号协议回归：hello 回包、精确查找、toPublicId 操作入口。 */
'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

const PORT = 3323;
const DATA = path.join(__dirname, 'data', 'test-public-id-protocol.json');
try { fs.unlinkSync(DATA); } catch (_) {}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function conn() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const q = [];
  ws.on('message', raw => { try { q.push(JSON.parse(raw.toString())); } catch (_) {} });
  const wait = (type, ms = 3000) => new Promise(resolve => {
    const end = Date.now() + ms;
    const tick = () => {
      const i = q.findIndex(x => x.t === type);
      if (i >= 0) return resolve(q.splice(i, 1)[0]);
      if (Date.now() > end) return resolve(null);
      setTimeout(tick, 15);
    };
    tick();
  });
  return { ws, q, wait };
}

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: DATA,
      KM_CLOUD: '0', SOCIAL_BOTS: '0', KM_STRICT_UID: '1' },
    stdio: 'ignore',
  });
  try {
    await sleep(500);
    const a = conn();
    await a.wait('welcome');
    a.ws.send(JSON.stringify({ t: 'hello', uid: 'u' + 'a'.repeat(16), name: '早期用户' }));
    const ha = await a.wait('hello_ok');
    assert.ok(ha && /^\d+$/.test(ha.publicId), 'hello 返回数字开麦号');

    const b = conn();
    await b.wait('welcome');
    b.ws.send(JSON.stringify({ t: 'hello', uid: 'u' + 'b'.repeat(16), name: '搜索用户' }));
    const hb = await b.wait('hello_ok');
    assert.ok(hb && hb.publicId && hb.publicId !== ha.publicId, '每个用户开麦号唯一');

    b.ws.send(JSON.stringify({ t: 'user_lookup', publicId: ha.publicId }));
    const found = await b.wait('user_lookup_ok');
    assert.strictEqual(found.user.publicId, ha.publicId, '精确搜索返回目标开麦号');
    assert.strictEqual(found.user.name, '早期用户', '搜索返回目标资料');
    assert.ok(!('id' in found.user), '开麦号搜索不返回内部 UID');

    b.ws.send(JSON.stringify({ t: 'user_lookup', publicId: '000' + ha.publicId }));
    const bad = await b.wait('user_lookup_error');
    assert.ok(bad && bad.code === 'not_found', '前导零号码不被当作同一号码');

    a.ws.close(); b.ws.close();
    console.log('开麦号协议回归 5/5');
    console.log('结果: 5/5');
  } finally {
    srv.kill();
  }
})().catch(error => { console.error('开麦号协议回归失败:', error.message); process.exitCode = 1; });
