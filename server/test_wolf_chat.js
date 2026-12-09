/*
 * 狼人夜间私密频道专项测试
 *  - 密语只有存活狼人互相可见，好人与旁观者都收不到
 *  - 夜间语音信令服务端核验身份，只转发给狼队友
 *  - 伪造 signal.channel=wolf 不能绕过身份校验
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = 3212;
const URL = 'ws://127.0.0.1:' + PORT;
const DATA_FILE = path.join(os.tmpdir(), 'kaimaila-test-wolf-chat-' + process.pid + '-' + Date.now() + '.json');
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; failures.push(name + (detail ? ' | ' + detail : '')); console.log('  ❌ ' + name + (detail ? ' | ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      this.msgs.push(m);
      const idx = this.msgs.length - 1;
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.publicId || m.id;
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.tm); this.cursor = Math.max(this.cursor, idx + 1); w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise(r => this.ws.on('open', r));
    this.send({ t: 'hello', name: this.name });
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
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { const a = this.all(t); return a[a.length - 1] || null; }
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
    console.log('\n[P0] 9 人局发牌');
    const bots = [];
    for (let i = 0; i < 9; i++) { const b = new Bot('WC' + i); await b.open(); bots.push(b); }
    bots[0].send({ t: 'room_create', name: 'WC房' });
    const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
    const roomId = j.room.id;
    for (let i = 1; i < 9; i++) {
      bots[i].send({ t: 'room_join', roomId });
      await bots[i].wait(m => m.t === 'room_joined', 2000);
    }
    const watcher = new Bot('WC旁观');
    await watcher.open();
    watcher.send({ t: 'room_join', roomId });
    const wj = await watcher.wait(m => m.t === 'room_joined', 2000);
    check('第10人只能旁观不上麦', !!wj && wj.seats.filter(Boolean).length === 9);

    bots[0].send({ t: 'ww_start' });
    await sleep(500);
    const wolves = bots.filter(b => b.last('ww_role')?.role === 'werewolf');
    const goods = bots.filter(b => b.last('ww_role') && b.last('ww_role').role !== 'werewolf');
    check('9人局发出3狼', wolves.length === 3, 'wolves=' + wolves.length);
    check('狼人收到互认名单', wolves.every(b => !!b.last('ww_mates')));
    check('好人收不到狼人名单', goods.every(b => !b.last('ww_mates')));

    console.log('\n[P1] 狼人密语隔离');
    const [w1, w2, w3] = wolves;
    w1.send({ t: 'ww_wolf_chat', text: '今晚刀6号' });
    await sleep(300);
    check('狼队友收到密语', [w2, w3].every(b =>
      b.all('ww_wolf_chat').some(m => m.text === '今晚刀6号')));
    check('发言狼自己也收到密语', w1.all('ww_wolf_chat').some(m => m.text === '今晚刀6号'));
    check('好人收不到密语', goods.every(b => b.all('ww_wolf_chat').length === 0));
    check('旁观者收不到密语', watcher.all('ww_wolf_chat').length === 0);

    goods[0].send({ t: 'ww_wolf_chat', text: '我是假狼' });
    const denied = await goods[0].wait(m => m.t === 'err' && /只有狼人/.test(m.msg), 1200);
    check('好人冒用密语被拒绝', !!denied);
    check('冒用密语没有进入狼人频道', wolves.every(b =>
      !b.all('ww_wolf_chat').some(m => m.text === '我是假狼')));

    console.log('\n[P2] 夜间狼人语音信令隔离');
    w1.send({ t: 'ww_wolf_signal', to: w2.id, data: { type: 'offer', sdp: 'fake-sdp' } });
    const voiceMsg = await w2.wait(m => m.t === 'signal' && m.channel === 'wolf', 1500);
    check('狼队友收到夜间语音信令', !!voiceMsg && voiceMsg.data.sdp === 'fake-sdp');
    check('好人收不到狼人语音信令', goods.every(b =>
      !b.all('signal').some(m => m.channel === 'wolf')));
    check('旁观者收不到狼人语音信令', !watcher.all('signal').some(m => m.channel === 'wolf'));

    // 夜间说话状态也只发给存活狼人，好人/旁观者连光圈都看不到
    w1.send({ t: 'voice_state', on: true, level: 88, channel: 'wolf' });
    const wolfState = await w2.wait(m => m.t === 'voice_state' && m.channel === 'wolf', 1500);
    check('狼人夜间说话状态只发给狼队友', !!wolfState && wolfState.publicId === w1.id);
    check('好人收不到狼人夜间说话状态', goods.every(b =>
      !b.all('voice_state').some(m => m.channel === 'wolf')));
    check('旁观者收不到狼人夜间说话状态', !watcher.all('voice_state').some(m => m.channel === 'wolf'));

    // 关键：夜里狼人不许出现在公麦，否则声音会被好人听到
    await sleep(180); // 服务端对 voice_state 有 120ms 防刷，避免被误判为丢弃
    w1.send({ t: 'voice_state', on: true, level: 88, channel: 'room' });
    const deniedRoomState = await w1.wait(m => m.t === 'err' && /私密语音/.test(m.msg), 1500);
    check('狼人夜间不能上报公麦说话状态', !!deniedRoomState);
    check('好人收不到狼人的公麦说话状态', goods.every(b =>
      !b.all('voice_state').some(m => m.publicId === w1.id && m.channel === 'room')));

    w1.send({ t: 'signal', to: w2.id, channel: 'room', data: { type: 'offer', sdp: 'room-leak' } });
    const deniedRoomSignal = await w1.wait(m => m.t === 'err' && /公麦/.test(m.msg), 1500);
    check('狼人夜间不能连接公麦信令', !!deniedRoomSignal);
    check('狼队友也收不到狼人的公麦信令', !w2.all('signal').some(m =>
      m.channel === 'room' && m.from === w1.id && m.data.sdp === 'room-leak'));

    w1.send({ t: 'ww_wolf_signal', to: goods[0].id, data: { type: 'offer' } });
    const badTarget = await w1.wait(m => m.t === 'err' && /队友/.test(m.msg), 1200);
    check('狼人不能向好人发起语音专线', !!badTarget);

    goods[0].send({ t: 'ww_wolf_signal', to: goods[1].id, data: {} });
    const badSender = await goods[0].wait(m => m.t === 'err' && /只有存活狼人/.test(m.msg), 1200);
    check('好人不能发起狼人语音', !!badSender);

    w1.send({ t: 'signal', to: w2.id, channel: 'wolf', data: { type: 'offer' } });
    const spoof = await w1.wait(m => m.t === 'err' && /加密频道/.test(m.msg), 1200);
    check('伪造 signal.channel=wolf 被拒绝', !!spoof);

    console.log('\n[P3] 天亮后语音自动失效');
    // 夜晚操作窗口在测试模式下约 2.5 秒，等待进入白天阶段
    await sleep(9000);
    const dayReached = bots.some(b => b.all('ww_phase').some(m =>
      ['dawn', 'speech', 'vote', 'exiled'].includes(m.phase)));
    check('已进入白天阶段', dayReached);
    if (dayReached) {
      w1.send({ t: 'ww_wolf_signal', to: w2.id, data: { type: 'offer' } });
      const deniedDay = await w1.wait(m => m.t === 'err' && /夜晚/.test(m.msg), 1500);
      check('白天狼人语音被服务端拒绝', !!deniedDay);
      w1.send({ t: 'ww_wolf_chat', text: '白天继续密语' });
      await sleep(200);
      check('白天狼人文字密语仍可用', w2.all('ww_wolf_chat').some(m => m.text === '白天继续密语'));
    }
  } catch (e) {
    console.error('测试异常:', e);
    check('测试执行无异常', false, String(e));
  } finally {
    console.log(`\n========== 成绩：${pass}/${pass + fail} = ${(pass / (pass + fail) * 100).toFixed(1)} 分 ==========`);
    if (failures.length) console.log('❌ 问题项:\n  - ' + failures.join('\n  - '));
    process.exitCode = fail ? 1 : 0;
    srv.kill('SIGKILL');
  }
})();
