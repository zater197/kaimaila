/*
 * 本机安全事件记录器。
 *
 * 目标不是把敏感信息写进日志，而是让认证失败、支付回调异常和可疑协议行为
 * 在服务端留下可追溯证据，并同步输出到 stdout，方便以后接入日志采集/告警平台。
 * 运行日志写入 server/data/security-events.jsonl（data/ 已被 gitignore）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LOG_FILE = path.resolve(process.env.KM_SECURITY_LOG
  || path.join(__dirname, 'data', 'security-events.jsonl'));
const ALERT_LOG_FILE = path.resolve(process.env.KM_ALERT_LOG
  || path.join(__dirname, 'data', 'security-alerts.jsonl'));
const MAX_BYTES = 5 * 1024 * 1024;
const ALERT_MAX_BYTES = 2 * 1024 * 1024;
const THROTTLE_MS = 15 * 1000;
const recent = new Map();
const events = [];
const alerts = [];
const alertBuckets = new Map();
const alertLastAt = new Map();
const ALERT_WINDOW_MS = 5 * 60 * 1000;
const ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const ALERT_WEBHOOK_URL = String(process.env.KM_ALERT_WEBHOOK_URL || '').trim();
const ALERT_WEBHOOK_SECRET = String(process.env.KM_ALERT_WEBHOOK_SECRET || '').trim();
const ALERT_WEBHOOK_TIMEOUT_MS = 3000;
const ALERT_RULES = Object.freeze({
  auth_bad_credentials: { threshold: 5, severity: 'critical' },
  auth_rate_limited: { threshold: 2, severity: 'critical' },
  payment_invalid_signature: { threshold: 2, severity: 'critical' },
  user_report: { threshold: 3, severity: 'warn' },
  content_policy_blocked: { threshold: 3, severity: 'critical' },
  content_policy_review: { threshold: 3, severity: 'warn' },
  protocol_oversize: { threshold: 2, severity: 'critical' },
  snapshot_recovered: { threshold: 1, severity: 'critical' },
  snapshot_recovery_failed: { threshold: 1, severity: 'critical' },
  wallet_ledger_inconsistent: { threshold: 1, severity: 'critical' },
  event_outbox_failed: { threshold: 1, severity: 'critical' },
  event_outbox_uncertain: { threshold: 1, severity: 'critical' },
  case_sla_breached: { threshold: 1, severity: 'critical' },
});

function loadPersistedAlerts() {
  try {
    if (!fs.existsSync(ALERT_LOG_FILE)) return;
    const lines = fs.readFileSync(ALERT_LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(-1000)) {
      try {
        const row = JSON.parse(line);
        if (row && row.id && row.type && row.at) alerts.push(row);
      } catch (_) { /* 损坏的一行不影响服务器启动 */ }
    }
  } catch (_) { /* 告警恢复失败不阻塞主业务，下一次新告警仍会尝试落盘 */ }
}

function persistAlert(alert) {
  try {
    fs.mkdirSync(path.dirname(ALERT_LOG_FILE), { recursive: true });
    if (fs.existsSync(ALERT_LOG_FILE) && fs.statSync(ALERT_LOG_FILE).size > ALERT_MAX_BYTES) {
      fs.renameSync(ALERT_LOG_FILE, ALERT_LOG_FILE + '.1');
    }
    fs.appendFileSync(ALERT_LOG_FILE, JSON.stringify(alert) + '\n', 'utf8');
  } catch (error) {
    console.error('[SECURITY_ALERT_WRITE_FAILED]', error.message);
  }
  dispatchAlert(alert);
}

/*
 * 可选的外部告警投递：默认关闭；配置后异步发送，绝不阻塞主业务。
 * webhook 只收到告警摘要和不可逆指纹，不把内部 UID、IP、token 或原始请求带出。
 * 签名覆盖 timestamp.body，接收方必须校验时间窗和 HMAC，避免伪造/重放。
 */
function dispatchAlert(alert) {
  if (!ALERT_WEBHOOK_URL || !ALERT_WEBHOOK_SECRET || typeof globalThis.fetch !== 'function') return;
  let endpoint;
  try { endpoint = new URL(ALERT_WEBHOOK_URL); } catch (_) { return; }
  if (!['http:', 'https:'].includes(endpoint.protocol)) return;
  const timestamp = String(Date.now());
  const payload = JSON.stringify({
    id: String(alert.id || ''),
    at: Number(alert.at) || Date.now(),
    level: String(alert.level || 'critical'),
    type: String(alert.type || 'unknown'),
    count: Number(alert.count) || 0,
    fingerprint: crypto.createHash('sha256').update(String(alert.bucketKey || ''), 'utf8').digest('hex').slice(0, 24),
  });
  const signature = crypto.createHmac('sha256', ALERT_WEBHOOK_SECRET)
    .update(timestamp + '.' + payload, 'utf8').digest('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALERT_WEBHOOK_TIMEOUT_MS);
  Promise.resolve(globalThis.fetch(endpoint.toString(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kaimaila-alert-timestamp': timestamp,
      'x-kaimaila-alert-signature': signature,
      'x-kaimaila-alert-id': String(alert.id || ''),
    },
    body: payload,
    signal: controller.signal,
  })).then((response) => {
    if (!response || !response.ok) {
      console.error('[SECURITY_ALERT_WEBHOOK_FAILED]', response && response.status || 'no_response');
    }
  }).catch((error) => {
    console.error('[SECURITY_ALERT_WEBHOOK_FAILED]', error && error.code === 'ABORT_ERR' ? 'timeout' : error.message);
  }).finally(() => clearTimeout(timer));
}

loadPersistedAlerts();

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8')
    .digest('hex').slice(0, 16);
}

function remoteHash(ws) {
  const address = ws && ws._socket && ws._socket.remoteAddress;
  return address ? digest(address) : '';
}

function safeDetail(detail) {
  const out = {};
  if (!detail || typeof detail !== 'object') return out;
  for (const [key, value] of Object.entries(detail)) {
    // 禁止把密码、token、签名、原始请求体带入安全日志。
    if (/password|token|secret|signature|raw|authorization/i.test(key)) continue;
    if (value == null || typeof value === 'function') continue;
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else out[key] = String(value).slice(0, 180);
  }
  return out;
}

function trackAlert(eventType, level, remote, clean, now) {
  const rule = ALERT_RULES[eventType];
  if (!rule || (level !== 'warn' && level !== 'critical')) return;
  const subject = String(clean.uid || remote || 'global');
  const bucketKey = eventType + ':' + subject;
  const bucket = (alertBuckets.get(bucketKey) || []).filter(at => now - at < ALERT_WINDOW_MS);
  bucket.push(now); alertBuckets.set(bucketKey, bucket);
  const lastAt = alertLastAt.get(bucketKey) || 0;
  if (bucket.length < rule.threshold || now - lastAt <= ALERT_COOLDOWN_MS) return;
  const alert = { id: 'sa_' + crypto.randomBytes(8).toString('hex'), at: now,
    level: rule.severity, type: eventType, bucketKey, count: bucket.length,
    subject: subject === remote ? '' : subject };
  alerts.push(alert); alertLastAt.set(bucketKey, now); persistAlert(alert);
  if (alerts.length > 1000) alerts.splice(0, alerts.length - 1000);
  // 控制台只打印告警摘要；subject/bucketKey 可能包含内部 UID，不进入 stdout。
  console.error('[SECURITY_ALERT]', JSON.stringify({
    id: alert.id, at: alert.at, level: alert.level, type: alert.type, count: alert.count,
  }));
}

function record(type, severity, ws, detail) {
  const eventType = String(type || 'unknown').slice(0, 80);
  const level = ['info', 'warn', 'critical'].includes(severity) ? severity : 'warn';
  const clean = safeDetail(detail);
  const key = level + ':' + eventType + ':' + (clean.uid || remoteHash(ws));
  const now = Date.now();
  const last = recent.get(key) || 0;
  const remote = remoteHash(ws);
  trackAlert(eventType, level, remote, clean, now);
  if (now - last < THROTTLE_MS) return false;
  recent.set(key, now);
  const event = { at: new Date(now).toISOString(), level, type: eventType,
    remote, ...clean };
  events.push(event);
  if (events.length > 5000) events.splice(0, events.length - 5000);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    try {
      if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_BYTES) {
        fs.renameSync(LOG_FILE, LOG_FILE + '.1');
      }
    } catch (_) { /* 日志轮转失败不能影响主业务 */ }
    fs.appendFileSync(LOG_FILE, JSON.stringify(event) + '\n', 'utf8');
  } catch (e) {
    console.error('[SECURITY_LOG_WRITE_FAILED]', e.message);
  }
  const summary = Object.entries(clean).map(([k, v]) => {
    if (/^(uid|userid|accountid|loginid|devicetoken|deviceid)$/i.test(k)) {
      return k + '=hash:' + digest(v);
    }
    return k + '=' + v;
  }).join(' ');
  const line = '[SECURITY][' + level.toUpperCase() + '] ' + eventType
    + (summary ? ' ' + summary : '');
  if (level === 'critical') console.error(line);
  else console.warn(line);
  return true;
}

function recentEvents(limit = 100) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 100));
  return events.slice(-n).reverse().map(x => ({ ...x }));
}

function listAlerts(limit = 100) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 100));
  return alerts.slice(-n).reverse().map(x => ({ ...x }));
}

module.exports = { record, logFile: () => LOG_FILE, recentEvents, listAlerts };
