/* 师徒申请/接受远端桥接：客户端只提交公开目标编号和 requestId。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-mentor-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 师徒申请/接受远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalAction = persistence.atomicMentorAction;
  try {
    persistence.remoteAuthoritative = true;
    let applyInput = null;
    let acceptInput = null;
    persistence.atomicMentorAction = async input => {
      if (input.action === 'apply') applyInput = input;
      if (input.action === 'accept') acceptInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        mentor: input.nextMentor, relation: input.nextRelation };
    };
    const mentor = 'mentorRemoteUser';
    const apprentice = 'apprenticeRemoteUser';
    store.touchUser(mentor, '远端师父');
    store.touchUser(apprentice, '远端徒弟');
    Platform.profile(mentor).gloryExp = 100;
    Platform.profile(apprentice).gloryExp = 0;
    const messages = [];
    const room = { members: new Set([mentor, apprentice]), broadcast() {}, memberName(id) { return id === mentor ? '远端师父' : '远端徒弟'; } };
    const rooms = new Map([['mentor-remote-room', room]]);
    const session = { id: mentor, name: '远端师父', roomId: 'mentor-remote-room' };
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const handler = Platform.makeHandler(rooms, new Map());
    const apprenticePublicId = PublicId.publicIdOf(store, apprentice);
    handler(ws, session, { t: 'mentor_apply', publicId: apprenticePublicId, requestId: 'mentor_apply_remote_001' });
    await sleep(40);
    assert.ok(messages.some(x => x.t === 'mentor_apply_ok'), '申请协议进入远端原子入口并回包');
    assert.ok(applyInput && applyInput.requestKey === 'mentor_apply_remote_001'
      && applyInput.apprenticePublicId === apprenticePublicId, '申请只提交公开目标编号和服务端计划');
    session.id = apprentice;
    session.name = '远端徒弟';
    const mentorPublicId = PublicId.publicIdOf(store, mentor);
    handler(ws, session, { t: 'mentor_accept', publicId: mentorPublicId, requestId: 'mentor_accept_remote_001' });
    await sleep(40);
    assert.ok(messages.some(x => x.t === 'mentor_accept_ok'), '确认协议进入远端原子入口并回包');
    assert.ok(acceptInput && acceptInput.requestKey === 'mentor_accept_remote_001'
      && acceptInput.uid === apprentice, '确认只能由徒弟会话发起');
    console.log('结果: 6/6');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicMentorAction = originalAction;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
