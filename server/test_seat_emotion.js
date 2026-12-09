/* 麦位情绪专项回归：服务端身份、座位绑定、白名单和限流。 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 3224;
const URL = 'ws://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (detail ? ' | ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(name, uid) {
    this.name = name; this.uid = uid; this.id = ''; this.msgs = [];
    this.waiters = [];
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (_) { return; }
      this.msgs.push(m);
      if (m.t === 'welcome' || m.t === 'hello_ok') {
        this.id = m.id; this.publicId = m.publicId || this.publicId || '';
      }
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.tm); w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise(r => this.ws.on('open', r));
    this.send({ t: 'hello', uid: this.uid, name: this.name });
    return this.wait(m => m.t === 'hello_ok');
  }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  wait(p, ms = 1800) {
    for (const m of this.msgs) if (p(m)) return Promise.resolve(m);
    return new Promise(resolve => {
      const w = { p, res: resolve };
      w.tm = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); resolve(null); }, ms);
      this.waiters.push(w);
    });
  }
  clear() { this.msgs.length = 0; }
  close() { try { this.ws.close(); } catch (_) {} }
}

function health() {
  return new Promise(resolve => http.get('http://127.0.0.1:' + PORT + '/health', res => {
    res.resume(); resolve(res.statusCode === 200);
  }).on('error', () => resolve(false)));
}
async function waitHealth() {
  for (let i = 0; i < 80; i++) { if (await health()) return true; await sleep(100); }
  return false;
}

(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_TEST_ECONOMY: '1',
      KM_DATA_FILE: path.join(__dirname, 'data', 'emotion-' + PORT + '.json') },
    stdio: 'ignore',
  });
  const bots = [];
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');
    for (const [name, uid] of [['情绪甲', 'emotionA'], ['情绪乙', 'emotionB'], ['情绪丙', 'emotionC']]) {
      const b = new Bot(name, uid);
      bots.push(b);
      await b.open();
    }
    bots[0].send({ t: 'room_create', name: '情绪测试房' });
    const created = await bots[0].wait(m => m.t === 'room_joined');
    check('创建情绪测试房', !!created);
    const roomId = created.room.id;
    for (const b of bots.slice(1)) {
      b.send({ t: 'room_join', roomId });
      check('玩家成功入座', !!(await b.wait(m => m.t === 'room_joined')));
    }
    bots.forEach(b => b.clear());

    bots[1].send({ t: 'seat_emotion', id: 'happy' });
    const shown = await bots[0].wait(m => m.t === 'seat_emotion');
    check('情绪广播绑定发送者座位', !!shown && shown.publicId === bots[1].publicId && shown.seat === 2);
    check('情绪内容由服务端白名单决定', !!shown && shown.id === 'happy' && shown.emoji === '😀');

    bots[1].send({ t: 'seat_emotion', id: 'not-allowed' });
    const invalid = await bots[1].wait(m => m.t === 'err' && /情绪不存在/.test(m.msg));
    check('非法情绪 ID 被拒绝', !!invalid);

    bots[1].send({ t: 'seat_emotion', id: 'laugh' });
    const limited = await bots[1].wait(m => m.t === 'err' && /太快/.test(m.msg));
    check('情绪频率受到服务端限流', !!limited);

    bots[0].send({ t: 'room_leave_seat' });
    await sleep(120);
    bots[0].clear();
    bots[0].send({ t: 'seat_emotion', id: 'love' });
    const spectator = await bots[0].wait(m => m.t === 'err' && /先上座/.test(m.msg));
    check('未上座不能发送座位情绪', !!spectator);
  } catch (e) {
    console.error('测试异常:', e);
    fail++;
  } finally {
    bots.forEach(b => b.close());
    try { srv.kill(); } catch (_) {}
    await sleep(120);
    console.log(`结果: ${pass}/${pass + fail}`);
    process.exit(fail ? 1 : 0);
  }
})();
