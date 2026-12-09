/*
 * 一起看电影（同步观影房）—— 服务端权威时间轴
 * ================================================
 * 设计要点：
 *  1. 房主是"放映员"：只有房主能设置影片/播放/暂停/拖动/调速。
 *  2. 服务端维护权威时间轴 position = basePosition + (now - baseAt) * rate（暂停时 rate=0）。
 *  3. 客户端进场/卡顿后请求 watch_sync，服务端回当前权威位置；客户端自己对齐，
 *     偏差超过阈值（默认 1.2s）才 seek，避免频繁拖动造成"画面跳"。
 *  4. 放映员定期心跳 watch_tick 上报自己真实播放位置，服务端用它校准时间轴，
 *     抵消各端解码/缓冲差异；非房主上报一律忽略（防普通成员劫持播放）。
 *  5. 语音不经过本模块：语音仍走房间 WebRTC 直连 + signal 信令，观影页复用 VoiceManager。
 *     电影声音走媒体音量、语音走通话音量，物理分流 + WebRTC AEC 消除外放回声。
 *
 * 协议（{t, ...}）：
 *   客户端 → 服务端：watch_open {url,title} / watch_ctl {action,position,rate}
 *                    watch_tick {position} / watch_sync {}
 *   服务端 → 客户端：watch_state {playing,position,rate,baseAt,url,title,by,ver}
 */
'use strict';

const MediaPolicy = require('./media_policy');

function clampPos(p, max) {
  const n = Number(p);
  if (!isFinite(n) || n < 0) return 0;
  return max > 0 ? Math.min(n, max) : n;
}

/** 计算某时刻的权威播放位置（秒） */
function positionAt(state, now) {
  if (!state) return 0;
  if (state.playing) {
    return state.position + Math.max(0, now - state.baseAt) / 1000 * (state.rate || 1);
  }
  return state.position;
}

/**
 * makeHandler(rooms) 返回 (ws, s, m) => boolean
 * 命中本模块协议并处理后返回 true，否则返回 false 交给其它 handler。
 */
function makeHandler(rooms) {
  const stateOf = (room) => room && room.watch;

  function broadcast(room, s) {
    const st = stateOf(room);
    if (!st) return;
    const now = Date.now();
    const snap = {
      t: 'watch_state',
      url: st.url,
      title: st.title,
      playing: st.playing,
      rate: st.rate,
      position: Math.round(positionAt(st, now) * 100) / 100,
      baseAt: st.baseAt,
      duration: st.duration || 0,
      by: st.by,
      ver: st.ver,
      serverAt: now,
    };
    room.broadcast(snap, s && s.id);
  }

  function sendState(ws, room) {
    const st = stateOf(room);
    const now = Date.now();
    ws.send(JSON.stringify({
      t: 'watch_state',
      url: st ? st.url : '',
      title: st ? st.title : '',
      playing: st ? st.playing : false,
      rate: st ? st.rate : 1,
      position: st ? Math.round(positionAt(st, now) * 100) / 100 : 0,
      baseAt: st ? st.baseAt : now,
      duration: st ? st.duration || 0 : 0,
      by: st ? st.by : '',
      ver: st ? st.ver : 0,
      serverAt: now,
      hasWatch: !!st,
    }));
  }

  function isHost(room, s) {
    return room && s && room.host === s.id;
  }

  return function handleWatch(ws, s, m) {
    const t = m && m.t;
    if (!t || t.indexOf('watch_') !== 0) return false;
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    if (!room) {
      try { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间再看电影' })); } catch (_) {}
      return true;
    }

    if (t === 'watch_sync') {
      sendState(ws, room);
      return true;
    }

    // 观影覆盖页接管语音握手：返回房间成员 id 列表，客户端据此发起 WebRTC
    if (t === 'watch_peers') {
      ws.send(JSON.stringify({ t: 'watch_peers', peers: [...room.members.keys()] }));
      return true;
    }

    if (t === 'watch_open') {
      if (!isHost(room, s)) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '只有房主能放电影' })); } catch (_) {}
        return true;
      }
      let url = String(m.url || '').trim().slice(0, 2000);
      // 安全：外部媒体必须命中服务端 HTTPS 域名白名单；相对路径只允许安全的本地资源。
      if (url.startsWith('/')) url = MediaPolicy.localMediaPath(url);
      else url = MediaPolicy.externalMediaUrl(url);
      room.watch = {
        url,
        title: String(m.title || '一起看电影').slice(0, 60),
        playing: false,
        position: 0,
        rate: 1,
        baseAt: Date.now(),
        duration: Number(m.duration) > 0 ? Number(m.duration) : 0,
        by: s.id,
        byName: s.name,
        ver: ((room.watch && room.watch.ver) || 0) + 1,
      };
      broadcast(room, null);
      return true;
    }

    if (t === 'watch_ctl') {
      if (!isHost(room, s)) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '只有房主能控制播放' })); } catch (_) {}
        return true;
      }
      const st = stateOf(room);
      if (!st) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '请先设置影片' })); } catch (_) {}
        return true;
      }
      const now = Date.now();
      // 先把之前时间轴折算到"现在"的位置，作为新基准
      st.position = positionAt(st, now);
      st.baseAt = now;
      const action = String(m.action || '');
      if (action === 'play') { st.playing = true; st.rate = 1; }
      else if (action === 'pause') { st.playing = false; }
      else if (action === 'seek') { st.position = clampPos(m.position, st.duration); }
      else if (action === 'rate') {
        const r = Number(m.rate);
        st.rate = [0.5, 0.75, 1, 1.25, 1.5, 2].includes(r) ? r : 1;
      } else if (action === 'end') {
        st.playing = false; st.position = 0; st.baseAt = now;
      } else {
        return true;
      }
      st.by = s.id;
      st.ver++;
      broadcast(room, null);
      return true;
    }

    if (t === 'watch_tick') {
      if (!isHost(room, s)) return true; // 非房主上报忽略
      const st = stateOf(room);
      if (!st || !st.playing) return true;
      const reported = clampPos(m.position, st.duration);
      const expected = positionAt(st, Date.now());
      // 偏差超过 0.6s 才校正，避免心跳抖动导致所有客户端反复 seek
      if (Math.abs(reported - expected) > 0.6) {
        st.position = reported;
        st.baseAt = Date.now();
        st.ver++;
        broadcast(room, null);
      }
      return true;
    }

    return false;
  };
}

module.exports = { makeHandler, positionAt };
