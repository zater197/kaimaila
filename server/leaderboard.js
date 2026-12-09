/*
 * 开麦啦全局排行榜
 * ==================
 * 所有榜单只从服务端已完成业务事件和服务端状态计算：
 *   wealth   财富榜：送礼消费钻石
 *   charm    魅力榜：收到礼物的实际价值
 *   game     实力榜：狼人杀权威积分，兼容方块对战胜场
 *   social   人气榜：关注数 + 被点赞
 *   activity 活跃榜：游戏、聊天、送礼等服务端活动
 *   room     房间榜：当前在线人数、上座人数、房间等级经验
 *
 * 周期榜只保留当前日/周/月的计数；总榜从平台累计资产和狼人杀总积分读取。
 * 客户端不能上传分数，也不能指定排行数值。
 */
'use strict';

const store = require('./store');
const events = require('./events');
const Platform = require('./platform');
const WolfScore = require('./wolf_score');
const PublicId = require('./public_id');

const CATEGORIES = ['wealth', 'charm', 'game', 'social', 'activity', 'room'];
const SCOPES = ['day', 'week', 'month', 'all'];
const WINDOW = { day: 'dayKey', week: 'weekKey', month: 'monthKey' };
const LIMIT = 50;

function periodKeys() {
  const now = Date.now();
  const d = new Date(now + 8 * 3600 * 1000);
  const day = d.toISOString().slice(0, 10);
  const month = d.toISOString().slice(0, 7);
  const weekDay = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - weekDay);
  return { day, week: d.toISOString().slice(0, 10), month };
}

function blank() {
  return { wealth: 0, charm: 0, activity: 0, social: 0, likes: 0,
    games: 0, wins: 0, score: 0, gifts: 0 };
}

function root() {
  const p = store.state.platform;
  if (!p.leaderboard || typeof p.leaderboard !== 'object') {
    p.leaderboard = { users: {} };
  }
  if (!p.leaderboard.users || typeof p.leaderboard.users !== 'object') p.leaderboard.users = {};
  return p.leaderboard;
}

function userState(id) {
  const uid = String(id || '');
  if (!uid || uid.startsWith('bot_')) return null;
  const r = root();
  let x = r.users[uid];
  if (!x || typeof x !== 'object') {
    x = r.users[uid] = { dayKey: '', weekKey: '', monthKey: '', day: blank(), week: blank(), month: blank(), all: blank() };
  }
  const keys = periodKeys();
  for (const k of ['day', 'week', 'month']) {
    const keyName = WINDOW[k];
    if (x[keyName] !== keys[k]) { x[keyName] = keys[k]; x[k] = blank(); }
    if (!x[k] || typeof x[k] !== 'object') x[k] = blank();
  }
  if (!x.all || typeof x.all !== 'object') x.all = blank();
  return x;
}

function add(id, field, amount) {
  const n = Math.max(0, Number(amount) || 0);
  const x = userState(id);
  if (!x || !n) return;
  for (const k of ['day', 'week', 'month', 'all']) x[k][field] = (Number(x[k][field]) || 0) + n;
  store.saveSoon();
}

function addGame(id, score, win) {
  const x = userState(id);
  if (!x) return;
  for (const k of ['day', 'week', 'month', 'all']) {
    x[k].games = (Number(x[k].games) || 0) + 1;
    x[k].wins = (Number(x[k].wins) || 0) + (win ? 1 : 0);
    x[k].score = (Number(x[k].score) || 0) + Math.max(0, Number(score) || 0);
    x[k].activity = (Number(x[k].activity) || 0) + 5;
  }
  store.saveSoon();
}

function handleEvent(type, p) {
  if (!p) return;
  if (type === 'gift') {
    add(p.from, 'wealth', p.cost);
    add(p.from, 'gifts', p.count || 1);
    if (p.to && p.to !== p.from) {
      add(p.to, 'charm', p.cost);
      add(p.to, 'gifts', p.count || 1);
    }
    add(p.from, 'activity', Math.max(1, Math.floor(Number(p.count) || 1)));
  } else if (type === 'game_end') {
    addGame(p.uid, p.score || (p.win ? 100 : 10), !!p.win);
  } else if (type === 'wolf_game_end') {
    for (const r of (p.results || [])) {
      if (p.valid !== false) addGame(r.id, r.gained, !!r.won);
    }
  } else if (type === 'chat') {
    add(p.from, 'activity', 1);
  } else if (type === 'like') {
    add(p.from, 'activity', 1);
    if (p.to && p.to !== p.from) { add(p.to, 'social', 1); add(p.to, 'likes', 1); }
  }
}

events.on(handleEvent);

function publicRow(id, value, extra) {
  const p = store.getProfile(id) || {};
  const row = {
    publicId: PublicId.publicIdOf(store, id),
    name: String(p.name || '玩家').slice(0, 16), avatar: String(p.avatar || ''),
    value: Math.max(0, Math.floor(Number(value) || 0)),
  };
  return Object.assign(row, extra || {});
}

function userRows(category, scope) {
  const all = [];
  const users = root().users;
  const wolf = WolfScore.rankState().players || {};
  const ids = new Set([...Object.keys(users), ...Object.keys(store.state.users || {}), ...Object.keys(PlatformState().profiles || {}), ...Object.keys(wolf)]);
  for (const id of ids) {
    if (!id || id.startsWith('bot_')) continue;
    const x = userState(id);
    const prof = Platform.profile(id);
    const followers = store.followersOf(id).length;
    const lifetime = x.all;
    const period = scope === 'all' ? lifetime : x[scope];
    let value = 0;
    let extra = { wins: period.wins || 0, games: period.games || 0 };
    if (category === 'wealth') {
      value = scope === 'all' ? prof.vipExp : period.wealth;
      extra.valueLabel = '送礼 ' + value + ' 钻';
    } else if (category === 'charm') {
      value = scope === 'all' ? prof.popularity : period.charm;
      extra.valueLabel = '魅力值 ' + value;
    } else if (category === 'social') {
      value = followers * 100 + (scope === 'all' ? lifetime.social : period.social);
      extra.valueLabel = followers + ' 粉丝 · ' + (scope === 'all' ? lifetime.likes : period.likes) + ' 获赞';
      extra.followers = followers;
    } else if (category === 'activity') {
      value = scope === 'all' ? prof.gloryExp : period.activity;
      extra.valueLabel = '活跃 ' + value;
    } else if (category === 'game') {
      const wp = wolf[id];
      if (scope === 'all' && wp) {
        value = Number(wp.score) || 0;
        extra.wins = Number(wp.wins) || 0; extra.games = Number(wp.games) || 0;
      } else {
        value = (Number(period.score) || 0) + (Number(period.wins) || 0) * 100;
      }
      extra.valueLabel = '实力 ' + value + ' 分';
      extra.winRate = extra.games ? Math.round(extra.wins * 1000 / extra.games) / 10 : 0;
    }
    if (value > 0 || extra.games > 0 || followers > 0) all.push(publicRow(id, value, extra));
  }
  return all.sort((a, b) => b.value - a.value || b.wins - a.wins || b.games - a.games || a.publicId.localeCompare(b.publicId, 'en'))
    .slice(0, LIMIT);
}

function PlatformState() { return store.state.platform || {}; }

function roomRows(rooms) {
  const rows = [];
  for (const room of rooms.values()) {
    const count = room.members ? room.members.size : 0;
    const seats = room.seats ? room.seats.filter(Boolean).length : 0;
    let exp = 0, level = 0;
    try { const r = Platform.roomLevelView(room.id); exp = r.exp; level = r.level; } catch (_) {}
    const value = count * 1000 + seats * 250 + exp;
    if (count <= 0) continue;
    rows.push({ roomId: room.id, name: String(room.name || '语音房').slice(0, 30),
      kind: room.kind, host: room.memberName(room.host), hostPublicId: PublicId.publicIdOf(store, room.host),
      value, valueLabel: '热度 ' + value + ' · 在线 ' + count, members: count, seats, level });
  }
  return rows.sort((a, b) => b.value - a.value || a.roomId.localeCompare(b.roomId)).slice(0, LIMIT);
}

function list(category, scope, rooms) {
  const cat = CATEGORIES.includes(category) ? category : 'wealth';
  const sc = SCOPES.includes(scope) ? scope : 'day';
  const board = cat === 'room' ? roomRows(rooms) : userRows(cat, sc);
  return { category: cat, scope: sc, board };
}

function periodLabel(scope) {
  return { day: '今日', week: '本周', month: '本月', all: '总榜' }[scope] || '今日';
}

const rate = new Map();
function allowed(id) {
  const now = Date.now();
  const arr = (rate.get(id) || []).filter(t => now - t < 5000);
  if (arr.length >= 12) { rate.set(id, arr); return false; }
  arr.push(now); rate.set(id, arr); return true;
}

function makeHandler(rooms) {
  return function handleLeaderboard(ws, s, m) {
    if (!m || (m.t !== 'leaderboard_req' && m.t !== 'rank_req')) return false;
    if (!allowed(String(s && s.id || ''))) {
      ws.send(JSON.stringify({ t: 'err', msg: '排行榜刷新太频繁，请稍后再试' }));
      return true;
    }
    const result = list(String(m.category || m.kind || 'wealth'), String(m.scope || 'day'), rooms);
    const board = result.board.map((row, i) => ({ ...row, rank: i + 1 }));
    const minePublicId = s && s.id ? PublicId.publicIdOf(store, s.id) : '';
    const mine = board.find(x => x.publicId && x.publicId === minePublicId) || null;
    ws.send(JSON.stringify({ t: 'leaderboard', category: result.category, scope: result.scope,
      periodLabel: periodLabel(result.scope), board, mine, generatedAt: Date.now() }));
    return true;
  };
}

module.exports = { makeHandler, list, handleEvent, periodKeys, CATEGORIES, SCOPES };
