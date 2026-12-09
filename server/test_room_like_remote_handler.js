/* 房间点赞远端桥接：协议必须进入 atomicRoomLike，不得先走本地 roomLike。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-room-like-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 房间点赞远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalLike = persistence.atomicRoomLike;
  try {
    persistence.remoteAuthoritative = true;
    let input = null;
    persistence.atomicRoomLike = async request => {
      input = request;
      return { ok: true, duplicate: false, responsePayload: request.response,
        roomStats: request.nextRoom, roomLevel: request.nextRoomLevel };
    };
    const uid = 'roomLikeRemoteUser';
    store.touchUser(uid, '远端点赞用户');
    const messages = [];
    const room = { members: new Set([uid]), broadcast() {}, memberName() { return '远端点赞用户'; } };
    const session = { id: uid, name: '远端点赞用户', roomId: 'room-like-remote' };
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const rooms = new Map([['room-like-remote', room]]);
    const handler = Platform.makeHandler(rooms, new Map());
    handler(ws, session, { t: 'room_like', requestId: 'room_like_remote_001' });
    await sleep(40);
    const reply = messages.find(x => x.t === 'room_like_ok');
    assert.ok(reply, '点赞协议保持原有回包');
    assert.ok(input && input.requestKey === 'room_like_remote_001', '请求号交给远端原子入口');
    assert.ok(input.nextRoom.likes === 1 && input.nextRoomLevel.exp === 1, '服务端计划包含房间状态与经验');
    assert.strictEqual(Platform.roomLevelView('room-like-remote').exp, 1, '事务结果回写当前读模型');
    console.log('结果: 4/4');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicRoomLike = originalLike;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
