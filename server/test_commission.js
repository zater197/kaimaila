/* 销售归因与提成冻结期回归。 */
'use strict';
const { makeCommission } = require('./commission');
const c = makeCommission({});
const check = (name, ok) => { console.log((ok ? '  ✓ ' : '  ✗ ') + name); if (!ok) process.exitCode = 1; };
const now = 1700000000000;
c.setPlan('sales_1', { rateBps: 500, holdMs: 1000, enabled: true });
check('绑定邀请码', c.bind('sales_1', 'user_1', 'KML-001', now).ok);
check('拒绝重复绑定', !c.bind('sales_2', 'user_1', 'KML-002', now).ok);
const rec = c.order('order_1', 'user_1', 10000, now);
check('订单进入提成冻结', rec.ok && rec.entry.commission === 500 && rec.entry.status === 'pending');
check('冻结期内不能释放', !c.release(rec.entry.id, now + 500).ok);
check('冻结期后可释放', c.release(rec.entry.id, now + 1001).ok);
check('退款订单作废', c.order('order_2', 'user_1', 2000, now).ok && c.voidOrder('order_2').ok);
