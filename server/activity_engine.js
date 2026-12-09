/* 服务端活动引擎：任务、进度、奖励和抽签都由服务器执行。 */
'use strict';
const crypto = require('crypto');

function makeActivityEngine(state = {}, options = {}) {
  if (!state.activities || typeof state.activities !== 'object') state.activities = {};
  if (!state.userActivities || typeof state.userActivities !== 'object') state.userActivities = {};
  const grantReward = typeof options.grantReward === 'function' ? options.grantReward : null;
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const safeRequestId = value => {
    const id = String(value == null ? '' : value).trim();
    return /^[A-Za-z0-9:_-]{8,96}$/.test(id) ? id : '';
  };
  const requestKey = (op, activityId, taskId, requestId) => {
    const id = safeRequestId(requestId);
    return id ? `${op}:${String(activityId || '')}:${String(taskId || '')}:${id}` : '';
  };
  const replayRequest = (u, key) => {
    if (!key || !u.requests || !u.requests[key]) return null;
    return { ...clone(u.requests[key]), duplicate: true };
  };
  const rememberRequest = (u, key, result) => {
    if (!key) return;
    if (!u.requests || typeof u.requests !== 'object') u.requests = {};
    u.requests[key] = clone(result);
    const keys = Object.keys(u.requests);
    if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(k => delete u.requests[k]);
  };

  const get = id => {
    const a = state.activities[String(id || '')];
    // 兼容限制上线前已经持久化的活动：旧活动默认只允许抽一次。
    if (a && !Number.isFinite(Number(a.drawLimit))) a.drawLimit = 1;
    return a;
  };
  const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
  const list = (filter = {}) => Object.values(state.activities)
    .filter(a => a && (!filter.tenantId || a.tenantId === filter.tenantId)
      && (!filter.orgId || a.orgId === filter.orgId))
    .sort((a, b) => Number(b.startsAt || 0) - Number(a.startsAt || 0));
  const user = uid => state.userActivities[String(uid || '')]
    || (state.userActivities[String(uid || '')] = { progress: {}, claims: {}, draws: [], requests: {} });

  function publish(def) {
    const id = String(def && def.id || '');
    if (!id || !Array.isArray(def.tasks) || !def.tasks.length) return { ok: false, err: '活动定义无效' };
    if (state.activities[id]) return { ok: false, err: '活动 ID 已存在，请使用新的活动 ID' };
    const taskIds = def.tasks.map(t => String(t && t.id || '').trim());
    if (taskIds.some(x => !x) || new Set(taskIds).size !== taskIds.length) {
      return { ok: false, err: '活动任务 ID 不能为空或重复' };
    }
    const startsAt = Number(def.startsAt) || Date.now();
    const endsAt = Number(def.endsAt) || startsAt + 86400000;
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
      return { ok: false, err: '活动时间范围无效' };
    }
    state.activities[id] = { id, tenantId: text(def.tenantId, 128), orgId: text(def.orgId, 128),
      title: String(def.title || id).slice(0, 80),
      startsAt, endsAt,
      tasks: def.tasks.map(t => ({ id: String(t.id), name: String(t.name || t.id).trim().slice(0, 80),
        event: String(t.event || '').trim().slice(0, 64),
        target: Math.max(1, Math.floor(Number(t.target) || 1)), reward: t.reward || {} })),
      pool: Array.isArray(def.pool) ? def.pool.map(x => ({ id: String(x.id), weight: Math.max(0, Math.floor(Number(x.weight) || 0)), reward: x.reward || {} })) : [],
      drawLimit: Math.max(1, Math.min(100, Math.floor(Number(def.drawLimit) || 1))),
      status: 'published', version: Math.max(1, Math.floor(Number(def.version) || 1)) };
    return { ok: true, activity: state.activities[id] };
  }

  function progress(uid, activityId, taskId, delta, now = Date.now()) {
    const a = get(activityId); if (!a || a.status !== 'published' || now < a.startsAt || now > a.endsAt) return { ok: false, err: '活动不在进行中' };
    const task = a.tasks.find(x => x.id === String(taskId)); if (!task) return { ok: false, err: '任务不存在' };
    const u = user(uid); const key = a.id + ':' + task.id;
    u.progress[key] = Math.min(task.target, (Number(u.progress[key]) || 0) + Math.max(0, Math.floor(Number(delta) || 0)));
    return { ok: true, progress: u.progress[key], target: task.target };
  }

  function planClaim(uid, activityId, taskId, now = Date.now(), requestId = '') {
    const a = get(activityId); if (!a || a.status !== 'published' || now < a.startsAt || now > a.endsAt) return { ok: false, err: '活动不在进行中' };
    const task = a.tasks.find(x => x.id === String(taskId)); if (!task) return { ok: false, err: '任务不存在' };
    const u = user(uid); const key = a.id + ':' + task.id;
    const requestKeyValue = requestKey('claim', a.id, task.id, requestId);
    const replay = replayRequest(u, requestKeyValue);
    if (replay) return { ok: true, replay: true, requestKey: requestKeyValue, response: replay };
    if ((u.progress[key] || 0) < task.target) return { ok: false, err: '任务尚未完成' };
    if (u.claims[key]) return { ok: false, err: '奖励已经领取' };
    const nextUser = clone(u);
    nextUser.claims[key] = { at: now, reward: clone(task.reward) };
    return { ok: true, requestKey: requestKeyValue, expectedUser: clone(u), nextUser,
      reward: clone(task.reward), response: { ok: true, reward: clone(task.reward),
        requestId: safeRequestId(requestId) || undefined },
      meta: { activityId: a.id, taskId: task.id, requestKey: requestKeyValue, at: now } };
  }

  function planDraw(uid, activityId, now = Date.now(), requestId = '') {
    const a = get(activityId); if (!a || a.status !== 'published' || now < a.startsAt || now > a.endsAt) return { ok: false, err: '活动不在进行中' };
    const u = user(uid);
    const requestKeyValue = requestKey('draw', a.id, '', requestId);
    const replay = replayRequest(u, requestKeyValue);
    if (replay) return { ok: true, replay: true, requestKey: requestKeyValue, response: replay };
    const used = u.draws.filter(x => x && x.activityId === a.id).length;
    if (used >= a.drawLimit) return { ok: false, err: '本活动抽奖次数已用完' };
    const pool = a.pool.filter(x => x.weight > 0); const total = pool.reduce((n, x) => n + x.weight, 0);
    if (!total) return { ok: false, err: '奖池为空' };
    let ticket = crypto.randomInt(total); let picked = pool[pool.length - 1];
    for (const item of pool) { if (ticket < item.weight) { picked = item; break; } ticket -= item.weight; }
    const result = { at: now, activityId: a.id, rewardId: picked.id, reward: clone(picked.reward) };
    const nextUser = clone(u);
    nextUser.draws.push(result); if (nextUser.draws.length > 100) nextUser.draws.shift();
    return { ok: true, requestKey: requestKeyValue, expectedUser: clone(u), nextUser,
      reward: clone(picked.reward), response: { ok: true, result,
        requestId: safeRequestId(requestId) || undefined },
      meta: { activityId: a.id, drawId: picked.id, requestKey: requestKeyValue, at: now } };
  }

  function commitPlan(uid, plan, granted) {
    if (!plan || !plan.ok) return plan || { ok: false, err: '活动操作无效' };
    if (plan.replay) return plan.response;
    const next = clone(plan.nextUser) || { progress: {}, claims: {}, draws: [], requests: {} };
    const response = { ...(plan.response || {}), granted: granted == null ? null : clone(granted) };
    rememberRequest(next, plan.requestKey, response);
    state.userActivities[String(uid || '')] = next;
    return response;
  }

  function claim(uid, activityId, taskId, now = Date.now(), requestId = '') {
    const plan = planClaim(uid, activityId, taskId, now, requestId);
    if (!plan.ok || plan.replay) return plan.replay ? plan.response : plan;
    // 发放发生在服务端账本；只有账本确认成功后才写入领取记录，避免“已领取但奖励没到账”。
    let granted = null;
    if (grantReward) {
      try { granted = grantReward(uid, plan.reward, plan.meta); }
      catch (e) { return { ok: false, err: '奖励发放失败，请稍后重试' }; }
      if (granted && granted.ok === false) return { ok: false, err: granted.err || '奖励暂不可领取' };
    }
    return commitPlan(uid, plan, granted);
  }

  function draw(uid, activityId, now = Date.now(), requestId = '') {
    const plan = planDraw(uid, activityId, now, requestId);
    if (!plan.ok || plan.replay) return plan.replay ? plan.response : plan;
    let granted = null;
    if (grantReward) {
      try { granted = grantReward(uid, plan.reward, plan.meta); }
      catch (e) { return { ok: false, err: '奖励发放失败，请稍后重试' }; }
      if (granted && granted.ok === false) return { ok: false, err: granted.err || '奖励暂不可领取' };
    }
    return commitPlan(uid, plan, granted);
  }

  function snapshot(uid, activityId) { const a = get(activityId); return a ? { activity: a, user: user(uid) } : null; }

  function activeList(filter = {}, now = Date.now()) {
    return list(filter).filter(a => a.status === 'published' && now >= a.startsAt && now <= a.endsAt);
  }

  function publicReward(reward) {
    const r = reward && typeof reward === 'object' ? reward : {};
    const out = {};
    for (const key of ['diamonds', 'gold', 'tickets', 'item', 'frame', 'badge']) {
      if (r[key] == null) continue;
      if (['diamonds', 'gold', 'tickets'].includes(key)) {
        const n = Math.floor(Number(r[key])); if (Number.isFinite(n) && n > 0) out[key] = n;
      } else out[key] = String(r[key]).slice(0, 80);
    }
    return out;
  }

  function publicSnapshot(uid, activityId, now = Date.now()) {
    const a = get(activityId);
    if (!a || a.status !== 'published' || now < a.startsAt || now > a.endsAt) return null;
    const u = user(uid), prefix = a.id + ':';
    return {
      activity: { id: a.id, title: a.title, startsAt: a.startsAt, endsAt: a.endsAt,
        hasDraw: a.pool.some(x => x.weight > 0), drawLimit: a.drawLimit,
        drawsUsed: u.draws.filter(x => x && x.activityId === a.id).length, taskCount: a.tasks.length },
      tasks: a.tasks.map(t => ({ id: t.id, name: t.name || t.id, target: t.target, event: t.event || '',
        progress: Math.min(t.target, Number(u.progress[prefix + t.id]) || 0),
        claimed: !!u.claims[prefix + t.id],
        done: (Number(u.progress[prefix + t.id]) || 0) >= t.target,
        reward: publicReward(t.reward) })),
      draws: u.draws.filter(x => x && x.activityId === a.id).slice(-10).map(x => ({ at: x.at, rewardId: x.rewardId, reward: publicReward(x.reward) })),
    };
  }

  function home(uid, filter = {}, now = Date.now()) {
    return activeList(filter, now).map(a => publicSnapshot(uid, a.id, now)).filter(Boolean);
  }

  // 只接受服务端事件名，客户端不能通过协议自报任意进度。
  function progressEvent(uid, eventName, payload = {}, now = Date.now()) {
    const event = String(eventName || '').trim().slice(0, 64);
    if (!event || !uid) return [];
    const amount = Math.max(1, Math.min(100, Math.floor(Number(payload.delta) || 1)));
    const changes = [];
    for (const a of activeList({}, now)) {
      for (const task of a.tasks) {
        const expected = task.event || task.id;
        if (expected !== event && expected !== 'event:' + event) continue;
        const r = progress(uid, a.id, task.id, amount, now);
        if (r.ok) changes.push({ activityId: a.id, taskId: task.id, ...r });
      }
    }
    return changes;
  }

  return { state, publish, list, activeList, progress, progressEvent,
    planClaim, planDraw, commitPlan, claim, draw, snapshot, publicSnapshot, home };
}

module.exports = { makeActivityEngine };
