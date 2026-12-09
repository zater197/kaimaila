/* 迁移回放：按时间顺序重放分录，发现负余额和最终余额偏差。 */
'use strict';

const assert = require('assert');
const { exportLedger } = require('./ledger_export');
const { replay } = require('./ledger_replay');

function makeStore(balance = 10020) {
  return { state: { platform: {
    walletBuckets: { u1: { diamonds: balance, expirable: 0 } },
    walletLedger: [
      { ledgerId: 'e2', uid: 'u1', bucket: 'wallet', delta: -10, reference: 'gift:2', at: 200 },
      { ledgerId: 'e1', uid: 'u1', bucket: 'diamonds', delta: 30, reference: 'recharge:1', at: 100 },
    ],
    rechargeOrders: {}, orders: {},
  } } };
}

let pass = 0;
function ok(value, message) { assert.ok(value, message); pass += 1; console.log('  ✓ ' + message); }

console.log('==== 账本离线回放 ===');
const good = replay(exportLedger(makeStore()));
ok(good.ok, '正常分录按时间顺序可回放');
ok(good.summary.entryCount === 2 && good.rows[0].difference === 0, '回放余额与快照余额一致');
ok(good.rows[0].openingAvailable === 10000, '导出明确给出可审计的开户基线');
ok(!good.migrationReady && good.unverifiedOpening.includes('u1'), '倒推基线明确标记为未审批');

const brokenSnapshot = exportLedger(makeStore(9999));
brokenSnapshot.openingBalances[0].available = 10000;
brokenSnapshot.openingBalances[0].source = 'approved';
const broken = replay(brokenSnapshot);
ok(!broken.ok && broken.warnings.some(x => x.type === 'replay_balance_mismatch'), '快照与分录不一致会阻断回放');

const negativeSnapshot = exportLedger({ state: { platform: {
  walletBuckets: { u2: { diamonds: 5, expirable: 0 } }, walletLedger: [
    { ledgerId: 'e3', uid: 'u2', bucket: 'wallet', delta: -10, reference: 'gift:3', at: 1 },
  ], rechargeOrders: {}, orders: {},
} } });
negativeSnapshot.openingBalances[0].available = 5;
negativeSnapshot.openingBalances[0].source = 'approved';
const negative = replay(negativeSnapshot);
ok(!negative.ok && negative.warnings.some(x => x.type === 'negative_replay_balance'), '回放过程中出现负余额会被发现');
console.log(`\n结果: ${pass}/6`);
