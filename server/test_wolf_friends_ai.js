/* 当前产品契约：朋友房必须由真实玩家组成，正式/验收环境不允许 AI 伪装真人凑狼人杀人数。 */
'use strict';
const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3012;
const URL = `ws://127.0.0.1:${PORT}`;
const DATA = path.join(__dirname, 'data', 'test-wolf-friends-real-only.json');
let pass = 0, fail = 0;
const ok = (v, n) => { if (v) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Client {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; }
  async open() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString()); this.msgs.push(m);
      for (const w of [...this.waiters]) if (w.p(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.r(m); }
    });
    this.send({ t: 'hello', name: this.name });
    return this.wait(m => m.t === 'hello_ok');
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  wait(p, ms = 4000) {
    const hit = this.msgs.find(p); if (hit) return Promise.resolve(hit);
    return new Promise(r => {
      const w = { p, r }; this.waiters.push(w);
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); r(null); }, ms);
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  console.log('=== 真人朋友房 · 禁止 AI 凑位验收 ===');
  const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_ENABLE_TEST_BOTS: '0', KM_CLOUD: '0',
      KM_TEST_ECONOMY: '1', KM_DATA_FILE: DATA, SOCIAL_BOTS: '0' }, stdio: 'ignore' });
  const clients = [new Client('房主'), new Client('朋友A'), new Client('朋友B')];
  try {
    await sleep(900);
    const hs = await Promise.all(clients.map(c => c.open()));
    ok(hs.every(Boolean), '三位真实玩家成功连接');
    clients[0].send({ t: 'room_create', name: '真实朋友房', kind: 'ww' });
    const joined = await clients[0].wait(m => m.t === 'room_joined');
    ok(!!joined && joined.room && joined.room.kind === 'ww', '创建狼人杀房间');
    const roomId = joined && joined.room && joined.room.id;
    for (const c of clients.slice(1)) c.send({ t: 'room_join', roomId });
    await Promise.all(clients.slice(1).map(c => c.wait(m => m.t === 'room_joined')));
    ok(clients.every(c => c.msgs.some(m => m.t === 'room_joined')), '朋友加入同一房间');
    clients[0].send({ t: 'room_fill_bots' });
    const denied = await clients[0].wait(m => m.t === 'err' && /AI|凑人数|真实玩家/.test(m.msg || ''));
    ok(!!denied, '服务端拒绝 AI 凑人数');
    clients[0].send({ t: 'room_seats' });
    const seats = await clients[0].wait(m => m.t === 'room_seats'
      && m.seats && m.seats.filter(Boolean).length === 3);
    ok(!!seats && seats.seats.filter(Boolean).length === 3, '拒绝后麦位仍只有真实玩家');
  } finally {
    clients.forEach(c => c.close()); srv.kill('SIGKILL');
  }
  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
