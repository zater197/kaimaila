/*
 * 掉线/重放专项测试：验人、刀人、猎人开枪、投票 是否会被执行两次
 * 独立端口 + WW_FAST=1 压缩等待窗口，不影响正式游戏参数。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');

const PORT = 3207;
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
      for (const w of [...this.waiters]) {
        if (w.p(m)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          clearTimeout(w.tm);
          this.cursor = Math.max(this.cursor, idx + 1);
          w.res(m);
        }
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
    for (let i = this.cursor; i < this.msgs.length; i++) {
      if (p(this.msgs[i])) { this.cursor = i + 1; return Promise.resolve(this.msgs[i]); }
    }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { const a = this.all(t); return a[a.length - 1] || null; }
  terminate() { try { this.ws.terminate(); } catch (_) {} }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function health() {
  return new Promise(r => {
    http.get('http://127.0.0.1:' + PORT + '/health', res => { res.resume(); r(res.statusCode === 200); })
      .on('error', () => r(false));
  });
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
async function role(bots, r, ms = 2500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const b = bots.find(x => x.last('ww_role') && x.last('ww_role').role === r);
    if (b) return b;
    await sleep(40);
  }
  return null;
}
async function waitPrompt(b, act, ms = 4000) {
  return b.wait(m => m.t === 'ww_prompt' && m.act === act, ms);
}
function deadCount(dawn) { return dawn && dawn.dead ? dawn.dead.length : -1; }

(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), WW_FAST: '1', WW_RELAX_START: '1', SOCIAL_BOTS: '0', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-' + PORT + '.json') }, stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务器启动失败');
    console.log('=== 掉线 / 重复操作专项测试 ===');

    // ------------------------------------------------ D1 验人两次
    console.log('\n[D1] 预言家查验后断线、重发第二次查验');
    {
      const b = await makeRoom('D1', 9);
      b[0].send({ t: 'ww_start' });
      const seer = await role(b, 'seer'), wolf = await role(b, 'werewolf'), witch = await role(b, 'witch');
      const villagers = b.filter(x => x !== seer && x !== wolf && x !== witch);
      if (!seer || !wolf || !witch) { check('D1 角色齐备', false); }
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: villagers[0].id });
        await waitPrompt(seer, 'check');
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        const r1 = await seer.wait(m => m.t === 'ww_check', 3000);
        // 已收到结果后再次查验（模拟客户端重发 / 掉线重试）
        seer.send({ t: 'ww_action', act: 'check', target: villagers[1].id });
        const e = await seer.wait(m => m.t === 'err', 1200);
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const dawn = await wolf.wait(m => m.t === 'ww_phase' && m.phase === 'dawn', 6000);
        const checks = seer.all('ww_check');
        check('验人只返回一次结果（第二次查验被服务端拒绝）', checks.length === 1 && !!e,
          '结果数=' + checks.length + ' 拒绝=' + (e ? e.msg : '无'));
        check('第二次查验没有改写夜晚流程（正常天亮）', !!dawn, dawn && JSON.stringify(dawn.dead));
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D2 刀人两次
    console.log('\n[D2] 狼人刀人后队友/自己重复提交不同目标');
    {
      const b = await makeRoom('D2', 9);
      b[0].send({ t: 'ww_start' });
      let wolves = [];
      const endWolf = Date.now() + 2500;
      while (Date.now() < endWolf) {
        wolves = b.filter(x => x.last('ww_role') && x.last('ww_role').role === 'werewolf');
        if (wolves.length >= 3) break;
        await sleep(40);
      }
      const seer = await role(b, 'seer'), witch = await role(b, 'witch');
      const victim = b.find(x => x !== seer && x !== witch && !wolves.includes(x));
      if (wolves.length < 2 || !victim || !seer || !witch) check('D2 角色齐备', false);
      else {
        await waitPrompt(wolves[0], 'kill');
        wolves[0].send({ t: 'ww_action', act: 'kill', target: victim.id });
        // 几乎同时的队友重放 + 稍后的自己重放
        wolves[1].send({ t: 'ww_action', act: 'kill', target: seer.id });
        await sleep(700);
        wolves[0].send({ t: 'ww_action', act: 'kill', target: witch.id });
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolves[0].id });
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const dawn = await wolves[0].wait(m => m.t === 'ww_phase' && m.phase === 'dawn', 6000);
        check('刀人只生效一次（天亮死者仍是首个目标）',
          !!dawn && deadCount(dawn) === 1 && dawn.dead[0].publicId === victim.id,
          dawn && JSON.stringify(dawn.dead));
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D3 猎人开枪两次
    console.log('\n[D3] 猎人被刀后开枪两次 + 开枪阶段掉线');
    {
      const b = await makeRoom('D3', 9);
      b[0].send({ t: 'ww_start' });
      const hunter = await role(b, 'hunter'), wolf = await role(b, 'werewolf'), witch = await role(b, 'witch');
      const seer = await role(b, 'seer');
      if (!hunter || !wolf || !witch || !seer) check('D3 角色齐备', false);
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: hunter.id });
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' }); // 不用药，猎人确认死亡
        const huntPrompt = await hunter.wait(m => m.t === 'ww_prompt' && m.act === 'hunt', 8000);
        check('猎人死亡后收到开枪提示', !!huntPrompt);
        if (huntPrompt) {
          const t1 = huntPrompt.targets[0].id, t2 = huntPrompt.targets[1] ? huntPrompt.targets[1].id : t1;
          hunter.send({ t: 'ww_hunt', target: t1 });
          hunter.send({ t: 'ww_hunt', target: t2 });
          const e = await hunter.wait(m => m.t === 'err', 1500);
          const speech = await wolf.wait(m => m.t === 'ww_phase' && m.phase === 'speech', 9000);
          const shot = speech ? null : null; // 通过座位快照统计实际死亡人数
          const seats = wolf.all('ww_seats').pop();
          const dead = seats ? seats.players.filter(p => p.dead) : [];
          check('猎人只开一枪（第二枪被拒绝且未生效）', !!e && dead.length === 2,
            '拒绝=' + (e ? e.msg : '无') + ' 死亡人数=' + dead.length);
          check('开枪流程正常推进到白天发言', !!speech);
        }
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D4 投票两次 + 投后掉线
    console.log('\n[D4] 重复投票 / 投票后立刻掉线');
    {
      const b = await makeRoom('D4', 9);
      b[0].send({ t: 'ww_start' });
      const wolf = await role(b, 'werewolf'), seer = await role(b, 'seer'), witch = await role(b, 'witch');
      if (!wolf || !seer || !witch) check('D4 角色齐备', false);
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: seer.id });
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const votePhase = await wolf.wait(m => m.t === 'ww_phase' && m.phase === 'vote', 12000);
        check('进入投票阶段', !!votePhase);
        if (votePhase) {
          const voters = b.filter(x => x.ws.readyState === 1 && !x.last('ww_role')?.alive === false);
          let v = null;
          for (let k = 0; k < 40 && !v; k++) {
            v = b.find(x => x !== wolf && x !== seer && x.ws.readyState === 1
              && x.all('ww_prompt').some(p => p.act === 'vote'));
            if (!v) await sleep(50); // vote 提示到达各客户端有先后，等一拍
          }
          const target = b.find(x => x !== v && x !== seer && x !== wolf
            && x.ws.readyState === 1 && x.all('ww_prompt').some(p => p.act === 'vote')) || wolf;
          v.send({ t: 'ww_vote', target: target.id });
          v.send({ t: 'ww_vote', target: wolf.id }); // 改票尝试
          const e = await v.wait(m => m.t === 'err', 1500);
          // 另一名玩家投票后立刻断线，验证其票是否被保留
          // seer 已被刀死，不能拿它当投票者；只从收到投票提示的存活玩家里选
          let leaver = null;
          for (let k = 0; k < 40 && !leaver; k++) {
            leaver = b.find(x => x !== v && x !== target && x !== wolf && x !== seer
              && x.ws.readyState === 1 && x.all('ww_prompt').some(p => p.act === 'vote'));
            if (!leaver) await sleep(50);
          }
          if (!leaver) throw new Error('没有收到投票提示的第二名存活玩家');
          leaver.send({ t: 'ww_vote', target: wolf.id });
          // 等服务端广播“已投票”再断线，避免测试脚本抢在消息处理前掐断连接
          await leaver.wait(m => m.t === 'ww_speech' && m.text === leaver.name + ' 已投票', 2000);
          leaver.terminate();
          for (const x of b) if (x !== leaver && x.ws.readyState === 1) {
            x.send({ t: 'ww_vote', target: 'skip' });
          }
          const exiled = await wolf.wait(m => m.t === 'ww_phase' && m.phase === 'exiled', 10000);
          const detail = exiled && exiled.detail || [];
          const vv = detail.filter(d => d.name === v.name);
          const lv = detail.filter(d => d.name === leaver.name);
          check('重复投票被拒且首票生效', !!e && vv.length === 1 && vv[0].target === target.name,
            '拒绝=' + (e ? e.msg : '无') + ' 记录=' + JSON.stringify(vv));
          check('投票后断线，已投出的票仍然计入结果', lv.length === 1,
            '该玩家开票记录=' + JSON.stringify(lv));
        }
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D5 断线重连后重复技能
    console.log('\n[D5] 预言家验完立即断线，新连接能否重复查验');
    {
      const b = await makeRoom('D5', 9);
      b[0].send({ t: 'ww_start' });
      const seer = await role(b, 'seer'), wolf = await role(b, 'werewolf'), witch = await role(b, 'witch');
      if (!seer || !wolf || !witch) check('D5 角色齐备', false);
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: 'x' }); // 非法目标，等待窗口关闭
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        const r = await seer.wait(m => m.t === 'ww_check', 3000);
        seer.terminate(); // 模拟验完就断网
        await sleep(150);
        const reborn = new Bot('D5-reborn'); await reborn.open();
        reborn.send({ t: 'room_join', roomId: b.roomId });
        const joined = await reborn.wait(m => m.t === 'room_joined' || m.t === 'err', 2000);
        reborn.send({ t: 'ww_action', act: 'check', target: wolf.id });
        const e = await reborn.wait(m => m.t === 'err', 800);
        check('断线者查验结果只在服务端产生一次', !!r && seer.all('ww_check').length === 1);
        check('新连接无法回到进行中的对局，因此不能重复查验',
          reborn.id !== seer.id && !!joined && String(joined.msg).includes('进行中') && !e,
          '旧=' + seer.id + ' 新=' + reborn.id + ' 加入反馈=' + (joined ? joined.msg : '无'));
        reborn.close();
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D6 猎人开枪提示期间掉线
    console.log('\n[D6] 猎人收到开枪提示后掉线，阶段能否推进');
    {
      const b = await makeRoom('D6', 9);
      b[0].send({ t: 'ww_start' });
      const hunter = await role(b, 'hunter'), wolf = await role(b, 'werewolf'), witch = await role(b, 'witch');
      const seer = await role(b, 'seer');
      if (!hunter || !wolf || !witch || !seer) check('D6 角色齐备', false);
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: hunter.id });
        await waitPrompt(seer, 'check', 4000);
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id });
        await waitPrompt(witch, 'witch', 4000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const hp = await hunter.wait(m => m.t === 'ww_prompt' && m.act === 'hunt', 8000);
        hunter.terminate(); // 开枪窗口内断线
        const speech = await wolf.wait(m => m.t === 'ww_phase' && m.phase === 'speech', 8000);
        check('猎人开枪阶段掉线后不再挂起等待，直接进入白天', !!hp && !!speech);
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D7 预言家行动窗口内掉线
    console.log('\n[D7] 预言家收到查验提示后掉线');
    {
      const b = await makeRoom('D7', 9);
      b[0].send({ t: 'ww_start' });
      const seer = await role(b, 'seer'), wolf = await role(b, 'werewolf'), witch = await role(b, 'witch');
      if (!seer || !wolf || !witch) check('D7 角色齐备', false);
      else {
        await waitPrompt(wolf, 'kill');
        wolf.send({ t: 'ww_action', act: 'kill', target: witch.id });
        const cp = await waitPrompt(seer, 'check', 4000);
        seer.terminate(); // 查验窗口内断线，未提交
        seer.send({ t: 'ww_action', act: 'check', target: wolf.id }); // 断线后残留重发
        const wp = await waitPrompt(witch, 'witch', 6000);
        check('预言家掉线不阻塞夜晚推进到女巫', !!cp && !!wp);
        check('掉线者的迟到查验不产生结果', seer.all('ww_check').length === 0);
      }
      b.forEach(x => x.close());
    }

    // ------------------------------------------------ D8 狼人刀完立即掉线
    console.log('\n[D8] 狼人提交袭击后立即掉线');
    {
      const b = await makeRoom('D8', 9);
      b[0].send({ t: 'ww_start' });
      const wolves = [], endW = Date.now() + 2500;
      while (Date.now() < endW) {
        wolves.push(...b.filter(x => x.last('ww_role')?.role === 'werewolf' && !wolves.includes(x)));
        if (wolves.length >= 3) break;
        await sleep(40);
      }
      const seer = await role(b, 'seer'), witch = await role(b, 'witch');
      const victim = b.find(x => x !== seer && x !== witch && !wolves.includes(x));
      if (wolves.length < 1 || !victim || !seer || !witch) check('D8 角色齐备', false);
      else {
        await waitPrompt(wolves[0], 'kill');
        wolves[0].send({ t: 'ww_action', act: 'kill', target: victim.id });
        // 先确认服务端已经落账，再模拟 ACK 后的瞬断；否则 TCP 可能在服务端
        // 处理动作前就收到 close，测试到的是“消息未送达”，不是“提交后掉线”。
        await wolves[0].wait(m => m.t === 'ww_speech' && m.text === '狼人已做出决定', 1500);
        wolves[0].terminate(); // 刀完立即断网
        await waitPrompt(seer, 'check', 5000);
        seer.send({ t: 'ww_action', act: 'check', target: wolves[1] ? wolves[1].id : seer.id });
        await waitPrompt(witch, 'witch', 5000);
        witch.send({ t: 'ww_action', act: 'witch' });
        const dawn = await seer.wait(m => m.t === 'ww_phase' && m.phase === 'dawn', 6000);
        check('刀人提交后掉线，袭击目标唯一且夜晚正常天亮',
          !!dawn && deadCount(dawn) === 1 && dawn.dead[0].publicId === victim.id,
          dawn && JSON.stringify(dawn.dead));
      }
      b.forEach(x => x.close());
    }

    console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
    if (failures.length) { console.log('失败项：'); failures.forEach(f => console.log(' - ' + f)); }
  } catch (err) {
    console.error('测试异常:', err);
    fail++;
  } finally {
    srv.kill();
    await sleep(150);
    process.exitCode = fail ? 1 : 0;
  }
})();
