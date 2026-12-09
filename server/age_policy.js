/*
 * 年龄分层的服务端安全策略。
 *
 * profile.youthMode 只是展示投影，任何真正影响资产/关系的限制都必须在
 * 这里再次计算，不能相信客户端传来的 youthMode/isAdult 字段。
 * 当前策略：未成年人可以浏览、聊天和参加公开房，但不能送礼、收礼、
 * 购买/绑定关系资产、建立 CP/兄弟等关系或参与关系拍卖。
 */
'use strict';

function text(value, max = 128) { return String(value == null ? '' : value).trim().slice(0, max); }

function birthInfo(value, nowMs = Date.now()) {
  const raw = text(value, 16);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [year, month, day] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
      || date.getUTCDate() !== day || year < 1900) return null;
  const china = new Date(nowMs + 8 * 3600 * 1000);
  const currentYear = china.getUTCFullYear();
  const currentMonth = china.getUTCMonth() + 1;
  const currentDay = china.getUTCDate();
  if (date > new Date(Date.UTC(currentYear, currentMonth - 1, currentDay))) return null;
  let age = currentYear - year;
  if (currentMonth < month || (currentMonth === month && currentDay < day)) age--;
  return { birthDate: raw, age: Math.max(0, age) };
}

function status(store, uid) {
  const id = text(uid, 128);
  const profile = id && store && typeof store.getProfile === 'function'
    ? (store.getProfile(id) || {}) : {};
  const birth = birthInfo(profile.birthDate);
  return {
    known: !!birth,
    age: birth ? birth.age : null,
    youthMode: !!birth && birth.age < 18,
    isAdult: !!birth && birth.age >= 18,
  };
}

function deny(code, message) { return { ok: false, code, err: message }; }

function giftGate(store, fromUid, toUid) {
  const from = status(store, fromUid);
  const to = toUid ? status(store, toUid) : null;
  if (from.youthMode) return deny('youth_gifting_blocked', '青少年模式暂不支持送礼');
  if (to && to.youthMode) return deny('youth_gifting_blocked', '为保护未成年人，暂不支持向青少年账号送礼');
  return { ok: true };
}

function relationshipGate(store, fromUid, toUid) {
  const from = status(store, fromUid);
  const to = status(store, toUid);
  if (from.youthMode || to.youthMode) {
    return deny('youth_relationship_blocked', '青少年模式暂不支持建立或绑定关系资产');
  }
  return { ok: true };
}

function auctionGate(store, bidderUid, targetUid) {
  const from = status(store, bidderUid);
  const to = targetUid ? status(store, targetUid) : null;
  if (from.youthMode || (to && to.youthMode)) {
    return deny('youth_auction_blocked', '青少年模式暂不支持参与关系拍卖');
  }
  return { ok: true };
}

module.exports = { birthInfo, status, giftGate, relationshipGate, auctionGate };
