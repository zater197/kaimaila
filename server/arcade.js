/*
 * 一起打游戏（手机街机厅）—— 服务端权威比分 + 同玩房间
 * ==========================================================
 * 设计要点：
 *  1. 内置 6 款纯前端 H5 街机（贪吃蛇/打砖块/2048/ Flappy/俄罗斯方块/连连看），
 *     无 ROM、无版权风险、无需下载，WebView 直接跑。也支持房主填自定义游戏网址。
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

// 内置街机目录（资源随 APK 打包，assets/games/），无外部版权依赖
const BUILTIN_GAMES = [
  { id: 'snake',   name: '贪吃蛇',   emoji: '🐍', url: 'file:///android_asset/games/snake.html' },
  { id: 'brick',   name: '打砖块',   emoji: '🧱', url: 'file:///android_asset/games/brick.html' },
  { id: 'flappy',  name: 'Flappy',   emoji: '🐦', url: 'file:///android_asset/games/flappy.html' },
  { id: 'game2048',name: '2048',     emoji: '🔢', url: 'file:///android_asset/games/2048.html' },
  { id: 'tetris',  name: '方块',     emoji: '🧩', url: 'file:///android_asset/games/tetris.html' },
  { id: 'memory',  name: '记忆翻牌', emoji: '🃏', url: 'file:///android_asset/games/memory.html' },
];
const MAX_SCORE = 10 * 1000 * 1000; // 单局分数上限，防伪造天文数字

function boardOf(room) {
  if (!room.arcadeBoard) room.arcadeBoard = new Map();
  return [...room.arcadeBoard.entries()]
    .map(([id, rec]) => ({ id, name: rec.name, score: rec.score, at: rec.at, game: rec.game }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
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
    if (!t || t.indexOf('arcade_') !== 0) return false;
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
      // 只允许内置 file:///android_asset/ 与 http(s) 自定义网址
      const ok = !!builtin || /^https?:\/\//i.test(url);
      if (!ok) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '游戏网址无效' })); } catch (_) {}
        return true;
      }
      room.arcade = { game: id, url, by: s.id, ver: ((room.arcade && room.arcade.ver) || 0) + 1 };
      if (!room.arcadeBoard) room.arcadeBoard = new Map();
      room.broadcast({ t: 'arcade_state', game: id, url, by: s.id,
        ver: room.arcade.ver, games: BUILTIN_GAMES });
      broadcastBoard(room, null);
      return true;
    }

    if (t === 'arcade_score') {
      const game = String(m.game || (room.arcade && room.arcade.game) || '').slice(0, 32);
      const score = Math.floor(Number(m.score));
      if (!isFinite(score) || score < 0 || score > MAX_SCORE) return true;
      if (!room.arcadeBoard) room.arcadeBoard = new Map();
      const prev = room.arcadeBoard.get(s.id);
      // 只接受更高分，防重复提交刷榜；同一游戏内比较
      if (!prev || score > prev.score || prev.game !== game) {
        room.arcadeBoard.set(s.id, { name: s.name, score, game, at: Date.now() });
        broadcastBoard(room, null);
      } else {
        sendBoard(ws, room);
      }
      return true;
    }

    return false;
  };
}

module.exports = { makeHandler, BUILTIN_GAMES };
