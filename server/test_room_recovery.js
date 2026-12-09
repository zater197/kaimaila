/* 房间经营恢复专项：订单已落盘、后置事件未执行时，启动重算只补缺不覆盖。 */
'use strict';
const path = require('path');
const os = require('os');
process.env.KM_DATA_FILE = path.join(os.tmpdir(), 'kaimaila-room-recovery-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
const P = require('./platform');
const store = require('./store');

let pass = 0, fail = 0;
function ok(value, name) {
  if (value) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const room = 'recover_room_' + Date.now();
store.state.platform.roomStats[room] = {
  likes: 5, giftTotal: 4, giftCounts: { oldSender: 4 }, receivedCounts: {}, users: {},
};
store.state.platform.roomLevels[room] = { exp: 5, level: 0 };
store.state.platform.orders.recovery_order = {
  order_id: 'recovery_order', uid: 'recoverSender', gift_id: 'flower', cost: 20,
  cnt: 1, to_uid: 'recoverReceiver', room_id: room, created_at: Date.now(),
};
const first = P.reconcileRoomEconomy();
const stats = store.state.platform.roomStats[room];
const level = store.state.platform.roomLevels[room];
ok(first.repaired === 1 && stats.giftTotal === 20
  && stats.giftCounts.recoverSender === 20 && stats.receivedCounts.recoverReceiver === 20,
  '启动重算补齐礼物房间统计');
ok(level.exp === 25 && level.level === 0, '启动重算合并点赞与礼物经验');
const second = P.reconcileRoomEconomy();
ok(second.repaired === 0 && store.state.platform.roomLevels[room].exp === 25,
  '重复启动重算保持幂等');

const highRoom = room + '_high';
store.state.platform.roomStats[highRoom] = { likes: 0, giftTotal: 999, giftCounts: {}, receivedCounts: {}, users: {} };
store.state.platform.roomLevels[highRoom] = { exp: 1000, level: 4 };
store.state.platform.orders.recovery_high = {
  order_id: 'recovery_high', uid: 'recoverSender', gift_id: 'flower', cost: 20,
  cnt: 1, to_uid: '', room_id: highRoom, created_at: Date.now(),
};
P.reconcileRoomEconomy();
ok(store.state.platform.roomLevels[highRoom].exp === 1000
  && store.state.platform.roomStats[highRoom].giftTotal === 999,
  '重算不覆盖已有更高历史数据');

console.log(`\n房间经营恢复：${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
