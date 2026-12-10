/*
 * 用户处罚策略：只在服务端判定，文字禁言覆盖所有文字发布入口；临时冻结
 * 保留申诉和客服通道。语音媒体是端到端直连，本策略不声称可切断已建立音频流。
 */
'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_DURATION_MS = 60 * 1000;
const MAX_DURATION_MS = 7 * DAY_MS;
const TEXT_MESSAGE_TYPES = new Set([
  'chat', 'dm_send', 'moment_post', 'moment_comment', 'family_chat_send',
  'room_announcement_set', 'ww_speak', 'ww_wolf_chat',
]);
const SUSPENDED_ALLOWLIST = new Set([
  'appeal_create', 'support_ticket_create',
  'account_delete_request', 'account_delete_cancel', 'account_delete_status',
  'notifications', 'notifications_read',
]);

function text(value, max = 128) { return String(value == null ? '' : value).trim().slice(0, max); }

function rowsOf(store) {
  if (!store || !store.state) throw new Error('用户处罚存储不可用');
  const platform = store.state.platform || (store.state.platform = {});
  if (!platform.userRestrictions || typeof platform.userRestrictions !== 'object'
      || Array.isArray(platform.userRestrictions)) platform.userRestrictions = {};
  if (!platform.userRestrictions.byUid || typeof platform.userRestrictions.byUid !== 'object'
      || Array.isArray(platform.userRestrictions.byUid)) platform.userRestrictions.byUid = {};
  return platform.userRestrictions.byUid;
}

function current(store, uid, at = Date.now()) {
  const id = text(uid, 128);
  if (!id) return { textMuted: false, accountSuspended: false, textMutedUntil: 0, suspendedUntil: 0 };
  const row = rowsOf(store)[id] || {};
  const textMutedUntil = Number(row.textMutedUntil) || 0;
  const suspendedUntil = Number(row.suspendedUntil) || 0;
  return {
    textMuted: textMutedUntil > at,
    accountSuspended: suspendedUntil > at,
    textMutedUntil,
    suspendedUntil,
  };
}

function gateMessage(store, uid, messageType, at = Date.now()) {
  const state = current(store, uid, at);
  const kind = text(messageType, 64);
  if (state.accountSuspended && !SUSPENDED_ALLOWLIST.has(kind)) {
    return { allowed: false, code: 'account_suspended',
      msg: '账号处于临时限制中，可提交申诉或联系客服' };
  }
  if (state.textMuted && TEXT_MESSAGE_TYPES.has(kind)) {
    return { allowed: false, code: 'user_text_muted', msg: '当前账号处于文字禁言中' };
  }
  return { allowed: true };
}

function apply(store, uid, action, input = {}) {
  const id = text(uid, 128);
  const verb = text(action, 32).toLowerCase();
  const reportId = text(input.reportId, 128);
  const actorId = text(input.actor && input.actor.adminId, 128);
  const at = Number(input.at) > 0 ? Number(input.at) : Date.now();
  if (!id || !reportId || !actorId) return { ok: false, msg: '处罚对象或审计关联无效' };
  if (!['warn', 'mute', 'block'].includes(verb)) return { ok: false, msg: '用户处置动作无效' };
  const table = rowsOf(store);
  const previous = table[id] && typeof table[id] === 'object' ? table[id] : {};

  if (verb === 'warn') {
    if (!store || typeof store.notify !== 'function') return { ok: false, msg: '用户通知服务未连接' };
    if (previous.lastWarningReportId === reportId) {
      return { ok: true, action: verb, reportId, appliedAt: Number(previous.lastWarningAt) || at, duplicate: true };
    }
    store.notify(id, 'system', { reportId, createdAt: at,
      title: '平台已根据举报完成核查，请遵守社区规范' });
    table[id] = { ...previous, lastWarningReportId: reportId, lastWarningAt: at,
      lastWarningActorId: actorId };
    if (typeof store.saveSoon === 'function') store.saveSoon();
    return { ok: true, action: verb, reportId, appliedAt: at };
  }

  const requested = Number(input.durationMs);
  const durationMs = Number.isFinite(requested) && requested > 0
    ? Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, Math.trunc(requested))) : DAY_MS;
  const reportKeyField = verb === 'mute' ? 'textMuteReportId' : 'suspensionReportId';
  const expiresField = verb === 'mute' ? 'textMutedUntil' : 'suspendedUntil';
  const durationField = verb === 'mute' ? 'textMuteDurationMs' : 'suspensionDurationMs';
  if (previous[reportKeyField] === reportId) {
    return { ok: true, action: verb, reportId, appliedAt: Number(verb === 'mute'
      ? previous.textMuteAt : previous.suspendedAt) || at,
    durationMs: Number(previous[durationField]) || durationMs,
    until: Number(previous[expiresField]) || at + durationMs, duplicate: true };
  }
  const until = Math.max(Number(verb === 'mute' ? previous.textMutedUntil : previous.suspendedUntil) || 0,
    at + durationMs);
  if (verb === 'mute') {
    table[id] = { ...previous, textMutedUntil: until, textMuteDurationMs: durationMs, textMuteReportId: reportId,
      textMuteActorId: actorId, textMuteAt: at };
  } else {
    table[id] = { ...previous, suspendedUntil: until, suspensionDurationMs: durationMs, suspensionReportId: reportId,
      suspensionActorId: actorId, suspendedAt: at };
  }
  const title = verb === 'mute' ? `账号已被文字禁言至 ${new Date(until).toLocaleString()}`
    : `账号已被临时限制至 ${new Date(until).toLocaleString()}，可提交申诉或联系客服`;
  if (typeof store.notify === 'function') store.notify(id, 'system', { reportId, createdAt: at, title });
  if (typeof store.saveSoon === 'function') store.saveSoon();
  return { ok: true, action: verb, reportId, appliedAt: at, durationMs, until };
}

module.exports = { DAY_MS, MIN_DURATION_MS, MAX_DURATION_MS, TEXT_MESSAGE_TYPES,
  SUSPENDED_ALLOWLIST, current, gateMessage, apply };
