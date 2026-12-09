/*
 * 平台事件总线
 * ============
 * 送礼/点赞/对局/签到等业务成功后，通过这里广播事件。
 * 各变现子系统（等级/亲密/房间经验/特效/广播）订阅事件，实现「一次付费，三重回报」。
 *
 * 设计：同步派发、异常隔离（单个订阅者抛错不影响其他订阅者，更不影响主流程扣款）。
 */
'use strict';

const listeners = [];

/** 订阅事件。fn(type, payload) */
function on(fn) {
  if (typeof fn === 'function' && listeners.indexOf(fn) < 0) listeners.push(fn);
  return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
}

/** 派发事件。任何订阅者异常都被吞掉并记日志，绝不回滚已完成的业务 */
function emit(type, payload) {
  const errors = [];
  for (const fn of listeners.slice()) {
    try { fn(type, payload || {}); }
    catch (e) {
      errors.push(e);
      console.error('[events] listener error on', type, e.message);
    }
  }
  return errors;
}

/**
 * 远端数据库 outbox 使用的异步派发：监听器可以在事务型后置资产完成前
 * 返回 Promise，异常会被收集给 outbox 重试，而不是被同步 emit 提前标记成功。
 */
async function emitAsync(type, payload) {
  const errors = [];
  for (const fn of listeners.slice()) {
    try { await fn(type, payload || {}); }
    catch (e) {
      errors.push(e);
      console.error('[events] async listener error on', type, e.message);
    }
  }
  return errors;
}

function count() { return listeners.length; }

module.exports = { on, emit, emitAsync, count };
