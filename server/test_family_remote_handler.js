/* 联盟远端协议桥接：验证 family_sign / room_like 不回落本地写路径。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-family-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 联盟远端协议桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalSign = persistence.atomicFamilySign;
  const originalTask = persistence.atomicFamilyTaskTick;
  const originalChat = persistence.atomicFamilyChatSend;
  const originalCreate = persistence.atomicFamilyCreate;
  const originalJoin = persistence.atomicFamilyJoin;
  const originalMemberAction = persistence.atomicFamilyMemberAction;
  const originalRoomLike = persistence.atomicRoomLike;
  const originalRelationshipAction = persistence.atomicRelationshipAction;
  let signInput = null, taskInput = null, chatInput = null;
  let createInput = null, joinInput = null;
  let memberActionInput = null;
  let roomLikeInput = null;
  let relationshipInput = null;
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
    persistence.atomicFamilyCreate = async input => {
      createInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        family: input.nextFamily, familyTask: { day: '2099-01-01', coins: 0, signins: {}, members: {}, spins: 0 } };
    };
    persistence.atomicFamilyJoin = async input => {
      joinInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        family: input.nextFamily, familyTask: { day: '2099-01-01', coins: 0, signins: {}, members: {}, spins: 0 } };
    };
    persistence.atomicRoomLike = async input => {
      roomLikeInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response,
        roomStats: input.nextRoom, roomLevel: input.nextRoomLevel };
    };
    persistence.atomicFamilyMemberAction = async input => {
      memberActionInput = input;
      return { ok: true, duplicate: false, responsePayload: input.response, family: input.nextFamily };
    };
    persistence.atomicRelationshipAction = async input => {
      relationshipInput = input;
      return { ok: true, duplicate: false, responsePayload: { ok: true }, type: input.type, bond: input.nextBond };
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

    const remoteCreateHost = 'familyRemoteCreateHost';
    const remoteJoinMember = 'familyRemoteJoinMember';
    store.touchUser(remoteCreateHost, '远端创建人');
    store.touchUser(remoteJoinMember, '远端加入人');
    Platform.profile(remoteCreateHost).noble = true;
    session.id = remoteCreateHost;
    session.name = '远端创建人';
    handler(ws, session, { t: 'family_create', name: '远端创建联盟', requestId: 'family_create_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'family_create_ok'), '创建联盟协议进入远端原子入口并回包');
    assert.ok(createInput && createInput.requestKey === 'family_create_remote_001'
      && createInput.nextFamily.host === remoteCreateHost, '创建请求号和服务端联盟计划交给事务');
    const createdFamilyId = createInput.familyId;
    session.id = remoteJoinMember;
    session.name = '远端加入人';
    handler(ws, session, { t: 'family_join', familyId: createdFamilyId, requestId: 'family_join_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'family_join_ok'), '加入联盟协议进入远端原子入口并回包');
    assert.ok(joinInput && joinInput.requestKey === 'family_join_remote_001'
      && joinInput.nextFamily.members.includes(remoteJoinMember), '加入请求号和成员计划交给事务');
    session.id = remoteCreateHost;
    const remoteJoinPublicId = PublicId.publicIdOf(store, remoteJoinMember);
    handler(ws, session, { t: 'family_member_action', familyId: createdFamilyId, action: 'admin_add',
      targetPublicId: remoteJoinPublicId, requestId: 'family_admin_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'family_member_action_ok'), '成员治理协议进入远端原子入口并回包');
    assert.ok(memberActionInput && memberActionInput.requestKey === 'family_admin_remote_001'
      && memberActionInput.targetPublicId === remoteJoinPublicId, '成员治理只把公开目标编号交给远端事务');

    session.id = uid;
    session.name = '远端联盟房主';
    handler(ws, session, { t: 'family_sign', requestId: 'family_sign_remote_001' });
    await sleep(20);
    assert.ok(messages.some(x => x.t === 'family_sign_ok'), '签到协议进入远端原子入口并回包');
    assert.ok(signInput && signInput.requestKey === 'family_sign_remote_001', '签到请求号原样交给服务端事务');
    assert.strictEqual(Platform.familyHome(uid).signedToday, true, '签到结果回写当前读模型');

    handler(ws, session, { t: 'room_like' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'room_like_ok'), '点赞协议保持原有回包');
    assert.ok(roomLikeInput && roomLikeInput.requestKey, '点赞状态进入远端原子入口');
    assert.ok(taskInput && taskInput.taskId === 'like' && taskInput.familyId === family.id,
      '点赞任务进入远端原子入口');
    assert.ok(!Platform.familyHome(uid).tasks.find(x => x.id === 'like').claimed,
      '远端任务结果按服务端投影更新');
    handler(ws, session, { t: 'family_chat_send', text: '远端群聊消息', clientMessageId: 'family_chat_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'family_chat_send_ok'), '群聊协议进入远端原子入口并回包');
    assert.ok(chatInput && chatInput.requestKey === 'family_chat_remote_001'
      && chatInput.message.from === uid, '群聊请求号和服务端发送者计划交给事务');
    const relationA = 'familyRemoteRelationA';
    const relationB = 'familyRemoteRelationB';
    store.touchUser(relationA, '远端关系甲'); store.touchUser(relationB, '远端关系乙');
    Platform.profile(relationA); Platform.profile(relationB);
    store.follow(relationA, relationB); store.follow(relationB, relationA);
    Platform.addIntimacy(relationA, relationB, 520, 'gift');
    session.id = relationA; session.name = '远端关系甲';
    const relationBPublicId = PublicId.publicIdOf(store, relationB);
    handler(ws, session, { t: 'relationship_apply', publicId: relationBPublicId, type: 'cp', requestId: 'relationship_remote_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'relationship_apply_ok' && x.requestId === 'relationship_remote_001'), '关系申请协议进入远端原子入口并回带请求号');
    assert.ok(relationshipInput && relationshipInput.requestKey === 'relationship_remote_001'
      && relationshipInput.targetPublicId === relationBPublicId, '关系事务只接收公开目标编号和服务端计划');
    const inviteNotice = store.notificationsFor(relationB, 50).find(x => x.kind === 'relationship_apply');
    assert.ok(inviteNotice && inviteNotice.fromPublicId === PublicId.publicIdOf(store, relationA)
      && inviteNotice.fromName === '远端关系甲' && !Object.prototype.hasOwnProperty.call(inviteNotice, 'from'),
    '邀请通知含可供客户端直达资料页的公开身份，不暴露内部 UID');
    session.id = relationB; session.name = '远端关系乙';
    const relationAPublicId = PublicId.publicIdOf(store, relationA);
    handler(ws, session, { t: 'relationship_accept', publicId: relationAPublicId, requestId: 'relationship_remote_002' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'relationship_accept_ok' && x.requestId === 'relationship_remote_002'), '关系接受协议进入远端原子入口并回带请求号');
    assert.ok(Platform.relationshipView(relationA, relationB).bond
      && Platform.relationshipView(relationA, relationB).bond.status === 'active', '关系事务结果回写当前读模型');

    const rejectA = 'familyRemoteRejectA', rejectB = 'familyRemoteRejectB';
    store.touchUser(rejectA, '拒绝路径甲'); store.touchUser(rejectB, '拒绝路径乙');
    Platform.profile(rejectA); Platform.profile(rejectB);
    store.follow(rejectA, rejectB); store.follow(rejectB, rejectA);
    Platform.addIntimacy(rejectA, rejectB, 520, 'gift');
    session.id = rejectA; session.name = '拒绝路径甲';
    const rejectBPublicId = PublicId.publicIdOf(store, rejectB);
    handler(ws, session, { t: 'relationship_apply', publicId: rejectBPublicId, type: 'cp', requestId: 'relationship_reject_apply_001' });
    await sleep(30);
    session.id = rejectB; session.name = '拒绝路径乙';
    const rejectAPublicId = PublicId.publicIdOf(store, rejectA);
    handler(ws, session, { t: 'relationship_reject', publicId: rejectAPublicId, requestId: 'relationship_reject_002' });
    await sleep(30);
    const rejected = messages.find(x => x.t === 'relationship_reject_ok' && x.requestId === 'relationship_reject_002');
    assert.ok(rejected, '拒绝邀请成功回包带回原请求号');
    assert.ok(relationshipInput && relationshipInput.action === 'reject'
      && relationshipInput.requestKey === 'relationship_reject_002'
      && relationshipInput.targetPublicId === rejectAPublicId, '拒绝只将服务端验证后的关系计划送入原子事务');
    assert.ok(!Platform.relationshipView(rejectA, rejectB).bond, '拒绝后关系待办从服务端投影移除');
    handler(ws, session, { t: 'relationship_reject', publicId: rejectAPublicId, requestId: 'relationship_reject_stale_003' });
    await sleep(20);
    assert.ok(messages.some(x => x.t === 'err' && x.requestId === 'relationship_reject_stale_003'
      && x.msg === '没有收到这段关系邀请'), '过期邀请拒绝返回带请求号的明确错误');

    const localA = 'familyLocalRejectA', localB = 'familyLocalRejectB';
    store.touchUser(localA, '本地拒绝甲'); store.touchUser(localB, '本地拒绝乙');
    Platform.profile(localA); Platform.profile(localB);
    store.follow(localA, localB); store.follow(localB, localA);
    Platform.addIntimacy(localA, localB, 520, 'gift');
    assert.ok(Platform.relationshipApplication(localA, localB, 'cp').ok, '本地关系申请建立待处理邀请');
    const wrongDirection = Platform.relationshipReject(localA, localB);
    assert.ok(wrongDirection.err && Platform.relationshipView(localA, localB).pending,
      '非邀请接收方不能移除待处理关系');
    const localReject = Platform.relationshipReject(localB, localA);
    assert.ok(localReject.ok && !Platform.relationshipView(localA, localB).pending,
      '本地模式只有邀请接收方能拒绝，并清除待处理状态');
    console.log('结果: 28/28');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicFamilySign = originalSign;
    persistence.atomicFamilyTaskTick = originalTask;
    persistence.atomicFamilyChatSend = originalChat;
    persistence.atomicFamilyCreate = originalCreate;
    persistence.atomicFamilyJoin = originalJoin;
    persistence.atomicFamilyMemberAction = originalMemberAction;
    persistence.atomicRoomLike = originalRoomLike;
    persistence.atomicRelationshipAction = originalRelationshipAction;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
