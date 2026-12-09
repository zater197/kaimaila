/* 关系闭环端到端测试：一起进房、离房后由服务端生成“⼀起玩过”。 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');
const path = require('path');
const os = require('os');

const PORT = 4017;
const DATA = path.join(os.tmpdir(), 'kaimaila-test-played-' + process.pid + '-' + PORT + '.json');
const srv = spawn(process.execPath, ['server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0', KM_DATA_FILE: DATA },
  stdio: 'ignore',
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = ''; }
  async open(name) {
    this.ws = new WebSocket('ws://127.0.0.1:' + PORT);
    await new Promise((resolve, reject) => { this.ws.on('open', resolve); this.ws.on('error', reject); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'hello_ok') this.id = m.id;
      const i = this.waiters.findIndex(x => x.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].res(m); else this.q.push(m);
    });
    this.send({ t: 'hello', name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  wait(pred, ms = 4000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(resolve => {
      const item = { pred, res: resolve };
      this.waiters.push(item);
      setTimeout(() => { const j = this.waiters.indexOf(item); if (j >= 0) { this.waiters.splice(j, 1); resolve(null); } }, ms);
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  await sleep(700);
  const a = new Client(), b = new Client();
  await a.open('关系甲'); await b.open('关系乙');
  a.send({ t: 'room_create', name: '关系闭环测试房', kind: 'chat' });
  const joined = await a.wait(m => m.t === 'room_joined');
  check('房主建房成功', !!joined && !!joined.room && !!joined.room.id);
  const roomId = joined && joined.room && joined.room.id;
  b.send({ t: 'room_join', roomId });
  check('好友加入同一房间', !!(await b.wait(m => m.t === 'room_joined')));
  a.send({ t: 'room_leave' });
  await a.wait(m => m.t === 'room_left');
  b.send({ t: 'room_leave' });
  await b.wait(m => m.t === 'room_left');
  await sleep(150);
  b.send({ t: 'played_together' });
  const history = await b.wait(m => m.t === 'played_together');
  check('关系由服务器生成且不下发内部UID', !!history && history.items.some(x => !x.id && x.publicId));
  check('关系含真实房型', !!history && history.items.some(x => x.kind === 'chat'));
  a.close(); b.close(); srv.kill();
  console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
