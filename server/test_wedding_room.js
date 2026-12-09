/* 婚礼仪式房协议：婚礼开始必须创建受邀私有房，并可由 App 直接进入。 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-wedding-room-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
process.env.KM_TEST_ECONOMY = '1';
const assert = require('assert');
const Platform = require('./platform');
const store = require('./store');

const a = 'wedRoomA', b = 'wedRoomB', officiant = 'wedRoomOfficiant';
for (const [uid, name] of [[a, '新人甲'], [b, '新人乙'], [officiant, '主持人']]) {
  Platform.profile(uid); store.touchUser(uid, name);
}
store.follow(a, b); store.follow(b, a); store.follow(a, officiant); store.follow(officiant, a);
Platform.addIntimacy(a, b, 520, 'gift');
assert.ok(Platform.relationshipApplication(a, b, 'cp').ok);
assert.ok(Platform.relationshipAccept(b, a).ok);
const wedding = Platform.weddingCreate(a, b);
assert.ok(wedding.ok);
assert.ok(Platform.weddingInvite(a, wedding.wedding.id, officiant, 'officiant').ok);
assert.ok(Platform.weddingRespond(officiant, wedding.wedding.id, true).ok);

let captured = null;
const handler = Platform.makeHandler(new Map(), new Map(), null, {
  ensureWeddingRoom: value => { captured = value; return { id: value.ceremonyRoomId }; },
});
const messages = [];
const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
assert.strictEqual(handler(ws, { id: a }, { t: 'wedding_start', weddingId: wedding.wedding.id }), true);
assert.ok(captured && captured.ceremonyRoomId.startsWith('wroom_'));
assert.ok(messages.some(x => x.t === 'wedding_start_ok' && x.wedding.ceremonyRoomId === captured.ceremonyRoomId));
const notice = store.notificationsFor(officiant, 20).find(x => x.kind === 'wedding_ceremony_ready');
assert.ok(notice && notice.ceremonyRoomId === captured.ceremonyRoomId);
console.log('wedding room tests: ok');
