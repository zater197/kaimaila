/*
 * 红点服务端统一下发（凶手 /go/games/reddot/getAll 同款思路）
 * ============================================================
 * 为什么服务端统一算：
 *  - 多端一致：换设备不会"这边亮那边灭"
 *  - 可远程配置：改规则不用发版
 *  - 跨业务聚合：任务/签到/亲密/粉丝/礼物统一优先级
 *  - 可带过期：活动红点到期自动灭
 *
 * 协议：reddot_get_all {} → reddot_all { dots:{key:{show,count,expiresAt,priority}}, at }
 * 也支持事件驱动置位：reddot_mark {key,on,count,ttl}（调试/运营用）
 */
'use strict';

const store = require('./store');

const PRIORITY = { mission: 3, sign: 2, chest: 2, gift: 2, intimacy: 1, fans: 1, activity: 1 };
const ALLOWED_KEYS = new Set(Object.keys(PRIORITY));

function state() {
  const p = store.state.platform;
  if (!p.reddots || typeof p.reddots !== 'object') p.reddots = {};
  return p.reddots;
}

/** 运营/事件置位：ttl 毫秒后自动失效 */
function mark(key, on, count, ttl) {
  const k = String(key || '');
  if (!ALLOWED_KEYS.has(k)) return null; // 白名单，杜绝 __proto__ 等原型污染
  const st = state();
  st[k] = {
    on: !!on, count: Math.min(99, Math.max(0, Math.trunc(Number(count) || 0))),
    expiresAt: ttl > 0 ? Date.now() + Math.min(ttl, 7 * 24 * 3600 * 1000) : 0, // TTL 上限7天
    at: Date.now(),
  };
  store.saveSoon();
  return st[k];
}

/** 从各业务实时状态聚合红点（不依赖手动 mark） */
function aggregate(id) {
  const st = state();
  const dots = {};
  const put = (key, show, count, ttlKey) => {
    const manual = st[key];
    // 先判过期再算 show，避免"已删的运营位仍把红点亮着"
    if (manual && manual.expiresAt && Date.now() >= manual.expiresAt) delete st[key];
    const live = st[key];
    let on = !!show, n = count || 0, exp = 0;
    if (live) {
      on = on || live.on;
      n = n || live.count;
      exp = live.expiresAt || 0;
    }
    dots[key] = { show: !!on, count: n, expiresAt: exp, priority: PRIORITY[key] || 0 };
  };

  // 任务可领
  try {
    const P = require('./platform');
    const ms = P.missionsView(id);
    put('mission', ms.some(m => m.done && !m.claimed), ms.filter(m => m.done && !m.claimed).length);
    const sign = P.viewProfile(id).sign;
    put('sign', sign && !sign.today, 0);
    const chest = P.chestProgress(id);
    put('chest', !!(chest && chest.bigReady), 0);
  } catch (_) { }

  // 亲密/粉丝/礼物：有未读标记时亮（数据层若未提供则默认灭）
  put('intimacy', false, 0);
  put('fans', false, 0);
  put('gift', false, 0);
  put('activity', false, 0);
  return dots;
}

function makeHandler() {
  return function handleReddot(ws, s, m) {
    const t = m && m.t;
    if (!t || t.indexOf('reddot_') !== 0) return false;
    if (t === 'reddot_get_all') {
      ws.send(JSON.stringify({ t: 'reddot_all', dots: aggregate(s && s.id), at: Date.now() }));
      return true;
    }
    // reddot_mark 不再对普通客户端开放：此前任意连接可置位全局红点、伪造 ttl、
    // 甚至用 __proto__ 污染状态对象。运营置位只能由服务端内部 mark() 调用。
    return false;
  };
}

module.exports = { makeHandler, mark, aggregate, PRIORITY };
