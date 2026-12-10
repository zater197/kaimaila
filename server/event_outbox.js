/*
 * 本机事件 outbox。
 *
 * 本机送礼会先把余额、双方流水、订单和 eventOutbox 写入同一原子快照，
 * 再同步派发给平台监听器。成功会标记 done；监听器异常进入 retry；进程在
 * processing 状态退出时，重启只能标记 uncertain 并告警，不能盲目重放，
 * 因为旧 JSON 快照无法证明“部分副作用是否已经完成”。正式数据库仍需
 * 在同一事务中写业务单、outbox 和幂等约束。
 */
'use strict';

const crypto = require('crypto');

function storeRef() { return require('./store'); }
function eventsRef() { return require('./events'); }
function securityRef() { return require('./security_log'); }

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8')
    .digest('hex').slice(0, 24);
}

function platform(targetStore = null) {
  const store = targetStore || storeRef();
  const p = store.state.platform || (store.state.platform = {});
  if (!p.eventOutbox || typeof p.eventOutbox !== 'object' || Array.isArray(p.eventOutbox)) {
    p.eventOutbox = {};
  }
  return p;
}

function clone(value) {
  try { return JSON.parse(JSON.stringify(value == null ? {} : value)); } catch (_) { return {}; }
}

function safePayload(payload) {
  const source = clone(payload);
  if (source && typeof source === 'object') {
    delete source.token;
    delete source.deviceToken;
    delete source.signature;
    delete source.raw;
  }
  return source;
}

function refOf(payload) { return text(payload && payload.eventRef, 192); }

function get(eventRef) {
  const ref = text(eventRef, 192);
  return ref ? platform().eventOutbox[ref] || null : null;
}

function trim() {
  const outbox = platform().eventOutbox;
  const refs = Object.keys(outbox);
  if (refs.length <= 5000) return;
  const removable = refs.filter(ref => ['done', 'uncertain'].includes(String(outbox[ref].status || '')))
    .sort((a, b) => (Number(outbox[a].updatedAt) || 0) - (Number(outbox[b].updatedAt) || 0));
  for (const ref of removable.slice(0, Math.max(0, refs.length - 5000))) delete outbox[ref];
}

function enqueue(type, payload) {
  const eventRef = refOf(payload);
  if (!eventRef) return { ok: false, err: 'event_ref_required' };
  const outbox = platform().eventOutbox;
  const existing = outbox[eventRef];
  if (existing) return { ok: true, duplicate: true, entry: { ...existing } };
  const now = Date.now();
  const entry = {
    eventRef,
    eventRefHash: digest(eventRef),
    type: text(type, 64),
    status: 'pending',
    payload: safePayload(payload),
    attempts: 0,
    createdAt: now,
    updatedAt: now,
    lastErrorHash: '',
  };
  outbox[eventRef] = entry;
  trim();
  storeRef().saveSoon();
  return { ok: true, duplicate: false, entry: { ...entry } };
}

function setProcessing(eventRef) {
  const entry = get(eventRef);
  if (!entry) return false;
  entry.status = 'processing';
  entry.attempts = Math.max(0, Number(entry.attempts) || 0) + 1;
  entry.updatedAt = Date.now();
  storeRef().saveSoon();
  return true;
}

function complete(eventRef) {
  const entry = get(eventRef);
  if (!entry) return false;
  entry.status = 'done';
  entry.completedAt = Date.now();
  entry.updatedAt = entry.completedAt;
  entry.lastErrorHash = '';
  trim();
  storeRef().saveSoon();
  return true;
}

function fail(eventRef, error) {
  const entry = get(eventRef);
  if (!entry) return false;
  entry.status = 'retry';
  entry.updatedAt = Date.now();
  entry.lastErrorHash = digest(error && error.stack || error && error.message || error || 'unknown');
  try {
    securityRef().record('event_outbox_failed', 'critical', null, {
      eventRefHash: entry.eventRefHash, eventType: entry.type, attempts: entry.attempts,
    });
  } catch (_) {}
  storeRef().saveSoon();
  return true;
}

function markUncertain(entry) {
  if (!entry || entry.status !== 'processing') return false;
  entry.status = 'uncertain';
  entry.updatedAt = Date.now();
  try {
    securityRef().record('event_outbox_uncertain', 'critical', null, {
      eventRefHash: entry.eventRefHash || digest(entry.eventRef),
      eventType: entry.type, attempts: entry.attempts,
    });
  } catch (_) {}
  return true;
}

function publish(type, payload) {
  const queued = enqueue(type, payload);
  if (!queued.ok) {
    try { eventsRef().emit(type, payload); } catch (_) {}
    return { ok: false, durable: false, err: queued.err };
  }
  const entry = queued.entry;
  if (queued.duplicate) {
    return { ok: entry.status === 'done', durable: true, duplicate: true, status: entry.status };
  }
  setProcessing(entry.eventRef);
  eventsRef().emit(type, payload);
  const current = get(entry.eventRef);
  return { ok: !!current && current.status === 'done', durable: true,
    status: current ? current.status : 'missing' };
}

function recoverPending() {
  const outbox = platform().eventOutbox;
  let resumed = 0;
  let uncertain = 0;
  for (const entry of Object.values(outbox)) {
    if (!entry || !entry.eventRef) continue;
    if (entry.status === 'processing') {
      if (markUncertain(entry)) uncertain += 1;
      continue;
    }
    if (!['pending', 'retry'].includes(entry.status)) continue;
    setProcessing(entry.eventRef);
    eventsRef().emit(entry.type, clone(entry.payload));
    resumed += 1;
  }
  if (resumed || uncertain) storeRef().saveSoon();
  return { ok: true, resumed, uncertain };
}

function list(filter = {}, targetStore = null) {
  const status = text(filter.status, 32);
  const limit = Math.max(1, Math.min(500, Math.trunc(Number(filter.limit) || 100)));
  return Object.values(platform(targetStore).eventOutbox)
    .filter(row => row && (!status || row.status === status))
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, limit)
    .map(row => ({
      eventRefHash: row.eventRefHash || digest(row.eventRef), type: row.type,
      status: row.status, attempts: Number(row.attempts) || 0,
      createdAt: Number(row.createdAt) || 0, updatedAt: Number(row.updatedAt) || 0,
      completedAt: Number(row.completedAt) || 0, lastErrorHash: row.lastErrorHash || '',
    }));
}

module.exports = { enqueue, publish, complete, fail, recoverPending, list, get };
