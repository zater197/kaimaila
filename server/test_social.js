/* 社交协议端到端测试：在线用户 / 私聊 / 朋友圈发布与点赞 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 3999;
const srv = spawn('node', ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-' + PORT + '.json') }, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.id;
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) { this.waiters.splice(i, 1)[0].res(m); }
      else this.q.push(m);
    });
    this.send({ t: 'hello', name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 3000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(res => {
      const w = { pred, res };
      this.waiters.push(w);
      setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) { this.waiters.splice(k, 1); res(null); } }, ms);
    });
  }
  all(t) { return this.q.filter(m => m.t === t); }
  close() { this.ws.close(); }
}

(async () => {
  await sleep(700);
  const a = new Client(), b = new Client();
  await a.open('测试甲'); await b.open('测试乙');
  console.log('\n=== 在线用户 ===');
  a.send({ t: 'user_list' });
  const ul = await a.wait(m => m.t === 'user_list');
  check('user_list 返回在线用户', !!ul && ul.users.length >= 2);
  check('包含两名测试用户', ul && ul.users.some(u => u.name === '测试甲') && ul.users.some(u => u.name === '测试乙'));

  console.log('\n=== 私聊 ===');
  a.send({ t: 'dm_send', to: b.id, text: '你好，一起玩狼人杀吗？' });
  const got = await b.wait(m => m.t === 'dm');
  check('私聊送达对方', !!got && got.text.indexOf('狼人杀') >= 0);
  check('私聊带发送者信息', got && got.from === a.id && got.fromName === '测试甲');

  console.log('\n=== 朋友圈 ===');
  a.send({ t: 'moment_post', text: '今天开麦啦真开心' });
  await sleep(200);
  const ml = await b.wait(m => m.t === 'moment_list');
  check('发布后广播到所有在线用户', !!ml);
  const mine = ml && ml.moments.find(x => x.text === '今天开麦啦真开心');
  check('新动态内容正确', !!mine && mine.name === '测试甲');
  b.send({ t: 'moment_like', id: mine.id });
  const ml2 = await a.wait(m => {
    if (m.t !== 'moment_list') return false;
    const x = m.moments.find(y => y.id === mine.id);
    return x && x.likes === 1;
  });
  const liked = ml2 && ml2.moments.find(x => x.id === mine.id);
  check('点赞计数更新', liked && liked.likes === 1);

  a.close(); b.close();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  srv.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
