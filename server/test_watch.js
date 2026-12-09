/*
 * 一起看电影（同步观影房）专项测试（独立端口 3292）
 * 覆盖：权威时间轴、房主放映权限、播放/暂停/拖动/倍速/结束、
 *       放映员心跳校准、非房主劫持防护、成员列表握手、URL 安全过滤。
 */
'use strict';
process.env.PORT = '3292';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-watch.json');
try { require('fs').unlinkSync(require('path').join(__dirname, 'data', 'test-watch.json')); } catch (_) {}
process.env.SOCIAL_BOTS = '0';
process.env.KM_CLOUD = '0';
process.env.KM_MEDIA_ALLOWLIST = 'cdn.example.com';

const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const crypto = require('crypto');
const Watch = require('./watch');

const PORT = 3292;
const HOST_UID = 'u' + crypto.randomBytes(8).toString('hex');
const GUEST_UID = 'u' + crypto.randomBytes(8).toString('hex');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

class Client {
  constructor() {
    this.id = null; this.publicId = null; this.q = [];
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', raw => { try { const m = JSON.parse(raw); if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; } this.q.push(m); } catch (_) {} });
  }
  ready() { return new Promise((res, rej) => {
    const t = setInterval(() => { if (this.q.some(m => m.t === 'welcome')) { clearInterval(t); res(); } }, 20);
    setTimeout(() => { clearInterval(t); rej(new Error('welcome timeout')); }, 3000);
  }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(t, ms = 1500) { return new Promise((res, rej) => {
    const start = Date.now();
    const t0 = setInterval(() => {
      const i = this.q.findIndex(m => m.t === t);
      if (i >= 0) { clearInterval(t0); res(this.q.splice(i, 1)[0]); }
      else if (Date.now() - start > ms) { clearInterval(t0); rej(new Error('wait ' + t + ' timeout; got=' + this.q.map(x=>x.t).join(','))); }
    }, 15);
  }); }
  has(t) { return this.q.some(m => m.t === t); }
  drain() { this.q.length = 0; }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  // --- 纯函数：权威时间轴计算（不依赖网络） ---
  const st = { playing: true, position: 10, baseAt: 1000, rate: 1, duration: 0 };
  check('时间轴：播放中按 baseAt 推进', Watch.positionAt(st, 3000) === 12,
    'got=' + Watch.positionAt(st, 3000));
  check('时间轴：倍速推进', Watch.positionAt({ ...st, rate: 2 }, 3000) === 14,
    'got=' + Watch.positionAt({ ...st, rate: 2 }, 3000));
  check('时间轴：暂停时不推进', Watch.positionAt({ ...st, playing: false }, 99999) === 10,
    'got=' + Watch.positionAt({ ...st, playing: false }, 99999));
  check('时间轴：无状态返回 0', Watch.positionAt(null, Date.now()) === 0);

  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: process.env, stdio: 'ignore',
  });
  await sleep(600);

  const host = new Client(), guest = new Client();
  try {
    await Promise.all([host.ready(), guest.ready()]);
    host.send({ t: 'hello', uid: HOST_UID, name: '放映员' });
    guest.send({ t: 'hello', uid: GUEST_UID, name: '观众' });
    await sleep(200);

    host.send({ t: 'room_create', name: '观影测试房', kind: 'chat' });
    const joined = await host.wait('room_joined');
    const roomId = joined.room.id;
    guest.send({ t: 'room_join', roomId });
    await guest.wait('room_joined');
    await sleep(100);
    host.drain(); guest.drain();

    // watch_peers：覆盖页语音握手拿到的成员列表
    host.send({ t: 'watch_peers' });
    const peers = await host.wait('watch_peers');
    check('watch_peers 返回房间成员', Array.isArray(peers.peers)
      && peers.peers.includes(host.publicId) && peers.peers.includes(guest.publicId),
      'peers=' + JSON.stringify(peers.peers));

    // watch_sync：未放映时返回空状态
    host.send({ t: 'watch_sync' });
    const init = await host.wait('watch_state');
    check('watch_sync 初始无影片', init.hasWatch === false && init.playing === false
      && init.position === 0, 'hasWatch=' + init.hasWatch);

    // 非房主不能放电影
    guest.send({ t: 'watch_open', url: 'https://example.com/a.mp4', title: '偷放' });
    const e1 = await guest.wait('err');
    check('非房主放映被拒', /只有房主/.test(e1.msg), e1.msg);

    // 房主放电影，合法 https 直链
    host.drain(); guest.drain();
    host.send({ t: 'watch_open', url: 'https://cdn.example.com/movie.mp4', title: '测试电影', duration: 600 });
    const open = await host.wait('watch_state');
    check('房主放映成功', open.url === 'https://cdn.example.com/movie.mp4'
      && open.title === '测试电影' && open.playing === false, 'url=' + open.url);
    const openGuest = await guest.wait('watch_state');
    check('放映状态广播到观众', openGuest.url === open.url && openGuest.by === HOST_UID);
    check('放映版本递增', open.ver >= 1, 'ver=' + open.ver);

    // URL 安全过滤：javascript: 被清空
    host.drain();
    host.send({ t: 'watch_open', url: 'javascript:alert(1)', title: '恶意' });
    const bad = await host.wait('watch_state');
    check('危险协议 URL 被过滤', bad.url === '', 'url=' + bad.url);

    // 重新放一部正常影片用于控制测试
    host.drain(); guest.drain();
    host.send({ t: 'watch_open', url: 'https://cdn.example.com/movie.mp4', title: '测试电影', duration: 600 });
    await host.wait('watch_state'); guest.drain();

    // 非房主不能控制播放
    guest.send({ t: 'watch_ctl', action: 'play' });
    const e2 = await guest.wait('err');
    check('非房主播放控制被拒', /只有房主/.test(e2.msg), e2.msg);

    // 房主 play → 全书同步 playing
    host.drain(); guest.drain();
    host.send({ t: 'watch_ctl', action: 'play' });
    const play = await host.wait('watch_state');
    check('播放控制 playing=true', play.playing === true && play.rate === 1);
    const playGuest = await guest.wait('watch_state');
    check('播放广播到观众', playGuest.playing === true);
    await sleep(400);
    host.send({ t: 'watch_sync' });
    const progressed = await host.wait('watch_state');
    check('权威位置随时间推进', progressed.position > play.position,
      'before=' + play.position + ' after=' + progressed.position);

    // seek 到 120 秒
    host.drain(); guest.drain();
    host.send({ t: 'watch_ctl', action: 'seek', position: 120 });
    const seek = await host.wait('watch_state');
    check('拖动定位生效', Math.abs(seek.position - 120) < 1.5, 'pos=' + seek.position);
    const seekGuest = await guest.wait('watch_state');
    check('拖动广播到观众', Math.abs(seekGuest.position - 120) < 1.5, 'pos=' + seekGuest.position);

    // seek 越界被夹到时长内（duration=600）
    host.drain();
    host.send({ t: 'watch_ctl', action: 'seek', position: 99999 });
    const seekClamped = await host.wait('watch_state');
    check('拖动越界被夹紧到时长', seekClamped.position <= 600, 'pos=' + seekClamped.position);

    // rate 倍速：合法值生效，非法值回落 1
    host.drain();
    host.send({ t: 'watch_ctl', action: 'rate', rate: 1.5 });
    const rate = await host.wait('watch_state');
    check('倍速切换生效', rate.rate === 1.5, 'rate=' + rate.rate);
    host.drain();
    host.send({ t: 'watch_ctl', action: 'rate', rate: 99 });
    const rateBad = await host.wait('watch_state');
    check('非法倍速回落 1', rateBad.rate === 1, 'rate=' + rateBad.rate);

    // 放映员心跳校准：非房主上报忽略
    guest.drain();
    guest.send({ t: 'watch_tick', position: 999 });
    await sleep(200);
    check('非房主心跳被忽略（无广播）', !guest.has('watch_state'), 'guestMsgs=' + guest.q.map(x=>x.t).join(','));

    // 放映员大幅偏离时服务端校正
    host.drain(); guest.drain();
    host.send({ t: 'watch_tick', position: 300 });
    const tick = await host.wait('watch_state');
    check('放映员心跳触发校准', Math.abs(tick.position - 300) < 3, 'pos=' + tick.position);
    const tickGuest = await guest.wait('watch_state');
    check('校准广播到观众', Math.abs(tickGuest.position - 300) < 3, 'pos=' + tickGuest.position);

    // pause：位置冻结
    host.drain(); guest.drain();
    host.send({ t: 'watch_ctl', action: 'pause' });
    const pause = await host.wait('watch_state');
    check('暂停 playing=false', pause.playing === false);
    await sleep(350);
    host.send({ t: 'watch_sync' });
    const stillPaused = await host.wait('watch_state');
    check('暂停后位置冻结', Math.abs(stillPaused.position - pause.position) < 0.2,
      'before=' + pause.position + ' after=' + stillPaused.position);

    // end：回到片头
    host.drain(); guest.drain();
    host.send({ t: 'watch_ctl', action: 'end' });
    const end = await host.wait('watch_state');
    check('结束回到片头', end.playing === false && end.position === 0, 'pos=' + end.position);

  } catch (e) {
    check('测试执行异常', false, e.message);
  } finally {
    host.close(); guest.close();
    srv.kill();
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n结果: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
