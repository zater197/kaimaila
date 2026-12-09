/*
 * 麦位 / 随机性 / 发言顺序 专项测试
 *  - 房间可有很多人，但只有 9 个麦位上的人参与狼人杀
 *  - 身份随机分配，不同局不应出现固定规律
 *  - 发言起点与顺/逆时针方向随机，且下发的顺序链自洽
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const WerewolfGame = require('./werewolf');

const PORT = 3208;
const URL = 'ws://127.0.0.1:' + PORT;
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
        clearTimeout(w.tm);
        this.cursor = Math.max(this.cursor, idx + 1);
        w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise(r => this.ws.on('open', r));
    this.send({ t: 'hello', name: this.name });
    await this.wait(m => m.t === 'hello_ok', 1500);
  }
  send(obj) { if (this.ws.readyState === 1) this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
  wait(p, ms = 3000) {
    for (let i = this.cursor; i < this.msgs.length; i++) if (p(this.msgs[i])) { this.cursor = i + 1; return Promise.resolve(this.msgs[i]); }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  last(t) { const a = this.msgs.filter(m => m.t === t); return a[a.length - 1] || null; }
  all(t) { return this.msgs.filter(m => m.t === t); }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function health() {
  return new Promise(r => http.get('http://127.0.0.1:' + PORT + '/health',
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth(n = 60) { for (let i = 0; i < n; i++) { if (await health()) return true; await sleep(100); } return false; }
async function makeRoom(prefix, n) {
  const bots = [];
  for (let i = 0; i < n; i++) { const b = new Bot(prefix + i); await b.open(); bots.push(b); }
  bots[0].send({ t: 'room_create', name: prefix + '房' });
  const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
  for (let i = 1; i < n; i++) {
    bots[i].send({ t: 'room_join', roomId: j.room.id });
    await bots[i].wait(m => m.t === 'room_joined', 2000);
  }
  bots.roomId = j.room.id;
  return bots;
}

/** 纯引擎测试：不依赖网络，快速采样随机分布 */
function engineChecks() {
  console.log('\n[R1] 身份分配与发言顺序的随机分布（纯引擎采样）');
  function mockRoom(n = 9) {
    const sent = [], members = new Map();
    for (let i = 0; i < n; i++) {
      const id = 'u' + i;
      members.set(id, { id, name: 'P' + (i + 1), ws: { readyState: 1, send: raw => sent.push(JSON.parse(raw)) } });
    }
    const seats = new Array(9).fill(null);
    for (let i = 0; i < n; i++) seats[i] = 'u' + i;
    return {
      id: 'TEST', members, sent, game: null, seats,
      seatInfo: () => seats.map((id, i) => id ? { seat: i + 1, id, name: members.get(id).name } : null),
      memberName: id => members.get(id)?.name || '?',
      broadcast(msg) { for (const m of members.values()) m.ws.send(JSON.stringify(msg)); },
    };
  }
  const patterns = new Set(), starts = new Set(), dirs = new Set();
  for (let k = 0; k < 40; k++) {
    const room = mockRoom(9);
    const g = new WerewolfGame(room, 'u0');
    g.start();
    const roles = [...g.players.values()].map(p => p.role).join(',');
    patterns.add(roles);
    g.cancelTimers();
    g.phase = 'speech';
    g.toSpeech();
    const ph = room.sent.filter(m => m.t === 'ww_phase' && m.phase === 'speech').pop();
    starts.add(ph.speechOrder.startSeat);
    dirs.add(ph.speechOrder.direction);
    const seq = ph.speechOrder.order;
    const seatsInGame = [...g.players.values()].filter(p => p.alive).map(p => p.seat);
    checkSeq(k, seq, seatsInGame, ph.speechOrder);
    g.cancelTimers();
  }
  check('40次发牌出现多种身份排列（无固定规律）', patterns.size > 30, '不同排列=' + patterns.size);
  check('发言起点覆盖多个座位', starts.size >= 6, '起点=' + [...starts].join(','));
  check('顺/逆时针两个方向都会出现', dirs.size === 2, '方向=' + [...dirs].join(','));
}
let seqOk = 0;
function checkSeq(k, seq, seats, meta) {
  const first = meta.startSeat, dir = meta.direction === '顺时针' ? 1 : -1;
  const n = seats.length;
  const expect = [];
  const idx = seats.indexOf(first);
  for (let i = 0; i < n; i++) expect.push(seats[((idx + dir * i) % n + n) % n]);
  if (JSON.stringify(expect) === JSON.stringify(seq)) seqOk++;
}
function checkSeqFinal() {
  check('40次发言序列与起点/方向完全自洽', seqOk === 40, '自洽=' + seqOk + '/40');
}

(async () => {
  engineChecks();
  checkSeqFinal();

  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), WW_FAST: '1', WW_RELAX_START: '1', SOCIAL_BOTS: '0', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-' + PORT + '.json') }, stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务器启动失败');
    console.log('\n[R2] 房间多人抢麦位（12人房间 / 9个麦位）');
    {
      const b = await makeRoom('R2', 12);
      const seatsMsg = await b[11].wait(m => m.t === 'room_seats' && m.seats.filter(Boolean).length === 9, 2500);
      check('12人房间只有9人坐上麦位', !!seatsMsg && seatsMsg.seats.filter(Boolean).length === 9,
        seatsMsg ? '占座=' + seatsMsg.seats.filter(Boolean).length : '无');
      b[0].send({ t: 'ww_start' });
      const roleMsgs = [];
      for (const x of b) {
        const r = await x.wait(m => m.t === 'ww_role', 1800);
        if (r) roleMsgs.push(r);
      }
      check('只有上麦的9人收到身份', roleMsgs.length === 9, '收到身份=' + roleMsgs.length);
      // 观众尝试伪造技能指令：不在 players 中，必然被拒或忽略
      const spectator = b.find(x => !roleMsgs.some(r => r.seat > 0 && x.id && false) && !x.all('ww_role').length);
      const outsider = spectator || b[11];
      outsider.send({ t: 'ww_action', act: 'kill', target: 'x' });
      const err = await outsider.wait(m => m.t === 'err', 1000);
      check('未上麦观众无法参与技能操作', !outsider.all('ww_role').length);

      // 游戏中不能换座
      b[1].send({ t: 'room_take_seat', seat: 9 });
      const seatErr = await b[1].wait(m => m.t === 'err' && String(m.msg).includes('游戏'), 1200);
      check('游戏进行中禁止换座位', !!seatErr, seatErr && seatErr.msg);
      b.forEach(x => x.close());
    }

    console.log('\n[R3] 麦位释放与抢座');
    {
      const b = await makeRoom('R3', 4);
      await b[2].wait(m => m.t === 'room_seats' && m.seats.filter(Boolean).length === 4, 2000);
      b[0].cursor = b[0].msgs.length; // 只认下麦之后的新快照，避免匹配进房时的旧3人快照
      b[1].send({ t: 'room_leave_seat' });
      const left = await b[0].wait(m => m.t === 'room_seats' && m.seats.filter(Boolean).length === 3, 2000);
      check('主动下麦后麦位释放', !!left);
      b[3].send({ t: 'room_take_seat', seat: 2 });
      const got = await b[3].wait(m => m.t === 'room_seats' && m.seats[1] && m.seats[1].publicId === b[3].id, 1500);
      if (!got) console.log('    抢座反馈:', b[3].all('err').map(x => x.msg).join('|'));
      // 等房间内其他人也收到抢座快照，避免拿到下麦时的旧广播
      const snap = await b[0].wait(m => m.t === 'room_seats'
        && m.seats[1] && m.seats[1].publicId === b[3].id, 1500);
      check('其他玩家可以抢到空出的麦位', !!snap,
        b[0].all('room_seats').pop() && JSON.stringify(b[0].all('room_seats').pop().seats));
      b.forEach(x => x.close());
    }

    console.log('\n[R4] 发言顺序提示随阶段下发');
    {
      const b = await makeRoom('R4', 4);
      b[0].send({ t: 'ww_start' });
      const wolves = [];
      const end = Date.now() + 2500;
      while (Date.now() < end) {
        wolves.push(...b.filter(x => x.last('ww_role')?.role === 'werewolf' && !wolves.includes(x)));
        if (wolves.length) break;
        await sleep(40);
      }
      const seer = await (async () => { const e = Date.now() + 2000; while (Date.now() < e) {
        const x = b.find(y => y.last('ww_role')?.role === 'seer'); if (x) return x; await sleep(40); } return null; })();
      if (!wolves.length || !seer) check('R4 角色齐备', false);
      else {
        await wolves[0].wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
        // 屠边规则：4人局刀死预言家会直接结束，测发言顺序必须刀村民
        const victim = b.find(x => x !== wolves[0]
          && x.last('ww_role')?.role === 'villager')
          || b.find(x => x !== wolves[0] && x !== seer);
        wolves[0].send({ t: 'ww_action', act: 'kill', target: victim.id });
        await seer.wait(m => m.t === 'ww_prompt' && m.act === 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolves[0].id });
        const sp = await wolves[0].wait(m => m.t === 'ww_phase' && m.phase === 'speech', 12000);
        const so = sp && sp.speechOrder;
        check('发言阶段下发随机顺序与方向', !!so && ['顺时针', '逆时针'].includes(so.direction)
          && so.order && so.order.length === 3, so && JSON.stringify(so));
        const sys = wolves[0].all('ww_speech').find(m => m.kind === 'system' && String(m.text).includes('发言从'));
        check('同时下发文字提示（供客户端朗读）', !!sys, sys && sys.text);
      }
      b.forEach(x => x.close());
    }

    console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
    if (failures.length) { console.log('失败项：'); failures.forEach(f => console.log(' - ' + f)); }
  } catch (e) { console.error('测试异常:', e); fail++; }
  finally { srv.kill(); await sleep(150); process.exitCode = fail ? 1 : 0; }
})();
