/*
 * 说话光圈专项测试（独立端口 3213）
 *  - 公麦：客户端上报真实音量 → 房间内成员（含旁观者）收到 voice_state
 *  - 伪造他人 uid 无效：服务端用会话身份覆盖
 *  - 离房立刻熄灭光圈；限流防刷
 *  - 狼人夜间：光圈只在存活狼人之间可见，好人/旁观者收不到
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = 3213;
const URL = 'ws://127.0.0.1:' + PORT;
const DATA_FILE = path.join(os.tmpdir(), 'kaimaila-test-voice-state-' + process.pid + '-' + Date.now() + '.json');
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; failures.push(name + (detail ? ' | ' + detail : '')); console.log('  ❌ ' + name + (detail ? ' | ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(name, uid) {
    this.name = name; this.uid = uid; this.id = null; this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      this.msgs.push(m);
      const idx = this.msgs.length - 1;
      if (m.t === 'welcome' || m.t === 'hello_ok') {
        this.id = m.id; this.publicId = m.publicId || this.publicId || '';
      }
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.tm); this.cursor = Math.max(this.cursor, idx + 1); w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise(r => this.ws.on('open', r));
    this.send({ t: 'hello', uid: this.uid, name: this.name });
    await this.wait(m => m.t === 'hello_ok', 1500);
  }
  send(obj) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  wait(p, ms = 3000) {
    for (let i = this.cursor; i < this.msgs.length; i++) if (p(this.msgs[i])) { this.cursor = i + 1; return Promise.resolve(this.msgs[i]); }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  all(t, pred) { return this.msgs.filter(m => m.t === t && (!pred || pred(m))); }
  last(t) { const a = this.all(t); return a[a.length - 1] || null; }
  drain() { this.msgs.length = 0; this.cursor = 0; }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function health() {
  return new Promise(r => http.get('http://127.0.0.1:' + PORT + '/health',
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth(n = 60) { for (let i = 0; i < n; i++) { if (await health()) return true; await sleep(100); } return false; }

(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), WW_FAST: '1', SOCIAL_BOTS: '0',
      KM_DATA_FILE: DATA_FILE },
    stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');

    console.log('\n[P0] 公麦说话光圈');
    const a = new Bot('说话者', 'voiceA'); await a.open();
    const b = new Bot('听者', 'voiceB'); await b.open();
    const outsider = new Bot('房外', 'voiceOut'); await outsider.open();
    a.send({ t: 'room_create', name: '光圈测试房' });
    const j = await a.wait(m => m.t === 'room_joined', 2000);
    const roomId = j.room.id;
    b.send({ t: 'room_join', roomId });
    await b.wait(m => m.t === 'room_joined', 2000);
    a.drain(); b.drain(); outsider.drain();

    a.send({ t: 'voice_state', on: true, level: 72 });
    const got = await b.wait(m => m.t === 'voice_state' && m.on, 1500);
    check('房间成员收到说话光圈', !!got && got.publicId === a.publicId && got.channel === 'room',
        got ? 'publicId=' + got.publicId + ' level=' + got.level : 'timeout');
    check('光圈携带真实音量等级', !!got && got.level === 72, 'level=' + (got && got.level));
    check('说话者与广播身份一致', !!got && got.name === '说话者');
    check('房间外成员收不到光圈', outsider.all('voice_state').length === 0);

    // 伪造 uid：服务端必须用会话身份覆盖（避开 120ms 限流窗口）
    await sleep(160);
    a.send({ t: 'voice_state', on: true, level: 10, uid: 'fakeUid', name: '冒名者' });
    const forged = await b.wait(m => m.t === 'voice_state' && m.level === 10, 1500);
    check('伪造 uid 被服务端覆盖', !!forged && forged.publicId === a.publicId && forged.name === '说话者');

    // 静音熄灭
    await sleep(150);
    a.send({ t: 'voice_state', on: false, level: 0 });
    const off = await b.wait(m => m.t === 'voice_state' && m.on === false, 1500);
    check('静音时光圈熄灭', !!off && off.publicId === a.publicId && off.level === 0);

    // 离房熄灭
    a.send({ t: 'room_leave' });
    await sleep(250);
    check('离房后广播熄灭光圈', b.all('voice_state', m => m.on === false).length >= 2);

    console.log('\n[P1] 狼人夜间光圈隔离');
    const bots = [];
    for (let i = 0; i < 9; i++) {
      const x = new Bot('VO' + i, 'voiceW' + i); await x.open(); bots.push(x);
    }
    bots[0].send({ t: 'room_create', name: '狼人光圈房' });
    const jr = await bots[0].wait(m => m.t === 'room_joined', 2000);
    const rid = jr.room.id;
    for (let i = 1; i < 9; i++) {
      bots[i].send({ t: 'room_join', roomId: rid });
      await bots[i].wait(m => m.t === 'room_joined', 2000);
    }
    const watcher = new Bot('旁观者', 'voiceWatcher'); await watcher.open();
    watcher.send({ t: 'room_join', roomId: rid });
    await watcher.wait(m => m.t === 'room_joined', 2000);
    bots[0].send({ t: 'ww_start' });
    await sleep(600);
    const wolves = bots.filter(x => x.last('ww_role') && x.last('ww_role').role === 'werewolf');
    const goods = bots.filter(x => x.last('ww_role') && x.last('ww_role').role !== 'werewolf');
    check('9人局3狼', wolves.length === 3, 'wolves=' + wolves.length);
    for (const x of [...bots, watcher]) x.drain();

    wolves[0].send({ t: 'voice_state', on: true, level: 88, channel: 'wolf' });
    await sleep(350);
    check('狼队友看到夜间光圈', wolves.slice(1).every(x =>
        x.all('voice_state').some(m => m.channel === 'wolf' && m.on && m.publicId === wolves[0].publicId)));
    check('发言狼自己看到光圈', wolves[0].all('voice_state').some(m => m.channel === 'wolf' && m.on));
    check('好人看不到狼人夜间光圈', goods.every(x => x.all('voice_state').length === 0));
    check('旁观者看不到狼人夜间光圈', watcher.all('voice_state').length === 0);

    goods[0].send({ t: 'voice_state', on: true, level: 99, channel: 'wolf' });
    const denied = await goods[0].wait(m => m.t === 'err' && /狼人/.test(m.msg), 1200);
    check('好人冒用狼人频道被拒绝', !!denied);
    check('冒用状态没有进入狼人频道', wolves.every(x =>
        !x.all('voice_state').some(m => m.publicId === goods[0].publicId && m.channel === 'wolf')));

    console.log('\n结果: ' + pass + '/' + (pass + fail));
    if (failures.length) console.log('失败项:\n - ' + failures.join('\n - '));
  } catch (e) {
    console.error('测试异常:', e);
    fail++;
  } finally {
    try { srv.kill(); } catch (_) {}
    setTimeout(() => process.exit(fail ? 1 : 0), 120);
  }
})();
