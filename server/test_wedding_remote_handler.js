/* 婚礼远端协议桥接：四个状态动作均进入原子入口并回写当前读模型。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-wedding-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const PublicId = require('./public_id');
const persistence = require('./persistence');
const store = require('./store');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  console.log('==== 婚礼远端协议桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalWedding = persistence.atomicWeddingAction;
  let weddingInput = null;
  const messages = [];
  try {
    persistence.remoteAuthoritative = true;
    persistence.atomicWeddingAction = async input => {
      weddingInput = input;
      return { ok: true, duplicate: false, responsePayload: { ok: true }, wedding: input.nextWedding };
    };
    const a = 'wRemoteA', b = 'wRemoteB', o = 'wRemoteO';
    for (const [uid, name] of [[a, '远端新人甲'], [b, '远端新人乙'], [o, '远端主持人']]) {
      store.touchUser(uid, name); Platform.profile(uid);
    }
    store.follow(a, b); store.follow(b, a); store.follow(a, o); store.follow(o, a);
    Platform.addIntimacy(a, b, 520, 'gift');
    assert.ok(Platform.relationshipApplication(a, b, 'cp').ok);
    assert.ok(Platform.relationshipAccept(b, a).ok);
    const session = { id: a, name: '远端新人甲' };
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const handler = Platform.makeHandler(new Map(), new Map());
    const bPublicId = PublicId.publicIdOf(store, b);
    handler(ws, session, { t: 'wedding_create', publicId: bPublicId, requestId: 'w_remote_create_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'wedding_create_ok'), '婚礼创建进入远端原子入口');
    assert.ok(weddingInput && weddingInput.action === 'create' && weddingInput.requestKey === 'w_remote_create_001', '创建请求号和计划交给事务');
    const weddingId = weddingInput.weddingId;
    const oPublicId = PublicId.publicIdOf(store, o);
    handler(ws, session, { t: 'wedding_invite', weddingId, publicId: oPublicId, role: 'officiant', requestId: 'w_remote_invite_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'wedding_invite_ok'), '婚礼请柬进入远端原子入口');
    assert.ok(weddingInput && weddingInput.action === 'invite' && weddingInput.targetPublicId === oPublicId, '请柬只把公开目标编号交给事务');
    session.id = o; session.name = '远端主持人';
    const aPublicId = PublicId.publicIdOf(store, a);
    handler(ws, session, { t: 'wedding_respond', weddingId, accept: true, requestId: 'w_remote_respond_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'wedding_respond_ok'), '婚礼角色确认进入远端原子入口');
    assert.ok(weddingInput && weddingInput.action === 'respond' && weddingInput.nextWedding.invites[o].status === 'accepted', '角色确认计划回写婚礼投影');
    let captured = null;
    const handlerWithRoom = Platform.makeHandler(new Map(), new Map(), null, { ensureWeddingRoom: w => { captured = w; return w; } });
    session.id = a; session.name = '远端新人甲';
    handlerWithRoom(ws, session, { t: 'wedding_start', weddingId, requestId: 'w_remote_start_001' });
    await sleep(30);
    assert.ok(messages.some(x => x.t === 'wedding_start_ok'), '婚礼启动进入远端原子入口');
    assert.ok(captured && captured.ceremonyRoomId && captured.ceremonyRoomId.startsWith('wroom_'), '远端结果仍交给仪式房创建回调');
    assert.ok(weddingInput && weddingInput.action === 'start' && weddingInput.nextWedding.status === 'ceremony', '仪式启动计划由服务端生成');
    console.log('结果: 9/9');
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicWeddingAction = originalWedding;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
