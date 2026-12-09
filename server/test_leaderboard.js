/* 排行榜单测：事件入账、周期榜、用户榜、房间榜和公开协议数据形状。 */
'use strict';
process.env.KM_DATA_FILE = process.env.KM_DATA_FILE || require('path').join(__dirname, 'data', 'test_leaderboard.json');
process.env.KM_CLOUD = '0';
const events = require('./events');
const store = require('./store');
const Platform = require('./platform');
const Leaderboard = require('./leaderboard');
const PublicId = require('./public_id');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.log('  ✗', name); }
}

console.log('==== 排行榜单测 ====');
for (const [id, name] of [['rankA', '榜一'], ['rankB', '榜二'], ['rankC', '榜三']]) store.touchUser(id, name);
Platform.profile('rankA'); Platform.profile('rankB'); Platform.profile('rankC');

events.emit('gift', { from: 'rankB', to: 'rankA', cost: 520, count: 1, roomId: 'R1' });
events.emit('gift', { from: 'rankA', to: 'rankB', cost: 100, count: 1, roomId: 'R1' });
let wealth = Leaderboard.list('wealth', 'day', new Map()).board;
let charm = Leaderboard.list('charm', 'day', new Map()).board;
ok(wealth[0] && wealth[0].publicId === PublicId.publicIdOf(store, 'rankB')
  && !Object.prototype.hasOwnProperty.call(wealth[0], 'id') && wealth[0].value === 520, '财富榜按送礼消费排序且只返回开麦号');
ok(charm[0] && charm[0].publicId === PublicId.publicIdOf(store, 'rankA')
  && !Object.prototype.hasOwnProperty.call(charm[0], 'id') && charm[0].value === 520, '魅力榜按收礼价值排序且只返回开麦号');

events.emit('wolf_game_end', { valid: true, results: [
  { id: 'rankC', gained: 15, won: true }, { id: 'rankA', gained: 7, won: false },
] });
const game = Leaderboard.list('game', 'month', new Map()).board;
ok(game[0] && game[0].publicId === PublicId.publicIdOf(store, 'rankC') && game[0].wins === 1, '实力榜读取服务端结算事件');

store.follow('rankB', 'rankA');
events.emit('like', { from: 'rankB', to: 'rankA' });
const social = Leaderboard.list('social', 'all', new Map()).board;
ok(social[0] && social[0].publicId === PublicId.publicIdOf(store, 'rankA') && social[0].followers === 1, '人气榜合并粉丝与获赞');

const room = { id: 'R9', name: '热门大厅', kind: 'chat', host: 'rankA',
  members: new Map([['rankA', {}], ['rankB', {}]]), seats: ['rankA', 'rankB'] , memberName: id => id === 'rankA' ? '榜一' : '榜二' };
const rooms = new Map([['R9', room]]);
const roomBoard = Leaderboard.list('room', 'day', rooms).board;
ok(roomBoard[0] && roomBoard[0].roomId === 'R9' && roomBoard[0].members === 2, '房间榜按在线和上座热度计算');

console.log('排行榜单测 ' + pass + '/' + (pass + fail));
console.log('结果: ' + pass + '/' + (pass + fail));
process.exitCode = fail ? 1 : 0;
