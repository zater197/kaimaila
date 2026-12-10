/*
 * 本机权威账户适配器。
 *
 * 只把 loginId、scrypt verifier、uid 和 session 摘要写进 server/data/store.json；
 * 明文密码和登录 token 只在进程/网络请求中短暂存在。未来迁移到自有云服务器时，
 * 迁移 platform.accounts 即可，不需要把认证逻辑塞进 APK。
 */
'use strict';

const crypto = require('crypto');
const Core = require('./account_core');
const Security = require('./security_log');
const Identity = require('./account_identity');
const Provider = require('./provider_adapter');
const PhoneOtp = require('./phone_otp');
const PublicId = require('./public_id');
const Privacy = require('./account_privacy');

const MAX_SESSIONS = 4;
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 5 * 60 * 1000;
const attempts = new Map();

function now() { return Date.now(); }
function clean(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function accountsOf(store) {
  const p = store.state.platform || (store.state.platform = {});
  if (!p.accounts || typeof p.accounts !== 'object' || Array.isArray(p.accounts)) p.accounts = {};
  return p.accounts;
}
function uid() { return 'u' + crypto.randomBytes(8).toString('hex'); }
function accountId() { return 'a' + crypto.randomBytes(10).toString('hex'); }
function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
function fail(ws, msg, code) {
  const safeCode = code || 'invalid';
  send(ws, { t: 'account_error', code: safeCode, msg });
  if (safeCode !== 'invalid') Security.record('auth_' + safeCode, 'warn', ws, { code: safeCode });
}

function locate(store, loginId) {
  const key = Core.normalizeLoginId(loginId);
  const all = accountsOf(store);
  const rec = all[key];
  return rec && rec.loginId === key ? rec : null;
}

function sessionForToken(store, token) {
  const raw = clean(token, 160);
  if (!raw) return null;
  for (const rec of Object.values(accountsOf(store))) {
    if (!rec || rec.disabled || !Array.isArray(rec.sessions)) continue;
    rec.sessions = rec.sessions.filter(s => s && Number(s.expiresAt) > now());
    for (const session of rec.sessions) {
      if (Core.sessionMatches(session, raw)) return { rec, session };
    }
  }
  return null;
}

function rateLimit(key) {
  const t = now();
  const old = attempts.get(key) || [];
  const fresh = old.filter(x => t - x < WINDOW_MS);
  fresh.push(t);
  attempts.set(key, fresh);
  return fresh.length <= MAX_ATTEMPTS;
}

function online(sessions, uidValue, currentWs) {
  // WebSocket.close() 到服务端 close 事件之间存在短暂 CLOSING 窗口。
  // CLOSING/CLOSED 已不具备继续收发业务消息的能力，不能阻塞合法的
  // token 重连；真正仍可收发的 OPEN 连接才算“另一台设备在线”。
  return [...sessions.values()].some(s => s.ws !== currentWs && s.id === uidValue
    && s.ws && s.ws.readyState === 1
    && !s.ws._closeFrameSent && !s.ws._closeFrameReceived);
}

function bind(store, ws, s, rec, name) {
  const display = clean(name || rec.name || '玩家', 16) || '玩家';
  const oldName = s.name;
  s.id = rec.uid;
  s.name = display;
  s.accountId = rec.accountId;
  s.accountLoginId = rec.loginId;
  rec.name = display;
  rec.updatedAt = now();
  rec.publicId = PublicId.ensure(store, rec.uid, rec.createdAt || rec.updatedAt);
  store.touchUser(rec.uid, display);
  if (store.setPublicId) store.setPublicId(rec.uid, rec.publicId);
  store.saveSoon();
  return oldName !== display;
}

function publicAccount(rec, token, store) {
  const publicId = rec && (rec.publicId || (store ? PublicId.ensure(store, rec.uid, rec.createdAt) : ''));
  // 账号内部主键和登录标识只用于服务端定位账号，不能随登录回包下发到终端。
  // 客户端只需要公开 UID、展示 ID 和会话令牌；这样即使抓包也不会得到可用于
  // 关联内部数据或枚举登录账号的字段。
  return { uid: rec.uid, publicId,
    name: rec.name || '玩家', accountToken: token || '', expiresAt: rec.sessions
      .reduce((max, x) => Math.max(max, Number(x.expiresAt) || 0), 0),
    identities: Identity.publicBindings(rec) };
}

function issue(rec) {
  const session = Core.issueSession(rec);
  rec.sessions = (Array.isArray(rec.sessions) ? rec.sessions : [])
    .filter(x => x && Number(x.expiresAt) > now());
  rec.sessions.push({ tokenHash: session.tokenHash, expiresAt: session.expiresAt,
    createdAt: now() });
  while (rec.sessions.length > MAX_SESSIONS) rec.sessions.shift();
  return session;
}

function identityError(ws, error, auditFn) {
  const code = error && error.code ? error.code : 'identity_failed';
  const msg = error && error.message ? error.message : '身份操作失败';
  send(ws, { t: 'account_error', code, msg });
  if (typeof auditFn === 'function') {
    try { auditFn('identity_request_failed', 'warn', ws, { code }); } catch (_) {}
  }
}

function accountHit(store, sessions, ws, accountToken) {
  const hit = sessionForToken(store, accountToken);
  if (!hit) throw new Identity.IdentityError('session_expired', '登录已失效，请重新登录');
  const current = sessions.get(ws);
  if (!current || current.accountId !== hit.rec.accountId) {
    throw new Identity.IdentityError('account_session_mismatch', '当前连接未登录此账号，请先恢复对应账号');
  }
  if (online(sessions, hit.rec.uid, ws)) {
    throw new Identity.IdentityError('already_online', '账号已在另一台设备在线');
  }
  return hit;
}

function exchangeIdentityLogin({ store, sessions, ws, s, authorizationCode, name, auditFn }) {
  const result = Identity.exchangeAuthorizationCode({
    store,
    authorizationCode,
    createAccount: ({ bindingHash, now }) => {
      const rec = Core.createExternalAccount({
        accountId: accountId(), loginId: 'identity_' + bindingHash.slice(0, 48), now,
      });
      rec.uid = uid();
      rec.name = clean(name || '开麦用户', 16) || '开麦用户';
      rec.sessions = [];
      accountsOf(store)[rec.loginId] = rec;
      return rec;
    },
    beforeIssue: rec => {
      if (online(sessions, rec.uid, ws)) {
        throw new Identity.IdentityError('already_online', '账号已在另一台设备在线');
      }
    },
    issueSession: issue,
    auditFn,
  });
  bind(store, ws, s, result.rec, clean(name || result.rec.name, 16));
  store.saveSoon();
  send(ws, { t: 'account_ok', action: 'identity_login',
    created: result.created, provider: result.provider,
    ...publicAccount(result.rec, result.session.token, store) });
  return result;
}

function makeHandler({ store, sessions, auditFn = Security.record,
  sendPhoneCode = PhoneOtp.envSender() }) {
  return function handleAccount(ws, s, m) {
    if (!m || !['account_register', 'account_login', 'account_logout', 'account_me',
      'account_delete_request', 'account_delete_cancel', 'account_delete_status',
      'account_provider_begin', 'account_provider_complete', 'account_phone_code', 'account_phone_login',
      'identity_code_exchange', 'identity_bind', 'identity_unbind', 'identity_merge'].includes(m.t)) return false;

    // 第三方登录只接受服务端生成的 state 和第三方返回的 code；客户端不能
    // 提交 openid/unionid，也不能自行生成 accountToken。
    if (m.t === 'account_provider_begin') {
      try {
        const provider = Identity.canonicalProvider(m.provider);
        if (provider === 'phone') throw new Identity.IdentityError('provider_invalid', '手机号请使用手机号登录入口');
        const challenge = Provider.begin({ provider, client: m.client, purpose: m.purpose });
        send(ws, { t: 'account_provider_challenge', provider: challenge.provider,
          authorizationUrl: challenge.authorizationUrl, state: challenge.state,
          expiresAt: challenge.expiresAt });
        auditFn('identity_provider_challenge', 'info', ws, { provider: challenge.provider });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'account_provider_complete') {
      if (s.roomId) { identityError(ws, new Identity.IdentityError('in_room', '请先退出当前房间，再登录'), auditFn); return true; }
      const provider = String(m.provider || '');
      const state = String(m.state || '');
      const code = String(m.code || '');
      Provider.complete({ provider, state, code, auditFn: (type, severity, _ws, detail) => auditFn(type, severity, ws, detail) })
        .then(verified => {
          const auth = Identity.issueAuthorizationCode({ store, provider: verified.provider,
            subject: verified.subject, auditFn });
          exchangeIdentityLogin({ store, sessions, ws, s,
            authorizationCode: auth.authorizationCode, name: m.name, auditFn });
        })
        .catch(e => identityError(ws, e, auditFn));
      return true;
    }

    // account_login + authorizationCode 保持 server.js 现有的 identityMessage 白名单，
    // 让新用户无需先提交明文 loginId；identity_code_exchange 供已完成 hello 的客户端使用。
    const isIdentityLogin = m.t === 'identity_code_exchange'
      || (m.t === 'account_login' && String(m.authorizationCode || '').trim());
    if (isIdentityLogin) {
      if (s.roomId) { identityError(ws, new Identity.IdentityError('in_room', '请先退出当前房间，再登录'), auditFn); return true; }
      try {
        exchangeIdentityLogin({ store, sessions, ws, s,
          authorizationCode: m.authorizationCode, name: m.name, auditFn });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'account_phone_code') {
      try {
        const ipKey = ws && ws._socket && ws._socket.remoteAddress || '?';
        const sent = PhoneOtp.requestCode({ store, phone: m.phone, purpose: m.purpose,
          ipKey, sendCode: sendPhoneCode, auditFn });
        send(ws, { t: 'phone_code_sent', deliveryId: sent.deliveryId,
          expiresAt: sent.expiresAt, retryAfterSeconds: sent.retryAfterSeconds });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'account_phone_login') {
      if (s.roomId) { identityError(ws, new Identity.IdentityError('in_room', '请先退出当前房间，再登录'), auditFn); return true; }
      try {
        const verified = PhoneOtp.verifyCode({ store, phone: m.phone,
          deliveryId: m.deliveryId, code: m.code, auditFn });
        // OTP 校验成功后立即换成一次性身份授权码；手机号原文不会写入账户或回包。
        const auth = Identity.issueAuthorizationCode({ store, provider: 'phone', subject: verified.phone, auditFn });
        exchangeIdentityLogin({ store, sessions, ws, s,
          authorizationCode: auth.authorizationCode, name: m.name, auditFn });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'identity_bind') {
      try {
        if (s.roomId) throw new Identity.IdentityError('in_room', '请先退出当前房间，再变更登录身份');
        const hit = accountHit(store, sessions, ws, m.accountToken);
        const result = Identity.bindFromAuthorizationCode({
          store, rec: hit.rec, authorizationCode: m.authorizationCode, auditFn,
        });
        bind(store, ws, s, hit.rec, hit.rec.name);
        store.saveSoon();
        send(ws, { t: 'identity_ok', action: 'bind', provider: result.provider,
          identities: Identity.publicBindings(hit.rec) });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'identity_unbind') {
      try {
        if (s.roomId) throw new Identity.IdentityError('in_room', '请先退出当前房间，再变更登录身份');
        const hit = accountHit(store, sessions, ws, m.accountToken);
        const result = Identity.unbindIdentity(store, hit.rec, m.provider, Date.now(), auditFn);
        store.saveSoon();
        send(ws, { t: 'identity_ok', action: 'unbind', provider: result.provider,
          identities: Identity.publicBindings(hit.rec) });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }

    if (m.t === 'identity_merge') {
      // 账号合并会同时影响钱包、社交关系、风控和销售归因；没有经过人工审核的
      // 自动合并一律拒绝，避免“绑定已有身份”变成资产转移入口。
      identityError(ws, new Identity.IdentityError('account_merge_forbidden',
        '为保护资产和关系，暂不支持自动合并账号'), auditFn);
      return true;
    }

    if (m.t === 'account_me') {
      if (s.roomId) { fail(ws, '请先退出当前房间，再恢复账号身份', 'in_room'); return true; }
      const hit = sessionForToken(store, m.accountToken);
      if (!hit) { fail(ws, '登录已失效，请重新登录', 'session_expired'); return true; }
      if (s.accountId && s.accountId !== hit.rec.accountId) {
        fail(ws, '请先退出当前账号，再切换到其他账号', 'account_switch_required');
        return true;
      }
      if (online(sessions, hit.rec.uid, ws)) { fail(ws, '账号已在另一台设备在线', 'already_online'); return true; }
      bind(store, ws, s, hit.rec, hit.rec.name);
      send(ws, { t: 'account_ok', action: 'me', ...publicAccount(hit.rec, '', store) });
      return true;
    }
    if (m.t === 'account_delete_request' || m.t === 'account_delete_cancel'
        || m.t === 'account_delete_status') {
      try {
        if (s.roomId) throw new Identity.IdentityError('in_room', '请先退出当前房间，再处理账号隐私请求');
        const hit = accountHit(store, sessions, ws, m.accountToken);
        if (m.t === 'account_delete_request') {
          const row = Privacy.request(store, hit.rec, {
            tenantId: process.env.KM_TENANT_ID || 'kaimaila',
            orgId: process.env.KM_ORG_ID || 'kaimaila',
            note: m.note, ws,
          }, auditFn);
          store.saveSoon();
          send(ws, { t: 'account_delete_request_ok', ...row,
            msg: '注销申请已提交，冷静期内可以撤回' });
        } else if (m.t === 'account_delete_cancel') {
          const row = Privacy.cancel(store, hit.rec, m.requestId, auditFn, ws);
          store.saveSoon();
          send(ws, { t: 'account_delete_cancel_ok', ...row, msg: '注销申请已撤回' });
        } else {
          send(ws, { t: 'account_delete_status', request: Privacy.status(store, hit.rec.accountId) });
        }
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }
    if (m.t === 'account_logout') {
      try {
        if (s.roomId) throw new Identity.IdentityError('in_room', '请先退出房间，再退出账号');
        const hit = sessionForToken(store, m.accountToken);
        if (!hit || s.accountId !== hit.rec.accountId) {
          throw new Identity.IdentityError('account_session_mismatch', '当前连接未登录此账号，请先恢复对应账号');
        }
        hit.rec.sessions = hit.rec.sessions.filter(x => x !== hit.session);
        // 关键边界：撤销 token 后还要立刻把当前连接切成新的匿名身份，
        // 否则 online() 仍会把这条 socket 当成原账号，导致“退出后仍在线”。
        const oldUid = s.id;
        let guestUid = uid();
        const active = new Set([...sessions.values()].map(x => x && x.id).filter(Boolean));
        while (active.has(guestUid)) guestUid = uid();
        s.id = guestUid;
        s.accountId = null;
        s.accountLoginId = '';
        s.name = '游客';
        store.saveSoon();
        Security.record('account_logout', 'info', ws, { accountId: hit.rec.accountId, uid: oldUid });
        send(ws, { t: 'account_logout_ok', oldUid, uid: guestUid });
      } catch (e) { identityError(ws, e, auditFn); }
      return true;
    }
    if (s.roomId) { fail(ws, '请先退出当前房间，再切换账号', 'in_room'); return true; }

    const loginId = Core.normalizeLoginId(m.loginId);
    const rateKey = (ws._socket && ws._socket.remoteAddress || '?') + ':' + loginId;
    if (!rateLimit(rateKey)) { fail(ws, '尝试次数过多，请稍后再试', 'rate_limited'); return true; }

    if (m.t === 'account_register') {
      if (locate(store, loginId)) { fail(ws, '账号已存在，请直接登录', 'duplicate'); return true; }
      try {
        const rec = Core.createAccount({ accountId: accountId(), loginId,
          password: m.password, now: now() });
        rec.uid = uid();
        rec.name = clean(m.name || '开麦用户', 16) || '开麦用户';
        rec.sessions = [];
        const session = issue(rec);
        accountsOf(store)[rec.loginId] = rec;
        bind(store, ws, s, rec, rec.name);
        store.saveSoon();
        send(ws, { t: 'account_ok', action: 'register', ...publicAccount(rec, session.token, store) });
      } catch (e) { fail(ws, e.message || '注册失败', 'register_failed'); }
      return true;
    }

    const rec = locate(store, loginId);
    if (!rec || rec.disabled) { fail(ws, '账号或密码错误', 'bad_credentials'); return true; }
    if (!Core.verifyPassword(m.password, rec.passwordVerifier)) {
      fail(ws, '账号或密码错误', 'bad_credentials'); return true;
    }
    if (online(sessions, rec.uid, ws)) { fail(ws, '账号已在另一台设备在线', 'already_online'); return true; }
    const stored = issue(rec);
    bind(store, ws, s, rec, m.name || rec.name);
    store.saveSoon();
    send(ws, { t: 'account_ok', action: 'login', ...publicAccount(rec, stored.token, store) });
    return true;
  };
}

function anonymizeAccount(store, row, now = Date.now()) {
  const all = accountsOf(store);
  const rec = Object.values(all).find(item => item && item.accountId === row.accountId);
  if (!rec) return { uid: row.uid, alreadyMissing: true };
  const oldLogin = rec.loginId;
  const tombstone = `deleted_${rec.accountId}`.slice(0, 96).toLowerCase();
  if (oldLogin) delete all[oldLogin];
  rec.loginId = tombstone;
  rec.passwordVerifier = '';
  rec.identityBindings = {};
  rec.sessions = [];
  rec.name = '已注销用户';
  rec.disabled = true;
  rec.deletedAt = now;
  rec.updatedAt = now;
  all[tombstone] = rec;

  const users = store.state.users || (store.state.users = {});
  const old = users[row.uid] || {};
  users[row.uid] = {
    name: '已注销用户',
    publicId: old.publicId || row.publicId || rec.publicId || '',
    avatar: '',
    lastSeen: now,
    deletedAt: now,
  };
  const platform = store.state.platform || {};
  if (platform.profiles && typeof platform.profiles === 'object') delete platform.profiles[row.uid];
  if (store.state.notifications && typeof store.state.notifications === 'object') {
    delete store.state.notifications[row.uid];
  }
  if (typeof store.saveSoon === 'function') store.saveSoon();
  return { uid: row.uid, publicId: users[row.uid].publicId, retainedLedger: true };
}

module.exports = { makeHandler, accountsOf, locate, sessionForToken, publicAccount, anonymizeAccount };
