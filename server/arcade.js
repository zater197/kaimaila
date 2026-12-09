/*
 * 一起打游戏（手机街机厅）—— 服务端权威比分 + 同玩房间
 * ==========================================================
 * 设计要点：
 *  1. 内置纯前端 H5 街机（贪吃蛇/打砖块/2048/Flappy/俄罗斯方块/记忆翻牌/你画我猜），
 *     不使用 ROM、无需下载，WebView 直接跑；资源来源与发布许可见
 *     app/GAME-ASSET-PROVENANCE-2026-12-08.md。也支持房主填自定义游戏网址。
 *  2. 每个房间有当前街机状态 room.arcade = {game, url, by, ver}。
 *  3. 玩家提交分数 arcade_score，服务端维护榜单（按分数降序，取前 20），
 *     自报分数带上限校验（防刷），榜单广播给全房。
 *  4. 房间切换游戏只能房主操作。
 *
 * 协议：
 *   客户端 → 服务端：arcade_list {} / arcade_open {game,url} /
 *                    arcade_score {game,score} / arcade_sync {}
 *   服务端 → 客户端：arcade_state {game,url,by,ver} / arcade_board {game,board}
 */
'use strict';

const crypto = require('crypto');
const MediaPolicy = require('./media_policy');
const store = require('./store');
const PublicId = require('./public_id');

// 内置街机目录（资源随 APK 打包，assets/games/）。是否允许公开发布由资源
// 来源审计文件决定；这里不把“本地资源”误写成“自动拥有版权”。
const BUILTIN_GAMES = [
  { id: 'snake',   name: '贪吃蛇',   emoji: '🐍', url: 'file:///android_asset/games/snake.html' },
  { id: 'brick',   name: '打砖块',   emoji: '🧱', url: 'file:///android_asset/games/brick.html' },
  { id: 'flappy',  name: 'Flappy',   emoji: '🐦', url: 'file:///android_asset/games/flappy.html' },
  { id: 'game2048',name: '2048',     emoji: '🔢', url: 'file:///android_asset/games/2048.html' },
  { id: 'tetris',  name: '方块',     emoji: '🧩', url: 'file:///android_asset/games/tetris.html' },
  { id: 'memory',  name: '记忆翻牌', emoji: '🃏', url: 'file:///android_asset/games/memory.html' },
  { id: 'drawguess', name: '你画我猜', emoji: '🎨', url: 'file:///android_asset/games/drawguess.html' },
];
const MAX_SCORE = 10 * 1000 * 1000; // 单局分数上限，防伪造天文数字
const DRAW_DURATION_MS = 90 * 1000;
const DRAW_MAX_STROKES = 1200;
const DRAW_WORDS = [
  '火锅', '猫咪', '月亮', '飞机', '火箭', '西瓜', '生日蛋糕', '狼人',
  '奶茶', '雨伞', '熊猫', '海边', '机器人', '吉他', '雪人', '摩天轮',
  '章鱼', '大象', '城堡', '书包', '太阳镜', '冰淇淋', '小笼包', '流星',
];

function drawStateOf(room) {
  if (!room.drawguess) {
    room.drawguess = {
      status: 'idle', round: 0, drawer: '', word: '', startedAt: 0,
      durationMs: DRAW_DURATION_MS, strokes: [], scores: new Map(),
      lastGuessAt: new Map(), timer: null,
    };
  }
  return room.drawguess;
}

function drawMaskedWord(word) {
  return String(word || '').replace(/[^\u0000-\u00ff]/g, '＿').replace(/[\u0000-\u00ff]/g, '＿');
}

function drawScoreList(room) {
  const d = drawStateOf(room);
  return [...d.scores.entries()]
    .map(([id, score]) => ({
      publicId: PublicId.publicIdOf(store, id),
      name: room.memberName(id),
      score: Math.max(0, Math.floor(score || 0)),
    }))
    .sort((a, b) => b.score - a.score);
}

function drawPublicState(room, viewerId) {
  const d = drawStateOf(room);
  const active = d.status === 'playing';
  return {
    t: 'drawguess_state', status: d.status, round: d.round,
    viewer: PublicId.publicIdOf(store, viewerId),
    drawer: PublicId.publicIdOf(store, d.drawer), drawerName: room.memberName(d.drawer),
    host: PublicId.publicIdOf(store, room.host), canStart: room.host === viewerId,
    startedAt: d.startedAt, durationMs: d.durationMs,
    hint: active ? drawMaskedWord(d.word) : '',
    word: d.drawer === viewerId ? d.word : '',
    scores: drawScoreList(room),
    strokes: d.strokes.slice(-DRAW_MAX_STROKES),
  };
}

function broadcastDrawState(room) {
  for (const [id, member] of room.members) {
    if (!member || !member.ws) continue;
    try { member.ws.send(JSON.stringify(drawPublicState(room, id))); } catch (_) {}
  }
}

function finishDrawRound(room, reason, winnerId) {
  const d = drawStateOf(room);
  if (d.status !== 'playing') return;
  if (d.timer) clearTimeout(d.timer);
  d.timer = null;
  d.status = 'round_end';
  const word = d.word;
  const winner = winnerId ? room.memberName(winnerId) : '';
  room.broadcast({ t: 'drawguess_round_end', round: d.round, reason, word, winner,
    scores: drawScoreList(room) });
  broadcastDrawState(room);
}

function startDrawRound(room) {
  const d = drawStateOf(room);
  const ids = [...room.members.keys()];
  if (ids.length < 2) return { err: '至少需要 2 名玩家才能开始你画我猜' };
  const previous = ids.indexOf(d.drawer);
  const drawer = ids[(previous + 1 + ids.length) % ids.length];
  d.status = 'playing';
  d.round += 1;
  d.drawer = drawer;
  d.word = DRAW_WORDS[crypto.randomInt(DRAW_WORDS.length)];
  d.startedAt = Date.now();
  d.strokes = [];
  d.lastGuessAt.clear();
  d.timer = setTimeout(() => finishDrawRound(room, 'timeout', ''), d.durationMs + 500);
  return { ok: true };
}

function normalizeGuess(v) {
  return String(v || '').trim().toLowerCase().replace(/[\s，。！？,.!?、]/g, '');
}

function boardOf(room) {
  if (!room.arcadeBoard) room.arcadeBoard = new Map();
  return [...room.arcadeBoard.entries()]
    .map(([id, rec]) => ({ publicId: PublicId.publicIdOf(store, id), name: rec.name,
      score: rec.score, at: rec.at, game: rec.game }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
}

function arcadeScoreMeta(room) {
  if (!room.arcadeScoreMeta) room.arcadeScoreMeta = new Map();
  return room.arcadeScoreMeta;
}

function rejectScore(ws, code, msg) {
  try { ws.send(JSON.stringify({ t: 'arcade_score_rejected', code, msg })); } catch (_) {}
}

function makeHandler(rooms) {
  function sendState(ws, room) {
    const st = room.arcade || { game: '', url: '', by: '', ver: 0 };
    ws.send(JSON.stringify({
      t: 'arcade_state', game: st.game, url: st.url, by: st.by, ver: st.ver || 0,
      games: BUILTIN_GAMES,
    }));
  }
  function sendBoard(ws, room) {
    ws.send(JSON.stringify({ t: 'arcade_board', game: (room.arcade && room.arcade.game) || '', board: boardOf(room) }));
  }
  function broadcastBoard(room, exceptId) {
    const payload = { t: 'arcade_board', game: (room.arcade && room.arcade.game) || '', board: boardOf(room) };
    room.broadcast(payload, exceptId);
  }

  return function handleArcade(ws, s, m) {
    const t = m && m.t;
    if (!t || (t.indexOf('arcade_') !== 0 && t.indexOf('drawguess_') !== 0)) return false;
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    if (!room) {
      try { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间再玩游戏' })); } catch (_) {}
      return true;
    }

    if (t === 'arcade_list') {
      ws.send(JSON.stringify({ t: 'arcade_state', games: BUILTIN_GAMES,
        game: (room.arcade && room.arcade.game) || '', url: (room.arcade && room.arcade.url) || '' }));
      return true;
    }

    if (t === 'arcade_sync') {
      sendState(ws, room);
      sendBoard(ws, room);
      if (room.arcade && room.arcade.game === 'drawguess') {
        ws.send(JSON.stringify(drawPublicState(room, s.id)));
      }
      return true;
    }

    if (t === 'arcade_open') {
      if (room.host !== s.id) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '只有房主能切换游戏' })); } catch (_) {}
        return true;
      }
      const id = String(m.game || '').slice(0, 32);
      const builtin = BUILTIN_GAMES.find(g => g.id === id);
      let url = builtin ? builtin.url : String(m.url || '').trim().slice(0, 2000);
      // 内置资源不出网；自定义资源必须由服务端显式配置 HTTPS 域名白名单。
      const external = builtin ? '' : MediaPolicy.externalMediaUrl(url);
      if (!builtin) url = external;
      const ok = !!builtin || !!external;
      if (!ok) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '游戏网址无效' })); } catch (_) {}
        return true;
      }
      room.arcade = { game: id, url, by: s.id, ver: ((room.arcade && room.arcade.ver) || 0) + 1 };
      if (!room.arcadeBoard) room.arcadeBoard = new Map();
      if (id !== 'drawguess' && room.drawguess && room.drawguess.timer) {
        clearTimeout(room.drawguess.timer);
        room.drawguess.timer = null;
        room.drawguess.status = 'idle';
      }
      room.broadcast({ t: 'arcade_state', game: id, url,
        by: PublicId.publicIdOf(store, s.id),
        ver: room.arcade.ver, games: BUILTIN_GAMES });
      broadcastBoard(room, null);
      if (id === 'drawguess') {
        const d = drawStateOf(room);
        if (d.timer) clearTimeout(d.timer);
        d.status = 'idle'; d.drawer = ''; d.word = ''; d.startedAt = 0; d.strokes = [];
        broadcastDrawState(room);
      }
      return true;
    }

    if (t === 'arcade_score') {
      const game = String(m.game || (room.arcade && room.arcade.game) || '').slice(0, 32);
      const active = room.arcade && room.arcade.game;
      const version = Math.trunc(Number(m.ver));
      if (!active || game !== active) {
        rejectScore(ws, 'game_not_active', '当前房间没有这款游戏');
        return true;
      }
      if (!Number.isFinite(version) || version !== Number(room.arcade.ver || 0)) {
        rejectScore(ws, 'stale_game', '游戏版本已变化，请重新开始本局');
        return true;
      }
      const score = Math.floor(Number(m.score));
      if (!isFinite(score) || score < 0 || score > MAX_SCORE) return true;
      const now = Date.now();
      const meta = arcadeScoreMeta(room);
      const lastAt = Number(meta.get(s.id) || 0);
      if (now - lastAt < 800) {
        rejectScore(ws, 'rate_limited', '提交过于频繁');
        return true;
      }
      meta.set(s.id, now);
      if (!room.arcadeBoard) room.arcadeBoard = new Map();
      const prev = room.arcadeBoard.get(s.id);
      // 只接受更高分，防重复提交刷榜；同一游戏内比较
      if (!prev || score > prev.score || prev.game !== game) {
        room.arcadeBoard.set(s.id, { name: s.name, score, game, ver: version, at: now });
        broadcastBoard(room, null);
      } else {
        sendBoard(ws, room);
      }
      return true;
    }

    if (t === 'drawguess_sync') {
      ws.send(JSON.stringify(drawPublicState(room, s.id)));
      return true;
    }

    if (t === 'drawguess_start') {
      if (room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能开始下一轮' }));
        return true;
      }
      const d = drawStateOf(room);
      if (d.status === 'playing') {
        ws.send(JSON.stringify({ t: 'err', msg: '本轮还没结束' }));
        return true;
      }
      const result = startDrawRound(room);
      if (result.err) ws.send(JSON.stringify({ t: 'err', msg: result.err }));
      else broadcastDrawState(room);
      return true;
    }

    if (t === 'drawguess_stroke') {
      const d = drawStateOf(room);
      if (d.status !== 'playing' || d.drawer !== s.id) return true;
      if (d.strokes.length >= DRAW_MAX_STROKES) return true;
      const p = m && m.stroke ? m.stroke : m;
      const nums = ['x0', 'y0', 'x1', 'y1'].map(k => Number(p && p[k]));
      if (nums.some(v => !Number.isFinite(v) || v < 0 || v > 1)) return true;
      const stroke = {
        x0: nums[0], y0: nums[1], x1: nums[2], y1: nums[3],
        color: String((p && p.color) || '#f8fafc').slice(0, 16),
        size: Math.max(1, Math.min(18, Number((p && p.size) || 4))),
      };
      d.strokes.push(stroke);
      room.broadcast({ t: 'drawguess_stroke', round: d.round, stroke,
        from: PublicId.publicIdOf(store, s.id) }, s.id);
      return true;
    }

    if (t === 'drawguess_guess') {
      const d = drawStateOf(room);
      if (d.status !== 'playing' || d.drawer === s.id) return true;
      const now = Date.now();
      if (now - (d.lastGuessAt.get(s.id) || 0) < 350) return true;
      d.lastGuessAt.set(s.id, now);
      const text = String(m.guess || '').trim().slice(0, 40);
      if (!text) return true;
      const correct = normalizeGuess(text) === normalizeGuess(d.word);
      room.broadcast({ t: 'drawguess_guess', round: d.round,
        from: PublicId.publicIdOf(store, s.id),
        name: room.memberName(s.id), text, correct: false });
      if (correct) {
        const elapsed = Math.max(0, now - d.startedAt);
        const score = Math.max(100, 1000 - Math.floor(elapsed / 1000) * 10);
        d.scores.set(s.id, (d.scores.get(s.id) || 0) + score);
        finishDrawRound(room, 'correct', s.id);
      }
      return true;
    }

    return false;
  };
}

module.exports = { makeHandler, BUILTIN_GAMES };
