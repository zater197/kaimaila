/*
 * 6~12 人动态局端到端测试：守卫 / 警长竞选 / 警徽移交 / 屠边结算
 * 用法：node test_dynamic_game.js            # 默认依次跑 6 / 9 / 12
 *      WW_N=12 node test_dynamic_game.js     # 只跑指定人数
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const N_LIST = process.env.WW_N ? [parseInt(process.env.WW_N, 10)] : [6, 9, 12];
const PORT = 3220 + (process.pid % 50);
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' | ' + detail : '')); }
}

class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.role = null; this.seat = 0;
    this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      this.msgs.push(m);
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.id;
      if (m.t === 'ww_role') { this.role = m.role; this.seat = m.seat; }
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
  wait(p, ms = 3000) {
    for (let i = this.cursor; i < this.msgs.length; i++) if (p(this.msgs[i])) {
      this.cursor = i + 1; return Promise.resolve(this.msgs[i]);
    }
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

function health() {
  return new Promise(r => http.get(`http://127.0.0.1:${PORT}/health`,
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth() { for (let i = 0; i < 80; i++) { if (await health()) return true; await sleep(100); } return false; }

async function runOne(n) {
  console.log(`\n[${n} 人动态局]`);
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), WW_FAST: '1', SOCIAL_BOTS: '0',
      KM_DATA_FILE: path.join(__dirname, 'data', `dynamic-${PORT}-${n}.json`) },
    stdio: 'ignore',
  });
  const bots = [];
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');
    for (let i = 0; i < n; i++) { const b = new Bot(`D${i}`); await b.open(); bots.push(b); }
    bots[0].send({ t: 'room_create', name: `动态${n}人`, kind: 'ww' });
    const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
    check(`${n}人房创建成功`, !!j, j ? j.room.id : 'timeout');
    bots[0].send({ t: 'room_set_limit', limit: n });
    await sleep(200);
    for (let i = 1; i < n; i++) {
      bots[i].send({ t: 'room_join', roomId: j.room.id });
      await bots[i].wait(m => m.t === 'room_joined', 2000);
    }
    await sleep(300);
    bots[0].send({ t: 'ww_start' });
    await sleep(600);
    const roles = bots.map(b => b.last('ww_role'));
    check(`${n}人全部收到身份`, roles.every(Boolean), roles.filter(Boolean).length + '/' + n);
    const bag = roles.filter(Boolean).map(r => r.role);
    check(`${n}人身份配置合法`, bag.length === n &&
      bag.filter(r => r === 'werewolf').length >= 2 &&
      bag.includes('seer') && bag.includes('witch'), bag.join(','));
    const guardCount = bag.filter(r => r === 'guard').length;
    check(`${n}人守卫数量正确`, guardCount === (n >= 10 ? 1 : 0), 'guard=' + guardCount);

    const badgeSeen = { signup: false, vote: false, result: false };
    const handledPrompt = new WeakSet();
    const handledPhase = new WeakSet();
    const deadline = Date.now() + 90000;
    let gameover = null;
    while (Date.now() < deadline) {
      gameover = bots[0].msgs.find(m => m.t === 'ww_phase' && m.phase === 'gameover');
      if (gameover) break;
      for (const b of bots) {
        for (const m of b.msgs) {
          if (m.t === 'ww_prompt' && !handledPrompt.has(m)) {
            handledPrompt.add(m);
            const targetObj = (m.targets || []).find(t => t.id && t.id !== b.id);
            const target = targetObj ? targetObj.id : 'skip';
            if (m.act === 'kill' || m.act === 'check' || m.act === 'guard' || m.act === 'hunt') {
              if (m.act === 'guard' || b.role === (m.act === 'kill' ? 'werewolf' : m.act === 'check' ? 'seer' : b.role))
                b.send({ t: 'ww_action', act: m.act, target });
            } else if (m.act === 'witch') {
              b.send({ t: 'ww_action', act: 'witch', save: false, poison: null });
            } else if (m.act === 'vote') {
              b.send({ t: 'ww_vote', target });
            } else if (m.act === 'lastword') {
              b.send({ t: 'ww_speak', text: '过' });
            }
          }
          if (m.t === 'ww_phase' && !handledPhase.has(m)) {
            handledPhase.add(m);
            if (m.phase === 'badge' && m.step === 'signup') {
              badgeSeen.signup = true;
              // 固定 1、2 号上警，其他人不上警，避免 PK 拖长测试
              const signup = b === bots[1] || b === bots[2];
              b.send({ t: 'ww_badge_action', act: 'signup', signup });
            } else if (m.phase === 'badge_vote') {
              badgeSeen.vote = true;
              const cands = m.badge?.candidates || [];
              if (cands.length && !cands.includes(b.id))
                b.send({ t: 'ww_badge_action', act: 'vote', target: cands[0] });
            } else if (m.phase === 'badge_transfer' && m.badge?.holder === b.id) {
              const alive = b.msgs.filter(x => x.t === 'ww_seats').slice(-1)[0]?.players
                ?.filter(p => p.alive && p.id !== b.id) || [];
              b.send({ t: 'ww_badge_action', act: 'transfer',
                target: alive.length ? alive[0].id : null, destroy: !alive.length });
            }
          }
          if (m.t === 'ww_badge' && m.step === 'done') badgeSeen.result = true;
        }
      }
      await sleep(120);
    }
    check(`${n}人对局推进到结算`, !!gameover, gameover ? gameover.winner : 'timeout');
    check(`${n}人结算含合法胜方`, !!gameover && ['good', 'wolf'].includes(gameover.winner));
    check(`${n}人结算含身份揭晓`, !!gameover && Array.isArray(gameover.reveal) && gameover.reveal.length === n);
    // 只有 12 人标准局设警长；6~11 人（含 9 人局）均无警上报名/竞选/警徽票。
    if (n === 12) {
      check(`${n}人首日经过警长竞选`, badgeSeen.signup && badgeSeen.result,
        JSON.stringify(badgeSeen));
    } else {
      check(`${n}人无警长竞选（非标准局不设警长）`, !badgeSeen.signup && !badgeSeen.result,
        JSON.stringify(badgeSeen));
    }
  } finally {
    bots.forEach(b => b.close());
    srv.kill('SIGKILL');
  }
}

(async () => {
  for (const n of N_LIST) await runOne(n);
  console.log(`\n==========\n通过 ${pass}/${pass + fail}\n==========`);
  process.exit(fail ? 1 : 0);
})();
