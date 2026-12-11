'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = path.join(os.tmpdir(), 'kaimaila-test-recharge-' + process.pid);
fs.mkdirSync(testDir, { recursive: true });
process.env.KM_CLOUD = '0';
process.env.KM_PAYMENT_SECRET = 'recharge_test_secret';
process.env.KM_PAYMENT_PROVIDER = 'test-gateway';
process.env.KM_DATA_FILE = path.join(testDir, 'store.json');
process.env.KM_BACKUP_DIR = path.join(testDir, 'backups');
process.env.KM_SECURITY_LOG = path.join(testDir, 'security.jsonl');
process.env.KM_ALERT_LOG = path.join(testDir, 'alerts.jsonl');
process.env.KM_ALERT_DELIVERY_FILE = path.join(testDir, 'alert-deliveries.json');
process.env.KM_ALERT_WEBHOOK_URL = '';
process.env.KM_ALERT_WEBHOOK_SECRET = '';
process.on('exit', () => fs.rmSync(testDir, { recursive: true, force: true }));

const assert = require('assert');
const Recharge = require('./recharge');
const P = require('./payment_core');
const Gift = require('./gift');

let pass = 0;
function ok(condition, name) { assert.ok(condition, name); pass++; console.log('  ✓ ' + name); }

console.log('==== 充值业务单测 ====');
ok(Recharge.catalog().length === 3, '服务端商品目录可读');
const handleRecharge = Recharge.makeHandler();
let guestReply = null;
const guestWs = { send: raw => { guestReply = JSON.parse(raw); } };
ok(handleRecharge(guestWs, { id: 'u_guest_recharge' }, { t: 'recharge_create',
  productId: 'diamonds_60', clientOrderId: 'guest_recharge_001' })
  && guestReply.code === 'LOGIN_REQUIRED', '游客不能创建充值订单');
guestReply = null;
ok(handleRecharge(guestWs, { id: 'u_guest_recharge' }, { t: 'recharge_status', orderId: 'p_unknown' })
  && guestReply.code === 'LOGIN_REQUIRED', '游客不能查询充值订单');
const clientOrderId = 'client_recharge_001';
const made = Recharge.create('u_recharge_001', 'diamonds_60', clientOrderId);
ok(made.order.status === P.STATUS.PENDING && made.order.priceFen === 600, '创建订单只进入待支付');
const duplicate = Recharge.create('u_recharge_001', 'diamonds_60', clientOrderId);
ok(duplicate.duplicate === true && duplicate.order.orderId === made.order.orderId, '创建订单幂等');
const before = Gift.view('u_recharge_001').diamonds;
const raw = JSON.stringify({ orderId: made.order.orderId, productId: 'diamonds_60',
  amountFen: 600, currency: 'CNY', provider: 'test-gateway',
  providerTradeId: 'trade_001', providerEventId: 'event_001' });
const timestamp = Date.now();
const signature = P.signEvent(raw, process.env.KM_PAYMENT_SECRET, timestamp);
const paid = Recharge.handleCallback(raw, { 'x-km-timestamp': String(timestamp), 'x-km-signature': signature });
ok(paid.ok === true && paid.credited === true && Gift.view('u_recharge_001').diamonds === before + 60,
  '验签回调后才增加永久钻石');
const replay = Recharge.handleCallback(raw, { 'x-km-timestamp': String(timestamp), 'x-km-signature': signature });
ok(replay.ok === true && replay.duplicate === true && Gift.view('u_recharge_001').diamonds === before + 60,
  '支付回调重放不会二次入账');
const bad = Recharge.handleCallback(raw, { 'x-km-timestamp': String(timestamp), 'x-km-signature': 'bad' });
ok(bad.ok === false && bad.code === 'INVALID_SIGNATURE', '错误签名被拒');

// 模拟进程在“订单已标记 PAID、钱包尚未入账”窗口退出；同一回调重试必须补账，且只补一次。
const recover = Recharge.create('u_recharge_recover', 'diamonds_60', 'client_recharge_recover');
recover.order.status = P.STATUS.PAID;
recover.order.provider = 'test-gateway';
recover.order.providerEventId = 'event_recover';
const recoverBefore = Gift.view('u_recharge_recover').diamonds;
const rawRecover = JSON.stringify({ orderId: recover.order.orderId, productId: 'diamonds_60',
  amountFen: 600, currency: 'CNY', provider: 'test-gateway',
  providerTradeId: 'trade_recover', providerEventId: 'event_recover' });
const recoverTs = Date.now();
const recoverSig = P.signEvent(rawRecover, process.env.KM_PAYMENT_SECRET, recoverTs);
const repaired = Recharge.handleCallback(rawRecover, {
  'x-km-timestamp': String(recoverTs), 'x-km-signature': recoverSig,
});
ok(repaired.ok === true && repaired.credited === true
  && Gift.view('u_recharge_recover').diamonds === recoverBefore + 60,
  'PAID 未入账订单可由回调重试恢复');
const repairedAgain = Recharge.handleCallback(rawRecover, {
  'x-km-timestamp': String(recoverTs), 'x-km-signature': recoverSig,
});
ok(repairedAgain.ok === true && repairedAgain.duplicate === true
  && Gift.view('u_recharge_recover').diamonds === recoverBefore + 60,
  '恢复回调再次重放不会二次入账');

// 供应商事件号不能串到另一笔订单，即使第二个请求本身带有正确签名。
const conflict = Recharge.create('u_recharge_conflict', 'diamonds_60', 'client_recharge_conflict');
const rawConflict = JSON.stringify({ orderId: conflict.order.orderId, productId: 'diamonds_60',
  amountFen: 600, currency: 'CNY', provider: 'test-gateway',
  providerTradeId: 'trade_conflict', providerEventId: 'event_001' });
const conflictTs = Date.now();
const conflictSig = P.signEvent(rawConflict, process.env.KM_PAYMENT_SECRET, conflictTs);
const rejectedConflict = Recharge.handleCallback(rawConflict, {
  'x-km-timestamp': String(conflictTs), 'x-km-signature': conflictSig,
});
ok(rejectedConflict.ok === false && rejectedConflict.code === 'PROVIDER_EVENT_REUSED',
  '供应商事件号跨订单复用被拒');
console.log(`\n结果: ${pass}/11`);
