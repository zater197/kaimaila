/*
 * 首页推广位：服务端权威的轻量内容编排。
 *
 * 设计边界：
 * 1. 运营只能发布受控字段，客户端不接收任意 HTML、脚本或外链。
 * 2. 点击目标只能是房间、成长中心或房间目录，避免把首页变成链接堆。
 * 3. 曝光/点击按用户和自然日去重，避免刷量污染运营数据。
 */
'use strict';

const crypto = require('crypto');

const ACTIONS = new Set(['rooms', 'growth', 'room']);
const EVENTS = new Set(['impression', 'click']);
const PLACEMENTS = new Set(['home_banner', 'room_quicklinks']);

function text(value, max = 128) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function safeId(value) {
  return text(value, 64).replace(/[^A-Za-z0-9_-]/g, '');
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function makeId() {
  return 'promo_' + crypto.randomBytes(8).toString('hex');
}

function makePromotionEngine(state = {}) {
  if (!state || typeof state !== 'object') state = {};
  if (!state.promotions || typeof state.promotions !== 'object' || Array.isArray(state.promotions)) {
    state.promotions = {};
  }
  if (!state.metrics || typeof state.metrics !== 'object' || Array.isArray(state.metrics)) state.metrics = {};
  if (!state.dedupe || typeof state.dedupe !== 'object' || Array.isArray(state.dedupe)) state.dedupe = {};

  function get(id) {
    return state.promotions[safeId(id)] || null;
  }

  function validate(input = {}) {
    const actionType = text(input.actionType || input.action || 'rooms', 24);
    if (!ACTIONS.has(actionType)) return { err: '推广动作不受支持' };
    const placement = text(input.placement || 'home_banner', 32);
    if (!PLACEMENTS.has(placement)) return { err: '推广展示位置不受支持' };
    const title = text(input.title, 28);
    if (!title) return { err: '推广标题不能为空' };
    const subtitle = text(input.subtitle || input.description, 64);
    const startsAt = Number(input.startsAt || Date.now());
    const endsAt = Number(input.endsAt || (startsAt + 86400000));
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
      return { err: '推广时间范围无效' };
    }
    if (endsAt - startsAt > 90 * 86400000) return { err: '推广最长不能超过90天' };
    const roomId = actionType === 'room' ? text(input.roomId, 32) : '';
    if (actionType === 'room' && !roomId) return { err: '房间推广必须绑定房间' };
    return {
      title,
      subtitle,
      badge: text(input.badge || '推荐', 12),
      actionType,
      placement,
      roomId,
      accent: /^#[0-9A-Fa-f]{6}$/.test(String(input.accent || '')) ? String(input.accent) : '#2FE6A7',
      startsAt,
      endsAt,
      priority: Math.max(-100, Math.min(100, Math.trunc(Number(input.priority) || 0))),
      tenantId: text(input.tenantId, 64),
      orgId: text(input.orgId, 64),
    };
  }

  function publish(input = {}, now = Date.now()) {
    const id = safeId(input.id) || makeId();
    if (!id) return { ok: false, err: '推广 ID 无效' };
    const valid = validate(input);
    if (valid.err) return { ok: false, err: valid.err };
    const old = state.promotions[id];
    if (old && old.status === 'published') return { ok: false, err: '推广 ID 已存在且仍在发布' };
    const row = {
      ...valid,
      id,
      version: Number(old && old.version || 0) + 1,
      status: 'published',
      createdAt: old && old.createdAt || now,
      publishedAt: now,
      archivedAt: 0,
    };
    state.promotions[id] = row;
    if (!state.metrics[id]) state.metrics[id] = { impressions: 0, clicks: 0, lastAt: 0 };
    return { ok: true, promotion: clone(row) };
  }

  function archive(id, now = Date.now()) {
    const row = get(id);
    if (!row) return { ok: false, err: '推广不存在' };
    if (row.status !== 'archived') {
      row.status = 'archived';
      row.archivedAt = now;
    }
    return { ok: true, promotion: clone(row) };
  }

  function isLive(row, now = Date.now()) {
    return !!row && row.status === 'published' && now >= Number(row.startsAt) && now <= Number(row.endsAt);
  }

  function publicView(row) {
    return {
      id: row.id,
      placement: PLACEMENTS.has(row.placement) ? row.placement : 'home_banner',
      title: row.title,
      subtitle: row.subtitle,
      badge: row.badge,
      actionType: row.actionType,
      roomId: row.roomId,
      accent: row.accent,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      version: row.version,
    };
  }

  function home(uid, options = {}) {
    const now = Number(options.now || Date.now());
    const tenantId = text(options.tenantId, 64);
    const orgId = text(options.orgId, 64);
    const placement = text(options.placement || 'home_banner', 32);
    if (!PLACEMENTS.has(placement)) return [];
    return Object.values(state.promotions)
      .filter(row => isLive(row, now))
      .filter(row => (PLACEMENTS.has(row.placement) ? row.placement : 'home_banner') === placement)
      .filter(row => !row.tenantId || !tenantId || row.tenantId === tenantId)
      .filter(row => !row.orgId || !orgId || row.orgId === orgId)
      .sort((a, b) => Number(b.priority) - Number(a.priority) || Number(b.publishedAt) - Number(a.publishedAt))
      .slice(0, 3)
      .map(publicView);
  }

  function track(uid, id, event, now = Date.now(), options = {}) {
    if (now && typeof now === 'object') { options = now; now = Date.now(); }
    const userId = text(uid, 128);
    const promotionId = safeId(id);
    const type = text(event, 24);
    const row = get(promotionId);
    const placement = text(options.placement, 32);
    const version = Number(options.version || 0);
    const rowPlacement = row && PLACEMENTS.has(row.placement) ? row.placement : 'home_banner';
    if (!userId || !row || !EVENTS.has(type) || !isLive(row, now)
        || (placement && (!PLACEMENTS.has(placement) || placement !== rowPlacement))
        || (version > 0 && version !== Number(row.version || 1))) {
      return { ok: false, err: '推广事件无效' };
    }
    const day = dayKey(now);
    const userDay = state.dedupe[day] || (state.dedupe[day] = {});
    const userEvents = userDay[userId] || (userDay[userId] = {});
    const key = promotionId + ':' + type;
    if (userEvents[key]) return { ok: true, duplicate: true };
    userEvents[key] = now;
    const metric = state.metrics[promotionId] || (state.metrics[promotionId] = { impressions: 0, clicks: 0, lastAt: 0 });
    metric[type === 'click' ? 'clicks' : 'impressions'] += 1;
    metric.lastAt = now;
    // 只保留最近 8 天去重键，避免一个小功能无限膨胀快照。
    for (const keyDay of Object.keys(state.dedupe)) {
      if (keyDay < dayKey(now - 8 * 86400000)) delete state.dedupe[keyDay];
    }
    return { ok: true, duplicate: false, event: type };
  }

  function list(filter = {}) {
    const tenantId = text(filter.tenantId, 64);
    const orgId = text(filter.orgId, 64);
    return Object.values(state.promotions)
      .filter(row => !tenantId || !row.tenantId || row.tenantId === tenantId)
      .filter(row => !orgId || !row.orgId || row.orgId === orgId)
      .sort((a, b) => Number(b.publishedAt || b.createdAt) - Number(a.publishedAt || a.createdAt))
      .map(row => ({ ...clone(row), metrics: clone(state.metrics[row.id] || { impressions: 0, clicks: 0, lastAt: 0 }) }));
  }

  return { state, get, publish, archive, home, track, list, isLive, publicView };
}

module.exports = { makePromotionEngine, ACTIONS, EVENTS, PLACEMENTS };
