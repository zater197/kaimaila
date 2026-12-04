/**
 * 僵尸假人：加入房间后永生（不发 tr_die），周期性送对方 1 行垃圾。
 * 用法：node zombie.js <roomId> [秒数=180] [间隔毫秒=2500]
 * 用途：给真机测试制造可瞄准的垃圾行（每行一个洞），触发消行动画。
 */
const WebSocket = require('ws');
const roomId = process.argv[2] || '';
const duration = (process.argv[3] || 180) * 1000;
const interval = +(process.argv[4] || 2500);
const name = '僵尸假人';
const url = 'ws://127.0.0.1:3000';

const ws = new WebSocket(url);
let started = false;

ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', name })));
ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.t === 'hello_ok') ws.send(JSON.stringify({ t: 'room_join', roomId }));
  if (m.t === 'room_joined') console.log('ZOMBIE IN ROOM', roomId);
  if (m.t === 'tr_started') {
    started = true;
    console.log('ZOMBIE STARTED mode=' + m.mode);
    const loop = setInterval(() => {
      if (!started) return;
      try { ws.send(JSON.stringify({ t: 'tr_attack', target: null, lines: 1 })); }
      catch (e) { clearInterval(loop); }
    }, interval);
    setTimeout(() => { clearInterval(loop); console.log('ZOMBIE STOP ATTACK'); }, duration - 5000);
  }
  if (m.t === 'tr_gameover') { started = false; console.log('ZOMBIE GAMEOVER'); }
});
ws.on('error', (e) => console.log('ZOMBIE ERR', e.message));
setTimeout(() => { try { ws.close(); } catch (e) {} process.exit(0); }, duration);
