/**
 * 方块准备页协议测试：
 *  tr_ready_open 开准备 → tr_ready 各人准备 → 广播绿勾 →
 *  人数不足拒绝开局 → 1 号位 tr_start 成功。
 * 依赖外部 server.js（127.0.0.1:3000）。
 */
const WebSocket = require('ws');
const URL = 'ws://127.0.0.1:3000';
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeClient(name) {
  const c = { ws: null, name, msgs: [], id: null, publicId: null, cursor: 0 };
  c.open = () => new Promise((resolve, reject) => {
    const ws = new WebSocket(URL); c.ws = ws;
    ws.on('open', () => { ws.send(JSON.stringify({ t: 'hello', name })); resolve(); });
    ws.on('message', raw => {
      const m = JSON.parse(raw); c.msgs.push(m);
      if (m.t === 'hello_ok') { c.id = m.id; c.publicId = m.publicId || m.id; }
    });
    ws.on('error', reject);
  });
  c.send = o => c.ws.send(JSON.stringify(o));
  c.wait = (p, timeout = 2000) => new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      for (let i = c.cursor; i < c.msgs.length; i++) {
        if (p(c.msgs[i])) { c.cursor = i + 1; return resolve(c.msgs[i]); }
      }
      c.cursor = c.msgs.length;
      if (Date.now() - start > timeout) return resolve(null);
      setTimeout(tick, 20);
    };
    tick();
  });
  c.close = () => { try { c.ws.close(); } catch (_) {} };
  return c;
}

(async () => {
  const bots = [];
  try {
    for (let i = 0; i < 4; i++) { const b = makeClient('准' + (i + 1)); await b.open(); bots.push(b); }
    bots[0].send({ t: 'room_create', name: '准备页测试' });
    const j = await bots[0].wait(m => m.t === 'room_joined');
    check('建房成功', !!j);
    bots[0].send({ t: 'room_set_limit', limit: 9 });
    await sleep(150);
    for (let i = 1; i < 4; i++) {
      bots[i].send({ t: 'room_join', roomId: j.room.id });
      await bots[i].wait(m => m.t === 'room_joined');
    }
    await sleep(200);

    // 1 号位开准备面板（默认 1v1）
    bots[0].send({ t: 'tr_ready_open', mode: '1v1' });
    const lobby = await bots[0].wait(m => m.t === 'tr_lobby');
    check('房主开准备面板收到 tr_lobby', !!lobby, JSON.stringify(lobby));
    check('准备面板携带 mode=1v1', lobby && lobby.mode === '1v1');
    check('发起者自动已准备（绿勾）', lobby && lobby.ready.includes(bots[0].publicId));
    check('携带 firstSeat=房主', lobby && lobby.firstSeatPublicId === bots[0].publicId);
    check('携带 members 成员卡（真机发现的头像/绿勾 bug）',
      lobby && Array.isArray(lobby.members) && lobby.members.some(x => x.publicId === bots[0].publicId),
      lobby ? JSON.stringify(lobby.members) : 'no lobby');

    // 其他 3 人也应该看到准备面板广播
    const b1Lobby = await bots[1].wait(m => m.t === 'tr_lobby');
    check('房间其他人也收到准备广播', !!b1Lobby);

    // 1v1 只需 2 人准备：再准备 1 人
    bots[1].send({ t: 'tr_ready', on: true });
    const ready2 = await bots[0].wait(m => m.t === 'tr_lobby' && m.ready.length === 2);
    check('第二人准备后绿勾广播 2 人', !!ready2);

    // 取消准备：绿勾减少
    bots[1].send({ t: 'tr_ready', on: false });
    const ready1 = await bots[0].wait(m => m.t === 'tr_lobby' && m.ready.length === 1);
    check('取消准备后绿勾减回 1 人', !!ready1);

    // 人数不足时开局被拒
    bots[0].send({ t: 'tr_start', mode: '1v1' });
    const err = await bots[0].wait(m => m.t === 'err' && /准备/.test(m.msg || ''), 1500);
    check('准备不足开局被拒', !!err, err ? err.msg : 'no err');

    // 2v2 模式：切模式 + 4 人全准备
    bots[0].send({ t: 'tr_ready_open', mode: '2v2' });
    const lobby2 = await bots[0].wait(m => m.t === 'tr_lobby' && m.mode === '2v2');
    check('切换到 2v2 准备面板', !!lobby2);
    for (let i = 1; i < 4; i++) bots[i].send({ t: 'tr_ready', on: true });
    const ready4 = await bots[0].wait(m => m.t === 'tr_lobby' && m.ready.length === 4);
    check('4 人全准备绿勾广播', !!ready4);

    // 1 号位开始
    bots[0].send({ t: 'tr_start', mode: '2v2' });
    const started = await bots[0].wait(m => m.t === 'tr_started');
    check('全员准备后开局成功', !!started);
    check('开局 mode=2v2', started && started.mode === '2v2');
    check('花名册 4 人', started && started.players && started.players.length === 4);

    // 非 1 号位不能开准备面板
    bots[1].send({ t: 'tr_ready_open', mode: '1v1' });
    const denied = await bots[1].wait(m => m.t === 'err' && /1 号位|房主/.test(m.msg || ''), 1500);
    check('非 1 号位开准备被拒', !!denied, denied ? denied.msg : 'no err');

  } finally {
    bots.forEach(b => b.close());
  }
  console.log('\n========== 准备页协议：' + pass + ' 通过 / ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
})();
