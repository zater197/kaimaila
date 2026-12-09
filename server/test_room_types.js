/*
 * 新增两种房间端到端测试：
 *  陪伴房 companion：仅2座，坐满后第三人进不来；两位上座者能打字+语音信令；未上座被拒。
 *  聚会房 party：17座（顶部1主位+下方4×4），满员后旁观者只能打字，语音被服务端拒绝。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

// 不占用固定端口：Windows 上其它进程的 TIME_WAIT/临时连接可能让 3888
// 偶发无法监听，导致整个套件在业务断言前直接假失败。
const PORT = 30000 + (process.pid % 19999);
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}
class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      this.msgs.push(m);
      if (m.t === 'welcome' || m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId || this.publicId; }
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.tm); this.cursor = Math.max(this.cursor, this.msgs.indexOf(m) + 1); w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise((res, rej) => {
      const tm = setTimeout(() => rej(new Error('connect timeout')), 3000);
      this.ws.on('open', () => { clearTimeout(tm); res(); });
    });
    this.send({ t: 'hello', name: this.name });
    await this.wait(m => m.t === 'hello_ok', 2000);
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  wait(p, ms = 2500) {
    for (let i = this.cursor; i < this.msgs.length; i++) if (p(this.msgs[i])) {
      this.cursor = i + 1; return Promise.resolve(this.msgs[i]);
    }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}
function health() {
  return new Promise(r => http.get(`http://127.0.0.1:${PORT}/health`,
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth() { for (let i = 0; i < 80; i++) { if (await health()) return true; await sleep(100); } return false; }

async function companionCase(srv) {
  console.log('\n[陪伴房 companion]');
  const bots = [];
  for (let i = 0; i < 3; i++) { const b = new Bot('陪' + (i + 1)); await b.open(); bots.push(b); }
  bots[0].send({ t: 'room_create', name: '二人陪伴', kind: 'companion' });
  const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
  check('陪伴房创建成功且 kind 正确', !!j && j.room.kind === 'companion' && j.room.seatLimit === 2,
    j ? j.room.kind + '/' + j.room.seatLimit : '无');
  const roomId = j.room.id;
  bots[1].send({ t: 'room_join', roomId });
  const j2 = await bots[1].wait(m => m.t === 'room_joined', 2000);
  check('第2人成功入房并上座', !!j2 && j2.room.seatsFilled === 2 && j2.spectator === false,
    j2 ? 'filled=' + j2.room.seatsFilled + ' spec=' + j2.spectator : '无');

  // 第三人进不来
  bots[2].send({ t: 'room_join', roomId });
  const err3 = await bots[2].wait(m => m.t === 'err', 2000);
  check('第3人被拒绝进入', !!err3 && /已满/.test(err3.msg), err3 ? err3.msg : '无');
  check('第3人未收到 room_joined', !bots[2].msgs.some(m => m.t === 'room_joined'));

  // 上座者可语音信令/打字
  bots[0].send({ t: 'voice_state', on: true, level: 30, channel: 'room' });
  await sleep(200);
  check('上座者语音光圈能广播', bots[1].msgs.some(m => m.t === 'voice_state' && m.publicId === bots[0].publicId && m.on));
  bots[0].send({ t: 'chat', text: '你好呀' });
  await sleep(200);
  check('两人可打字聊天', bots[1].msgs.some(m => m.t === 'chat' && m.text === '你好呀'));

  // ---- 房主麦位管理：禁麦 / 踢人（服务端权威） ----
  console.log('\n[麦位管理 mute/kick]');
  // 非房主不能禁麦
  bots[1].send({ t: 'room_mute', id: bots[0].id, mute: true });
  await sleep(150);
  check('非房主禁麦被拒绝', bots[1].msgs.some(m => m.t === 'err' && /只有房主/.test(m.msg)));
  // 房主禁麦第2人
  bots[0].send({ t: 'room_mute', publicId: bots[1].publicId, mute: true });
  await sleep(200);
  check('房主禁麦后座位带 muted 标记', (() => {
    const s = bots[0].msgs.filter(m => m.t === 'room_seats').slice(-1)[0];
    const p = (s?.seats || []).find(x => x && x.publicId === bots[1].publicId);
    return !!p && p.muted === true;
  })());
  check('被禁麦者收到停麦通知', bots[1].msgs.some(m => m.t === 'voice_seat_off'));
  // 被禁麦者说话被拒
  bots[1].send({ t: 'voice_state', on: true, level: 40, channel: 'room' });
  await sleep(150);
  check('被禁麦者语音被拒绝', bots[1].msgs.some(m => m.t === 'err' && /禁麦/.test(m.msg)));
  // 解禁
  bots[0].send({ t: 'room_mute', publicId: bots[1].publicId, mute: false });
  await sleep(150);
  // 房主踢第2人下座
  bots[0].send({ t: 'room_kick_seat', publicId: bots[1].publicId });
  await sleep(200);
  check('被踢者收到下座通知', bots[1].msgs.some(m => m.t === 'err' && /请下座位/.test(m.msg)));
  check('踢人后座位空出', (() => {
    const s = bots[0].msgs.filter(m => m.t === 'room_seats').slice(-1)[0];
    return !!s && !s.seats.some(x => x && x.publicId === bots[1].publicId);
  })());

  bots.forEach(b => b.close());
}

async function partyCase(srv) {
  console.log('\n[聚会房 party]');
  const bots = [];
  for (let i = 0; i < 19; i++) { const b = new Bot('聚' + (i + 1)); await b.open(); bots.push(b); }
  bots[0].send({ t: 'room_create', name: '大聚会', kind: 'party' });
  const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
  check('聚会房创建成功且 17 座', !!j && j.room.kind === 'party' && j.room.seatLimit === 17,
    j ? j.room.kind + '/' + j.room.seatLimit : '无');
  const roomId = j.room.id;
  for (let i = 1; i < 19; i++) {
    bots[i].send({ t: 'room_join', roomId });
    await bots[i].wait(m => m.t === 'room_joined', 2000);
  }
  await sleep(300);
  const last = bots[18];
  const joinedLast = last.msgs.find(m => m.t === 'room_joined');
  check('第19人可作为旁观者进房', !!joinedLast);
  check('满员后旁观者 spectator=true', joinedLast && joinedLast.spectator === true,
    joinedLast ? 'spec=' + joinedLast.spectator : '无');
  const seatMsg = bots[0].msgs.filter(m => m.t === 'room_seats').slice(-1)[0];
  check('座位快照广播 17 座且主位标记', seatMsg && seatMsg.seats.length === 17 && seatMsg.mainSeat === 1,
    seatMsg ? seatMsg.seats.length + '/main=' + seatMsg.mainSeat : '无');
  const filled = seatMsg.seats.filter(Boolean).length;
  check('17 个座位被坐满', filled === 17, 'filled=' + filled);

  // 旁观者不能语音，但能打字
  last.send({ t: 'voice_state', on: true, level: 50, channel: 'room' });
  await sleep(200);
  const voiceErr = last.msgs.find(m => m.t === 'err' && /未上座/.test(m.msg));
  check('旁观者语音被服务端拒绝', !!voiceErr, voiceErr ? voiceErr.msg : '无');
  check('旁观者光圈没被广播', !bots[0].msgs.some(m => m.t === 'voice_state' && m.publicId === last.publicId && m.on));
  last.send({ t: 'signal', to: bots[0].id, data: { fake: 1 } });
  await sleep(150);
  check('旁观者语音信令被拒绝', last.msgs.some(m => m.t === 'err' && /未上座/.test(m.msg)));
  last.send({ t: 'chat', text: '我只能打字' });
  await sleep(200);
  check('旁观者可以打字聊天', bots[0].msgs.some(m => m.t === 'chat' && m.text === '我只能打字'));

  // 上座者语音正常
  bots[0].send({ t: 'voice_state', on: true, level: 40, channel: 'room' });
  await sleep(200);
  check('上座者语音仍可广播', bots[1].msgs.some(m => m.t === 'voice_state' && m.publicId === bots[0].publicId && m.on));

  bots.forEach(b => b.close());
}

async function run() {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: path.join(os.tmpdir(), `kaimaila-roomtypes-${process.pid}-${PORT}.json`) },
    stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');
    await companionCase(srv);
    await partyCase(srv);
  } finally {
    srv.kill('SIGKILL');
  }
  console.log(`\n==========\n通过 ${pass}/${pass + fail}\n==========`);
  process.exit(fail ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
