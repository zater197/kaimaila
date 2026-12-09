/*
 * 后台审计事件模型。
 *
 * 审计只接受结构化元数据：密码、token、签名、原始请求体、原始私聊内容
 * 等字段会被递归丢弃。默认仅驻留内存，接入生产时通过 sink 对接持久化/告警
 * 系统；本模块本身不把审计数据发送给客户端。
 */
'use strict';

const crypto = require('crypto');

const DROP_KEY = /(?:password|passwd|passcode|token|secret|authorization|cookie|signature|privatekey|rawbody|requestbody|rawrequest|privatecontent|privatemessage|dmcontent|chatcontent|messageraw|messagetext)/i;
const PRIVATE_PARENT = /(?:private|directmessage|privatemessage|^dm$|chat|im)/i;
const PRIVATE_VALUE = /(?:content|body|text|message|payload|raw)/i;

function text(value, max = 256) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function id(prefix) {
  if (typeof crypto.randomUUID === 'function') return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/*
 * 返回 undefined 表示字段完全不进入审计事件，而不是写入“已脱敏”的原值。
 * 这样可以避免后续日志采集器、备份或调试输出再次泄漏敏感数据。
 */
function sanitize(value, options = {}, state) {
  const current = state || { seen: new WeakSet(), depth: 0, privateContext: false };
  const key = text(options.key, 128);
  const privateContext = current.privateContext || PRIVATE_PARENT.test(key);
  if (key && DROP_KEY.test(key)) return undefined;
  if (privateContext && key && PRIVATE_VALUE.test(key)) return undefined;
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.slice(0, 512);
  if (typeof value === 'bigint') return String(value).slice(0, 128);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (current.depth >= 5) return '[TRUNCATED]';
  if (current.seen.has(value)) return '[CIRCULAR]';
  current.seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitize(item, {}, {
      seen: current.seen, depth: current.depth + 1, privateContext,
    })).filter((item) => item !== undefined);
  }
  if (!isPlainObject(value)) return text(Object.prototype.toString.call(value), 128);

  const output = {};
  for (const [childKey, childValue] of Object.entries(value).slice(0, 100)) {
    const clean = sanitize(childValue, { key: childKey }, {
      seen: current.seen, depth: current.depth + 1, privateContext,
    });
    if (clean !== undefined) output[childKey] = clean;
  }
  return output;
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

class AuditLog {
  constructor(options = {}) {
    this.maxEntries = Math.max(100, Math.min(100000, Number(options.maxEntries) || 10000));
    this.clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
    this.idFactory = typeof options.idFactory === 'function' ? options.idFactory : () => id('audit');
    this.sink = typeof options.sink === 'function' ? options.sink : null;
    this.events = [];
  }

  append(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const actor = source.actor && typeof source.actor === 'object' ? source.actor : {};
    const event = {
      eventId: text(source.eventId, 160) || this.idFactory(),
      at: new Date(Number(source.at || this.clock())).toISOString(),
      action: text(source.action || source.type, 128) || 'unknown',
      result: text(source.result, 64) || 'success',
      requestId: text(source.requestId, 160),
      actorId: text(source.actorId || actor.adminId || actor.id, 128),
      actorRoles: Array.isArray(source.actorRoles || actor.roles)
        ? [...new Set((source.actorRoles || actor.roles).map((role) => text(role, 64)).filter(Boolean))].slice(0, 20)
        : [],
      targetType: text(source.targetType || (source.target && source.target.type), 64),
      targetId: text(source.targetId || (source.target && (source.target.id || source.target.resourceId)), 160),
      metadata: sanitize(source.metadata || {}, { key: 'metadata' }) || {},
    };
    const clean = sanitize(event) || {};
    this.events.push(clean);
    if (this.events.length > this.maxEntries) this.events.splice(0, this.events.length - this.maxEntries);
    if (this.sink) {
      try { this.sink(clone(clean)); } catch (_) { /* 审计 sink 故障不能阻断业务 */ }
    }
    return clone(clean);
  }

  record(action, detail = {}) {
    return this.append({ ...detail, action });
  }

  query(filter = {}) {
    const source = filter && typeof filter === 'object' ? filter : {};
    const limit = Math.max(1, Math.min(1000, Number(source.limit) || 100));
    const result = this.events.filter((event) => {
      if (source.action && event.action !== String(source.action)) return false;
      if (source.actorId && event.actorId !== String(source.actorId)) return false;
      if (source.targetType && event.targetType !== String(source.targetType)) return false;
      if (source.targetId && event.targetId !== String(source.targetId)) return false;
      if (source.after && Date.parse(event.at) < Number(source.after)) return false;
      if (source.before && Date.parse(event.at) > Number(source.before)) return false;
      return true;
    });
    return clone(result.slice(-limit).reverse());
  }

  all() { return clone(this.events); }
  count() { return this.events.length; }
  clear() { this.events.length = 0; }
}

const defaultLog = new AuditLog();

module.exports = {
  AuditLog,
  sanitize,
  create: (options) => new AuditLog(options),
  append: (event) => defaultLog.append(event),
  record: (action, detail) => defaultLog.record(action, detail),
  query: (filter) => defaultLog.query(filter),
  all: () => defaultLog.all(),
  count: () => defaultLog.count(),
  defaultLog,
};
