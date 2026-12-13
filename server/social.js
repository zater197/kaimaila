/*
 * 社交模块：在线用户、私聊、关注、朋友圈动态。
 * 用户资料/头像/关注关系/动态落盘到 store.js，重启服务不丢。
 * AI 陪伴账号须显式启用、清晰标识，只响应用户主动发起的私聊。
 */
'use strict';

const crypto = require('crypto');
const store = require('./store');
const events = require('./events');
const security = require('./security_log');
const PublicId = require('./public_id');
const Gift = require('./gift');
const Platform = require('./platform');
const ContentPolicy = require('./content_policy');
const persistence = require('./persistence');
const ReportService = require('./report_service');

/* 写操作频控：按连接维护滑动窗口。
 * 点赞/评论/DM 这类高频动作以前每次都触发 store.saveMoments() 全量云写，
 * 一个连点脚本就能把整张朋友圈表反复 upsert。这里在入口截断风暴。 */
const WRITE_LIMITS = {
  dm_send:        { max: 20, window: 10000 },
  moment_post:    { max: 5,  window: 60000 },
  moment_like:    { max: 30, window: 10000 },
  moment_comment: { max: 10, window: 30000 },
  follow:         { max: 20, window: 30000 },
  block:          { max: 10, window: 30000 },
  report:         { max: 5,  window: 60000 },
  user_lookup:    { max: 20, window: 30000 },
  user_profile:   { max: 30, window: 30000 },
  profile_set:    { max: 8,  window: 30000 },
  profile_update: { max: 8,  window: 30000 },
  avatar_set:     { max: 5,  window: 30000 },
};
/** 离线私聊队列：对方不在线时暂存，上线后补投，避免消息凭空消失 */
const offlineDm = new Map(); // toUid -> [{payload, ack}]
const relationMutationTails = new Map();
const momentMutationTails = new Map();
function queueOffline(to, payload) {
  if (!offlineDm.has(to)) offlineDm.set(to, []);
  const q = offlineDm.get(to);
  q.push({ payload });
  if (q.length > 200) q.shift();
}
/**
 * 连接上线时把积攒的私聊补投给他。
 * 关键：hello 在服务端快照恢复完成后才执行，这期间客户端可能已断线。
 * 必须先确认 ws OPEN 才动队列；发送成功的才移除，失败的留在队列下次补投，
 * 否则会出现「队列已清空但消息没发出去」的永久丢失。
 */
function flushOffline(to, ws) {
  if (!ws || ws.readyState !== 1) return 0; // 连接不可用，队列原封不动
  const q = offlineDm.get(to);
  if (!q || !q.length) return 0;
  const remaining = [];
  for (const item of q) {
    let sent = false;
    try { sent = ws.send(JSON.stringify(item.payload)) !== false; } catch (_) {}
    if (!sent) remaining.push(item);
  }
  if (remaining.length) offlineDm.set(to, remaining);
  else offlineDm.delete(to);
  return q.length - remaining.length;
}

const writeHits = new WeakMap();
function rateAllowed(ws, action) {
  const rule = WRITE_LIMITS[action];
  if (!rule) return true;
  let buckets = writeHits.get(ws);
  if (!buckets) { buckets = new Map(); writeHits.set(ws, buckets); }
  const now = Date.now();
  const hits = (buckets.get(action) || []).filter(t => now - t < rule.window);
  if (hits.length >= rule.max) { buckets.set(action, hits); return false; }
  hits.push(now);
  buckets.set(action, hits);
  return true;
}
function rateDenied(ws, requestId) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'err', msg: '操作太快了，稍等一下',
    ...(requestId ? { requestId: String(requestId) } : {}) }));
}

// 直接以 store.state.moments 为准：云 hydrate 会替换这个数组，本地缓存会读到旧数据
const allMoments = () => store.state.moments;
function recalcMomentSeq() {
  momentSeq = allMoments().reduce((n, m) => {
    const k = String(m.id || '').match(/\d+/);
    return k ? Math.max(n, Number(k[0]) + 1) : n;
  }, 1);
}
let momentSeq = 1;
recalcMomentSeq();

const LEGACY_SEED_TEXTS = new Set([
  '开麦啦里有谁一起玩狼人杀，晚上组个局～',
  '今天抽到了预言家，第一晚就验出狼人，太爽了 🎉',
  '有没有人一起海龟汤？我出题超难的。',
]);

function isLegacySyntheticSeed(moment) {
  return !!moment
    && /^seed[0-2]$/.test(String(moment.from || ''))
    && String(moment.name || '') === '开麦啦玩家'
    && LEGACY_SEED_TEXTS.has(String(moment.text || ''));
}

/** 清理旧版本自动生成的样例动态；真实用户动态和关系不受影响。 */
function removeLegacySeedMoments() {
  const before = allMoments();
  const cleaned = before.filter(moment => !isLegacySyntheticSeed(moment));
  const removed = before.length - cleaned.length;
  if (removed) {
    store.state.moments = cleaned;
    recalcMomentSeq();
    if (!persistence.remoteAuthoritative) store.saveSoon();
  }
  return removed;
}

function avatarOf(id) {
  const p = store.getProfile(id);
  return p && p.avatar ? p.avatar : '';
}

function dayKey() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeGender(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  if (['male', 'm', '男'].includes(v)) return 'male';
  if (['female', 'f', '女'].includes(v)) return 'female';
  if (['secret', 'unknown', 'private', '不公开', '保密'].includes(v)) return 'secret';
  return '';
}

// 资料标签不是任意文本：用服务端白名单控制长度和内容，既方便推荐/搜索，
// 也避免把个人主页变成广告、联系方式或违规文本的逃逸入口。
const PROFILE_TAGS = new Set([
  '狼人杀', '语音陪伴', '听歌', '观影', '方块', '街机', '闲聊', '唱歌',
  '夜猫子', '早睡早起', '社恐友好', '新手友好', '喜欢交朋友', '安静陪伴',
  '搞笑', '陪练', '情绪稳定', '慢热', '话痨', '佛系', '上分中', '宝藏歌单',
]);
const PROFILE_STYLES = new Set(['aurora', 'midnight', 'sunset', 'ocean', 'rose']);

function normalizeBio(value) {
  return String(value == null ? '' : value).trim().replace(/[\u0000-\u001f]/g, '').slice(0, 60);
}

function normalizeProfileTags(value) {
  let list = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
  return [...new Set(list.map(x => String(x || '').trim()).filter(x => PROFILE_TAGS.has(x)))].slice(0, 5);
}

function normalizeProfileStyle(value) {
  const style = String(value == null ? '' : value).trim().toLowerCase();
  return PROFILE_STYLES.has(style) ? style : 'aurora';
}

function birthInfo(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (dt > today || y < 1900) return null;
  let age = now.getUTCFullYear() - y;
  if (now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d)) age--;
  return { birthDate: raw, age: Math.max(0, age) };
}

function profileState(id) {
  const p = store.getProfile(id) || {};
  const b = birthInfo(p.birthDate);
  return {
    name: String(p.name || '玩家'),
    avatar: String(p.avatar || ''),
    bio: normalizeBio(p.bio),
    tags: normalizeProfileTags(p.tags),
    profileStyle: normalizeProfileStyle(p.profileStyle),
    gender: String(p.gender || ''),
    birthDateSet: !!b,
    ageBand: !b ? 'unknown' : (b.age < 18 ? 'youth' : 'adult'),
    isAdult: !!b && b.age >= 18,
    youthMode: !!b && b.age < 18,
    profileComplete: !!(p.gender && b),
    nameChangedDay: String(p.nameChangedDay || ''),
    avatarChangedDay: String(p.avatarChangedDay || ''),
    genderChangeCount: Number(p.genderChangeCount) || 0,
  };
}

function validateAvatar(value) {
  const data = String(value || '');
  return /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(data) && data.length <= 60000;
}

/**
 * 资料修改的唯一服务端入口。客户端只提交意图，昵称/头像冷却、性别扣款、
 * 生日与青少年模式均在这里计算，生日不会广播给其他用户。
 */
function applyProfileUpdate(s, message, options = {}) {
  const p = store.getProfile(s.id) || store.touchUser(s.id, s.name) || {};
  const today = dayKey();
  const current = profileState(s.id);
  const hasName = Object.prototype.hasOwnProperty.call(message, 'name');
  const hasAvatar = Object.prototype.hasOwnProperty.call(message, 'avatar');
  const hasBio = Object.prototype.hasOwnProperty.call(message, 'bio');
  const hasTags = Object.prototype.hasOwnProperty.call(message, 'tags');
  const hasProfileStyle = Object.prototype.hasOwnProperty.call(message, 'profileStyle');
  const hasGender = Object.prototype.hasOwnProperty.call(message, 'gender');
  const hasBirth = Object.prototype.hasOwnProperty.call(message, 'birthDate');
  const setup = message.setup === true;
  const name = hasName ? String(message.name || '').trim().slice(0, 16) : current.name;
  const avatar = hasAvatar ? String(message.avatar || '') : current.avatar;
  const bio = hasBio ? normalizeBio(message.bio) : normalizeBio(p.bio);
  const tags = hasTags ? normalizeProfileTags(message.tags) : normalizeProfileTags(p.tags);
  const profileStyle = hasProfileStyle ? normalizeProfileStyle(message.profileStyle) : normalizeProfileStyle(p.profileStyle);
  const gender = hasGender ? normalizeGender(message.gender) : current.gender;
  const birth = hasBirth ? birthInfo(message.birthDate) : birthInfo(p.birthDate);

  if (setup && (!name || !gender || !birth)) return { ok: false, err: '首次资料需要昵称、性别和出生日期' };
  if (hasName && (!name || name.length > 16)) return { ok: false, err: '昵称需为 1～16 个字符' };
  if (hasAvatar && avatar && !validateAvatar(avatar)) return { ok: false, err: '头像格式或大小不合法' };
  if (hasBio && String(message.bio || '').length > 60) return { ok: false, err: '个人签名最多 60 个字' };
  if (hasGender && message.gender && !gender) return { ok: false, err: '性别选项无效' };
  if (hasBirth && !birth) return { ok: false, err: '出生日期无效，请选择真实日期' };
  if (hasName && name !== current.name && !setup && p.nameChangedDay === today)
    return { ok: false, err: '昵称每天只能修改一次' };
  if (hasAvatar && avatar !== current.avatar && !setup && p.avatarChangedDay === today)
    return { ok: false, err: '头像每天只能修改一次' };

  let genderCost = 0;
  if (hasGender && gender && gender !== current.gender && current.gender
      && (Number(p.genderChangeCount) || 0) >= 2) genderCost = 1000;
  const plan = {
    name, avatar, bio, tags, profileStyle, gender,
    birthDate: birth ? birth.birthDate : String(p.birthDate || ''),
    nameChangedDay: hasName && name !== current.name && !setup ? today : String(p.nameChangedDay || ''),
    avatarChangedDay: hasAvatar && avatar !== current.avatar && !setup ? today : String(p.avatarChangedDay || ''),
    genderChangeCount: (Number(p.genderChangeCount) || 0)
      + (hasGender && gender && gender !== current.gender ? 1 : 0),
    updatedAt: Date.now(),
  };
  if (options.planOnly === true) return { ok: true, plan, genderCost };
  if (genderCost) {
    const paid = Gift.spendDiamonds(s.id, genderCost);
    if (!paid.ok) return { ok: false, err: paid.err || '钻石不足，无法修改性别' };
  }

  if (hasName && name !== current.name) {
    p.name = name;
    // 首次资料是创建，不占用当天的一次“修改”额度；完成首登后仍可再改一次。
    if (!setup) p.nameChangedDay = today;
    s.name = name;
    store.touchUser(s.id, name);
  }
  if (hasAvatar && avatar !== current.avatar) {
    p.avatar = avatar;
    if (!setup) p.avatarChangedDay = today;
    store.setAvatar(s.id, avatar);
  }
  if (hasGender && gender && gender !== current.gender) {
    p.gender = gender;
    // 首次选择不占用免费修改次数；之后允许一次免费修改，第三种性别起每次扣 1000 钻。
    p.genderChangeCount = (Number(p.genderChangeCount) || 0) + 1;
  }
  if (hasBirth && birth) p.birthDate = birth.birthDate;
  if (hasBio) p.bio = bio;
  if (hasTags) p.tags = tags;
  if (hasProfileStyle) p.profileStyle = profileStyle;
  p.updatedAt = Date.now();
  store.saveSoon();
  const state = profileState(s.id);
  return { ok: true, profile: state, genderCost };
}

async function applyProfileUpdateRemote(s, message) {
  const planned = applyProfileUpdate(s, message, { planOnly: true });
  if (!planned.ok) return planned;
  const requestKey = String(message.clientOrderId || message.requestId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,96}$/.test(requestKey)) return { ok: false, err: '请使用新的资料请求号重试' };
  const result = await persistence.atomicProfileUpdate({
    uid: String(s.id), publicId: PublicId.publicIdOf(store, s.id), requestKey,
    profile: planned.plan, genderCost: planned.genderCost,
  });
  if (!result || !result.ok) return result || { ok: false, err: '资料更新失败' };
  const local = store.getProfile(s.id) || store.touchUser(s.id, s.name) || {};
  if (result.user && typeof result.user === 'object') {
    for (const key of ['name', 'avatar', 'bio', 'tags', 'profileStyle', 'gender', 'birthDate',
      'nameChangedDay', 'avatarChangedDay', 'genderChangeCount', 'updatedAt']) {
      if (Object.prototype.hasOwnProperty.call(result.user, key)) local[key] = result.user[key];
    }
  }
  s.name = String(local.name || s.name || '玩家');
  if (result.wallet && typeof Gift.syncWalletBalance === 'function') Gift.syncWalletBalance(s.id, result.wallet);
  store.saveSoon();
  return { ok: true, profile: profileState(s.id), genderCost: planned.genderCost, duplicate: !!result.duplicate };
}

function onlineUsers(sessions, bots, viewerId) {
  const seen = new Map();
  for (const s of sessions.values()) {
    if (!seen.has(s.id)) {
      if (store.isBlocked(viewerId, s.id) || store.isBlocked(s.id, viewerId)) continue;
      seen.set(s.id, {
        publicId: PublicId.publicIdOf(store, s.id), name: s.name, avatar: avatarOf(s.id),
        fans: store.followersOf(s.id).length,
        following: store.isFollowing(viewerId, s.id),
        friend: store.friendsOf(viewerId).includes(s.id),
      });
    }
  }
  return [...seen.values()];
}

function findSession(sessions, id) {
  for (const s of sessions.values()) if (s.id === id) return s;
  return null;
}

function publicMomentText(value) {
  const decision = ContentPolicy.evaluate(value);
  return decision.action === 'allow' ? decision.displayText : '内容已被平台处理';
}

function momentBlocked(viewerId, ownerId) {
  return !!viewerId && !!ownerId && viewerId !== ownerId
    && (store.isBlocked(viewerId, ownerId) || store.isBlocked(ownerId, viewerId));
}

function momentHidden(m) {
  return !!(m && m.moderation && m.moderation.status === 'hidden');
}

function momentView(m, viewerId) {
  const realLikes = [...(m.likes || [])].filter(id => !String(id).startsWith('bot_'));
  return {
    id: m.id, fromPublicId: publicActorId(m.from),
    name: m.name, avatar: avatarOf(m.from),
    text: publicMomentText(m.text), time: m.time,
    likes: realLikes.length, liked: realLikes.includes(viewerId),
    comments: (m.comments || []).filter(c => !String(c.from || '').startsWith('bot_')
      && !momentBlocked(viewerId, c.from)).map(c => ({
      fromPublicId: publicActorId(c.from),
      name: c.name || c.from, text: publicMomentText(c.text),
      avatar: avatarOf(c.from),
    })),
  };
}

function momentListFor(viewerId) {
  return [...allMoments()].reverse()
    .filter(m => !isLegacySyntheticSeed(m)
      && !String(m.from || '').startsWith('bot_')
      && !momentHidden(m) && !momentBlocked(viewerId, m.from))
    .map(m => momentView(m, viewerId));
}

function findMoment(id) { return allMoments().find(x => x.id === String(id)); }

/** 新增用户动态。 */
function addMoment(from, name, text) {
  const checked = ContentPolicy.evaluate(text);
  if (checked.action !== 'allow') return null;
  const m = {
    id: 'm' + (momentSeq++), from, name,
    text: checked.displayText.slice(0, 500),
    time: Date.now(), likes: new Set(), comments: [],
  };
  allMoments().push(m);
  store.saveMoments(allMoments(), m.id); // 只把新增这一条镜像到云，不再整表 upsert
  return m;
}

/** 点赞：不传 on 时真人点击切换；on=true 时机器人只加不减 */
function setLike(id, userId, on) {
  const m = findMoment(id);
  if (!m) return false;
  if (on === undefined) {
    if (m.likes.has(userId)) m.likes.delete(userId); else m.likes.add(userId);
  } else if (on) m.likes.add(userId);
  else m.likes.delete(userId);
  store.saveMoments(allMoments(), m.id); // 增量：只同步被点赞的这一条
  return true;
}

function addComment(id, from, name, text) {
  const m = findMoment(id);
  if (!m) return false;
  const checked = ContentPolicy.evaluate(text);
  if (checked.action !== 'allow') return false;
  m.comments.push({ from, name: name || from, text: checked.displayText.slice(0, 200), time: Date.now() });
  store.saveMoments(allMoments(), m.id); // 增量：只同步被评论的这一条
  return true;
}

/** 后台内容审核动作：只改变服务端可见状态，客户端不能自报隐藏/恢复。 */
function moderateMoment(id, action, actor, note) {
  const m = findMoment(id);
  if (!m) return { ok: false, code: 'moment_not_found', msg: '动态不存在' };
  const next = action === 'remove_content' ? 'hidden'
    : action === 'restore_content' ? 'visible' : '';
  if (!next) return { ok: false, code: 'invalid_content_action', msg: '动态处置动作无效' };
  m.moderation = {
    status: next,
    at: Date.now(),
    by: String(actor && actor.adminId || 'moderator').slice(0, 128),
    note: String(note || '').slice(0, 500),
  };
  store.saveMoments(allMoments(), m.id);
  return { ok: true, momentId: m.id, status: next };
}

/** 每条连接看到的 liked 状态不同，按 viewer 分别推送 */
function broadcastMoments(sessions) {
  for (const ss of sessions.values()) {
    if (ss.ws && ss.ws.readyState === 1) {
      try { ss.ws.send(JSON.stringify({ t: 'moment_list', moments: momentListFor(ss.id) })); }
      catch (_) {}
    }
  }
}

function pushUserLists(sessions, bots) {
  for (const ss of sessions.values()) {
    if (!ss.ws || ss.ws.readyState !== 1) continue;
    try {
      ss.ws.send(JSON.stringify({
        t: 'user_list',
        users: [...(bots ? bots.list() : []).map(b => ({ ...b,
          avatar: avatarOf(b.id), following: store.isFollowing(ss.id, b.id),
          friend: store.friendsOf(ss.id).includes(b.id) })),
          ...onlineUsers(sessions, bots, ss.id)],
        stats: store.statsFor(ss.id),
      }));
    } catch (_) {}
  }
}

function targetId(message) {
  const byPublicId = String(message && message.toPublicId || '').trim();
  // 陪玩机器人使用 bot_* 作为明确的公开身份，不经过真人开麦号映射。
  // 它们没有真实用户的内部 UID，因此只允许走机器人白名单和后续关系校验。
  if (byPublicId && byPublicId.startsWith('bot_')) return byPublicId;
  if (byPublicId) return PublicId.lookup(store, byPublicId);
  return String(message && message.to || '').trim();
}

// 客户端只拿公开开麦号；测试机器人没有真人隐私，因此保留 bot_ 伪名作为公开身份。
// 钱包、关系、举报和审计仍使用内部 uid，绝不把这个投影反向用于鉴权。
function publicActorId(id) {
  const raw = String(id || '');
  if (!raw) return '';
  return raw.startsWith('bot_') ? raw : PublicId.publicIdOf(store, raw);
}

/** 通知历史可能来自旧版本，读取时再做一次公开投影，避免旧快照把内部 UID 带回客户端。 */
function publicNotification(item) {
  const out = { ...(item || {}) };
  const project = (rawKey, publicKey) => {
    if (out[rawKey] == null) return;
    if (out[publicKey] == null) out[publicKey] = publicActorId(out[rawKey]);
    delete out[rawKey];
  };
  project('from', 'fromPublicId');
  project('to', 'toPublicId');
  project('target', 'targetPublicId');
  project('peerId', 'peerPublicId');
  project('uid', 'userPublicId');
  return out;
}

function publicUser(id, viewerId, sessions, bots) {
  const bot = bots && bots.isBot(id) ? bots.profile(id) : null;
  const session = findSession(sessions, id);
  const profile = store.getProfile(id) || {};
  return {
    publicId: publicActorId(id),
    name: String((bot && bot.name) || (session && session.name) || profile.name || '玩家'),
    automated: !!bot,
    accountLabel: bot ? 'AI陪伴' : '',
    avatar: avatarOf(id), online: !!(session && session.ws && session.ws.readyState === 1),
    following: store.isFollowing(viewerId, id),
    fans: store.followersOf(id).length,
  };
}

// 关系中心只需要展示和打开公开资料，不应把内部 UID 扩散到客户端。
function relationUser(id, viewerId, sessions, bots) {
  return publicUser(id, viewerId, sessions, bots);
}

/** 资料页统一关系状态。所有可操作性由服务端计算，客户端只负责渲染。 */
function relationState(viewerId, targetId) {
  const following = store.isFollowing(viewerId, targetId);
  const follower = store.isFollowing(targetId, viewerId);
  const blocked = store.isBlocked(viewerId, targetId);
  const blockedBy = store.isBlocked(targetId, viewerId);
  let state = 'stranger';
  if (blocked) state = 'blocked';
  else if (blockedBy) state = 'blocked_by';
  else if (following && follower) state = 'friend';
  else if (following) state = 'following';
  else if (follower) state = 'follower';
  return {
    state, following, follower, friend: following && follower, blocked, blockedBy,
    canFollow: !blocked && !blockedBy && !following,
    canUnfollow: !blocked && !blockedBy && following,
    canMessage: !blocked && !blockedBy,
    canBlock: !blocked && !blockedBy,
    canUnblock: blocked,
    intimacy: viewerId === targetId ? null : Platform.relationView(viewerId, targetId),
    relationship: viewerId === targetId ? null : Platform.relationshipView(viewerId, targetId),
  };
}

function richUserProfile(id, viewerId, sessions, bots) {
  const base = publicUser(id, viewerId, sessions, bots);
  const p = store.getProfile(id) || {};
  const ps = profileState(id);
  const relation = relationState(viewerId, id);
  const stats = store.statsFor(id);
  return {
    user: {
      ...base,
      gender: String(ps.gender || ''),
      ageLabel: ps.youthMode ? '青少年模式' : (ps.isAdult ? '已成年' : ''),
      bio: normalizeBio(p.bio),
      tags: normalizeProfileTags(p.tags),
      profileStyle: normalizeProfileStyle(p.profileStyle),
      following: relation.following,
      follower: relation.follower,
      friend: relation.friend,
      followingCount: stats.following,
      followers: stats.followers,
      friends: stats.friends,
    },
    relation,
    // 公开资料不包含生日、钱包余额、设备信息、后台风控字段。
    platform: Platform.publicProfile(id),
    privacy: { birthDateHidden: true, walletHidden: true },
  };
}

/**
 * 关系中心统一读模型：资料页、动态页、聊天页和房间头像菜单都应从同一份关系投影取状态。
 * 只返回当前用户可见的公开摘要；拉黑双方不会互相出现在列表里，服务端不下发钱包/设备/生日。
 */
function relationshipHub(viewerId, sessions, bots) {
  const me = String(viewerId || '');
  const visible = ids => ids.map(String).filter(id => id && id !== me
    && !store.isBlocked(me, id) && !store.isBlocked(id, me))
    .slice(0, 100);
  const following = store.followingOf(me);
  const followers = store.followersOf(me);
  const friends = store.friendsOf(me);
  return {
    counts: { following: following.length, followers: followers.length, friends: friends.length,
      blocked: (store.state.blocks[me] || []).length },
    following: visible(following).map(id => relationUser(id, me, sessions, bots)),
    followers: visible(followers).map(id => relationUser(id, me, sessions, bots)),
    friends: visible(friends).map(id => relationUser(id, me, sessions, bots)),
    // 黑名单是本人可见的关系管理列表；公开资料仍不下发内部 UID。
    blocked: (store.state.blocks[me] || []).map(String).filter(Boolean).slice(0, 100)
      .map(id => relationUser(id, me, sessions, bots)),
    summary: Platform.relationshipSummary(me),
    playedTogether: store.playedTogether(me, 20),
    notificationsUnread: store.notificationsUnread(me),
  };
}

function relationCopy(value) {
  try { return JSON.parse(JSON.stringify(value == null ? null : value)); } catch (_) { return null; }
}
function socialRelationRequestKey(action, uid, targetUid, rawRequest) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'sr_' + crypto.createHash('sha256')
    .update(`${String(action)}|${String(uid)}|${String(targetUid)}`).digest('hex').slice(0, 40);
}
function socialRelationSnapshot(uid, targetUid) {
  const follows = store.state.follows || {}, blocks = store.state.blocks || {};
  const list = value => [...new Set(Array.isArray(value) ? value.map(x => String(x)).filter(Boolean) : [])];
  return {
    actorFollowing: list(follows[String(uid)]),
    targetFollowing: list(follows[String(targetUid)]),
    actorBlocks: list(blocks[String(uid)]),
    targetBlocks: list(blocks[String(targetUid)]),
  };
}
function socialRelationPlan(action, uid, targetUid, targetPublicId, requestKey, at = Date.now()) {
  const actor = String(uid || ''), target = String(targetUid || '');
  if (!actor || !target || actor === target || !['follow', 'unfollow', 'block', 'unblock'].includes(action)) {
    return { err: '社交关系对象无效' };
  }
  const expectedRelation = socialRelationSnapshot(actor, target);
  if (action === 'follow' && (expectedRelation.actorBlocks.includes(target) || expectedRelation.targetBlocks.includes(actor))) {
    return { err: '该用户暂时不可操作' };
  }
  const nextRelation = relationCopy(expectedRelation);
  const remove = (items, value) => items.filter(x => x !== String(value));
  const add = (items, value) => items.includes(String(value)) ? items : [...items, String(value)];
  if (action === 'follow') nextRelation.actorFollowing = add(nextRelation.actorFollowing, target);
  if (action === 'unfollow') nextRelation.actorFollowing = remove(nextRelation.actorFollowing, target);
  if (action === 'block') {
    nextRelation.actorBlocks = add(nextRelation.actorBlocks, target);
    nextRelation.actorFollowing = remove(nextRelation.actorFollowing, target);
    nextRelation.targetFollowing = remove(nextRelation.targetFollowing, actor);
  }
  if (action === 'unblock') nextRelation.actorBlocks = remove(nextRelation.actorBlocks, target);
  return { ok: true, action, uid: actor, targetUid: target, targetPublicId: String(targetPublicId || ''),
    requestKey, at, expectedRelation, nextRelation,
    response: { ok: true, action, targetPublicId: String(targetPublicId || ''), requestId: requestKey } };
}
function applySocialRelationProjection(uid, targetUid, relation) {
  if (!relation || typeof relation !== 'object') return;
  if (!store.state.follows || typeof store.state.follows !== 'object') store.state.follows = {};
  if (!store.state.blocks || typeof store.state.blocks !== 'object') store.state.blocks = {};
  store.state.follows[String(uid)] = Array.isArray(relation.actorFollowing) ? relation.actorFollowing.slice() : [];
  store.state.follows[String(targetUid)] = Array.isArray(relation.targetFollowing) ? relation.targetFollowing.slice() : [];
  store.state.blocks[String(uid)] = Array.isArray(relation.actorBlocks) ? relation.actorBlocks.slice() : [];
  store.state.blocks[String(targetUid)] = Array.isArray(relation.targetBlocks) ? relation.targetBlocks.slice() : [];
}
async function socialRelationRemote(action, uid, targetUid, targetPublicId, rawRequest) {
  const actor = String(uid || ''), target = String(targetUid || '');
  const key = socialRelationRequestKey(action, actor, target, rawRequest);
  const plan = socialRelationPlan(action, actor, target, targetPublicId, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '社交关系操作失败' };
  const result = await persistence.atomicSocialRelationAction({
    uid: actor, publicId: publicActorId(actor), targetUid: target, targetPublicId: plan.targetPublicId,
    action, requestKey: key, expectedRelation: plan.expectedRelation, nextRelation: plan.nextRelation,
    response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '社交关系操作失败' };
  applySocialRelationProjection(actor, target, result.relation || plan.nextRelation);
  if (!store.state.platform.socialRelationRequests || typeof store.state.platform.socialRelationRequests !== 'object') {
    store.state.platform.socialRelationRequests = {};
  }
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  store.state.platform.socialRelationRequests[key] = relationCopy(base);
  const keys = Object.keys(store.state.platform.socialRelationRequests);
  if (keys.length > 200) keys.slice(0, keys.length - 200)
    .forEach(item => delete store.state.platform.socialRelationRequests[item]);
  return { ...base, duplicate: !!result.duplicate };
}
function enqueueRelationMutation(uid, work) {
  const key = String(uid || '');
  const previous = relationMutationTails.get(key) || Promise.resolve();
  const next = previous.then(work, work);
  const queued = next.finally(() => {
    if (relationMutationTails.get(key) === queued) relationMutationTails.delete(key);
  });
  relationMutationTails.set(key, queued);
  return next;
}
function momentSnapshot(moment) {
  if (!moment || typeof moment !== 'object') return null;
  return {
    id: String(moment.id || ''), from: String(moment.from || ''), name: String(moment.name || '玩家').slice(0, 16),
    text: String(moment.text || '').slice(0, 500), time: Number(moment.time) || 0,
    likes: [...(moment.likes instanceof Set ? moment.likes : new Set(Array.isArray(moment.likes) ? moment.likes : []))].map(String),
    comments: Array.isArray(moment.comments) ? moment.comments.slice(0, 200).map(item => ({
      from: String(item && item.from || ''), name: String(item && item.name || '玩家').slice(0, 16),
      text: String(item && item.text || '').slice(0, 200), time: Number(item && item.time) || 0,
    })) : [],
    moderation: moment.moderation && typeof moment.moderation === 'object' ? relationCopy(moment.moderation) : null,
  };
}
function applyMomentProjection(moment) {
  if (!moment || typeof moment !== 'object') return;
  const next = { ...moment, likes: new Set(Array.isArray(moment.likes) ? moment.likes.map(String) : []),
    comments: Array.isArray(moment.comments) ? moment.comments : [] };
  const index = allMoments().findIndex(item => String(item.id || '') === String(next.id || ''));
  if (index >= 0) allMoments()[index] = next;
  else allMoments().push(next);
  recalcMomentSeq();
}
function momentActionRequestKey(action, uid, momentId, rawRequest) {
  const raw = String(rawRequest || '').trim();
  if (/^[A-Za-z0-9:_-]{8,96}$/.test(raw)) return raw;
  return 'mo_' + crypto.createHash('sha256')
    .update(`${String(action)}|${String(uid)}|${String(momentId || '')}`).digest('hex').slice(0, 40);
}
function momentActionPlan(action, uid, momentId, name, text, requestKey, at = Date.now()) {
  const actor = String(uid || ''), serverName = String(name || '玩家').slice(0, 16);
  if (!actor || !['post', 'like', 'comment'].includes(action)) return { err: '动态操作无效' };
  if (action === 'post') {
    const checked = ContentPolicy.evaluate(String(text || '').slice(0, 500));
    if (checked.action !== 'allow') return { err: checked.userMessage || '内容暂不可发布' };
    const id = 'm_' + crypto.createHash('sha256').update(`${actor}|${requestKey}`).digest('hex').slice(0, 24);
    const nextMoment = { id, from: actor, name: serverName, text: checked.displayText.slice(0, 500), time: at,
      likes: [], comments: [], moderation: null };
    return { ok: true, action, uid: actor, momentId: id, ownerPublicId: publicActorId(actor), serverName,
      text: checked.displayText.slice(0, 500), expectedMoment: null, nextMoment, requestKey, at,
      response: { ok: true, action, momentId: id, requestId: requestKey } };
  }
  const current = findMoment(momentId);
  if (!current) return { err: '动态不存在' };
  const expectedMoment = momentSnapshot(current);
  const nextMoment = momentSnapshot(current);
  if (action === 'like') {
    const likes = nextMoment.likes;
    const atIndex = likes.indexOf(actor);
    if (atIndex >= 0) likes.splice(atIndex, 1); else likes.push(actor);
  } else {
    const checked = ContentPolicy.evaluate(String(text || '').slice(0, 200));
    if (checked.action !== 'allow') return { err: checked.userMessage || '评论内容暂不可发送' };
    nextMoment.comments.push({ from: actor, name: serverName, text: checked.displayText.slice(0, 200), time: at });
    nextMoment.comments = nextMoment.comments.slice(-200);
  }
  return { ok: true, action, uid: actor, momentId: String(momentId), ownerPublicId: publicActorId(current.from),
    serverName, text: action === 'comment' ? nextMoment.comments[nextMoment.comments.length - 1].text : '',
    expectedMoment, nextMoment, requestKey, at,
    response: { ok: true, action, momentId: String(momentId), requestId: requestKey } };
}
async function momentActionRemote(action, uid, momentId, name, text, rawRequest) {
  const actor = String(uid || ''), key = momentActionRequestKey(action, actor, momentId, rawRequest);
  const plan = momentActionPlan(action, actor, momentId, name, text, key, Date.now());
  if (!plan || !plan.ok) return plan || { err: '动态操作失败' };
  const result = await persistence.atomicMomentAction({
    uid: actor, publicId: publicActorId(actor), action, requestKey: key, momentId: plan.momentId,
    ownerPublicId: plan.ownerPublicId, serverName: plan.serverName, text: plan.text,
    expectedMoment: plan.expectedMoment, nextMoment: plan.nextMoment, response: plan.response, at: plan.at,
  });
  if (!result || !result.ok) return result || { err: '动态操作失败' };
  if (result.moment) applyMomentProjection(result.moment);
  if (!store.state.platform.momentActionRequests || typeof store.state.platform.momentActionRequests !== 'object') {
    store.state.platform.momentActionRequests = {};
  }
  const base = result.responsePayload && typeof result.responsePayload === 'object'
    ? result.responsePayload : plan.response;
  store.state.platform.momentActionRequests[key] = relationCopy(base);
  const keys = Object.keys(store.state.platform.momentActionRequests);
  if (keys.length > 200) keys.slice(0, keys.length - 200)
    .forEach(item => delete store.state.platform.momentActionRequests[item]);
  return { ...base, duplicate: !!result.duplicate };
}
function enqueueMomentMutation(uid, work) {
  const key = String(uid || '');
  const previous = momentMutationTails.get(key) || Promise.resolve();
  const next = previous.then(work, work);
  const queued = next.finally(() => {
    if (momentMutationTails.get(key) === queued) momentMutationTails.delete(key);
  });
  momentMutationTails.set(key, queued);
  return next;
}

/** 注册协议处理器。返回 true 表示已处理 */
function makeHandler(sessions, broadcastAll, bots, onProfileChange, onProbeDelivery, onProbeResult) {
  const notifyProfile = (id, name, avatar) => {
    if (typeof onProfileChange === 'function') onProfileChange(id, name, avatar);
  };
  const trackProbeDelivery = (probeId, senderWs, recipientWs) =>
    typeof onProbeDelivery === 'function' ? onProbeDelivery(probeId, senderWs, recipientWs) : { probeId: '', expected: new Set() };
  const reportProbe = (ws, probeId, messageType, status, serverRecipients, peerExpected) => {
    if (typeof onProbeResult === 'function') onProbeResult(ws, probeId, messageType, status, serverRecipients, peerExpected);
  };
  const broadcastProfile = (id, name, avatar) => {
    const profile = JSON.stringify({ t: 'profile', id, publicId: PublicId.publicIdOf(store, id),
      name: name || '玩家', avatar: avatar || '' });
    for (const ss of sessions.values()) {
      if (ss.ws.readyState === 1) ss.ws.send(profile);
    }
    notifyProfile(id, name, avatar);
  };
  const moderateSocialText = (ws, s, source, channel, target) => {
    const decision = ContentPolicy.evaluate(source);
    if (decision.action === 'allow') return decision;
    const blocked = decision.action === 'block';
    const recorded = security.record(blocked ? 'content_policy_blocked' : 'content_policy_review',
      blocked ? 'critical' : 'warn', ws, {
        uid: s.id, target: target || '', roomId: s.roomId || '',
        channel: String(channel || 'social').slice(0, 32), category: decision.category,
        length: decision.length, digest: decision.digest,
      });
    if (recorded) {
      const reportTarget = target || (s.roomId ? `room:${s.roomId}` : 'platform');
      const reportOptions = {
        roomId: s.roomId || '', category: decision.category, source: 'content_policy',
        risk: blocked ? 'high' : 'review',
      };
      // 内容审核也走统一举报入口；策略审核事件采用一次性 requestId。
      void ReportService.create(s.id, reportTarget, `内容安全：${decision.reason}`,
        `${channel || 'social'} 内容审核`, reportOptions, `policy_${crypto.randomBytes(16).toString('hex')}`)
        .catch(() => security.record('report_persist_failed', 'critical', ws,
          { uid: s.id, roomId: s.roomId || '', category: decision.category, source: 'content_policy' }));
    }
    try { ws.send(JSON.stringify({ t: 'err', code: blocked ? 'content_blocked' : 'content_review', msg: decision.userMessage })); } catch (_) {}
    return null;
  };
  return function handleSocial(ws, s, m) {
    switch (m.t) {
      case 'user_lookup': {
        if (!rateAllowed(ws, 'user_lookup')) { rateDenied(ws); return true; }
        const publicId = PublicId.normalize(m.publicId);
        const id = PublicId.lookup(store, publicId);
        if (!publicId || !id || id === s.id
            || store.isBlocked(s.id, id) || store.isBlocked(id, s.id)) {
          ws.send(JSON.stringify({ t: 'user_lookup_error', code: 'not_found', msg: '没有找到这个开麦号' }));
          return true;
        }
        ws.send(JSON.stringify({ t: 'user_lookup_ok', user: publicUser(id, s.id, sessions, bots) }));
        return true;
      }
      case 'user_profile': {
        if (!rateAllowed(ws, 'user_profile')) { rateDenied(ws); return true; }
        const requestedPublicId = String(m.publicId || '').trim();
        const publicId = requestedPublicId.startsWith('bot_')
          ? requestedPublicId : PublicId.normalize(requestedPublicId);
        const id = publicId && publicId.startsWith('bot_')
          ? publicId : (publicId ? PublicId.lookup(store, publicId) : String(m.uid || '').trim());
        const bot = bots && bots.isBot(id);
        const known = !!id && (id === s.id || !!store.getProfile(id) || !!findSession(sessions, id) || bot);
        if (!known) {
          ws.send(JSON.stringify({ t: 'user_profile_error', code: 'not_found', msg: '没有找到这个用户' }));
          return true;
        }
        ws.send(JSON.stringify({ t: 'user_profile_ok', publicId: publicActorId(id),
          ...richUserProfile(id, s.id, sessions, bots) }));
        return true;
      }
      case 'user_list': {
        ws.send(JSON.stringify({
          t: 'user_list',
          users: [...(bots ? bots.list() : []).map(b => ({ ...b,
            avatar: avatarOf(b.id), following: store.isFollowing(s.id, b.id) })),
            ...onlineUsers(sessions, bots, s.id)],
          stats: store.statsFor(s.id),
        }));
        return true;
      }
      case 'relationship_hub': {
        ws.send(JSON.stringify({ t: 'relationship_hub', ...relationshipHub(s.id, sessions, bots) }));
        return true;
      }
      case 'played_together': {
        // 只返回服务端根据真实房间生命周期记录的关系，不暴露房间成员的额外隐私字段。
        ws.send(JSON.stringify({ t: 'played_together', items: store.playedTogether(s.id, 12) }));
        return true;
      }
      case 'notifications': {
        ws.send(JSON.stringify({ t: 'notifications', items: store.notificationsFor(s.id, 50).map(publicNotification),
          unread: store.notificationsUnread(s.id) }));
        return true;
      }
      case 'notifications_read': {
        store.notificationsRead(s.id, m.id || '');
        ws.send(JSON.stringify({ t: 'notifications_ok', unread: store.notificationsUnread(s.id) }));
        return true;
      }
      case 'profile_get': {
        ws.send(JSON.stringify({ t: 'profile_ok', profile: profileState(s.id) }));
        return true;
      }
      case 'profile_update': {
        if (!rateAllowed(ws, 'profile_update')) { rateDenied(ws); return true; }
        let profileMessage = m;
        if (Object.prototype.hasOwnProperty.call(m, 'name') && String(m.name || '').trim()) {
          const checkedName = moderateSocialText(ws, s, m.name, 'profile_name', s.id);
          if (!checkedName) return true;
          profileMessage = { ...profileMessage, name: checkedName.displayText };
        }
        if (Object.prototype.hasOwnProperty.call(m, 'bio') && String(m.bio || '').trim()) {
          const checkedBio = moderateSocialText(ws, s, m.bio, 'profile_bio', s.id);
          if (!checkedBio) return true;
          profileMessage = { ...m, bio: checkedBio.displayText };
        }
        const submit = () => (persistence.remoteAuthoritative === true
          ? applyProfileUpdateRemote(s, { ...profileMessage, clientOrderId: m.clientOrderId || m.requestId })
          : Promise.resolve(applyProfileUpdate(s, profileMessage)))
          .then(result => {
            if (!result.ok) {
              ws.send(JSON.stringify({ t: 'profile_error', msg: result.err || '资料更新失败' }));
              return;
            }
            const p = result.profile;
            broadcastProfile(s.id, p.name, p.avatar);
            ws.send(JSON.stringify({ t: 'profile_ok', profile: p, genderCost: result.genderCost || 0,
              wallet: result.genderCost ? Gift.view(s.id) : undefined }));
          })
          .catch(() => ws.send(JSON.stringify({ t: 'profile_error', msg: '资料更新失败，请稍后重试' })));
        if (persistence.remoteAuthoritative === true) {
          s.profileUpdateTail = (s.profileUpdateTail || Promise.resolve()).then(submit);
        } else {
          submit();
        }
        return true;
      }
      case 'avatar_set': {
        if (!rateAllowed(ws, 'avatar_set')) { rateDenied(ws); return true; }
        const submit = () => (persistence.remoteAuthoritative === true
          ? applyProfileUpdateRemote(s, { avatar: m.avatar, clientOrderId: m.clientOrderId || m.requestId })
          : Promise.resolve(applyProfileUpdate(s, { avatar: m.avatar })))
          .then(result => {
            if (!result.ok) { ws.send(JSON.stringify({ t: 'err', msg: result.err || '头像更新失败' })); return; }
            const p = result.profile;
            broadcastProfile(s.id, p.name, p.avatar);
            ws.send(JSON.stringify({ t: 'avatar_ok', id: s.id, avatar: p.avatar, profile: p }));
          })
          .catch(() => ws.send(JSON.stringify({ t: 'err', msg: '头像更新失败，请稍后重试' })));
        if (persistence.remoteAuthoritative === true) s.profileUpdateTail = (s.profileUpdateTail || Promise.resolve()).then(submit);
        else submit();
        return true;
      }
      case 'profile_set': {
        if (!rateAllowed(ws, 'profile_set')) { rateDenied(ws); return true; }
        const checkedName = moderateSocialText(ws, s, m.name, 'profile_name', s.id);
        if (!checkedName) return true;
        const submit = () => (persistence.remoteAuthoritative === true
          ? applyProfileUpdateRemote(s, { name: checkedName.displayText, clientOrderId: m.clientOrderId || m.requestId })
          : Promise.resolve(applyProfileUpdate(s, { name: checkedName.displayText })))
          .then(result => {
            if (!result.ok) { ws.send(JSON.stringify({ t: 'err', msg: result.err || '昵称更新失败' })); return; }
            const p = result.profile;
            broadcastProfile(s.id, p.name, p.avatar);
            ws.send(JSON.stringify({ t: 'profile_ok', profile: p }));
          })
          .catch(() => ws.send(JSON.stringify({ t: 'err', msg: '昵称更新失败，请稍后重试' })));
        if (persistence.remoteAuthoritative === true) s.profileUpdateTail = (s.profileUpdateTail || Promise.resolve()).then(submit);
        else submit();
        return true;
      }
      case 'dm_send': {
        if (!rateAllowed(ws, 'dm_send')) {
          rateDenied(ws);
          reportProbe(ws, m._probeId, m.t, 'rejected_rate_limit', 0, 0);
          return true;
        }
        const to = targetId(m);
        const text = String(m.text || '').trim().slice(0, 300);
        if (m.toPublicId && !to) {
          const probeRef = m._probeId ? { _probeId: m._probeId } : {};
          ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个开麦号', ...probeRef }));
          reportProbe(ws, m._probeId, m.t, 'rejected_user_not_found', 0, 0);
          return true;
        }
        if (!to || !text || to === s.id) {
          reportProbe(ws, m._probeId, m.t, 'rejected_invalid', 0, 0);
          return true;
        }
        const checked = moderateSocialText(ws, s, text, 'private_message', to);
        if (!checked) {
          reportProbe(ws, m._probeId, m.t, 'rejected_policy', 0, 0);
          return true;
        }
        const safeText = checked.displayText;
        if (store.isBlocked(s.id, to) || store.isBlocked(to, s.id)) {
          const probeRef = m._probeId ? { _probeId: m._probeId } : {};
          ws.send(JSON.stringify({ t: 'err', code: 'blocked', msg: '你们之间暂时无法发送消息', ...probeRef }));
          reportProbe(ws, m._probeId, m.t, 'rejected_blocked', 0, 0);
          return true;
        }
        const at = Date.now();
        // 每日任务 chat3：私聊事件带真实接收方，客户端无法自报完成
        events.emit('chat', { from: s.id, to, text: safeText, private: true,
          eventRef: `dm_chat:${s.id}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}` });
        const payload = { t: 'dm', fromPublicId: publicActorId(s.id), fromName: s.name,
           fromAvatar: avatarOf(s.id), text: safeText, time: at };
        // 发送方回执走独立 dm_sent：会话 id 取 to（对方），不再是 from（我自己）。
        // 旧实现把 payload 原样回给发送方，MainActivity 用 from 建会话，
        // 结果「我发给别人」被记成「我和自己聊天」。
        const ack = (peerName, peerAvatar) => ({
          t: 'dm_sent', fromPublicId: publicActorId(s.id),
          fromName: s.name, fromAvatar: avatarOf(s.id),
          toPublicId: publicActorId(to), peerPublicId: publicActorId(to),
          peerName: String(peerName || '玩家'), peerAvatar: peerAvatar || '',
           text: safeText, time: at,
        });
        const bot = bots && bots.isBot(to) ? bots.profile(to) : null;
        if (bot) {
          if (ws.readyState === 1) ws.send(JSON.stringify(ack(bot.name, avatarOf(to))));
          reportProbe(ws, m._probeId, m.t, 'bot_handler', 0, 0);
          bots.receiveDM(s, to, safeText);
          return true;
        }
        const tgt = findSession(sessions, to);
        if (tgt && tgt.ws.readyState === 1) {
          const deliveryProbe = trackProbeDelivery(m._probeId, ws, tgt.ws);
          if (deliveryProbe.expected.size) payload._probeDeliveryId = deliveryProbe.probeId;
          tgt.ws.send(JSON.stringify(payload));
          const sentAck = ack(tgt.name, avatarOf(to));
          if (m._probeId) sentAck._probeId = m._probeId;
          ws.send(JSON.stringify(sentAck));
          reportProbe(ws, m._probeId, m.t, 'accepted', 1, deliveryProbe.expected.size);
        } else {
          // 对方离线：消息入队待其上线补投，并给发送方回执（会话列表可见、标注未送达）。
          // 旧实现只回 err 并丢掉消息，私聊退化成「必须同时在线」。
          queueOffline(to, payload);
          const a = ack('玩家', avatarOf(to));
          a.delivered = false;
          if (m._probeId) a._probeId = m._probeId;
          if (ws.readyState === 1) ws.send(JSON.stringify(a));
          reportProbe(ws, m._probeId, m.t, 'queued_offline', 0, 0);
        }
        return true;
      }
      case 'follow':
      case 'unfollow': {
        if (!rateAllowed(ws, 'follow')) { rateDenied(ws); return true; }
        const to = targetId(m);
        if (m.toPublicId && !to) {
          ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个开麦号' }));
          return true;
        }
        if (!to || to === s.id) return true;
        if (store.isBlocked(s.id, to) || store.isBlocked(to, s.id)) {
          ws.send(JSON.stringify({ t: 'err', code: 'blocked', msg: '该用户暂时不可操作' }));
          return true;
        }
        const bot = bots && bots.isBot(to) ? bots.profile(to) : null;
        const tgt = findSession(sessions, to);
        const isFollow = m.t === 'follow';
        if (isFollow && !bot && (!tgt || tgt.ws.readyState !== 1)) {
          ws.send(JSON.stringify({ t: 'err', msg: '对方当前不在线' }));
          return true;
        }
        const targetPublicId = publicActorId(to);
        const finish = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'social_relation_failed', msg: result && result.err || '关系操作失败，请稍后重试' }));
            return;
          }
          if (isFollow) store.notify(to, 'follow', { fromPublicId: publicActorId(s.id), fromName: s.name,
            fromAvatar: avatarOf(s.id) });
          ws.send(JSON.stringify({ t: 'follow_ok', toPublicId: targetPublicId,
            name: bot ? bot.name : (tgt ? tgt.name : '玩家'), follow: isFollow, stats: store.statsFor(s.id),
            duplicate: !!result.duplicate }));
          if (tgt && tgt.ws.readyState === 1) {
            tgt.ws.send(JSON.stringify({ t: isFollow ? 'follow' : 'unfollow',
              fromPublicId: publicActorId(s.id), fromName: s.name, fromAvatar: avatarOf(s.id),
              targetPublicId, at: Date.now() }));
          }
          if (isFollow && bot && bots) bots.onFollow(s, to);
          pushUserLists(sessions, bots);
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicSocialRelationAction === 'function') {
          enqueueRelationMutation(s.id, () => socialRelationRemote(isFollow ? 'follow' : 'unfollow', s.id, to,
            targetPublicId, m.requestId || m.clientOrderId).then(finish)
            .catch(() => finish({ err: '关系操作失败，请稍后重试' })));
        } else {
          if (isFollow) store.follow(s.id, to); else store.unfollow(s.id, to);
          finish({ ok: true });
        }
        return true;
      }
      case 'block':
      case 'unblock': {
        const requestId = String(m.requestId || m.clientOrderId || '');
        if (!rateAllowed(ws, 'block')) { rateDenied(ws, requestId); return true; }
        const to = targetId(m);
        if (m.toPublicId && !to) {
          ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个开麦号', requestId }));
          return true;
        }
        if (!to || to === s.id) return true;
        const on = m.t === 'block';
        const targetPublicId = publicActorId(to);
        const finish = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'social_relation_failed', msg: result && result.err || '关系操作失败，请稍后重试', requestId }));
            return;
          }
          ws.send(JSON.stringify({ t: 'block_ok', toPublicId: targetPublicId, blocked: on, duplicate: !!result.duplicate, requestId }));
          security.record(on ? 'user_block' : 'user_unblock', 'info', ws, { uid: s.id, target: to });
          pushUserLists(sessions, bots);
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicSocialRelationAction === 'function') {
          enqueueRelationMutation(s.id, () => socialRelationRemote(on ? 'block' : 'unblock', s.id, to,
            targetPublicId, m.requestId || m.clientOrderId).then(finish)
            .catch(() => finish({ err: '关系操作失败，请稍后重试' })));
        } else {
          if (on) store.block(s.id, to); else store.unblock(s.id, to);
          if (on) {
            // 屏蔽后立即撤销单向关注，防止被屏蔽者继续出现在关系推荐里。
            store.unfollow(s.id, to);
            store.unfollow(to, s.id);
          }
          finish({ ok: true });
        }
        return true;
      }
      case 'report': {
        const requestId = String(m.requestId || m.clientOrderId || '');
        if (!rateAllowed(ws, 'report')) { rateDenied(ws, requestId); return true; }
        const to = targetId(m);
        if (m.toPublicId && !to) {
          ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个开麦号', requestId }));
          return true;
        }
        const reason = String(m.reason || '其他').slice(0, 80);
        const context = String(m.context || '').slice(0, 120);
        if (!to || to === s.id) return true;
        const mappedTarget = store.state.platform && store.state.platform.publicIds
          && store.state.platform.publicIds.byUid && store.state.platform.publicIds.byUid[to];
        const knownTarget = !!mappedTarget || !!store.getProfile(to) || !!findSession(sessions, to)
          || !!(bots && bots.isBot(to));
        if (!knownTarget) {
          ws.send(JSON.stringify({ t: 'err', code: 'user_not_found', msg: '没有找到这个用户', requestId }));
          return true;
        }
        const targetPublicId = publicActorId(to);
        const finishReport = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'report_failed', msg: result && result.err || '举报提交失败，请稍后重试', requestId }));
            return;
          }
          if (!result.duplicate) security.record('user_report', 'warn', ws, { uid: s.id, target: to, reason });
          ws.send(JSON.stringify({ t: 'report_ok', toPublicId: targetPublicId, reportId: result.reportId,
            duplicate: !!result.duplicate, msg: '举报已提交，平台会进行核查', requestId }));
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicReportCreate === 'function') {
          enqueueRelationMutation(s.id, () => ReportService.create(s.id, to, reason, context,
            { roomId: s.roomId || '', category: 'user', source: 'user_report', risk: 'review' },
            m.requestId || m.clientOrderId, targetPublicId)
            .then(finishReport).catch(() => finishReport({ err: '举报提交失败，请稍后重试' })));
        } else {
          const rec = store.addReport(s.id, to, reason, context, {
            roomId: s.roomId || '', orgId: process.env.KM_ORG_ID || 'kaimaila', requestId: m.requestId,
          });
          security.record('user_report', 'warn', ws, { uid: s.id, target: to, reason });
          finishReport({ ok: true, reportId: rec.reportId, duplicate: !!rec.duplicate });
        }
        return true;
      }
      case 'moment_list': {
        ws.send(JSON.stringify({ t: 'moment_list', moments: momentListFor(s.id) }));
        return true;
      }
      case 'moment_post': {
        if (!rateAllowed(ws, 'moment_post')) { rateDenied(ws); return true; }
         const text = String(m.text || '').trim().slice(0, 500);
        if (!text) return true;
         const checked = moderateSocialText(ws, s, text, 'moment_post', 'moment');
         if (!checked) return true;
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMomentAction === 'function') {
          enqueueMomentMutation(s.id, () => momentActionRemote('post', s.id, '', s.name, checked.displayText,
            m.requestId || m.clientOrderId).then(result => {
              if (!result || result.err) {
                ws.send(JSON.stringify({ t: 'err', code: 'moment_post_failed', msg: result && result.err || '动态发布失败，请稍后重试' }));
                return;
              }
              const mo = findMoment(result.momentId);
              broadcastMoments(sessions);
              if (bots && mo) bots.onMomentPost(mo, s);
            }).catch(() => ws.send(JSON.stringify({ t: 'err', code: 'moment_post_failed', msg: '动态发布失败，请稍后重试' }))));
        } else {
          const mo = addMoment(s.id, s.name, checked.displayText);
          broadcastMoments(sessions);
          if (bots) bots.onMomentPost(mo, s);
        }
        return true;
      }
      case 'moment_like': {
        if (!rateAllowed(ws, 'moment_like')) { rateDenied(ws); return true; }
        const targetMoment = findMoment(m.id);
        if (!targetMoment) return true;
        if (momentBlocked(s.id, targetMoment.from)) {
          ws.send(JSON.stringify({ t: 'err', code: 'blocked', msg: '该动态不可操作' }));
          return true;
        }
        const finishLike = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'moment_like_failed', msg: result && result.err || '动态点赞失败，请稍后重试' }));
            return;
          }
          const mo = store.state.moments.find(x => x.id === m.id);
          if (!result.duplicate) {
            events.emit('like', { from: s.id, to: mo ? mo.from : '', momentId: m.id });
            if (mo && mo.from !== s.id) store.notify(mo.from, 'moment_like', {
              fromPublicId: publicActorId(s.id), fromName: s.name, momentId: m.id });
          }
          broadcastMoments(sessions);
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMomentAction === 'function') {
          enqueueMomentMutation(s.id, () => momentActionRemote('like', s.id, m.id, s.name, '',
            m.requestId || m.clientOrderId).then(finishLike)
            .catch(() => finishLike({ err: '动态点赞失败，请稍后重试' })));
        } else {
          if (setLike(m.id, s.id) === false) return true;
          finishLike({ ok: true });
        }
        return true;
      }
      case 'moment_comment': {
        if (!rateAllowed(ws, 'moment_comment')) { rateDenied(ws); return true; }
         const targetMoment = findMoment(m.id);
         if (!targetMoment) return true;
         if (momentBlocked(s.id, targetMoment.from)) {
           ws.send(JSON.stringify({ t: 'err', code: 'blocked', msg: '该动态不可操作' }));
           return true;
         }
         const text = String(m.text || '').trim().slice(0, 200);
         if (!text) return true;
         const checked = moderateSocialText(ws, s, text, 'moment_comment', `moment:${m.id}`);
         if (!checked) return true;
        const finishComment = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'moment_comment_failed', msg: result && result.err || '评论失败，请稍后重试' }));
            return;
          }
          const mo = store.state.moments.find(x => x.id === m.id);
          if (!result.duplicate && mo && mo.from !== s.id) store.notify(mo.from, 'moment_comment', {
            fromPublicId: publicActorId(s.id), fromName: s.name, momentId: m.id });
          broadcastMoments(sessions);
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicMomentAction === 'function') {
          enqueueMomentMutation(s.id, () => momentActionRemote('comment', s.id, m.id, s.name, checked.displayText,
            m.requestId || m.clientOrderId).then(finishComment)
            .catch(() => finishComment({ err: '评论失败，请稍后重试' })));
        } else {
          if (!addComment(m.id, s.id, s.name, checked.displayText)) return true;
          finishComment({ ok: true });
        }
        return true;
      }
      case 'moment_report': {
        if (!rateAllowed(ws, 'report')) { rateDenied(ws); return true; }
        const mo = findMoment(m.id);
        if (!mo) {
          ws.send(JSON.stringify({ t: 'err', code: 'moment_not_found', msg: '这条动态已不存在' }));
          return true;
        }
        if (mo.from === s.id) {
          ws.send(JSON.stringify({ t: 'err', code: 'cannot_report_own_moment', msg: '不能举报自己的动态' }));
          return true;
        }
        const reason = String(m.reason || '其他').trim().slice(0, 40) || '其他';
        const allowed = new Set(['色情低俗', '政治敏感', '骚扰辱骂', '诈骗引流', '未成年人风险', '其他']);
        const safeReason = allowed.has(reason) ? reason : '其他';
        const targetRef = `moment:${mo.id}`;
        const targetPublicId = publicActorId(mo.from);
        const finishMomentReport = result => {
          if (!result || result.err) {
            ws.send(JSON.stringify({ t: 'err', code: 'report_failed', msg: result && result.err || '举报提交失败，请稍后重试' }));
            return;
          }
          if (!result.duplicate) security.record('moment_report', 'warn', ws, {
            uid: s.id, target: targetRef, reportId: result.reportId, category: safeReason,
          });
          ws.send(JSON.stringify({ t: 'report_ok', momentId: mo.id,
            reportId: result.reportId, duplicate: !!result.duplicate, msg: '举报已提交，平台会进行核查' }));
        };
        if (persistence.remoteAuthoritative === true && typeof persistence.atomicReportCreate === 'function') {
          enqueueRelationMutation(s.id, () => ReportService.create(s.id, targetRef,
            `动态举报：${safeReason}`, '广场动态', {
              roomId: s.roomId || '', category: 'moment', source: 'user_report', risk: 'review',
            }, m.requestId || m.clientOrderId, targetPublicId).then(finishMomentReport)
            .catch(() => finishMomentReport({ err: '举报提交失败，请稍后重试' })));
        } else {
          const rec = store.addReport(s.id, targetRef, `动态举报：${safeReason}`, '广场动态', {
            roomId: s.roomId || '', orgId: process.env.KM_ORG_ID || 'kaimaila',
            category: 'moment', source: 'user_report', risk: 'review', requestId: m.requestId,
          });
          security.record('moment_report', 'warn', ws, {
            uid: s.id, target: targetRef, reportId: rec.reportId, category: safeReason,
          });
          finishMomentReport({ ok: true, reportId: rec.reportId, duplicate: !!rec.duplicate });
        }
        return true;
      }
      default: return false;
    }
  };
}

module.exports = {
  makeHandler, onlineUsers, momentListFor, pushUserLists, avatarOf,
  profileState, validateAvatar,
  addMoment, setLike, addComment, moderateMoment, broadcastMoments, recalcMomentSeq,
  removeLegacySeedMoments,
  flushOffline,
};
