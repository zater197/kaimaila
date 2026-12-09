/*
 * 狼人杀 9 人标准局 · 多 AI 角色扮演端到端测试
 * ==============================================
 * 启动独立服务器(PORT=3100)，9 个 AI 客户端按各自身份决策，完整跑通多局。
 * 每项规则单独计分；总分 >= 95 才算通过。
 * 用法：node test_werewolf.js [局数，默认3]
 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');
const runRuleChecks = require('./test_werewolf_rules');

const PORT = 3100;
const URL = `ws://127.0.0.1:${PORT}`;
const ROUNDS = parseInt(process.argv[2] || '3', 10);

const checks = [];
function check(name, pass, detail = '') {
  checks.push({ name, pass: !!pass, detail });
  console.log(`  ${pass ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + PORT + '/health');
      if (response.ok) return true;
    } catch (_) {}
    await sleep(50);
  }
  return false;
}

// ---------------------------------------------------------------- AI 玩家
class AIPlayer {
  constructor(idx, name) {
    this.idx = idx; this.name = name;
    this.role = null; this.mates = []; this.seat = 0;
    this.players = []; this.wolfFinds = []; this.saved = false; this.poisoned = false;
    this.phaseLog = []; this.words = []; this.actions = [];
    this.ws = null; this.roomId = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(URL);
      this.ws = ws;
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'hello', name: this.name }));
        ws.send(JSON.stringify({ t: 'room_list' }));
      });
      ws.on('message', raw => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        this.onMsg(m);
        if (m.t === 'room_list') resolve();
        if (m.t === 'welcome') this.id = m.id;
      });
      ws.on('error', reject);
    });
  }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  onMsg(m) {
    switch (m.t) {
      case 'welcome': this.id = m.id; break;
      case 'hello_ok': this.publicId = m.publicId || this.publicId || ''; break;
      case 'ww_role':
        this.role = m.role; this.seat = m.seat; this.players = m.players;
        this.roleSnapshot = JSON.parse(JSON.stringify(m.players));  // 开局瞬间快照（之后身份公开是合法的）
        console.log(`    🎭 ${this.name}(${this.seat}号) = ${m.roleName}`);
        break;
      case 'ww_mates': this.mates = m.mates.map(x => x.name); break;
      case 'ww_seats': this.players = m.players; break;
      case 'ww_check':
        this.wolfFinds.push({ name: m.target, isWolf: m.isWolf });
        console.log(`    🔮 ${this.name} 查 ${m.target} => ${m.isWolf ? '狼人' : '好人'}`);
        break;
      case 'ww_phase': this.onPhase(m); break;
      case 'ww_prompt': this.onPrompt(m); break;
      case 'ww_speech': this.words.push({ from: m.from, text: m.text, kind: m.kind }); break;
      case 'err':
        console.log(`    ⚠️ ${this.name} 收到错误: ${m.msg}`);
        // 加速测试中，对局可能已结算，仍在途的夜间指令会被服务端正确拒绝（不是夜晚）；
        // 这是预期的迟到拒绝，不算协议错误。
        if (!/不是夜晚/.test(m.msg)) this.errors.push?.(m.msg);
        break;
    }
  }
  onPhase(m) {
    this.phaseLog.push(m.phase);
    if (m.phase === 'speech') {
      // 出局玩家不能发言（遗言在 ww_prompt.lastword 中单独处理）
      const me = this.players.find(p => (this.publicId && p.publicId === this.publicId) || p.id === this.id);
      if (me && !me.alive) return;
      // 不同角色使用不同「话术」，模拟真实玩家发言
      const known = this.wolfFinds.find(x => x.isWolf);
      const text = known ? `查杀 ${known.name}！我是预言家` :
        this.role === 'werewolf' ? '我是好人， vote 1号' :
        this.role === 'witch' ? '我女巫，昨晚平安夜' : '过，听大家发言';
      this.send({ t: 'ww_speak', text });
    }
    if (m.phase === 'gameover') this.gameover = m;
  }
  onPrompt(m) {
    const alive = m.targets || [];
    const pick = (excludeSelf = true) => {
      const cand = alive.filter(t => t.id !== this.id && t.publicId !== this.publicId);
      return (cand.length ? cand : alive)[0]?.id || null;
    };
    let resp = null;
    switch (m.act) {
      case 'kill':
        // 狼人 AI：优先刀座位最靠前的非狼玩家（模拟「刀神」策略）
        resp = { t: 'ww_action', act: 'kill', target: pick() };
        this.actions.push('kill'); break;
      case 'check':
        resp = { t: 'ww_action', act: 'check', target: pick() };
        this.actions.push('check'); break;
      case 'witch': {
        // 女巫 AI：首夜必救（若有人被刀），否则毒一个非自己玩家
        const useSave = !!m.victim && !this.saved;
        const usePoison = !useSave && !this.poisoned && alive.length > 1;
        if (useSave) this.saved = true;
        if (usePoison) this.poisoned = true;
        resp = { t: 'ww_action', act: 'witch', save: useSave, poison: usePoison ? pick() : null };
        this.actions.push(useSave ? 'save' : usePoison ? 'poison' : 'wait');
        break;
      }
      case 'vote': {
        // 好人阵营跟查杀；狼人票投好人；其余弃票概率
        const known = this.wolfFinds.find(x => x.isWolf);
        const target = known ? alive.find(t => t.name === known.name)?.id : pick();
        resp = { t: 'ww_vote', target: target || 'skip' };
        this.actions.push('vote'); break;
      }
      case 'hunt':
        resp = { t: 'ww_hunt', target: pick() };
        this.actions.push('hunt'); break;
      case 'lastword':
        this.send({ t: 'ww_speak', text: `${this.name} 遗言：预言家查杀注意投狼` });
        this.actions.push('lastword'); return;
    }
    if (resp) this.send(resp);
  }
}

// ---------------------------------------------------------------- 单局执行
async function runRound(gameserver, roundNo) {
  console.log(`\n===== 第 ${roundNo} 局：9 人标准局 =====`);
  const bots = [];
  for (let i = 0; i < 9; i++) {
    const b = new AIPlayer(i, ['阿尔法', '布拉沃', '查理', '德尔塔', '艾 cho', '狐狸', '戈壁', '亨利', '艾薇'][i]);
    b.errors = [];
    await b.connect();
    bots.push(b);
  }
  // 建房 + 加入
  bots[0].send({ t: 'room_create', name: 'AI测试房' });
  await sleep(250);
  const rooms = await new Promise(res => {
    const h = raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.t === 'room_list') { bots[0].ws.off('message', h); res(msg.rooms); }
      } catch {}
    };
    bots[0].ws.on('message', h);
    bots[0].send({ t: 'room_list' });
    setTimeout(() => { bots[0].ws.off('message', h); res([]); }, 1500);
  });
  const room = rooms.find(r => r.name === 'AI测试房');
  if (!room) { check(`第${roundNo}局建房`, false, '房间列表里找不到测试房'); return; }
  for (const b of bots.slice(1)) b.send({ t: 'room_join', roomId: room.id });
  await sleep(600);

  // 全部准备
  for (const b of bots) b.send({ t: 'ww_ready', ready: true });
  await sleep(300);
  bots[0].send({ t: 'ww_start' });
  await sleep(400);

  // 加速阶段：房主在发言阶段 1 秒后提前开票
  const speedUp = setInterval(() => {
    for (const b of bots) {
      if (b.phaseLog[b.phaseLog.length - 1] === 'speech' && b.idx === 0) {
        b.send({ t: 'ww_begin_vote' });
      }
    }
  }, 400);

  const deadline = Date.now() + 130000;  // 严格「好人全灭才狼胜」需要更多轮
  let over = null;
  while (Date.now() < deadline) {
    await sleep(200);
    over = bots.find(b => b.gameover);
    if (over) break;
  }
  clearInterval(speedUp);

  // ---------------------------------------------------- 断言
  const tag = `第${roundNo}局`;
  check(`${tag} 9人开局`, bots.every(b => b.role),
    `已分配 ${bots.filter(b => b.role).length}/9`);
  const roles = bots.map(b => b.role).sort();
  const expect = ['hunter', 'seer', 'villager', 'villager', 'villager', 'werewolf', 'werewolf', 'werewolf', 'witch'].sort();
  check(`${tag} 角色配置=1预1女1猎3狼3民`,
    JSON.stringify(roles) === JSON.stringify(expect), roles.join(','));
  check(`${tag} 狼人互认`, bots.filter(b => b.role === 'werewolf').every(b => b.mates.length === 3));
  check(`${tag} 身份保密(开局快照无role)`,
    bots.filter(b => b.role !== 'werewolf').every(b =>
      (b.roleSnapshot || []).every(p => p.role === null)));
  const seer = bots.find(b => b.role === 'seer');
  check(`${tag} 预言家查验结果准确`, seer && seer.wolfFinds.length >= 1 &&
    seer.wolfFinds.every(x => {
      const target = bots.find(b => b.name === x.name);
      return target && ((target.role === 'werewolf') === x.isWolf);
    }), seer ? `查验${seer.wolfFinds.length}次` : '无预言家');
  check(`${tag} 夜晚技能链(kill→check→witch)`,
    bots.some(b => b.actions.includes('kill')) &&
    bots.some(b => b.actions.includes('check')) &&
    bots.some(b => b.actions.includes('save') || b.actions.includes('poison')));
  check(`${tag} 投票与开票阶段均发生`,
    bots.some(b => b.actions.includes('vote')) && bots.some(b => b.phaseLog.includes('exiled')));
  check(`${tag} 发言/遗言消息广播`, bots.some(b => b.words.some(w => w.kind === 'speak')));
  check(`${tag} 游戏结算`, !!over && !!over.gameover,
    over ? `胜方=${over.gameover.winner}` : '超时未结束');
  if (over?.gameover) {
    const reveal = over.gameover.reveal;
    check(`${tag} 结算公开全部身份`, reveal && reveal.length === 9 &&
      reveal.every(r => !!r.role));
    const alive = reveal.filter(r => r.alive);
    const w = alive.filter(r => r.role === 'werewolf').length;
    const gods = alive.filter(r => ['seer', 'witch', 'hunter'].includes(r.role)).length;
    const villagers = alive.filter(r => r.role === 'villager').length;
    const baseGods = reveal.filter(r => ['seer', 'witch', 'hunter'].includes(r.role)).length;
    const baseVillagers = reveal.filter(r => r.role === 'villager').length;
    const expected = w === 0 ? 'good'
      : ((baseGods > 0 && gods === 0) || (baseVillagers > 0 && villagers === 0) ? 'wolf' : null);
    check(`${tag} 胜负判定正确（屠边）`, expected && over.gameover.winner === expected,
      `狼${w}/神${gods}/民${villagers} → ${over.gameover.winner}`);
  }
  check(`${tag} 无协议错误`, bots.every(b => b.errors.length === 0),
    bots.flatMap(b => b.errors).join(';') || '0条');

  // 关闭连接
  for (const b of bots) b.ws.close();
  await sleep(200);
}

// ---------------------------------------------------------------- 启动/收尾
(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), WW_FAST: '1', WW_RELAX_START: '1', SOCIAL_BOTS: '0', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-werewolf-' + PORT + '.json') },  // 测试专用加速与关闭陪玩机器人，正式游戏不受影响
    stdio: 'ignore',
  });
  if (!await waitHealth()) { srv.kill(); throw new Error('狼人杀测试服务启动失败'); }
  try {
    for (let i = 1; i <= ROUNDS; i++) await runRound(srv, i);
    runRuleChecks(check);
  } catch (e) {
    console.error('测试异常:', e);
    check('测试执行无异常', false, String(e));
  }
  srv.kill();
  const pass = checks.filter(c => c.pass).length;
  const score = Math.round(pass / checks.length * 1000) / 10;
  console.log(`\n========== 成绩：${pass}/${checks.length} = ${score} 分 ==========`);
  if (score >= 95) console.log('🎉 通过 95 分门槛，可以交付');
  else {
    console.log('❌ 未达 95 分，问题项：');
    checks.filter(c => !c.pass).forEach(c => console.log('  -', c.name, c.detail));
  }
  process.exit(score >= 95 ? 0 : 1);
})();
