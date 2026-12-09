/*
 * 手机验证码状态机。
 *
 * 设计边界：手机号、验证码原文只在本次请求/短信适配器内存中短暂存在；
 * 持久化只保存手机号绑定摘要、验证码摘要、过期时间和尝试次数。真实短信
 * 供应商通过 sendCode 注入，未配置时 fail closed；本机开发可显式使用
 * KM_SMS_MODE=console 查看服务端日志，不能把这个模式带到生产环境。
 */
'use strict';

const crypto = require('crypto');
const Identity = require('./account_identity');

const CODE_TTL_MS = 5 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;
const MAX_PENDING = 4096;
const memoryRate = new Map();

function now() { return Date.now(); }

function error(code, message, extra = {}) {
  return Object.assign(new Identity.IdentityError(code, message), extra);
}

function platformOf(store) {
  if (!store || !store.state) throw error('store_invalid', '账户存储不可用');
  const platform = store.state.platform || (store.state.platform = {});
  if (!platform.phoneOtp || typeof platform.phoneOtp !== 'object' || Array.isArray(platform.phoneOtp)) {
    platform.phoneOtp = {};
  }
  return platform;
}

function randomCode() { return String(crypto.randomInt(100000, 1000000)); }

function deliveryId() { return 'otp_' + crypto.randomBytes(18).toString('hex'); }

function otpHash(phoneHash, code) {
  const pepper = String(process.env.KM_IDENTITY_PEPPER || '');
  if (pepper.length < 16) throw error('identity_config_missing', '服务端未配置身份摘要密钥');
  return crypto.createHmac('sha256', pepper)
    .update('phone-otp\0' + phoneHash + '\0' + String(code), 'utf8').digest('hex');
}

function same(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function prune(platform, at) {
  for (const [id, row] of Object.entries(platform.phoneOtp)) {
    if (!row || (Number(row.expiresAt) <= at && Number(row.consumedAt || 0) <= at - CODE_TTL_MS)) {
      delete platform.phoneOtp[id];
    }
  }
  const rows = Object.entries(platform.phoneOtp);
  if (rows.length <= MAX_PENDING) return;
  rows.sort((a, b) => Number(a[1].createdAt || 0) - Number(b[1].createdAt || 0));
  for (const [id] of rows.slice(0, rows.length - MAX_PENDING)) delete platform.phoneOtp[id];
}

function rateLimit(key, at) {
  const old = memoryRate.get(key) || [];
  const fresh = old.filter(x => at - x < 15 * 60 * 1000);
  fresh.push(at);
  memoryRate.set(key, fresh);
  return fresh.length <= 5;
}

function requestCode({ store, phone, purpose = 'login', ipKey = '?', now: at = now(),
  sendCode, auditFn }) {
  const normalizedPhone = Identity.normalizePhone(phone);
  const binding = Identity.bindingHash('phone', normalizedPhone);
  const platform = platformOf(store);
  prune(platform, at);
  const rateKey = String(ipKey || '?') + ':' + binding.bindingHash;
  if (!rateLimit(rateKey, at)) throw error('otp_rate_limited', '验证码请求过于频繁，请稍后再试');

  const pending = Object.values(platform.phoneOtp).find(row => row
    && row.phoneHash === binding.bindingHash && Number(row.expiresAt) > at);
  if (pending && at < Number(pending.createdAt) + RESEND_MS) {
    throw error('otp_resend_too_soon', '请稍后再获取验证码', {
      retryAfterSeconds: Math.ceil((Number(pending.createdAt) + RESEND_MS - at) / 1000),
    });
  }
  if (typeof sendCode !== 'function') throw error('sms_not_configured', '服务端尚未配置短信发送通道');

  const code = randomCode();
  const id = deliveryId();
  const expiresAt = at + CODE_TTL_MS;
  platform.phoneOtp[id] = {
    phoneHash: binding.bindingHash,
    purpose: String(purpose || 'login').slice(0, 24),
    codeHash: otpHash(binding.bindingHash, code),
    createdAt: at, expiresAt, attempts: 0,
  };
  try {
    // 适配器可以是同步发送、队列入站或测试捕获器；任何失败都不留下可用验证码。
    sendCode({ phone: normalizedPhone, code, deliveryId: id, expiresAt });
  } catch (e) {
    delete platform.phoneOtp[id];
    throw error('sms_delivery_failed', '验证码发送失败，请稍后重试');
  }
  if (typeof store.saveSoon === 'function') store.saveSoon();
  if (typeof auditFn === 'function') {
    try { auditFn('phone_otp_issued', 'info', null, { deliveryId: id, expiresAt }); } catch (_) {}
  }
  return { deliveryId: id, expiresAt, retryAfterSeconds: Math.ceil(RESEND_MS / 1000) };
}

function verifyCode({ store, phone, deliveryId: id, code, now: at = now(), auditFn }) {
  const normalizedPhone = Identity.normalizePhone(phone);
  const binding = Identity.bindingHash('phone', normalizedPhone);
  const platform = platformOf(store);
  prune(platform, at);
  const row = platform.phoneOtp[String(id || '')];
  if (!row || row.phoneHash !== binding.bindingHash) throw error('otp_invalid', '验证码无效或已过期');
  if (row.consumedAt) throw error('otp_replayed', '验证码只能使用一次');
  if (Number(row.expiresAt) <= at) throw error('otp_expired', '验证码已过期，请重新获取');
  if (Number(row.attempts || 0) >= MAX_ATTEMPTS) throw error('otp_locked', '验证码错误次数过多，请重新获取');
  row.attempts = Number(row.attempts || 0) + 1;
  const expected = otpHash(binding.bindingHash, String(code || '').trim());
  if (!same(row.codeHash, expected)) {
    if (typeof store.saveSoon === 'function') store.saveSoon();
    throw error('otp_invalid', '验证码错误');
  }
  row.consumedAt = at;
  if (typeof store.saveSoon === 'function') store.saveSoon();
  if (typeof auditFn === 'function') {
    try { auditFn('phone_otp_verified', 'info', null, { deliveryId: id }); } catch (_) {}
  }
  return { phone: normalizedPhone, deliveryId: String(id) };
}

function envSender() {
  const mode = String(process.env.KM_SMS_MODE || '').trim().toLowerCase();
  if (mode === 'console') {
    if (String(process.env.KM_PRODUCTION || '1') === '1' && String(process.env.KM_SMS_DEV_MODE || '0') !== '1') {
      return null;
    }
    return ({ phone, code, deliveryId: id }) => {
      // 仅本机开发适配器；生产环境不会把验证码回包给客户端。
      console.log('[sms:console-dev] phone=%s code=%s deliveryId=%s', phone, code, id);
    };
  }
  return null;
}

module.exports = { CODE_TTL_MS, RESEND_MS, MAX_ATTEMPTS,
  requestCode, verifyCode, envSender };
