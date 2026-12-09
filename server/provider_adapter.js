/*
 * 微信 / QQ OAuth 服务端适配边界。
 *
 * 客户端永远只提交第三方返回的 code + 服务端生成的 state；
 * app secret、access_token、openid/unionid 只在本模块的短生命周期内存在，
 * 不写入快照、不下发给 Android、不写日志。未配置时 fail closed。
 */
'use strict';

const crypto = require('crypto');
const Identity = require('./account_identity');

const STATE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 4096;
const HTTP_TIMEOUT_MS = 8000;
const pending = new Map();

function error(code, message) { return new Identity.IdentityError(code, message); }

function text(value, max = 512) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function missing(value) {
  const v = text(value, 512);
  return !v || /replace-with|请替换|随机字符串/i.test(v);
}

function spec(provider) {
  const canonical = Identity.canonicalProvider(provider);
  if (canonical === 'wechat_openid') return {
    provider: canonical,
    clientId: process.env.KM_WECHAT_APP_ID,
    clientSecret: process.env.KM_WECHAT_APP_SECRET,
    redirectUri: process.env.KM_WECHAT_REDIRECT_URI,
    authUrl: process.env.KM_WECHAT_AUTH_URL || 'https://open.weixin.qq.com/connect/qrconnect',
    tokenUrl: process.env.KM_WECHAT_TOKEN_URL || 'https://api.weixin.qq.com/sns/oauth2/access_token',
    scope: process.env.KM_WECHAT_SCOPE || 'snsapi_login',
  };
  return {
    provider: canonical,
    clientId: process.env.KM_QQ_APP_ID,
    clientSecret: process.env.KM_QQ_APP_SECRET,
    redirectUri: process.env.KM_QQ_REDIRECT_URI,
    authUrl: process.env.KM_QQ_AUTH_URL || 'https://graph.qq.com/oauth2.0/authorize',
    tokenUrl: process.env.KM_QQ_TOKEN_URL || 'https://graph.qq.com/oauth2.0/token',
    openIdUrl: process.env.KM_QQ_OPENID_URL || 'https://graph.qq.com/oauth2.0/me',
    unionIdUrl: process.env.KM_QQ_UNIONID_URL || '',
    scope: process.env.KM_QQ_SCOPE || 'get_user_info',
  };
}

function configFor(provider) {
  const row = spec(provider);
  const absent = [];
  if (missing(row.clientId)) absent.push('app_id');
  if (missing(row.clientSecret)) absent.push('app_secret');
  if (missing(row.redirectUri)) absent.push('redirect_uri');
  return { row, configured: absent.length === 0, missing: absent };
}

function status() {
  const wechat = configFor('wechat');
  const qq = configFor('qq');
  return {
    wechat: { configured: wechat.configured, missing: wechat.missing,
      redirectSecure: /^https:\/\//i.test(text(wechat.row.redirectUri, 512)) },
    qq: { configured: qq.configured, missing: qq.missing,
      redirectSecure: /^https:\/\//i.test(text(qq.row.redirectUri, 512)) },
  };
}

function stateHash(state) {
  return crypto.createHash('sha256').update(String(state), 'utf8').digest('hex');
}

function prune(now = Date.now()) {
  for (const [key, row] of pending) {
    if (!row || row.expiresAt <= now || row.usedAt) pending.delete(key);
  }
  if (pending.size <= MAX_PENDING) return;
  const rows = [...pending.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
  for (const [key] of rows.slice(0, pending.size - MAX_PENDING)) pending.delete(key);
}

function begin({ provider, client = 'android', purpose = 'login', now = Date.now() }) {
  const configured = configFor(provider);
  if (!configured.configured) throw error('provider_not_configured', '该登录方式尚未配置服务端授权');
  const row = configured.row;
  const state = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now + STATE_TTL_MS;
  pending.set(stateHash(state), {
    provider: row.provider,
    client: text(client, 32) || 'android',
    purpose: text(purpose, 32) || 'login',
    createdAt: now,
    expiresAt,
    usedAt: 0,
  });
  prune(now);
  const url = new URL(row.authUrl);
  if (row.provider === 'wechat_openid') {
    url.searchParams.set('appid', text(row.clientId, 128));
    url.searchParams.set('redirect_uri', text(row.redirectUri, 512));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', row.scope);
    url.searchParams.set('state', state);
  } else {
    url.searchParams.set('client_id', text(row.clientId, 128));
    url.searchParams.set('redirect_uri', text(row.redirectUri, 512));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', row.scope);
    url.searchParams.set('state', state);
  }
  return { provider: row.provider, authorizationUrl: url.toString(), state, expiresAt };
}

function takeState(provider, state, now) {
  const canonical = Identity.canonicalProvider(provider);
  const raw = text(state, 256);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(raw)) throw error('oauth_state_invalid', '授权状态无效');
  const key = stateHash(raw);
  const row = pending.get(key);
  if (!row || row.provider !== canonical || row.expiresAt <= now || row.usedAt) {
    throw error('oauth_state_invalid', '授权状态已失效，请重新发起登录');
  }
  row.usedAt = now;
  pending.delete(key);
  return { row, state: raw };
}

async function requestText(url, fetchImpl) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') throw error('provider_http_unavailable', '服务端缺少 OAuth 网络能力');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const response = await fn(url, { method: 'GET', headers: { accept: 'application/json,text/plain' }, signal: controller.signal });
    const body = await response.text();
    if (!response.ok) throw error('provider_exchange_failed', '第三方授权服务返回失败');
    return body;
  } catch (e) {
    if (e && e.code) throw e;
    throw error('provider_exchange_failed', '第三方授权校验失败，请稍后重试');
  } finally { clearTimeout(timer); }
}

function jsonBody(raw) {
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function queryBody(raw) {
  const params = new URLSearchParams(String(raw || '').replace(/^\?/, ''));
  return Object.fromEntries(params.entries());
}

function qqJson(raw) {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/callback\s*\(\s*(\{[\s\S]*\})\s*\)\s*;?/i);
  return jsonBody(match ? match[1] : trimmed);
}

function safeCode(value) {
  const code = text(value, 1024);
  if (!code || /[\u0000-\u001f\u007f]/.test(code)) throw error('oauth_code_invalid', '授权码无效');
  return code;
}

async function exchangeWechat(row, code, fetchImpl) {
  const url = new URL(row.tokenUrl);
  url.searchParams.set('appid', text(row.clientId, 128));
  url.searchParams.set('secret', text(row.clientSecret, 256));
  url.searchParams.set('code', code);
  url.searchParams.set('grant_type', 'authorization_code');
  const body = jsonBody(await requestText(url.toString(), fetchImpl));
  if (!body || body.errcode || !(body.unionid || body.openid)) {
    throw error('provider_exchange_failed', '微信授权校验未返回有效身份');
  }
  return { provider: row.provider, subject: text(body.unionid || body.openid, 256) };
}

async function exchangeQq(row, code, fetchImpl) {
  const tokenUrl = new URL(row.tokenUrl);
  tokenUrl.searchParams.set('grant_type', 'authorization_code');
  tokenUrl.searchParams.set('client_id', text(row.clientId, 128));
  tokenUrl.searchParams.set('client_secret', text(row.clientSecret, 256));
  tokenUrl.searchParams.set('code', code);
  tokenUrl.searchParams.set('redirect_uri', text(row.redirectUri, 512));
  const tokenBody = queryBody(await requestText(tokenUrl.toString(), fetchImpl));
  const accessToken = text(tokenBody.access_token, 1024);
  if (!accessToken) throw error('provider_exchange_failed', 'QQ授权校验未返回访问凭证');

  const openIdUrl = new URL(row.openIdUrl);
  openIdUrl.searchParams.set('access_token', accessToken);
  const openBody = qqJson(await requestText(openIdUrl.toString(), fetchImpl));
  const openId = openBody && (openBody.openid || openBody.unionid);
  if (!openId) throw error('provider_exchange_failed', 'QQ授权校验未返回有效身份');
  let subject = openId;
  // 某些 QQ 应用有独立 unionid 接口；仅在部署者明确配置时调用。
  if (row.unionIdUrl) {
    const unionUrl = new URL(row.unionIdUrl);
    unionUrl.searchParams.set('access_token', accessToken);
    const unionBody = qqJson(await requestText(unionUrl.toString(), fetchImpl));
    subject = unionBody && (unionBody.unionid || unionBody.unionId) || subject;
  }
  return { provider: row.provider, subject: text(subject, 256) };
}

async function complete({ provider, code, state, now = Date.now(), fetchImpl, auditFn }) {
  const configured = configFor(provider);
  if (!configured.configured) throw error('provider_not_configured', '该登录方式尚未配置服务端授权');
  const taken = takeState(provider, state, now);
  try {
    const result = configured.row.provider === 'wechat_openid'
      ? await exchangeWechat(configured.row, safeCode(code), fetchImpl)
      : await exchangeQq(configured.row, safeCode(code), fetchImpl);
    if (typeof auditFn === 'function') auditFn('identity_provider_verified', 'info', null, { provider: result.provider });
    return result;
  } catch (e) {
    if (typeof auditFn === 'function') auditFn('identity_provider_failed', 'warn', null, { provider: taken.row.provider, code: e.code || 'provider_exchange_failed' });
    throw e;
  }
}

module.exports = { STATE_TTL_MS, begin, complete, configFor, status, _pending: pending };

