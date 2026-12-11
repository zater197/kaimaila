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
const ALERT_DELIVERY_FILE = path.resolve(process.env.KM_ALERT_DELIVERY_FILE
  || path.join(path.dirname(ALERT_LOG_FILE), path.basename(ALERT_LOG_FILE, path.extname(ALERT_LOG_FILE)) + '.delivery.json'));
const MAX_BYTES = 5 * 1024 * 1024;
const ALERT_MAX_BYTES = 2 * 1024 * 1024;
const THROTTLE_MS = 15 * 1000;
const recent = new Map();
const events = [];
const alerts = [];
const alertBuckets = new Map();
const alertLastAt = new Map();
const alertDeliveries = new Map();
const deliveryTimers = new Map();
const deliveriesInFlight = new Set();
const ALERT_WINDOW_MS = 5 * 60 * 1000;
const ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const ALERT_WEBHOOK_URL = String(process.env.KM_ALERT_WEBHOOK_URL || '').trim();
const ALERT_WEBHOOK_SECRET = String(process.env.KM_ALERT_WEBHOOK_SECRET || '').trim();
const ALERT_WEBHOOK_TIMEOUT_MS = 3000;
const ALERT_RETRY_DELAYS_MS = [1000, 5000, 30000, 120000, 600000, 900000];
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
  wallet_ledger_legacy_unverifiable: { threshold: 1, severity: 'warn' },
  wallet_audit_failed: { threshold: 1, severity: 'critical' },
  wallet_audit_baseline_missing: { threshold: 1, severity: 'warn' },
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

function loadDeliveryState() {
  try {
    if (!fs.existsSync(ALERT_DELIVERY_FILE)) return;
    const snapshot = JSON.parse(fs.readFileSync(ALERT_DELIVERY_FILE, 'utf8'));
    if (!snapshot || snapshot.version !== 1 || !snapshot.deliveries
        || typeof snapshot.deliveries !== 'object') return;
    for (const [id, raw] of Object.entries(snapshot.deliveries)) {
      if (!/^sa_[a-f0-9]{16}$/.test(id) || !raw || typeof raw !== 'object') continue;
      const status = ['pending', 'delivered'].includes(raw.status) ? raw.status : '';
      if (!status) continue;
      alertDeliveries.set(id, {
        status,
        attempt: Math.max(0, Math.min(100000, Number(raw.attempt) || 0)),
        nextAt: Math.max(0, Number(raw.nextAt) || 0),
        lastAttemptAt: Math.max(0, Number(raw.lastAttemptAt) || 0),
        deliveredAt: Math.max(0, Number(raw.deliveredAt) || 0),
        lastError: String(raw.lastError || '').slice(0, 48),
        lastHttpStatus: Math.max(0, Math.min(999, Number(raw.lastHttpStatus) || 0)),
        at: Math.max(0, Number(raw.at) || 0),
        level: String(raw.level || '').slice(0, 24),
        type: String(raw.type || '').slice(0, 80),
        count: Math.max(0, Math.min(1000000, Number(raw.count) || 0)),
        fingerprint: /^[a-f0-9]{24}$/.test(String(raw.fingerprint || '')) ? raw.fingerprint : '',
      });
    }
  } catch (error) {
    console.error('[SECURITY_ALERT_DELIVERY_STATE_READ_FAILED]', error && error.code || 'invalid_state');
  }
}

function trimDeliveredHistory() {
  if (alertDeliveries.size <= 1500) return;
  for (const [id, row] of alertDeliveries.entries()) {
    if (alertDeliveries.size <= 1000) break;
    if (row.status === 'delivered') alertDeliveries.delete(id);
  }
}

function persistDeliveryState() {
  let fd = null;
  const temp = ALERT_DELIVERY_FILE + '.tmp';
  try {
    fs.mkdirSync(path.dirname(ALERT_DELIVERY_FILE), { recursive: true });
    trimDeliveredHistory();
    const deliveries = Object.fromEntries(alertDeliveries.entries());
    const serialized = JSON.stringify({ version: 1, updatedAt: Date.now(), deliveries });
    fd = fs.openSync(temp, 'w');
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.renameSync(temp, ALERT_DELIVERY_FILE);
    return true;
  } catch (error) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch (_) {}
    console.error('[SECURITY_ALERT_DELIVERY_STATE_WRITE_FAILED]', error && error.code || 'write_failed');
    return false;
  }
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
  alertDeliveries.set(alert.id, {
    status: 'pending', attempt: 0, nextAt: Date.now(), lastAttemptAt: 0,
    deliveredAt: 0, lastError: '', lastHttpStatus: 0,
    at: Number(alert.at) || Date.now(), level: String(alert.level || 'critical'),
    type: String(alert.type || 'unknown'), count: Number(alert.count) || 0,
    fingerprint: crypto.createHash('sha256').update(String(alert.bucketKey || ''), 'utf8').digest('hex').slice(0, 24),
  });
  persistDeliveryState();
  scheduleDelivery(alert, 0);
}

/*
 * 可选的外部告警投递：默认关闭；配置后异步发送，绝不阻塞主业务。
 * webhook 只收到告警摘要和不可逆指纹，不把内部 UID、IP、token 或原始请求带出。
 * 签名覆盖 timestamp.body，接收方必须校验时间窗和 HMAC，避免伪造/重放。
 */
function webhookEndpoint() {
  if (!ALERT_WEBHOOK_URL || !ALERT_WEBHOOK_SECRET || typeof globalThis.fetch !== 'function') {
    return { error: 'webhook_not_configured' };
  }
  let endpoint;
  try { endpoint = new URL(ALERT_WEBHOOK_URL); } catch (_) { return { error: 'invalid_endpoint' }; }
  const loopback = endpoint.hostname === 'localhost' || endpoint.hostname === '::1'
    || /^127(?:\.\d{1,3}){3}$/.test(endpoint.hostname);
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) {
    return { error: 'https_required' };
  }
  return { endpoint };
}

function retryDelay(attempt) {
  return ALERT_RETRY_DELAYS_MS[Math.min(Math.max(0, attempt - 1), ALERT_RETRY_DELAYS_MS.length - 1)];
}

function scheduleDelivery(alert, delayMs) {
  const current = alertDeliveries.get(alert.id);
  if (!current || current.status === 'delivered' || deliveryTimers.has(alert.id)
      || deliveriesInFlight.has(alert.id)) return;
  const route = webhookEndpoint();
  if (route.error) {
    current.lastError = route.error;
    current.nextAt = 0;
    persistDeliveryState();
    return;
  }
  const timer = setTimeout(() => {
    deliveryTimers.delete(alert.id);
    deliverAlert(alert);
  }, Math.max(0, Number(delayMs) || 0));
  if (typeof timer.unref === 'function') timer.unref();
  deliveryTimers.set(alert.id, timer);
}

async function deliverAlert(alert) {
  const current = alertDeliveries.get(alert.id);
  if (!current || current.status === 'delivered' || deliveriesInFlight.has(alert.id)) return;
  const route = webhookEndpoint();
  if (route.error) {
    current.lastError = route.error;
    current.nextAt = 0;
    persistDeliveryState();
    return;
  }
  deliveriesInFlight.add(alert.id);
  const attempt = current.attempt + 1;
  const startedAt = Date.now();
  current.status = 'pending';
  current.attempt = attempt;
  current.lastAttemptAt = startedAt;
  current.nextAt = startedAt + retryDelay(attempt);
  current.lastError = '';
  current.lastHttpStatus = 0;
  persistDeliveryState(); // 写盘后再发，进程重启时可以恢复待投任务。

  const timestamp = String(Date.now());
  const payload = JSON.stringify({
    id: String(alert.id || ''),
    at: Number(alert.at) || Date.now(),
    level: String(alert.level || 'critical'),
    type: String(alert.type || 'unknown'),
    count: Number(alert.count) || 0,
    fingerprint: String(alert.fingerprint || '') || crypto.createHash('sha256')
      .update(String(alert.bucketKey || ''), 'utf8').digest('hex').slice(0, 24),
  });
  const signature = crypto.createHmac('sha256', ALERT_WEBHOOK_SECRET)
    .update(timestamp + '.' + payload, 'utf8').digest('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ALERT_WEBHOOK_TIMEOUT_MS);
  try {
    const response = await globalThis.fetch(route.endpoint.toString(), {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-kaimaila-alert-timestamp': timestamp,
        'x-kaimaila-alert-signature': signature,
        'x-kaimaila-alert-id': String(alert.id || ''),
      },
      body: payload,
      signal: controller.signal,
    });
    current.lastHttpStatus = Number(response && response.status) || 0;
    if (response && response.body && !response.bodyUsed) {
      try { await response.body.cancel(); } catch (_) { /* 响应体不参与业务判断 */ }
    }
    if (!response || !response.ok) throw Object.assign(new Error('webhook rejected'), { code: 'http_' + current.lastHttpStatus });
    current.status = 'delivered';
    current.deliveredAt = Date.now();
    current.nextAt = 0;
    current.lastError = '';
    persistDeliveryState();
  } catch (error) {
    current.status = 'pending';
    current.lastError = error && error.name === 'AbortError' ? 'timeout'
      : /^http_\d{3}$/.test(String(error && error.code || '')) ? error.code
        : error && error.code === 'ENOTFOUND' ? 'dns_error' : 'network_error';
    current.nextAt = Date.now() + retryDelay(attempt);
    persistDeliveryState();
    console.error('[SECURITY_ALERT_WEBHOOK_FAILED]', JSON.stringify({
      id: alert.id, attempt, error: current.lastError, httpStatus: current.lastHttpStatus,
    }));
  } finally {
    clearTimeout(timer);
    deliveriesInFlight.delete(alert.id);
  }
  if (current.status !== 'delivered') scheduleDelivery(alert, Math.max(0, current.nextAt - Date.now()));
}

loadPersistedAlerts();
loadDeliveryState();
for (const alert of alerts) {
  const delivery = alertDeliveries.get(alert.id);
  // Alerts from before the durable queue cannot be safely replayed: the receiver may
  // already have accepted them. Only explicit pending records are retried.
  if (delivery && delivery.status === 'pending') {
    scheduleDelivery(alert, Math.max(0, delivery.nextAt - Date.now()));
  }
}
const restoredAlertIds = new Set(alerts.map(row => row.id));
for (const [id, delivery] of alertDeliveries.entries()) {
  if (delivery.status !== 'pending' || restoredAlertIds.has(id)
      || !delivery.type || !delivery.fingerprint) continue;
  scheduleDelivery({ id, at: delivery.at, level: delivery.level || 'critical',
    type: delivery.type, count: delivery.count, fingerprint: delivery.fingerprint },
  Math.max(0, delivery.nextAt - Date.now()));
}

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

function deliveryStatus(alertId) {
  const row = alertDeliveries.get(String(alertId || ''));
  if (!row) return { status: 'unknown', attempt: 0, nextAt: 0, deliveredAt: 0, lastError: '' };
  return { status: row.status, attempt: row.attempt, nextAt: row.nextAt,
    deliveredAt: row.deliveredAt, lastError: row.lastError };
}

module.exports = { record, logFile: () => LOG_FILE, recentEvents, listAlerts, deliveryStatus };
