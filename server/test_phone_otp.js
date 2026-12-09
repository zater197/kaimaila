/* 手机验证码登录回归：验证摘要持久化、一次性消费、冷却、错误次数和账号会话。 */
'use strict';

const assert = require('assert');
process.env.KM_IDENTITY_PEPPER = 'phone-otp-test-pepper-2026-long';

const Account = require('./account');

let pass = 0;
function ok(condition, name) { assert.ok(condition, name); pass++; console.log('  ✓ ' + name); }

const store = {
  state: { platform: {} }, saves: 0, users: new Map(),
  saveSoon() { this.saves++; },
  touchUser(uid, name) { this.users.set(uid, name); },
};
const sessions = new Map();
const sent = [];
const audit = [];
const handle = Account.makeHandler({
  store, sessions,
  auditFn: (type, severity, ws, detail) => audit.push({ type, severity, ...(detail || {}) }),
  sendPhoneCode: payload => sent.push(payload),
});

function client(label) {
  const ws = { OPEN: 1, readyState: 1, sent: [], label };
  ws.send = msg => ws.sent.push(JSON.parse(msg));
  const s = { id: 'guest_' + label, name: label, roomId: null, ws };
  sessions.set(ws, s);
  return { ws, s };
}
function request(c, m) { handle(c.ws, c.s, m); return c.ws.sent[c.ws.sent.length - 1]; }

console.log('==== 手机验证码登录单测 ====');
const c = client('phone');
const sentReply = request(c, { t: 'account_phone_code', phone: '138 0013 8000', purpose: 'login' });
ok(sentReply.t === 'phone_code_sent' && sentReply.deliveryId && sentReply.expiresAt,
  '请求验证码返回一次性 deliveryId 和过期时间');
ok(sent.length === 1 && sent[0].phone === '+8613800138000' && /^\d{6}$/.test(sent[0].code),
  '短信适配器收到规范化手机号和六位验证码');
ok(!JSON.stringify(store.state).includes('13800138000')
  && !JSON.stringify(store.state).includes(sent[0].code),
  '持久化状态不包含手机号原文或验证码原文');
ok(!Object.prototype.hasOwnProperty.call(sentReply, 'code')
  && !Object.prototype.hasOwnProperty.call(sentReply, 'phone'),
  '验证码回包不泄露手机号或验证码');

const logged = request(c, { t: 'account_phone_login', phone: '+86 138-0013-8000',
  deliveryId: sentReply.deliveryId, code: sent[0].code, name: '手机号用户' });
ok(logged.t === 'account_ok' && logged.action === 'identity_login'
  && logged.provider === 'phone' && logged.created === true && logged.accountToken,
  '服务端核验 OTP 后创建账号并签发会话');
ok(!JSON.stringify(store.state).includes('13800138000')
  && !JSON.stringify(store.state).includes(sent[0].code),
  '手机号登录后账户快照仍不包含身份原文');

const replay = request(c, { t: 'account_phone_login', phone: '13800138000',
  deliveryId: sentReply.deliveryId, code: sent[0].code });
ok(replay.t === 'account_error' && replay.code === 'otp_replayed', '同一验证码不能重复消费');

const tooSoon = request(c, { t: 'account_phone_code', phone: '13800138000' });
ok(tooSoon.t === 'account_error' && tooSoon.code === 'otp_resend_too_soon',
  '同一手机号在冷却期内不能重复发送');

const bad = client('bad');
const badStart = request(bad, { t: 'account_phone_code', phone: '13900000000' });
const badCode = sent[sent.length - 1].code;
for (let i = 0; i < 5; i++) {
  const wrong = request(bad, { t: 'account_phone_login', phone: '13900000000',
    deliveryId: badStart.deliveryId, code: '000000' });
  ok(wrong.t === 'account_error' && (wrong.code === 'otp_invalid' || wrong.code === 'otp_locked'),
    '错误验证码不会建立登录态');
}
const locked = request(bad, { t: 'account_phone_login', phone: '13900000000',
  deliveryId: badStart.deliveryId, code: badCode });
ok(locked.t === 'account_error' && locked.code === 'otp_locked', '验证码连续错误后锁定当前 deliveryId');
ok(audit.some(x => x.type === 'phone_otp_issued') && audit.some(x => x.type === 'phone_otp_verified'),
  '验证码发放与核验写入审计');

console.log(`\n结果: ${pass}/15`);
