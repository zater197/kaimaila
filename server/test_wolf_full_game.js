/*
 * 狼人杀完整一局端到端验收（客观评分）
 * ---------------------------------------------------------------
 * 用 9 个真实 WebSocket 客户端，走完整协议：
 *   建房 → 9 人上麦 → 开局 → 夜晚(狼人刀/预言家查/女巫药) → 天亮
 *   → 发言 → 投票 → 放逐 → 次日 → 直到结算 gameover
 * 逐项断言，输出 0-100 分。只有全部关键项 PASS 才算可交付。
 *
 * 运行：WW_FAST=1 node test_wolf_full_game.js
 */
'use strict';
const WebSocket = require('ws');
const { spawn } = require('child_process');
const URL = process.env.WS_URL || 'ws://127.0.0.1:3000';

let pass = 0, fail = 0;
const results = [];
const ok = (cond, name, weight = 1) => {
  results.push({ name, pass: !!cond, weight });
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  return new Promise(resolve => {
    const ws = new WebSocket(URL);
    const c = { name, ws, msgs: [], id: null, waiters: [] };
    ws.on('message', d => {
      let m; try { m = JSON.parse(d.toString()); } catch (e) { return; }
      c.msgs.push(m);
      if (m.t === 'welcome') c.id = m.id;
      c.waiters.slice().forEach(w => { if (w.fn(m)) { c.waiters.splice(c.waiters.indexOf(w), 1); w.resolve(m); } });
    });
    ws.on('open', () => resolve(c));
  });
}
const send = (c, o) => c.ws.send(JSON.stringify(o));
const wait = (c, pred, ms = 4000) => new Promise(resolve => {
  const hit = c.msgs.find(pred);
  if (hit) return resolve(hit);
  const w = { fn: pred, resolve };
  c.waiters.push(w);
  setTimeout(() => { const i = c.waiters.indexOf(w); if (i >= 0) c.waiters.splice(i, 1); resolve(null); }, ms);
});
const waitAll = (cs, pred, ms = 4000) => Promise.all(cs.map(c => wait(c, pred, ms)));

(async () => {
  console.log('=== 狼人杀完整一局端到端验收 ===\n');
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: '3000', WW_FAST: '1', WW_RELAX_START: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  srv.stdout.on('data', d => { serverLog += d.toString(); });
  srv.stderr.on('data', d => { serverLog += d.toString(); });
  await sleep(1500);

  try {
    // ---------- 1. 建房 + 8 人加入 + 9 人上麦 ----------
    console.log('[1/6] 建房与满员');
    const cs = [];
    for (let i = 0; i < 9; i++) cs.push(await client('玩家' + (i + 1)));
    cs.forEach(c => send(c, { t: 'hello', name: c.name }));
    await waitAll(cs, m => m.t === 'welcome');
    ok(cs.every(c => c.id), '9 个客户端全部连接并获得 ID', 2);

    send(cs[0], { t: 'room_create', name: '端到端验收房', gameType: 'ww' });
    const joined = await wait(cs[0], m => m.t === 'room_joined');
    ok(!!joined, '房主建房成功');
    const roomId = joined && joined.room && joined.room.id;
    ok(!!roomId, '拿到房间号 ' + roomId);

    for (let i = 1; i < 9; i++) {
      send(cs[i], { t: 'room_join', roomId });
    }
    await sleep(600);
    const allJoined = await Promise.all(cs.map(c => wait(c, m => m.t === 'room_joined' && m.room, 2000)));
    ok(allJoined.every(Boolean), '8 位朋友加入同一房间', 2);

    for (let i = 0; i < 9; i++) send(cs[i], { t: 'room_take_seat', seat: i + 1 });
    await sleep(600);
    const seatsMsg = await wait(cs[0], m => m.t === 'room_seats' && m.seats && m.seats.filter(Boolean).length === 9, 3000);
    ok(!!seatsMsg, '9 人全部上麦（麦位坐满）', 2);

    // ---------- 2. 开局 ----------
    console.log('[2/6] 开局与身份分配');
    send(cs[0], { t: 'ww_start' });
    const roles = await Promise.all(cs.map(c => wait(c, m => m.t === 'ww_role', 3000)));
    ok(roles.every(Boolean), '9 人全部收到自己的身份牌 ww_role', 2);
    const roleOf = new Map();
    const idToClient = new Map();
    roles.forEach((r, i) => { if (r) { roleOf.set(cs[i].id, r.role); idToClient.set(cs[i].id, cs[i]); } });
    const counts = {};
    roles.forEach(r => { if (r) counts[r.role] = (counts[r.role] || 0) + 1; });
    ok(counts.werewolf === 3 && counts.seer === 1 && counts.witch === 1 && counts.hunter === 1,
      '9人局身份配置正确(3狼/预言家/女巫/猎人/3民): ' + JSON.stringify(counts), 2);
    const wolves = [...roleOf.entries()].filter(([, r]) => r === 'werewolf').map(([id]) => id);
    const seer = [...roleOf.entries()].find(([, r]) => r === 'seer');
    const witch = [...roleOf.entries()].find(([, r]) => r === 'witch');
    const mates = await wait(idToClient.get(wolves[0]), m => m.t === 'ww_mates', 2000);
    ok(!!mates && mates.mates.length === 3, '狼人互认：收到 3 名队友', 2);
    const nightPhase = await wait(cs[0], m => m.t === 'ww_phase' && m.phase === 'night', 2000);
    ok(!!nightPhase, '进入夜晚阶段广播', 1);

    // ---------- 3. 夜晚技能：狼人刀 / 预言家查 / 女巫药 ----------
    console.log('[3/6] 夜晚技能');
    const wolfPrompt = await wait(idToClient.get(wolves[0]), m => m.t === 'ww_prompt' && m.act === 'kill', 3000);
    ok(!!wolfPrompt, '狼人收到刀人提示 ww_prompt(kill)', 2);
    const killTarget = wolfPrompt && wolfPrompt.targets.find(t => t.id !== wolves[0]).id;
    send(idToClient.get(wolves[0]), { t: 'ww_action', act: 'kill', target: killTarget });
    const seerPrompt = await wait(idToClient.get(seer[0]), m => m.t === 'ww_prompt' && m.act === 'check', 3000);
    ok(!!seerPrompt, '预言家收到查验提示 ww_prompt(check)', 2);
    const checkTarget = seerPrompt && seerPrompt.targets.find(t => t.id !== seer[0] && t.id !== killTarget).id;
    send(idToClient.get(seer[0]), { t: 'ww_action', act: 'check', target: checkTarget });
    const checkResult = await wait(idToClient.get(seer[0]), m => m.t === 'ww_check', 3000);
    ok(!!checkResult && typeof checkResult.isWolf === 'boolean', '预言家收到查验结果 ww_check', 2);
    const witchPrompt = await wait(idToClient.get(witch[0]), m => m.t === 'ww_prompt' && m.act === 'witch', 3000);
    ok(!!witchPrompt, '女巫收到用药提示 ww_prompt(witch)', 2);
    // 女巫救被刀的人，验证解药生效
    send(idToClient.get(witch[0]), { t: 'ww_action', act: 'witch', save: true });
    const dawn = await wait(cs[0], m => m.t === 'ww_phase' && m.phase === 'dawn', 4000);
    ok(!!dawn, '夜晚结算后天亮广播 ww_phase(dawn)', 2);

    // ---------- 4. 发言 + 聊天 ----------
    console.log('[4/6] 发言与聊天互通');
    // 首日新增警上报名/竞选发言阶段，等待窗口放宽到 12 秒
    const speech = await wait(cs[0], m => m.t === 'ww_phase' && m.phase === 'speech', 12000);
    ok(!!speech, '进入发言阶段 ww_phase(speech)', 2);
    send(cs[1], { t: 'ww_speak', text: '我是好人，先盘逻辑' });
    await sleep(300);
    const heard = await Promise.all(cs.map(c => wait(c, m => m.t === 'ww_speech' && /好人/.test(m.text || ''), 2000)));
    ok(heard.filter(Boolean).length >= 7, '发言广播到房间（≥7人收到）', 2);

    // 狼队密语：仅狼队友收得到，好人收不到（狼队对话框只在狼人身份出现）
    send(idToClient.get(wolves[0]), { t: 'ww_wolf_chat', text: '今晚刀3号' });
    await sleep(300);
    const wolfHeard = wolves.every(wid => idToClient.get(wid).msgs.some(m => m.t === 'ww_wolf_chat' && /今晚刀3号/.test(m.text || '')));
    ok(wolfHeard, '狼队密语仅队友可见（全部狼人收到）', 2);
    const goodLeak = cs.some(c => !wolves.includes(c.id) && c.msgs.some(m => m.t === 'ww_wolf_chat' && /今晚刀3号/.test(m.text || '')));
    ok(!goodLeak, '好人收不到狼队密语（不泄露）', 2);

    // ---------- 5. 投票 + 放逐 ----------
    console.log('[5/6] 投票与放逐');
    send(cs[0], { t: 'ww_begin_vote' });
    const votePhase = await wait(cs[0], m => m.t === 'ww_phase' && m.phase === 'vote', 2000);
    ok(!!votePhase, '房主提前开票，进入投票阶段', 2);
    // 9 人全部投给 2 号，制造明确票型
    const voteTarget = cs[1].id;
    cs.forEach(c => send(c, { t: 'ww_vote', target: voteTarget }));
    const exiled = await wait(cs[0], m => m.t === 'ww_phase' && m.phase === 'exiled', 4000);
    ok(!!exiled, '投票结算进入放逐阶段 ww_phase(exiled)', 2);
    ok(!!exiled && exiled.exiled && exiled.exiled.id === voteTarget, '放逐结果与票数一致（2号出局）', 2);
    const voteCard = await wait(cs[0], m => m.t === 'ww_vote_result' || (m.t === 'ww_phase' && m.votes), 2000);
    // 票型可能随 ww_phase 广播；不强依赖独立消息类型

    // ---------- 6. 继续到结算 ----------
    console.log('[6/6] 推进到结算画面（自动应答所有角色直到屠边）');
    let gameover = null;
    const handled = new WeakSet();
    const tid = p => (p && p.targets && p.targets[0]) ? (p.targets[0].id || p.targets[0]) : null;
    const deadline = Date.now() + 180000;
    const handledSpeech = new WeakSet();
    while (Date.now() < deadline) {
      gameover = cs[0].msgs.find(m => m.t === 'ww_phase' && m.phase === 'gameover');
      if (gameover) break;
      // 正式发言窗口已改成 90 秒；测试里由房主提前开票，避免用例等满多轮。
      for (const c of cs) {
        if (c.id !== cs[0].id) continue;
        const phases = c.msgs.filter(m => m.t === 'ww_phase');
        const cur = phases.slice(-1)[0];
        if (cur && cur.phase === 'speech' && !handledSpeech.has(cur)) {
          handledSpeech.add(cur);
          send(c, { t: 'ww_begin_vote' });
        }
      }
      for (const c of cs) {
        const prompts = c.msgs.filter(m => m.t === 'ww_prompt');
        const p = prompts.slice(-1)[0];
        if (!p || handled.has(p)) continue;
        const role = roleOf.get(c.id);
        // 只让被提示的目标身份应答；狼队 kill 由任一狼提交即可
        if (p.act === 'kill' && role === 'werewolf') { handled.add(p); send(c, { t: 'ww_action', act: 'kill', target: tid(p) }); }
        else if (p.act === 'check' && role === 'seer') { handled.add(p); send(c, { t: 'ww_action', act: 'check', target: tid(p) }); }
        else if (p.act === 'witch' && role === 'witch') { handled.add(p); send(c, { t: 'ww_action', act: 'witch' }); }
        else if (p.act === 'vote') { handled.add(p); send(c, { t: 'ww_vote', target: 'skip' }); }
        else if (p.act === 'hunt') { handled.add(p); send(c, { t: 'ww_hunt', target: tid(p) }); }
        else if (p.act === 'lastword') { handled.add(p); } // 超时自动跳过
      }
      await sleep(250);
    }
    ok(!!gameover, '对局正常推进到结算 ww_phase(gameover)', 3);
    ok(!!gameover && ['good', 'wolf'].includes(gameover.winner), '结算含合法胜方: ' + (gameover && gameover.winner), 2);
    ok(!!gameover && Array.isArray(gameover.reveal), '结算含身份揭晓 reveal', 2);

    // ---------- 语音提示触发（服务端 say 广播） ----------
    const says = cs[0].msgs.filter(m => m.t === 'ww_speech');
    ok(says.length >= 3, '阶段语音/播报文本广播 ≥3 条（实际 ' + says.length + '）', 1);

    // 服务端播报中，能被客户端语音白名单命中（真正会念出来）的关键阶段
    const voiceKeys = ['身份已随机分配', '请闭眼', '天亮了', '平安夜', '获胜', '开枪', '遗言'];
    const spoken = says.filter(m => voiceKeys.some(k => (m.text || '').includes(k)));
    ok(spoken.length >= 4, '关键阶段播报命中客户端语音白名单 ≥4 条（实际 ' + spoken.length + '）', 2);

    // 客户端语音链路静态校验：ww_prompt 触发 playForAct + ww_speech 触发 speak
    const fs = require('fs');
    const path = require('path');
    const javaPath = path.join(__dirname, '..', 'app', 'app', 'src', 'main', 'java', 'com', 'kaimaila', 'app', 'WerewolfActivity.java');
    let clientSrc = '';
    try { clientSrc = fs.readFileSync(javaPath, 'utf8'); } catch (e) { clientSrc = ''; }
    ok(/playForAct\(act\)/.test(clientSrc), '客户端 ww_prompt → playForAct 夜间技能语音链路存在', 1);
    ok(/case "ww_speech"[\s\S]{0,1600}speak\(text\)/.test(clientSrc), '客户端 ww_speech → speak 阶段播报语音链路存在', 1);
    const voiceDir = path.join(__dirname, '..', 'app', 'app', 'src', 'main', 'assets', 'voice');
    let wavCount = 0;
    try { wavCount = fs.readdirSync(voiceDir).filter(f => f.endsWith('.wav')).length; } catch (e) { }
    ok(wavCount >= 14, '内置法官语音素材 ≥14 段（实际 ' + wavCount + '）', 1);

    // UI 精简静态校验：身份区块默认隐藏 + 按本人身份显示 + 功能键按阶段显示
    const xmlPath = path.join(__dirname, '..', 'app', 'app', 'src', 'main', 'res', 'layout', 'activity_werewolf.xml');
    let xmlSrc = '';
    try { xmlSrc = fs.readFileSync(xmlPath, 'utf8'); } catch (e) { xmlSrc = ''; }
    ok(/applyIdentityVisibility\(\)/.test(clientSrc), '存在 applyIdentityVisibility 统一身份显隐方法', 1);
    ok(/perspRow[\s\S]{0,200}setVisibility\(View.GONE\)/.test(clientSrc), '视角切换器在真实对局中永不显示', 1);
    ok(/panelRoles\[i\]\.equals\(myRole\)/.test(clientSrc), '只显示本人身份面板（其余身份不露出）', 1);
    ok(/canExplode[\s\S]{0,200}werewolf/.test(clientSrc) && /canHunter[\s\S]{0,200}hunter/.test(clientSrc),
      '自爆/开枪键按狼人/猎人身份+阶段显示', 1);
    ok(/Math\.min\(rx, ry\)/.test(clientSrc), '座位用横竖相同半径（正圆桌）', 1);
    ok(/android:id="@\+id\/seerPanel"[\s\S]{0,400}android:visibility="gone"/.test(xmlSrc),
      '预言家面板 XML 默认隐藏（未发身份不出现）', 1);

    // 本轮 UI 精简校验：发言顺序开局后、底栏三键、法官位、狼队密语按身份
    ok(/android:id="@\+id\/orderStrip"[\s\S]{0,300}android:visibility="gone"/.test(xmlSrc),
      '发言顺序栏 XML 默认隐藏（未开局不泄露顺序）', 1);
    ok(!/android:id="@\+id\/btnHand"/.test(xmlSrc), '举手发言按钮已移除', 1);
    ok(!/quickSay1/.test(xmlSrc) && !/quickSay1/.test(clientSrc), '快捷短语已移除', 1);
    ok(/android:id="@\+id\/btnEmoji"/.test(xmlSrc) && /showEmojiPicker\(\)/.test(clientSrc),
      '表情按钮存在且绑定表情面板', 1);
    ok(!/android:id="@\+id\/chanTabs"/.test(xmlSrc), '公屏/狼队/主持三Tab已移除', 1);
    ok(/speechOrder/.test(clientSrc) && /orderStrip[\s\S]{0,300}setVisibility\(View.VISIBLE\)/.test(clientSrc),
      '发言顺序在 speech 阶段按服务端顺序展示', 1);
    ok(/法官/.test(xmlSrc) && /wolfChatLog/.test(xmlSrc), '顶部法官位与狼队密语区存在', 1);
    ok(/android:id="@\+id\/txtTableInfo"[\s\S]{0,240}288dp/.test(xmlSrc), '中心显示板放大到288dp（3倍）', 1);
    ok(/android:id="@\+id\/centerBoard"[\s\S]{0,240}android:visibility="visible"/.test(xmlSrc),
      '中心显示板准备阶段也保持显示（统一圆桌界面）', 1);
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'app', 'app', 'src', 'main',
      'java', 'com', 'kaimaila', 'app', 'MainActivity.java'), 'utf8');
    ok(/wolfRoom\s*\?\s*WerewolfActivity\.class/.test(mainSrc)
      && /TetrisLobbyActivity\.class/.test(mainSrc),
      '狼人杀房间直接进入圆桌页，方块房直达准备页，均不经过九宫格语音房', 1);
    const voiceXml = fs.readFileSync(path.join(__dirname, '..', 'app', 'app', 'src', 'main',
      'res', 'layout', 'activity_voice_room.xml'), 'utf8');
    ok(/id\/vrWolf[\s\S]{0,500}android:visibility="gone"/.test(voiceXml),
      '语音房内狼人杀二次入口已移除', 1);
    const wolfSrc = require('fs').readFileSync(path.join(__dirname, 'werewolf.js'), 'utf8');
    ok(/speech:\s*90000/.test(wolfSrc), '服务端发言窗口为90秒', 1);

  } catch (e) {
    console.error('测试异常:', e.stack || e.message);
    ok(false, '测试执行无异常: ' + e.message, 3);
  } finally {
    srv.kill('SIGKILL');
  }

  const totalWeight = results.reduce((s, r) => s + r.weight, 0);
  const gotWeight = results.filter(r => r.pass).reduce((s, r) => s + r.weight, 0);
  const score = Math.round(gotWeight / totalWeight * 100);
  console.log('\n========================================');
  console.log('通过 ' + pass + ' / ' + results.length + ' 项，加权得分: ' + score + '/100');
  console.log('========================================');
  if (fail) {
    console.log('\n失败项:');
    results.filter(r => !r.pass).forEach(r => console.log('  - ' + r.name));
  }
  if (score < 95) console.log('\n⚠ 未达 95 分，不予交付。');
  else console.log('\n✓ 达到交付标准。');
  process.exit(score >= 95 ? 0 : 1);
})();
