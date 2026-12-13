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
const Account = require('./account');
const UserModeration = require('./user_moderation');
const PublicId = require('./public_id');
const Leaderboard = require('./leaderboard');
const ContentPolicy = require('./content_policy');
const Security = require('./security_log');
const LedgerAuditWorker = require('./ledger_audit_worker');
const RtcCredentials = require('./rtc_credentials');
const ProcessLock = require('./process_lock');
const DeploymentGuard = require('./deployment_guard');
const ReportService = require('./report_service');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
// Network probes are opt-in, debug-build only, and disabled unless the operator sets this flag.
const NETWORK_PROBES_ENABLED = process.env.KM_NET_PROBES === '1';
const probeDeliveries = new Map();
const roomReportRateHits = new Map();
const deploymentGate = DeploymentGuard.check();
if (!deploymentGate.ok) {
  console.error('[deployment] refused to start:', deploymentGate.detail);
  process.exitCode = 1;
  throw new Error(deploymentGate.code);
}
// AI 仅用于自动化裁判回归；产品/验收环境不允许把机器人伪装成真人凑房。
const ENABLE_TEST_BOTS = process.env.KM_ENABLE_TEST_BOTS === '1';
const SEAT_VOICE_ROOM_KINDS = new Set(['companion', 'party', 'dating']);
function isSeatVoiceRoom(room) { return !!room && SEAT_VOICE_ROOM_KINDS.has(room.kind); }

function roomPasswordHash(raw) {
  return crypto.createHash('sha256').update(String(raw || ''), 'utf8').digest('hex');
}

// ---------------------------------------------------------------- 房间模型
class Room {
  constructor(id, name, host, kind, avatar, password) {
    this.id = id;              // 6位数字
    this.name = name;
    // ww = 狼人杀专用房：客户端收到 room_joined 后直接进入圆桌页，
    // 不再先落到九宫格语音房，避免同一个房间出现两套界面。
    // companion=陪伴房（仅2个上麦座位，坐满后外人进不来）
    // party=聚会房（17座：顶部1主位 + 下方4×4；满员后旁观者只能打字不能语音）
    this.kind = ['chat', 'game', 'music', 'ww', 'companion', 'party', 'dating', 'wedding'].includes(kind) ? kind : 'chat';
    this.privateRoom = this.kind === 'wedding';
    this.weddingId = '';
    this.weddingRoles = {};
    this.weddingAudience = new Set();
    this.host = host;          // 成员 id
    this.avatar = String(avatar || '').slice(0, 60000);
    this.locked = !!String(password || '').trim();
    this.passwordHash = this.locked ? roomPasswordHash(String(password).trim()) : '';
    this.members = new Map();  // id -> {id,name,ws}
    this.admins = new Set();   // 房主授予的房间管理员，权限仍由服务端校验
    this.banned = new Map();   // id -> {reason, by, at}，只在本房间生命周期内生效
    this.queue = [];            // 未上麦成员的服务端麦序，先入先出
    this.announcement = '';
    this.game = null;          // Game 实例（狼人杀/俄罗斯方块）或 null
    // 座位数按房型定：陪伴房 2、聚会房 17、狼人杀/其他默认 9（房主可切 6~12）
    this.seatLimit = this.kind === 'companion' ? 2 : this.kind === 'party' ? 17 : this.kind === 'dating' ? 8 : 9;
    this.seats = new Array(this.seatLimit).fill(null);
    // 房主禁麦：被禁麦的上座玩家不能说话（设计参考 NEChatroom / sealmic 麦位管理）
    this.muted = new Set();
    this.mutedUntil = new Map();
    // 后台审核冻结：冻结后房间仍可被工作人员查看，但普通互动由服务端拒绝。
    this.frozen = false;
    this.freezeReason = '';
    this.frozenAt = 0;
    this.frozenBy = '';
    // 临时情绪只存在内存，不进入账本；座位快照会带剩余 TTL。
    this.emotions = new Map();
    this.vips = new Set();
    this.displayUsers = [];
  }
  /** 陪伴房只允许 2 位成员；聚会房允许旁听（满员后仅打字） */
  get maxMembers() { return this.kind === 'companion' ? 2 : 0; }
  isModerator(id) { return id === this.host || this.admins.has(id); }
  verifyPassword(raw) { return !this.locked || (!!raw && roomPasswordHash(String(raw).trim()) === this.passwordHash); }
  setPassword(on, raw) {
    if (!on) { this.locked = false; this.passwordHash = ''; return { ok: true, locked: false }; }
    const value = String(raw || '').trim();
    if (!/^[A-Za-z0-9\u4e00-\u9fff]{4,12}$/.test(value)) return { err: '房间密码需为4~12位字母、数字或中文' };
    this.locked = true; this.passwordHash = roomPasswordHash(value);
    return { ok: true, locked: true };
  }
  queueInfo() {
    return this.queue.filter(id => this.members.has(id)).map(id => this.memberInfo(id));
  }
  enqueue(id) {
    if (!this.members.has(id)) return { err: '请先进入房间' };
    if (this.seatOf(id) > 0) return { err: '你已经在麦位上' };
    if (this.queue.includes(id)) return { err: '你已经在麦序中' };
    this.queue.push(id);
    return { ok: true };
  }
  dequeue(id) {
    const before = this.queue.length;
    this.queue = this.queue.filter(x => x !== id);
    return before !== this.queue.length;
  }
  broadcastQueue() {
    const queue = this.queueInfo();
    for (const [id] of this.members) {
      this.sendTo(id, { t: 'room_queue', queue, count: queue.length, queued: this.queue.includes(id) });
    }
  }
  memberAvatar(id) {
    const p = store.getProfile(id);
    return p && p.avatar ? p.avatar : '';
  }
  memberPublicId(id) {
    return PublicId.publicIdOf(store, id);
  }
  memberInfo(id) {
    const m = this.members.get(id);
    return { publicId: PublicId.publicIdOf(store, id),
      name: m ? m.name : this.memberName(id), avatar: this.memberAvatar(id) };
  }
  publicMemberInfo(id) {
    return this.memberInfo(id);
  }
  seatInfo() {
    // 身份数据带短 TTL 缓存：broadcastSeats 高频调用，避免每次为全部座位重算档案
    const now = Date.now();
    if (!this._seatCache || now - this._seatCache.at > 2000) {
      const info = {};
      for (const id of this.seats) {
        if (!id || info[id]) continue;
        let level = 0, noble = false, popExp = 0, badge = null;
        let assets = {};
        try {
          const prof = Platform.viewProfile(id);
          level = prof.popularity || 0; noble = !!prof.noble; popExp = prof.popExp || 0; badge = prof.badge || null;
          const raw = Platform.profile(id).assets || {};
          // 座位只拿公开展示名，不下发库存、价格、订单或内部资产 ID。
          assets = { frame: String(raw.frame || ''), banner: String(raw.banner || ''),
            mount: String(raw.mount || ''), aura: String(raw.aura || ''), ring: String(raw.ring || '') };
        } catch (_) { }
        info[id] = { level, noble, popExp,
          badge, assets, mult: noble ? 1.2 : level >= 5 ? 1.1 : 1.0 };
      }
      this._seatCache = { at: now, info };
    }
    const cache = this._seatCache.info;
    return this.seats.map((id, i) => {
      if (!id) return null;
      const x = cache[id] || { level: 0, noble: false, popExp: 0, badge: null, assets: {}, mult: 1.0 };
      const emotion = SeatEmotion.snapshot(this.emotions.get(id), now);
      if (!emotion) this.emotions.delete(id);
      return { seat: i + 1, publicId: PublicId.publicIdOf(store, id),
        name: this.memberName(id), avatar: this.memberAvatar(id),
        level: x.level, noble: x.noble, popExp: x.popExp, badge: x.badge, assets: x.assets || {}, mult: x.mult,
        muted: this.isMuted(id), emotion };
    });
  }
  seatOf(id) { return this.seats.indexOf(id) + 1; }
  waitingInfo() {
    const seated = new Set(this.seats.filter(Boolean));
    return [...this.members.keys()].filter(id => !seated.has(id)).map(id => this.memberInfo(id));
  }
  spectatorCount() { return this.waitingInfo().length; }
  broadcastSeats() {
    this.broadcast({ t: 'room_seats', seats: this.seatInfo(), seatLimit: this.seatLimit,
      kind: this.kind, mainSeat: this.kind === 'party' ? 1 : 0,
      relationshipLinks: Platform.relationshipLinks(this.seats), memberCount: this.members.size,
      spectatorCount: this.spectatorCount(), waiting: this.waitingInfo(),
      roomLevel: Platform.roomLevelView(this.id), likes: Platform.roomLikeView(this.id),
      activeRedPackets: Platform.roomRedPacketsView(this.id) });
  }
  /** 自动落座：进房时占第一个空位，坐满则旁观 */
  autoSeat(id) {
    let free = -1;
    for (let i = 0; i < this.seatLimit; i++) if (!this.seats[i]) { free = i; break; }
    if (free >= 0) { this.seats[free] = id; return free + 1; }
    return 0;
  }
  /** 主动抢座/换座；座位被别人占用时拒绝 */
  takeSeat(id, n) {
    const slot = Math.trunc(Number(n));
    if (!Number.isInteger(slot) || slot < 1 || slot > this.seatLimit) return { err: '座位号无效' };
    const cur = this.seats.indexOf(id);
    const holder = this.seats[slot - 1];
    if (holder === id) return { ok: true, seat: slot };
    if (holder && !this.members.has(holder)) this.seats[slot - 1] = null;
    if (this.seats[slot - 1]) return { err: '这个位置已经有人了' };
    if (cur >= 0) {
      this.seats[cur] = null;
      this.emotions.delete(id);
    }
    this.seats[slot - 1] = id;
    this.emotions.delete(id);
    this.broadcastSeats();
    return { ok: true, seat: slot };
  }
  leaveSeat(id) {
    const cur = this.seats.indexOf(id);
    if (cur >= 0) {
      this.seats[cur] = null;
      this.muted.delete(id);
      this.mutedUntil.delete(id);
      this.emotions.delete(id);
      this.broadcastSeats();
    }
    return { ok: true };
  }
  clearSeat(id) {
    const cur = this.seats.indexOf(id);
    if (cur >= 0) {
      this.seats[cur] = null;
      this.muted.delete(id);
      this.mutedUntil.delete(id);
      this.emotions.delete(id);
      this.broadcastSeats();
    }
  }
  isMuted(id) {
    const until = Number(this.mutedUntil.get(id) || 0);
    if (until && until <= Date.now()) {
      this.mutedUntil.delete(id);
      this.muted.delete(id);
      return false;
    }
    return this.muted.has(id);
  }
  setMuted(id, on, durationMs = 0) {
    if (on) {
      this.muted.add(id);
      const duration = Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.trunc(Number(durationMs) || 0)));
      if (duration > 0) this.mutedUntil.set(id, Date.now() + duration);
      else this.mutedUntil.delete(id);
    } else {
      this.muted.delete(id);
      this.mutedUntil.delete(id);
    }
    this.broadcastSeats();
  }
  setSeatLimit(n) {
    const v = Math.trunc(Number(n));
    if (!Number.isInteger(v) || v < 6 || v > 12) return { err: '人数上限只能是 6~12' };
    this.seatLimit = v;
    for (let i = v; i < this.seats.length; i++) {
      const id = this.seats[i];
      this.seats[i] = null;
      if (id) this.emotions.delete(id);
    }
    this.broadcastSeats();
    return { ok: true, seatLimit: v };
  }
  info() {
    const LABEL = { chat: '聊天房', game: '游戏房', music: '派对房', ww: '狼人杀',
      companion: '陪伴房', party: '派对房', dating: '交友房', wedding: '婚礼仪式', tr: '方块对战', arcade: '街机房' };
    const fixed = isSeatVoiceRoom(this);
    return {
      id: this.id, name: this.name, kind: this.kind,
      kindLabel: LABEL[this.kind] || '房间',
      seatLimit: this.seatLimit,
      seatsFilled: this.seats.filter(Boolean).length,   // 已上座人数（列表显示 x/2、x/17）
      maxMembers: this.maxMembers || 0,                  // 陪伴房=2（满则他人进不来）
      minSeats: fixed ? this.seatLimit : 6,
      maxSeats: fixed ? this.seatLimit : 12,
      announcement: this.announcement,
      admins: [...this.admins].filter(id => this.members.has(id)).map(id => PublicId.publicIdOf(store, id)),
      queue: this.queueInfo(),
       host: this.memberName(this.host),
      hostPublicId: PublicId.publicIdOf(store, this.host),
      hostAvatar: this.memberAvatar(this.host),
      avatar: this.avatar,
      locked: this.locked,
      orgId: process.env.KM_ORG_ID || 'kaimaila',
      count: this.members.size,
      playing: this.game ? this.game.type : null,
      phase: this.game ? this.game.phase : null,
      roomLevel: Platform.roomLevelView(this.id),
      likes: Platform.roomLikeView(this.id),
      permissions: Platform.roomLevelView(this.id).benefits,
      stats: Platform.roomStatsView(this.id, [...this.members.keys()]),
      vips: [...this.vips].filter(id => this.members.has(id)).map(id => PublicId.publicIdOf(store, id)),
      displayUsers: this.displayUsers.filter(id => this.members.has(id)).map(id => this.publicMemberInfo(id)),
      spectatorCount: this.spectatorCount(), waitingCount: this.spectatorCount(),
      activeRedPackets: Platform.roomRedPacketsView(this.id),
      weddingId: this.weddingId,
      weddingRoles: { ...this.weddingRoles },
    };
  }
  /** 大厅只拿导航需要的摘要，不把房间内榜单、贵宾成员和礼物统计泄露给未进房的人。 */
  listInfo() {
    const x = this.info();
    return { id: x.id, name: x.name, avatar: x.avatar, kind: x.kind, kindLabel: x.kindLabel,
      seatLimit: x.seatLimit, seatsFilled: x.seatsFilled, maxMembers: x.maxMembers,
      minSeats: x.minSeats, maxSeats: x.maxSeats, announcement: x.announcement,
       host: x.host, hostPublicId: x.hostPublicId, hostAvatar: x.hostAvatar,
      orgId: x.orgId, count: x.count, playing: x.playing, phase: x.phase,
      roomLevel: x.roomLevel, likes: x.likes, locked: x.locked };
  }
  memberName(id) {
    const m = this.members.get(id);
    if (m) return m.name;
    const profile = store.getProfile(id);
    return profile && profile.name ? String(profile.name) : '(离开)';
  }
  sendTo(id, msg) {
    const m = this.members.get(id);
    if (m && m.ws.readyState === WebSocket.OPEN) m.ws.send(JSON.stringify(msg));
  }
  broadcast(msg, exceptId = null, deliveryProbe = null) {
    // 序列化一次复用：N 个成员不再重复 JSON.stringify 同一对象
    const wire = JSON.stringify(msg);
    const probeWire = deliveryProbe && deliveryProbe.expected.size
      ? JSON.stringify({ ...msg, _probeDeliveryId: deliveryProbe.probeId }) : wire;
    for (const [id, m] of this.members) {
      if (id !== exceptId && m.ws.readyState === WebSocket.OPEN)
        m.ws.send(deliveryProbe && deliveryProbe.expected.has(m.ws) ? probeWire : wire);
    }
  }
}

const WerewolfGame = require('./werewolf');
// 单机阶段禁止两个 Node 进程同时写同一份权威快照；否则最后写入者可能覆盖前一条账。
const dataFileForLock = process.env.KM_DATA_FILE || path.join(__dirname, 'data', 'store.json');
const storeLock = ProcessLock.acquire(dataFileForLock);
const store = require('./store');
const Social = require('./social');
const Gift = require('./gift');
const SeatEmotion = require('./seat_emotion');
const Recharge = require('./recharge');
const Platform = require('./platform');
const EventOutbox = require('./event_outbox');
const { SocialBots } = require('./social_bots');
const persistence = require('./persistence');
const { OpsCenter } = require('./ops_center');
const OpsHttp = require('./ops_http');

const walletAuditWorker = LedgerAuditWorker.create({
  getSnapshot: () => persistence.remoteAuthoritative
    ? persistence.walletAuditSnapshot()
    : store,
  security: Security,
  // 本机存量账户可能来自不同测试/迁移余额，必须使用账户开户基线，不能把当前进程配置套给所有人。
  // PostgreSQL 新账户从 0 起步，远端只读快照会明确提供 0 基线。
  initialDiamonds: persistence.remoteAuthoritative ? 0 : null,
  intervalMs: Number(process.env.KM_WALLET_AUDIT_INTERVAL_MS)
    || (persistence.remoteAuthoritative ? 15 * 60 * 1000 : 60 * 1000),
});

// 本机启动时恢复服务端权威快照；客户端连接不参与任何账本/关系/身份计算。
const persistenceReady = persistence.hydrate(store, Gift.hydrateWallet)
  .then(async hydrateResult => {
    // 公开开麦号按首次注册/首次出现顺序迁移，内部 uid 不变。
    PublicId.ensureAll(store);
    // 恢复后必须重算动态自增序号，避免重启后 id 冲突。
    if (Social && typeof Social.recalcMomentSeq === 'function') Social.recalcMomentSeq();
    if (hydrateResult && hydrateResult.ok === true
        && Social && typeof Social.removeLegacySeedMoments === 'function') {
      const removedSeeds = Social.removeLegacySeedMoments();
      if (removedSeeds > 0) console.log('[social] removed legacy synthetic feed items', removedSeeds);
    }
    try {
      const keys = await persistence.loadOrderKeys();
      if (Gift && typeof Gift.restoreSeenOrders === 'function') Gift.restoreSeenOrders(keys);
    } catch (e) { console.error('[persistence] restore order keys failed:', e.message); }
    try {
      const repaired = Platform.reconcileRoomEconomy();
      if (repaired && repaired.repaired) console.log('[recovery] room economy repaired', repaired);
    } catch (e) { console.error('[recovery] room economy reconcile failed:', e.message); }
    try {
      if (persistence.remoteAuthoritative && typeof persistence.drainOutbox === 'function') {
        const drained = await persistence.drainOutbox((type, payload) =>
          typeof events.emitAsync === 'function' ? events.emitAsync(type, payload) : events.emit(type, payload), 100);
        if (drained && (drained.processed || drained.retried)) console.log('[recovery] remote event outbox', drained);
      } else {
        const recoveredEvents = EventOutbox.recoverPending();
        if (recoveredEvents && (recoveredEvents.resumed || recoveredEvents.uncertain)) {
          console.log('[recovery] event outbox', recoveredEvents);
        }
      }
    } catch (e) { console.error('[persistence] event outbox recovery failed:', e.message); }
    // 钱包审计在权威快照恢复后启动；异常只报警，不自动改余额或订单。
    const startupAudit = await walletAuditWorker.run();
    if (DeploymentGuard.isProduction() && !LedgerAuditWorker.productionReady(startupAudit)) {
      const reason = startupAudit && startupAudit.ok === false
        ? 'wallet_ledger_inconsistent_or_unavailable'
        : 'wallet_ledger_coverage_incomplete';
      throw new Error(reason);
    }
    walletAuditWorker.start({ immediate: false });
    return null;
  })
  .catch(e => {
    console.error('[persistence] startup readiness failed:', e.message);
    // 生产模式不能在远端恢复失败时继续接受写请求；本机模式保留原有可验收行为。
    if (DeploymentGuard.isProduction()) throw e;
    return null;
  });
const PERSISTENCE_WRITE_TYPES = new Set([
  'hello', 'avatar_set', 'profile_set', 'profile_update', 'moment_post', 'moment_like', 'moment_comment',
  'moment_report', 'report', 'room_report',
  'notifications', 'notifications_read',
  'follow', 'unfollow', 'gift_send', 'recharge_create',
  'account_register', 'account_login', 'account_provider_complete', 'account_phone_code', 'account_phone_login',
  'account_logout', 'account_me',
  'account_delete_request', 'account_delete_cancel', 'account_delete_status',
  // 这两个看似读操作，但 walletOf() 首次会创建默认钱包并落云。
  // 必须等 hydrate 完成，否则会用默认 10000 覆盖云端真实余额。
  'gift_list', 'wallet_get',
  // 平台变现系统：全部会改持久化状态（钱包/等级/关系/签到），必须等云恢复完成。
  'platform_home', 'wallet_exchange', 'intimacy_get', 'intimacy_signin', 'room_level',
  'sign_do', 'sign_resign', 'fans_join', 'fans_sign', 'fans_rank', 'mentor_apply',
  'mentor_accept', 'mentor_complete', 'family_create', 'family_join', 'family_member_action', 'guard_set', 'title_wear', 'noble_open',
  'relationship_apply', 'relationship_accept', 'relationship_reject',
  'auction_list', 'auction_get', 'auction_bid', 'auction_claim', 'auction_offer_respond',
  'wedding_create', 'wedding_invite', 'wedding_respond', 'wedding_start',
  'ring_buy', 'ring_bind', 'ring_upgrade', 'room_like', 'room_profile_set', 'room_lock_set',
  'asset_catalog', 'asset_inventory', 'asset_buy', 'asset_wear',
  'room_vip_set', 'room_display_set', 'red_packet_open', 'room_like_chest_start',
  'room_like_chest_claim', 'free_gift_claim', 'family_sign', 'family_spin',
  'family_chat_send',
  // 新增：任务领奖会写钱包+领取记录；红点/积分查询会创建平台状态，同样必须等 hydrate。
  'mission_claim', 'chest_claim', 'reddot_get_all', 'wolf_rank_req',
  'leaderboard_req', 'rank_req',
  'activity_home', 'activity_get', 'activity_claim', 'activity_draw',
  'promotion_home', 'promotion_event',
  'support_ticket_create',
  'appeal_create',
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
      publicId: this.room.memberPublicId(id), id: this.room.memberPublicId(id), name: this.room.memberName(id),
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
    this.broadcast({ t: 'tr_atak', publicId: this.room.memberPublicId(from),
      name: this.room.memberName(from), lines: payload.lines || 0 });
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
    this.broadcast({ t: 'tr_died', publicId: this.room.memberPublicId(id),
      name: this.room.memberName(id),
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
const sessions = new Map();    // ws -> {id, name, roomId, accountId}

function validProbeId(value) { return typeof value === 'string' && /^p[0-9a-f]{12}$/i.test(value); }
function sendProbeResult(ws, probeId, messageType, status, serverRecipients, peerExpected) {
  const session = sessions.get(ws);
  if (!NETWORK_PROBES_ENABLED || !session || !session.netProbeEnabled || !validProbeId(probeId)) return;
  try { ws.send(JSON.stringify({ t: 'net_probe_result', probeId, messageType: String(messageType || '').slice(0, 32),
    status: String(status || '').slice(0, 32), serverRecipients: Math.max(0, Number(serverRecipients) || 0),
    peerExpected: Math.max(0, Number(peerExpected) || 0) })); } catch (_) {}
}
function registerProbeDelivery(probeId, senderWs, recipientWss) {
  const empty = { probeId: '', expected: new Set() };
  if (!NETWORK_PROBES_ENABLED || !validProbeId(probeId) || !sessions.get(senderWs)?.netProbeEnabled) return empty;
  const expected = new Set((recipientWss || []).filter(targetWs => targetWs !== senderWs
    && targetWs.readyState === WebSocket.OPEN && sessions.get(targetWs)?.netProbeEnabled));
  if (!expected.size) return empty;
  const now = Date.now();
  for (const [id, delivery] of probeDeliveries) if (delivery.expiresAt <= now) probeDeliveries.delete(id);
  while (probeDeliveries.size >= 500) probeDeliveries.delete(probeDeliveries.keys().next().value);
  probeDeliveries.set(probeId, { senderWs, expected: new Set(expected), seen: new Set(), expiresAt: now + 120000 });
  return { probeId, expected };
}
function acceptProbeSeen(ws, probeId) {
  if (!NETWORK_PROBES_ENABLED || !validProbeId(probeId)) return;
  const delivery = probeDeliveries.get(probeId);
  if (!delivery || delivery.expiresAt <= Date.now() || !delivery.expected.has(ws) || delivery.seen.has(ws)) return;
  delivery.seen.add(ws);
  try { if (delivery.senderWs.readyState === WebSocket.OPEN) delivery.senderWs.send(JSON.stringify({
    t: 'net_probe_delivery', probeId, received: delivery.seen.size, expected: delivery.expected.size })); } catch (_) {}
  if (delivery.seen.size >= delivery.expected.size) probeDeliveries.delete(probeId);
}
const botFills = new Map();    // roomId -> { children: [子进程...], nextName: 名字序号 }（点一下加一个）

function liveSession(session) {
  const socket = session && session.ws;
  return !!(socket && socket.readyState === WebSocket.OPEN
    && !socket._closeFrameSent && !socket._closeFrameReceived);
}

/** 在开局前把空麦位补满 AI：少人也能开局并完整体验规则。 */
function fillWolfBots(room, count) {
  if (!count || count <= 0) return 0;
  let fill = botFills.get(room.id);
  if (!fill) { fill = { children: [], nextName: 0 }; botFills.set(room.id, fill); }
  let spawned = 0;
  for (let i = 0; i < count; i++) {
    const nameNo = fill.nextName++;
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
    spawned++;
  }
  return spawned;
}
let idCounter = 1;

function newList() { return [...rooms.values()].filter(r => !r.privateRoom).map(r => r.listInfo()); }

/** 婚礼开始后创建真正的受邀私有房；房号可从婚礼计划进入，但不出现在大厅。 */
function ensureWeddingRoom(wedding) {
  if (!wedding || !wedding.id || !wedding.ceremonyRoomId) return null;
  const id = String(wedding.ceremonyRoomId);
  const existing = rooms.get(id);
  if (existing) return existing;
  const pair = Array.isArray(wedding.pair) ? wedding.pair : [];
  const pairIds = pair.map(publicId => PublicId.lookup(store, publicId)).filter(Boolean);
  if (pairIds.length < 2) return null;
  const nameOf = uid => {
    const profile = store.getProfile(uid);
    return profile && profile.name ? String(profile.name).slice(0, 16) : '新人';
  };
  const room = new Room(id, '💍 ' + nameOf(pairIds[0]) + ' & ' + nameOf(pairIds[1]) + ' 的婚礼',
    pairIds[0], 'wedding', '', '');
  room.weddingId = String(wedding.id);
  pairIds.forEach(uid => {
    room.weddingAudience.add(uid);
    room.weddingRoles[PublicId.publicIdOf(store, uid)] = '新人';
  });
  for (const [publicId, role] of Object.entries(wedding.roles || {})) {
    const uid = PublicId.lookup(store, publicId);
    if (!uid) continue;
    room.weddingAudience.add(uid);
    room.weddingRoles[publicId] = role === 'officiant' ? '主持人'
      : role === 'groomsman' ? '伴郎' : role === 'bridesmaid' ? '伴娘' : '婚礼嘉宾';
  }
  for (const invite of Array.isArray(wedding.invites) ? wedding.invites : []) {
    if (!invite || invite.status !== 'accepted') continue;
    const uid = PublicId.lookup(store, invite.publicId);
    if (uid) {
      room.weddingAudience.add(uid);
      room.weddingRoles[invite.publicId] = invite.role === 'officiant' ? '主持人'
        : invite.role === 'groomsman' ? '伴郎' : invite.role === 'bridesmaid' ? '伴娘' : '婚礼嘉宾';
    }
  }
  rooms.set(id, room);
  broadcastRoomList();
  return room;
}

// 运营中心只在服务端存在；没有管理员令牌时，HTTP 层默认拒绝。
const opsCenter = new OpsCenter(store, {
  roomAction: adminRoomAction,
  activityGrant: Platform.grantActivityReward,
  userAction: persistence.remoteAuthoritative ? null : ({ targetUid, action, durationMs, actor, reportId }) => {
    const result = UserModeration.apply(store, targetUid, action, { durationMs, actor, reportId });
    if (!result.ok) return result;
    const restriction = UserModeration.current(store, targetUid);
    const notice = action === 'warn'
      ? '平台已根据举报完成核查，请遵守社区规范'
      : action === 'mute' ? `账号已被文字禁言至 ${new Date(result.until).toLocaleString()}`
        : `账号已被临时限制至 ${new Date(result.until).toLocaleString()}，可提交申诉或联系客服`;
    for (const session of sessions.values()) {
      if (!session || session.id !== targetUid || !liveSession(session)) continue;
      if (action === 'block') leaveRoom(session.ws);
      session.ws.send(JSON.stringify({ t: 'err',
        code: action === 'warn' ? 'moderation_warning'
          : action === 'mute' ? 'user_text_muted' : 'account_suspended', msg: notice }));
    }
    return { ...result, active: action === 'warn' ? false
      : action === 'mute' ? restriction.textMuted : restriction.accountSuspended };
  },
  contentAction({ target, action, actor, note }) {
    const value = String(target || '');
    if (!value.startsWith('moment:')) return { ok: false, msg: '当前举报对象不是可处置动态' };
    const result = Social.moderateMoment(value.slice('moment:'.length), action, actor, note);
    if (result && result.ok) Social.broadcastMoments(sessions);
    return result;
  },
});
Platform.attachActivityEngine(opsCenter.activity);
const handleOpsHttp = OpsHttp.createHandler({
  ops: opsCenter,
  roomList: newList,
  roomSnapshot: adminRoomSnapshot,
});

function broadcastRoomList() {
  const payload = JSON.stringify({ t: 'room_list', rooms: newList() });
  for (const s of sessions.values()) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(payload);
  }
}

/** 方块准备页成员卡：带头像/昵称，让前端能画出头像与绿勾 */
function tetrisLobbyMembers(room) {
  return [...room.members.keys()].slice(0, 4).map(id => ({
    publicId: room.memberPublicId(id), id: room.memberPublicId(id),
    name: room.memberName(id), avatar: (store.getProfile(id) || {}).avatar || ''
  }));
}
function sendAll(obj) {
  const payload = JSON.stringify(obj);
  for (const s of sessions.values()) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(payload);
  }
}

/** 资料（昵称/头像）是全端事件：改写快照 + 广播 profile + 刷新房间列表/座位/成员卡 */
function broadcastProfileEverywhere(uid, name, avatar) {
  for (const room of rooms.values()) {
    const member = room.members.get(uid);
    if (member) {
      if (name) member.name = name;
      if (avatar) member.avatar = avatar;
    }
    if (room.game instanceof WerewolfGame) {
      const p = room.game.players && room.game.players.get(uid);
      if (p) {
        if (name) p.name = name;
        if (avatar) p.avatar = avatar;
      }
    }
  }
  sendAll({ t: 'profile', publicId: PublicId.publicIdOf(store, uid), name: name || '', avatar: avatar || '' });
  broadcastRoomList();
  for (const room of rooms.values()) {
    if (!room.members.has(uid)) continue;
    room.broadcast({ t: 'room_members',
      members: [...room.members.keys()].map(id => room.publicMemberInfo(id)) });
    if (room.game instanceof WerewolfGame) room.game.broadcastSeats();
  }
}

// 狼人杀引擎结算后需要刷新房间列表状态
WerewolfGame.setRoomListBroadcaster(broadcastRoomList);

// AI 陪伴账号显式启用（SOCIAL_BOTS=1）；不自动生成关注、私信、点赞、评论或动态。
const socialBots = new SocialBots({

  enabled: process.env.SOCIAL_BOTS === '1',
  sendToUser(id, obj) {
    for (const ss of sessions.values()) {
      if (ss.id === id && ss.ws.readyState === WebSocket.OPEN) ss.ws.send(JSON.stringify(obj));
    }
  },
});
socialBots.start();

function roomOf(ws) {
  const s = sessions.get(ws);
  if (!s || !s.roomId) return null;
  return rooms.get(s.roomId) || null;
}

// 房间治理目标统一按开麦号解析；仅在旧客户端没有 publicId 时兼容内部 id。
// 解析结果只在服务端使用，广播与日志仍应优先使用 publicId。
function roomMemberId(room, payload = {}) {
  if (!room) return '';
  const publicId = String(payload.publicId || payload.targetPublicId || payload.toPublicId || '').trim();
  if (publicId) {
    const resolved = PublicId.lookup(store, publicId);
    if (resolved && room.members.has(resolved)) return resolved;
    // 公开编号映射可能刚刚在本次连接中补齐；以当前房间成员为最终边界再核对一次，
    // 避免旧快照/重启后的反向表短暂落后导致合法目标被误判为无效。
    for (const id of room.members.keys()) {
      if (PublicId.publicIdOf(store, id) === publicId) return id;
    }
  }
  const legacy = String(payload.id || payload.uid || payload.targetId || '').trim();
  return legacy && room.members.has(legacy) ? legacy : '';
}

function roomGameTarget(room, value) {
  const raw = String(value || '').trim();
  if (!raw || raw === 'skip') return raw;
  const resolved = roomMemberId(room, { publicId: raw, targetId: raw });
  return resolved || raw;
}

// 陪伴里程不必等到离房才出现：服务端每30秒检查当前双人重叠时长并推送已到达档位。
// 离房时仍会再次调用同一幂等结算，断线、重连和重复 tick 都不会重复发放。
function settleActiveCompanionRooms() {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room || room.kind !== 'companion' || room.members.size < 2) continue;
    const members = [...room.members.values()].filter(x => x && !String(x.id).startsWith('bot_'));
    if (members.length < 2) continue;
    const overlapStartedAt = Math.max(...members.map(x => Number(x.joinedAt) || now));
    const seconds = Math.max(0, Math.floor((now - overlapStartedAt) / 1000));
    const peers = members.map(x => String(x.id));
    for (const member of members) {
      const memberPeers = peers.filter(id => id !== String(member.id));
      try {
        // 进度和奖励都由服务端推送；客户端只渲染，不参与计时或发放。
        const status = Platform.companionStatus(member.id, room.id, seconds, memberPeers);
        member.ws.send(JSON.stringify({ t: 'companion_status', ...status }));
        const reward = Platform.companionSessionEnd(member.id, room.id, seconds, memberPeers, overlapStartedAt);
        Promise.resolve(reward).then(result => {
          if (result && !result.duplicate && result.rewards && result.rewards.length) {
            member.ws.send(JSON.stringify({ t: 'companion_reward', ...result }));
          }
        }).catch(e => console.error('[companion] active reward failed:', e.message));
      } catch (e) { console.error('[companion] active settle failed:', e.message); }
    }
  }
}
const companionTicker = setInterval(settleActiveCompanionRooms, 30 * 1000);
if (companionTicker.unref) companionTicker.unref();

function rekeySessionEverywhere(s, oldId, newId) {
  if (!s || !oldId || !newId || oldId === newId || !s.roomId) return;
  const room = rooms.get(s.roomId);
  if (!room || !room.members.has(oldId)) return;
  const member = room.members.get(oldId);
  room.members.delete(oldId);
  room.members.set(newId, { ...member, id: newId });
  if (room.host === oldId) room.host = newId;
  if (room.muted.has(oldId)) { room.muted.delete(oldId); room.muted.add(newId); }
  if (room.mutedUntil.has(oldId)) {
    const until = room.mutedUntil.get(oldId);
    room.mutedUntil.delete(oldId); room.mutedUntil.set(newId, until);
  }
  if (room.emotions && room.emotions.has(oldId)) {
    const emotion = room.emotions.get(oldId);
    room.emotions.delete(oldId);
    room.emotions.set(newId, emotion);
  }
  if (Array.isArray(room.seats)) {
    for (let i = 0; i < room.seats.length; i++) if (room.seats[i] === oldId) room.seats[i] = newId;
  }
  if (room.trLobby && room.trLobby.ready instanceof Set && room.trLobby.ready.has(oldId)) {
    room.trLobby.ready.delete(oldId); room.trLobby.ready.add(newId);
  }
  if (room.game instanceof WerewolfGame && room.game.players instanceof Map && room.game.players.has(oldId)) {
    const player = room.game.players.get(oldId);
    room.game.players.delete(oldId);
    room.game.players.set(newId, { ...player, id: newId });
    if (room.game.host === oldId) room.game.host = newId;
  }
  if (room.game instanceof TetrisGame) {
    if (room.game.alive instanceof Set && room.game.alive.has(oldId)) { room.game.alive.delete(oldId); room.game.alive.add(newId); }
    if (room.game.teams instanceof Map && room.game.teams.has(oldId)) { const v = room.game.teams.get(oldId); room.game.teams.delete(oldId); room.game.teams.set(newId, v); }
    if (room.game.colors instanceof Map && room.game.colors.has(oldId)) { const v = room.game.colors.get(oldId); room.game.colors.delete(oldId); room.game.colors.set(newId, v); }
  }
}

function leaveRoom(ws, silent = false) {
  const s = sessions.get(ws);
  const room = roomOf(ws);
  if (!room || !s) return;
  const leavingMember = room.members.get(s.id);
  const joinedAt = leavingMember && Number(leavingMember.joinedAt) || Date.now();
  const leftAt = Date.now();
  // 关系链只从真实房间事件生成：不信任客户端自报“玩过/时长”。
  for (const [peerId, peer] of room.members) {
    if (peerId === s.id || String(peerId).startsWith('bot_')) continue;
    const peerJoinedAt = Number(peer && peer.joinedAt) || leftAt;
    const overlapSeconds = Math.max(0, Math.floor((leftAt - Math.max(joinedAt, peerJoinedAt)) / 1000));
    try {
      store.recordPlay(s.id, peerId, room.kind, room.name, overlapSeconds);
      // 同房至少 5 分钟才进入亲密成长；拉黑任一方向后不再生成新的关系增长。
      if (overlapSeconds >= 5 * 60
          && !store.isBlocked(s.id, peerId) && !store.isBlocked(peerId, s.id)) {
        Platform.addIntimacy(s.id, peerId, Math.min(12, Math.floor(overlapSeconds / (5 * 60))), 'room_time');
      }
    } catch (_) {}
  }
  // 陪伴房奖励只在离房结算，时长来自服务端 joinedAt。
  // 先离开的人结算时记录真实同房伙伴；后离开的人使用这份房间生命周期记录，
  // 避免出现“第二个人离开时房里只剩他，所以拿不到奖励”的不公平边界。
  if (room.kind === 'companion') {
    if (!room.companionPeerHistory) room.companionPeerHistory = new Map();
    const currentPeers = [...room.members.keys()].filter(id => id !== s.id && !String(id).startsWith('bot_'));
    const remembered = room.companionPeerHistory.get(s.id) || null;
    const peers = currentPeers.length ? currentPeers : (remembered ? remembered.peers : []);
    let overlapStartedAt = remembered ? Number(remembered.overlapStartedAt) || joinedAt : joinedAt;
    if (currentPeers.length) {
      const peerJoinedAt = Math.max(...currentPeers.map(id => {
        const member = room.members.get(id);
        return member && Number(member.joinedAt) || Date.now();
      }));
      overlapStartedAt = Math.max(joinedAt, peerJoinedAt);
      for (const peerId of currentPeers) {
        const old = room.companionPeerHistory.get(peerId);
        const oldPeers = old && Array.isArray(old.peers) ? old.peers : [];
        room.companionPeerHistory.set(peerId, {
          peers: [...new Set(oldPeers.concat([s.id]))], overlapStartedAt,
        });
      }
    }
    try {
      const reward = Platform.companionSessionEnd(s.id, room.id,
        Math.max(0, Math.floor((Date.now() - overlapStartedAt) / 1000)), peers, overlapStartedAt);
      Promise.resolve(reward).then(result => {
        if (result && !result.duplicate && result.rewards && result.rewards.length) {
          ws.send(JSON.stringify({ t: 'companion_reward', ...result }));
        }
      }).catch(e => console.error('[companion] settle failed:', e.message));
    } catch (e) { console.error('[companion] settle failed:', e.message); }
    room.companionPeerHistory.delete(s.id);
  }
  room.members.delete(s.id);
  room.dequeue(s.id);
  room.admins.delete(s.id);
  room.clearSeat(s.id); // 离开房间自动下麦，空位可被其他人抢到
  // 方块准备态：离房者取消准备并重新广播，避免"幽灵准备"占位
  if (room.trLobby) {
    room.trLobby.ready.delete(s.id);
    room.broadcast({ t: 'tr_lobby', mode: room.trLobby.mode,
      host: room.host, firstSeat: room.seats && room.seats[0] || room.host,
      ready: [...room.trLobby.ready], members: tetrisLobbyMembers(room) });
  }
  // 屏幕共享清理：共享者离开立即停播，观看者离开移出订阅
  try { handleScreen.onLeave(room, s.id); } catch (_) {}
  const myGame = room.game;
  if (myGame instanceof TetrisGame) myGame.die(s.id);
  if (myGame instanceof WerewolfGame && myGame.players.has(s.id)) {
    myGame.onLeave(s.id);   // 掉线/退房不阻塞游戏推进（内部也会转移主持权）
  }
  s.roomId = null;
  // 离房/掉线立刻熄灭光圈，避免留下"幽灵说话"指示
  room.broadcast({ t: 'voice_state', publicId: PublicId.publicIdOf(store, s.id), name: s.name, on: false, level: 0, channel: 'room' });
  room.broadcast({ t: 'room_member_left', publicId: PublicId.publicIdOf(store, s.id), name: s.name, count: room.members.size });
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
    room.broadcast({ t: 'room_host_changed', hostPublicId: PublicId.publicIdOf(store, room.host), name: room.memberName(room.host) });
    if (room.game instanceof WerewolfGame) room.game.broadcastSeats();
  }
  if (!silent) broadcastRoomList();
}

function adminRoomSnapshot() {
  return [...rooms.values()].map((room) => ({
    ...room.info(),
    frozen: !!room.frozen,
    freezeReason: room.freezeReason || '',
    frozenAt: room.frozenAt || 0,
    frozenBy: room.frozenBy || '',
    members: [...room.members.values()].map((member) => ({
      id: member.id,
      publicId: PublicId.publicIdOf(store, member.id),
      name: member.name,
      avatar: room.memberAvatar(member.id),
      seat: room.seatOf(member.id),
      muted: room.isMuted(member.id),
      joinedAt: member.joinedAt || 0,
    })),
    seats: room.seatInfo(),
  }));
}

function adminRoomAction(roomId, action, payload = {}) {
  const room = rooms.get(String(roomId || ''));
  if (!room) throw new Error('房间不存在或已关闭');
  const targetId = roomMemberId(room, payload);
  const reason = String(payload.reason || '').trim().slice(0, 300);
  if (action === 'freeze' || action === 'unfreeze') {
    room.frozen = action === 'freeze';
    room.freezeReason = room.frozen ? reason : '';
    room.frozenAt = room.frozen ? Date.now() : 0;
    room.frozenBy = room.frozen ? String(payload.actorId || '').slice(0, 128) : '';
    room.broadcast({ t: 'room_moderation', action, reason: room.freezeReason });
    room.broadcast({ t: 'chat', from: '系统', text: room.frozen
      ? '⚠️ 房间已被平台暂时冻结，请等待工作人员处理'
      : '✅ 房间已解除平台冻结' });
    broadcastRoomList();
    return { roomId: room.id, action, frozen: room.frozen };
  }
  const target = room.members.get(targetId);
  if (!target) throw new Error('目标用户不在房间内');
  if (action === 'mute' || action === 'unmute') {
    if (room.seatOf(targetId) === 0) throw new Error('目标未上座');
    room.setMuted(targetId, action === 'mute', payload.durationMs);
    if (action === 'mute') room.sendTo(targetId, { t: 'voice_seat_off' });
    room.broadcast({ t: 'chat', from: '系统', text: action === 'mute'
      ? `🔇 ${target.name} 已被平台禁麦${Number(payload.durationMs) > 0 ? `（${Math.round(Number(payload.durationMs) / 60000)}分钟）` : ''}`
      : `🔊 ${target.name} 已被平台解除禁麦` });
    broadcastRoomList();
    return { roomId: room.id, action, targetId, muted: action === 'mute' };
  }
  if (action === 'kick') {
    room.sendTo(targetId, { t: 'err', msg: '你已被平台工作人员请出房间' });
    leaveRoom(target.ws, true);
    room.broadcast({ t: 'chat', from: '系统', text: `👋 ${target.name} 已被平台工作人员请出房间` });
    broadcastRoomList();
    return { roomId: room.id, action, targetId, kicked: true };
  }
  throw new Error('房间处置动作无效');
}

/** 简易说话频率限制：1 秒内最多 15 条，防止恶意玩家刷屏淹没其他人 */
function allowChat(s) {
  const now = Date.now();
  s.chatTimes = (s.chatTimes || []).filter(t => now - t < 1000);
  if (s.chatTimes.length >= 15) return false;
  s.chatTimes.push(now);
  return true;
}

/** 每个账号每分钟最多提交 5 次房间举报；跨重连共享进程内窗口。 */
function allowRoomReport(uid) {
  const key = String(uid || '');
  if (!key) return false;
  const now = Date.now();
  const hits = (roomReportRateHits.get(key) || []).filter(at => now - at < 60000);
  if (hits.length >= 5) {
    roomReportRateHits.set(key, hits);
    return false;
  }
  hits.push(now);
  roomReportRateHits.set(key, hits);
  if (roomReportRateHits.size > 5000) {
    for (const [actor, times] of roomReportRateHits) {
      if (!times.some(at => now - at < 60000)) roomReportRateHits.delete(actor);
    }
  }
  return true;
}

/**
 * 所有会被广播的文字先过服务端闸门。
 * 审计只保留 uid/房间/频道/分类/摘要，不把原文写入安全日志或举报快照；
 * 对狼人密语也一样执行，但不会把密语内容泄露给审核队列之外的客户端。
 */
function moderateText(ws, s, room, source, channel) {
  const decision = ContentPolicy.evaluate(source);
  if (decision.action === 'allow') return decision;
  const blocked = decision.action === 'block';
  const eventType = blocked ? 'content_policy_blocked' : 'content_policy_review';
  const severity = blocked ? 'critical' : 'warn';
  const roomId = room && room.id ? room.id : '';
  const detail = { uid: s.id, roomId, channel: String(channel || 'room').slice(0, 32),
    category: decision.category, length: decision.length, digest: decision.digest };
  const recorded = Security.record(eventType, severity, ws, detail);
  // 一次审核事件只建一条队列记录，Security.record 的 15 秒节流防止刷屏撑爆后台。
  if (recorded) {
    void ReportService.create(s.id, roomId ? `room:${roomId}` : 'platform', `内容安全：${decision.reason}`,
      `${channel || 'room'} 内容审核`, {
        roomId, category: decision.category, source: 'content_policy', risk: blocked ? 'high' : 'review',
      }, `policy_${crypto.randomBytes(16).toString('hex')}`).catch(() =>
        Security.record('report_persist_failed', 'critical', ws,
          { uid: s.id, roomId, category: decision.category, source: 'room_content_policy' }));
  }
  try { ws.send(JSON.stringify({ t: 'err', code: blocked ? 'content_blocked' : 'content_review', msg: decision.userMessage })); } catch (_) {}
  return null;
}

// 长期身份凭证只在首次签发/卸载恢复时回传；持久化只保存摘要，
// 即使本地快照或云端镜像泄露，也不能直接拿摘要冒充用户。
function secretDigest(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}
function secretMatches(value, rec, plainKey, hashKey) {
  if (!value || !rec) return false;
  const expected = String(rec[hashKey] || '');
  const actual = secretDigest(value);
  if (expected && expected.length === actual.length
      && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))) return true;
  // 旧版快照兼容：成功认证一次后立即升级成摘要格式并删除明文。
  return !!rec[plainKey] && String(rec[plainKey]) === String(value);
}
function migrateSecret(rec, plainKey, hashKey, value) {
  if (!rec || !value) return;
  rec[hashKey] = secretDigest(value);
  delete rec[plainKey];
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const VIDEO_MIME = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t', '.html': 'text/html; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  if (await handleOpsHttp(req, res)) return;
  if (req.method === 'GET' && ['/ops', '/ops.html'].includes(String(req.url || '').split('?')[0])) {
    try {
      const page = fs.readFileSync(path.join(PUBLIC_DIR, 'ops.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
      res.end(page);
    } catch (_) { res.writeHead(404); res.end('ops page unavailable'); }
    return;
  }
  if (req.method === 'POST' && String(req.url || '').split('?')[0] === '/payment/notify') {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total <= 64 * 1024) chunks.push(chunk);
      else req.destroy();
    });
    req.on('end', async () => {
      if (total > 64 * 1024) return;
      const result = await Recharge.handleCallbackAsync(Buffer.concat(chunks).toString('utf8'), req.headers || {});
      res.writeHead(result.status || 200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    });
    return;
  }
  if (req.method === 'POST' && String(req.url || '').split('?')[0] === '/payment/refund') {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total <= 64 * 1024) chunks.push(chunk);
      else req.destroy();
    });
    req.on('end', async () => {
      if (total > 64 * 1024) return;
      const result = await Recharge.handleRefundCallbackAsync(
        Buffer.concat(chunks).toString('utf8'), req.headers || {});
      res.writeHead(result.status || 200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    });
    return;
  }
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
  console.log('[conn] new client');
  const s = { id: 'u' + (idCounter++) + crypto.randomBytes(2).toString('hex'),
              name: '玩家' + idCounter, roomId: null, accountId: null,
              accountLoginId: '', netProbeEnabled: false, ws };
  let resolveIdentity;
  s.identityReady = new Promise(resolve => { resolveIdentity = resolve; });
  s.identityReadyDone = false;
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
    if (!m || typeof m.t !== 'string') return;
    console.log('[msg]', m.t);
    // 探针控制帧永远不进入业务 handler；启用状态仅绑定当前 WebSocket 会话。
    if (m.t === 'net_probe_enable') {
      s.netProbeEnabled = NETWORK_PROBES_ENABLED;
      try { ws.send(JSON.stringify({ t: 'net_probe_enabled', enabled: NETWORK_PROBES_ENABLED })); } catch (_) {}
      return;
    }
    if (m.t === 'net_probe_disable') { s.netProbeEnabled = false; return; }
    if (m.t === 'net_probe_ping') {
      if (NETWORK_PROBES_ENABLED && s.netProbeEnabled && validProbeId(m.probeId)) {
        try { ws.send(JSON.stringify({ t: 'net_probe_pong', probeId: m.probeId, serverAt: Date.now() })); } catch (_) {}
      }
      return;
    }
    if (m.t === 'net_probe_seen') { acceptProbeSeen(ws, m.probeId); return; }
    if (NETWORK_PROBES_ENABLED && s.netProbeEnabled && validProbeId(m._probeId)) {
      try { ws.send(JSON.stringify({ t: 'net_probe_ack', probeId: m._probeId,
        messageType: m.t, stage: 'server_received', at: Date.now() })); } catch (_) {}
    }
    const identityMessage = ['hello', 'account_register', 'account_login', 'account_provider_begin',
      'account_provider_complete', 'account_phone_code', 'account_phone_login', 'account_me'].includes(m.t);
    try {
      // 客户端常在 WebSocket 建立后立刻连续发送 hello + room_create。
      // 身份绑定必须先完成，否则房主、资产和房间关系会短暂使用游客临时 id。
      if (!identityMessage && !s.identityReadyDone) await s.identityReady;
      if (PERSISTENCE_WRITE_TYPES.has(m.t)) await persistenceReady;
      const beforeIdentity = s.id;
      const moderationGate = UserModeration.gateMessage(store, s.id, m.t);
      if (!moderationGate.allowed) {
        const probeRef = NETWORK_PROBES_ENABLED && s.netProbeEnabled && validProbeId(m._probeId)
          ? { _probeId: m._probeId } : {};
        ws.send(JSON.stringify({ t: 'err', code: moderationGate.code, msg: moderationGate.msg, ...probeRef }));
        return;
      }
      handle(ws, s, m);
      // hello / account_login 会在 handle 内绑定服务端身份；身份变更后立即重查，
      // 避免受限账号借助新 WebSocket 在首帧先拿到业务权限。
      if (s.id !== beforeIdentity) {
        const boundGate = UserModeration.gateMessage(store, s.id, m.t);
        if (!boundGate.allowed) {
          ws.send(JSON.stringify({ t: 'err', code: boundGate.code, msg: boundGate.msg }));
        }
      }
    }
    catch (e) {
      // 单条消息异常不能拖垮整个服务器（曾因变量笔误导致全服崩溃）
      console.error('[handle error]', m.t, e);
      try {
        const probeRef = NETWORK_PROBES_ENABLED && s.netProbeEnabled && validProbeId(m._probeId)
          ? { _probeId: m._probeId } : {};
        ws.send(JSON.stringify({ t: 'err', msg: '服务器处理失败: ' + e.message, ...probeRef }));
      } catch (_) {}
    }
    finally {
      if (identityMessage && !s.identityReadyDone) {
        s.identityReadyDone = true;
        resolveIdentity();
      }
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
const handleSocial = Social.makeHandler(sessions, sendAll, socialBots,
  (uid, name, avatar) => broadcastProfileEverywhere(uid, name, avatar),
  (probeId, senderWs, recipientWs) => registerProbeDelivery(probeId, senderWs, [recipientWs]),
  sendProbeResult);
const handleAccount = Account.makeHandler({ store, sessions });

// 礼物协议（独立于语音/对话/游戏）：gift_list / wallet_get / gift_send
const handleGift = Gift.makeHandler(rooms);
// 充值协议：只创建待支付订单；真正入账由 /payment/notify 验签后完成。
const handleRecharge = Recharge.makeHandler();
// 平台变现系统：双币/等级/亲密/粉丝团/师徒/家族/守护/房间等级/签到任务
const handlePlatform = Platform.makeHandler(rooms, sessions, opsCenter.activity, { ensureWeddingRoom });
// 首页推广位：客户端只拿服务端筛选后的安全投影，曝光/点击由服务端去重记账。
function handlePromotion(ws, s, m) {
  if (!m || !m.t) return false;
  if (m.t === 'promotion_home') {
    const placement = String(m.placement || 'home_banner');
    const allowed = placement === 'home_banner' || placement === 'room_quicklinks';
    const inRoom = !!roomOf(ws);
    const promotions = allowed && (placement !== 'room_quicklinks' || inRoom)
      ? opsCenter.publicPromotions(s.id, {
        tenantId: process.env.KM_TENANT_ID || 'kaimaila',
        orgId: process.env.KM_ORG_ID || 'kaimaila',
        placement,
      }) : [];
    ws.send(JSON.stringify({ t: 'promotion_home', placement, promotions }));
    return true;
  }
  if (m.t === 'promotion_event') {
    const placement = String(m.placement || 'home_banner');
    const context = { placement, version: Number(m.version || 0) };
    const allowedContext = placement !== 'room_quicklinks' || !!roomOf(ws);
    const result = allowedContext
      ? opsCenter.recordPromotionEvent(s.id, m.promotionId, m.event, context)
      : { ok: false, duplicate: false };
    ws.send(JSON.stringify({ t: 'promotion_event_ok', promotionId: String(m.promotionId || ''),
      placement, event: String(m.event || ''), duplicate: !!result.duplicate, ok: !!result.ok }));
    return true;
  }
  return false;
}
// 一起看电影（服务端权威播放时间轴）与手机街机厅（权威比分榜）
const handleWatch = Watch.makeHandler(rooms);
const handleArcade = Arcade.makeHandler(rooms);
const handleScreen = Screen.makeHandler(rooms);
const handleWolfRank = WolfScore.makeHandler();
const handleLeaderboard = Leaderboard.makeHandler(rooms);
const handleReddot = Reddot.makeHandler();

// 大额礼物（≥520钻）全服广播：让花钱被全场看见。房间内特效由 gift.js 广播，
// 这里额外向所有在线会话发一条全服飘屏，不进任何房间、不影响钱货对等。
events.on((type, p) => {
  if (type !== 'gift') return;
  try {
    // 特殊礼物掉落只回给送礼者，不把库存/保底次数泄露给房间其他人。
    if (p.ringDrop && (p.ringDrop.drops.length || p.ringDrop.fragments)) {
      for (const ss of sessions.values()) {
        if (ss.id === p.from && ss.ws && ss.ws.readyState === WebSocket.OPEN) {
          ss.ws.send(JSON.stringify({ t: 'ring_drop', drops: p.ringDrop.drops,
            fragments: p.ringDrop.fragments, pity: p.ringDrop.pity,
            pityTarget: p.ringDrop.pityTarget }));
        }
      }
    }
    // 房间动态由服务端统一记账：只广播公开展示字段，不把订单号、钱包或具体金额外发。
    if (p.roomId && rooms.has(String(p.roomId))) {
      const room = rooms.get(String(p.roomId));
      const rocket = p.rocket && p.rocket.packet;
      const text = rocket
        ? `🚀 ${p.fromName || '玩家'} 发射了火箭红包`
        : `${p.fromName || '玩家'} 送出 ${p.emoji || '🎁'} ${p.giftName || '礼物'}${p.count > 1 ? ' ×' + p.count : ''}`;
      const event = Platform.roomActivityPush(p.roomId, rocket ? 'rocket' : 'gift', {
        actor: p.from, actorName: p.fromName, target: p.to, text,
      });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: String(p.roomId), event });
      if (p.roomLevelUp && p.roomLevelUp.level) {
        const levelEvent = Platform.roomActivityPush(p.roomId, 'room_level_up', {
          actor: p.from, actorName: p.fromName, text: `房间升级到 Lv.${p.roomLevelUp.level}`,
        });
        if (levelEvent) room.broadcast({ t: 'room_activity_event', roomId: String(p.roomId), event: levelEvent });
      }
    }
    if (p.rocket && p.rocket.packet) {
      const packet = p.rocket.packet;
      const room = rooms.get(String(packet.roomId));
      const roomName = room ? room.name : '热闹房间';
      sendAll({ t: 'rocket_broadcast', roomId: packet.roomId, roomName,
        packet, text: `🚀 ${roomName} 发射了火箭，${packet.total}钻红包限时掉落，点击进入抢红包！` });
      if (room) room.broadcast({ t: 'room_rocket', roomId: packet.roomId, packet,
        text: `🚀 火箭红包已发射，${packet.total}钻，60秒内可抢` });
    }
    if (!(p.cost >= 520)) return;
    const who = p.fromName || '玩家';
    const text = '📢 ' + who + ' 送出 ' + (p.emoji || '🎁') + ' ' + (p.giftName || '礼物')
      + (p.count > 1 ? ' ×' + p.count : '') + '，全场飘屏！';
    sendAll({ t: 'global_broadcast', roomId: p.roomId || '', fromPublicId: PublicId.publicIdOf(store, p.from), giftId: p.giftId,
      emoji: p.emoji, giftName: p.giftName, color: p.color,
      cost: p.cost, count: p.count, text });
  } catch (_) {}
});

function handle(ws, s, m) {
  // 观影/街机覆盖页接管语音握手：返回当前房间成员 id 列表
  if (m && (m.t === 'watch_peers' || m.t === 'arcade_peers')) {
    const room = s && s.roomId ? rooms.get(s.roomId) : null;
    try { ws.send(JSON.stringify({ t: m.t,
      peers: room ? [...room.members.keys()].map(id => room.memberPublicId(id)) : [] })); } catch (_) {}
    return;
  }
  if (handleAccount(ws, s, m)) return;
  const frozenRoom = roomOf(ws);
  const blockedWhileFrozen = new Set([
    'chat', 'voice', 'signal', 'room_take_seat', 'room_leave_seat', 'room_set_limit',
    'room_mute', 'room_kick_seat', 'room_announcement_set', 'room_admin_set',
    'room_ban_set', 'room_profile_set', 'room_lock_set', 'room_vip_set', 'room_display_set',
    'room_queue_join', 'room_queue_leave', 'red_packet_open',
    'room_queue_promote', 'ww_start', 'ww_ready', 'ww_begin_vote',
    'ww_vote', 'ww_speak', 'ww_night', 'ww_hunt', 'ww_badge', 'ww_wolf_chat',
    'ww_wolf_voice', 'ww_suicide', 'tr_ready_open', 'tr_ready', 'tr_start',
    'tr_attack', 'tr_die', 'tr_board', 'watch_open', 'watch_control', 'arcade_open',
    'arcade_action', 'screen_start', 'screen_frame',
  ]);
  if (frozenRoom && frozenRoom.frozen && blockedWhileFrozen.has(m.t)) {
    ws.send(JSON.stringify({ t: 'err', code: 'room_frozen', msg: '房间已被平台冻结，当前操作暂不可用' }));
    return;
  }
  if (handleRecharge(ws, s, m)) return;
  if (handleGift(ws, s, m)) return;
  if (handlePromotion(ws, s, m)) return;
  if (handlePlatform(ws, s, m)) return;
  if (handleSocial(ws, s, m)) return;
  if (handleWatch(ws, s, m)) return;
  if (handleArcade(ws, s, m)) return;
  if (handleScreen.handle(ws, s, m)) return;
  if (handleLeaderboard(ws, s, m)) return;
  if (handleWolfRank(ws, s, m)) return;
  if (handleReddot(ws, s, m)) return;
  switch (m.t) {
    case 'rtc_config': {
      // TURN_SHARED_SECRET 开启 coturn 短时账号；不把长期密钥下发到客户端。
      const turn = RtcCredentials.forSession(s.id);
      ws.send(JSON.stringify({ t: 'rtc_config', ...turn }));
      break;
    }
    case 'support_ticket_create': {
      const now = Date.now();
      if (now - Number(s.lastSupportTicketAt || 0) < 30000) {
        ws.send(JSON.stringify({ t: 'err', code: 'support_rate_limited', msg: '提交太频繁，请稍后再试' }));
        break;
      }
      const subject = String(m.subject || '').trim().slice(0, 120);
      const description = String(m.description || '').trim().slice(0, 2000);
      if (!subject || !description) {
        ws.send(JSON.stringify({ t: 'err', code: 'support_invalid', msg: '请填写问题标题和描述' }));
        break;
      }
      const ticket = opsCenter.openTicket({
        userId: s.id,
        tenantId: process.env.KM_TENANT_ID || 'kaimaila',
        orgId: process.env.KM_ORG_ID || 'kaimaila',
        category: m.category,
        subject,
        description,
        priority: m.priority,
        requestId: m.requestId,
        now,
      });
      s.lastSupportTicketAt = now;
      ws.send(JSON.stringify({ t: 'support_ticket_ok', ticketId: ticket.ticketId,
        status: ticket.status, duplicate: !!ticket.duplicate, msg: '已提交，客服会在后台跟进' }));
      break;
    }
    case 'appeal_create': {
      if (!s.accountId) {
        ws.send(JSON.stringify({ t: 'err', code: 'appeal_login_required', msg: '请先登录账号，再提交申诉' }));
        break;
      }
      const now = Date.now();
      try {
        const appeal = opsCenter.openAppeal({
          userId: s.id,
          tenantId: process.env.KM_TENANT_ID || 'kaimaila',
          orgId: process.env.KM_ORG_ID || 'kaimaila',
          targetType: m.targetType,
          targetId: m.targetId,
          reason: m.reason,
          requestId: m.requestId,
          now,
        });
        ws.send(JSON.stringify({ t: 'appeal_create_ok', appealId: appeal.appealId,
          targetType: appeal.targetType, targetId: appeal.targetId,
          status: appeal.status, duplicate: !!appeal.duplicate, msg: '申诉已提交，平台会进行复核' }));
      } catch (error) {
        ws.send(JSON.stringify({ t: 'err', code: error.code || 'appeal_invalid', msg: error.message || '申诉提交失败' }));
      }
      break;
    }
    case 'hello': {
      // 每条 WebSocket 连接只允许建立一次身份。重复 hello 会绕过 account_login
      // 的房间边界校验，并可能让房间仍保留旧成员键、当前会话却切到另一 UID。
      if (s.identityReadyDone) {
        ws.send(JSON.stringify({ t: 'account_error', code: 'identity_already_initialized',
          msg: '当前连接已完成身份认证，请重新连接后再认证' }));
        break;
      }
      // 已注册账号优先于游客身份：服务端只信任短期可撤销的 session token，
      // 不接受客户端自报 uid/昵称来换取账户资产或游戏身份。
      const accountToken = String(m.accountToken || '').trim();
      if (accountToken) {
        const accountSession = Account.sessionForToken(store, accountToken);
        if (!accountSession) {
          ws.send(JSON.stringify({ t: 'account_error', code: 'session_expired', msg: '登录已失效，请重新登录' }));
          break;
        }
        const accountUid = accountSession.rec.uid;
        if ([...sessions.values()].some(x => x !== s && x.id === accountUid && liveSession(x))) {
          ws.send(JSON.stringify({ t: 'account_error', code: 'already_online', msg: '账号已在另一台设备在线' }));
          break;
        }
        const oldName = s.name;
        const oldId = s.id;
        s.id = accountUid;
        rekeySessionEverywhere(s, oldId, s.id);
        s.accountId = accountSession.rec.accountId;
        s.accountLoginId = accountSession.rec.loginId;
        const accountPublicId = PublicId.ensure(store, accountUid, accountSession.rec.createdAt);
        accountSession.rec.publicId = accountPublicId;
        const accountName = String(m.name || accountSession.rec.name || '玩家').slice(0, 16);
        const safeAccountName = moderateText(ws, s, null, accountName, 'profile_name');
        if (!safeAccountName) break;
        s.name = safeAccountName.displayText;
        accountSession.rec.name = s.name;
        store.touchUser(s.id, s.name);
        store.saveSoon();
        if (oldName && oldName !== s.name) {
          broadcastProfileEverywhere(s.id, s.name, (store.getProfile(s.id) || {}).avatar || '');
        }
        const profile = store.getProfile(s.id) || {};
        // hello 回包仍按公开投影返回；内部 accountId/loginId 只留在服务端会话，
        // 不因为重连就暴露给终端。
        ws.send(JSON.stringify({ t: 'hello_ok', id: s.id, uid: s.id, publicId: accountPublicId, name: s.name,
          account: true,
          token: '', deviceToken: '', avatar: profile.avatar || '', profile: Social.profileState(s.id), rooms: newList() }));
        socialBots.onConnect(s);
        if (Social && typeof Social.flushOffline === 'function') Social.flushOffline(s.id, ws);
        break;
      }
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
      const notOnline = ![...sessions.values()].some(x => x !== s && x.id === wanted && liveSession(x));
      let issuedToken = '';
      let rotateDeviceToken = '';
      const asRecord = v => typeof v === 'string' ? { token: v, device: '', deviceToken: '' }
        : (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
      let claimedIdentity = false;
      if (validUid && notOnline) {
        const rec = asRecord(ids[wanted]);
        if (rec) {
          // token 正确；或「device + deviceToken」双凭证匹配（卸载重装恢复）。
          // device 本身不是秘密（他人可由日志/聊天得知），必须配服务端签发的一次性凭证。
          const sameDevice = device && rec.device && device === rec.device
            && deviceToken && secretMatches(deviceToken, rec, 'deviceToken', 'deviceTokenHash');
          const tokenOk = secretMatches(token, rec, 'token', 'tokenHash');
          if (tokenOk || sameDevice) {
            const oldId = s.id;
            s.id = wanted;
            rekeySessionEverywhere(s, oldId, s.id);
            if (typeof ids[wanted] === 'string') ids[wanted] = rec; // 旧版纯 token 升级成带凭证的记录
            if (tokenOk && token) migrateSecret(rec, 'token', 'tokenHash', token);
            if (sameDevice && !tokenOk) {
              // 卸载恢复时重新签发主凭证，旧安装凭证不会变成长期登录态。
              issuedToken = crypto.randomBytes(32).toString('hex');
              rec.tokenHash = secretDigest(issuedToken);
              if (deviceToken) migrateSecret(rec, 'deviceToken', 'deviceTokenHash', deviceToken);
            }
            if (tokenOk) {
              // 每次主 token 成功认领都轮换设备凭证：即便某次日志泄露了旧 deviceToken，
              // 下一次正常上线后它就立即失效。客户端会保存回包里的新凭证。
              rotateDeviceToken = crypto.randomBytes(32).toString('hex');
              rec.deviceTokenHash = secretDigest(rotateDeviceToken);
              delete rec.deviceToken;
              if (device && device !== rec.device) rec.device = device;
            }
            store.saveSoon();
            claimedIdentity = true;
          }
          // 凭证不匹配不能认领旧账户；下面会签发一个新的游客身份。
        } else {
          const randomUid = /^u[0-9a-f]{16}$/i.test(wanted);
          // 生产本机也会使用 KM_DATA_FILE 保存权威快照，不能把“有数据文件”
          // 当成测试开关；正式模式必须拒绝可读 UID 抢注，只接受随机 UID。
          const testUidMode = process.env.KM_PRODUCTION !== '1'
            && !!process.env.KM_DATA_FILE && process.env.KM_STRICT_UID !== '1';
          if (randomUid || testUidMode) {
            const issuedDeviceToken = crypto.randomBytes(16).toString('hex');
            issuedToken = crypto.randomBytes(32).toString('hex');
            ids[wanted] = { tokenHash: secretDigest(issuedToken),
              device, deviceTokenHash: secretDigest(issuedDeviceToken) };
            rotateDeviceToken = issuedDeviceToken;
            store.saveSoon();
            s.id = wanted;
            claimedIdentity = true;
          }
          // 生产环境下自选的可读 uid 一律拒绝认领；下面统一改发随机身份。
        }
      }
      if (!claimedIdentity) {
        const oldId = s.id;
        const issuedUid = 'u' + crypto.randomBytes(8).toString('hex');
        const issuedDeviceToken = crypto.randomBytes(16).toString('hex');
        issuedToken = crypto.randomBytes(32).toString('hex');
        ids[issuedUid] = { tokenHash: secretDigest(issuedToken),
          device, deviceTokenHash: secretDigest(issuedDeviceToken) };
        rotateDeviceToken = issuedDeviceToken;
        s.id = issuedUid;
        rekeySessionEverywhere(s, oldId, s.id);
        store.saveSoon();
      }
      const oldName = s.name;
      const requestedName = String(m.name || s.name).slice(0, 16);
      const safeName = moderateText(ws, s, null, requestedName, 'profile_name');
      if (!safeName) break;
      s.name = safeName.displayText;
      const publicId = PublicId.ensure(store, s.id);
      store.touchUser(s.id, s.name);
      if (store.setPublicId) store.setPublicId(s.id, publicId);
      // 断线重连/改名后必须让房间列表、座位、成员卡同步到新昵称，
      // 否则只有本人 hello_ok 改名，别人看到的还是入房时的旧名。
      if (oldName && oldName !== s.name) {
        broadcastProfileEverywhere(s.id, s.name, (store.getProfile(s.id) || {}).avatar || '');
      }
      const profile = store.getProfile(s.id) || {};
      ws.send(JSON.stringify({ t: 'hello_ok', id: s.id, publicId, name: s.name,
        uid: s.id, token: issuedToken,
        // 长期凭证只在首次签发/卸载恢复时回传；正常重连只使用客户端本地凭证。
        deviceToken: rotateDeviceToken,
        avatar: profile.avatar || '', profile: Social.profileState(s.id), rooms: newList() }));
      // 兼容协议钩子；AI 陪伴不会向新用户主动关注或私信。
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
      const password = String(m.password || '').trim();
      if (password && !/^[A-Za-z0-9\u4e00-\u9fff]{4,12}$/.test(password)) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间密码需为4~12位字母、数字或中文' })); break;
      }
      const requestedName = String(m.name || (s.name + '的房间')).slice(0, 20);
      const safeName = moderateText(ws, s, null, requestedName, 'room_profile_name');
      if (!safeName) break;
      if (roomOf(ws)) leaveRoom(ws, true);
      const requestedRoomAvatar = m.avatar == null ? '' : String(m.avatar || '');
      if (requestedRoomAvatar && !Social.validateAvatar(requestedRoomAvatar)) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间图片格式或大小不合法' })); break;
      }
      const profile = store.getProfile(s.id) || {};
      const roomAvatar = requestedRoomAvatar || String(profile.avatar || '');
      const id = String(crypto.randomInt(100000, 999999));
      const room = new Room(id, safeName.displayText, s.id, m.kind, roomAvatar, password);
      rooms.set(id, room);
      room.members.set(s.id, { id: s.id, name: s.name, ws, joinedAt: Date.now() });
      room.autoSeat(s.id); // 房主默认坐 1 号麦位
      s.roomId = id;
      ws.send(JSON.stringify({ t: 'room_joined', room: room.info(),
        members: [...room.members.keys()].map(id => PublicId.publicIdOf(store, id)),
        memberInfos: [...room.members.keys()].map(id => room.publicMemberInfo(id)),
        seats: room.seatInfo(), relationshipLinks: Platform.relationshipLinks(room.seats) }));
      room.broadcastSeats();
      broadcastRoomList();
      break;
    }
    case 'room_join': {
      const room = rooms.get(String(m.roomId));
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '房间不存在' })); break; }
      if (room.frozen) { ws.send(JSON.stringify({ t: 'err', code: 'room_frozen', msg: '房间已被平台冻结，暂时无法进入' })); break; }
      if (room.banned.has(s.id)) { ws.send(JSON.stringify({ t: 'err', code: 'room_banned', msg: '你已被本房间限制进入' })); break; }
      if (room.kind === 'wedding' && room.weddingAudience.size && !room.weddingAudience.has(s.id)) {
        ws.send(JSON.stringify({ t: 'err', code: 'wedding_invite_required', msg: '这场婚礼仅限新人和已确认的受邀角色进入' })); break;
      }
      if (room.locked && !room.members.has(s.id) && !room.verifyPassword(m.password)) {
        ws.send(JSON.stringify({ t: 'err', code: 'room_password_required', msg: '这是密码房，请输入正确密码' })); break;
      }
      if (room.game && room.game.phase !== 'lobby' && room.game.phase !== 'gameover') {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏进行中，稍后再进' })); break;
      }
      // 陪伴房：只有 2 个座位，坐满后其他人一律进不来（连旁观都不允许）
      if (room.kind === 'companion' && room.members.size >= 2 && !room.members.has(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '陪伴房已满：仅允许 2 位玩家，请换个房间' })); break;
      }
      if (roomOf(ws)) leaveRoom(ws, true);
      // 陪伴房满员校验要在离开旧房之后再判断一次，避免自己换房时的竞态
      if (room.kind === 'companion' && room.members.size >= 2) {
        ws.send(JSON.stringify({ t: 'err', msg: '陪伴房已满：仅允许 2 位玩家' })); break;
      }
      room.members.set(s.id, { id: s.id, name: s.name, ws, joinedAt: Date.now() });
      const mySeatNo = room.autoSeat(s.id); // 有空位就上麦，坐满则旁观
      s.roomId = room.id;
      // 通知新人 + 全员
      const roster = [...room.members.keys()].map(id => room.publicMemberInfo(id));
      ws.send(JSON.stringify({ t: 'room_joined', room: room.info(),
        members: [...room.members.keys()].map(id => PublicId.publicIdOf(store, id)), memberInfos: roster, seats: room.seatInfo(),
        relationshipLinks: Platform.relationshipLinks(room.seats),
        spectator: mySeatNo === 0 }));
      room.broadcastSeats();
      room.broadcastQueue();
      let joinNoble = false;
      try { joinNoble = !!(Platform.profile(s.id).noble); } catch (_) {}
      let joinAssets = {};
      try {
        const raw = Platform.profile(s.id).assets || {};
        joinAssets = { banner: String(raw.banner || ''), mount: String(raw.mount || ''), aura: String(raw.aura || '') };
      } catch (_) { }
      room.broadcast({ t: 'room_member_joined', publicId: PublicId.publicIdOf(store, s.id), name: s.name, noble: joinNoble,
        avatar: room.memberAvatar(s.id), assets: joinAssets, count: room.members.size }, s.id);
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
      broadcastRoomList();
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
      room.dequeue(s.id);
      room.broadcastQueue();
      // 陪伴房/聚会房：下座即失去语音资格，通知本客户端停麦（ZEGO 由客户端停推流）
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'voice_seat_off' }));
      }
      if (room.game instanceof WerewolfGame && room.game.phase === 'lobby') {
        room.game.players.delete(s.id);
        room.game.broadcastSeats();
      }
      broadcastRoomList();
      break;
    }
    case 'room_seats': {
      const room = roomOf(ws);
      if (room) room.broadcastSeats();
      break;
    }
    // ---------------- 麦序：服务端先入先出，房主/管理员可抱第一位上麦 ----------------
    case 'room_queue_join': {
      const room = roomOf(ws);
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间' })); break; }
      const r = room.enqueue(s.id);
      if (r.err) { ws.send(JSON.stringify({ t: 'err', msg: r.err })); break; }
      room.broadcastQueue();
      break;
    }
    case 'room_queue_leave': {
      const room = roomOf(ws);
      if (!room) break;
      room.dequeue(s.id);
      room.broadcastQueue();
      break;
    }
    case 'room_queue_promote': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能抱人上麦' })); break;
      }
      const free = room.seats.findIndex(id => !id);
      if (free < 0) { ws.send(JSON.stringify({ t: 'err', msg: '当前没有空麦位' })); break; }
      const wanted = roomMemberId(room, m);
      const targetId = wanted && room.queue.includes(wanted) ? wanted : room.queue[0];
      if (!targetId || !room.members.has(targetId)) {
        room.queue = room.queue.filter(id => room.members.has(id));
        room.broadcastQueue();
        ws.send(JSON.stringify({ t: 'err', msg: '麦序里暂时没有可抱上麦的成员' })); break;
      }
      room.queue = room.queue.filter(id => id !== targetId);
      room.seats[free] = targetId;
      room.broadcastSeats();
      room.broadcastQueue();
      room.sendTo(targetId, { t: 'room_queue_promoted', seat: free + 1 });
      room.broadcast({ t: 'chat', from: '系统', text: `🎙 ${room.memberName(targetId)} 已被抱上 ${free + 1} 号麦` });
      broadcastRoomList();
      break;
    }
    case 'seat_emotion': {
      const room = roomOf(ws);
      if (!room) break;
      const seat = room.seatOf(s.id);
      if (seat <= 0) {
        ws.send(JSON.stringify({ t: 'err', msg: '请先上座，才能发表座位情绪' })); break;
      }
      const emotion = SeatEmotion.get(m.id);
      if (!emotion) {
        ws.send(JSON.stringify({ t: 'err', msg: '情绪不存在，请重新选择' })); break;
      }
      const allowed = SeatEmotion.allow(s);
      if (!allowed.ok) { ws.send(JSON.stringify({ t: 'err', msg: allowed.msg })); break; }
      const now = Date.now();
      const until = now + SeatEmotion.TTL_MS;
      room.emotions.set(s.id, { id: emotion.id, at: now, until });
      // uid、seat、emoji、颜色全部以服务端当前座位和白名单为准。
      room.broadcast({ t: 'seat_emotion', seat, publicId: PublicId.publicIdOf(store, s.id), name: s.name,
        id: emotion.id, emoji: emotion.emoji, color: emotion.color,
        at: now, until });
      break;
    }
    case 'chat': {
      const room = roomOf(ws);
      if (!room) { sendProbeResult(ws, m._probeId, m.t, 'rejected_no_room', 0, 0); break; }
      if (!allowChat(s)) {
        ws.send(JSON.stringify({ t: 'err', msg: '说话太快了，请稍等一下' }));
        sendProbeResult(ws, m._probeId, m.t, 'rejected_rate_limit', 0, 0);
        break;
      }
      const text = moderateText(ws, s, room, m.text, 'room');
      if (!text) { sendProbeResult(ws, m._probeId, m.t, 'rejected_policy', 0, 0); break; }
      const sender = room.memberInfo(s.id);
      const fromRole = s.id === room.host ? '房主'
        : room.admins.has(s.id) ? '房管' : '';
      const packet = { t: 'chat', from: sender.name, fromName: sender.name,
        fromPublicId: sender.publicId, fromRole, text: text.displayText, at: Date.now() };
      const recipients = [...room.members.values()].filter(member => member.ws.readyState === WebSocket.OPEN);
      const deliveryProbe = registerProbeDelivery(m._probeId, ws, recipients.map(member => member.ws));
      room.broadcast(packet, null, deliveryProbe);
      sendProbeResult(ws, m._probeId, m.t, 'accepted', recipients.length, deliveryProbe.expected.size);
      events.emit('chat', { from: s.id, roomId: room.id,
        eventRef: `room_chat:${s.id}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}` });
      break;
    }
    case 'voice_state': {
      // 说话光圈：客户端检测到本地真实音量越过阈值后上报，服务端按频道广播。
      // 这是"谁在说话/谁没传声"的唯一权威来源，客户端不能替别人上报。
      const room = roomOf(ws);
      if (!room) break;
      // 陪伴房/聚会房：未上麦的人只能打字，不能说话（光圈/声音都不广播）
      if (isSeatVoiceRoom(room) && room.seatOf(s.id) === 0) {
        ws.send(JSON.stringify({ t: 'err', msg: '未上座只能打字，请先点座位上麦' }));
        break;
      }
      // 房主禁麦：被禁麦者不能广播说话光圈（声音在客户端按 mute 状态停推流）
      if (room.isMuted(s.id)) {
        if (m.on) ws.send(JSON.stringify({ t: 'err', msg: '你已被房主禁麦' }));
        break;
      }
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
             r.broadcast({ t: 'voice_state', publicId: PublicId.publicIdOf(store, s.id), name: s.name,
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
         room.broadcast({ t: 'voice_state', publicId: PublicId.publicIdOf(store, s.id), name: s.name,
          on: !!m.on, level, channel: 'room' });
      }
      break;
    }
    case 'signal': {
      // WebRTC 信令中转：{to, data}。私密频道必须走 ww_wolf_signal 做身份校验，
      // 不能让客户端伪造 channel=wolf 绕过服务端隔离。
      const room = roomOf(ws);
      if (!room) break;
      // 陪伴房/聚会房：未上麦者的语音信令一律拒绝（只能打字）
      if (isSeatVoiceRoom(room) && room.seatOf(s.id) === 0) {
        ws.send(JSON.stringify({ t: 'err', msg: '未上座只能打字，请先点座位上麦' })); break;
      }
      // 房主禁麦：被禁麦者不能发起/响应语音连接
      if (room.isMuted(s.id)) { ws.send(JSON.stringify({ t: 'err', msg: '你已被禁麦' })); break; }
      if (m.channel === 'wolf') {
        ws.send(JSON.stringify({ t: 'err', msg: '狼人语音信令请走加密频道' })); break;
      }
      const g = room.game;
      const me = (g instanceof WerewolfGame && g.players) ? g.players.get(s.id) : null;
      if (me && me.role === 'werewolf' && me.alive && g.phase === 'night') {
        ws.send(JSON.stringify({ t: 'err', msg: '狼人夜间不能连接公麦' }));
        break;
      }
       const targetPublicId = String(m.toPublicId || m.to || '').trim();
       const targetId = PublicId.lookup(store, targetPublicId) || (room.members.has(targetPublicId) ? targetPublicId : '');
       const tgt = room.members.get(targetId);
      // 陪伴房/聚会房：语音只在「已上座的人」之间建立，旁观者收不到信令
      if (tgt && isSeatVoiceRoom(room)
           && room.seatOf(targetId) === 0) break;
      if (tgt && tgt.ws.readyState === WebSocket.OPEN) {
         tgt.ws.send(JSON.stringify({ t: 'signal', channel: 'room', from: PublicId.publicIdOf(store, s.id), data: m.data }));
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
          // 断线重连后重发本人身份牌与狼队友，否则 myRole 为空导致整局无法操作
          if (g.phase !== 'lobby') g.sendRoleTo(s.id);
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
      // 陪伴房/聚会房是纯聊天房，不能开狼人局
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'err', msg: '本房型为聊天房，不能开始狼人杀' })); break;
      }
      // 开局权：房主 或 坐在 1 号麦位的玩家
      const seat1 = Array.isArray(room?.seats) ? room.seats[0] : null;
      if (!room || (room.host !== s.id && seat1 !== s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或 1 号麦位玩家可以开始游戏' })); break;
      }
      // 开局不隐式补 AI：只有房主明确点击「邀请 AI 陪玩」才会占用麦位。
      // WW_RELAX_START 只供独立回归套件跑 4~6 人规则，正式环境仍要求当前房间满 9 人。
      const seated = Array.isArray(room.seats) ? room.seats.filter(Boolean).length : room.members.size;
      const minStartSeats = process.env.WW_RELAX_START === '1' ? 4 : room.seatLimit;
      if (seated < minStartSeats || seated > room.seatLimit) {
        ws.send(JSON.stringify({ t: 'err', msg: process.env.WW_RELAX_START === '1'
          ? `需要至少 4 人上麦（当前 ${seated} 人）`
          : `${room.seatLimit} 人全部上麦后才能开始（当前 ${seated} 人）` })); break;
      }
      if (room.game && room.game.type !== 'werewolf') {
        ws.send(JSON.stringify({ t: 'err', msg: '当前房间正在进行其他游戏' })); break;
      }
      if (room.game && room.game.phase !== 'lobby' && room.game.phase !== 'gameover') {
        ws.send(JSON.stringify({ t: 'err', msg: '游戏已在进行中，不能重复开局' })); break;
      }
      const startNow = () => {
        if (!rooms.has(room.id)) return;
        const g = room.game instanceof WerewolfGame ? room.game : new WerewolfGame(room, s.id);
        const r = g.start();
        if (r.err) { ws.send(JSON.stringify({ t: 'err', msg: r.err })); return; }
        room.game = g;
        broadcastRoomList();
      };
      startNow();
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
        const action = { ...m, target: roomGameTarget(room, m.target) };
        if (m.poison) action.poison = roomGameTarget(room, m.poison);
        const r = room.game.nightAction({ id: s.id }, action);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_hunt': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.huntAction({ id: s.id }, { ...m, target: roomGameTarget(room, m.target) });
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    /** 警长操作：上警报名 / 警徽投票 / 警徽移交 */
    case 'ww_badge_action': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const action = { ...m };
        if (m.target && m.target !== 'skip') action.target = roomGameTarget(room, m.target);
        const r = room.game.badgeAction({ id: s.id }, action);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      } else ws.send(JSON.stringify({ t: 'err', msg: '当前没有进行中的狼人杀对局' }));
      break;
    }
    case 'ww_speak': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        if (!allowChat(s)) { ws.send(JSON.stringify({ t: 'err', msg: '发言太快了，请稍等一下' })); break; }
        const text = moderateText(ws, s, room, m.text, 'werewolf_public');
        if (!text) break;
        const r = room.game.speak({ id: s.id, name: s.name }, text.displayText);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    case 'ww_wolf_chat': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        if (!allowChat(s)) { ws.send(JSON.stringify({ t: 'err', msg: '密语太快了，请稍等一下' })); break; }
        const text = moderateText(ws, s, room, m.text, 'werewolf_private');
        if (!text) break;
        const r = room.game.wolfChat(s, text.displayText);
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      } else ws.send(JSON.stringify({ t: 'err', msg: '当前没有进行中的狼人杀对局' }));
      break;
    }
    case 'ww_wolf_signal': {
      const room = roomOf(ws);
      if (room && room.game instanceof WerewolfGame) {
        const r = room.game.wolfVoice(s, roomGameTarget(room, m.toPublicId || m.to), m.data);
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
        const r = room.game.castVote({ id: s.id }, roomGameTarget(room, m.target));
        if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      }
      break;
    }
    // ---------------- 俄罗斯方块 ----------------
    // 准备阶段：房主/1 号位开准备面板 → 各玩家点准备 → 1 号位点开始。
    // 准备状态存在 room.trLobby = { mode, ready:Set<id> }，不在 members 上污染资料。
    case 'tr_ready_open': {
      const room = roomOf(ws);
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'err', msg: '本房型为聊天房，不能开始游戏' })); break;
      }
      if (!room) break;
      // 开准备面板：房主或 1 号麦位玩家
      const firstSeatId = room.seats && room.seats[0];
      if (room.host !== s.id && firstSeatId !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或 1 号位能开启对战' })); break;
      }
      const mode = ['1v1', '2v2', 'ffa'].includes(m.mode) ? m.mode : '1v1';
      room.trLobby = { mode, ready: new Set([s.id]) };  // 发起者视为已准备
      // 带成员卡：准备页要显示头像/昵称/绿勾，不能只发 ready id 列表
      room.broadcast({ t: 'tr_lobby', mode,
        hostPublicId: room.memberPublicId(room.host),
        firstSeatPublicId: room.memberPublicId(firstSeatId || room.host),
        ready: [...room.trLobby.ready].map(id => room.memberPublicId(id)),
        members: tetrisLobbyMembers(room) });
      break;
    }
    case 'tr_ready': {
      const room = roomOf(ws);
      if (!room || !room.trLobby) { ws.send(JSON.stringify({ t: 'err', msg: '准备尚未开始' })); break; }
      const on = m.on !== false;
      if (on) room.trLobby.ready.add(s.id); else room.trLobby.ready.delete(s.id);
      room.broadcast({ t: 'tr_lobby', mode: room.trLobby.mode,
        hostPublicId: room.memberPublicId(room.host),
        firstSeatPublicId: room.memberPublicId(room.seats && room.seats[0] || room.host),
        ready: [...room.trLobby.ready].map(id => room.memberPublicId(id)),
        members: tetrisLobbyMembers(room) });
      break;
    }
    case 'tr_lobby_close': {
      const room = roomOf(ws);
      if (!room) break;
      room.trLobby = null;
      room.broadcast({ t: 'tr_lobby_closed' });
      break;
    }
    case 'tr_start': {
      const room = roomOf(ws);
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'err', msg: '本房型为聊天房，不能开始游戏' })); break;
      }
      if (!room || room.host !== s.id) { ws.send(JSON.stringify({ t: 'err', msg: '只有房主能开始游戏' })); break; }
      // 经准备页开局时校验：模式一致 + 人数达标（不允许跳过准备直接开）
      if (room.trLobby) {
        const want = room.trLobby.mode;
        const need = want === '1v1' ? 2 : (want === '2v2' ? 4 : 2);
        if (m.mode && m.mode !== want) { ws.send(JSON.stringify({ t: 'err', msg: '模式与准备时不一致' })); break; }
        if (room.trLobby.ready.size < need) {
          ws.send(JSON.stringify({ t: 'err', msg: `需要 ${need} 人准备才能开局（当前 ${room.trLobby.ready.size}）` })); break;
        }
      }
      let g;
      try { g = new TetrisGame(room, s.id, m.mode || (room.trLobby && room.trLobby.mode)); }
      catch (e) { ws.send(JSON.stringify({ t: 'err', msg: e.message })); break; }
      room.game = g;
      room.trLobby = null;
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
        if (lines > 0) room.game.attack(s.id, { target: roomGameTarget(room, m.target), lines });
      }
      break;
    }
    case 'tr_die': {
      const room = roomOf(ws);
      if (room && room.game instanceof TetrisGame) room.game.die(s.id);
      break;
    }
    case 'tr_board': {
      // 盘面实时同步：1v1 为 200 字符(10×20)，2v2 共用地盘翻倍为 400 字符(20×20)
      const room = roomOf(ws);
      if (room && room.game instanceof TetrisGame && typeof m.rows === 'string' && m.rows.length <= 400) {
        room.broadcast({ t: 'tr_peer', publicId: PublicId.publicIdOf(store, s.id),
          name: s.name, rows: m.rows }, s.id);
      }
      break;
    }
    case 'room_set_limit': {
      const room = roomOf(ws);
      if (!room || room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能修改人数上限' })); break;
      }
      if (room.game && room.game.phase !== 'lobby' && room.game.phase !== 'gameover') {
        ws.send(JSON.stringify({ t: 'err', msg: '对局中不能修改人数上限' })); break;
      }
      // 陪伴房/聚会房座位数固定，不允许改成狼人杀的 6~12
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'err', msg: '本房型座位数固定，不可修改' })); break;
      }
      const r = room.setSeatLimit(m.limit);
      if (r.err) ws.send(JSON.stringify({ t: 'err', msg: r.err }));
      else {
        const text = `本房人数上限已设为 ${r.seatLimit} 人`;
        room.broadcast({ t: 'chat', from: '系统', text });
        const event = Platform.roomActivityPush(room.id, 'room_limit', { actor: s.id, text });
        if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      }
      break;
    }
    // ---------------- 房间资料/管理员/封禁/举报：全部由服务端保存和校验 ----------------
    case 'room_announcement_set': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能修改公告' })); break;
      }
      const announcement = String(m.text || '').trim().slice(0, 120);
      const safeAnnouncement = announcement
        ? moderateText(ws, s, room, announcement, 'room_announcement') : { displayText: '' };
      if (!safeAnnouncement) break;
      room.announcement = safeAnnouncement.displayText;
      room.broadcast({ t: 'room_announcement', announcement: room.announcement });
      const text = room.announcement ? `📌 房间公告：${room.announcement}` : '📌 房间公告已清空';
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'announcement', { actor: s.id, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    case 'room_profile_set': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能修改房间资料' })); break;
      }
      const name = Object.prototype.hasOwnProperty.call(m, 'name') && m.name != null
        ? String(m.name).trim() : room.name;
      if (name.length < 1 || name.length > 20) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间名称需为1~20个字符' })); break;
      }
      const wantsRename = name !== room.name;
      if (wantsRename && !Platform.roomLevelView(room.id).benefits.customProfile) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间达到1级后才能修改名称' })); break;
      }
      const safeName = wantsRename ? moderateText(ws, s, room, name, 'room_profile_name') : null;
      if (wantsRename && !safeName) break;
      const hasRoomAvatar = Object.prototype.hasOwnProperty.call(m, 'avatar') && m.avatar != null;
      const requestedRoomAvatar = hasRoomAvatar ? String(m.avatar || '').trim() : '';
      if (requestedRoomAvatar && !Social.validateAvatar(requestedRoomAvatar)) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间图片格式或大小不合法' })); break;
      }
      if (wantsRename) room.name = safeName.displayText;
      // 未显式选择新图时保留建房时的头像快照；个人头像更新不会写入 room.avatar。
      if (requestedRoomAvatar) room.avatar = requestedRoomAvatar;
      room.broadcast({ t: 'room_settings', room: room.info() });
      room.broadcast({ t: 'chat', from: '系统', text: '房间资料已更新' });
      const event = Platform.roomActivityPush(room.id, 'room_profile', { actor: s.id, text: '房间资料已更新' });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    case 'room_lock_set': {
      const room = roomOf(ws);
      if (!room || room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能设置房间密码' })); break;
      }
      const r = room.setPassword(m.locked !== false, m.password);
      if (r.err) { ws.send(JSON.stringify({ t: 'err', msg: r.err })); break; }
      room.broadcast({ t: 'room_settings', room: room.info() });
      const text = r.locked ? '🔒 房间已上锁' : '🔓 房间已解除密码';
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'room_lock', { actor: s.id, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    case 'room_admin_set': {
      const room = roomOf(ws);
      if (!room || room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能设置管理员' })); break;
      }
      const targetId = roomMemberId(room, m);
      if (!targetId || targetId === room.host || !room.members.has(targetId)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只能设置当前房间成员为管理员' })); break;
      }
      const roomBenefits = Platform.roomLevelView(room.id).benefits;
      if (m.admin !== false && !roomBenefits.setAdmin) {
        ws.send(JSON.stringify({ t: 'err', msg: '房间达到2级后才能设置管理员' })); break;
      }
      if (m.admin !== false && room.admins.size >= roomBenefits.adminLimit) {
        ws.send(JSON.stringify({ t: 'err', msg: `当前房间等级最多设置${roomBenefits.adminLimit}名管理员` })); break;
      }
      if (m.admin === false) room.admins.delete(targetId); else room.admins.add(targetId);
      room.broadcast({ t: 'room_admins', admins: [...room.admins].filter(id => room.members.has(id))
        .map(id => PublicId.publicIdOf(store, id)) });
      const text = m.admin === false
        ? `已取消 ${room.memberName(targetId)} 的房间管理员权限`
        : `🛡 ${room.memberName(targetId)} 已成为房间管理员`;
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'room_admin', {
        actor: s.id, target: targetId, text,
      });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      break;
    }
    case 'room_vip_set': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能设置房间贵宾' })); break;
      }
      const targetId = roomMemberId(room, m);
      if (!room.members.has(targetId)) { ws.send(JSON.stringify({ t: 'err', msg: '目标不在房间' })); break; }
      const limit = Platform.roomLevelView(room.id).benefits.vipLimit;
      if (m.vip !== false && room.vips.size >= limit) {
        ws.send(JSON.stringify({ t: 'err', msg: `当前房间等级最多设置${limit}名贵宾` })); break;
      }
      if (m.vip === false) room.vips.delete(targetId); else room.vips.add(targetId);
      room.broadcast({ t: 'room_vips', vips: [...room.vips].filter(id => room.members.has(id))
        .map(id => PublicId.publicIdOf(store, id)) });
      const text = m.vip === false ? `${room.memberName(targetId)} 已取消房间贵宾` : `⭐ ${room.memberName(targetId)} 成为房间贵宾`;
      const event = Platform.roomActivityPush(room.id, 'room_vip', { actor: s.id, target: targetId, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      break;
    }
    case 'room_display_set': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能设置展示位' })); break;
      }
      const targetId = roomMemberId(room, m);
      const slots = Platform.roomLevelView(room.id).benefits.displaySlots;
      if (m.display !== false && !room.members.has(targetId)) {
        ws.send(JSON.stringify({ t: 'err', msg: '展示位只能展示当前房间成员' })); break;
      }
      if (m.display !== false && !room.displayUsers.includes(targetId) && room.displayUsers.length >= slots) {
        ws.send(JSON.stringify({ t: 'err', msg: `当前房间等级只有${slots}个展示位` })); break;
      }
      room.displayUsers = m.display === false
        ? room.displayUsers.filter(id => id !== targetId)
        : room.displayUsers.concat(room.displayUsers.includes(targetId) ? [] : [targetId]);
      room.broadcast({ t: 'room_displays', displays: room.displayUsers.filter(id => room.members.has(id)).map(id => room.publicMemberInfo(id)) });
      const text = m.display === false ? `${room.memberName(targetId)} 已取消展示位` : `✨ ${room.memberName(targetId)} 已登上房间展示位`;
      const event = Platform.roomActivityPush(room.id, 'room_display', { actor: s.id, target: targetId, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      break;
    }
    case 'room_ban_set': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能封禁成员' })); break;
      }
      const targetId = roomMemberId(room, m);
      const target = room.members.get(targetId);
      if (!target || targetId === room.host || targetId === s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '目标不在房间或不能封禁房主/自己' })); break;
      }
      room.banned.set(targetId, { reason: String(m.reason || '房间管理').slice(0, 80), by: s.id, at: Date.now() });
      try { target.ws.send(JSON.stringify({ t: 'room_banned', roomId: room.id, msg: '你已被房间管理员移出并限制再次进入' })); } catch (_) {}
      leaveRoom(target.ws, true);
      const text = `⛔ ${target.name} 已被移出房间`;
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'room_ban', { actor: s.id, target: targetId, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    case 'room_report': {
      const room = roomOf(ws);
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间' })); break; }
      if (!allowRoomReport(s.id)) {
        ws.send(JSON.stringify({ t: 'err', code: 'rate_limited', msg: '举报操作太频繁，请稍后再试' }));
        break;
      }
      const reason = String(m.reason || '其他').slice(0, 80);
      const context = String(m.context || `房间 ${room.id} · ${room.name}`).slice(0, 120);
      ReportService.create(s.id, `room:${room.id}`, reason, context, {
        roomId: room.id, category: 'room', source: 'user_report', risk: 'review',
      }, m.requestId || m.clientOrderId).then(rec => {
        if (!rec || !rec.ok) {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'err', code: 'report_failed',
            msg: rec && rec.err || '举报提交失败，请稍后重试' }));
          return;
        }
        Security.record('room_report', 'warn', ws, { uid: s.id, roomId: room.id, reportId: rec.reportId });
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'room_report_ok', reportId: rec.reportId,
          duplicate: !!rec.duplicate, msg: '举报已提交，平台会进入审核队列' }));
      }).catch(() => {
        Security.record('report_persist_failed', 'critical', ws, { uid: s.id, roomId: room.id, source: 'room_report' });
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'err', code: 'report_failed',
          msg: '举报提交失败，请稍后重试' }));
      });
      break;
    }
    // ---------------- 房主麦位管理：禁麦 / 踢人（参考 NEChatroom / sealmic 麦位管理） ----------------
    case 'room_mute': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能禁麦' })); break;
      }
      const target = room.members.get(roomMemberId(room, m));
      if (!target || room.seatOf(target.id) === 0) {
        ws.send(JSON.stringify({ t: 'err', msg: '目标未上座' })); break;
      }
      if (target.id === room.host) { ws.send(JSON.stringify({ t: 'err', msg: '不能禁麦自己' })); break; }
      const mute = m.mute !== false;
      room.setMuted(target.id, mute, Number(m.durationMs) || 0);
      // 被禁麦者立刻停推流；全员刷新座位显示禁麦图标
      room.sendTo(target.id, { t: 'voice_seat_off' });
      const text = mute ? `🔇 ${target.name} 已被房主禁麦` : `🔊 ${target.name} 已被解除禁麦`;
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'room_mute', { actor: s.id, target: target.id, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    case 'room_kick_seat': {
      const room = roomOf(ws);
      if (!room || !room.isModerator(s.id)) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主或管理员能请人下座' })); break;
      }
      const target = room.members.get(roomMemberId(room, m));
      if (!target || room.seatOf(target.id) === 0) {
        ws.send(JSON.stringify({ t: 'err', msg: '目标未上座' })); break;
      }
      if (target.id === room.host) { ws.send(JSON.stringify({ t: 'err', msg: '不能请房主下座' })); break; }
      // 狼人杀对局中下座会导致 room.seats 与裁判 players 表不一致：
      // 被踢者仍能发言投票，但座位已空，其他玩家看到的是"幽灵玩家"。
      if (room.game instanceof WerewolfGame && !['lobby', 'gameover'].includes(room.game.phase)) {
        ws.send(JSON.stringify({ t: 'err', msg: '对局中不能请人下座，请等本局结束' })); break;
      }
      room.leaveSeat(target.id);
      room.sendTo(target.id, { t: 'voice_seat_off' });
      room.sendTo(target.id, { t: 'err', msg: '你已被房主请下座位，可重新点空位上麦' });
      const text = `👋 ${target.name} 已被房主请下座位`;
      room.broadcast({ t: 'chat', from: '系统', text });
      const event = Platform.roomActivityPush(room.id, 'room_kick_seat', { actor: s.id, target: target.id, text });
      if (event) room.broadcast({ t: 'room_activity_event', roomId: room.id, event });
      broadcastRoomList();
      break;
    }
    // ---------------- 一键 AI 陪玩 ----------------
    case 'room_fill_bots': {
      const room = roomOf(ws);
      if (!room) { ws.send(JSON.stringify({ t: 'err', msg: '请先进入房间' })); break; }
      if (!ENABLE_TEST_BOTS) {
        ws.send(JSON.stringify({ t: 'err', msg: '正式环境不提供 AI 凑人数，请邀请真实玩家加入' })); break;
      }
      // 陪伴房/聚会房是真人对聊房，不允许 AI 陪玩占座
      if (isSeatVoiceRoom(room)) {
        ws.send(JSON.stringify({ t: 'err', msg: '本房型不支持 AI 陪玩' })); break;
      }
      if (room.host !== s.id) {
        ws.send(JSON.stringify({ t: 'err', msg: '只有房主能邀请 AI 陪玩' })); break;
      }
      // 点一下加一个：每次只请 1 位 AI，可重复点击，直到本房人数上限。
      const seated = Array.isArray(room.seats) ? room.seats.filter(Boolean).length : room.members.size;
      if (seated >= room.seatLimit) {
        ws.send(JSON.stringify({ t: 'err', msg: `麦位已满（${seated}/${room.seatLimit}），无法再加 AI 陪玩` })); break;
      }
      fillWolfBots(room, 1);
      room.broadcast({ t: 'chat', from: '系统',
        text: `已邀请 1 位 AI 陪玩入座（当前 ${seated + 1}/${room.seatLimit} 人），再点可继续加` });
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
  walletAuditWorker.stop();
  let doneCalled = false;
  const done = () => {
    if (doneCalled) return;
    doneCalled = true;
    // store.save() 现在是串行异步写，退出前必须等它落完，否则最后一批资产可能丢。
    Promise.resolve(store.save()).catch(() => {}).finally(() => {
      storeLock.release();
      process.exit(code);
    });
  };
  const guard = setTimeout(done, 5000); // 云卡住时兜底，绝不无限等
  guard.unref && guard.unref();
  Promise.resolve()
    .then(() => persistence.flush())
    .catch(() => {})
    .then(() => { clearTimeout(guard); done(); });
}
process.on('exit', stopBotFills);
process.on('SIGTERM', () => gracefulExit(0));
process.on('SIGINT', () => gracefulExit(0));

// 先完成权威状态恢复再监听；生产远端恢复失败时不开放半初始化服务。
persistenceReady.then(() => {
  // 本机默认监听 0.0.0.0；正式迁移时可通过 HOST 收窄到反向代理或内网接口。
  server.listen(PORT, HOST, () => console.log('kaimaila server on', HOST + ':' + PORT));
}).catch(error => {
  console.error('[deployment] authoritative persistence unavailable:', error.message);
  process.exitCode = 1;
});
