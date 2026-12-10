/* 服务端用户处罚策略：文字入口统一拦截、冻结保留申诉、时长有上限。 */
'use strict';

const assert = require('assert');
const Moderation = require('./user_moderation');

const notifications = [];
let saves = 0;
const store = {
  state: { platform: {} },
  saveSoon() { saves++; },
  notify(uid, kind, data) { notifications.push({ uid, kind, data }); },
};
const actor = { adminId: 'moderator-1' };
const now = 1_900_000_000_000;

const warned = Moderation.apply(store, 'u_target', 'warn', {
  actor, reportId: 'r_warn', at: now,
});
assert.strictEqual(warned.ok, true);
assert.deepStrictEqual(notifications[0], {
  uid: 'u_target', kind: 'system',
  data: { reportId: 'r_warn', createdAt: now, title: '平台已根据举报完成核查，请遵守社区规范' },
});
const duplicateWarning = Moderation.apply(store, 'u_target', 'warn', {
  actor, reportId: 'r_warn', at: now + 1,
});
assert.strictEqual(duplicateWarning.duplicate, true);
assert.strictEqual(notifications.length, 1, '同一举报重试不能重复发送警告');

const muted = Moderation.apply(store, 'u_target', 'mute', {
  actor, reportId: 'r_mute', durationMs: 6 * 60 * 60 * 1000, at: now,
});
assert.strictEqual(muted.until, now + 6 * 60 * 60 * 1000);
assert.strictEqual(notifications[1].kind, 'system');
assert.ok(notifications[1].data.title.includes('文字禁言'));
for (const type of ['chat', 'dm_send', 'moment_post', 'moment_comment', 'family_chat_send', 'ww_speak']) {
  assert.strictEqual(Moderation.gateMessage(store, 'u_target', type, now).code, 'user_text_muted', type);
}
for (const type of ['signal', 'voice_state', 'wallet_get', 'appeal_create']) {
  assert.strictEqual(Moderation.gateMessage(store, 'u_target', type, now).allowed, true, type);
}
assert.strictEqual(Moderation.gateMessage(store, 'u_target', 'chat', muted.until).allowed, true);

const blocked = Moderation.apply(store, 'u_target', 'block', {
  actor, reportId: 'r_block', durationMs: 30 * 24 * 60 * 60 * 1000, at: now,
});
assert.strictEqual(blocked.durationMs, Moderation.MAX_DURATION_MS);
assert.strictEqual(notifications[2].kind, 'system');
assert.ok(notifications[2].data.title.includes('临时限制'));
for (const type of ['hello', 'gift_send', 'room_create', 'chat', 'account_logout']) {
  assert.strictEqual(Moderation.gateMessage(store, 'u_target', type, now).code, 'account_suspended', type);
}
for (const type of ['appeal_create', 'support_ticket_create', 'account_delete_status']) {
  assert.strictEqual(Moderation.gateMessage(store, 'u_target', type, now).allowed, true, type);
}
assert.strictEqual(Moderation.gateMessage(store, 'u_target', 'notifications', now).allowed, true,
  '受限用户仍可读取申诉和处罚通知');
assert.ok(saves >= 2, '禁言和冻结都应请求持久化');
console.log('user_moderation tests: ok');
