/* 社交关系远端桥接：客户端只提交公开目标编号和请求号。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-social-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Social = require('./social');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 社交关系远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalAction = persistence.atomicSocialRelationAction;
  try {
    persistence.remoteAuthoritative = true;
    const inputs = [];
    persistence.atomicSocialRelationAction = async input => {
      inputs.push(input);
      return { ok: true, duplicate: false, responsePayload: input.response, relation: input.nextRelation };
    };
    const me = 'socialRemoteMe', other = 'socialRemoteOther';
    store.touchUser(me, '远端甲'); store.touchUser(other, '远端乙');
    const actorMessages = [], targetMessages = [];
    const actorWs = { readyState: 1, send: raw => actorMessages.push(JSON.parse(raw)) };
    const targetWs = { readyState: 1, send: raw => targetMessages.push(JSON.parse(raw)) };
    const sessions = new Map([
      [me, { id: me, name: '远端甲', ws: actorWs }],
      [other, { id: other, name: '远端乙', ws: targetWs }],
    ]);
    const bots = { list() { return []; }, isBot() { return false; } };
    const handler = Social.makeHandler(sessions, () => {}, bots, () => {});
    const otherPublicId = PublicId.publicIdOf(store, other);
    handler(actorWs, sessions.get(me), { t: 'follow', toPublicId: otherPublicId, requestId: 'social_follow_remote_001' });
    await sleep(40);
    assert.ok(actorMessages.some(x => x.t === 'follow_ok' && x.follow === true), '关注协议进入远端原子入口并回包');
    assert.ok(inputs[0] && inputs[0].action === 'follow' && inputs[0].requestKey === 'social_follow_remote_001'
      && inputs[0].targetPublicId === otherPublicId, '关注只提交公开目标编号和请求号');
    assert.ok(store.isFollowing(me, other), '远端关系结果回写当前读模型');
    handler(actorWs, sessions.get(me), { t: 'block', toPublicId: otherPublicId, requestId: 'social_block_remote_001' });
    await sleep(40);
    assert.ok(actorMessages.some(x => x.t === 'block_ok' && x.blocked === true), '拉黑协议保持原有回包');
    assert.ok(inputs[1] && inputs[1].action === 'block' && inputs[1].nextRelation.actorFollowing.length === 0,
      '拉黑计划包含撤销关注关系');
    assert.ok(store.isBlocked(me, other) && !store.isFollowing(me, other), '拉黑后的关系状态在当前读模型一致');
    console.log('结果: 8/8');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicSocialRelationAction = originalAction;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
