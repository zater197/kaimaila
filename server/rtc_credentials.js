'use strict';

const crypto = require('crypto');

/**
 * 生成给 WebRTC ICE 使用的 TURN 配置。
 * 优先使用 coturn shared-secret REST 账号：username 带过期时间，credential
 * 由服务端即时计算，服务端不保存临时账号，也不把长期 TURN 密钥发给客户端。
 * 静态账号仅作为本机兼容兜底；公网部署应只配置 TURN_SHARED_SECRET。
 */
function forSession(sessionId, env = process.env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const turnUrl = String(env.TURN_URL || '').trim();
  if (!turnUrl) return { turnUrl: '', turnUser: '', turnCred: '', expiresAt: 0, mode: 'off' };

  const sharedSecret = String(env.TURN_SHARED_SECRET || '');
  if (sharedSecret) {
    const configuredTtl = Number(env.TURN_TTL_SECONDS || 600);
    const ttl = Number.isFinite(configuredTtl) ? Math.min(3600, Math.max(60, Math.floor(configuredTtl))) : 600;
    const expiresAt = nowSeconds + ttl;
    const safeId = String(sessionId || 'guest').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64) || 'guest';
    const turnUser = `${expiresAt}:${safeId}`;
    const turnCred = crypto.createHmac('sha1', sharedSecret).update(turnUser, 'utf8').digest('base64');
    return { turnUrl, turnUser, turnCred, expiresAt, mode: 'shared_secret' };
  }

  return {
    turnUrl,
    turnUser: String(env.TURN_USER || ''),
    turnCred: String(env.TURN_CRED || ''),
    expiresAt: 0,
    mode: 'static_compat',
  };
}

module.exports = { forSession };
