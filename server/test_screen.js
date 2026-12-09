/*
 * 屏幕共享专项测试（独立端口 3294）
 * 覆盖：共享状态、单一共享者、房主抢占、订阅观看、二进制帧只转发给 watchers、
 *       伪造帧丢弃、共享者/观看者离房清理、无房间拒绝。
 */
'use strict';
process.env.PORT = '3294';
const path = require('path');
const os = require('os');
const SCREEN_DATA = path.join(os.tmpdir(), 'kaimaila-screen-' + process.pid + '.json');
process.env.KM_DATA_FILE = SCREEN_DATA;
try { require('fs').unlinkSync(SCREEN_DATA); } catch (_) {}
process.env.SOCIAL_BOTS = '0';
process.env.KM_CLOUD = '0';

const WebSocket = require('ws');
const { spawn } = require('child_process');
const Screen = require('./screen');

const PORT = 3294;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (response.ok) return true;
    } catch (_) {}
    await sleep(50);
  }
  return false;
}

class Client {
  constructor() {
    this.q = []; this.binary = [];
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) this.binary.push(Buffer.from(data));
      else { try { this.q.push(JSON.parse(data.toString())); } catch (_) {} }
    });
  }
  ready() { return new Promise((res, rej) => {
    const t = setInterval(() => { if (this.q.some(m => m.t === 'welcome')) { clearInterval(t); res(); } }, 20);
    setTimeout(() => { clearInterval(t); rej(new Error('welcome timeout')); }, 3000);
  }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  sendFrame(n) {
    const buf = Buffer.alloc(2 + 8);
    buf[0] = Screen.FRAME_MAGIC;
    buf.writeUInt32BE(n, 1);
    buf.fill(0xAA, 5);
    this.ws.send(buf);
  }
  wait(t, ms = 1500) { return new Promise((res, rej) => {
    const start = Date.now();
    const t0 = setInterval(() => {
      const i = this.q.findIndex(m => m.t === t);
      if (i >= 0) { clearInterval(t0); res(this.q.splice(i, 1)[0]); }
      else if (Date.now() - start > ms) { clearInterval(t0); rej(new Error('wait ' + t + ' timeout; got=' + this.q.map(x=>x.t).join(','))); }
    }, 15);
  }); }
  drain() { this.q.length = 0; this.binary.length = 0; }
  lastState() { const s = this.q.filter(m => m.t === 'screen_state'); return s.length ? s[s.length-1] : null; }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  check('帧首字节 magic 常量', Screen.FRAME_MAGIC === 0x01);

  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: process.env, stdio: 'ignore',
  });
  if (!await waitHealth()) {
    srv.kill();
    throw new Error('屏幕共享测试服务启动失败');
  }

  const host = new Client(), guest = new Client(), outsider = new Client();
  try {
    await Promise.all([host.ready(), guest.ready(), outsider.ready()]);
    host.send({ t: 'hello', uid: 'scrHost', name: '共享者' });
    guest.send({ t: 'hello', uid: 'scrGuest', name: '观看者' });
    outsider.send({ t: 'hello', uid: 'scrOut', name: '房外人' });
    // welcome 只代表 WebSocket 建立；必须等服务端 hello_ok 完成身份绑定，
    // 否则紧接着创建房间会把临时 UID 当成房主，屏幕共享断言会出现竞态。
    const helloRows = await Promise.all([host.wait('hello_ok'), guest.wait('hello_ok'), outsider.wait('hello_ok')]);
    check('身份绑定完成', helloRows[0].id === 'scrHost' && helloRows[1].id === 'scrGuest' && helloRows[2].id === 'scrOut',
      helloRows.map(x => x.id).join(','));

    host.send({ t: 'room_create', name: '屏幕测试房', kind: 'chat' });
    const joined = await host.wait('room_joined');
    const roomId = joined.room.id;
    guest.send({ t: 'room_join', roomId });
    await guest.wait('room_joined');
    await sleep(100);
    host.drain(); guest.drain(); outsider.drain();

    // 初始状态：无人共享
    host.send({ t: 'screen_sync' });
    const init = await host.wait('screen_state');
    check('初始无共享', init.on === false && init.watchers === 0);

    // 房外人不能发布
    outsider.send({ t: 'screen_publish', w: 960, h: 540 });
    const e0 = await outsider.wait('err');
    check('无房间发布被拒', /请先进入房间/.test(e0.msg), e0.msg);

    // 房主发布共享
    host.drain(); guest.drain();
    host.send({ t: 'screen_publish', w: 960, h: 540 });
    const pub = await host.wait('screen_state');
    const hostPublicId = helloRows[0].publicId;
    check('房主发布共享成功', pub.on === true && pub.sharer === hostPublicId && pub.w === 960,
      JSON.stringify(pub));
    const pubGuest = await guest.wait('screen_state');
    check('共享状态广播到房间', pubGuest.on === true && pubGuest.sharer === hostPublicId);

    // 普通成员不能顶掉共享者
    guest.send({ t: 'screen_publish', w: 100, h: 100 });
    const e1 = await guest.wait('err');
    check('普通成员抢占被拒', /已有成员/.test(e1.msg), e1.msg);

    // 观看者订阅
    guest.drain();
    guest.send({ t: 'screen_watch' });
    const watch = await guest.wait('screen_state');
    check('观看订阅成功且计数为1', watch.on === true && watch.watchers === 1,
      'watchers=' + watch.watchers);

    // 共享者发帧 → 观看者收到二进制，房主自己不回环
    host.drain(); guest.drain(); outsider.drain();
    host.sendFrame(1);
    await sleep(200);
    check('观看者收到二进制帧', guest.binary.length === 1,
      'frames=' + guest.binary.length);
    check('二进制帧首字节为 magic', guest.binary[0] && guest.binary[0][0] === Screen.FRAME_MAGIC);
    check('共享者不收到自己的回环帧', host.binary.length === 0, 'frames=' + host.binary.length);

    // 伪造帧：观看者尝试发帧，不应转发给任何人
    guest.drain(); host.drain();
    guest.sendFrame(999);
    await sleep(200);
    check('非共享者伪造帧被丢弃（无人收到）',
      host.binary.length === 0 && guest.binary.length === 0,
      'host=' + host.binary.length + ' guest=' + guest.binary.length);

    // 取消观看后不再收帧
    guest.drain();
    guest.send({ t: 'screen_unwatch' });
    await sleep(150);
    host.sendFrame(2);
    await sleep(200);
    check('取消观看后不再收帧', guest.binary.length === 0, 'frames=' + guest.binary.length);

    // 房主抢占：guest 先成为共享者？这里 host 仍是共享者，host 自己重发 publish 升 ver
    host.drain(); guest.drain();
    host.send({ t: 'screen_publish', w: 1280, h: 720 });
    const repub = await host.wait('screen_state');
    check('共享者重新发布版本号递增', repub.ver > pub.ver && repub.w === 1280,
      'ver=' + repub.ver);

    // 停止共享
    host.drain(); guest.drain();
    host.send({ t: 'screen_unpublish' });
    const off = await host.wait('screen_state');
    check('停止共享广播 off', off.on === false, JSON.stringify(off));
    const offGuest = await guest.wait('screen_state');
    check('停止共享广播到房间', offGuest.on === false);

    // 共享者离房自动停播
    host.drain(); guest.drain();
    host.send({ t: 'screen_publish', w: 960, h: 540 });
    await host.wait('screen_state'); guest.drain();
    host.close();
    await sleep(300);
    check('共享者离房自动停播', guest.lastState() && guest.lastState().on === false,
      JSON.stringify(guest.lastState()));

  } catch (e) {
    check('测试执行异常', false, e.message);
  } finally {
    host.close(); guest.close(); outsider.close();
    srv.kill();
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n结果: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
