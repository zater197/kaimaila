/*
 * 信息可见性端到端测试：
 *  玩家不用看底层代码，也能从服务端广播拿到「谁上警/警下、轮到谁、谁投了谁、票型历史」。
 *  WW_FAST=1 内部设置，压缩阶段到秒级。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3997;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}
class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.role = null; this.seat = 0;
    this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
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
  close() { try { this.ws.close(); } catch (e) {} }
}
function health() {
  return new Promise(r => http.get(`http://127.0.0.1:${PORT}/health`,
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth() { for (let i = 0; i < 80; i++) { if (await health()) return true; await sleep(100); } return false; }

async function run() {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), WW_FAST: '1', SOCIAL_BOTS: '0',
      KM_DATA_FILE: path.join(__dirname, 'data', `info-${PORT}.json`) },
    stdio: 'ignore',
  });
  const bots = [];
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');
    // 警长只在 12 人标准局开启，信息可见性测试必须用 12 人局
    for (let i = 0; i < 12; i++) { const b = new Bot('P' + (i + 1)); await b.open(); bots.push(b); }
    bots[0].send({ t: 'room_create', name: '信息可见性', kind: 'ww' });
    const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
    check('12人房创建成功', !!j);
    bots[0].send({ t: 'room_set_limit', limit: 12 });
    await sleep(200);
    for (let i = 1; i < 12; i++) {
      bots[i].send({ t: 'room_join', roomId: j.room.id });
      await bots[i].wait(m => m.t === 'room_joined', 2000);
    }
    await sleep(300);
    bots[0].send({ t: 'ww_start' });
    await sleep(600);

    const deadline = Date.now() + 60000;
    let gameover = null;
    while (Date.now() < deadline) {
      gameover = bots[0].msgs.find(m => m.t === 'ww_phase' && m.phase === 'gameover');
      if (gameover) break;
      for (const c of bots) {
        for (const m of c.msgs) {
          if (m.t === 'ww_phase' && m.phase === 'badge' && m.step === 'signup' && !m._h1) {
            m._h1 = true; c.send({ t: 'ww_badge_action', act: 'signup', signup: c.seat <= 3 });
          } else if (m.t === 'ww_phase' && m.phase === 'badge_vote' && !m._h2) {
            m._h2 = true;
            const cands = m.badge?.candidates || [];
            if (cands.length && !cands.includes(c.id)) c.send({ t: 'ww_badge_action', act: 'vote', target: cands[0] });
          } else if (m.t === 'ww_prompt' && !m._h3) {
            m._h3 = true;
            const tObj = (m.targets || []).find(t => t.id && t.id !== c.id);
            const tgt = tObj ? tObj.id : null;
            if (m.act === 'vote') c.send({ t: 'ww_vote', target: tgt || 'skip' });
            else if (['kill', 'check', 'guard', 'hunt'].includes(m.act)) {
              if (m.act === 'guard' || c.role === (m.act === 'kill' ? 'werewolf' : 'seer'))
                c.send({ t: 'ww_action', act: m.act, target: tgt });
            } else if (m.act === 'witch') c.send({ t: 'ww_action', act: 'witch', save: false, poison: null });
            else if (m.act === 'lastword') c.send({ t: 'ww_speak', text: '过' });
          } else if (m.t === 'ww_phase' && m.phase === 'badge_transfer' && m.badge?.holder === c.id && !m._h4) {
            m._h4 = true;
            const alive = (c.msgs.filter(x => x.t === 'ww_seats').slice(-1)[0]?.players || [])
              .filter(p => p.alive && p.id !== c.id);
            c.send({ t: 'ww_badge_action', act: 'transfer', target: alive.length ? alive[0].id : null, destroy: !alive.length });
          }
        }
      }
      await sleep(120);
    }

    console.log('\n[信息可见性 12 人局]');
    check('对局跑到结算', !!gameover);

    const badgeMsgs = bots[0].msgs.filter(m => m.t === 'ww_badge');
    // 首夜通常已死 1 人，故按「存活玩家数」判断：所有存活玩家都报名即完整名单
    const signupMsg = badgeMsgs.find(m => m.signups && Object.keys(m.signups).length >= 6);
    check('广播含完整警上/警下名单 signups', !!signupMsg,
      signupMsg ? Object.keys(signupMsg.signups).length + '人' : '无');
    if (signupMsg) {
      const vals = Object.values(signupMsg.signups);
      check('名单里既有上警也有警下', vals.includes(true) && vals.includes(false), JSON.stringify(signupMsg.signups));
    }
    const seatMsg = bots[0].msgs.filter(m => m.t === 'ww_seats').find(m =>
      (m.players || []).some(p => p.badgeSignup === true));
    check('座位快照带 badgeSignup 字段', !!seatMsg);

    const badgeVoteProg = badgeMsgs.find(m => m.step === 'vote_progress' && m.ballot);
    check('警徽票广播实时票型 ballot', !!badgeVoteProg, badgeVoteProg ? badgeVoteProg.ballot.line : '无');

    const voteProg = bots[0].msgs.find(m => m.t === 'ww_vote_progress' && m.ballot);
    check('放逐票广播实时票型 ballot', !!voteProg, voteProg ? JSON.stringify(voteProg.ballot) : '无');
    if (voteProg) check('实时票型含「谁→谁」座位行', /\d+→\d+/.test(voteProg.ballot.line || ''), voteProg.ballot.line);

    const exiled = bots[0].msgs.find(m => m.t === 'ww_phase' && m.phase === 'exiled' && m.history);
    check('放逐结果携带票型历史 history', !!exiled);
    if (exiled) {
      const kinds = exiled.history.map(h => h.kind);
      check('历史含警徽票记录', kinds.includes('badge'), kinds.join(','));
      check('历史含放逐票记录', kinds.includes('exiled'), kinds.join(','));
    }
    const speech = bots[0].msgs.find(m => m.t === 'ww_phase' && m.phase === 'speech' && m.speechOrder);
    check('发言阶段广播发言顺序 speechOrder', !!speech);
    if (speech) check('发言顺序含座位序列', Array.isArray(speech.speechOrder.order) && speech.speechOrder.order.length >= 6);
  } finally {
    bots.forEach(b => b.close());
    srv.kill('SIGKILL');
  }
  console.log(`\n==========\n通过 ${pass}/${pass + fail}\n==========`);
  process.exit(fail ? 1 : 0);
}
run().catch(e => { console.error(e); process.exit(1); });
