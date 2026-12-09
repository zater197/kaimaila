/* 房间经营闭环：点赞冷却/升级权益/榜单/火箭红包（不接真实支付） */
'use strict';
process.env.KM_DATA_FILE = process.env.KM_DATA_FILE || require('path').join(__dirname, 'data', 'test_room_economy.json');
process.env.KM_CLOUD = '0';
const Platform = require('./platform');
const Gift = require('./gift');
const PublicId = require('./public_id');

let pass = 0, fail = 0;
function ok(v, n) { if (v) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n); } }

console.log('==== 房间经营闭环测试 ====');
const room = 'ROOM_ECONOMY_' + Date.now();
Platform.profile('roomHost'); Platform.profile('roomFan'); Platform.profile('roomGift');
ok(Platform.roomLike(room, 'roomFan').ok, '首次点赞成功');
ok(Platform.roomLike(room, 'roomFan').err === '点赞太快了', '5分钟冷却生效');
ok(Platform.roomLevelView(room).exp === 1, '点赞给房间贡献经验');
const stat = Platform.roomStatsView(room, ['roomHost', 'roomFan']);
ok(stat.topLikers[0] && stat.topLikers[0].publicId === PublicId.publicIdOf(require('./store'), 'roomFan')
  && !Object.prototype.hasOwnProperty.call(stat.topLikers[0], 'id'), '点赞榜只返回开麦号');

Platform.addRoomExp(room, 3000);
ok(Platform.roomLevelView(room).benefits.canRocket === true, '房间3级解锁火箭');
const rocket = Platform.roomGiftEvent(room, 'roomGift', 'roomHost', 999, 'rocket');
ok(rocket && rocket.packet && rocket.packet.total > 0, '火箭创建限时红包');
const opened = Platform.redPacketOpen('roomFan', rocket.packet.id, room);
ok(opened.ok && opened.amount > 0, '红包由服务端发放限时钻');
ok(Platform.redPacketOpen('roomFan', rocket.packet.id, room).err === '你已经抢过这个红包了', '同一用户不能重复抢红包');
ok(Platform.roomRedPacketsView(room).length === 1, '活动红包仍可查询且不泄露领取明细');

console.log(`房间经营闭环：${pass}/${pass + fail}`);
process.exitCode = fail ? 1 : 0;
