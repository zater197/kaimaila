/* 统一举报写入口：本机落盘，远端模式由 PostgreSQL 事务与 outbox 权威提交。 */
'use strict';

const crypto = require('crypto');
const store = require('./store');
const PublicId = require('./public_id');
const persistence = require('./persistence');

function requestKey(kind, uid, targetRef, rawRequest) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) {
    return 'rp_' + crypto.createHash('sha256')
      .update(`${kind}|${uid}|${targetRef}|${raw}`).digest('hex').slice(0, 40);
  }
  // 旧客户端没有 requestId 时使用一次性键，避免把同一目标后续的独立举报永久合并。
  return 'rp_' + crypto.randomBytes(20).toString('hex');
}

function targetPublicIdOf(targetRef, explicit) {
  if (String(explicit || '').trim()) return String(explicit).trim();
  const target = String(targetRef || '');
  if (target.startsWith('bot_')) return target;
  if (target.startsWith('moment:')) {
    const id = target.slice('moment:'.length);
    const moment = (Array.isArray(store.state.moments) ? store.state.moments : [])
      .find(item => item && String(item.id || '') === id);
    return moment ? (String(moment.from || '').startsWith('bot_')
      ? String(moment.from) : PublicId.publicIdOf(store, moment.from)) : '';
  }
  if (target === 'platform' || target === 'moment' || target.startsWith('room:') || target.startsWith('family:')) return '';
  const knownIds = store.state.platform && store.state.platform.publicIds
    && store.state.platform.publicIds.byUid ? store.state.platform.publicIds.byUid : {};
  if (!knownIds[target] && !store.getProfile(target)) return '';
  return PublicId.publicIdOf(store, target);
}

function applyReportProjection(report) {
  if (!report || !report.reportId) return;
  if (!Array.isArray(store.state.reports)) store.state.reports = [];
  const index = store.state.reports.findIndex(item => item && item.reportId === report.reportId);
  if (index >= 0) store.state.reports[index] = report;
  else {
    store.state.reports.push(report);
    if (store.state.reports.length > 2000) store.state.reports.splice(0, store.state.reports.length - 2000);
  }
}

async function create(uid, targetRef, reason, context, extra = {}, rawRequest, explicitTargetPublicId = '') {
  const actor = String(uid || ''), target = String(targetRef || '');
  if (!actor || !target) return { ok: false, err: '举报对象无效' };
  const meta = extra && typeof extra === 'object' ? extra : {};
  if (persistence.remoteAuthoritative !== true || typeof persistence.atomicReportCreate !== 'function') {
    const report = store.addReport(actor, target, reason, context, {
      ...meta, requestId: rawRequest,
    });
    return { ok: true, reportId: report.reportId, duplicate: !!report.duplicate, report };
  }
  const category = String(meta.category || '');
  const source = String(meta.source || 'user_report');
  const kind = `${source}:${category}`;
  const key = requestKey(kind, actor, target, rawRequest);
  const result = await persistence.atomicReportCreate({
    uid: actor,
    publicId: PublicId.publicIdOf(store, actor),
    targetRef: target,
    targetPublicId: targetPublicIdOf(target, explicitTargetPublicId),
    reason: String(reason || '其他').slice(0, 80),
    context: String(context || '').slice(0, 120),
    roomId: String(meta.roomId || '').slice(0, 64),
    orgId: String(meta.orgId || process.env.KM_ORG_ID || 'kaimaila').slice(0, 64),
    category: category.slice(0, 64), source: source.slice(0, 64),
    risk: String(meta.risk || 'review').slice(0, 32),
    requestKey: key, response: { ok: true, requestId: key }, at: Date.now(),
  });
  if (!result || !result.ok) return result || { ok: false, err: '举报提交失败' };
  applyReportProjection(result.report);
  const response = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : {};
  return { ...response, ok: true, reportId: response.reportId || (result.report && result.report.reportId),
    duplicate: !!result.duplicate, report: result.report || null };
}

module.exports = { create, requestKey, applyReportProjection };
