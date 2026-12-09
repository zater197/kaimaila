/*
 * 验证「点一次加一个 AI」在狼人杀房可用：连点 8 次凑满 9 人，开局进入游戏态。
 */
'use strict';
const WebSocket = require('ws');
const { spawn } = require('child_process');
const PORT = 3315;
const URL = 'ws://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  return new Promise(resolve => {
    const ws = new WebSocket(URL);
    const c = { name, ws, msgs: [], id: null, waiters: [] };
    ws.on('message', d => {
      const m = JSON.parse(d.toString());
      c.msgs.push(m);
      if (m.t === 'welcome') c.id = m.id;
      c.waiters = c.waiters.filter(w => !w(m));
    });
    ws.on('open', () => resolve(c));
  });
}
const send = (c, o) => c.ws.send(JSON.stringify(o));
const wait = (c, pred, ms = 3000) => new Promise(resolve => {
  const hit = c.msgs.find(pred);
  if (hit) return resolve(hit);
  const w = m => { if (pred(m)) { c.waiters = c.waiters.filter(x => x !== w); resolve(m); } };
  c.waiters.push(w);
  setTimeout(() => { c.waiters = c.waiters.filter(x => x !== w); resolve(null); }, ms);
});

(async () => {
  console.log('=== AI 凑人数 · 狼人杀满员开局验证 ===');
  // 1. 启动服务端
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0', KM_ENABLE_TEST_BOTS: '1',
      KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-ai-fill-' + PORT + '.json') }, stdio: 'ignore',
  });
  await sleep(1200);

  const host = await client('AI验收房主');
  send(host, { t: 'hello', name: 'AI验收房主' });
  await wait(host, m => m.t === 'welcome');
  send(host, { t: 'room_create', name: 'AI凑人数验收房', gameType: 'ww' });
  const joined = await wait(host, m => m.t === 'room_joined');
  ok(!!joined, '房主建狼人杀房成功');
  const roomId = joined && joined.room && joined.room.id;
  ok(!!roomId, '拿到房间号 ' + roomId);

  // 2. 房主点 8 次 AI（每次一个）
  for (let i = 0; i < 8; i++) send(host, { t: 'room_fill_bots' });
  await sleep(4000);
  const seats = await wait(host, m => m.t === 'room_seats' && Array.isArray(m.seats)
    && m.seats.filter(Boolean).length >= 9, 6000);
  const filled = seats ? seats.seats.filter(Boolean).length : 0;
  ok(filled >= 9, '连点 8 次后 9 人满员（实际 ' + filled + '）');

  // 3. 开局
  send(host, { t: 'ww_start' });
  const phase = await wait(host, m => m.t === 'ww_phase' && m.phase !== 'lobby', 6000);
  ok(!!phase, '满员后可开局进入游戏态（' + (phase && phase.phase) + '）');

  // 4. 满员后再点应被拒
  const before = host.msgs.length;
  send(host, { t: 'room_fill_bots' });
  await sleep(600);
  const err = host.msgs.slice(before).find(m => m.t === 'err' && /已满/.test(m.msg));
  ok(!!err, '满员后拒绝继续加 AI：' + (err ? err.msg : '无提示'));

  srv.kill();
  host.ws.close();
  console.log('\n========== ' + pass + ' 通过 / ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
