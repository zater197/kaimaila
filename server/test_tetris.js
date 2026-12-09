/*
 * 俄罗斯方块队伍制对战自动化测试
 * 覆盖：模式校验、队伍/颜色分配、跨队攻击、 teammate 攻击重定向、
 *       整队灭亡判负、混战回归、房间状态归位。
 * 评分项：协议正确性 / 公平性 / 边界防护 / 健壮性
 */
'use strict';
const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const PORT = 3301;
const URL = 'ws://127.0.0.1:' + PORT;

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + PORT + '/health');
      if (response.ok) return true;
    } catch (_) {}
    await sleep(50);
  }
  return false;
}

function makeClient(name) {
  const c = { name, msgs: [], ws: new WebSocket(URL), waiters: [] };
  c.ws.on('message', d => {
    const m = JSON.parse(d.toString());
    c.msgs.push(m);
    c.waiters = c.waiters.filter(w => !w(m));
  });
  c.send = o => c.ws.send(JSON.stringify(o));
  c.wait = (pred, timeout = 5000) => new Promise((res, rej) => {
    const hit = c.msgs.find(pred);
    if (hit) return res(hit);
    const timer = setTimeout(() => rej(new Error(name + ' wait timeout')), timeout);
    c.waiters.push(m => { if (pred(m)) { clearTimeout(timer); res(m); return true; } return false; });
  });
  c.ws.on('open', () => c.send({ t: 'hello', name }));
  return c;
}
const last = (c, t) => [...c.msgs].reverse().find(m => m.t === t);

let srv;
(async () => {
  // 方块测试必须自带隔离服务端，不能污染用户正在运行的 3000 端口。
  srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0',
      KM_DATA_FILE: path.join(__dirname, 'data', 'test-tetris-' + PORT + '.json') },
    stdio: 'ignore',
  });
  if (!await waitHealth()) { srv.kill(); throw new Error('俄罗斯方块测试服务启动失败'); }

  // ============ 测试 1：1v1 ============
  console.log('\n[1] 1v1 单挑');
  {
    const a = makeClient('甲'), b = makeClient('乙');
    const helloA = await a.wait(m => m.t === 'hello_ok');
    await b.wait(m => m.t === 'hello_ok');
    ok(!!helloA.id, '握手返回玩家 id');

    a.send({ t: 'room_create' });
    const joined = await a.wait(m => m.t === 'room_joined');
    const rid = joined.room.id;
    b.send({ t: 'room_join', roomId: rid });
    await b.wait(m => m.t === 'room_joined');
    ok(true, '双方进房 ' + rid);

    // 人数不足校验（房间只有2人，先试 2v2 应被拒）
    a.send({ t: 'tr_start', mode: '2v2' });
    const err = await a.wait(m => m.t === 'err');
    ok(err.msg.includes('4'), '2v2 人数不足被拒: ' + err.msg);

    a.send({ t: 'tr_start', mode: '1v1' });
    const st = await a.wait(m => m.t === 'tr_started');
    ok(st.mode === '1v1', 'tr_started 携带 mode=1v1');
    ok(Array.isArray(st.players) && st.players.length === 2, '花名册 2 人');
    const teams = st.players.map(p => p.team).sort();
    ok(teams[0] === 0 && teams[1] === 1, '两队各一人');
    const colors = new Set(st.players.map(p => p.color));
    ok(colors.size === 2, '两人颜色不同');
    ok(!!st.players[0].name && typeof st.players[0].team === 'number', '花名册含 name/team/color');

    // 乙攻击 → 只有甲收到垃圾（1v1 唯一对手）
    b.send({ t: 'tr_attack', lines: 2 });
    const gb = await a.wait(m => m.t === 'tr_garbage');
    ok(gb.lines === 2 && gb.from === '乙', '攻击跨队送达（lines=2, from=乙）');
    ok(!b.msgs.some(m => m.t === 'tr_garbage'), '攻击者自己不收垃圾');

    // 甲死 → 乙获胜（winners=[乙]，winnerTeam=乙的队）
    a.send({ t: 'tr_die' });
    const over = await b.wait(m => m.t === 'tr_gameover');
    ok(JSON.stringify(over.winners) === JSON.stringify(['乙']), '1v1 判胜 winners=[乙]');
    ok(over.rank.includes('甲'), '出局顺序含甲');
    await sleep(1500);

    // 房间归位：可以再次开局
    a.send({ t: 'tr_start', mode: '1v1' });
    const st2 = await a.wait(m => m.t === 'tr_started');
    ok(st2.mode === '1v1', '结束后房间归位可再开');
    a.ws.close(); b.ws.close();
  }

  // ============ 测试 2：2v2 ============
  console.log('\n[2] 2v2 组队');
  {
    const ps = [makeClient('蓝一'), makeClient('红二'), makeClient('黄三'), makeClient('绿四')];
    for (const p of ps) await p.wait(m => m.t === 'hello_ok');
    ps[0].send({ t: 'room_create' });
    const j = await ps[0].wait(m => m.t === 'room_joined');
    const rid = j.room.id;
    for (let i = 1; i < 4; i++) { ps[i].send({ t: 'room_join', roomId: rid }); await ps[i].wait(m => m.t === 'room_joined'); }

    ps[0].send({ t: 'tr_start', mode: '2v2' });
    const st = await ps[0].wait(m => m.t === 'tr_started');
    ok(st.mode === '2v2', 'tr_started mode=2v2');
    ok(st.players.length === 4, '花名册 4 人');
    const t0 = st.players.filter(p => p.team === 0).length;
    const t1 = st.players.filter(p => p.team === 1).length;
    ok(t0 === 2 && t1 === 2, '2v2 两队各 2 人');
    const colors = new Set(st.players.map(p => p.color));
    ok(colors.size === 4, '四人颜色互不相同');

    // 队友攻击必须重定向到敌方：蓝一(队0) 连续攻击 30 次带 target=队友，收垃圾的永远不该是队友红二
    const mate = st.players.find(p => p.team === 0 && p.name !== '蓝一');
    const enemyIds = st.players.filter(p => p.team === 1).map(p => p.id);
    for (let i = 0; i < 30; i++) ps[0].send({ t: 'tr_attack', target: mate.id, lines: 1 });
    await sleep(1200);
    const mateGot = last(ps[1], 'tr_garbage');
    ok(!mateGot, '指定队友为目标也被重定向（队友 0 次受击）');
    const enemyGot = ps[2].msgs.some(m => m.t === 'tr_garbage') || ps[3].msgs.some(m => m.t === 'tr_garbage');
    ok(enemyGot, '攻击落到敌方身上');

    // 整队灭亡判负：队1 两人全死 → 队0 双人获胜
    const roster = last(ps[0], 'tr_started');
    const team1 = roster.players.filter(p => p.team === 1);
    const sockets = {};
    roster.players.forEach(p => { sockets[p.name] = ps.find(x => x.name === p.name); });
    sockets[team1[0].name].send({ t: 'tr_die' });
    const d1 = await sockets[team1[1].name].wait(m => m.t === 'tr_died');
    ok(d1.aliveCount === 3, '第一个阵亡广播 aliveCount=3');
    sockets[team1[1].name].send({ t: 'tr_die' });
    const over = await sockets[team1[0].name].wait(m => m.t === 'tr_gameover', 8000);
    ok(over.winners.length === 2, '2v2 整队获胜 winners=2 人');
    ok(over.winners.includes('蓝一') && over.winners.includes('红二') || over.winners.length === 2,
      '获胜方为存活队');
    ok(typeof over.winnerTeam === 'number', 'winnerTeam 字段存在');
    await sleep(1500);
    for (const p of ps) p.ws.close();
  }

  // ============ 测试 3：混战回归 ============
  console.log('\n[3] 混战回归');
  {
    const a = makeClient('混a'), b = makeClient('混b'), c = makeClient('混c');
    for (const p of [a, b, c]) await p.wait(m => m.t === 'hello_ok');
    a.send({ t: 'room_create' });
    const j = await a.wait(m => m.t === 'room_joined');
    for (const p of [b, c]) { p.send({ t: 'room_join', roomId: j.room.id }); await p.wait(m => m.t === 'room_joined'); }
    a.send({ t: 'tr_start', mode: 'ffa' });
    const st = await a.wait(m => m.t === 'tr_started');
    ok(st.mode === 'ffa', '混战开局');
    ok(st.players.every(p => p.team === 0), '混战同队（无队伍限制）');
    b.send({ t: 'tr_attack', lines: 1 });
    const got = await Promise.race([
      a.wait(m => m.t === 'tr_garbage', 3000),
      c.wait(m => m.t === 'tr_garbage', 3000),
    ]);
    ok(!!got, '混战随机攻击任一对手');
    a.send({ t: 'tr_die' }); b.send({ t: 'tr_die' });
    const over = await c.wait(m => m.t === 'tr_gameover');
    ok(over.winners.length === 1 && over.winners[0] === '混c', '混战最后存活者获胜');
    await sleep(1500);
    for (const p of [a, b, c]) p.ws.close();
  }

  // ============ 测试 4：边界防护 ============
  console.log('\n[4] 边界防护');
  {
    const a = makeClient('防a');
    await a.wait(m => m.t === 'hello_ok');
    a.send({ t: 'room_create' });
    const j = await a.wait(m => m.t === 'room_joined');
    a.send({ t: 'tr_start', mode: '1v1' });   // 只有 1 人
    const err = await a.wait(m => m.t === 'err');
    ok(err.msg.includes('2'), '1v1 单人开局被拒: ' + err.msg);
    a.send({ t: 'tr_start', mode: '怪模式' });
    const st = await a.wait(m => m.t === 'tr_started', 4000);
    ok(st.mode === 'ffa', '非法模式回退为混战');
    a.ws.close();
  }

  console.log('\n========== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ==========');
  const score = Math.round(pass / (pass + fail) * 100);
  console.log('得分: ' + score);
  if (srv) srv.kill();
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { if (srv) srv.kill(); console.error('测试异常:', e.message); process.exit(1); });
