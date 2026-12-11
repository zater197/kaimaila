/* 本机权威持久化专项：钱包桶、礼物幂等订单和重启读取均只落 server/data 快照。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

process.env.KM_CLOUD = '0';
const DATA = path.join(require('os').tmpdir(), 'kaimaila-persistence-' + process.pid + '.json');
const BACKUP_DIR = path.join(require('os').tmpdir(), 'kaimaila-persistence-backups-' + process.pid);
const SECURITY_LOG = path.join(require('os').tmpdir(), 'kaimaila-persistence-security-' + process.pid + '.jsonl');
const ALERT_LOG = path.join(require('os').tmpdir(), 'kaimaila-persistence-alerts-' + process.pid + '.jsonl');
process.env.KM_DATA_FILE = DATA;
process.env.KM_BACKUP_DIR = BACKUP_DIR;
process.env.KM_BACKUP_INTERVAL_MS = '0';
process.env.KM_SECURITY_LOG = SECURITY_LOG;
process.env.KM_ALERT_LOG = ALERT_LOG;
try { fs.rmSync(DATA, { force: true }); } catch (_) {}
try { fs.rmSync(BACKUP_DIR, { recursive: true, force: true }); } catch (_) {}
try { fs.rmSync(SECURITY_LOG, { force: true }); } catch (_) {}
try { fs.rmSync(ALERT_LOG, { force: true }); } catch (_) {}

const store = require('./store');
const persistence = require('./persistence');
const Gift = require('./gift');
const GiftOrderIdentity = require('./gift_order_idempotency');
let pass = 0;
function ok(v, name) { assert.ok(v, name); pass++; console.log('  ✓ ' + name); }

(async () => {
  console.log('==== 本机服务端权威持久化 ====');
  const uid = 'u_persist';
  const w = Gift.walletOf(uid);
  w.diamonds = 4321; w.expirable = 77; w.expireAt = Date.now() + 60000;
  persistence.upsertWallet(uid, w);
  persistence.insertOrder('u_persist|order_1', uid, 'tea', 5, 1, 'friend');
  persistence.appendWalletLedger({ uid, bucket: 'wallet', delta: -5,
    reference: 'gift:u_persist|order_1:debit', kind: 'gift_debit',
    counterpartUid: 'friend', meta: { giftId: 'tea', count: 1 } });
  persistence.appendWalletLedger({ uid, bucket: 'wallet', delta: -5,
    reference: 'gift:u_persist|order_1:debit', kind: 'gift_debit' });
  await store.save();
  ok(fs.existsSync(DATA), '状态写入本机快照');
  const raw = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  ok(raw.platform && raw.platform.walletBuckets[uid].diamonds === 4321,
    '钱包永久钻石由服务端快照保存');
  ok(raw.platform.walletBuckets[uid].expirable === 77,
    '限时钻石桶由服务端快照保存');
  ok(raw.platform.orders['u_persist|order_1'].cost === 5,
    '礼物订单幂等键由服务端快照保存');
  ok(raw.platform.walletLedger.length === 1 && raw.platform.walletLedger[0].delta === -5,
    '钱包流水与礼物订单一并保存');
  ok(persistence.listWalletLedger({ uid, limit: 10 }).length === 1,
    '相同业务引用重放不会重复追加流水');
  ok(fs.readdirSync(BACKUP_DIR).some(x => x.endsWith('.bak')), '权威快照自动生成轮转备份');
  const keys = await persistence.loadOrderKeys();
  ok(keys.some(x => x.key === 'u_persist|order_1'), '重启前可恢复订单幂等键');

  ok(GiftOrderIdentity.matches({ sender_user_id: 'a', receiver_user_id: null,
    gift_id: 'tea', gift_count: 2, room_id: null },
  { senderUid: 'a', receiverUid: '', giftId: 'tea', count: 2, roomId: '' }),
  '订单身份校验兼容 PostgreSQL 字段');
  ok(!GiftOrderIdentity.matches({ uid: 'a', to_uid: 'b', gift_id: 'tea', cnt: 1, room_id: 'r1' },
    { senderUid: 'a', receiverUid: 'b', giftId: 'cookie', count: 1, roomId: 'r1' }),
  '礼物内容改变时订单身份校验失败');

  const retentionState = store.state.platform;
  retentionState.orders = {};
  for (let i = 0; i < 5000; i++) {
    const key = 'history-order-' + i;
    retentionState.orders[key] = { order_id: key, uid: 'history-user', gift_id: 'tea',
      cost: 5, cnt: 1, to_uid: '', room_id: '', created_at: i + 1 };
  }
  retentionState.walletLedger = Array.from({ length: 20000 }, (_, i) => ({
    ledgerId: 'history-ledger-' + i, uid: 'history-user', bucket: 'wallet', delta: -1,
    reference: 'history-ref-' + i, kind: 'historical', at: i + 1,
  }));
  const append = persistence.appendWalletLedger({ uid: 'retention-user', bucket: 'wallet',
    delta: -1, reference: 'retention:append', kind: 'retention_test' });
  ok(append.ok && store.state.platform.walletLedger.length === 20001
      && store.state.platform.walletLedger[0].reference === 'history-ref-0',
  '账本超过两万条仍完整保留历史分录');

  const retentionWallet = Gift.walletOf('retention-user');
  retentionWallet.diamonds = 100;
  retentionWallet.expirable = 0;
  retentionWallet.expireAt = 0;
  persistence.upsertWallet('retention-user', retentionWallet);
  const giftInput = { senderUid: 'retention-user', clientOrderId: 'retention_order_1',
    giftId: 'tea', count: 1, unitPrice: 5, cost: 5, free: false,
    receiverIncomeDiamonds: 0, roomId: '', eventRef: 'gift:retention-user|retention_order_1',
    eventPayload: { giftId: 'tea', count: 1 }, at: Date.now() };
  const giftCommit = persistence.atomicGift(giftInput);
  ok(giftCommit.ok && Object.keys(store.state.platform.orders).length === 5001
      && !!store.state.platform.orders['history-order-0']
      && store.state.platform.walletLedger.length === 20002
      && store.state.platform.walletLedger[0].reference === 'history-ref-0',
  '原子送礼不会裁掉旧订单或旧流水');
  Gift.syncWalletBalance('retention-user', giftCommit.wallet);
  const conflictingGift = persistence.atomicGift({ ...giftInput, giftId: 'cookie', unitPrice: 1, cost: 1 });
  ok(!conflictingGift.ok && conflictingGift.code === 'IDEMPOTENCY_KEY_REUSED'
      && store.state.platform.walletBuckets['retention-user'].diamonds === 95,
  '订单号冲突不重复扣款');
  const localPurchase = Gift.localWalletAction('retention-user', 1, 'retention_test',
    'retention_action_001', 'v1', () => ({}), { spendExpirable: false });
  ok(localPurchase.ok && store.state.platform.walletLedger.length === 20003
      && store.state.platform.walletLedger[0].reference === 'history-ref-0',
  '本机购买流水超过两万条也不裁剪');
  persistence.insertOrder('history-extra-order', 'history-user', 'tea', 5, 1, '');
  ok(Object.keys(store.state.platform.orders).length === 5002
      && !!store.state.platform.orders['history-order-0'],
  '通用礼物订单索引不会删除最早订单');
  await store.save();

  // 模拟进程重启：主快照损坏时，必须从最近有效备份恢复服务端资产，而不是回到空账本。
  fs.writeFileSync(DATA, '{ broken snapshot', 'utf8');
  const probe = spawnSync(process.execPath, ['-e', `
    const s = require(${JSON.stringify(path.join(__dirname, 'store.js'))});
    const w = (s.state.platform.walletBuckets || {})[${JSON.stringify(uid)}] || {};
    if (Number(w.diamonds) !== 4321 || Number(w.expirable) !== 77) process.exit(2);
    console.log('RECOVERED', w.diamonds, w.expirable);
  `], {
    env: { ...process.env, KM_DATA_FILE: DATA, KM_BACKUP_DIR: BACKUP_DIR, KM_BACKUP_INTERVAL_MS: '0', KM_SECURITY_LOG: SECURITY_LOG, KM_ALERT_LOG: ALERT_LOG, KM_CLOUD: '0' },
    encoding: 'utf8',
  });
  ok(probe.status === 0 && /RECOVERED\s+4321\s+77/.test(probe.stdout), '主快照损坏时从最近备份恢复钱包');
  ok(JSON.parse(fs.readFileSync(DATA, 'utf8')).platform.walletBuckets[uid].diamonds === 4321,
    '恢复后立即修复主快照');
  const alertText = fs.readFileSync(ALERT_LOG, 'utf8');
  ok(alertText.includes('snapshot_recovered'), '快照恢复写入安全告警审计');
  console.log(`\n结果: ${pass} 项检查通过`);
  try { fs.rmSync(DATA, { force: true }); } catch (_) {}
  try { fs.rmSync(BACKUP_DIR, { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(SECURITY_LOG, { force: true }); } catch (_) {}
  try { fs.rmSync(ALERT_LOG, { force: true }); } catch (_) {}
  process.exit(0);
})().catch(e => { console.error(e); try { fs.rmSync(DATA, { force: true }); } catch (_) {} try { fs.rmSync(BACKUP_DIR, { recursive: true, force: true }); } catch (_) {} try { fs.rmSync(SECURITY_LOG, { force: true }); } catch (_) {} try { fs.rmSync(ALERT_LOG, { force: true }); } catch (_) {} process.exit(1); });
