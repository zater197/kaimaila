/* 房间动态时间线专项测试：统一验证点赞、礼物、治理事件的服务端权威与隐私边界。 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = 3893;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(v, name) { if (v) { pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name); } }

class Bot {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; }
  async open() {
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (_) { return; }
      this.msgs.push(m);
      if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.tm); w.r(m);
      }
    });
    await new Promise((resolve, reject) => {
      const tm = setTimeout(() => reject(new Error('connect ' + this.name)), 5000);
      this.ws.on('open', () => { clearTimeout(tm); resolve(); });
      this.ws.on('error', () => {});
    });
    this.send({ t: 'hello', name: this.name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  drain() { this.msgs.length = 0; }
  wait(p, ms = 2500) {
    for (const m of this.msgs) if (p(m)) return Promise.resolve(m);
    return new Promise(resolve => {
      const w = { p, r: resolve };
      w.tm = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); resolve(null); }, ms);
      this.waiters.push(w);
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}
function health() {
  return new Promise(resolve => http.get(`http://127.0.0.1:${PORT}/health`, r => { r.resume(); resolve(r.statusCode === 200); }).on('error', () => resolve(false)));
}

async function main() {
  const data = path.join(os.tmpdir(), 'kaimaila-test-room-activity-' + process.pid + '.json');
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), KM_CLOUD: '0', KM_DATA_FILE: data }, stdio: 'ignore',
  });
  let host, guest;
  try {
    for (let i = 0; i < 50 && !(await health()); i++) await sleep(100);
    host = new Bot('动态房主'); guest = new Bot('动态访客');
    await Promise.all([host.open(), guest.open()]);
    host.send({ t: 'room_create', name: '动态测试房', kind: 'chat' });
    const created = await host.wait(m => m.t === 'room_joined');
    const roomId = created && created.room && created.room.id;
    guest.send({ t: 'room_join', roomId });
    await guest.wait(m => m.t === 'room_joined');

    host.drain(); guest.drain();
    host.send({ t: 'room_activity' });
    const empty = await host.wait(m => m.t === 'room_activity');
    ok(!!empty && Array.isArray(empty.items), '进入房间可拉取统一动态时间线');

    host.drain(); guest.drain();
    host.send({ t: 'room_like' });
    const like = await host.wait(m => m.t === 'room_activity_event' && m.event && m.event.type === 'like');
    ok(!!like && like.event.actorPublicId === host.publicId, '点赞事件使用 actorPublicId');
    ok(!!like && !Object.prototype.hasOwnProperty.call(like.event, 'actor') && !Object.prototype.hasOwnProperty.call(like.event, 'uid'),
      '点赞事件不暴露内部 uid');

    host.drain(); guest.drain();
    host.send({ t: 'gift_send', giftId: 'tea', to: guest.id, count: 1, clientOrderId: 'activity-' + Date.now() });
    await host.wait(m => m.t === 'gift_ok');
    const gift = await guest.wait(m => m.t === 'room_activity_event' && m.event && m.event.type === 'gift');
    ok(!!gift && gift.event.actorPublicId === host.publicId, '礼物进入同一条房间动态流');
    ok(!!gift && !Object.prototype.hasOwnProperty.call(gift.event, 'cost') && gift.event.value === 0,
      '礼物动态不外发具体消费金额');

    host.drain();
    host.send({ t: 'room_set_limit', limit: 8 });
    const profile = await host.wait(m => m.t === 'room_activity_event' && m.event && m.event.type === 'room_limit');
    ok(!!profile && profile.event.actorPublicId === host.publicId, '房间治理动作进入动态流');

    host.drain();
    host.send({ t: 'room_stats' });
    const stats = await host.wait(m => m.t === 'room_stats');
    ok(!!stats && Array.isArray(stats.activity) && stats.activity.length >= 3, '房间统计包含最近动态');

    console.log(`房间动态时间线：${pass}/${pass + fail}`);
  } finally {
    if (host) host.close(); if (guest) guest.close();
    srv.kill();
  }
  process.exitCode = fail ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
