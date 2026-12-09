/* 朋友圈远端桥接：发布、点赞、评论都进入 atomicMomentAction。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-moment-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Social = require('./social');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 朋友圈远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalAction = persistence.atomicMomentAction;
  try {
    persistence.remoteAuthoritative = true;
    const inputs = [];
    persistence.atomicMomentAction = async input => {
      inputs.push(input);
      return { ok: true, duplicate: false, responsePayload: input.response, moment: input.nextMoment };
    };
    const me = 'momentRemoteMe', other = 'momentRemoteOther';
    store.touchUser(me, '动态甲'); store.touchUser(other, '动态乙');
    const meMessages = [], otherMessages = [];
    const meWs = { readyState: 1, send: raw => meMessages.push(JSON.parse(raw)) };
    const otherWs = { readyState: 1, send: raw => otherMessages.push(JSON.parse(raw)) };
    const sessions = new Map([
      [me, { id: me, name: '动态甲', ws: meWs }],
      [other, { id: other, name: '动态乙', ws: otherWs }],
    ]);
    const bots = { list() { return []; }, isBot() { return false; } };
    const handler = Social.makeHandler(sessions, () => {}, bots, () => {});
    handler(meWs, sessions.get(me), { t: 'moment_post', text: '远端动态', requestId: 'moment_post_remote_001' });
    await sleep(40);
    assert.ok(inputs[0] && inputs[0].action === 'post' && inputs[0].requestKey === 'moment_post_remote_001',
      '发布进入远端原子入口并带请求号');
    const momentId = inputs[0].momentId;
    assert.ok(momentId && store.state.moments.some(x => x.id === momentId), '发布结果回写当前动态读模型');
    handler(otherWs, sessions.get(other), { t: 'moment_like', id: momentId, requestId: 'moment_like_remote_001' });
    await sleep(40);
    assert.ok(inputs[1] && inputs[1].action === 'like' && inputs[1].requestKey === 'moment_like_remote_001',
      '点赞进入远端原子入口');
    handler(otherWs, sessions.get(other), { t: 'moment_comment', id: momentId, text: '我来了', requestId: 'moment_comment_remote_001' });
    await sleep(40);
    assert.ok(inputs[2] && inputs[2].action === 'comment' && inputs[2].nextMoment.comments.length === 1,
      '评论进入远端原子入口并由服务端生成发送者');
    assert.ok(store.state.moments[0].likes.has(other) && store.state.moments[0].comments.length === 1,
      '点赞和评论结果回写当前读模型');
    console.log('结果: 9/9');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicMomentAction = originalAction;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
