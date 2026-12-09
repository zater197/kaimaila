/* 粉丝团远端桥接：协议必须进入 atomicFanAction，客户端不直接决定积分和活跃度。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-fan-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 粉丝团远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalAction = persistence.atomicFanAction;
  try {
    persistence.remoteAuthoritative = true;
    const inputs = [];
    persistence.atomicFanAction = async input => {
      inputs.push(input);
      return { ok: true, duplicate: false, responsePayload: input.response,
        fan: input.nextFan, profile: input.nextProfile };
    };
    const uid = 'fanRemoteUser';
    store.touchUser(uid, '远端粉丝');
    const messages = [];
    const room = { members: new Set([uid]), broadcast() {}, memberName() { return '远端粉丝'; } };
    const session = { id: uid, name: '远端粉丝', roomId: 'fan-remote-room' };
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const rooms = new Map([['fan-remote-room', room]]);
    const handler = Platform.makeHandler(rooms, new Map());
    handler(ws, session, { t: 'fans_join', requestId: 'fan_join_remote_001' });
    await sleep(40);
    assert.ok(messages.some(x => x.t === 'fans_join_ok'), '加入协议进入远端原子入口并回包');
    assert.ok(inputs[0] && inputs[0].action === 'join' && inputs[0].requestKey === 'fan_join_remote_001',
      '加入请求号交给远端原子入口');
    assert.ok(inputs[0].nextFan && inputs[0].nextFan.points === 0, '客户端不能指定初始粉丝积分');
    handler(ws, session, { t: 'fans_sign', requestId: 'fan_sign_remote_001' });
    await sleep(40);
    assert.ok(messages.some(x => x.t === 'fans_sign_ok'), '签到协议进入远端原子入口并回包');
    assert.ok(inputs[1] && inputs[1].action === 'sign' && inputs[1].nextFan.points === 10,
      '签到积分由服务端计划生成');
    assert.ok(inputs[1].nextProfile && inputs[1].nextProfile.gloryExp === 2,
      '签到活跃度随远端事务计划一起提交');
    assert.strictEqual(Platform.profile(uid).gloryExp, 2, '远端事务结果回写当前读模型');
    console.log('结果: 6/6');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicFanAction = originalAction;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
