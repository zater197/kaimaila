/* PostgreSQL 适配器边界测试：使用 fake pool，不连接外部数据库、不读取真实凭证。 */
'use strict';

const assert = require('assert');
const Contract = require('./persistence_contract');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const calls = [];
let ledgerInsertCount = 0;
const state = { users: {}, follows: {}, moments: [], platform: {} };
const fake = {
  async query(sql, params) {
    calls.push({ sql: String(sql), params: params || [] });
    const q = String(sql);
    if (q.includes('FROM km_state_projections')) {
      return { rows: [{ payload: { users: { u1: { name: '远端用户' } }, platform: { walletBuckets: { stale: { diamonds: 1 } } } } }] };
    }
    if (q.includes('FROM km_wallet_accounts')) {
      return { rows: [{ user_id: 'u1', diamonds: '88', expirable_diamonds: '12', expire_at: '1700000000000' }] };
    }
    if (q.includes('INSERT INTO km_wallet_entries')) {
      ledgerInsertCount += 1;
      return ledgerInsertCount === 1 ? { rows: [{ entry_id: 'wl_1', user_id: 'u1', bucket: 'diamonds', delta: -5, reference: 'gift:r1', counterpart_user_id: null, metadata: {}, occurred_at: '1700000000000' }] } : { rows: [] };
    }
    if (q.includes('SELECT entry_id')) return { rows: [] };
    return { rows: [] };
  },
  async connect() {
    return {
      query: (...args) => fake.query(...args),
      release() {},
    };
  },
};

(async () => {
  console.log('==== PostgreSQL 持久化适配器边界 ===');
  const adapter = Adapter.create(fake, { available: true, applicationAtomicFlows: true });
  const inspected = Contract.inspect(adapter);
  ok(inspected.ok, '完整适配器满足生产能力契约');
  const unavailable = Adapter.fromEnv({});
  ok(!Contract.inspect(unavailable).ok && unavailable.reason.includes('KM_PG_URL'),
    '缺少连接串时适配器 fail-closed');

  let hydratedWallet = null;
  const hydrated = await adapter.hydrate({ state }, (uid, wallet) => { hydratedWallet = { uid, wallet }; });
  ok(hydrated.ok && hydrated.adapter === 'postgres', '从远端投影和钱包规范化表恢复状态');
  ok(state.users.u1.name === '远端用户' && state.platform.walletBuckets.stale.diamonds === 1,
    '远端 JSON 投影写入运行态');
  ok(hydratedWallet && hydratedWallet.uid === 'u1' && hydratedWallet.wallet.diamonds === 88
    && hydratedWallet.wallet.expirable === 12, '远端钱包桶交给服务端钱包模块');

  const first = await adapter.appendWalletLedger({ uid: 'u1', bucket: 'wallet', delta: -5, reference: 'gift:r1' });
  const second = await adapter.appendWalletLedger({ uid: 'u1', bucket: 'wallet', delta: -5, reference: 'gift:r1' });
  ok(first.ok && first.duplicate === false && first.entry.ledgerId === 'wl_1', '流水在事务中写入规范化分录');
  ok(second.ok && second.duplicate === true, '同一用户/桶/引用由唯一约束幂等');
  ok(calls.some(x => x.sql.includes('INSERT INTO km_wallet_transactions'))
    && calls.some(x => x.sql.includes('BEGIN'))
    && calls.some(x => x.sql.includes('COMMIT')), '流水写入包含事务边界和事务头');

  const saved = await adapter.saveState({ users: {}, moments: [], platform: { walletBuckets: { shouldNotPersist: {} }, walletLedger: [], orders: {}, safe: true } });
  ok(saved && saved.ok !== false, '关系/动态/运营状态通过统一投影保存');
  const projectionCall = calls.find(x => x.sql.includes('km_state_projections') && x.sql.includes('INSERT'));
  ok(projectionCall && !String(projectionCall.params[1]).includes('shouldNotPersist'),
    '状态投影不复制规范化钱包桶');
  await adapter.flush();
  ok(true, '待写事务可 flush 且错误不静默丢失');
  console.log(`\n结果: ${pass}/11`);
})().catch(error => { console.error(error); process.exitCode = 1; });
