/*
 * 验证「朋友加入后能否安全进入游戏流程」：两个真实客户端连本机服务端，
 * 房主建房 -> 朋友加入 -> 两人上麦 -> 服务端拒绝人数不足的狼人杀开局。
 * 只读验证协议，不开真实扣费/送礼。
 */
'use strict';
const WebSocket = require('ws');
const URL = process.env.WS_URL || 'ws://127.0.0.1:3000';
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL, { rejectUnauthorized: false });
    const c = { name, ws, msgs: [], id: null, waiters: [], timer: setTimeout(() => reject(new Error('connect timeout')), 10000) };
    ws.on('message', d => {
      let m; try { m = JSON.parse(d.toString()); } catch (e) { return; }
      c.msgs.push(m);
      if (m.t === 'welcome') c.id = m.id;
      c.waiters = c.waiters.filter(w => !w(m));
    });
    ws.on('error', e => { clearTimeout(c.timer); reject(e); });
    ws.on('open', () => { clearTimeout(c.timer); resolve(c); });
  });
}
const send = (c, o) => c.ws.send(JSON.stringify(o));
const wait = (c, pred, ms = 6000) => new Promise(resolve => {
  const hit = c.msgs.find(pred);
  if (hit) return resolve(hit);
  const w = m => { if (pred(m)) { c.waiters = c.waiters.filter(x => x !== w); resolve(m); } };
  c.waiters.push(w);
  setTimeout(() => { c.waiters = c.waiters.filter(x => x !== w); resolve(null); }, ms);
});

(async () => {
  console.log('=== 朋友加入 · 双客户端联机验证 ===');
  console.log('服务器:', URL);
  const host = await client('房主A');
  send(host, { t: 'hello', name: '房主A' });
  const hw = await wait(host, m => m.t === 'welcome');
  ok(!!hw, '房主连接成功 ID=' + (hw && hw.id));

  send(host, { t: 'room_create', name: '联机验收房', gameType: 'ww' });
  const joined = await wait(host, m => m.t === 'room_joined');
  ok(!!joined, '房主建房成功');
  const roomId = joined && joined.room && joined.room.id;
  ok(!!roomId, '房间号 ' + roomId);

  const friend = await client('朋友B');
  send(friend, { t: 'hello', name: '朋友B' });
  await wait(friend, m => m.t === 'welcome');
  send(friend, { t: 'room_join', roomId: roomId });
  const fJoin = await wait(friend, m => m.t === 'room_joined');
  ok(!!fJoin, '朋友加入同一房间成功');

  await sleep(500);
  const seatsAfterJoin = host.msgs.filter(m => m.t === 'room_seats').pop();
  ok(!!seatsAfterJoin, '房主收到座位快照更新');

  send(host, { t: 'room_take_seat', seat: 1 });
  send(friend, { t: 'room_take_seat', seat: 2 });
  await sleep(1200);
  const seatsTaken = host.msgs.filter(m => m.t === 'room_seats').pop();
  const filled = seatsTaken && seatsTaken.seats ? seatsTaken.seats.filter(Boolean).length : 0;
  ok(filled >= 2, '两人上麦成功（座位占用 ' + filled + '）');

  send(host, { t: 'ww_ready' });
  send(friend, { t: 'ww_ready' });
  await sleep(600);
  send(host, { t: 'ww_start' });
  const rejected = await wait(host, m => m.t === 'err' && /人|人数|6/.test(m.msg || ''), 3000);
  ok(!!rejected, '人数不足时服务端拒绝狼人杀开局（' + (rejected && rejected.msg) + '）');
  await sleep(300);
  ok(!host.msgs.some(m => m.t === 'ww_phase' && m.phase !== 'lobby'), '人数不足不会进入对局阶段');

  host.ws.close(); friend.ws.close();
  console.log('\n========== ' + pass + ' 通过 / ' + fail + ' 失败 ==========');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERROR:', e.message); process.exit(2); });
