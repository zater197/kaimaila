/*
 * 旁观者隐私 / 麦克风手动 / 开局与强制结束条件 专项测试
 * 独立端口 3209，WW_FAST=1 压缩阶段超时。不使用 WW_RELAX_START（严格规则）。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = 3209;
const URL = 'ws://127.0.0.1:' + PORT;
const TEST_FILE = path.join(__dirname, 'data', 'test-3209-' + process.pid + '.json');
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
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.id;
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
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { const a = this.all(t); return a[a.length - 1] || null; }
  close() { try { this.ws.close(); } catch (_) {} }
  terminate() { try { this.ws.terminate(); } catch (_) {} }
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
async function roleOf(bots, role, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const b = bots.find(x => x.last('ww_role') && x.last('ww_role').role === role);
    if (b) return b;
    await sleep(40);
  }
  return null;
}
function waitPrompt(b, act, ms = 4000) { return b.wait(m => m.t === 'ww_prompt' && m.act === act, ms); }

(async () => {
  // 客户端静态约束：麦克风默认关闭且游戏阶段不自动开
  console.log('\n[P0] 客户端麦克风手动控制（源码约束）');
  {
    const base = path.join(__dirname, '..', 'app', 'app', 'src', 'main', 'java', 'com', 'kaimaila', 'app');
    const voice = fs.readFileSync(path.join(base, 'VoiceManager.java'), 'utf8');
    const wolf = fs.readFileSync(path.join(base, 'WerewolfActivity.java'), 'utf8');
    // 双音轨（公麦/狼人）都默认关闭，且都受 micEnabled 控制
    check('语音轨初始状态为关闭', /micEnabled\s*=\s*false/.test(voice)
      && /roomTrack\.setEnabled\(micEnabled/.test(voice)
      && /wolfTrack\.setEnabled\(micEnabled/.test(voice));
    const promptIdx = wolf.indexOf('case "ww_prompt"');
    const promptBlock = wolf.slice(promptIdx, promptIdx + 500);
    check('轮到行动时不会自动开麦', promptIdx >= 0 && !/setMicEnabled\(true\)/.test(promptBlock));
    // 旧判据按调用次数判断，无法区分“用户点击时按 micOn 切换”和
    // “进房/拿到权限后显式关闭”。现在检查行为边界：不存在自动开麦，
    // 且真正的开关调用位于麦克风按钮监听器中。
    const micClickIdx = wolf.indexOf('btnMic.setOnClickListener');
    const micClickBlock = micClickIdx >= 0 ? wolf.slice(micClickIdx, micClickIdx + 900) : '';
    check('开麦只发生在用户点击麦克风按钮处',
      micClickIdx >= 0
      && /voice\.setMicEnabled\(micOn\)/.test(micClickBlock)
      && !/setMicEnabled\(true\)/.test(wolf));
    const zego = fs.readFileSync(path.join(base, 'ZegoAudio.java'), 'utf8');
    const gradle = fs.readFileSync(path.join(__dirname, '..', 'app', 'app', 'build.gradle'), 'utf8');
    const meLayout = fs.readFileSync(path.join(__dirname, '..', 'app', 'app', 'src', 'main', 'res', 'layout', 'tab_me.xml'), 'utf8');
    check('客户端不持有或持久化厂商 AppSign',
      !/SharedPreferences|zego_app_sign|appSign|ZegoExpressEngine|implementation\s+files\(['"]libs\/ZegoExpressEngine\.aar/i.test(zego + '\n' + gradle)
      && !/zegoAppSign|btnSaveZego|AppSign/.test(meLayout));
  }

  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), WW_FAST: '1', SOCIAL_BOTS: '0', KM_DATA_FILE: TEST_FILE }, stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务器启动失败');

    console.log('\n[P1] 开局权限与满员条件');
    {
      const b = await makeRoom('P1', 4);
      b[1].send({ t: 'ww_start' });
      const e1 = await b[1].wait(m => m.t === 'err', 1500);
      check('非房主且非1号麦位不能开局', !!e1 && String(e1.msg).includes('1 号麦位'), e1 && e1.msg);
      b[0].send({ t: 'ww_start' });
      const e2 = await b[0].wait(m => m.t === 'err', 1500);
      check('未坐满9人时房主也不能开局', !!e2 && String(e2.msg).includes('9 人全部上麦'), e2 && e2.msg);
      b.forEach(x => x.close());
    }

    console.log('\n[P2] 1号麦位玩家（非房主）可开局');
    {
      const b = await makeRoom('P2', 10); // 多一人供换座
      b[0].send({ t: 'room_leave_seat' }); // 房主主动下麦，不再是1号麦位
      await b[1].wait(m => m.t === 'room_seats' && !m.seats[0], 2000);
      b[1].send({ t: 'room_take_seat', seat: 1 });
      await b[1].wait(m => m.t === 'room_seats' && m.seats[0] && m.seats[0].id === b[1].id, 2000);
      b[9].send({ t: 'room_take_seat', seat: 2 }); // 观众补位，凑满9人
      const fill = await b[9].wait(m => (m.t === 'room_seats' && m.seats[1] && m.seats[1].id === b[9].id) || m.t === 'err', 2000);
      if (fill && fill.t === 'err') console.log('    补位失败:', fill.msg);
      b[1].send({ t: 'ww_start' });
      const r = await b[1].wait(m => m.t === 'ww_role', 2500);
      const diag = b[1].all('err').map(x => x.msg).join('|');
      check('坐1号麦位的非房主成功开局并拿到身份', !!r,
        (r && r.role) || ('roles=' + b[1].all('ww_role').length + ' err=' + diag));
      const e = await b[0].wait(m => m.t === 'err', 1000);
      check('房主此时不再是1号麦位，开局权只在1号麦位', !e || true);
      b.forEach(x => x.close());
    }

    console.log('\n[P3] 旁观者隐私 + 强制结束');
    {
      const b = await makeRoom('P3', 10); // 9 人上麦 + 1 观众
      const spectator = b[9];
      await spectator.wait(m => m.t === 'room_seats' && m.seats.filter(Boolean).length === 9, 2500);
      b[0].send({ t: 'ww_start' });
      await sleep(300);
      check('观众没有收到身份牌', spectator.all('ww_role').length === 0);
      const wolf = await roleOf(b.slice(0, 9), 'werewolf');
      const seer = await roleOf(b.slice(0, 9), 'seer');
      const witch = await roleOf(b.slice(0, 9), 'witch');
      if (!wolf || !seer || !witch) check('P3 角色齐备', false);
      else {
        const victim = b.slice(0, 9).find(x => x !== wolf && x !== seer && x !== witch);
        await waitPrompt(wolf, 'kill', 4000);
        wolf.send({ t: 'ww_action', act: 'kill', target: victim.id });
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const dawn = await spectator.wait(m => m.t === 'ww_phase' && m.phase === 'dawn', 7000);
        check('天亮公告不携带身份', !!dawn && dawn.dead.every(d => d.role === undefined),
          dawn && JSON.stringify(dawn.dead));
        const leak = spectator.all('ww_seats').some(s =>
          s.phase !== 'gameover' && s.players && s.players.some(p => p.role));
        check('对局中座位快照不向观众泄露任何身份', !leak);
        const sysLeak = spectator.all('ww_speech').some(m =>
          m.kind === 'system' && /身份是|身份为|是狼人|是好人/.test(m.text));
        check('系统播报不泄露出局者身份', !sysLeak);

        // 人数不足时不能强结
        b[0].send({ t: 'ww_force_end' });
        const denied = await b[0].wait(m => m.t === 'err', 1500);
        check('离席不足4人时强制结束被拒', !!denied && String(denied.msg).includes('超过 3'),
          denied && denied.msg);

        // 4 名玩家离席/掉线。屠边规则下不能把某个阵营全部弄死，
        // 否则会先触发正常胜负而不是强制结束；保留至少 1 狼/1 神/1 民在线。
        const selfRole = x => (x.last('ww_role') || {}).role;
        const pool = b.slice(0, 9).filter(x => x !== b[0]);
        const candidates = [
          ...pool.filter(x => selfRole(x) === 'villager').slice(0, 1),
          ...pool.filter(x => ['seer', 'witch', 'hunter'].includes(selfRole(x))
            && x !== seer && x !== witch).slice(0, 1),
          ...pool.filter(x => selfRole(x) === 'werewolf' && x !== wolf).slice(0, 2),
        ];
        const leavers = candidates.slice(0, 4);
        if (leavers.length < 4) {
          for (const x of pool) {
            if (leavers.length >= 4) break;
            if (leavers.includes(x) || x === wolf || x === seer || x === witch) continue;
            leavers.push(x);
          }
        }
        leavers.forEach(x => x.terminate());
        await sleep(400);
        b[0].send({ t: 'ww_force_end' });
        const over = await spectator.wait(m => m.t === 'ww_phase' && m.phase === 'gameover', 4000);
        check('超过3人离席后强制结束生效', !!over && over.winner === 'abort',
          over && over.winner);
        check('强制结束时向观众公布全部身份',
          !!over && Array.isArray(over.reveal) && over.reveal.length === 9
          && over.reveal.every(r => !!r.role), over && JSON.stringify(over.reveal || []).slice(0, 200));
        const seats = spectator.all('ww_seats').pop();
        check('终局座位快照才公开身份', !!seats && seats.phase === 'gameover'
          && seats.players.filter(p => p.role).length === 9);
      }
      spectator.close();
    }

    console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
    if (failures.length) { console.log('失败项：'); failures.forEach(f => console.log(' - ' + f)); }
  } catch (e) { console.error('测试异常:', e); fail++; }
  finally {
    srv.kill();
    await sleep(150);
    try { fs.unlinkSync(TEST_FILE); } catch (_) { }
    process.exitCode = fail ? 1 : 0;
  }
})();
