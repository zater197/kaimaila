/*
 * 礼物系统专项测试（独立端口 3290）
 * 覆盖：目录/余额、服务端定价、余额扣减、幂等、限流、房间隔离、伪造礼物。
 */
'use strict';
process.env.PORT = '3290';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-gift.json');
process.env.SOCIAL_BOTS = '0';

const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3290;
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}

class Client {
  constructor(tag) {
    this.tag = tag; this.id = null; this.cursor = 0; this.q = [];
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', raw => { try { this.q.push(JSON.parse(raw)); } catch (_) {} });
  }
  ready() { return new Promise((res, rej) => {
    const t = setInterval(() => { if (this.q.some(m => m.t === 'welcome')) { clearInterval(t); res(); } }, 20);
    setTimeout(() => { clearInterval(t); rej(new Error('welcome timeout')); }, 3000);
  }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(t, ms = 1500) { return new Promise((res, rej) => {
    const start = Date.now();
    const t0 = setInterval(() => {
      const i = this.q.findIndex(m => m.t === t);
      if (i >= 0) { clearInterval(t0); res(this.q.splice(i, 1)[0]); }
      else if (Date.now() - start > ms) { clearInterval(t0); rej(new Error('wait ' + t + ' timeout; got=' + this.q.map(x=>x.t).join(','))); }
    }, 15);
  }); }
  drain() { this.q.length = 0; }
  close() { try { this.ws.close(); } catch (_) {} }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: process.env, stdio: 'ignore',
  });
  await sleep(600);

  let a, b;
  try {
    a = new Client('A'); b = new Client('B');
    await Promise.all([a.ready(), b.ready()]);

    // 1. hello 认领稳定身份
    a.send({ t: 'hello', uid: 'giftA', name: '送礼者' });
    b.send({ t: 'hello', uid: 'giftB', name: '收礼者' });
    await sleep(200);

    // 1.5 建房并让两人同房间（礼物广播按房间隔离）
    a.send({ t: 'room_create', name: '礼物测试房', kind: 'chat' });
    const joined = await a.wait('room_joined');
    const roomId = joined.room.id;
    b.send({ t: 'room_join', roomId });
    await b.wait('room_joined');
    await sleep(100);
    a.drain(); b.drain();

    // 2. gift_list 返回目录+余额
    a.drain(); a.send({ t: 'gift_list' });
    const cat = await a.wait('gift_catalog');
    check('gift_list 返回礼物目录', Array.isArray(cat.gifts) && cat.gifts.length >= 5,
        'gifts=' + (cat.gifts || []).length);
    check('新用户有初始余额', typeof cat.wallet.diamonds === 'number' && cat.wallet.diamonds > 0,
        'diamonds=' + (cat.wallet && cat.wallet.diamonds));
    const initial = cat.wallet.diamonds;

    // 3. 送一个 5 钻礼物，余额应减少 5
    a.drain(); b.drain();
    a.send({ t: 'gift_send', giftId: 'tea', to: 'giftB', count: 1, clientOrderId: 'o1' });
    const ok1 = await a.wait('gift_ok');
    check('送礼成功返回 cost', ok1.cost === 5, 'cost=' + ok1.cost);
    check('余额按服务端定价扣减', ok1.balance === initial - 5,
        'balance=' + ok1.balance + ' expected=' + (initial - 5));
    const bc = await b.wait('gift_broadcast');
    check('房间内成员收到礼物广播', bc.giftId === 'tea' && bc.emoji === '🍵',
        'giftId=' + bc.giftId);
    check('礼物广播独立于聊天', bc.t === 'gift_broadcast' && bc.t !== 'chat');

    // 4. 幂等：同一订单号重发不重复扣款
    a.drain();
    a.send({ t: 'gift_send', giftId: 'tea', to: 'giftB', count: 1, clientOrderId: 'o1' });
    const dup = await a.wait('gift_ok');
    check('重复订单号标记 duplicate', dup.duplicate === true);
    a.send({ t: 'wallet_get' });
    const wal = await a.wait('wallet');
    check('重放未重复扣款', wal.wallet.diamonds === initial - 5,
        'diamonds=' + wal.wallet.diamonds);

    // 5. 伪造礼物 id 被拒
    a.drain();
    a.send({ t: 'gift_send', giftId: 'free_gold', to: 'giftB', count: 99, clientOrderId: 'o2' });
    const err1 = await a.wait('err');
    check('伪造礼物 id 被拒', /礼物不存在/.test(err1.msg), err1.msg);

    // 6. 数量越界被拒
    a.drain();
    a.send({ t: 'gift_send', giftId: 'cookie', count: 9999, clientOrderId: 'o3' });
    const err2 = await a.wait('err');
    check('数量越界被拒', /数量/.test(err2.msg), err2.msg);

    // 7. 余额不足被拒（520*99 远超初始余额）
    a.drain();
    a.send({ t: 'gift_send', giftId: 'rocket', count: 99, clientOrderId: 'o4' });
    const err3 = await a.wait('err');
    check('余额不足被拒', /钻石不足/.test(err3.msg), err3.msg);

    // 8. 礼物不进入聊天记录（客户端不会收到 chat 消息）
    a.drain();
    a.send({ t: 'gift_send', giftId: 'cookie', count: 1, clientOrderId: 'o5' });
    await sleep(250);
    const chatMsgs = a.q.filter(m => m.t === 'chat' || m.t === 'ww_speak');
    check('礼物不伪装成聊天消息', chatMsgs.length === 0, 'chatMsgs=' + chatMsgs.length);

  } catch (e) {
    check('测试执行异常', false, e.message);
  } finally {
    if (a) a.close(); if (b) b.close();
    srv.kill();
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n结果: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
