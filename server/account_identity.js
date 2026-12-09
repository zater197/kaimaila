/*
 * Provider-agnostic 第三方身份核心。
 *
 * 这个模块故意不依赖微信/QQ SDK，也不接受客户端直接提交 openid、unionid 或手机号
 * 来登录。未来的 provider adapter 在服务端完成第三方校验后，调用
 * issueAuthorizationCode()；客户端只拿一次性 code 调用 exchangeAuthorizationCode。
 * 持久化状态只包含 HMAC 摘要、provider、账号 ID 和时间，不包含身份原文、授权码或
 * access_token。生产环境必须设置 KM_IDENTITY_PEPPER（至少 16 字符），缺失时 fail closed。
 */
'use strict';

const crypto = require('crypto');

const CODE_TTL_MS = 2 * 60 * 1000;
const MAX_CODES = 4096;

class IdentityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'IdentityError';
    this.code = code;
  }
}

const PROVIDER_ALIASES = Object.freeze({
  phone: 'phone',
  mobile: 'phone',
  wechat: 'wechat_openid',
  wechat_openid: 'wechat_openid',
  qq: 'qq_unionid',
  qq_unionid: 'qq_unionid',
});

function canonicalProvider(provider) {
  const key = String(provider == null ? '' : provider).trim().toLowerCase();
  const value = PROVIDER_ALIASES[key];
  if (!value) throw new IdentityError('provider_invalid', '不支持的身份提供方');
  return value;
}

function normalizePhone(value) {
  const raw = String(value == null ? '' : value).trim().replace(/[\s()\-]/g, '');
  const normalized = /^1\d{10}$/.test(raw) ? '+86' + raw : raw;
  if (!/^\+[1-9]\d{6,14}$/.test(normalized)) {
    throw new IdentityError('subject_invalid', '手机号格式无效');
  }
  return normalized;
}

function normalizeOpaque(value, label) {
  const text = String(value == null ? '' : value).trim();
  // openid/unionid 是第三方不透明标识；不允许控制字符、过长内容和空值。
  if (!text || text.length > 256 || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new IdentityError('subject_invalid', label + '格式无效');
  }
  return text;
}

function normalizeSubject(provider, subject) {
  const p = canonicalProvider(provider);
  if (p === 'phone') return { provider: p, subject: normalizePhone(subject) };
  if (p === 'wechat_openid') return { provider: p, subject: normalizeOpaque(subject, '微信 openid') };
  return { provider: p, subject: normalizeOpaque(subject, 'QQ unionid') };
}

function configuredPepper() {
  const pepper = String(process.env.KM_IDENTITY_PEPPER || '');
  if (pepper.length < 16) {
    throw new IdentityError('identity_config_missing', '服务端未配置身份摘要密钥');
  }
  return pepper;
}

function mac(value) {
  return crypto.createHmac('sha256', configuredPepper()).update(String(value), 'utf8').digest('hex');
}

function bindingHash(provider, subject) {
  const normalized = normalizeSubject(provider, subject);
  return { provider: normalized.provider, bindingHash: mac('binding\0' + normalized.provider + '\0' + normalized.subject) };
}

function authCodeHash(code) {
  const raw = String(code == null ? '' : code);
  if (raw.length < 24 || raw.length > 256) {
    throw new IdentityError('auth_code_invalid', '授权码无效');
  }
  return mac('authorization-code\0' + raw);
}

function platformOf(store) {
  if (!store || !store.state) throw new IdentityError('store_invalid', '账户存储不可用');
  const platform = store.state.platform || (store.state.platform = {});
  if (!platform.identityIndex || typeof platform.identityIndex !== 'object'
      || Array.isArray(platform.identityIndex)) platform.identityIndex = {};
  if (!platform.identityAuthCodes || typeof platform.identityAuthCodes !== 'object'
      || Array.isArray(platform.identityAuthCodes)) platform.identityAuthCodes = {};
  return platform;
}

function audit(auditFn, type, severity, detail) {
  if (typeof auditFn !== 'function') return;
  try { auditFn(type, severity, null, detail); } catch (_) { /* 审计失败不能改变认证结果 */ }
}

function pruneCodes(platform, now) {
  const entries = Object.entries(platform.identityAuthCodes);
  for (const [key, rec] of entries) {
    if (!rec || (Number(rec.expiresAt) <= now && Number(rec.consumedAt || 0) <= now - CODE_TTL_MS)) {
      delete platform.identityAuthCodes[key];
    }
  }
  const remaining = Object.entries(platform.identityAuthCodes);
  if (remaining.length <= MAX_CODES) return;
  remaining.sort((a, b) => Number(a[1].issuedAt || 0) - Number(b[1].issuedAt || 0));
  for (const [key] of remaining.slice(0, remaining.length - MAX_CODES)) delete platform.identityAuthCodes[key];
}

/* 仅供服务端 provider adapter 调用：传入的 subject 原文不会写入 state。 */
function issueAuthorizationCode({ store, provider, subject, now = Date.now(), ttlMs = CODE_TTL_MS,
  clientId, auditFn }) {
  const identity = bindingHash(provider, subject);
  const platform = platformOf(store);
  const code = crypto.randomBytes(32).toString('base64url');
  const codeHash = authCodeHash(code);
  const expiresAt = now + Math.max(5000, Math.min(Number(ttlMs) || CODE_TTL_MS, CODE_TTL_MS));
  platform.identityAuthCodes[codeHash] = {
    codeHash,
    provider: identity.provider,
    bindingHash: identity.bindingHash,
    clientHash: clientId ? mac('client\0' + String(clientId).slice(0, 128)) : '',
    issuedAt: now,
    expiresAt,
    consumedAt: 0,
  };
  pruneCodes(platform, now);
  audit(auditFn, 'identity_code_issued', 'info', { provider: identity.provider, expiresAt });
  return { authorizationCode: code, provider: identity.provider, expiresAt };
}

function consumeAuthorizationCode(store, authorizationCode, now = Date.now(), auditFn) {
  const platform = platformOf(store);
  let codeHash;
  try { codeHash = authCodeHash(authorizationCode); }
  catch (e) {
    audit(auditFn, 'identity_auth_failed', 'warn', { code: e.code });
    throw e;
  }
  const rec = platform.identityAuthCodes[codeHash];
  if (!rec) {
    audit(auditFn, 'identity_auth_failed', 'warn', { code: 'auth_code_invalid' });
    throw new IdentityError('auth_code_invalid', '授权码无效或已失效');
  }
  if (rec.consumedAt) {
    audit(auditFn, 'identity_auth_failed', 'warn', { code: 'auth_code_replayed', provider: rec.provider });
    throw new IdentityError('auth_code_replayed', '授权码只能使用一次');
  }
  if (Number(rec.expiresAt) <= now) {
    rec.consumedAt = now;
    audit(auditFn, 'identity_auth_failed', 'warn', { code: 'auth_code_expired', provider: rec.provider });
    throw new IdentityError('auth_code_expired', '授权码已过期');
  }
  rec.consumedAt = now;
  rec.consumedAtHash = mac('consumed\0' + String(now) + '\0' + codeHash);
  audit(auditFn, 'identity_code_redeemed', 'info', { provider: rec.provider });
  return rec;
}

function accountById(store, accountId) {
  const accounts = store.state && store.state.platform && store.state.platform.accounts;
  if (!accounts || typeof accounts !== 'object') return null;
  return Object.values(accounts).find(rec => rec && rec.accountId === accountId) || null;
}

function indexHit(store, binding) {
  const platform = platformOf(store);
  const hit = platform.identityIndex[binding.bindingHash];
  if (!hit) return null;
  const rec = accountById(store, typeof hit === 'string' ? hit : hit.accountId);
  if (!rec) {
    // 索引残留不能把新账号永久锁死；不记录任何原始身份。
    delete platform.identityIndex[binding.bindingHash];
    return null;
  }
  return { rec, hit: typeof hit === 'string' ? { accountId: hit, provider: binding.provider } : hit };
}

function bindingsOf(rec) {
  if (!rec.identityBindings || typeof rec.identityBindings !== 'object'
      || Array.isArray(rec.identityBindings)) rec.identityBindings = {};
  return rec.identityBindings;
}

function bindIdentity(store, rec, provider, subjectOrBinding, now = Date.now(), auditFn) {
  if (!rec || !rec.accountId) throw new IdentityError('account_invalid', '账号不可用');
  const identity = subjectOrBinding && subjectOrBinding.bindingHash
    ? { provider: canonicalProvider(subjectOrBinding.provider), bindingHash: subjectOrBinding.bindingHash }
    : bindingHash(provider, subjectOrBinding);
  const current = indexHit(store, identity);
  if (current && current.rec.accountId !== rec.accountId) {
    audit(auditFn, 'identity_conflict', 'warn', { provider: identity.provider, accountId: rec.accountId });
    throw new IdentityError('account_merge_required', '该身份已绑定其他账号，禁止自动合并');
  }
  const bindings = bindingsOf(rec);
  const sameProvider = Object.entries(bindings).find(([, item]) => item && item.provider === identity.provider);
  if (sameProvider && sameProvider[0] !== identity.bindingHash) {
    throw new IdentityError('provider_already_bound', '该身份类型已绑定，不能覆盖原绑定');
  }
  const already = !!bindings[identity.bindingHash];
  if (!already) {
    bindings[identity.bindingHash] = { provider: identity.provider, boundAt: now, lastUsedAt: now };
    platformOf(store).identityIndex[identity.bindingHash] = {
      accountId: rec.accountId, provider: identity.provider, boundAt: now, lastUsedAt: now,
    };
    audit(auditFn, 'identity_bound', 'info', { provider: identity.provider, accountId: rec.accountId });
  } else {
    bindings[identity.bindingHash].lastUsedAt = now;
    // 账号记录和反向索引在旧快照迁移或异常中断后可能不一致；已绑定身份
    // 可以安全地把缺失索引补回，但绝不接受另一账号覆盖该索引。
    if (!current) {
      platformOf(store).identityIndex[identity.bindingHash] = {
        accountId: rec.accountId, provider: identity.provider,
        boundAt: bindings[identity.bindingHash].boundAt || now, lastUsedAt: now,
      };
    }
  }
  rec.updatedAt = now;
  return { provider: identity.provider, bindingHash: identity.bindingHash, already };
}

function bindFromAuthorizationCode({ store, rec, authorizationCode, now = Date.now(), auditFn }) {
  const code = consumeAuthorizationCode(store, authorizationCode, now, auditFn);
  const identity = { provider: code.provider, bindingHash: code.bindingHash };
  const current = indexHit(store, identity);
  if (current && current.rec.accountId !== rec.accountId) {
    audit(auditFn, 'identity_merge_rejected', 'warn', { provider: code.provider, accountId: rec.accountId });
    throw new IdentityError('account_merge_required', '该身份已属于其他账号，禁止账号合并');
  }
  return bindIdentity(store, rec, identity.provider, identity, now, auditFn);
}

function exchangeAuthorizationCode({ store, authorizationCode, now = Date.now(), createAccount,
  issueSession, beforeIssue, auditFn }) {
  if (typeof createAccount !== 'function' || typeof issueSession !== 'function') {
    throw new IdentityError('identity_adapter_invalid', '身份账号适配器不完整');
  }
  const code = consumeAuthorizationCode(store, authorizationCode, now, auditFn);
  const identity = { provider: code.provider, bindingHash: code.bindingHash };
  const current = indexHit(store, identity);
  let rec = current && current.rec;
  let created = false;
  if (rec && rec.disabled) throw new IdentityError('account_disabled', '账号已被停用');
  if (!rec) {
    rec = createAccount({ provider: code.provider, bindingHash: code.bindingHash, now });
    bindIdentity(store, rec, code.provider, identity, now, auditFn);
    created = true;
  } else {
    bindIdentity(store, rec, code.provider, identity, now, auditFn);
    const hit = platformOf(store).identityIndex[code.bindingHash];
    if (hit && typeof hit === 'object') hit.lastUsedAt = now;
  }
  if (typeof beforeIssue === 'function') beforeIssue(rec);
  const session = issueSession(rec);
  return { rec, session, provider: code.provider, created };
}

function unbindIdentity(store, rec, provider, now = Date.now(), auditFn) {
  const p = canonicalProvider(provider);
  const bindings = bindingsOf(rec);
  const found = Object.entries(bindings).filter(([, item]) => item && item.provider === p);
  if (!found.length) throw new IdentityError('identity_not_bound', '该身份尚未绑定');
  if (found.length > 1) throw new IdentityError('identity_ambiguous', '该身份存在多个绑定，暂不能解绑');
  const hasPassword = typeof rec.passwordVerifier === 'string' && rec.passwordVerifier.startsWith('scrypt$');
  if (!hasPassword && Object.keys(bindings).length <= 1) {
    audit(auditFn, 'identity_unbind_rejected', 'warn', { provider: p, accountId: rec.accountId });
    throw new IdentityError('last_identity', '至少保留一种可登录身份后才能解绑');
  }
  const [bindingHash] = found[0];
  delete bindings[bindingHash];
  delete platformOf(store).identityIndex[bindingHash];
  rec.updatedAt = now;
  audit(auditFn, 'identity_unbound', 'info', { provider: p, accountId: rec.accountId });
  return { provider: p };
}

function publicBindings(rec) {
  return Object.values(bindingsOf(rec)).filter(Boolean).map(item => ({
    provider: item.provider, boundAt: item.boundAt, lastUsedAt: item.lastUsedAt,
  })).sort((a, b) => String(a.provider).localeCompare(String(b.provider)));
}

module.exports = {
  CODE_TTL_MS,
  IdentityError,
  canonicalProvider,
  normalizePhone,
  bindingHash,
  normalizeSubject,
  issueAuthorizationCode,
  consumeAuthorizationCode,
  exchangeAuthorizationCode,
  bindFromAuthorizationCode,
  bindIdentity,
  unbindIdentity,
  publicBindings,
  platformOf,
};
