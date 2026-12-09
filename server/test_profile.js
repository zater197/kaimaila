/* 上线测试版核心闭环：稳定 uid / 头像 / 关注关系 / 持久化 / 房间分类 / 一键陪玩 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const WebSocket = require('ws');

let PORT = Number(process.env.KM_TEST_PORT || 0);
const DATA = path.join(os.tmpdir(), 'kaimaila-test-profile-' + process.pid + '.json');
try { fs.unlinkSync(DATA); } catch (_) {}

let srv = null;
const AVATAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX0AAAAASUVORK5CYII=';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && address.port;
      probe.close(err => err ? reject(err) : resolve(port));
    });
  });
}
async function startServer() {
  PORT = PORT || await freePort();
  srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_DATA_FILE: DATA,
      KM_PRODUCTION: '0', KM_STRICT_UID: '0' },
    stdio: 'ignore',
  });
}
async function stopServer() {
  if (!srv || srv.killed) return;
  const old = srv;
  await new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { try { old.kill('SIGKILL'); } catch (_) {} finish(); }, 6000);
    old.once('exit', finish);
    try { old.kill('SIGTERM'); } catch (_) { finish(); }
  });
  srv = null;
}
async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return true;
    } catch (_) {}
    await sleep(100);
  }
  return false;
}

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; }
  async open(name, uid, token) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'welcome' || m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].res(m);
      else this.q.push(m);
    });
    const hello = { t: 'hello', name };
    if (uid) hello.uid = uid;
    if (token) hello.token = token;
    this.send(hello);
    const ok = await this.wait(m => m.t === 'hello_ok');
    this.hello = ok;
    this.token = ok && ok.token;
    return ok;
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 4000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(res => {
      const w = { pred, res };
      this.waiters.push(w);
      setTimeout(() => {
        const k = this.waiters.indexOf(w);
        if (k >= 0) { this.waiters.splice(k, 1); res(null); }
      }, ms);
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  await startServer();
  if (!await waitHealth()) throw new Error('测试服务器启动失败');
  let a = new Client(), b = new Client();
  await a.open('稳定甲', 'test_stable_a');
  await b.open('稳定乙', 'test_stable_b');

  console.log('\n=== 稳定身份 ===');
  check('服务端认领客户端 uid', a.id === 'test_stable_a' && b.id === 'test_stable_b');

  console.log('\n=== 自定义头像 ===');
  a.send({ t: 'avatar_set', avatar: AVATAR });
  const ack = await a.wait(m => m.t === 'avatar_ok');
  check('头像上传成功回执', !!ack && ack.avatar === AVATAR);
  b.send({ t: 'user_list' });
  const ul = await b.wait(m => m.t === 'user_list');
  const ua = ul && ul.users.find(u => u.publicId === a.publicId);
  check('其他用户能看到新头像', !!ua && ua.avatar === AVATAR);
  a.send({ t: 'avatar_set', avatar: 'not-an-image' });
  const bad = await a.wait(m => m.t === 'err' && /头像/.test(m.msg));
  check('非法头像被拒绝', !!bad);

  console.log('\n=== 关注与粉丝 ===');
  a.send({ t: 'follow', to: b.id });
  const got = await b.wait(m => m.t === 'follow' && m.fromPublicId === a.publicId);
  check('关注事件送达对方', !!got);
  const aok = await a.wait(m => m.t === 'follow_ok' && m.toPublicId === b.publicId);
  check('关注回包带真实统计', !!aok && aok.stats.following === 1 && aok.stats.followers === 0);
  b.send({ t: 'follow', to: a.id });
  await a.wait(m => m.t === 'follow' && m.fromPublicId === b.publicId);
  const bok = await b.wait(m => m.t === 'follow_ok');
  check('互相关注后好友数正确', !!bok && bok.stats.friends === 1 && bok.stats.followers === 1);
  a.send({ t: 'unfollow', to: b.id });
  const uok = await a.wait(m => m.t === 'follow_ok' && m.follow === false);
  check('取消关注后统计回退', !!uok && uok.stats.following === 0);
  a.send({ t: 'follow', to: b.id });
  await a.wait(m => m.t === 'follow_ok' && m.follow === true);

  console.log('\n=== 房间分类 ===');
  a.send({ t: 'room_create', name: '音乐测试房', kind: 'music' });
  const joined = await a.wait(m => m.t === 'room_joined');
  const roomId = joined && joined.room && joined.room.id;
  check('房间带分类字段', !!joined && joined.room.kind === 'music');
  a.send({ t: 'room_list' });
  const rl = await a.wait(m => m.t === 'room_list' && m.rooms.some(r => r.id === roomId && r.kind === 'music'));
  check('房间列表可读取分类', !!rl);

  console.log('\n=== 正式环境：不允许 AI 凑人数 ===');
  a.send({ t: 'room_fill_bots' });
  const deniedHost = await a.wait(m => m.t === 'err' && /AI|凑人数|真实玩家/.test(m.msg || ''), 3000);
  check('正式环境拒绝 AI 凑人数', !!deniedHost);

  b.send({ t: 'room_join', roomId });
  await b.wait(m => m.t === 'room_joined');
  b.send({ t: 'room_fill_bots' });
  const denied = await b.wait(m => m.t === 'err' && /AI|凑人数|真实玩家/.test(m.msg || ''));
  check('普通成员同样不能启用 AI 凑人数', !!denied);

  console.log('\n=== 重启后持久化 ===');
  a.close(); b.close();
  // store.saveSoon 使用防抖异步落盘，给最后一次资料/关注写入一个明确的刷盘窗口。
  await sleep(700);
  await stopServer();
  await startServer();
  if (!await waitHealth()) throw new Error('测试服务器重启失败');
  const a2 = new Client();
  await a2.open('稳定甲', 'test_stable_a', a.token);
  check('重连后仍是同一 uid', a2.id === 'test_stable_a');
  check('重连后头像保留', a2.hello.avatar === AVATAR);
  a2.send({ t: 'user_list' });
  const ul2 = await a2.wait(m => m.t === 'user_list');
  check('重启后关注关系保留', !!ul2 && ul2.stats.following === 1 && ul2.stats.friends === 1);
  a2.send({ t: 'moment_list' });
  const ml2 = await a2.wait(m => m.t === 'moment_list');
  check('重启后朋友圈动态仍在', !!ml2 && ml2.moments.length > 0);

  a2.close();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  await stopServer();
  process.exit(fail ? 1 : 0);
})().catch(async e => { console.error(e); await stopServer(); process.exit(1); });
