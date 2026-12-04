/*
 * 社交模块：在线用户、私聊、关注、朋友圈动态。
 * 用户资料/头像/关注关系/动态落盘到 store.js，重启服务不丢。
 * 机器人通过传入的 bots 实例接入：出现在用户列表、收私信、点赞/评论、主动关注新人。
 */
'use strict';

const store = require('./store');
const events = require('./events');

/* 写操作频控：按连接维护滑动窗口。
 * 点赞/评论/DM 这类高频动作以前每次都触发 store.saveMoments() 全量云写，
 * 一个连点脚本就能把整张朋友圈表反复 upsert。这里在入口截断风暴。 */
const WRITE_LIMITS = {
  dm_send:        { max: 20, window: 10000 },
  moment_post:    { max: 5,  window: 60000 },
  moment_like:    { max: 30, window: 10000 },
  moment_comment: { max: 10, window: 30000 },
  follow:         { max: 20, window: 30000 },
  profile_set:    { max: 8,  window: 30000 },
  avatar_set:     { max: 5,  window: 30000 },
};
/** 离线私聊队列：对方不在线时暂存，上线后补投，避免消息凭空消失 */
const offlineDm = new Map(); // toUid -> [{payload, ack}]
function queueOffline(to, payload) {
  if (!offlineDm.has(to)) offlineDm.set(to, []);
  const q = offlineDm.get(to);
  q.push({ payload });
  if (q.length > 200) q.shift();
}
/**
 * 连接上线时把积攒的私聊补投给他。
 * 关键：hello 在 cloudReady(约1秒)之后才执行，这期间客户端可能已断线。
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
function rateDenied(ws) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'err', msg: '操作太快了，稍等一下' }));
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

/**
 * 空朋友圈补种子。关键：不在模块加载期写云——那时早于 hydrate 门闸，
 * 若「本地空、云端非空」（重装/新实例）会把种子 upsert 进云并覆盖真实动态 id。
 * 由 server 在 cloudReady 之后调用：云端有数据则 hydrate 已填充，这里直接跳过。
 */
function seedIfEmpty() {
  if (allMoments().length) return;
  const seedTexts = [
    '开麦啦里有谁一起玩狼人杀，晚上组个局～',
    '今天抽到了预言家，第一晚就验出狼人，太爽了 🎉',
    '有没有人一起海龟汤？我出题超难的。',
  ];
  const added = [];
  seedTexts.forEach((text, i) => {
    const m = {
      id: 'm' + (momentSeq++), from: 'seed' + i, name: '开麦啦玩家',
      text, time: Date.now() - (i + 1) * 3600000,
      likes: new Set(), comments: [],
    };
    allMoments().push(m);
    added.push(m);
  });
  store.saveSoon();               // 本地落盘（不写云）
  // 云端此刻确实为空（hydrate 未填），逐条 upsert 种子，不再全表覆盖
  added.forEach(m => store.saveMoments(allMoments(), m.id));
}
// 模块加载期只补内存，不写云；云写交给 seedIfEmpty() 在 hydrate 后决定

function avatarOf(id) {
  const p = store.getProfile(id);
  return p && p.avatar ? p.avatar : '';
}

function onlineUsers(sessions, bots, viewerId) {
  const seen = new Map();
  for (const s of sessions.values()) {
    if (!seen.has(s.id)) {
      seen.set(s.id, {
        id: s.id, name: s.name, avatar: avatarOf(s.id),
        fans: store.followersOf(s.id).length,
        following: store.isFollowing(viewerId, s.id),
      });
    }
  }
  return [...seen.values()];
}

function findSession(sessions, id) {
  for (const s of sessions.values()) if (s.id === id) return s;
  return null;
}

function momentView(m, viewerId) {
  return {
    id: m.id, from: m.from, name: m.name, avatar: avatarOf(m.from),
    text: m.text, time: m.time,
    likes: m.likes.size, liked: m.likes.has(viewerId),
    comments: m.comments.map(c => ({
      from: c.from, name: c.name || c.from, text: c.text,
      avatar: avatarOf(c.from),
    })),
  };
}

function momentListFor(viewerId) {
  return [...allMoments()].reverse().map(m => momentView(m, viewerId));
}

function findMoment(id) { return allMoments().find(x => x.id === String(id)); }

/** 新增动态（真人或机器人都走这里） */
function addMoment(from, name, text) {
  const m = {
    id: 'm' + (momentSeq++), from, name,
    text: String(text || '').trim().slice(0, 500),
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
  m.comments.push({ from, name: name || from, text: String(text || '').trim().slice(0, 200), time: Date.now() });
  store.saveMoments(allMoments(), m.id); // 增量：只同步被评论的这一条
  return true;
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
          avatar: avatarOf(b.id), following: store.isFollowing(ss.id, b.id) })),
          ...onlineUsers(sessions, bots, ss.id)],
        stats: store.statsFor(ss.id),
      }));
    } catch (_) {}
  }
}

/** 注册协议处理器。返回 true 表示已处理 */
function makeHandler(sessions, broadcastAll, bots, onProfileChange) {
  const notifyProfile = (id) => { if (typeof onProfileChange === 'function') onProfileChange(id); };
  return function handleSocial(ws, s, m) {
    switch (m.t) {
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
      case 'avatar_set': {
        if (!rateAllowed(ws, 'avatar_set')) { rateDenied(ws); return true; }
        const data = String(m.avatar || '');
        if (!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 60000) {
          ws.send(JSON.stringify({ t: 'err', msg: '头像格式或大小不合法' }));
          return true;
        }
        store.setAvatar(s.id, data);
        ws.send(JSON.stringify({ t: 'avatar_ok', id: s.id, avatar: data }));
        const profile = JSON.stringify({ t: 'profile', id: s.id, name: s.name, avatar: data });
        for (const ss of sessions.values()) {
          if (ss.ws.readyState === 1) ss.ws.send(profile);
        }
        notifyProfile(s.id); // 立即刷新房间/座位/列表里的同一张头像
        return true;
      }
      case 'profile_set': {
        if (!rateAllowed(ws, 'profile_set')) { rateDenied(ws); return true; }
        const name = String(m.name || '').trim().slice(0, 16);
        if (name) {
          s.name = name;
          store.touchUser(s.id, name);
          const profile = JSON.stringify({ t: 'profile', id: s.id, name, avatar: avatarOf(s.id) });
          for (const ss of sessions.values()) {
            if (ss.ws.readyState === 1) ss.ws.send(profile);
          }
        }
        return true;
      }
      case 'dm_send': {
        if (!rateAllowed(ws, 'dm_send')) { rateDenied(ws); return true; }
        const to = String(m.to || '');
        const text = String(m.text || '').trim().slice(0, 300);
        if (!to || !text || to === s.id) return true;
        const at = Date.now();
        // 每日任务 chat3：私聊事件带真实接收方，客户端无法自报完成
        events.emit('chat', { from: s.id, to, text, private: true });
        const payload = { t: 'dm', from: s.id, fromName: s.name,
          fromAvatar: avatarOf(s.id), text, time: at };
        // 发送方回执走独立 dm_sent：会话 id 取 to（对方），不再是 from（我自己）。
        // 旧实现把 payload 原样回给发送方，MainActivity 用 from 建会话，
        // 结果「我发给别人」被记成「我和自己聊天」。
        const ack = (peerName, peerAvatar) => ({
          t: 'dm_sent', from: s.id, fromName: s.name, fromAvatar: avatarOf(s.id),
          to, peerId: to, peerName: String(peerName || '玩家'), peerAvatar: peerAvatar || '',
          text, time: at,
        });
        const bot = bots && bots.isBot(to) ? bots.profile(to) : null;
        if (bot) {
          if (ws.readyState === 1) ws.send(JSON.stringify(ack(bot.name, avatarOf(to))));
          bots.receiveDM(s, to, text);
          return true;
        }
        const tgt = findSession(sessions, to);
        if (tgt && tgt.ws.readyState === 1) {
          tgt.ws.send(JSON.stringify(payload));
          ws.send(JSON.stringify(ack(tgt.name, avatarOf(to))));
        } else {
          // 对方离线：消息入队待其上线补投，并给发送方回执（会话列表可见、标注未送达）。
          // 旧实现只回 err 并丢掉消息，私聊退化成「必须同时在线」。
          queueOffline(to, payload);
          const a = ack('玩家', avatarOf(to));
          a.delivered = false;
          if (ws.readyState === 1) ws.send(JSON.stringify(a));
        }
        return true;
      }
      case 'follow':
      case 'unfollow': {
        if (!rateAllowed(ws, 'follow')) { rateDenied(ws); return true; }
        const to = String(m.to || '');
        if (!to || to === s.id) return true;
        const bot = bots && bots.isBot(to) ? bots.profile(to) : null;
        const tgt = findSession(sessions, to);
        const isFollow = m.t === 'follow';
        if (isFollow && !bot && (!tgt || tgt.ws.readyState !== 1)) {
          ws.send(JSON.stringify({ t: 'err', msg: '对方当前不在线' }));
          return true;
        }
        if (isFollow) store.follow(s.id, to); else store.unfollow(s.id, to);
        ws.send(JSON.stringify({ t: 'follow_ok', to, name: bot ? bot.name : (tgt ? tgt.name : '玩家'),
          follow: isFollow, stats: store.statsFor(s.id) }));
        if (tgt && tgt.ws.readyState === 1) {
          tgt.ws.send(JSON.stringify({ t: isFollow ? 'follow' : 'unfollow',
            from: s.id, fromName: s.name, fromAvatar: avatarOf(s.id),
            target: to, at: Date.now() }));
        }
        if (isFollow && bot && bots) bots.onFollow(s, to);
        pushUserLists(sessions, bots);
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
        const mo = addMoment(s.id, s.name, text);
        broadcastMoments(sessions);
        if (bots) bots.onMomentPost(mo, s);
        return true;
      }
      case 'moment_like': {
        if (!rateAllowed(ws, 'moment_like')) { rateDenied(ws); return true; }
        if (setLike(m.id, s.id) === false) return true;
        // 每日任务 like3：真实点赞事件驱动，不再只有测试伪造
        const mo = store.state.moments.find(x => x.id === m.id);
        events.emit('like', { from: s.id, to: mo ? mo.from : '', momentId: m.id });
        broadcastMoments(sessions);
        return true;
      }
      case 'moment_comment': {
        if (!rateAllowed(ws, 'moment_comment')) { rateDenied(ws); return true; }
        const text = String(m.text || '').trim().slice(0, 200);
        if (!text || !addComment(m.id, s.id, s.name, text)) return true;
        broadcastMoments(sessions);
        return true;
      }
      default: return false;
    }
  };
}

module.exports = {
  makeHandler, onlineUsers, momentListFor, pushUserLists, avatarOf,
  addMoment, setLike, addComment, broadcastMoments, recalcMomentSeq, seedIfEmpty,
  flushOffline,
};
