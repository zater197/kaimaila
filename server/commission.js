/*
 * 销售归因与提成账本（支付接入前的独立领域模块）。
 * 金额使用整数最小单位；订单只有过退款冻结期后才可释放提成。
 * 本模块不接支付、不发钱，只产出可供财务审批的账本状态。
 */
'use strict';

function makeCommission(state = {}) {
  if (!state.attributions || typeof state.attributions !== 'object') state.attributions = {};
  if (!state.plans || typeof state.plans !== 'object') state.plans = {};
  if (!state.entries || typeof state.entries !== 'object') state.entries = {};
  if (!state.orderIndex || typeof state.orderIndex !== 'object') state.orderIndex = {};

  const planOf = agentId => state.plans[String(agentId)] || state.plans.default
    || { id: 'default', rateBps: 0, holdMs: 7 * 24 * 3600 * 1000, enabled: false };

  function setPlan(agentId, plan) {
    const key = String(agentId || 'default');
    const rateBps = Math.max(0, Math.min(10000, Math.floor(Number(plan && plan.rateBps) || 0)));
    state.plans[key] = { id: key, rateBps, holdMs: Math.max(0, Math.floor(Number(plan && plan.holdMs) || 0)), enabled: plan && plan.enabled !== false };
    return state.plans[key];
  }

  function bind(agentId, userId, code, now = Date.now()) {
    const a = String(agentId || ''), u = String(userId || '');
    if (!a || !u || a === u) return { ok: false, err: '不能绑定本人' };
    if (state.attributions[u]) return { ok: false, err: '用户已经绑定归因' };
    const plan = planOf(a);
    if (!plan.enabled) return { ok: false, err: '销售计划未启用' };
    state.attributions[u] = { userId: u, agentId: a, code: String(code || '').slice(0, 64), at: now };
    return { ok: true, attribution: state.attributions[u] };
  }

  function order(orderId, userId, gross, now = Date.now()) {
    const oid = String(orderId || ''), uid = String(userId || '');
    const amount = Math.max(0, Math.floor(Number(gross) || 0));
    if (!oid || !uid || amount <= 0) return { ok: false, err: '订单参数无效' };
    if (state.orderIndex[oid]) return { ok: false, err: '订单已经入账' };
    const attr = state.attributions[uid];
    if (!attr) return { ok: false, err: '没有销售归因' };
    const plan = planOf(attr.agentId);
    if (!plan.enabled || plan.rateBps <= 0) return { ok: false, err: '销售计划未启用' };
    const commission = Math.floor(amount * plan.rateBps / 10000);
    const id = 'ce_' + oid;
    state.entries[id] = { id, orderId: oid, userId: uid, agentId: attr.agentId,
      gross: amount, commission, status: 'pending', createdAt: now,
      holdUntil: now + plan.holdMs, voidReason: '' };
    state.orderIndex[oid] = id;
    return { ok: true, entry: state.entries[id] };
  }

  function voidOrder(orderId, reason = '退款') {
    const id = state.orderIndex[String(orderId || '')];
    if (!id || !state.entries[id]) return { ok: false, err: '订单不存在' };
    state.entries[id].status = 'void'; state.entries[id].voidReason = String(reason).slice(0, 120);
    return { ok: true, entry: state.entries[id] };
  }

  function release(entryId, now = Date.now()) {
    const entry = state.entries[String(entryId || '')];
    if (!entry) return { ok: false, err: '提成记录不存在' };
    if (entry.status === 'void') return { ok: false, err: '订单已作废' };
    if (entry.status !== 'pending') return { ok: false, err: '提成状态不可释放' };
    if (now < entry.holdUntil) return { ok: false, err: '仍在退款冻结期' };
    entry.status = 'available'; entry.availableAt = now;
    return { ok: true, entry };
  }

  function summary(agentId) {
    const rows = Object.values(state.entries).filter(x => x && x.agentId === String(agentId || ''));
    return rows.reduce((out, x) => { out[x.status] = (out[x.status] || 0) + x.commission; return out; }, { pending: 0, available: 0, paid: 0, void: 0 });
  }

  return { state, setPlan, bind, order, voidOrder, release, summary };
}

module.exports = { makeCommission };
