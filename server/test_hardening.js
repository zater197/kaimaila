/*
 * 专业加固测试（独立端口 3213）
 * 覆盖：超大包、信令越权、跨房隔离、刷屏限流、语音状态风暴、礼物重放、重连座位回收、非房主开局。
 */
'use strict';
process.env.PORT = '3213';
process.env.SOCIAL_BOTS = '0';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-hardening.json');

const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3213, URL = 'ws://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; console.log('  ✅ ' + name); }
  else { fail++; failures.push(name + (detail ? ' | ' + detail : '')); console.log('  ❌ ' + name + (detail ? ' | ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function health() {
  return new Promise(r => http.get('http://127.0.0.1:' + PORT + '/health',
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}

class Client {
  constructor(name, uid) {
    this.name = name; this.uid = uid; this.id = null; this.q = [];
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => { try { this.q.push(JSON.parse(raw.toString())); } catch (_) {} });
    this.ws.on('error', () => {});
  }
  async open() {
    let sent = false;
    for (let i = 0; i < 100; i++) {
      if (this.ws.readyState === 1) {
        this.send({ t: 'hello', uid: this.uid, name: this.name });
        sent = true;
        break;
      }
      await sleep(20);
    }
    if (!sent) throw new Error('socket never opened');
    for (let i = 0; i < 100; i++) {
      const m = this.q.find(x => x.t === 'hello_ok');
      if (m) { this.id = m.id; this.publicId = m.publicId || ''; return; }
      await sleep(20);
    }
    throw new Error('hello timeout; got=' + this.q.map(x => x.t).join(','));
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  raw(s) { if (this.ws.readyState === 1) this.ws.send(s); }
  drain() { this.q.length = 0; }
  all(t) { return this.q.filter(m => m.t === t); }
  async wait(p, ms = 2000) {
    const start = Date.now();
    for (;;) {
      const i = this.q.findIndex(p);
      if (i >= 0) return this.q.splice(i, 1)[0];
      if (Date.now() - start > ms) return null;
      await sleep(15);
    }
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname, stdio: 'ignore',
  });
  try {
    for (let i = 0; i < 80 && !await health(); i++) await sleep(100);
    if (!await health()) throw new Error('测试服务未启动');

    const a = new Client('加固A', 'hardA');
    const b = new Client('加固B', 'hardB');
    await a.open(); await b.open();

    console.log('\n[P0] 超大包与异常帧');
    a.send({ t: 'room_create', name: '加固房', kind: 'chat' });
    const joined = await a.wait(m => m.t === 'room_joined');
    const roomId = joined && joined.room && joined.room.id;
    check('创建房间成功', !!roomId);
    b.send({ t: 'room_join', roomId });
    await b.wait(m => m.t === 'room_joined');
    a.raw(JSON.stringify({ t: 'chat', text: 'X'.repeat(300 * 1024) }));
    await sleep(400);
    check('超大包没有打垮服务器', await health());
    const b2 = new Client('加固C', 'hardC');
    await b2.open();
    check('超大包后仍可接入新客户端', !!b2.id);
    // 超大包会被服务端主动断开（预期），后续改用健康连接继续测
    const main = new Client('加固A2', 'hardA2');
    await main.open();
    main.send({ t: 'room_join', roomId });
    await main.wait(m => m.t === 'room_joined');

    console.log('\n[P1] 信令越权与跨房隔离');
    main.send({ t: 'signal', to: b.id, channel: 'wolf', data: { type: 'offer' } });
    const errWolf = await main.wait(m => m.t === 'err' && /加密频道/.test(m.msg), 1500);
    check('伪造 wolf 信令被拒绝', !!errWolf,
      main.q.map(x => x.t + ':' + (x.msg || '')).join(' | '));

    b2.send({ t: 'room_join', roomId });
    const j2 = await b2.wait(m => m.t === 'room_joined');
    const otherRoom = j2 && j2.room && j2.room.id;
    const outsider = new Client('加固D', 'hardD');
    await outsider.open();
    outsider.send({ t: 'room_join', roomId: otherRoom });
    await outsider.wait(m => m.t === 'room_joined');
    b.drain();
    main.send({ t: 'signal', to: b.id, channel: 'room', data: { type: 'offer', sdp: 'cross-room' } });
    await sleep(300);
    check('不同房间的成员收不到对方信令',
      !outsider.all('signal').some(m => m.from === main.id && m.data.sdp === 'cross-room'));

    console.log('\n[P2] 刷屏与语音状态风暴');
    main.drain(); b.drain();
    for (let i = 0; i < 40; i++) main.send({ t: 'chat', text: '刷屏' + i });
    await sleep(600);
    const chats = b.all('chat');
    check('聊天限流生效', chats.length > 0 && chats.length <= 16, '收到=' + chats.length);

    main.drain(); b.drain();
    for (let i = 0; i < 200; i++) main.send({ t: 'voice_state', on: i % 2 === 0, level: 50, channel: 'room' });
    await sleep(700);
    const stateCount = b.all('voice_state').filter(m => m.publicId === main.publicId).length;
    check('语音状态风暴被限流', stateCount <= 4, '广播=' + stateCount);
    check('风暴后服务仍健康', await health());

    console.log('\n[P3] 礼物重放与非房主开局');
    main.drain(); b.drain();
    main.send({ t: 'gift_list' });
    const cat = await main.wait(m => m.t === 'gift_catalog');
    const before = cat && cat.wallet && cat.wallet.diamonds;
    main.send({ t: 'gift_send', giftId: 'tea', to: b.id, count: 1, clientOrderId: 'hard-order-1' });
    await sleep(300);
    main.send({ t: 'gift_send', giftId: 'tea', to: b.id, count: 1, clientOrderId: 'hard-order-1' });
    await sleep(400);
    main.send({ t: 'gift_list' });
    const after = await main.wait(m => m.t === 'gift_catalog');
    const spend = before - (after && after.wallet && after.wallet.diamonds);
    check('同一订单号重放只扣一次', spend === 5, '扣款=' + spend);

    outsider.drain();
    outsider.send({ t: 'ww_start' });
    const denied = await outsider.wait(m => m.t === 'err' && /房主|1 号/.test(m.msg), 1500);
    check('非房主开局被拒绝', !!denied,
      outsider.q.map(x => x.t + ':' + (x.msg || '')).join(' | '));

    console.log('\n[P4] 重连座位回收');
    main.drain();
    main.send({ t: 'room_take_seat', seat: 5 });
    await sleep(250);
    const seatsBefore = await main.wait(m => m.t === 'room_seats');
    check('占座成功', !!seatsBefore && seatsBefore.seats[4] && seatsBefore.seats[4].publicId === main.publicId,
      seatsBefore && seatsBefore.seats.map((s, i) => s ? (i + 1) + ':' + (s.publicId || s.id) : '').filter(Boolean).join(','));
    main.close();
    await sleep(300);
    const a2 = new Client('加固A重连', 'hardA2');
    await a2.open();
    a2.send({ t: 'room_join', roomId });
    const rejoined = await a2.wait(m => m.t === 'room_joined');
    const seatTaken = rejoined && rejoined.seats && rejoined.seats.some(s => s && s.publicId === a2.publicId);
    check('重连后重新落座', !!seatTaken);
    check('旧会话没有残留成员', rejoined && rejoined.members && rejoined.members.length <= 4);
    a2.close(); b2.close(); outsider.close(); b.close();

  } catch (e) {
    console.error('测试异常:', e);
    check('测试执行无异常', false, String(e));
  } finally {
    console.log(`\n========== 加固成绩：${pass}/${pass + fail} = ${(pass / Math.max(1, pass + fail) * 100).toFixed(1)} 分 ==========`);
    if (failures.length) console.log('❌ 问题项:\n  - ' + failures.join('\n  - '));
    process.exitCode = fail ? 1 : 0;
    srv.kill('SIGKILL');
  }
})();
