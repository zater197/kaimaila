/*
 * 轻量持久化：用户资料 / 头像 / 关注关系 / 朋友圈动态。
 * 目标：本机测试版本重启服务后数据不丢；生产模式由 persistence 适配器接管远端投影。
 * 写入采用「临时文件 + 原子改名 + 防抖」，避免并发写坏文件。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const persistence = require('./persistence');
const NotificationCenter = require('./notification_center');
const PublicId = require('./public_id');

const FILE = process.env.KM_DATA_FILE || path.join(__dirname, 'data', 'store.json');
const BACKUP_DIR = path.resolve(process.env.KM_BACKUP_DIR || path.join(path.dirname(FILE), 'backups'));
const BACKUP_INTERVAL_MS = Math.max(0, Number(process.env.KM_BACKUP_INTERVAL_MS || 15 * 60 * 1000));
const BACKUP_KEEP = 7;
let lastBackupAt = 0;
// platform：变现飞轮的状态（双币金币/三重等级/称号/亲密值/粉丝团/师徒/家族/守护/房间等级/签到任务）。
// 与 users/follows 并列持久化，云禁用时本地即权威。
const DEFAULT = { users: {}, follows: {}, moments: [], playHistory: {}, blocks: {}, reports: [], notifications: {}, notificationSeq: 1, platform: { profiles: {}, relations: {}, bonds: {}, ringInventories: {}, ringDrops: {}, assetInventories: {}, weddings: {}, roomStats: {}, giftEvents: {}, eventOutbox: {}, fans: {}, mentors: {}, families: {}, guards: {}, roomLevels: {}, relationAuctions: {}, orders: {}, walletActions: {}, rechargeOrders: {}, rechargeLedger: [], walletLedger: [], walletBuckets: {}, accounts: {}, publicIds: { next: 1, byUid: {}, byId: {} }, leaderboard: { users: {} }, ops: { accountDeletionRequests: [], promotions: {}, approvals: { requests: {} } } } };

function emptyPlatform() {
  return { profiles: {}, relations: {}, bonds: {}, ringInventories: {}, ringDrops: {}, assetInventories: {}, weddings: {}, roomStats: {}, giftEvents: {}, eventOutbox: {}, fans: {}, mentors: {}, families: {}, guards: {}, roomLevels: {}, relationAuctions: {}, orders: {}, walletActions: {}, rechargeOrders: {}, rechargeLedger: [], walletLedger: [], walletBuckets: {}, accounts: {}, publicIds: { next: 1, byUid: {}, byId: {} }, leaderboard: { users: {} }, ops: { accountDeletionRequests: [], promotions: {}, approvals: { requests: {} } } };
}

let state = load();
let timer = null;
let stateRevision = 0;

function securityEvent(type, detail) {
  try {
    // 延迟加载，避免持久化模块初始化时形成循环依赖；安全日志失败不能阻塞恢复。
    require('./security_log').record(type, 'critical', null, detail);
  } catch (_) {}
}

function normalise(raw) {
  return {
    users: raw && raw.users && typeof raw.users === 'object' ? raw.users : {},
    follows: raw && raw.follows && typeof raw.follows === 'object' ? raw.follows : {},
    playHistory: raw && raw.playHistory && typeof raw.playHistory === 'object' ? raw.playHistory : {},
    blocks: raw && raw.blocks && typeof raw.blocks === 'object' ? raw.blocks : {},
    reports: Array.isArray(raw && raw.reports) ? raw.reports : [],
    notifications: raw && raw.notifications && typeof raw.notifications === 'object' ? raw.notifications : {},
    notificationSeq: Number(raw && raw.notificationSeq) || 1,
    // 落盘时 likes 是数组，但运行期 social.js 按 Set 用 .has/.delete。
    // 冷启动必须转回 Set，否则云不可用/无云端 moments 时 moment_list 直接崩溃。
    moments: Array.isArray(raw && raw.moments)
      ? raw.moments.map(m => ({
          ...m,
          likes: new Set(Array.isArray(m.likes) ? m.likes : []),
          comments: Array.isArray(m.comments) ? m.comments : [],
        }))
      : [],
    platform: (() => {
      const platform = (raw && raw.platform && typeof raw.platform === 'object')
        ? Object.assign(emptyPlatform(), raw.platform) : emptyPlatform();
      if (!Array.isArray(platform.walletLedger)) platform.walletLedger = [];
      return platform;
    })(),
  };
}

function restoreFromBackup() {
  const prefix = path.basename(FILE) + '.';
  try {
    const candidates = fs.readdirSync(BACKUP_DIR)
      .filter(name => name.startsWith(prefix) && name.endsWith('.bak'))
      .sort()
      .reverse();
    for (const name of candidates) {
      const backup = path.join(BACKUP_DIR, name);
      try {
        const raw = JSON.parse(fs.readFileSync(backup, 'utf8'));
        const recovered = normalise(raw);
        // 启动阶段立即修复主快照；后续 save() 仍会通过临时文件原子替换。
        const tmp = FILE + '.recovered.tmp';
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.copyFileSync(backup, tmp);
        fs.renameSync(tmp, FILE);
        securityEvent('snapshot_recovered', { backup: name });
        console.error('[store] main snapshot recovered from backup', name);
        return recovered;
      } catch (_) {
        // 最新备份损坏时继续尝试更早的一份，直到找到可解析快照。
      }
    }
  } catch (_) {}
  return null;
}

function load() {
  // 生产候选模式不读取本机 JSON；先以空内存状态启动，再由 persistence.hydrate
  // 从远端投影和规范化账务表恢复。这样不会把开发机快照偷偷当成生产权威。
  if (persistence.remoteAuthoritative === true) {
    console.log('[store] remote authoritative mode; local JSON is not read');
    return JSON.parse(JSON.stringify(DEFAULT));
  }
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return normalise(raw);
  } catch (error) {
    const recovered = restoreFromBackup();
    if (recovered) return recovered;
    if (error.code !== 'ENOENT') {
      securityEvent('snapshot_recovery_failed', { reason: 'no_valid_backup' });
    }
    console.error('[store] no valid snapshot or backup; starting empty state', error.code || error.message);
    return JSON.parse(JSON.stringify(DEFAULT));
  }
}

// 串行异步落盘：避免 writeFileSync 在大 state（数百 KB）时阻塞事件循环，
// 造成送礼/语音信令抖动；串行链保证不会出现旧快照覆盖新快照。
let writeChain = Promise.resolve();

async function backupSnapshot() {
  const now = Date.now();
  if (BACKUP_INTERVAL_MS > 0 && now - lastBackupAt < BACKUP_INTERVAL_MS) return;
  await fs.promises.mkdir(BACKUP_DIR, { recursive: true });
  const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const target = path.join(BACKUP_DIR, path.basename(FILE) + '.' + stamp + '.bak');
  await fs.promises.copyFile(FILE, target);
  lastBackupAt = now;
  const prefix = path.basename(FILE) + '.';
  const files = (await fs.promises.readdir(BACKUP_DIR))
    .filter(name => name.startsWith(prefix) && name.endsWith('.bak'))
    .sort()
    .reverse();
  await Promise.all(files.slice(BACKUP_KEEP).map(name =>
    fs.promises.unlink(path.join(BACKUP_DIR, name)).catch(() => {})));
}

function save() {
  const revision = stateRevision;
  writeChain = writeChain.then(async () => {
    try {
      const dir = path.dirname(FILE);
      await fs.promises.mkdir(dir, { recursive: true });
      // 内存里 likes 是 Set（支持 O(1) 增删/查），落盘才是数组。
      // 直接 stringify(state) 会把 Set 写成 {}，重启后点赞全丢。
      const snapshot = {
        users: state.users,
        follows: state.follows,
        playHistory: state.playHistory,
        blocks: state.blocks,
        reports: state.reports.slice(-2000),
        notifications: state.notifications,
        notificationSeq: state.notificationSeq,
        platform: state.platform,
        moments: state.moments.map(m => ({
          id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
          likes: [...(m.likes instanceof Set ? m.likes : new Set(Array.isArray(m.likes) ? m.likes : []))],
          comments: m.comments, moderation: m.moderation || null,
        })),
      };
      if (persistence.remoteAuthoritative === true) {
        const result = await persistence.saveState(snapshot);
        if (result && result.ok === false) throw new Error(result.err || 'remote state projection failed');
        return;
      }
      const tmp = FILE + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
      // A critical wallet commit may have replaced the snapshot while this
      // debounced write was in flight. Never let its older view win.
      if (revision !== stateRevision) {
        await fs.promises.unlink(tmp).catch(() => {});
        return;
      }
      await fs.promises.rename(tmp, FILE);
      // Close the narrow rename race where a critical commit happened after
      // the revision check but before the asynchronous rename completed.
      if (revision !== stateRevision) {
        const repairTmp = FILE + '.repair.tmp';
        const latest = JSON.stringify(snapshotState());
        fs.writeFileSync(repairTmp, latest, 'utf8');
        fs.renameSync(repairTmp, FILE);
      }
      try { await backupSnapshot(); }
      catch (backupError) { console.error('[store] backup failed', backupError.message); }
      // 平台资产镜像上云：整包单行，云不可用时 upsertPlatform 内部直接返回，不影响本地落盘。
      try { persistence.upsertPlatform(state.platform); } catch (_) {}
    } catch (e) {
      console.error('[store] save failed', e.message);
    }
  });
  return writeChain;
}

function saveSoon() {
  stateRevision += 1;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; save(); }, 120);
  if (timer.unref) timer.unref();
}

function snapshotState(platformOverride = state.platform) {
  return {
    users: state.users,
    follows: state.follows,
    playHistory: state.playHistory,
    blocks: state.blocks,
    reports: state.reports.slice(-2000),
    notifications: state.notifications,
    notificationSeq: state.notificationSeq,
    platform: platformOverride,
    moments: state.moments.map(m => ({
      id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
      likes: [...(m.likes instanceof Set ? m.likes : new Set(Array.isArray(m.likes) ? m.likes : []))],
      comments: m.comments, moderation: m.moderation || null,
    })),
  };
}

/**
 * 本机单实例模式的关键钱包事务：在内存副本上完成全部改动，先 fsync 临时
 * 快照并原子替换，再切换内存状态。失败时旧余额和旧流水都保持不变。
 */
function transactPlatformSync(mutator) {
  if (persistence.remoteAuthoritative === true) {
    return { ok: false, err: 'remote authoritative store cannot use local transaction' };
  }
  if (typeof mutator !== 'function') return { ok: false, err: 'transaction callback required' };
  let draft;
  try { draft = JSON.parse(JSON.stringify(state.platform || {})); }
  catch (_) { return { ok: false, err: 'platform snapshot clone failed' }; }
  let result;
  try { result = mutator(draft); }
  catch (error) { return { ok: false, err: error.message || 'transaction rejected' }; }
  if (!result || result.ok !== true) return result || { ok: false, err: 'transaction rejected' };

  const previous = state.platform;
  const nextRevision = stateRevision + 1;
  const tmp = FILE + '.critical.tmp';
  let fd = null;
  try {
    if (timer) { clearTimeout(timer); timer = null; }
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const serialized = JSON.stringify(snapshotState(draft));
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, serialized, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    fs.renameSync(tmp, FILE);
    state.platform = draft;
    stateRevision = nextRevision;
    // Other unsaved state changes made before this transaction are included in
    // its snapshot. Changes made afterward will schedule their own save.
    try { persistence.upsertPlatform(state.platform); } catch (_) {}
    return result;
  } catch (error) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    state.platform = previous;
    stateRevision = nextRevision;
    try { require('./security_log').record('critical_wallet_snapshot_failed', 'critical', null, {
      reason: String(error && error.message || error).slice(0, 160),
    }); } catch (_) {}
    // Preserve a retry path for unrelated pending snapshot state.
    saveSoon();
    return { ok: false, err: '钱包交易未能安全保存，请稍后重试' };
  }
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
  persistence.upsertUser(k, cur);
  return cur;
}

/** 公开开麦号与内部 uid 分离；公开号一旦发放就不再随昵称/登录方式变化。 */
function setPublicId(id, publicId) {
  if (!id || !publicId) return null;
  const k = String(id);
  const cur = state.users[k] || { name: '玩家' };
  cur.publicId = String(publicId);
  state.users[k] = cur;
  saveSoon();
  persistence.upsertUser(k, cur);
  return cur;
}

function setAvatar(id, avatar) {
  if (!id) return null;
  const k = String(id);
  const cur = state.users[k] || { name: '玩家' };
  cur.avatar = String(avatar || '');
  state.users[k] = cur;
  saveSoon();
  persistence.upsertUser(k, cur);
  return cur;
}

function follow(from, to) {
  if (!from || !to || from === to) return false;
  const k = String(from), t = String(to);
  if (!state.follows[k]) state.follows[k] = [];
  if (!state.follows[k].includes(t)) {
    state.follows[k].push(t);
    persistence.upsertFollow(k, t);
  }
  saveSoon();
  return true;
}

function unfollow(from, to) {
  const k = String(from);
  if (!state.follows[k]) return false;
  state.follows[k] = state.follows[k].filter(x => x !== String(to));
  persistence.deleteFollow(k, String(to));
  saveSoon();
  return true;
}

function isFollowing(from, to) {
  const actor = String(from || '');
  if (actor.startsWith('bot_')) return false;
  const arr = state.follows[actor];
  return !!arr && arr.includes(String(to));
}

function followingOf(id) { return (state.follows[String(id)] || []).slice(); }

function followersOf(id) {
  const target = String(id);
  const out = [];
  for (const [k, arr] of Object.entries(state.follows)) {
    if (!String(k).startsWith('bot_') && Array.isArray(arr) && arr.includes(target)) out.push(k);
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

function block(from, to) {
  const a = String(from || ''), b = String(to || '');
  if (!a || !b || a === b) return false;
  if (!Array.isArray(state.blocks[a])) state.blocks[a] = [];
  if (!state.blocks[a].includes(b)) state.blocks[a].push(b);
  saveSoon();
  return true;
}

function unblock(from, to) {
  const a = String(from || '');
  state.blocks[a] = (state.blocks[a] || []).filter(x => x !== String(to || ''));
  saveSoon();
  return true;
}

function isBlocked(from, to) {
  return (state.blocks[String(from || '')] || []).includes(String(to || ''));
}

function addReport(from, to, reason, context, extra) {
  const meta = extra && typeof extra === 'object' ? extra : {};
  const requestId = /^[A-Za-z0-9:_-]{8,96}$/.test(String(meta.requestId || '').trim())
    ? String(meta.requestId).trim() : '';
  if (requestId) {
    const duplicate = state.reports.find(row => row && String(row.from || '') === String(from || '')
      && row.requestId === requestId);
    if (duplicate) return { ...duplicate, duplicate: true };
  }
  const rec = { reportId: 'r_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'),
    from: String(from || ''), to: String(to || ''),
    reason: String(reason || '其他').slice(0, 80),
    context: String(context || '').slice(0, 120), at: Date.now(), status: 'open',
    orgId: String(meta.orgId || process.env.KM_ORG_ID || 'kaimaila').slice(0, 64),
    roomId: String(meta.roomId || '').slice(0, 64),
     category: String(meta.category || '').slice(0, 64),
     source: String(meta.source || '').slice(0, 64),
     risk: String(meta.risk || '').slice(0, 32),
    requestId,
    assignedTo: '', reviewedAt: 0, reviewedBy: '', decision: '', action: '', note: '' };
  state.reports.push(rec);
  if (state.reports.length > 2000) state.reports.splice(0, state.reports.length - 2000);
  saveSoon();
  return rec;
}

const notifications = new NotificationCenter(state, 100);
function notify(to, kind, data) { const item = notifications.add(to, kind, data); if (item) saveSoon(); return item; }
function notificationsFor(id, limit) { return notifications.list(id, limit); }
function notificationsUnread(id) { return notifications.unreadCount(id); }
function notificationsRead(id, itemId) { notifications.markRead(id, itemId); saveSoon(); return true; }

/**
 * 真实离房事件记录“⼀起玩过”：只由服务端在房间生命周期里调用，
 * 不接受客户端传入时长/局数，避免伪造关系或刷榜。
 */
function recordPlay(a, b, kind, roomName, seconds) {
  const left = String(a || ''), right = String(b || '');
  if (!left || !right || left === right || left.startsWith('bot_') || right.startsWith('bot_')) return false;
  const key = [left, right].sort().join('|');
  const old = state.playHistory[key] || { a: left, b: right, plays: 0, seconds: 0, kind: '', roomName: '', lastAt: 0 };
  old.plays = Math.min(9999, (Number(old.plays) || 0) + 1);
  old.seconds = Math.min(31536000, (Number(old.seconds) || 0) + Math.max(0, Math.min(86400, Math.floor(Number(seconds) || 0))));
  old.kind = String(kind || old.kind || 'chat').slice(0, 24);
  old.roomName = String(roomName || old.roomName || '一起玩').slice(0, 60);
  old.lastAt = Date.now();
  state.playHistory[key] = old;
  saveSoon();
  return true;
}

function playedTogether(id, limit = 12) {
  const me = String(id || '');
  if (!me) return [];
  const label = { ww: '狼人杀', tr: '方块对战', companion: '陪伴房', party: '聚会房', chat: '语音房', music: '音乐房', game: '游戏房' };
  return Object.values(state.playHistory)
    .filter(x => x && (String(x.a) === me || String(x.b) === me))
    .sort((a, b) => (Number(b.lastAt) || 0) - (Number(a.lastAt) || 0))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 12)))
    .map(x => {
      const peer = String(x.a) === me ? String(x.b) : String(x.a);
      if (isBlocked(me, peer) || isBlocked(peer, me)) return null;
      const p = state.users[peer] || {};
      return { publicId: PublicId.publicIdOf(module.exports, peer),
        name: String(p.name || '玩家'), avatar: String(p.avatar || ''),
        plays: Number(x.plays) || 0, seconds: Number(x.seconds) || 0,
        kind: String(x.kind || 'chat'), kindLabel: label[x.kind] || '语音房',
        roomName: String(x.roomName || '一起玩'), lastAt: Number(x.lastAt) || 0 };
    }).filter(Boolean);
}

function loadMoments() {
  return state.moments.map(m => ({
    id: m.id, from: m.from, name: m.name, text: m.text, time: m.time,
    likes: new Set(Array.isArray(m.likes) ? m.likes : []),
    comments: Array.isArray(m.comments) ? m.comments : [],
    moderation: m.moderation && typeof m.moderation === 'object' ? m.moderation : null,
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
    moderation: m.moderation && typeof m.moderation === 'object' ? m.moderation : null,
  }));
  saveSoon();
  const targets = onlyId == null
    ? state.moments
    : state.moments.filter(m => m.id === String(onlyId));
  for (const m of targets) persistence.upsertMoment(m);
}

module.exports = {
  state, save, saveSoon, transactPlatformSync, FILE,
  getProfile, touchUser, setPublicId, setAvatar,
  follow, unfollow, isFollowing, followingOf, followersOf, friendsOf, statsFor,
  block, unblock, isBlocked, addReport,
  notify, notificationsFor, notificationsUnread, notificationsRead,
  recordPlay, playedTogether,
  loadMoments, saveMoments,
};
