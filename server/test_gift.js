/*
 * 礼物系统专项测试（独立端口 3290）
 * 覆盖：目录/余额、服务端定价、余额扣减、幂等、限流、房间隔离、伪造礼物。
 */
'use strict';
// 测试状态隔离在系统临时目录，避免碰项目/正式快照并避免留下旧锁文件。
const path = require('path');
const fs = require('fs');
const os = require('os');
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kaimaila-gift-'));
process.env.KM_DATA_FILE = path.join(TEST_DATA_DIR, 'store.json');
process.env.KM_BACKUP_DIR = path.join(TEST_DATA_DIR, 'backups');
process.env.SOCIAL_BOTS = '0';

const WebSocket = require('ws');
const { spawn } = require('child_process');
const net = require('net');

let PORT = Number(process.env.KM_TEST_PORT || 0);
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}

class Client {
  constructor(tag) {
    this.tag = tag; this.id = null; this.cursor = 0; this.q = [];
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', raw => { try {
      const m = JSON.parse(raw);
      if (m.t === 'hello_ok') this.id = m.id || m.uid || this.id;
      this.q.push(m);
    } catch (_) {} });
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
async function freePort() {
  if (PORT > 0) return PORT;
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && address.port;
      probe.close(err => err ? reject(err) : resolve(port));
    });
  });
}
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (response.ok) return true;
    } catch (_) {}
    await sleep(100);
  }
  return false;
}

(async () => {
  PORT = await freePort();
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore',
  });

  let a, b;
  try {
    if (!await waitHealth()) throw new Error('礼物测试服务器启动失败');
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
    a.send({ t: 'gift_send', giftId: 'tea', to: b.id, count: 1, clientOrderId: 'o1' });
    const ok1 = await a.wait('gift_ok');
    check('送礼成功返回 cost', ok1.cost === 5, 'cost=' + ok1.cost);
    check('余额按服务端定价扣减', ok1.balance === initial - 5,
        'balance=' + ok1.balance + ' expected=' + (initial - 5));
    const bc = await b.wait('gift_broadcast');
    check('房间内成员收到礼物广播', bc.giftId === 'tea' && bc.emoji === '🍵',
        'giftId=' + bc.giftId);
    check('礼物广播独立于聊天', bc.t === 'gift_broadcast' && bc.t !== 'chat');
    check('礼物广播只下发公开开麦号', !!bc.fromPublicId && !!bc.toPublicId
        && !Object.prototype.hasOwnProperty.call(bc, 'from')
        && !Object.prototype.hasOwnProperty.call(bc, 'to'), JSON.stringify(bc));

    // 3.5 收礼分成：5钻礼物按50%向下取整，收礼人获得2枚可消费永久钻
    b.send({ t: 'wallet_get' });
    const receiverWallet = await b.wait('wallet');
    check('收礼人获得礼物价值50%的钻石', receiverWallet.wallet.diamonds === 10002
        && receiverWallet.wallet.giftIncomeDiamonds === 2,
        'wallet=' + JSON.stringify(receiverWallet.wallet));
    const committed = JSON.parse(fs.readFileSync(process.env.KM_DATA_FILE, 'utf8')).platform;
    const debitEntry = committed.walletLedger.find(row => row.uid === 'giftA'
      && row.reference === 'gift:giftA|o1:debit');
    const incomeEntry = committed.walletLedger.find(row => row.uid === 'giftB'
      && row.reference === 'gift:giftA|o1:income:giftB');
    check('本机模式将扣款、收礼入账、流水和订单同快照提交',
      !!debitEntry && !!incomeEntry && !!committed.orders['giftA|o1']
        && !!committed.eventOutbox['gift:giftA|o1'],
      `debit=${!!debitEntry}, income=${!!incomeEntry}, order=${!!committed.orders['giftA|o1']}`);

    // 3.6 目标校验必须先于扣款：失效开麦号不能产生扣款或订单幂等占用
    a.drain();
    a.send({ t: 'gift_send', giftId: 'tea', toPublicId: '999999999', count: 1, clientOrderId: 'invalid-target' });
    const badTarget = await a.wait('err');
    check('失效收礼目标在扣款前被拒', badTarget.code === 'user_not_found', JSON.stringify(badTarget));
    a.send({ t: 'wallet_get' });
    const afterBadTarget = await a.wait('wallet');
    check('失效收礼目标不会扣除钻石', afterBadTarget.wallet.diamonds === initial - 5,
        'diamonds=' + afterBadTarget.wallet.diamonds);

    // 3.7 自送礼不允许借助 50%返钻套利
    a.send({ t: 'gift_send', giftId: 'tea', to: a.id, count: 1, clientOrderId: 'self-gift' });
    const selfGift = await a.wait('err');
    check('自送礼被拒绝且不会触发返钻套利', selfGift.code === 'self_gift_forbidden', JSON.stringify(selfGift));

    // 4. 幂等：同一订单号重发不重复扣款
    a.drain();
    a.send({ t: 'gift_send', giftId: 'tea', to: 'giftB', count: 1, clientOrderId: 'o1' });
    const dup = await a.wait('gift_ok');
    check('重复订单号标记 duplicate', dup.duplicate === true);
    a.send({ t: 'wallet_get' });
    const wal = await a.wait('wallet');
    check('重放未重复扣款', wal.wallet.diamonds === initial - 5,
        'diamonds=' + wal.wallet.diamonds);

    a.drain();
    a.send({ t: 'gift_send', giftId: 'cookie', to: 'giftB', count: 1, clientOrderId: 'o1' });
    const reusedOrderId = await a.wait('err');
    check('同一订单号改用不同礼物会被拒绝', reusedOrderId.code === 'IDEMPOTENCY_KEY_REUSED',
        JSON.stringify(reusedOrderId));
    a.send({ t: 'wallet_get' });
    const afterReusedOrderId = await a.wait('wallet');
    check('订单号冲突不会再次扣款', afterReusedOrderId.wallet.diamonds === initial - 5,
        'diamonds=' + afterReusedOrderId.wallet.diamonds);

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
    const childExit = new Promise(resolve => {
      if (srv.exitCode !== null) resolve();
      else {
        srv.once('exit', resolve);
        const timeout = setTimeout(resolve, 1500);
        if (timeout.unref) timeout.unref();
      }
    });
    srv.kill();
    await childExit;
    try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch (_) {}
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n结果: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
