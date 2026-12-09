/* 联盟远端协议桥接：验证 family_sign / room_like 不回落本地写路径。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-family-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 联盟远端协议桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalSign = persistence.atomicFamilySign;
  const originalTask = persistence.atomicFamilyTaskTick;
  const originalChat = persistence.atomicFamilyChatSend;
  let signInput = null, taskInput = null, chatInput = null;
  try {
    persistence.remoteAuthoritative = true;
    persistence.atomicFamilySign = async input => {
      signInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        familyState: input.nextFamilyState, profile: input.nextProfile };
    };
    persistence.atomicFamilyTaskTick = async input => {
      taskInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        familyState: input.nextFamilyState };
    };
    persistence.atomicFamilyChatSend = async input => {
      chatInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        family: input.nextFamily };
    };
    const uid = 'familyRemoteHost';
    store.touchUser(uid, '远端联盟房主');
    Platform.profile(uid).noble = true;
    const family = Platform.familyCreate(uid, '远端联盟');
    assert.ok(family.ok, '创建联盟');
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const messages = [];
    const session = { id: uid, name: '远端联盟房主', roomId: 'family-remote-room' };
    const room = { members: new Set([uid]), broadcast() {}, memberName() { return session.name; } };
    const handler = Platform.makeHandler(new Map([['family-remote-room', room]]), new Map());

    handler(ws, session, { t: 'family_sign', requestId: 'family_sign_remote_001' });
    await sleep(20);
    assert.ok(messages.some(x => x.t === 'family_sign_ok'), '签到协议进入远端原子入口并回包');
    assert.ok(signInput && signInput.requestKey === 'family_sign_remote_001', '签到请求号原样交给服务端事务');
    assert.strictEqual(Platform.familyHome(uid).signedToday, true, '签到结果回写当前读模型');

    handler(ws, session, { t: 'room_like' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'room_like_ok'), '点赞协议保持原有回包');
    assert.ok(taskInput && taskInput.taskId === 'like' && taskInput.familyId === family.id,
      '点赞任务进入远端原子入口');
    assert.ok(!Platform.familyHome(uid).tasks.find(x => x.id === 'like').claimed,
      '远端任务结果按服务端投影更新');
    handler(ws, session, { t: 'family_chat_send', text: '远端群聊消息', clientMessageId: 'family_chat_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'family_chat_send_ok'), '群聊协议进入远端原子入口并回包');
    assert.ok(chatInput && chatInput.requestKey === 'family_chat_remote_001'
      && chatInput.message.from === uid, '群聊请求号和服务端发送者计划交给事务');
    console.log('结果: 8/8');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicFamilySign = originalSign;
    persistence.atomicFamilyTaskTick = originalTask;
    persistence.atomicFamilyChatSend = originalChat;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
