/*
 * 账户登录核心（纯函数/无云写入）。
 * 账号记录只保存 loginId 和 scrypt 验证器，不保存明文密码；
 * 认证 token 也只保存摘要。持久化/短信 OTP/风控由上层适配器接入。
 */
'use strict';

const crypto = require('crypto');

const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keyLen: 32 });
const SESSION_MS = 30 * 24 * 3600 * 1000;

function text(v, max = 96) { return String(v == null ? '' : v).trim().slice(0, max); }
function normalizeLoginId(v) { return text(v, 96).toLowerCase(); }
function digest(v) { return crypto.createHash('sha256').update(String(v), 'utf8').digest('hex'); }

function hashPassword(password, saltHex) {
  const pwd = String(password || '');
  if (pwd.length < 8 || pwd.length > 128) throw new Error('密码长度需为 8~128 位');
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(pwd, Buffer.from(salt, 'hex'), SCRYPT.keyLen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 32 * 1024 * 1024 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${key.toString('hex')}`;
}

function verifyPassword(password, verifier) {
  const parts = String(verifier || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const salt = parts[4], expectedHex = parts[5];
  if (n !== SCRYPT.N || r !== SCRYPT.r || p !== SCRYPT.p || !/^[0-9a-f]{32}$/.test(salt)
      || !/^[0-9a-f]{64}$/.test(expectedHex)) return false;
  try {
    const actual = crypto.scryptSync(String(password || ''), Buffer.from(salt, 'hex'), SCRYPT.keyLen,
      { N: n, r, p, maxmem: 32 * 1024 * 1024 });
    return crypto.timingSafeEqual(actual, Buffer.from(expectedHex, 'hex'));
  } catch (_) { return false; }
}

function createAccount({ accountId, loginId, password, now = Date.now() }) {
  const id = text(accountId, 64);
  const login = normalizeLoginId(loginId);
  if (!/^[A-Za-z0-9_+.@-]{6,96}$/.test(login)) throw new Error('账号格式无效');
  if (!id) throw new Error('账号 ID 无效');
  return { accountId: id, loginId: login, passwordVerifier: hashPassword(password),
    identityBindings: {}, createdAt: now, updatedAt: now, disabled: false };
}

// 第三方身份账号不设置伪造密码。loginId 只使用服务端生成的摘要前缀，
// 便于兼容旧账号表，同时保证 openid/unionid/手机号原文永远不进入账户记录。
function createExternalAccount({ accountId, loginId, now = Date.now() }) {
  const id = text(accountId, 64);
  const login = normalizeLoginId(loginId);
  if (!/^[A-Za-z0-9_+.@-]{6,96}$/.test(login)) throw new Error('外部账号 ID 无效');
  if (!id) throw new Error('账号 ID 无效');
  return { accountId: id, loginId: login, passwordVerifier: '',
    identityBindings: {}, createdAt: now, updatedAt: now, disabled: false };
}

function issueSession(account, now = Date.now()) {
  if (!account || account.disabled) throw new Error('账号不可用');
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: digest(token),
    expiresAt: now + SESSION_MS, accountId: account.accountId };
}

function authenticate(account, password, now = Date.now()) {
  if (!account || account.disabled || !verifyPassword(password, account.passwordVerifier)) return null;
  return issueSession(account, now);
}

function sessionMatches(session, token, now = Date.now()) {
  if (!session || !token || Number(session.expiresAt) <= now) return false;
  const actual = digest(token), expected = String(session.tokenHash || '');
  return expected.length === actual.length
    && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

module.exports = { SCRYPT, SESSION_MS, normalizeLoginId, digest, hashPassword,
  verifyPassword, createAccount, createExternalAccount, issueSession, authenticate,
  sessionMatches };
