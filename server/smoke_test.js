// 服务器自动化冒烟测试：4名模拟客户端跑通全部核心链路
// 测试方法论：事件流断言用 waitFor(条件) 而非"取下一条"，避免广播消息错位
'use strict';
const WebSocket = require('ws');
const URL = 'ws://localhost:3000';

function client(name) {
  const ws = new WebSocket(URL);
  const inbox = [];
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString())));
  // 按条件等待消息（轮询积压队列，无监听器泄漏）
  const waitFor = (pred, ms = 2000) => new Promise(resolve => {
    const start = Date.now();
    const poll = () => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return resolve(inbox.splice(i, 1)[0]);
      if (Date.now() - start > ms) return resolve(null);
      setTimeout(poll, 50);
    };
    poll();
  });
  const send = (o) => ws.send(JSON.stringify(o));
  ws.on('open', () => { send({ t: 'hello', name }); });
  return { ws, waitFor, send, name };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(cond, label) {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; console.log('  ✗ FAIL:', label); }
}

(async () => {
  const A = client('甲'), B = client('乙'), C = client('丙'), D = client('丁');
  await sleep(300);
  for (const c of [A, B, C, D]) check((await c.waitFor(m => m.t === 'hello_ok')).t === 'hello_ok', c.name + '握手');

  // 建房 + 3人进房
  A.send({ t: 'room_create', name: '测试房' });
  const joined = await A.waitFor(m => m.t === 'room_joined');
  check(joined && joined.room.count === 1, '甲建房成功');
  const roomId = joined.room.id;
  const myId = joined.members[0];
  for (const c of [B, C, D]) {
    c.send({ t: 'room_join', roomId });
    check((await c.waitFor(m => m.t === 'room_joined')).t === 'room_joined', c.name + '进房');
  }

  // 聊天广播（甲乙丙丁都能收到）
  B.send({ t: 'chat', text: '大家好' });
  for (const c of [A, C, D]) {
    const m = await c.waitFor(m => m.t === 'chat');
    check(m && m.text === '大家好' && m.from === '乙', c.name + '收到聊天');
  }

  // WebRTC 信令中转：乙 -> 甲
  B.send({ t: 'signal', to: myId, data: { sdp: 'fake-offer' } });
  const sig = await A.waitFor(m => m.t === 'signal');
  check(sig && sig.data.sdp === 'fake-offer', 'WebRTC 信令中转');

  // ===== 狼人杀（4人：1狼 1预言家 2民）=====
  A.send({ t: 'ww_start' });
  const roleOf = {};
  for (const c of [A, B, C, D]) {
    const m = await c.waitFor(m => m.t === 'ww_role');
    check(!!m && !!m.role, c.name + '拿到身份');
    roleOf[c.name] = m.role;
  }
  console.log('    发牌:', Object.entries(roleOf).map(([k, v]) => k + '=' + v).join(' '));
  // 身份分布正确性：恰好1狼1预言家2民
  const dist = Object.values(roleOf).sort().join(',');
  check(dist === 'seer,villager,villager,werewolf', '4人局身份分布正确 (' + dist + ')');
  // 狼人能看到队友名单
  const wolfName = Object.entries(roleOf).find(([, r]) => r === 'werewolf')[0];
  const wolfCli = { 甲: A, 乙: B, 丙: C, 丁: D }[wolfName];
  const mates = await wolfCli.waitFor(m => m.t === 'ww_mates');
  check(mates && Array.isArray(mates.mates), '狼人收到队友名单');

  const night = await A.waitFor(m => m.t === 'ww_phase' && m.phase === 'night');
  check(!!night, '进入夜晚');

  // 预言家查验（查验甲自己）
  const seerName = Object.entries(roleOf).find(([, r]) => r === 'seer')[0];
  const seerCli = { 甲: A, 乙: B, 丙: C, 丁: D }[seerName];
  seerCli.send({ t: 'ww_night_action', target: myId });
  const chk = await seerCli.waitFor(m => m.t === 'ww_check');
  check(chk && chk.target === '甲' && chk.isWolf === (roleOf['甲'] === 'werewolf'),
        `预言家查验返回（甲=${roleOf['甲']}，isWolf=${chk ? chk.isWolf : '?'}）`);

  // 天亮
  A.send({ t: 'ww_dawn' });
  const dawn = await A.waitFor(m => m.t === 'ww_phase' && ['dawn', 'gameover'].includes(m.phase));
  check(dawn && dawn.phase === 'dawn' && dawn.dead.length === 0, '无狼刀之夜平安天亮');
  const speech = await A.waitFor(m => m.t === 'ww_phase' && m.phase === 'speech');
  check(!!speech, '进入白天发言');

  // 投票（全员投弃票 → 平票不流放）
  A.send({ t: 'ww_begin_vote' });
  const vote = await B.waitFor(m => m.t === 'ww_phase' && m.phase === 'vote');
  check(!!vote, '进入投票');
  for (const c of [A, B, C, D]) c.send({ t: 'ww_vote', target: 'skip' });
  const tally = await A.waitFor(m => m.t === 'ww_phase' && m.phase === 'exiled');
  check(tally && tally.exiled === null, '全员弃票 → 无人流放');

  // ===== 俄罗斯方块（4人混战）=====
  A.send({ t: 'tr_start' });
  const trs = await B.waitFor(m => m.t === 'tr_started');
  check(!!trs, '俄罗斯方块开局');
  B.send({ t: 'tr_attack', lines: 2, target: myId });   // 指定攻击甲
  const gar = await A.waitFor(m => m.t === 'tr_garbage');
  check(gar && gar.lines === 2, '垃圾行转发 2 行');
  B.send({ t: 'tr_die' });
  C.send({ t: 'tr_die' });
  D.send({ t: 'tr_die' });
  const over = await A.waitFor(m => m.t === 'tr_gameover');
  check(over && over.winner === '甲' && over.rank.length === 3, '存活判定: 甲胜, 死亡排名3人');

  // 房主离开 → 房间解散
  A.send({ t: 'room_leave' });
  await sleep(400);
  const closed = await B.waitFor(m => m.t === 'room_closed');
  check(!!closed, '房主离开房间解散');

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
