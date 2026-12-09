/*
 * 屏幕共享（一起看屏幕）—— 服务端二进制帧中继
 * ================================================
 * 设计要点：
 *  1. 跨地区可用：所有客户端都连中心服务器，屏幕帧走 WebSocket 二进制帧中继，
 *     不依赖 WebRTC 打洞/TURN，因此双方在不同 NAT/运营商后也能看。
 *  2. 单一共享者：同一房间同时只有一人共享，先到先得；房主可抢占（避免普通成员
 *     恶意占屏）。共享者离开或被抢占，立即广播 screen_state(on:false)。
 *  3. 观看者订阅：watchers 集合决定帧转发目标；只有当前共享者发的帧才被转发，
 *     伪造帧一律丢弃（防止普通成员冒充共享者投屏）。
 *  4. 帧大小上限 + 服务端只转发不编码，频率控制交给客户端（默认 10fps）。
 *
 * 协议（{t, ...} JSON 控制帧）：
 *   screen_sync {}                  请求当前共享状态 → screen_state
 *   screen_publish {w,h}            宣告开始共享 → 广播 screen_state(on:true)
 *   screen_unpublish {}             停止共享 → 广播 screen_state(on:false)
 *   screen_watch {}                 订阅观看 → screen_state + watchers 计数更新
 *   screen_unwatch {}               取消观看
 *   二进制帧 [0x01][JPEG bytes]     只有共享者发的才转发给 watchers
 *
 * 服务端 → 客户端：screen_state {on,sharer,sharerName,w,h,ver,watchers}
 */
'use strict';

const FRAME_MAGIC = 0x01;          // 二进制帧首字节：屏幕帧
const MAX_WATCHERS = 50;           // 单房最多观看人数
const MAX_FRAME_BYTES = 250 * 1024; // 单帧上限，配合 server maxPayload 256KB

function makeHandler(rooms) {
  function stateOf(room) { return room && room.screenShare; }

  function snapshot(room) {
    const s = stateOf(room);
    return {
      t: 'screen_state',
      on: !!s,
      sharer: s && typeof room.memberPublicId === 'function' ? room.memberPublicId(s.sharer) : '',
      sharerName: s ? s.sharerName : '',
      w: s ? s.w : 0,
      h: s ? s.h : 0,
      ver: s ? s.ver : 0,
      watchers: s ? s.watchers.size : 0,
    };
  }

  function broadcastState(room, exceptId) {
    if (!room) return;
    room.broadcast(snapshot(room), exceptId);
  }

  function handle(ws, s, m) {
    const t = m && m.t;
    if (!t || t.indexOf('screen_') !== 0) return false;
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    if (!room) {
      try { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间再共享屏幕' })); } catch (_) {}
      return true;
    }

    if (t === 'screen_sync' || t === 'screen_state_req') {
      ws.send(JSON.stringify(snapshot(room)));
      return true;
    }

    if (t === 'screen_publish') {
      const cur = stateOf(room);
      if (cur && cur.sharer !== s.id) {
        // 房主可抢占共享位，普通成员不能顶掉别人
        if (room.host !== s.id) {
          try { ws.send(JSON.stringify({ t: 'err', msg: '已有成员正在共享屏幕' })); } catch (_) {}
          return true;
        }
      }
      const w = Math.max(160, Math.min(2560, Math.trunc(Number(m.w) || 960)));
      const h = Math.max(160, Math.min(1600, Math.trunc(Number(m.h) || 540)));
      const ver = (room.screenShareVer || 0) + 1;
      room.screenShareVer = ver;
      room.screenShare = {
        sharer: s.id, sharerName: s.name, w, h, ver,
        watchers: cur ? cur.watchers : new Set(),
        frames: 0, lastFrameAt: 0, by: s.id,
      };
      broadcastState(room, null);
      return true;
    }

    if (t === 'screen_unpublish') {
      const cur = stateOf(room);
      if (!cur || cur.sharer !== s.id) return true;
      room.screenShare = null;
      broadcastState(room, null);
      return true;
    }

    if (t === 'screen_watch') {
      const cur = stateOf(room);
      if (!cur) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '当前没有人在共享屏幕' })); } catch (_) {}
        return true;
      }
      if (cur.watchers.size >= MAX_WATCHERS) {
        try { ws.send(JSON.stringify({ t: 'err', msg: '观看人数已满' })); } catch (_) {}
        return true;
      }
      cur.watchers.add(s.id);
      ws.send(JSON.stringify(snapshot(room)));
      broadcastState(room, null); // 更新 watchers 计数给所有人
      return true;
    }

    if (t === 'screen_unwatch') {
      const cur = stateOf(room);
      if (cur && cur.watchers.delete(s.id)) broadcastState(room, null);
      return true;
    }

    return false;
  }

  /** 二进制帧转发：只有当前共享者发的帧才转发给 watchers */
  function handleFrame(ws, s, buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 2) return false;
    if (buf[0] !== FRAME_MAGIC) return false;
    if (buf.length > MAX_FRAME_BYTES) return false;
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    const cur = room && room.screenShare;
    if (!cur || cur.sharer !== s.id) return false; // 非共享者伪造帧丢弃
    // 服务端强制限频 ≥10fps：客户端被改也刷不爆服务器带宽
    const now = Date.now();
    if (cur.lastFrameAt && now - cur.lastFrameAt < 80) return true;
    cur.frames++;
    cur.lastFrameAt = now;
    // 复用同一个 Buffer 引用发给多个 watcher，零拷贝
    for (const id of cur.watchers) {
      const mem = room.members.get(id);
      if (mem && mem.ws && mem.ws.readyState === 1) {
        try { mem.ws.send(buf); } catch (_) {}
      }
    }
    return true;
  }

  /** 离房清理：共享者离开→停共享；观看者离开→移出 watchers */
  function onLeave(room, id) {
    const cur = room && room.screenShare;
    if (!cur) return;
    if (cur.sharer === id) {
      room.screenShare = null;
      broadcastState(room, null);
    } else if (cur.watchers.delete(id)) {
      broadcastState(room, null);
    }
  }

  return { handle, handleFrame, onLeave };
}

module.exports = { makeHandler, FRAME_MAGIC, MAX_WATCHERS, MAX_FRAME_BYTES };
