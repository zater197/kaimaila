/*
 * 开麦号：对外可记忆、可搜索、可展示的公开用户编号。
 *
 * 设计边界：
 * - uid 仍是服务端内部不可预测主键；钱包、关系、房间和权限继续使用 uid。
 * - publicId 是不可变的数字序号；越早注册，数字越短，适合展示和炫耀。
 * - publicId 只允许精确查询，不能通过它批量枚举用户资料；查询必须限频。
 * - 注销/封禁不会回收 publicId，避免历史关系、流水和举报指向漂移。
 */
'use strict';

const START_PUBLIC_ID = 1;
const MAX_PUBLIC_ID_DIGITS = 12;

function text(value, max = 128) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function normalize(value) {
  const raw = text(value, MAX_PUBLIC_ID_DIGITS);
  if (!/^[1-9]\d{0,11}$/.test(raw)) return '';
  return raw;
}

function platformOf(store) {
  if (!store || !store.state) throw new Error('store 不可用');
  const platform = store.state.platform || (store.state.platform = {});
  let ids = platform.publicIds;
  if (!ids || typeof ids !== 'object' || Array.isArray(ids)) ids = platform.publicIds = {};
  if (!ids.byUid || typeof ids.byUid !== 'object' || Array.isArray(ids.byUid)) ids.byUid = {};
  if (!ids.byId || typeof ids.byId !== 'object' || Array.isArray(ids.byId)) ids.byId = {};
  const next = Number(ids.next);
  ids.next = Number.isSafeInteger(next) && next >= START_PUBLIC_ID ? next : START_PUBLIC_ID;
  return ids;
}

function knownUsers(store) {
  const found = new Map();
  const add = (uid, record) => {
    const id = text(uid, 128);
    if (!id || id.startsWith('bot_') || id.startsWith('seed')) return;
    const old = found.get(id) || {};
    found.set(id, { ...old, ...(record && typeof record === 'object' ? record : {}), uid: id });
  };
  const state = store.state || {};
  for (const [uid, record] of Object.entries(state.users || {})) add(uid, record);
  const accounts = state.platform && state.platform.accounts;
  if (accounts && typeof accounts === 'object') {
    for (const record of Object.values(accounts)) if (record && record.uid) add(record.uid, record);
  }
  const profiles = state.platform && state.platform.profiles;
  if (profiles && typeof profiles === 'object') {
    for (const [uid, record] of Object.entries(profiles)) add(uid, record);
  }
  return [...found.values()].sort((a, b) => {
    const at = Number(a.createdAt || a.registeredAt || 0);
    const bt = Number(b.createdAt || b.registeredAt || 0);
    if (at !== bt) return at - bt;
    return String(a.uid).localeCompare(String(b.uid));
  });
}

function rebuildReverse(ids) {
  const reverse = {};
  for (const [uid, publicIdRaw] of Object.entries(ids.byUid)) {
    const publicId = normalize(publicIdRaw);
    if (!publicId || reverse[publicId]) continue;
    ids.byUid[uid] = publicId;
    reverse[publicId] = uid;
  }
  ids.byId = reverse;
}

function nextAvailable(ids) {
  let next = ids.next;
  while (ids.byId[String(next)]) {
    next += 1;
    if (!Number.isSafeInteger(next)) throw new Error('开麦号序号耗尽');
  }
  ids.next = next + 1;
  return String(next);
}

function writeRecord(store, uid, publicId) {
  const state = store.state;
  const profile = state.users && state.users[String(uid)];
  if (profile && typeof profile === 'object') profile.publicId = publicId;
  const accounts = state.platform && state.platform.accounts;
  if (accounts && typeof accounts === 'object') {
    for (const record of Object.values(accounts)) {
      if (record && String(record.uid || '') === String(uid)) record.publicId = publicId;
    }
  }
  const profiles = state.platform && state.platform.profiles;
  if (profiles && profiles[String(uid)] && typeof profiles[String(uid)] === 'object') {
    profiles[String(uid)].publicId = publicId;
  }
}

function ensure(store, uid, createdAt) {
  const key = text(uid, 128);
  if (!key || key.startsWith('bot_') || key.startsWith('seed')) return '';
  const ids = platformOf(store);
  rebuildReverse(ids);
  const existing = normalize(ids.byUid[key]);
  if (existing && ids.byId[existing] === key) {
    writeRecord(store, key, existing);
    return existing;
  }
  const publicId = nextAvailable(ids);
  ids.byUid[key] = publicId;
  ids.byId[publicId] = key;
  writeRecord(store, key, publicId);
  if (store.saveSoon) store.saveSoon();
  return publicId;
}

function ensureAll(store) {
  const ids = platformOf(store);
  rebuildReverse(ids);
  let created = 0;
  for (const record of knownUsers(store)) {
    if (!normalize(ids.byUid[record.uid])) {
      ensure(store, record.uid, record.createdAt);
      created += 1;
    } else {
      writeRecord(store, record.uid, normalize(ids.byUid[record.uid]));
    }
  }
  if (created && store.saveSoon) store.saveSoon();
  return { created, total: Object.keys(ids.byUid).length, next: ids.next };
}

function of(store, uid, createdAt) {
  return ensure(store, uid, createdAt);
}

function lookup(store, value) {
  const publicId = normalize(value);
  if (!publicId) return '';
  const ids = platformOf(store);
  rebuildReverse(ids);
  return text(ids.byId[publicId], 128);
}

function publicIdOf(store, uid) {
  const key = text(uid, 128);
  if (!key) return '';
  const ids = platformOf(store);
  rebuildReverse(ids);
  const current = normalize(ids.byUid[key]);
  return current && ids.byId[current] === key ? current : ensure(store, key);
}

module.exports = {
  START_PUBLIC_ID,
  normalize,
  ensure,
  ensureAll,
  of,
  lookup,
  publicIdOf,
};
