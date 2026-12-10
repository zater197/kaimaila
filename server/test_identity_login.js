/* provider-agnostic 身份登录回归：不联网、不调用微信/QQ SDK，只测试服务端核心。 */
'use strict';

const assert = require('assert');
process.env.KM_IDENTITY_PEPPER = 'identity-test-pepper-2026-long';

const Account = require('./account');
const Identity = require('./account_identity');

let pass = 0;
function ok(condition, name) {
  assert.ok(condition, name);
  pass++;
  console.log('  ✓ ' + name);
}

const store = {
  state: { platform: {} },
  saves: 0,
  users: new Map(),
  saveSoon() { this.saves++; },
  touchUser(uid, name) { this.users.set(uid, name); },
};
const sessions = new Map();
const auditEvents = [];
const auditFn = (type, severity, ws, detail) => auditEvents.push({ type, severity, ...(detail || {}) });
const handle = Account.makeHandler({ store, sessions, auditFn });

function client(label) {
  const ws = { OPEN: 1, readyState: 1, sent: [], label };
  ws.send = msg => ws.sent.push(JSON.parse(msg));
  const s = { id: 'temp_' + label, name: label, roomId: null, ws };
  sessions.set(ws, s);
  return { ws, s };
}

function last(c) { return c.ws.sent[c.ws.sent.length - 1]; }
function request(c, message) {
  handle(c.ws, c.s, message);
  return last(c);
}
function issue(provider, subject, now, ttlMs) {
  return Identity.issueAuthorizationCode({ store, provider, subject, now, ttlMs, auditFn });
}

console.log('==== provider-agnostic 身份登录单测 ====');

// 授权码由服务端适配器签发，state 只留摘要，不留 openid/手机号/授权码原文。
const wechatSubject = 'wx-openid-user-001';
const firstCode = issue('wechat', wechatSubject);
const serializedAfterIssue = JSON.stringify(store.state);
ok(!serializedAfterIssue.includes(wechatSubject), '微信 openid 原文不进入持久化状态');
ok(!serializedAfterIssue.includes(firstCode.authorizationCode), '一次性授权码原文不进入持久化状态');
ok(/^[a-f0-9]{64}$/.test(Object.keys(store.state.platform.identityAuthCodes)[0]),
  '授权码只以服务端摘要索引');

const first = client('first');
const logged = request(first, { t: 'account_login', authorizationCode: firstCode.authorizationCode, name: '微信用户' });
ok(logged.t === 'account_ok' && logged.action === 'identity_login' && logged.created === true,
  '未绑定身份首次兑换自动创建账号并登录');
ok(logged.provider === 'wechat_openid' && logged.accountToken && logged.uid,
  '返回 provider、账号 UID 和会话 token');
ok(!logged.accountId && !logged.loginId, '身份登录不公开内部账号字段');
ok(logged.identities.length === 1 && logged.identities[0].provider === 'wechat_openid',
  '账号只公开已绑定身份类型，不公开身份原文');
const firstToken = logged.accountToken;
const firstUid = logged.uid;

const replay = client('replay');
const replayResult = request(replay, { t: 'account_login', authorizationCode: firstCode.authorizationCode });
ok(replayResult.code === 'auth_code_replayed', '授权码重复使用被拒');

// 手机号规范化后绑定到同一账号，再允许安全解绑（账号仍有微信身份）。
const phoneCode = issue('phone', '138 0013 8000');
const bound = request(first, { t: 'identity_bind', accountToken: firstToken,
  authorizationCode: phoneCode.authorizationCode });
ok(bound.t === 'identity_ok' && bound.action === 'bind'
  && bound.identities.some(x => x.provider === 'phone'), '手机号授权码绑定成功');
const unbound = request(first, { t: 'identity_unbind', accountToken: firstToken, provider: 'phone' });
ok(unbound.t === 'identity_ok' && unbound.action === 'unbind'
  && !unbound.identities.some(x => x.provider === 'phone'), '保留其他登录方式时允许解绑手机号');

// 第二个账号使用 QQ unionid 创建；同一个 QQ 身份尝试绑定到第一个账号时，禁止合并。
const qqSubject = 'qq-unionid-user-002';
const second = client('second');
const secondLogin = request(second, { t: 'identity_code_exchange',
  authorizationCode: issue('qq', qqSubject).authorizationCode, name: 'QQ用户' });
ok(secondLogin.t === 'account_ok' && secondLogin.created === true
  && secondLogin.provider === 'qq_unionid', 'QQ unionid 可独立创建账号');
const secondToken = secondLogin.accountToken;
const crossAccountBind = request(second, { t: 'identity_bind', accountToken: firstToken,
  authorizationCode: issue('phone', '13900000000').authorizationCode });
ok(crossAccountBind.code === 'account_session_mismatch', '跨账号连接不能借绑定接口操作其他账号');
const conflict = request(first, { t: 'identity_bind', accountToken: firstToken,
  authorizationCode: issue('qq_unionid', qqSubject).authorizationCode });
ok(conflict.code === 'account_merge_required', '已有身份绑定其他账号时拒绝自动合并');
ok(secondLogin.uid !== firstUid && !JSON.stringify(store.state.platform.accounts)
  .includes(qqSubject), '合并拒绝不泄露 unionid 且不改变原账号归属');

const merge = request(first, { t: 'identity_merge', accountToken: firstToken,
  authorizationCode: issue('qq', 'qq-unionid-user-002').authorizationCode });
ok(merge.code === 'account_merge_forbidden', '显式账号合并入口默认拒绝');

// 无密码的外部账号不能解绑最后一个身份，避免把账号变成永久孤儿。
const lastUnbind = request(second, { t: 'identity_unbind', accountToken: secondToken, provider: 'qq' });
ok(lastUnbind.code === 'last_identity', '无密码账号不能解绑最后一个登录身份');

// 关闭第二个连接后，用同一身份登录回原账号；单设备规则仍然生效。
sessions.delete(second.ws);
second.ws.readyState = 3;
const restored = client('restored');
const restoredResult = request(restored, { t: 'account_login',
  authorizationCode: issue('qq', qqSubject).authorizationCode });
ok(restoredResult.t === 'account_ok' && restoredResult.uid === secondLogin.uid
  && restoredResult.created === false, '已有 QQ 身份兑换回原账号而不新建账号');

// 账号当前在线时，第三方身份登录也不能绕过单设备限制。
const duplicate = client('duplicate');
const duplicateResult = request(duplicate, { t: 'account_login',
  authorizationCode: issue('qq', qqSubject).authorizationCode });
ok(duplicateResult.code === 'already_online', '第三方身份登录沿用单设备在线保护');

// 过期码、非法 provider 和审计事件。
const expired = issue('phone', '+8613800138000', 1000, 5000);
assert.throws(() => Identity.consumeAuthorizationCode(store, expired.authorizationCode, 6000, auditFn),
  e => e.code === 'auth_code_expired');
assert.throws(() => Identity.issueAuthorizationCode({ store, provider: 'unknown', subject: 'x' }),
  e => e.code === 'provider_invalid');
ok(auditEvents.some(x => x.type === 'identity_bound')
  && auditEvents.some(x => x.type === 'identity_merge_rejected')
  && auditEvents.some(x => x.type === 'identity_unbind_rejected'), '绑定、合并拒绝、解绑保护均写入审计');
ok(!auditEvents.some(x => JSON.stringify(x).includes(wechatSubject)
  || JSON.stringify(x).includes(qqSubject)
  || JSON.stringify(x).includes(firstCode.authorizationCode)), '审计不包含身份原文或授权码');

console.log(`\n结果: ${pass}/20`);
