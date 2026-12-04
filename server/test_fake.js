/*
 * 假人玩家脚本：node test_fake.js <roomId> <mode:1v1|2v2>
 * 行为：进房 → 等开局 → 持续上报盘面 → 定时攻击（触发对方危险闪烁）→ 25 秒后认输。
 * 2v2 时同队假人轮流死，验证整队判负。
 */
'use strict';
const WebSocket = require('ws');
const URL = 'ws://127.0.0.1:3000';
const roomId = process.argv[2] || '';
const mode = process.argv[3] || '1v1';

function fake(name, roomId, dieAt) {
  const ws = new WebSocket(URL);
  let started = false;
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', name })));
  ws.on('message', d => {
    const m = JSON.parse(d.toString());
    if (m.t === 'hello_ok') ws.send(JSON.stringify({ t: 'room_join', roomId }));
    if (m.t === 'room_joined') console.log(name, 'IN ROOM', roomId);
    if (m.t === 'tr_started') {
      started = true;
      const me = m.players.find(p => p.name === name);
      console.log(name, 'STARTED mode=' + m.mode, 'team=' + (me && me.team), 'color=' + (me && me.color));
      // 持续上报盘面（底部 8 行随机堆叠）
      const timer = setInterval(() => {
        if (!started) return;
        let s = '';
        for (let y = 0; y < 20; y++)
          for (let x = 0; x < 10; x++)
            s += (y >= 12 && Math.random() < 0.65) ? String(1 + Math.floor(Math.random() * 7)) : '0';
        ws.send(JSON.stringify({ t: 'tr_board', rows: s }));
      }, 500);
      // 攻击节奏：6s、10s 各攻 4 行（4→4），14s 攻 2 行
      [[6000, 4], [10000, 4], [14000, 2]].forEach(([t, n]) =>
        setTimeout(() => { console.log(name, 'ATTACK', n); ws.send(JSON.stringify({ t: 'tr_attack', lines: n })); }, t));
      // 按各自计划退场
      setTimeout(() => {
        clearInterval(timer);
        console.log(name, 'DIE');
        ws.send(JSON.stringify({ t: 'tr_die' }));
      }, dieAt);
    }
    if (m.t === 'tr_gameover') {
      console.log(name, 'GAMEOVER winners=', JSON.stringify(m.winners), 'team=', m.winnerTeam);
      setTimeout(() => process.exit(0), 1500);
    }
  });
  ws.on('error', e => { console.log(name, 'ERR', e.message); process.exit(1); });
  setTimeout(() => { console.log(name, 'TIMEOUT_EXIT'); process.exit(0); }, 120000);
}

if (mode === '1v1') {
  fake('假人小助手', roomId, 25000);
} else if (mode === 'solo') {
  // 配合真机可操作性测试：不急着攻击，15s 时攻 4 行触发危险闪烁，45s 认输
  const ws = new WebSocket(URL);
  let started = false;
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', name: '假人小助手' })));
  ws.on('message', d => {
    const m = JSON.parse(d.toString());
    if (m.t === 'hello_ok') ws.send(JSON.stringify({ t: 'room_join', roomId }));
    if (m.t === 'room_joined') console.log('FAKE IN ROOM', roomId);
    if (m.t === 'tr_started') {
      started = true;
      console.log('FAKE STARTED mode=' + m.mode);
      const timer = setInterval(() => {
        if (!started) return;
        let s = '';
        for (let y = 0; y < 20; y++)
          for (let x = 0; x < 10; x++)
            s += (y >= 13 && Math.random() < 0.6) ? String(1 + Math.floor(Math.random() * 7)) : '0';
        ws.send(JSON.stringify({ t: 'tr_board', rows: s }));
      }, 500);
      setTimeout(() => { console.log('FAKE ATTACK 4'); ws.send(JSON.stringify({ t: 'tr_attack', lines: 4 })); }, 15000);
      setTimeout(() => { clearInterval(timer); console.log('FAKE DIE'); ws.send(JSON.stringify({ t: 'tr_die' })); }, 45000);
    }
    if (m.t === 'tr_gameover') { console.log('GAMEOVER', JSON.stringify(m.winners)); setTimeout(() => process.exit(0), 1500); }
  });
  ws.on('error', e => { console.log('ERR', e.message); process.exit(1); });
  setTimeout(() => process.exit(0), 120000);
} else {
  // 2v2：3 个假人补位。按进房顺序：手机+假甲 队0，假乙+假丙 队1。
  // 错峰退场：假甲15s死（队友）→ 假乙25s死 → 假丙40s死 → 队1全灭，手机队获胜。
  fake('假甲', roomId, 15000);
  setTimeout(() => fake('假乙', roomId, 25000), 300);
  setTimeout(() => fake('假丙', roomId, 40000), 600);
}
