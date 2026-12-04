/* 上线测试版核心闭环：稳定 uid / 头像 / 关注关系 / 持久化 / 房间分类 / 一键陪玩 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = 3997;
const DATA = path.join(__dirname, 'data', 'test-profile.json');
try { fs.unlinkSync(DATA); } catch (_) {}

let srv = null;
const AVATAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX0AAAAASUVORK5CYII=';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};

function startServer() {
  srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_DATA_FILE: DATA },
    stdio: 'ignore',
  });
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
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.id;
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
  startServer();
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
  const ua = ul && ul.users.find(u => u.id === a.id);
  check('其他用户能看到新头像', !!ua && ua.avatar === AVATAR);
  a.send({ t: 'avatar_set', avatar: 'not-an-image' });
  const bad = await a.wait(m => m.t === 'err' && /头像/.test(m.msg));
  check('非法头像被拒绝', !!bad);

  console.log('\n=== 关注与粉丝 ===');
  a.send({ t: 'follow', to: b.id });
  const got = await b.wait(m => m.t === 'follow' && m.from === a.id);
  check('关注事件送达对方', !!got);
  const aok = await a.wait(m => m.t === 'follow_ok' && m.to === b.id);
  check('关注回包带真实统计', !!aok && aok.stats.following === 1 && aok.stats.followers === 0);
  b.send({ t: 'follow', to: a.id });
  await a.wait(m => m.t === 'follow' && m.from === b.id);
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

  console.log('\n=== AI 陪玩：点一下加一个 ===');
  const waitCount = async (want) => {
    for (let i = 0; i < 40; i++) {
      a.send({ t: 'room_list' });
      const rl = await a.wait(m => {
        if (m.t !== 'room_list') return false;
        const r = (m.rooms || []).find(x => x.id === roomId);
        return r && r.count >= want;
      }, 1000);
      if (rl) return true;
      await sleep(250);
    }
    return false;
  };

  // 第一次点击：只加 1 个
  a.send({ t: 'room_fill_bots' });
  const sys1 = await a.wait(m => m.t === 'chat' && /1 位 AI 陪玩/.test(m.text), 7000);
  check('点一下提示只请 1 位', !!sys1);
  check('第一次点击后房间 1 真人+1 AI=2 人', await waitCount(2));

  // 第二次点击：再加 1 个（不再被"已就位"拒绝）
  a.send({ t: 'room_fill_bots' });
  const sys2 = await a.wait(m => m.t === 'chat' && /1 位 AI 陪玩/.test(m.text), 7000);
  check('可连续点击再加 1 位', !!sys2);
  check('第二次点击后房间变 3 人', await waitCount(3));

  // 两个 AI 名字不重复（机器人自动上麦，名字出现在 room_seats）
  a.q.length = 0; // 清掉之前广播的旧 seats 快照，避免拿到只有 1 个 AI 的过期帧
  a.send({ t: 'room_seats' });
  const seats = await a.wait(m => m.t === 'room_seats', 3000);
  const names = (seats && seats.seats || []).filter(Boolean).map(x => x.name).filter(n => /AI/.test(String(n)));
  check('多次邀请 AI 名字不重复', names.length >= 2 && new Set(names).size === names.length,
    'names=' + JSON.stringify(names));

  b.send({ t: 'room_join', roomId });
  await b.wait(m => m.t === 'room_joined');
  b.send({ t: 'room_fill_bots' });
  const denied = await b.wait(m => m.t === 'err' && /房主/.test(m.msg));
  check('非房主不能邀请 AI', !!denied);

  console.log('\n=== 重启后持久化 ===');
  a.close(); b.close();
  srv.kill();
  await sleep(500);
  startServer();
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
  srv.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); if (srv) srv.kill(); process.exit(1); });
