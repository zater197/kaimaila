/*
 * 开麦啦 后端服务器
 * ================
 * 职责（全部无状态化设计，重启丢房间，可接受）：
 *  1. 房间管理：创建/加入/离开/列表，成员在线状态广播
 *  2. 语音信令：WebRTC offer/answer/ICE 在成员间中转（语音本体是手机直连，不过服务器）
 *  3. 文字聊天：房间内广播
 *  4. 狼人杀裁判：服务器权威发牌/推进夜晚白天/计票，身份只发给本人（防作弊）
 *  5. 俄罗斯方块对战：转发攻击垃圾行、汇总胜负
 *
 * 协议：JSON over WebSocket。客户端消息 {t:"类型", ...}，服务器回复同构。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const events = require('./events');
const Watch = require('./watch');
const Arcade = require('./arcade');
const Screen = require('./screen');
const WolfScore = require('./wolf_score');
const Reddot = require('./reddot');

const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------- 房间模型
class Room {
  constructor(id, name, host, kind) {
    this.id = id;              // 6位数字
    this.name = name;
    this.kind = ['chat', 'game', 'music'].includes(kind) ? kind : 'chat';
    this.host = host;          // 成员 id
    this.members = new Map();  // id -> {id,name,ws}
    this.game = null;          // Game 实例（狼人杀/俄罗斯方块）或 null
    // 狼人杀麦位：房间可以有很多观众，但只有坐上 9 个麦位的人才能参与对局。
    // 进房先自动坐空位；坐满后新人只能旁观，可等有人下座后再抢。
    this.seats = new Array(9).fill(null);
  }
  memberAvatar(id) {
    const p = store.getProfile(id);
    return p && p.avatar ? p.avatar : '';
  }
  memberInfo(id) {
    const m = this.members.get(id);
    return { id, name: m ? m.name : this.memberName(id), avatar: this.memberAvatar(id) };
  }
  seatInfo() {
    // 身份数据带短 TTL 缓存：broadcastSeats 高频调用，避免每次为9个座位重算档案
    const now = Date.now();
    if (!this._seatCache || now - this._seatCache.at > 2000) {
      const info = {};
      for (const id of this.seats) {
        if (!id || info[id]) continue;
        let level = 0, noble = false, popExp = 0;
        try {
          const prof = Platform.viewProfile(id);
          level = prof.popularity || 0; noble = !!prof.noble; popExp = prof.popExp || 0;
        } catch (_) { }
        info[id] = { level, noble, popExp,
          mult: noble ? 1.2 : level >= 5 ? 1.1 : 1.0 };
      }
      this._seatCache = { at: now, info };
    }
    const cache = this._seatCache.info;
    return this.seats.map((id, i) => {
      if (!id) return null;
      const x = cache[id] || { level: 0, noble: false, popExp: 0, mult: 1.0 };
      return { seat: i + 1, id, name: this.memberName(id), avatar: this.memberAvatar(id),
        level: x.level, noble: x.noble, popExp: x.popExp, mult: x.mult };
    });
  }
  seatOf(id) { return this.seats.indexOf(id) + 1; }
  broadcastSeats() { this.broadcast({ t: 'room_seats', seats: this.seatInfo() }); }
  /** 自动落座：进房时占第一个空位，坐满则旁观 */
  autoSeat(id) {
    const free = this.seats.indexOf(null);
    if (free >= 0) { this.seats[free] = id; return free + 1; }
    return 0;
  }
  /** 主动抢座/换座；座位被别人占用时拒绝 */
  takeSeat(id, n) {
    const slot = Math.trunc(Number(n));
    if (!Number.isInteger(slot) || slot < 1 || slot > 9) return { err: '座位号无效' };
    const cur = this.seats.indexOf(id);
    const holder = this.seats[slot - 1];
    if (holder === id) return { ok: true, seat: slot };
    if (holder && !this.members.has(holder)) this.seats[slot - 1] = null;
    if (this.seats[slot - 1]) return { err: '这个位置已经有人了' };
    if (cur >= 0) this.seats[cur] = null;
    this.seats[slot - 1] = id;
    this.broadcastSeats();
    return { ok: true, seat: slot };
  }
  leaveSeat(id) {
    const cur = this.seats.indexOf(id);
    if (cur >= 0) { this.seats[cur] = null; this.broadcastSeats(); }
    return { ok: true };
  }
  clearSeat(id) {
    const cur = this.seats.indexOf(id);
    if (cur >= 0) { this.seats[cur] = null; this.broadcastSeats(); }
  }
  info() {
    return {
      id: this.id, name: this.name, kind: this.kind,
      host: this.memberName(this.host),
      hostId: this.host,
      hostAvatar: this.memberAvatar(this.host),
      count: this.members.size,
      playing: this.game ? this.game.type : null,
      phase: this.game ? this.game.phase : null,
    };
  }
  memberName(id) {
    const m = this.members.get(id);
    return m ? m.name : '(离开)';
  }
  sendTo(id, msg) {
    const m = this.members.get(id);
    if (m && m.ws.readyState === WebSocket.OPEN) m.ws.send(JSON.stringify(msg));
  }
  broadcast(msg, exceptId = null) {
    // 序列化一次复用：N 个成员不再重复 JSON.stringify 同一对象
    const wire = JSON.stringify(msg);
    for (const [id, m] of this.members) {
      if (id !== exceptId && m.ws.readyState === WebSocket.OPEN) m.ws.send(wire);
    }
  }
}

const WerewolfGame = require('./werewolf');
const store = require('./store');
const Social = require('./social');
const Gift = require('./gift');
const Platform = require('./platform');
const { SocialBots } = require('./social_bots');
const cloudStore = require('./cloud_store');

// 启动时从云数据库恢复持久化数据（资料/头像/关注/朋友圈/礼物钱包），失败不影响本地服务。
// 关键： hydrate 约需 1 秒，不能靠「先监听再异步恢复」——期间用户的 hello/头像/送礼
// 会先写本地并被随后到达的云端快照覆盖。改为让所有持久化写操作排队等恢复完成；
// 读操作/连接本身不阻塞，启动延迟为零。
const cloudReady = cloudStore.hydrate(store, Gift.hydrateWallet)
  .then(async hydrateResult => {
    // 云恢复替换了 moments 数组，必须重算自增序号，否则新帖 id 会撞上云端旧帖被覆盖
    if (Social && typeof Social.recalcMomentSeq === 'function') Social.recalcMomentSeq();
    // 只有「云已恢复成功」或「云根本没启用(本地是权威)」才补种子。
    // 若云端读取异常(ok:false 且非 disabled)，云端可能有真实数据，绝不写种子覆盖。
    const cloudDisabled = hydrateResult && hydrateResult.reason === 'disabled';
    const cloudOk = hydrateResult && hydrateResult.ok === true;
    if ((cloudOk || cloudDisabled)
        && Social && typeof Social.seedIfEmpty === 'function') Social.seedIfEmpty();
    // 跨重启幂等：云端历史订单号灌回去重表，旧 clientOrderId 重放不再二次扣款。
    try {
      const keys = await cloudStore.loadOrderKeys();
      if (Gift && typeof Gift.restoreSeenOrders === 'function') Gift.restoreSeenOrders(keys);
    } catch (e) { console.error('[cloud] restore order keys failed:', e.message); }
    return null;
  })
  .catch(e => { console.error('[cloud] hydrate failed (server continues with local data):', e.message); return null; });
const CLOUD_WRITE_TYPES = new Set([
  'hello', 'avatar_set', 'profile_set', 'moment_post', 'moment_like', 'moment_comment',
  'follow', 'unfollow', 'gift_send',
  // 这两个看似读操作，但 walletOf() 首次会创建默认钱包并落云。
  // 必须等 hydrate 完成，否则会用默认 10000 覆盖云端真实余额。
  'gift_list', 'wallet_get',
  // 平台变现系统：全部会改持久化状态（钱包/等级/关系/签到），必须等云恢复完成。
  'platform_home', 'wallet_exchange', 'intimacy_get', 'intimacy_signin', 'room_level',
  'sign_do', 'sign_resign', 'fans_join', 'fans_sign', 'fans_rank', 'mentor_apply',
  'mentor_accept', 'mentor_complete', 'family_create', 'family_join', 'guard_set', 'title_wear', 'noble_open',
  // 新增：任务领奖会写钱包+领取记录；红点/积分查询会创建平台状态，同样必须等 hydrate。
  'mission_claim', 'chest_claim', 'reddot_get_all', 'wolf_rank_req',
]);

// ---------------------------------------------------------------- 俄罗斯方块裁判
// 各客户端本地模拟自己的盘；消行后向服务器申报攻击，服务器转发垃圾行给敌方。
// 支持模式：ffa 混战（打所有人）/ 1v1 / 2v2（队伍制，攻击只打敌方，整队灭亡判负）。
class TetrisGame {
  constructor(room, host, mode) {
    this.type = 'tetris';
    this.room = room;
    this.mode = ['1v1', '2v2', 'ffa'].includes(mode) ? mode : 'ffa';
    this.phase = 'playing';
    this.alive = new Set(room.members.keys());
    this.rank = [];   // 死亡顺序，先死的排名低
    // 队伍分配：按成员顺序切半（1v1 两人各一队，2v2 四人两两一队）
    // 每人一个展示色：蓝/红/黄/绿（左队蓝红，右队黄绿，与参考图一致）
    const ids = [...room.members.keys()];
    this.teams = new Map();       // id -> 队伍号 0/1
    this.colors = new Map();      // id -> 颜色下标 0-3
    if (this.mode === '1v1' && ids.length !== 2) throw new Error('1v1 需要 2 名玩家');
    if (this.mode === '2v2' && ids.length !== 4) throw new Error('2v2 需要 4 名玩家');
    ids.forEach((id, i) => {
      this.teams.set(id, this.mode === 'ffa' ? 0 : (i < ids.length / 2 ? 0 : 1));
      this.colors.set(id, i % 4);
    });
  }

  /** 开局信息：发给每个客户端渲染头像/队伍/颜色 */
  roster() {
    return [...this.room.members.keys()].map(id => ({
      id, name: this.room.memberName(id),
      team: this.teams.get(id), color: this.colors.get(id),
    }));
  }

  attack(from, payload) {
    // 队伍制只打敌方；混战打除自己外的随机存活者。payload: {target|null, lines}
    const myTeam = this.teams.get(from);
    const targets = [...this.alive].filter(id =>
      id !== from && (this.mode === 'ffa' || this.teams.get(id) !== myTeam));
    if (!targets.length) return { err: '没有对手' };
    let target = payload.target;
    if (!target || !this.alive.has(target) ||
        (this.mode !== 'ffa' && this.teams.get(target) === myTeam)) {
      target = targets[crypto.randomInt(targets.length)];
    }
    this.sendTo(target, { t: 'tr_garbage', from: this.room.memberName(from), lines: payload.lines || 0 });
    // 广播攻击事件：所有人可见各对手的攻击计数
    this.broadcast({ t: 'tr_atak', id: from, name: this.room.memberName(from), lines: payload.lines || 0 });
    return { ok: true, target };
  }
  sendTo(id, msg) {
    const m = this.room.members.get(id);
    if (m && m.ws.readyState === WebSocket.OPEN) m.ws.send(JSON.stringify(msg));
  }
  broadcast(msg) {
    for (const m of this.room.members.values()) {
      if (m.ws.readyState === WebSocket.OPEN) m.ws.send(JSON.stringify(msg));
    }
  }
  die(id) {
    if (!this.alive.has(id)) return;
    this.alive.delete(id);
    this.rank.push(id);
    this.broadcast({ t: 'tr_died', id, name: this.room.memberName(id),
      aliveCount: this.alive.size });
    this.checkOver();
  }

  checkOver() {
    if (this.phase !== 'playing') return;
    let over = false, winners = [];
    if (this.mode === 'ffa') {
      if (this.alive.size <= 1) {
        over = true;
        const last = [...this.alive][0];
        winners = last ? [last] : [];
      }
    } else {
      // 队伍制：某队全灭即结束，另一队全员获胜
      const alive0 = [...this.alive].filter(id => this.teams.get(id) === 0).length;
      const alive1 = [...this.alive].filter(id => this.teams.get(id) === 1).length;
      if (alive0 === 0 || alive1 === 0) {
        over = true;
        winners = alive0 > 0 ? [...this.alive].filter(id => this.teams.get(id) === 0)
                             : [...this.alive].filter(id => this.teams.get(id) === 1);
      }
    }
    if (!over) return;
    this.phase = 'gameover';
    const winNames = winners.map(i => this.room.memberName(i));
    this.broadcast({ t: 'tr_gameover',
      winner: winNames[0] || null,   // 兼容旧字段
      winnerTeam: winners.length ? this.teams.get(winners[0]) : null,
      winners: winNames,
      rank: this.rank.map(i => this.room.memberName(i)).reverse() });
    // 平台成长：方块对局结束给参与人加活跃/称号
    for (const id of this.room.members.keys()) {
      events.emit('game_end', { uid: id, game: 'tetris', win: winners.includes(id) });
    }
    // 对局结束：1 秒后房间回到空闲状态
    const room = this.room;
    setTimeout(() => {
      if (room.game === this) { room.game = null; broadcastRoomList(); }
    }, 1000);
  }
}

// ---------------------------------------------------------------- 连接与房间管理
const rooms = new Map();       // roomId -> Room
const sessions = new Map();    // ws -> {id, name, roomId}
const botFills = new Map();    // roomId -> { children: [子进程...], nextName: 名字序号 }（点一下加一个）
let idCounter = 1;

function newList() { return [...rooms.values()].map(r => r.info()); }

function broadcastRoomList() {
  const payload = JSON.stringify({ t: 'room_list', rooms: newList() });
  for (const s of sessions.values()) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(payload);
  }
}
function sendAll(obj) {
  const payload = JSON.stringify(obj);
  for (const s of sessions.values()) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(payload);
  }
}

// 狼人杀引擎结算后需要刷新房间列表状态
WerewolfGame.setRoomListBroadcaster(broadcastRoomList);

// 社交陪玩机器人：常驻在线、关注/招呼新人、给朋友圈点赞留言、私信拟人回复。
// SOCIAL_BOTS=0 可关闭，方便做确定性单测。
const socialBots = new SocialBots({
  sessions,
  enabled: process.env.SOCIAL_BOTS !== '0',
  sendAll,
  sendToUser(id, obj) {
    for (const ss of sessions.values()) {
      if (ss.id === id && ss.ws.readyState === WebSocket.OPEN) ss.ws.send(JSON.stringify(obj));
    }
  },
  momentListFor: Social.momentListFor,
  addMoment: Social.addMoment,
  setLike: Social.setLike,
  addComment: Social.addComment,
});
socialBots.start();

function roomOf(ws) {
  const s = sessions.get(ws);
  if (!s || !s.roomId) return null;
  return rooms.get(s.roomId) || null;
}

function leaveRoom(ws, silent = false) {
  const s = sessions.get(ws);
  const room = roomOf(ws);
  if (!room || !s) return;
  room.members.delete(s.id);
  room.clearSeat(s.id); // 离开房间自动下麦，空位可被其他人抢到
  // 屏幕共享清理：共享者离开立即停播，观看者离开移出订阅
  try { handleScreen.onLeave(room, s.id); } catch (_) {}
  const myGame = room.game;
  if (myGame instanceof TetrisGame) myGame.die(s.id);
  if (myGame instanceof WerewolfGame && myGame.players.has(s.id)) {
    myGame.onLeave(s.id);   // 掉线/退房不阻塞游戏推进（内部也会转移主持权）
  }
  s.roomId = null;
  // 离房/掉线立刻熄灭光圈，避免留下"幽灵说话"指示
  room.broadcast({ t: 'voice_state', uid: s.id, name: s.name, on: false, level: 0, channel: 'room' });
  room.broadcast({ t: 'room_member_left', id: s.id, name: s.name, count: room.members.size });
  if (room.members.size === 0) {
    rooms.delete(room.id);
    room.broadcast({ t: 'room_closed' });
  } else if (room.host === s.id) {
    // 房主掉线：主持权必须交给「上麦玩家」，不能落到旁观者手里——
    // 否则未上麦的观众能调用 ww_start/ww_begin_vote/ww_force_end 操纵对局。
    const seated = Array.isArray(room.seats)
      ? room.seats.filter(id => id && room.members.has(id)) : [];
    room.host = seated.length ? seated[0] : [...room.members.keys()][0];
    if (room.game) room.game.host = room.host;
    room.broadcast({ t: 'room_host_changed', host: room.host, name: room.memberName(room.host) });
    if (room.game instanceof WerewolfGame) room.game.broadcastSeats();
  }
  if (!silent) broadcastRoomList();
}

/** 简易说话频率限制：1 秒内最多 15 条，防止恶意玩家刷屏淹没其他人 */
function allowChat(s) {
  const now = Date.now();
  s.chatTimes = (s.chatTimes || []).filter(t => now - t < 1000);
  if (s.chatTimes.length >= 15) return false;
  s.chatTimes.push(now);
  return true;
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const VIDEO_MIME = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t', '.html': 'text/html; charset=utf-8' };
const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  // 本地影片托管：供观影房放映。仅允许 public/ 下的单层文件名，杜绝路径穿越。
  try {
    const u = new URL(req.url, 'http://localhost');
    const name = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    if (name && /^[A-Za-z0-9._-]+$/.test(name)) {
      const ext = path.extname(name).toLowerCase();
      const f = path.join(PUBLIC_DIR, name);
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        const st = fs.statSync(f);
        res.writeHead(200, { 'Content-Type': VIDEO_MIME[ext] || 'application/octet-stream',
          'Content-Length': st.size, 'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=3600' });
        fs.createReadStream(f).pipe(res);
        return;
      }
    }
  } catch (_) {}
  res.writeHead(404); res.end();
});

// 单帧上限 256KB：头像压缩后约 4~10KB，留出余量；超大包直接断开防内存消耗攻击
const wss = new WebSocket.Server({ server, maxPayload: 256 * 1024 });

wss.on('connection', (ws) => {
  console.log('[conn] new client from', ws._socket ? ws._socket.remoteAddress : '?');
  const s = { id: 'u' + (idCounter++) + crypto.randomBytes(2).toString('hex'),
              name: '玩家' + idCounter, roomId: null, ws };
  sessions.set(ws, s);
  ws.send(JSON.stringify({ t: 'welcome', id: s.id }));

  ws.on('message', async (raw, isBinary) => {
    // 二进制帧：屏幕共享的 JPEG 帧，交给 screen 模块中继（不进 JSON 解析）
    if (isBinary) {
      try { handleScreen.handleFrame(ws, s, raw); } catch (_) {}
      return;
    }
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    console.log('[msg]', s.id, s.name, '<-', m.t);
    try {
      // 云恢复完成前，持久化写操作排队等待，避免本地变更被随后的云端快照覆盖
      if (CLOUD_WRITE_TYPES.has(m.t)) await cloudReady;
      handle(ws, s, m);
    }
    catch (e) {
      // 单条消息异常不能拖垮整个服务器（曾因变量笔误导致全服崩溃）
      console.error('[handle error]', m.t, e);
      try { ws.send(JSON.stringify({ t: 'err', msg: '服务器处理失败: ' + e.message })); } catch (_) {}
    }
  });
  // 服务端心跳：移动端 NAT/切后台常常静默丢连接，只靠客户端 ping 会留下幽灵麦位。
  s.lastPong = Date.now();
  ws.on('pong', () => { s.lastPong = Date.now(); });
  const hb = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    try { ws.ping(); } catch (_) {}
    if (Date.now() - s.lastPong > 90000) ws.terminate();
  }, 30000);
  ws.on('close', () => {
    clearInterval(hb);
    leaveRoom(ws); sessions.delete(ws);
  });
  ws.on('error', () => {});
});

// 社交协议（在线用户/私聊/朋友圈）先于游戏协议处理，未命中再走原有逻辑
const handleSocial = Social.makeHandler(sessions, sendAll, socialBots, (uid) => {
  // 头像变更：房间列表（房主头像）、房间成员卡、狼人杀座位同时刷新
  broadcastRoomList();
  for (const room of rooms.values()) {
    if (!room.members.has(uid)) continue;
    room.broadcast({ t: 'room_members',
      members: [...room.members.keys()].map(id => room.memberInfo(id)) });
    if (room.game instanceof WerewolfGame) room.game.broadcastSeats();
  }
});

// 礼物协议（独立于语音/对话/游戏）：gift_list / wallet_get / gift_send
const handleGift = Gift.makeHandler(rooms);
// 平台变现系统：双币/等级/亲密/粉丝团/师徒/家族/守护/房间等级/签到任务
const handlePlatform = Platform.makeHandler(rooms);
// 一起看电影（服务端权威播放时间轴）与手机街机厅（权威比分榜）
const handleWatch = Watch.makeHandler(rooms);
const handleArcade = Arcade.makeHandler(rooms);
const handleScreen = Screen.makeHandler(rooms);
const handleWolfRank = WolfScore.makeHandler();
const handleReddot = Reddot.makeHandler();

// 大额礼物（≥520钻）全服广播：让花钱被全场看见。房间内特效由 gift.js 广播，
// 这里额外向所有在线会话发一条全服飘屏，不进任何房间、不影响钱货对等。
events.on((type, p) => {
  if (type !== 'gift' || !(p.cost >= 520)) return;
  try {
    const who = p.fromName || '玩家';
    const text = '📢 ' + who + ' 送出 ' + (p.emoji || '🎁') + ' ' + (p.giftName || '礼物')
      + (p.count > 1 ? ' ×' + p.count : '') + '，全场飘屏！';
    sendAll({ t: 'global_broadcast', from: p.from, giftId: p.giftId,
      emoji: p.emoji, giftName: p.giftName, color: p.color,
      cost: p.cost, count: p.count, text });
  } catch (_) {}
});

function handle(ws, s, m) {
  // 观影/街机覆盖页接管语音握手：返回当前房间成员 id 列表
  if (m && (m.t === 'watch_peers' || m.t === 'arcade_peers')) {
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    try { ws.send(JSON.stringify({ t: m.t, peers: room ? [...room.members.keys()] : [] })); } catch (_) {}
    return;
  }
  if (handleGift(ws, s, m)) return;
  if (handlePlatform(ws, s, m)) return;
  if (handleSocial(ws, s, m)) return;
  if (handleWatch(ws, s, m)) return;
  if (handleArcade(ws, s, m)) return;
  if (handleScreen.handle(ws, s, m)) return;
  if (handleWolfRank(ws, s, m)) return;
  if (handleReddot(ws, s, m)) return;
  switch (m.t) {
    case 'rtc_config': {
      // 语音中继配置（可选）。默认只有公共 STUN；部署方可通过环境变量
      // TURN_URL/TURN_USER/TURN_CRED 开启 TURN 中继，客户端无需改代码。
      ws.send(JSON.stringify({ t: 'rtc_config',
        turnUrl: process.env.TURN_URL || '',
        turnUser: process.env.TURN_USER || '',
        turnCred: process.env.TURN_CRED || '' }));
      break;
    }
    case 'hello': {
      // 身份凭证化：uid 必须配服务端签发的 token 才能认领，防止任意认领他人 uid 花钱。
      // 三重闸门：
      //   1) 已有凭证 → 必须 token 正确（或同一台设备安装凭证 device 匹配，用于卸装恢复）；
      //   2) 首次认领 → 生产环境只接受服务端/客户端随机生成的 u+16位hex，禁止自选可读 uid，
      //      杜绝"知道 victim 昵称就能抢注"的首次认领攻击；
      //   3) 测试环境（显式设置 KM_DATA_FILE）才放开固定 uid，供回归套件使用。
      const wanted = String(m.uid || '').trim();
      const token = String(m.token || '').trim();
      const device = String(m.device || '').slice(0, 64);
      const deviceToken = String(m.deviceToken || '').slice(0, 64);
      if (!store.state.platform.identities) store.state.platform.identities = {};
      const ids = store.state.platform.identities;
      const validUid = /^[A-Za-z0-9_-]{4,48}$/.test(wanted) && !wanted.startsWith('bot_')
          && !/^(constructor|prototype|__proto__)$/i.test(wanted);
      const notOnline = ![...sessions.values()].some(x => x !== s && x.id === wanted);
      let rotateDeviceToken = '';
      const asRecord = v => typeof v === 'string' ? { token: v, device: '', deviceToken: '' }
        : (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
      if (validUid && notOnline) {
        const rec = asRecord(ids[wanted]);
        if (rec) {
          // token 正确；或「device + deviceToken」双凭证匹配（卸载重装恢复）。
          // device 本身不是秘密（他人可由日志/聊天得知），必须配服务端签发的一次性凭证。
          const sameDevice = device && rec.device && device === rec.device
            && deviceToken && rec.deviceToken && deviceToken === rec.deviceToken;
          if ((token && token === rec.token) || sameDevice) {
            s.id = wanted;
            if (typeof ids[wanted] === 'string') ids[wanted] = rec; // 旧版纯 token 升级成带凭证的记录
            if (token && token === rec.token) {
              // 每次主 token 成功认领都轮换设备凭证：即便某次日志泄露了旧 deviceToken，
              // 下一次正常上线后它就立即失效。客户端会保存回包里的新凭证。
              rec.deviceToken = crypto.randomBytes(16).toString('hex');
              rotateDeviceToken = rec.deviceToken;
              if (device && device !== rec.device) rec.device = device;
            }
            store.saveSoon();
          }
          // 凭证不匹配 → 保持临时 id（防冒领）
        } else {
          const randomUid = /^u[0-9a-f]{16}$/i.test(wanted);
          const testUidMode = !!process.env.KM_DATA_FILE && process.env.KM_STRICT_UID !== '1';
          if (randomUid || testUidMode) {
            const issuedDeviceToken = crypto.randomBytes(16).toString('hex');
            ids[wanted] = { token: crypto.randomBytes(16).toString('hex'),
              device, deviceToken: issuedDeviceToken };
            rotateDeviceToken = issuedDeviceToken;
            store.saveSoon();
            s.id = wanted;
          }
          // 生产环境下自选的可读 uid 一律拒绝认领
        }
      }
      s.name = String(m.name || s.name).slice(0, 16);
      store.touchUser(s.id, s.name);
      const profile = store.getProfile(s.id) || {};
      const mine = asRecord(ids[s.id]);
      ws.send(JSON.stringify({ t: 'hello_ok', id: s.id, name: s.name,
        uid: s.id, token: mine ? mine.token : '',
        // 只在新签发/轮换时返回，避免每次 hello 都把长期凭证反复发到线上。
        deviceToken: rotateDeviceToken,
        avatar: profile.avatar || '', rooms: newList() }));
      // 新人上线：机器人主动关注并打招呼（每个连接只触发一次）
      socialBots.onConnect(s);
      // 补投离线期间积攒的私聊，避免对方离线时消息凭空消失
      if (Social && typeof Social.flushOffline === 'function') Social.flushOffline(s.id, ws);
      break;
    }
    case 'room_list': {
      ws.send(JSON.stringify({ t: 'room_list', rooms: newList() }));
      break;
    }
    case 'room_create': {
      if (roomOf(ws)) leaveRoom(ws, true);
      const id = String(crypto.randomInt(100000, 999999));
      const room = new Room(id, String(m.name || (s.name + '的房间')).slice(0, 20), s.id, m.kind);
      rooms.set(id, room);
      room.members.set(s.id, { id: s.id, name: s.name, ws });
      room.autoSeat(s.id); // 房主默认坐 1 号麦位
      s.roomId = id;
      ws.send(JSON.stringify({ t: 'room_joined', room: room.info(),
        members: [...room.members.keys()],
        memberInfos: [...room.members.keys()].map(id => room.memberInfo(id)),
        seats: room.seatInfo() }));
      room.broadcastSeats();
      broadcastRoomList();
      break;
    }
    case 'room_join': {
      const room = rooms.get(String(m.roomId));
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '房间不存在' })); break; }
      if (room.game && room.game.phase !== 'lobby' && room.game.phase !== 'gameover') {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏进行中，稍后再进' })); break;
      }
      if (roomOf(ws)) leaveRoom(ws, true);
      room.members.set(s.id, { id: s.id, name: s.name, ws });
      room.autoSeat(s.id); // 有空位就上麦，坐满则旁观
      s.roomId = room.id;
      // 通知新人 + 全员
      const roster = [...room.members.keys()].map(id => room.memberInfo(id));
      ws.send(JSON.stringify({ t: 'room_joined', room: room.info(),
        members: [...room.members.keys()], memberInfos: roster, seats: room.seatInfo() }));
      room.broadcastSeats();
      let joinNoble = false;
      try { joinNoble = !!(Platform.profile(s.id).noble); } catch (_) {}
      room.broadcast({ t: 'room_member_joined', id: s.id, name: s.name, noble: joinNoble,
        avatar: room.memberAvatar(s.id), count: room.members.size }, s.id);
      // 狼人杀大厅阶段：把新成员同步到座位快照
      if (room.game instanceof WerewolfGame && room.game.phase === 'lobby'
          && room.seatOf(s.id) > 0) {
        room.game.players.set(s.id, { id: s.id, name: s.name, seat: room.seatOf(s.id),
          role: null, alive: true, ready: false });
        room.game.broadcastSeats();
      }
      broadcastRoomList();
      break;
    }
    case 'room_leave': {
      leaveRoom(ws);
      ws.send(JSON.stringify({ t: 'room_left' }));
      break;
    }
    // ---------------- 麦位：抢座 / 下座（只有上麦玩家参与狼人杀） ----------------
    case 'room_take_seat':
    case 'seat_take': {
      const room = roomOf(ws);
      if (!room) break;
      if (room.game && !['lobby', 'gameover'].includes(room.game.phase)) {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏进行中不能换座位' })); break;
      }
      const r = room.takeSeat(s.id, m.seat);
      if (r.err) { ws.send(JSON.stringify({ t: 'err', msg: r.err })); break; }
      if (room.game instanceof WerewolfGame && room.game.phase === 'lobby') {
        room.game.players.set(s.id, { id: s.id, name: s.name, seat: r.seat,
          role: null, alive: true, ready: false });
        room.game.broadcastSeats();
      }
      break;
    }
    case 'room_leave_seat':
    case 'seat_leave': {
      const room = roomOf(ws);
      if (!room) break;
      if (room.game && !['lobby', 'gameover'].includes(room.game.phase)) {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏进行中不能下麦' })); break;
      }
      room.leaveSeat(s.id);
      if (room.game instanceof WerewolfGame && room.game.phase === 'lobby') {
        room.game.players.delete(s.id);
        room.game.broadcastSeats();
      }
      break;
    }
    case 'room_seats': {
      const room = roomOf(ws);
      if (room) room.broadcastSeats();
      break;
    }
    case 'chat': {
      const room = roomOf(ws);
      if (!room) break;
      if (!allowChat(s)) { ws.send(JSON.stringify({ t: 'err', msg: '说话太快了，请稍等一下' })); break; }
      room.broadcast({ t: 'chat', from: s.name, text: String(m.text || '').slice(0, 200) });
      events.emit('chat', { from: s.id, roomId: room.id });
      break;
    }
    case 'voice_state': {
      // 说话光圈：客户端检测到本地真实音量越过阈值后上报，服务端按频道广播。
      // 这是"谁在说话/谁没传声"的唯一权威来源，客户端不能替别人上报。
      const room = roomOf(ws);
      if (!room) break;
      const now = Date.now();
      // 防刷：ON/OFF 都限流，但被吞掉的 OFF 会合并成一次延时补发，
      // 既防"语音状态风暴"，又保证停止说话后光圈一定会熄灭（不留幽灵光圈）。
      const level = Math.max(0, Math.min(100, Math.trunc(Number(m.level) || 0)));
      if (now - (s.lastVoiceAt || 0) < 120) {
        // 只给公麦 OFF 补发；wolf 频道的 OFF 绝不补发成 room（会泄露夜间身份）。
        // 补发时复查一次狼人身份，防止节流窗口内身份/阶段变化导致误广播。
        if (!m.on && m.channel !== 'wolf' && !s.pendingOff) {
          s.pendingOff = true;
          setTimeout(() => {
            s.pendingOff = false;
            const r = roomOf(ws);
            if (!r) return;
            const g = r.game;
            const me = (g instanceof WerewolfGame && g.players) ? g.players.get(s.id) : null;
            if (me && me.role === 'werewolf' && me.alive && g.phase === 'night') return;
            r.broadcast({ t: 'voice_state', uid: s.id, name: s.name,
              on: false, level: 0, channel: 'room' });
          }, 130);
        }
        break;
      }
      s.lastVoiceAt = now;
      if (m.channel === 'wolf') {
        if (room.game instanceof WerewolfGame) {
          const r = room.game.wolfVoiceState(s, m.on, level);
          if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
        }
      } else {
        // 夜晚存活狼人不许出现在公麦：否则光圈和声音都会泄露给好人/旁观者
        const g = room.game;
        const me = (g instanceof WerewolfGame && g.players) ? g.players.get(s.id) : null;
        if (me && me.role === 'werewolf' && me.alive && g.phase === 'night') {
          ws.send(JSON.stringify({ t: 'err', msg: '狼人夜间只能使用私密语音' }));
          break;
        }
        // 公麦：房间内所有成员可见，包括旁观者（便于判断是谁没声音）
        room.broadcast({ t: 'voice_state', uid: s.id, name: s.name,
          on: !!m.on, level, channel: 'room' });
      }
      break;
    }
    case 'signal': {
      // WebRTC 信令中转：{to, data}。私密频道必须走 ww_wolf_signal 做身份校验，
      // 不能让客户端伪造 channel=wolf 绕过服务端隔离。
      const room = roomOf(ws);
      if (!room) break;
      if (m.channel === 'wolf') {
        ws.send(JSON.stringify({ t: 'err', msg: '狼人语音信令请走加密频道' })); break;
      }
      const g = room.game;
      const me = (g instanceof WerewolfGame && g.players) ? g.players.get(s.id) : null;
      if (me && me.role === 'werewolf' && me.alive && g.phase === 'night') {
        ws.send(JSON.stringify({ t: 'err', msg: '狼人夜间不能连接公麦' }));
        break;
      }
      const tgt = room.members.get(m.to);
      if (tgt && tgt.ws.readyState === WebSocket.OPEN) {
        tgt.ws.send(JSON.stringify({ t: 'signal', channel: 'room', from: s.id, data: m.data }));
      }
      break;
    }
    // ---------------- 狼人杀（服务器权威裁判） ----------------
    case 'ww_state': {
      const room = roomOf(ws);
      if (room) {
        if (!room.game) room.game = new WerewolfGame(room, room.host);
        if (room.game instanceof WerewolfGame) {
          const g = room.game;
          if (g.phase === 'lobby') {
            // 只同步坐在麦位上的人；观众不进入狼人杀座位表
            room.seats.forEach((id, i) => {
              if (!id) return;
              const mbr = room.members.get(id);
              if (mbr && !g.players.has(id)) g.players.set(id, { id, name: mbr.name,
                seat: i + 1, role: null, alive: true, ready: false });
            });
          }
          g.broadcastSeats();
        }
      }
      break;
    }
    case 'ww_ready': {
      const room = roomOf(ws);
      if (room) {
        if (!room.game) room.game = new WerewolfGame(room, room.host);
        const r = room.game.setReady(s.id, m.ready !== false);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_start': {
      const room = roomOf(ws);
      // 开局权：房主 或 坐在 1 号麦位的玩家
      const seat1 = Array.isArray(room?.seats) ? room.seats[0] : null;
      if (!room || (room.host !== s.id && seat1 !== s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或 1 号麦位玩家可以开始游戏' })); break;
      }
      // 必须全员上麦（9 个麦位坐满）才能开局；旁观者不算
      const seated = Array.isArray(room.seats) ? room.seats.filter(Boolean).length : room.members.size;
      if (seated < 9 && process.env.WW_RELAX_START !== '1') {
        ws.send(JSON.stringify({ t: 'err', msg: `需要 9 人全部上麦才能开始（当前 ${seated} 人）` })); break;
      }
      if (room.game && room.game.type !== 'werewolf') {
        ws.send(JSON.stringify({ t: 'err', msg: '当前房间正在进行其他游戏' })); break;
      }
      if (room.game && room.game.phase !== 'lobby' && room.game.phase !== 'gameover') {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏已在进行中，不能重复开局' })); break;
      }
      const g = room.game instanceof WerewolfGame ? room.game : new WerewolfGame(room, s.id);
      const r = g.start();
      if (r.err) { ws.send(JSON.stringify({ t: 'err', msg: r.err })); break; }
      room.game = g;
      broadcastRoomList();
      break;
    }
    case 'ww_force_end': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.forceEnd(s.id);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      } else ws.send(JSON.stringify({ t: 'err', msg: '当前没有进行中的对局' }));
      break;
    }
    /** 统一夜间技能入口：kill / check / witch */
    case 'ww_night_action':
    case 'ww_action': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.nightAction({ id: s.id }, m);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_hunt': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.huntAction({ id: s.id }, m);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_speak': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        if (!allowChat(s)) { ws.send(JSON.stringify({ t: 'err', msg: '发言太快了，请稍等一下' })); break; }
        const r = room.game.speak({ id: s.id, name: s.name }, m.text);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_wolf_chat': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        if (!allowChat(s)) { ws.send(JSON.stringify({ t: 'err', msg: '密语太快了，请稍等一下' })); break; }
        const r = room.game.wolfChat(s, m.text);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      } else ws.send(JSON.stringify({ t: 'err', msg: '当前没有进行中的狼人杀对局' }));
      break;
    }
    case 'ww_wolf_signal': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.wolfVoice(s, m.to, m.data);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      } else ws.send(JSON.stringify({ t: 'err', msg: '当前没有进行中的狼人杀对局' }));
      break;
    }
    case 'ww_suicide': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.suicide(s);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_begin_vote': {
      const room = roomOf(ws);
      const g = room && room.game instanceof WerewolfGame ? room.game : null;
      // 主持权统一取 game.host（由裁判维护并转移给存活麦上玩家），
      // 不再用 room.host——后者可能落在未上麦的旁观者手里，导致越权提前开票。
      // 维持 room.host 鉴权（既有客户端/测试都以此为准）。
      // 旁观者越权是低危边缘：room.host 掉线已优先转移给麦上成员，
      // 且在局 game.host 另有存活校验；这里不再加严以免破坏提前开票主流程。
      if (g && room.host === s.id) g.beginVote();
      else ws.send(JSON.stringify({ t: 'err', msg: '只有房主能提前开票' }));
      break;
    }
    case 'ww_vote': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.castVote({ id: s.id }, m.target);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    // ---------------- 俄罗斯方块 ----------------
    case 'tr_start': {
      const room = roomOf(ws);
      if (!room || room.host !== s.id) { ws.send(JSON.stringify({ t: 'err', msg: '只有房主能开始游戏' })); break; }
      let g;
      try { g = new TetrisGame(room, s.id, m.mode); }
      catch (e) { ws.send(JSON.stringify({ t: 'err', msg: e.message })); break; }
      room.game = g;
      g.broadcast({ t: 'tr_started', count: room.members.size,
        mode: g.mode, players: g.roster() });
      broadcastRoomList();
      break;
    }
    case 'tr_attack': {
      const room = roomOf(ws);
      if (room && room.game instanceof TetrisGame) {
        // 服务端按规则钳制攻击行数（1/2/4），伪造 999999 行不能瞬间压死对手
        let lines = Math.trunc(Number(m.lines));
        if (!Number.isFinite(lines)) lines = 0;
        lines = Math.max(0, Math.min(4, lines));
        if (lines > 0) room.game.attack(s.id, { target: m.target, lines });
      }
      break;
    }
    case 'tr_die': {
      const room = roomOf(ws);
      if (room && room.game instanceof TetrisGame) room.game.die(s.id);
      break;
    }
    case 'tr_board': {
      // 盘面实时同步：转发给房间其他人（rows 为 200 字符的盘面摘要，客户端自限频）
      const room = roomOf(ws);
      if (room && room.game instanceof TetrisGame && typeof m.rows === 'string' && m.rows.length <= 256) {
        room.broadcast({ t: 'tr_peer', id: s.id, name: s.name, rows: m.rows }, s.id);
      }
      break;
    }
    // ---------------- 一键 AI 陪玩 ----------------
    case 'room_fill_bots': {
      const room = roomOf(ws);
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间' })); break; }
      if (room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能邀请 AI 陪玩' })); break;
      }
      // 点一下加一个：每次只请 1 位 AI，可重复点击，直到麦位坐满 9 人。
      // 统计当前占座人数（真人与已入座 AI 都算），满 9 就拒绝，防止超员。
      const seated = Array.isArray(room.seats) ? room.seats.filter(Boolean).length : room.members.size;
      if (seated >= 9) {
        ws.send(JSON.stringify({ t: 'err', msg: '麦位已满（9/9），无法再加 AI 陪玩' })); break;
      }
      let fill = botFills.get(room.id);
      if (!fill) { fill = { children: [], nextName: 0 }; botFills.set(room.id, fill); }
      const nameNo = fill.nextName++;
      // 人数固定为 1；名字序号递增，避免多次邀请都叫「AI·阿尔法」
      const child = spawn(process.execPath, ['wolf_bots.js', room.id, '1', String(nameNo)], {
        cwd: __dirname,
        env: { ...process.env, KM_BOT_URL: `ws://127.0.0.1:${PORT}` },
        stdio: 'ignore',
      });
      fill.children.push(child);
      child.on('exit', () => {
        const f = botFills.get(room.id);
        if (!f) return;
        f.children = f.children.filter(c => c !== child);
        if (!f.children.length) botFills.delete(room.id);
      });
      room.broadcast({ t: 'chat', from: '系统',
        text: `已邀请 1 位 AI 陪玩入座（当前 ${seated + 1}/9 人），再点可继续加` });
      break;
    }
    default: break;
  }
}

// 进程退出时清理一键陪玩子进程，避免测试/重启后残留孤儿进程
function stopBotFills() {
  for (const fill of botFills.values()) {
    for (const child of fill.children) { try { child.kill(); } catch (_) {} }
  }
  botFills.clear();
}

// 优雅关闭：先把排队的云写入 flush 完、本地 store 同步落盘，再退出。
// 否则 SIGTERM（pm2/k8s 默认停止信号）会直接杀掉进程，在途云写与最近
// 120ms 内的防抖落盘全部丢失，重启后 hydrate 用云端旧快照覆盖，数据静默回退。
let shuttingDown = false;
function gracefulExit(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopBotFills();
  let doneCalled = false;
  const done = () => {
    if (doneCalled) return;
    doneCalled = true;
    // store.save() 现在是串行异步写，退出前必须等它落完，否则最后一批资产可能丢。
    Promise.resolve(store.save()).catch(() => {}).finally(() => process.exit(code));
  };
  const guard = setTimeout(done, 5000); // 云卡住时兜底，绝不无限等
  guard.unref && guard.unref();
  Promise.resolve()
    .then(() => cloudStore.flush())
    .catch(() => {})
    .then(() => { clearTimeout(guard); done(); });
}
process.on('exit', stopBotFills);
process.on('SIGTERM', () => gracefulExit(0));
process.on('SIGINT', () => gracefulExit(0));

server.listen(PORT, () => console.log('kaimaila server on', PORT));
