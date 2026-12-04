/*
 * 轻量持久化：用户资料 / 头像 / 关注关系 / 朋友圈动态。
 * 目标：上线测试版本重启服务后数据不丢；不引入数据库依赖。
 * 写入采用「临时文件 + 原子改名 + 防抖」，避免并发写坏文件。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const cloud = require('./cloud_store');

const FILE = process.env.KM_DATA_FILE || path.join(__dirname, 'data', 'store.json');
// platform：变现飞轮的状态（双币金币/三重等级/称号/亲密值/粉丝团/师徒/家族/守护/房间等级/签到任务）。
// 与 users/follows 并列持久化，云禁用时本地即权威。
const DEFAULT = { users: {}, follows: {}, moments: [], platform: { profiles: {}, relations: {}, fans: {}, mentors: {}, families: {}, guards: {}, roomLevels: {}, orders: {} } };

function emptyPlatform() {
  return { profiles: {}, relations: {}, fans: {}, mentors: {}, families: {}, guards: {}, roomLevels: {}, orders: {} };
}

let state = load();
let timer = null;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      users: raw && raw.users && typeof raw.users === 'object' ? raw.users : {},
      follows: raw && raw.follows && typeof raw.follows === 'object' ? raw.follows : {},
      // 落盘时 likes 是数组，但运行期 social.js 按 Set 用 .has/.delete。
      // 冷启动必须转回 Set，否则云不可用/无云端 moments 时 moment_list 直接崩溃。
      moments: Array.isArray(raw && raw.moments)
        ? raw.moments.map(m => ({
            ...m,
            likes: new Set(Array.isArray(m.likes) ? m.likes : []),
            comments: Array.isArray(m.comments) ? m.comments : [],
          }))
        : [],
      platform: (raw && raw.platform && typeof raw.platform === 'object')
        ? Object.assign(emptyPlatform(), raw.platform)
        : emptyPlatform(),
    };
  } catch (_) {
    return JSON.parse(JSON.stringify(DEFAULT));
  }
}

// 串行异步落盘：避免 writeFileSync 在大 state（数百 KB）时阻塞事件循环，
// 造成送礼/语音信令抖动；串行链保证不会出现旧快照覆盖新快照。
let writeChain = Promise.resolve();
function save() {
  writeChain = writeChain.then(async () => {
    try {
      const dir = path.dirname(FILE);
      await fs.promises.mkdir(dir, { recursive: true });
      // 内存里 likes 是 Set（支持 O(1) 增删/查），落盘才是数组。
      // 直接 stringify(state) 会把 Set 写成 {}，重启后点赞全丢。
      const snapshot = {
        users: state.users,
        follows: state.follows,
        platform: state.platform,
        moments: state.moments.map(m => ({
          id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
          likes: [...(m.likes instanceof Set ? m.likes : new Set(Array.isArray(m.likes) ? m.likes : []))],
          comments: m.comments,
        })),
      };
      const tmp = FILE + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
      await fs.promises.rename(tmp, FILE);
      // 平台资产镜像上云：整包单行，云不可用时 upsertPlatform 内部直接返回，不影响本地落盘。
      try { cloud.upsertPlatform(state.platform); } catch (_) {}
    } catch (e) {
      console.error('[store] save failed', e.message);
    }
  });
  return writeChain;
}

function saveSoon() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; save(); }, 120);
  if (timer.unref) timer.unref();
}

function getProfile(id) {
  if (!id) return null;
  return state.users[String(id)] || null;
}

/** 真人连接时登记昵称；不改已有头像 */
function touchUser(id, name) {
  if (!id) return null;
  const k = String(id);
  const cur = state.users[k] || {};
  cur.name = String(name || cur.name || '玩家').slice(0, 16);
  cur.lastSeen = Date.now();
  state.users[k] = cur;
  saveSoon();
  cloud.upsertUser(k, cur);
  return cur;
}

function setAvatar(id, avatar) {
  if (!id) return null;
  const k = String(id);
  const cur = state.users[k] || { name: '玩家' };
  cur.avatar = String(avatar || '');
  state.users[k] = cur;
  saveSoon();
  cloud.upsertUser(k, cur);
  return cur;
}

function follow(from, to) {
  if (!from || !to || from === to) return false;
  const k = String(from), t = String(to);
  if (!state.follows[k]) state.follows[k] = [];
  if (!state.follows[k].includes(t)) {
    state.follows[k].push(t);
    cloud.upsertFollow(k, t);
  }
  saveSoon();
  return true;
}

function unfollow(from, to) {
  const k = String(from);
  if (!state.follows[k]) return false;
  state.follows[k] = state.follows[k].filter(x => x !== String(to));
  cloud.deleteFollow(k, String(to));
  saveSoon();
  return true;
}

function isFollowing(from, to) {
  const arr = state.follows[String(from)];
  return !!arr && arr.includes(String(to));
}

function followingOf(id) { return (state.follows[String(id)] || []).slice(); }

function followersOf(id) {
  const target = String(id);
  const out = [];
  for (const [k, arr] of Object.entries(state.follows)) {
    if (Array.isArray(arr) && arr.includes(target)) out.push(k);
  }
  return out;
}

/** 互相关注视为好友 */
function friendsOf(id) {
  return followersOf(id).filter(x => isFollowing(id, x));
}

function statsFor(id) {
  return {
    following: followingOf(id).length,
    followers: followersOf(id).length,
    friends: friendsOf(id).length,
  };
}

function loadMoments() {
  return state.moments.map(m => ({
    id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
    likes: new Set(Array.isArray(m.likes) ? m.likes : []),
    comments: Array.isArray(m.comments) ? m.comments : [],
  }));
}

/** moments 内部用 Set 存点赞，落盘时转成数组。
 *  onlyId：本次真正变动的动态 id。点赞/评论一条就只 upsert 一条，
 *  不再把整张表反复写云（否则一次点赞=全表 N 次 upsert）。 */
function saveMoments(moments, onlyId) {
  // 保持 likes 为 Set，social.js 的 momentView/setLike 依赖 .has/.delete
  state.moments = moments.map(m => ({
    id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
    likes: m.likes instanceof Set ? m.likes : new Set(Array.isArray(m.likes) ? m.likes : []),
    comments: m.comments,
  }));
  saveSoon();
  const targets = onlyId == null
    ? state.moments
    : state.moments.filter(m => m.id === String(onlyId));
  for (const m of targets) cloud.upsertMoment(m);
}

module.exports = {
  state, save, saveSoon, FILE,
  getProfile, touchUser, setAvatar,
  follow, unfollow, isFollowing, followingOf, followersOf, friendsOf, statsFor,
  loadMoments, saveMoments,
};
