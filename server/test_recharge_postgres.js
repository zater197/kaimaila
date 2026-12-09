/* PostgreSQL 充值/退款原子账务边界测试：fake pool，不连接外部数据库。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const orders = new Map();
const accounts = new Map([['u_pay', { diamonds: 100, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }]]);
const idempotency = new Set();
const calls = [];

function rechargeRow(row) {
  return {
    ...row,
    created_at_ms: row.created_at_ms || 1700000000000,
    paid_at_ms: row.paid_at_ms || 0,
    refunded_at_ms: row.refunded_at_ms || 0,
  };
}

const fake = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    calls.push({ q, params });
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!accounts.has(uid)) accounts.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('INSERT INTO km_recharge_orders')) {
      const key = String(params[1]) + '|' + String(params[2]);
      if (orders.has(key)) return { rows: [] };
      const row = rechargeRow({
        order_id: params[0], user_id: params[1], client_order_id: params[2], product_id: params[3],
        provider: params[4], amount_minor: params[5], currency: params[6], diamonds: params[7],
        status: 'pending', provider_order_id: '', provider_event_id: '', callback_digest: '',
        refund_provider_order_id: '', refund_provider_event_id: '',
      });
      orders.set(key, row);
      orders.set('order|' + String(row.order_id), row);
      return { rows: [{ order_id: row.order_id }] };
    }
    if (q.includes('FROM km_recharge_orders')) {
      if (q.includes('provider_event_id =')) {
        const provider = String(params[0]);
        const eventId = String(params[1]);
        const excluded = String(params[2]);
        const row = [...orders.values()].find(x => x && x.order_id && String(x.provider) === provider
          && String(x.provider_event_id || '') === eventId && String(x.order_id) !== excluded);
        return { rows: row ? [{ order_id: row.order_id }] : [] };
      }
      if (q.includes('refund_provider_event_id =')) {
        const provider = String(params[0]);
        const eventId = String(params[1]);
        const excluded = String(params[2]);
        const row = [...orders.values()].find(x => x && x.order_id && String(x.provider) === provider
          && String(x.refund_provider_event_id || '') === eventId && String(x.order_id) !== excluded);
        return { rows: row ? [{ order_id: row.order_id }] : [] };
      }
      if (q.includes('user_id = $1 AND client_order_id = $2')) {
        const row = orders.get(String(params[0]) + '|' + String(params[1]));
        return { rows: row ? [rechargeRow(row)] : [] };
      }
      const row = orders.get('order|' + String(params[0]));
      return { rows: row ? [rechargeRow(row)] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const scope = q.includes("'recharge_credit'") ? 'recharge_credit' : 'recharge_refund';
      const key = scope + '|' + String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.add(key);
      return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('FROM km_wallet_accounts')) {
      const row = accounts.get(String(params[0]));
      return { rows: row ? [{ ...row }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts SET diamonds = diamonds +')) {
      const row = accounts.get(String(params[0]));
      row.diamonds += Number(params[1]);
      return { rows: [] };
    }
    if (q.includes('UPDATE km_wallet_accounts SET diamonds = diamonds -')) {
      const row = accounts.get(String(params[0]));
      row.diamonds -= Number(params[1]);
      return { rows: [] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')
      || q.includes('INSERT INTO km_wallet_entries')
      || q.includes('INSERT INTO km_event_outbox')) return { rows: [] };
    if (q.includes('UPDATE km_recharge_orders')) {
      const row = orders.get('order|' + String(params[0]));
      if (q.includes("status = 'paid'")) {
        row.status = 'paid'; row.provider_order_id = params[1];
        row.provider_event_id = params[2]; row.callback_digest = params[3] || '';
        row.paid_at_ms = 1700000001000;
      } else {
        row.status = 'refunded'; row.refund_provider_order_id = params[1];
        row.refund_provider_event_id = params[2]; row.refunded_at_ms = 1700000002000;
      }
      return { rows: [] };
    }
    return { rows: [] };
  },
  async connect() {
    return { query: (...args) => fake.query(...args), release() {} };
  },
};

(async () => {
  console.log('==== PostgreSQL 充值/退款原子账务 ===');
  const adapter = Adapter.create(fake, { available: true, applicationAtomicFlows: true });
  const made = await adapter.atomicRechargeCreate({
    publicId: '100001',
    order: { orderId: 'p_pg_001', uid: 'u_pay', clientOrderId: 'client_pg_001',
      productId: 'diamonds_60', provider: 'test-gateway', priceFen: 600,
      currency: 'CNY', diamonds: 60 },
  });
  ok(made.ok && !made.duplicate && made.order.status === 'PENDING', '充值订单在数据库事务中创建为待支付');
  const duplicate = await adapter.atomicRechargeCreate({
    order: { orderId: 'p_pg_001', uid: 'u_pay', clientOrderId: 'client_pg_001',
      productId: 'diamonds_60', provider: 'test-gateway', priceFen: 600,
      currency: 'CNY', diamonds: 60 },
  });
  ok(duplicate.ok && duplicate.duplicate, '同一用户客户端订单号幂等');

  const event = { orderId: 'p_pg_001', productId: 'diamonds_60', amountFen: 600,
    currency: 'CNY', provider: 'test-gateway', providerTradeId: 'trade_pg_001', providerEventId: 'event_pg_001' };
  const credited = await adapter.atomicRechargeCredit({ event, callbackDigest: 'digest_pg_001' });
  ok(credited.ok && !credited.duplicate && credited.wallet.diamonds === 160,
    '支付回调在同一事务内入账并增加钱包');
  const replay = await adapter.atomicRechargeCredit({ event, callbackDigest: 'digest_pg_001' });
  ok(replay.ok && replay.duplicate && accounts.get('u_pay').diamonds === 160,
    '充值回调重放不会二次发钻');
  const status = await adapter.getRechargeOrder({ orderId: 'p_pg_001', uid: 'u_pay' });
  ok(status && status.status === 'PAID' && status.providerEventId === 'event_pg_001',
    '订单状态从规范化充值表查询');

  const refunded = await adapter.atomicRechargeRefund({ orderId: 'p_pg_001', provider: 'test-gateway',
    providerRefundId: 'refund_pg_001', providerRefundEventId: 'refund_event_pg_001', reason: '用户申请' });
  ok(refunded.ok && !refunded.duplicate && refunded.order.status === 'REFUNDED'
    && accounts.get('u_pay').diamonds === 100, '退款在同一事务内冲正余额并写反向流水');
  const refundReplay = await adapter.atomicRechargeRefund({ orderId: 'p_pg_001', provider: 'test-gateway',
    providerRefundId: 'refund_pg_001', providerRefundEventId: 'refund_event_pg_001', reason: '重试' });
  ok(refundReplay.ok && refundReplay.duplicate && accounts.get('u_pay').diamonds === 100,
    '退款回调重放不会二次扣款');

  const second = await adapter.atomicRechargeCreate({
    order: { orderId: 'p_pg_002', uid: 'u_pay', clientOrderId: 'client_pg_002',
      productId: 'diamonds_1080', provider: 'test-gateway', priceFen: 9800,
      currency: 'CNY', diamonds: 1080 },
  });
  await adapter.atomicRechargeCredit({
    event: { orderId: 'p_pg_002', productId: 'diamonds_1080', amountFen: 9800, currency: 'CNY',
      provider: 'test-gateway', providerTradeId: 'trade_pg_002', providerEventId: 'event_pg_002' },
    callbackDigest: 'digest_pg_002',
  });
  accounts.get('u_pay').diamonds = 0;
  const insufficient = await adapter.atomicRechargeRefund({ orderId: 'p_pg_002', provider: 'test-gateway',
    providerRefundId: 'refund_pg_002', providerRefundEventId: 'refund_event_pg_002', reason: '余额不足演练' });
  ok(second.ok && !insufficient.ok && insufficient.code === 'REFUND_BALANCE_INSUFFICIENT'
    && orders.get('order|p_pg_002').status === 'paid', '余额不足退款拒绝冲正并保留人工审核状态');
  ok(calls.some(x => x.q === 'BEGIN') && calls.some(x => x.q.includes('FOR UPDATE'))
    && calls.some(x => x.q.includes('km_wallet_transactions'))
    && calls.some(x => x.q.includes('km_event_outbox')),
    '充值退款包含锁、流水和 outbox 事务边界');
  console.log(`\n结果: ${pass}/9`);
})().catch(error => { console.error(error); process.exitCode = 1; });
