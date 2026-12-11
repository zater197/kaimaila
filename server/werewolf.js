/*
 * 狼人杀裁判引擎（服务器权威）
 * ============================
 * 规则来源：产品提供的规则图
 *  - 6~12 人动态局：按人数生成狼人/预言家/女巫/猎人/守卫/村民配置；首日竞选警长
 *  - 夜晚：守卫守护 → 狼人袭击 → 预言家查验 → 女巫用药（解药/毒药各一次，同晚只能用一瓶）
 *    守卫与女巫同时保护同一人 = 同守同救，该玩家仍然出局
 *  - 白天：公布死者 → 遗言 → 警上报名/竞选发言/警徽投票（首日）→ 发言 → 投票
 *    → 处决 → 遗言 → 警徽移交；警长末位发言，投票按 1.5 票计，死后移交警徽
 *  - 猎人被刀/被投可开枪，被毒不能开枪
 *  - 狼人投票前可自爆，立刻入夜
 *  - 胜负（屠边）：狼人全部出局=好人胜；神职（预言家/女巫/猎人/守卫）全部出局
 *    或平民全部出局=狼人胜，不需要杀光所有人
 *  - 规则引擎设计参考 coderprepares/werewolf (MIT, Copyright (c) 2021 xiong35)
 *    与 oil-oil/wolfcha (Apache-2.0) 的角色配置/警长流程，代码为本项目重写。
 * 身份只私发本人，狼人互认，全程服务器推进，客户端无法作弊。
 */
'use strict';

const crypto = require('crypto');
const WolfScore = require('./wolf_score');
const events = require('./events');

// WW_FAST=1 仅供自动化测试使用：把阶段窗口压缩到秒级，正式游戏体验不变
const FAST = process.env.WW_FAST === '1';
const T = FAST ? {
  prompt: 2500, lastword: 1000, speech: 2500, exiled: 400,
  badgeSignup: 1200, badgeSpeech: 1500, badgeVote: 1200, badgeTransfer: 1200,
} : {
  prompt: 25000,   // 单次技能/投票操作窗口
  lastword: 12000, // 遗言
  speech: 90000,   // 发言阶段（房主可提前开票）
  exiled: 3500,    // 处决结果展示
  badgeSignup: 15000,
  badgeSpeech: 30000,
  badgeVote: 25000,
  badgeTransfer: 15000,
};

const ROLE_DESC = {
  werewolf: '属于【狼人】阵营。夜晚与存活狼队友商量并选择袭击目标（可自刀）；白天隐藏身份。',
  seer: '属于【好人】阵营。每晚查验一名玩家的阵营，结果为「好人」或「狼人」。',
  witch: '属于【好人】阵营。解药、毒药各一瓶，每晚最多用一瓶；解药可救当晚被袭击者（含自己），毒药可淘汰一名存活玩家。',
  hunter: '属于【好人】阵营。被狼人袭击或被投票处决时可开枪带走一名存活玩家；被毒死时技能不触发。',
  guard: '属于【好人】阵营。每晚可守护一名玩家（可守自己），不能连续两晚守同一人；与女巫同守同救时，该玩家仍会出局。',
  villager: '属于【好人】阵营。没有夜间技能；白天通过发言、推理和投票放逐狼人。',
};
const ROLE_NAME = {
  werewolf: '狼人', seer: '预言家', witch: '女巫', hunter: '猎人',
  guard: '守卫', villager: '村民',
};
const GOD_ROLES = ['seer', 'witch', 'hunter', 'guard'];
const MIN_PLAYERS = 6;
const MAX_PLAYERS = 12;

/** 6~12 人配置：9 人保持经典 3 狼/3 神/3 民；12 人比 9 人增加守卫与一名狼人/村民。 */
function roleBag(n) {
  const table = {
    // 4/5 人局仅供 WW_RELAX_START=1 的快速回归；正式房间仍按 6~12 人配置。
    4:  ['werewolf', 'werewolf', 'seer', 'witch'],
    5:  ['werewolf', 'werewolf', 'seer', 'witch', 'villager'],
    6:  ['werewolf', 'werewolf', 'seer', 'witch', 'villager', 'villager'],
    7:  ['werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'villager', 'villager'],
    8:  ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'villager', 'villager'],
    9:  ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'villager', 'villager', 'villager'],
    10: ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'guard', 'villager', 'villager', 'villager'],
    11: ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'guard', 'villager', 'villager', 'villager', 'villager'],
    12: ['werewolf', 'werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'guard', 'villager', 'villager', 'villager', 'villager'],
  };
  return table[n] || table[9];
}

class WerewolfGame {
  constructor(room, host) {
    this.type = 'werewolf';
    this.room = room;
    this.host = host;
    this.phase = 'lobby';            // lobby/night/dawn/lastword/speech/vote/exiled/gameover
    this.dayNo = 0;
    this.players = new Map();        // id -> {id,name,seat,role,alive,ready,deadHow}
    this.nightActions = {};
    this.votes = {};
    this.deathNote = [];
    this.pendingHunts = [];
    this.saveUsed = false;
    this.poisonUsed = false;
    this.prompt = null;              // {act, ids, targets, callbackDone}
    this.huntResolved = false;       // 猎人开枪幂等标记（一次死亡只能开一枪）
    this.timers = new Set();
    this.log = [];                   // 裁判日志（测试可读取）
    this.badge = null;               // 警长状态：{holder,candidates,signups,votes,revote,done,transferDone}
    this.guardHistory = {};          // id -> [上一晚守护目标]，禁止连续两晚守同一人
  }

  // ------------------------------------------------------------ 基础工具
  note(...args) {
    const line = args.join(' ');
    this.log.push(line);
    console.log('[ww]', line);
  }
  sendTo(id, msg) {
    const m = this.room.members.get(id);
    if (m && m.ws.readyState === 1) m.ws.send(JSON.stringify(msg));
  }
  broadcast(msg, exceptId = null) {
    for (const [id, m] of this.room.members) {
      if (id !== exceptId && m.ws.readyState === 1) m.ws.send(JSON.stringify(msg));
    }
  }
  later(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
    return t;
  }
  cancelTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
  nameOf(id) { return this.players.get(id)?.name || '(离开)'; }
  publicIdOf(id) {
    return this.room && typeof this.room.memberPublicId === 'function'
      ? this.room.memberPublicId(id) : id;
  }
  alivePlayers() { return [...this.players.values()].filter(p => p.alive); }
  aliveIds() { return this.alivePlayers().map(p => p.id); }
  roleName(r) { return ROLE_NAME[r] || r; }

  publicDeathMark(how) {
    // Death causes are already announced publicly; expose only the coarse visual mark,
    // never the player's role or internal cause string.
    switch (how) {
      case '被狼人袭击': return 'wolf';
      case '中毒身亡': return 'poison';
      case '被投票处决': return 'vote';
      case '被猎人射杀': return 'hunter';
      default: return null;
    }
  }

  publicPlayers() {
    return [...this.players.values()].map(p => ({
      publicId: this.publicIdOf(p.id), name: p.name, seat: p.seat, alive: p.alive, ready: p.ready,
      avatar: typeof this.room.memberAvatar === 'function' ? this.room.memberAvatar(p.id) : '',
      dead: !p.alive, isHost: p.id === this.host,
      deathMark: p.alive ? null : this.publicDeathMark(p.deadHow),
      isBadge: !!(this.badge && this.badge.holder === p.id),
      // 警上报名：true=上警 / false=警下 / null=本局不设警长或未报名
      badgeSignup: this.badge && this.badge.signups
        ? (this.badge.signups[p.id] === undefined ? null : !!this.badge.signups[p.id]) : null,
      // 身份只在终局统一公布。中途出局也不公开：旁观者同样在收这个快照。
      role: this.phase === 'gameover' ? p.role : null,
    }));
  }
  broadcastSeats() {
    this.broadcast({ t: 'ww_seats', players: this.publicPlayers(),
      seats: typeof this.room.seatInfo === 'function' ? this.room.seatInfo() : [],
      hostPublicId: this.publicIdOf(this.host), phase: this.phase });
  }
  /** 广播一条系统/发言消息，进房间聊天区 */
  say(text, kind = 'system', from = '法官') {
    this.broadcast({ t: 'ww_speech', from, text, kind, day: this.dayNo });
  }

  // ------------------------------------------------------------ 准备 / 开局
  setReady(id, ready) {
    let p = this.players.get(id);
    if (!p) {
      // 未开局时也允许准备：按当前成员临时占位，开局时重建
      p = { id, name: this.room.memberName(id), seat: 0, role: null, alive: true, ready: false };
      this.players.set(id, p);
    }
    p.ready = !!ready;
    this.note(this.nameOf(id), ready ? '准备' : '取消准备');
    this.broadcast({ t: 'ww_ready', publicId: this.publicIdOf(id), ready: p.ready });
    this.broadcastSeats();
    return { ok: true };
  }

  start() {
    // 防重复开局：对局进行中任何人（含房主）都不能重置发牌与盘面
    if (this.phase !== 'lobby' && this.phase !== 'gameover')
      return { err: '游戏已在进行中，不能重复开局' };
    // 房间里可以有很多观众，但只有坐在麦位上的人才有资格参与本局。
    const ids = typeof this.room.seats === 'object'
      ? this.room.seats.filter(Boolean) : [...this.room.members.keys()];
    const minPlayers = process.env.WW_RELAX_START === '1' ? 4 : MIN_PLAYERS;
    if (ids.length < minPlayers || ids.length > MAX_PLAYERS)
      return { err: `需要 ${minPlayers}~${MAX_PLAYERS} 人上麦才能开始狼人杀（当前 ${ids.length} 人）` };
    const bag = roleBag(ids.length);
    for (let i = bag.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    this.players = new Map(ids.map((id, i) => [id, {
      id, name: this.room.memberName(id), seat: i + 1, role: bag[i],
      alive: true, ready: false, deadHow: null,
    }]));
    // 屠边判定基线：只有开局真实存在的阵营才会被判“全灭”
    this.roleCounts = {
      wolf: bag.filter(r => r === 'werewolf').length,
      god: bag.filter(r => GOD_ROLES.includes(r)).length,
      villager: bag.filter(r => r === 'villager').length,
    };
    this.saveUsed = false;
    this.poisonUsed = false;
    this.huntResolved = false;
    // 跨局状态必须清零：上局遗留的猎人开枪队列/放逐遗言目标会带入新局，
    // 按旧 id 在新 players Map 里命中同名玩家，导致新局无辜猎人被误触发开枪。
    this.pendingHunts = [];
    this.exiledLastwordId = null;
    this.nightActions = {};
    this.votes = {};
    this.deathNote = [];
    this.badge = { holder: null, candidates: [], signups: {}, votes: {},
      revote: 0, done: false, transferDone: false };
    // 警长只在 12 人标准局开启；6~11 人均无警上报名/竞选/警徽票阶段。
    // 9 人局是 3狼/预言家/女巫/猎人/3民，不设警长。
    this.badgeEnabled = ids.length >= 12;
    // 历史票型：{day, kind:'badge'|'exiled', detail:[{name,target}], result} 玩家可随时回看
    this.voteHistory = [];
    this.guardHistory = {};
    this.dayNo = 0;                 // 重开必须从第 1 天起，不能沿用上一局的天数
    this.log = [];                  // 裁判日志按局隔离，避免跨局累积
    // 积分榜：开局登记（人数决定有效局时长门槛；我们房间暂不设密码=非加密）
    this.gameId = 'w' + Date.now() + crypto.randomInt(1000, 9999);
    WolfScore.begin({ gameId: this.gameId, startedAt: Date.now(), players: ids, private: false });
    this.note('开局 人数=' + ids.length + ' 配置=' + bag.join(','));
    this.say(`本局共 ${ids.length} 人上麦，身份已随机分配，请查看自己的身份牌。`, 'system');

    // 身份只发本人；狼人互认
    for (const p of this.players.values()) this.sendRoleTo(p.id);

    this.enterNight();
    return { ok: true };
  }

  /** 给单个玩家重发身份（断线重连 / Activity 重建后必须能恢复身份牌） */
  sendRoleTo(id) {
    const p = this.players.get(id);
    if (!p || !p.role) return;
    this.sendTo(id, {
      t: 'ww_role', role: p.role, roleName: this.roleName(p.role),
      desc: ROLE_DESC[p.role], seat: p.seat, players: this.publicPlayers(),
    });
    if (p.role === 'werewolf') {
      this.sendTo(id, { t: 'ww_mates', mates: this.alivePlayers()
        .filter(x => x.role === 'werewolf').map(x => ({
          publicId: this.publicIdOf(x.id), id: this.publicIdOf(x.id), name: x.name, seat: x.seat
        })) });
    }
  }

  // ------------------------------------------------------------ 夜晚
  enterNight() {
    this.cancelTimers();
    this.prompt = null;
    this.phase = 'night';
    this.dayNo++;
    this.nightActions = {};
    this.votes = {};
    this.broadcastSeats();
    this.say(`—— 第 ${this.dayNo} 夜 —— 请闭眼，法官开始主持`, 'system');
    this.broadcast({ t: 'ww_phase', phase: 'night', day: this.dayNo });
    this.nextNightStep();
  }

  nightTargets(excludeId) {
    // 夜晚目标：存活玩家（狼人可自刀，所以不排除自己；预言家/女巫不可查/毒自己）
    // 裁判内部必须继续使用 uid；ask() 在发给客户端时再转换为 publicId。
    return this.alivePlayers().filter(p => p.id !== excludeId).map(p => ({
      id: p.id, publicId: this.publicIdOf(p.id), name: p.name, seat: p.seat
    }));
  }

  nextNightStep() {
    if (this.phase !== 'night') return;
    const alive = this.alivePlayers();
    const wolves = alive.filter(p => p.role === 'werewolf');
    const seer = alive.find(p => p.role === 'seer');
    const witch = alive.find(p => p.role === 'witch');
    const guard = alive.find(p => p.role === 'guard');

    if (guard && !this.nightActions.guardDone) {
      const history = this.guardHistory[guard.id] || [];
      const last = history[history.length - 1];
      this.ask([guard.id], 'guard', '【守卫】选择今晚守护的玩家（可守自己，不能连续两晚守同一人）',
        this.nightTargets(null).filter(t => t.id !== last || this.dayNo <= 1),
        () => { this.nightActions.guardDone = true; this.nextNightStep(); },
        { lastGuard: last || null });
      return;
    }
    if (wolves.length && !this.nightActions.wolfDone) {
      this.ask(wolves.map(p => p.id), 'kill',
        '【狼人】与队友统一意见：选择今晚袭击目标（可选自己，自刀）',
        this.nightTargets(null), () => {
          this.nightActions.wolfDone = true; // 超时视为放弃，防止无限重复提示
          this.nightActions.wolfClosedAt = Date.now();
          this.nextNightStep();
        });
      return;
    }
    if (seer && !this.nightActions.seerDone) {
      this.ask([seer.id], 'check', '【预言家】选择要查验的玩家',
        this.nightTargets(seer.id), () => {
          this.nightActions.seerDone = true;
          this.nextNightStep();
        });
      return;
    }
    if (witch && !this.nightActions.witchDone) {
      const victim = this.nightActions.kill;
      this.ask([witch.id], 'witch',
        '【女巫】选择用药（同晚只能一瓶）：' +
        (victim ? `今晚 ${this.nameOf(victim)} 被袭击，可用解药救（含自救）` : '今晚无人被袭击'),
        this.nightTargets(witch.id),
        () => {
          this.nightActions.witchDone = true;
          this.nextNightStep();
        },
        { victim: victim || null, saveUsed: this.saveUsed, poisonUsed: this.poisonUsed });
      return;
    }
    this.resolveNight();
  }

  /** 向指定玩家发起带倒计时的操作提示 */
  ask(ids, act, hint, targets, onTimeout, extra = {}) {
    // 用唯一 token 校验超时：玩家掉线导致 ids 变化时，计时器依然有效，
    // 否则「狼人掉线→提示重发→超时回调失配」会让整局永久卡死。
    const token = {};
    this.prompt = { act, ids: [...ids], targets: targets.map(t => t.id), onTimeout, token };
    const wireExtra = { ...extra };
    if (wireExtra.victim) wireExtra.victim = this.publicIdOf(wireExtra.victim);
    for (const id of ids) {
      this.sendTo(id, {
        t: 'ww_prompt', act, hint,
        targets: targets.map(t => ({ ...t, id: this.publicIdOf(t.id), publicId: this.publicIdOf(t.id) })),
        deadline: Date.now() + T.prompt, ...wireExtra,
      });
    }
    this.later(() => {
      if (!this.prompt || this.prompt.token !== token) return;
      this.prompt = null;
      this.note('超时跳过: ' + act);
      onTimeout();
    }, T.prompt);
  }

  /** 统一的夜晚技能接口 */
  nightAction(p, m) {
    if (this.phase !== 'night') return { err: '不是夜晚' };
    const me = this.players.get(p.id);
    if (!me || !me.alive) return { err: '你已出局' };
    if (!this.prompt || !this.prompt.ids.includes(p.id)) {
      // 仅在「仍是今晚狼人刀人窗口」时容忍队友重复提交（团队统一意见）；
      // 已经切到预言家/女巫阶段才迟到的旧指令必须拒绝，不能悄悄生效。
      // 600ms 宽限：容忍狼队友几乎同时提交造成的竞态；真正超时后的迟到指令仍拒绝
      if (me.role === 'werewolf' && m.act === 'kill' && this.nightActions.wolfDone &&
          Date.now() - (this.nightActions.wolfClosedAt || 0) < 600) return { ok: true, late: true };
      return { err: '现在不是你的行动时间' };
    }
    const act = this.prompt.act;

    if (act === 'guard') {
      if (me.role !== 'guard') return { err: '你不是守卫' };
      if (this.nightActions.guardDone) return { err: '今晚已经守护过了' };
      const target = m.target;
      if (!this.prompt.targets.includes(target)) return { err: '目标无效' };
      const history = this.guardHistory[me.id] || [];
      if (history.length && history[history.length - 1] === target)
        return { err: '不能连续两晚守护同一人' };
      this.nightActions.guardDone = true;
      this.nightActions.guard = target;
      this.note(`第${this.dayNo}夜 守卫守护 ${this.nameOf(target)}`);
      this.say('守卫已做出决定', 'system');
      this.prompt = null;
      this.nextNightStep();
      return { ok: true };
    }

    if (act === 'kill') {
      if (me.role !== 'werewolf') return { err: '你不是狼人' };
      if (this.nightActions.wolfDone) return { err: '今晚已经决定过袭击目标' };
      const target = m.target;
      if (!this.prompt.targets.includes(target)) return { err: '目标无效' };
      this.nightActions.wolfDone = true;
      this.nightActions.wolfClosedAt = Date.now();
      this.nightActions.kill = target;
      this.note(`第${this.dayNo}夜 狼人袭击 ${this.nameOf(target)}`);
      this.say('狼人已做出决定', 'system');
      this.prompt = null;
      this.nextNightStep();
      return { ok: true };
    }

    if (act === 'check') {
      if (me.role !== 'seer') return { err: '你不是预言家' };
      // 幂等：同一夜只查验一次。掉线重发/客户端重复点击一律拒绝，
      // 服务端不会因重发再次发结果，更不会让客户端显示与服务器不一致的状态。
      if (this.nightActions.seerDone) return { err: '今晚已经查验过了' };
      const target = m.target;
      if (!this.prompt.targets.includes(target)) return { err: '目标无效' };
      const tgt = this.players.get(target);
      this.nightActions.seerDone = true;
      this.note(`第${this.dayNo}夜 预言家查验 ${tgt.name} = ${tgt.role}`);
      this.sendTo(me.id, { t: 'ww_check', target: tgt.name, targetPublicId: this.publicIdOf(target),
        isWolf: tgt.role === 'werewolf', day: this.dayNo });
      this.prompt = null;
      this.nextNightStep();
      return { ok: true };
    }

    if (act === 'witch') {
      if (me.role !== 'witch') return { err: '你不是女巫' };
      if (this.nightActions.witchDone) return { err: '今晚已经行动过了' };
      const save = !!m.save, poison = m.poison || null;
      if (save && poison) return { err: '同一晚只能用一瓶药' };
      if (save && (this.saveUsed || !this.nightActions.kill)) return { err: '现在不能用解药' };
      if (poison && (this.poisonUsed || !this.prompt.targets.includes(poison)))
        return { err: '现在不能用毒药' };
      this.nightActions.witchDone = true;
      if (save) {
        this.saveUsed = true;
        this.nightActions.save = true;
        this.note(`第${this.dayNo}夜 女巫救了 ${this.nameOf(this.nightActions.kill)}`);
      }
      if (poison) {
        this.poisonUsed = true;
        this.nightActions.poison = poison;
        this.note(`第${this.dayNo}夜 女巫毒了 ${this.nameOf(poison)}`);
      }
      this.prompt = null;
      this.nextNightStep();
      return { ok: true };
    }
    return { err: '夜间无此行动' };
  }

  resolveNight() {
    if (this.phase !== 'night') return;
    this.phase = 'dawn';
    this.prompt = null;
    const dead = [];
    const kill = this.nightActions.kill;
    const guarded = !!kill && this.nightActions.guard === kill;
    const saved = !!this.nightActions.save;
    // 守卫与女巫恰好一人生效时目标不死；同时生效（同守同救）或都没生效则死亡。
    const protectedOnce = (guarded ? 1 : 0) + (saved ? 1 : 0) === 1;
    if (kill && !protectedOnce) {
      const how = guarded && saved ? '同守同救' : '被狼人袭击';
      const p = this.killPlayer(kill, how);
      if (p) dead.push(p);
    }
    if (this.nightActions.guard) {
      const gid = [...this.players.values()].find(p => p.role === 'guard')?.id;
      if (gid) {
        if (!this.guardHistory[gid]) this.guardHistory[gid] = [];
        this.guardHistory[gid].push(this.nightActions.guard);
      }
    }
    const poison = this.nightActions.poison;
    if (poison) {
      const p = this.killPlayer(poison, '中毒身亡');
      if (p) dead.push(p);
    }
    // 天亮公告只带死者和死因，不带身份（身份终局才公布）
    // 裁判内部保留 uid 供遗言/流程校验；对外广播只发公开编号。
    this.deathNote = dead.map(p => ({ id: p.id, name: p.name, how: p.deadHow }));
    this.note(`第${this.dayNo}天 天亮 死者=${dead.map(p => p.name).join(',') || '无'}`);
    this.broadcastSeats();
    // saved/poisoned 只用于客户端播放用药特效，不带任何身份信息；老客户端忽略即可
    this.broadcast({ t: 'ww_phase', phase: 'dawn', day: this.dayNo,
      dead: this.deathNote.map(d => ({ publicId: this.publicIdOf(d.id), name: d.name, how: d.how })),
      saved: !!this.nightActions.save, poisoned: !!this.nightActions.poison });
    if (dead.length) {
      this.say(`天亮了。${dead.map(p => p.name + p.deadHow).join('；')}。请死者留下遗言。`, 'system');
    } else {
      this.say('天亮了，昨晚是平安夜。', 'system');
    }
    // 夜间死者若是猎人，必须先给开枪机会再判屠边；否则屠边会让猎人开枪队列
    // 永远不被消费（例：最后一神被刀同时触发屠神边，本可由猎人带走最后一狼翻盘）。
    if (!this.pendingHunts.length && this.checkWin()) return;

    if (dead.length) {
      this.phase = 'lastword';
      for (const p of dead) {
        this.sendTo(p.id, { t: 'ww_prompt', act: 'lastword',
          hint: '请发表遗言（12 秒）', targets: [], deadline: Date.now() + T.lastword });
      }
      this.later(() => this.afterDeath(), T.lastword);
    } else {
      this.afterDeath();
    }
  }

  /** 标记死亡（不直接推进阶段）；猎人被刀/被投时会登记开枪 */
  killPlayer(id, how) {
    const p = this.players.get(id);
    if (!p || !p.alive) return null;
    p.alive = false;
    p.deadHow = how;
    if (p.role === 'hunter' && how !== '中毒身亡') this.pendingHunts.push(id);
    return p;
  }

  afterDeath() {
    if (this.phase === 'gameover') return;
    // 猎人开枪优先于屠边结算：死者是猎人时必须先给一次带走机会
    if (this.pendingHunts.length) { this.processHunt(); return; }
    if (this.checkWin()) return;
    // 警长死亡后先移交警徽，再进入后续发言/夜晚
    if (this.badge && this.badge.holder && !this.badge.transferDone &&
        !this.players.get(this.badge.holder)?.alive) {
      this.enterBadgeTransfer();
      return;
    }
    // 首日警长竞选：报名 → 竞选发言 → 投票（平票 PK 一轮）
    if (this.dayNo === 1 && this.badgeEnabled && this.badge && !this.badge.done &&
        this.alivePlayers().length >= 4) {
      this.enterBadgeSignup();
      return;
    }
    this.toSpeech();
  }

  // ------------------------------------------------------------ 警长竞选 / 警徽
  badgeState() {
    const b = this.badge || {};
    const publicMap = (source, valuesAreTargets) => Object.fromEntries(
      Object.entries(source || {}).map(([id, value]) => [
        this.publicIdOf(id), valuesAreTargets && value !== 'skip' ? this.publicIdOf(value) : value,
      ])
    );
    // 带 signups / votes，让每个玩家都能看到「谁上警、谁警下、谁投了谁」
    return { holder: b.holder ? this.publicIdOf(b.holder) : null,
      holderName: b.holder ? this.nameOf(b.holder) : null,
      candidates: (b.candidates || []).map(id => this.publicIdOf(id)),
      signups: publicMap(b.signups, false), votes: publicMap(b.votes, true),
      revote: b.revote || 0 };
  }
  /** 票型紧凑文本（座位号）：3→5 4→5 6→弃；tally: 5号2票 */
  ballotText(votesMap) {
    const parts = [], cnt = {};
    for (const [id, t] of Object.entries(votesMap || {})) {
      const vs = this.players.get(id)?.seat ?? '?';
      if (t === 'skip') { parts.push(vs + '→弃'); continue; }
      const tp = this.players.get(t);
      const ts = tp ? tp.seat : '?';
      parts.push(vs + '→' + ts);
      cnt[ts] = (cnt[ts] || 0) + 1;
    }
    const tally = Object.entries(cnt).sort((a, b) => b[1] - a[1])
      .map(([s, n]) => s + '号' + n + '票').join(' ');
    return { line: parts.join('  '), tally };
  }
  broadcastBadge(extra = {}) {
    this.broadcast({ t: 'ww_badge', ...this.badgeState(), ...extra });
  }
  enterBadgeSignup() {
    this.phase = 'badge';
    this.badge.signups = {};
    this.badge.candidates = [];
    this.broadcastSeats();
    this.broadcast({ t: 'ww_phase', phase: 'badge', step: 'signup', day: this.dayNo,
      badge: this.badgeState(), deadline: Date.now() + T.badgeSignup });
    this.say('🛡 警长竞选开始：想上警的玩家请点「上警」，不想上警点「不上警」。', 'system');
    const ids = this.aliveIds();
    const token = {};
    this.prompt = { act: 'badge_signup', ids, token };
    this.later(() => {
      if (!this.prompt || this.prompt.token !== token) return;
      this.prompt = null;
      this.resolveBadgeSignup();
    }, T.badgeSignup);
  }
  badgeAction(p, m) {
    const me = this.players.get(p.id);
    if (!me || !me.alive) return { err: '你已出局' };
    const act = this.prompt && this.prompt.act;
    if (act === 'badge_signup' && this.phase === 'badge' && m.act === 'signup') {
      if (this.badge.signups[p.id] !== undefined) return { err: '你已经选择过了' };
      this.badge.signups[p.id] = !!m.signup;
      this.say(`${me.name} ${m.signup ? '选择上警' : '放弃上警'}`, 'system');
      // 立刻把「谁上警谁警下」推给所有客户端，中间显示板与座位角标同步刷新
      this.broadcastBadge({ step: 'signup_progress' });
      this.broadcastSeats();
      if (this.aliveIds().every(id => this.badge.signups[id] !== undefined)) {
        this.prompt = null;
        this.resolveBadgeSignup();
      }
      return { ok: true };
    }
    if (act === 'badge_vote' && this.phase === 'badge_vote' && m.act === 'vote') {
      if (this.badge.candidates.includes(p.id)) return { err: '候选人不能投票' };
      if (this.badge.votes[p.id] !== undefined) return { err: '你已经投过警徽票了' };
      if (m.target !== 'skip' && !this.badge.candidates.includes(m.target))
        return { err: '目标无效' };
      this.badge.votes[p.id] = m.target;
      this.say(`${me.name} 已投警徽票`, 'system');
      // 警徽票投出即广播进度，玩家能看到「已投 X/Y」和实时票型
      const badgeDetail = Object.entries(this.badge.votes).map(([id, t]) => ({
        name: this.nameOf(id), target: t === 'skip' ? '弃票' : this.nameOf(t),
      }));
      this.broadcastBadge({ step: 'vote_progress', detail: badgeDetail,
        ballot: this.ballotText(this.badge.votes),
        count: Object.keys(this.badge.votes).length });
      const voters = this.aliveIds().filter(id => !this.badge.candidates.includes(id));
      if (voters.every(id => this.badge.votes[id] !== undefined)) {
        this.prompt = null;
        this.resolveBadgeVote();
      }
      return { ok: true };
    }
    if (act === 'badge_transfer' && this.phase === 'badge_transfer' && m.act === 'transfer') {
      if (p.id !== this.badge.holder) return { err: '只有现任警长能移交警徽' };
      const target = m.destroy ? null : m.target;
      if (target && !this.aliveIds().includes(target)) return { err: '目标无效' };
      this.badge.holder = target || null;
      this.badge.transferDone = true;
      this.prompt = null;
      this.say(target ? `🛡 警徽移交给 ${this.nameOf(target)}` : '🛡 警长选择撕毁警徽', 'system');
      this.broadcastBadge({ step: 'done' });
      this.broadcastSeats();
      this.afterDeath();
      return { ok: true };
    }
    return { err: '现在不是警长操作时间' };
  }
  resolveBadgeSignup() {
    this.badge.candidates = this.aliveIds().filter(id => this.badge.signups[id]);
    this.broadcastBadge({ step: 'signup_done' });
    if (!this.badge.candidates.length) {
      this.say('无人上警，本局不设警长。', 'system');
      this.badge.done = true;
      this.toSpeech();
      return;
    }
    if (this.badge.candidates.length === 1) {
      this.badge.holder = this.badge.candidates[0];
      this.badge.done = true;
      this.say(`只有 ${this.nameOf(this.badge.holder)} 上警，自动当选警长。`, 'system');
      this.broadcastBadge({ step: 'done' });
      this.broadcastSeats();
      this.toSpeech();
      return;
    }
    this.enterBadgeSpeech();
  }
  enterBadgeSpeech() {
    this.phase = 'badge_speech';
    this.broadcastSeats();
    this.broadcast({ t: 'ww_phase', phase: 'badge_speech', day: this.dayNo,
      candidates: this.badge.candidates.map(id => ({ id, name: this.nameOf(id),
        seat: this.players.get(id)?.seat })), deadline: Date.now() + T.badgeSpeech });
    this.say('🗣 竞选发言开始：请候选人依次发言，其他人安静听。', 'system');
    this.later(() => {
      if (this.phase !== 'badge_speech') return;
      this.enterBadgeVote();
    }, T.badgeSpeech);
  }
  enterBadgeVote() {
    this.phase = 'badge_vote';
    this.badge.votes = {};
    this.broadcast({ t: 'ww_phase', phase: 'badge_vote', day: this.dayNo,
      badge: this.badgeState(), deadline: Date.now() + T.badgeVote });
    this.say('🛡 请非候选人投出警徽票，候选人不能投票。', 'system');
    const voters = this.aliveIds().filter(id => !this.badge.candidates.includes(id));
    const token = {};
    this.prompt = { act: 'badge_vote', ids: voters, token };
    this.later(() => {
      if (!this.prompt || this.prompt.token !== token) return;
      this.prompt = null;
      this.resolveBadgeVote();
    }, T.badgeVote);
  }
  resolveBadgeVote() {
    // 警徽票型进历史：玩家之后能在「票型记录」里回看这一轮谁投了谁
    const badgeDetail = Object.entries(this.badge.votes).map(([id, t]) => ({
      name: this.nameOf(id), target: t === 'skip' ? '弃票' : this.nameOf(t),
    }));
    this.voteHistory.push({ day: this.dayNo, kind: 'badge', detail: badgeDetail,
      ballot: this.ballotText(this.badge.votes),
      result: this.badge.revote > 0 ? 'PK 重投' : null });
    const count = {};
    for (const [id, t] of Object.entries(this.badge.votes)) {
      if (t !== 'skip') count[t] = (count[t] || 0) + 1;
    }
    let top = null, topN = 0, tied = [];
    for (const [id, n] of Object.entries(count)) {
      if (n > topN) { top = id; topN = n; tied = [id]; }
      else if (n === topN) tied.push(id);
    }
    if (topN === 0 || tied.length === 1) {
      this.badge.holder = top;
      this.badge.done = true;
      this.say(top ? `🛡 ${this.nameOf(top)} 当选警长。` : '警徽票全部弃票，本局无警长。', 'system');
      this.broadcastBadge({ step: 'done', detail: badgeDetail });
      this.broadcastSeats();
      this.toSpeech();
      return;
    }
    this.badge.revote++;
    if (this.badge.revote > 1) {
      this.badge.holder = null;
      this.badge.done = true;
      this.say('警徽投票再次平票，警徽被撕毁，本局无警长。', 'system');
      this.broadcastBadge({ step: 'done', detail: badgeDetail });
      this.toSpeech();
      return;
    }
    this.badge.candidates = tied;
    this.badge.votes = {};
    this.say(`警徽投票平票，${tied.map(id => this.nameOf(id)).join('、')} 进入 PK 发言后重投。`, 'system');
    this.enterBadgeSpeech();
  }
  enterBadgeTransfer() {
    this.phase = 'badge_transfer';
    const holder = this.badge.holder;
    this.broadcast({ t: 'ww_phase', phase: 'badge_transfer', day: this.dayNo,
      badge: this.badgeState(), deadline: Date.now() + T.badgeTransfer });
    if (!holder || !this.players.get(holder)?.alive) {
      this.badge.transferDone = true;
      this.say('原警长已无法移交警徽，警徽作废。', 'system');
      this.broadcastBadge({ step: 'done' });
      this.afterDeath();
      return;
    }
    this.say(`🛡 ${this.nameOf(holder)} 请移交警徽或选择撕毁。`, 'system');
    const token = {};
    this.prompt = { act: 'badge_transfer', ids: [holder], token };
    this.later(() => {
      if (!this.prompt || this.prompt.token !== token) return;
      this.prompt = null;
      this.badge.transferDone = true;
      this.say('警长超时未移交，警徽作废。', 'system');
      this.broadcastBadge({ step: 'done' });
      this.afterDeath();
    }, T.badgeTransfer);
  }

  // ------------------------------------------------------------ 猎人开枪
  processHunt() {
    const id = this.pendingHunts.shift();
    const hunter = this.players.get(id);
    if (!hunter || hunter.huntDone || !this.aliveIds().length) { this.afterDeath(); return; }
    hunter.huntDone = true;
    this.note(`猎人 ${hunter.name} 开枪`);
    this.phase = 'hunt';
    this.say(`💥 ${hunter.name} 开枪了！`, 'system');
    this.ask([id], 'hunt', '【猎人】开枪带走一名玩家',
      this.nightTargets(id), () => this.afterDeath());
  }

  huntAction(p, m) {
    if (this.phase !== 'hunt' || !this.prompt || this.prompt.act !== 'hunt' ||
        !this.prompt.ids.includes(p.id)) return { err: '现在不能开枪' };
    // 幂等：一次死亡只能开一枪，掉线重连/重复点击不会带走第二个人
    if (this.huntResolved) return { err: '你已经开过枪了' };
    const target = m.target;
    if (!this.prompt.targets.includes(target)) return { err: '目标无效' };
    // 目标校验通过后才落锁：无效目标仍允许重新选择
    this.huntResolved = true;
    const victim = this.killPlayer(target, '被猎人射杀');
    this.note(`猎人带走了 ${this.nameOf(target)}`);
    this.say(`💥 ${this.nameOf(target)} 被猎人带走`, 'system');
    this.prompt = null;
    this.broadcastSeats();
    if (this.checkWin()) return { ok: true };
    if (this.pendingHunts.length) this.processHunt();
    else this.afterDeath();
    return { ok: true };
  }

  // ------------------------------------------------------------ 白天 / 发言 / 投票
  toSpeech() {
    if (this.phase === 'gameover') return;
    this.cancelTimers();
    this.phase = 'speech';
    this.broadcastSeats();
    // 发言起点和方向每局/每天重新随机：从谁开始、顺时针还是逆时针都不能预判。
    const alive = this.alivePlayers();
    const startIdx = alive.length ? crypto.randomInt(alive.length) : 0;
    const dir = alive.length && crypto.randomInt(2) === 0 ? 1 : -1;
    const dirName = dir === 1 ? '顺时针' : '逆时针';
    const order = [];
    for (let k = 0; k < alive.length; k++) {
      const idx = ((startIdx + dir * k) % alive.length + alive.length) % alive.length;
      const p = alive[idx];
      order.push({ publicId: this.publicIdOf(p.id), name: p.name, seat: p.seat });
    }
    // 警长固定末位发言（参考 Wolfcha / MIT 项目规则）
    const holder = this.badge && this.badge.holder;
    const hi = order.findIndex(p => p.publicId === this.publicIdOf(holder));
    if (hi >= 0 && hi < order.length - 1) order.push(order.splice(hi, 1)[0]);
    const first = order[0];
    const speechOrder = first ? {
      startSeat: first.seat, startName: first.name,
      direction: dirName, order: order.map(p => p.seat),
      text: `本轮发言从 ${first.seat} 号 ${first.name} 开始，${dirName}依次发言`,
    } : null;
    const notice = `—— 第 ${this.dayNo} 天 —— ${speechOrder ? speechOrder.text + '。' : ''}狼人可在投票前自爆`;
    this.say(notice, 'system');
    this.broadcast({ t: 'ww_phase', phase: 'speech', day: this.dayNo,
      order, speechOrder, duration: T.speech });
    // 发言阶段超时自动开票；房主可提前开票
    this.later(() => this.beginVote(), T.speech);
  }

  speak(p, text) {
    // exiled 阶段只允许被放逐者说遗言；其他存活者要等天亮/下一轮发言
    const exiledWord = this.phase === 'exiled' && p.id === this.exiledLastwordId;
    if (this.phase === 'exiled' && !exiledWord) return { err: '现在是放逐遗言时间' };
    if (!['speech', 'vote', 'lastword', 'dawn', 'exiled', 'badge_speech'].includes(this.phase))
      return { err: '现在是夜晚，不能发言' };
    const me = this.players.get(p.id);
    const nightWord = this.phase === 'lastword' && this.deathNote.some(d => d.id === p.id);
    if (!me || (!me.alive && !nightWord && !exiledWord)) return { err: '你已出局' };
    // 遗言阶段只有死者能说：存活者此时插话会扰乱"请死者留下遗言"的流程
    if (this.phase === 'lastword' && !nightWord) return { err: '现在是死者遗言时间' };
    const t = String(text || '').slice(0, 200);
    if (!t) return { err: '内容为空' };
    const kind = this.phase === 'badge_speech' ? 'badge'
      : (this.phase === 'lastword' || exiledWord) ? 'lastword' : 'speak';
    this.broadcast({ t: 'ww_speech', from: me.name, text: t, kind,
      seat: me.seat, day: this.dayNo });
    return { ok: true };
  }

  /**
   * 狼人密语：只发给存活狼人，其他身份（含旁观者）永远收不到。
   * 白天也允许打字商量，但语音只在夜晚开放（见 wolfVoice）。
   */
  wolfChat(p, text) {
    const me = this.players.get(p.id);
    if (!me || me.role !== 'werewolf') return { err: '只有狼人可以使用狼人密语' };
    if (!me.alive) return { err: '你已出局' };
    if (this.phase === 'lobby' || this.phase === 'gameover') return { err: '对局未进行中' };
    const t = String(text || '').trim().slice(0, 200);
    if (!t) return { err: '内容为空' };
    const mates = this.alivePlayers().filter(x => x.role === 'werewolf');
    for (const m of mates) {
      this.sendTo(m.id, { t: 'ww_wolf_chat', from: me.name, fromPublicId: this.publicIdOf(me.id),
        seat: me.seat, text: t, phase: this.phase, day: this.dayNo });
    }
    this.note(`狼人密语 ${me.name}: ${t}`);
    return { ok: true, count: mates.length };
  }

  /** 夜间狼人语音信令：服务端核验双方身份与阶段，只转发给狼队友 */
  wolfVoice(p, to, data) {
    const me = this.players.get(p.id);
    if (!me || me.role !== 'werewolf' || !me.alive) return { err: '只有存活狼人能开启夜间语音' };
    if (this.phase !== 'night') return { err: '狼人语音只在夜晚开放' };
    const tgt = this.players.get(to);
    if (!tgt || tgt.role !== 'werewolf' || !tgt.alive) return { err: '目标不是存活狼队友' };
    const d = data && typeof data === 'object' ? data : {};
    this.sendTo(to, { t: 'signal', channel: 'wolf', from: this.publicIdOf(p.id), data: d });
    return { ok: true };
  }

  /** 夜间狼人说话状态（光圈）：只广播给存活狼人，好人/旁观者收不到 */
  wolfVoiceState(p, on, level) {
    const me = this.players.get(p.id);
    if (!me || me.role !== 'werewolf' || !me.alive) return { err: '只有存活狼人能广播夜间说话状态' };
    if (this.phase !== 'night') return { err: '狼人语音只在夜晚开放' };
    const msg = { t: 'voice_state', publicId: this.publicIdOf(p.id), name: me.name,
      on: !!on, level: Math.max(0, Math.min(100, Math.trunc(Number(level) || 0))),
      channel: 'wolf' };
    const payload = JSON.stringify(msg);
    for (const [id, x] of this.players) {
      if (x.role !== 'werewolf' || !x.alive) continue;
      const mbr = this.room.members.get(id);
      if (mbr && mbr.ws.readyState === 1) mbr.ws.send(payload);
    }
    return { ok: true };
  }

  suicide(p) {
    const me = this.players.get(p.id);
    if (!me || !me.alive || me.role !== 'werewolf') return { err: '只有存活狼人可以自爆' };
    if (this.phase !== 'speech') return { err: '现在不能自爆（仅在发言阶段可自爆）' };
    this.cancelTimers();
    me.alive = false;
    me.deadHow = '自爆';
    this.note(`狼人 ${me.name} 自爆`);
    this.say(`🔥 ${me.name} 自爆了！身份是狼人，立刻进入夜晚。`, 'system');
    this.broadcastSeats();
    if (this.checkWin()) return { ok: true };
    this.enterNight();
    return { ok: true };
  }

  beginVote() {
    if (this.phase !== 'speech') return { err: '还没到投票时间' };
    this.cancelTimers();
    this.phase = 'vote';
    this.votes = {};
    this.broadcastSeats();
    this.say('📢 开始投票，每人一票，可以弃票', 'system');
    const alive = this.alivePlayers();
    this.broadcast({ t: 'ww_phase', phase: 'vote', day: this.dayNo });
    for (const p of alive) {
      this.sendTo(p.id, { t: 'ww_prompt', act: 'vote', hint: '请选择要放逐的玩家（可弃票）',
        targets: this.nightTargets(p.id), deadline: Date.now() + T.prompt });
    }
    this.prompt = { act: 'vote', ids: alive.map(p => p.id), targets: alive.map(p => p.id),
      onTimeout: () => this.tally() };
    this.later(() => {
      if (this.prompt && this.prompt.act === 'vote') { this.prompt = null; this.tally(); }
    }, T.prompt);
    return { ok: true };
  }

  /** 广播实时放逐票型：detail=[{name,target}]，count=已投/应投，客户端据此画中间显示板 */
  broadcastVoteProgress() {
    const detail = Object.entries(this.votes).map(([id, t]) => ({
      name: this.nameOf(id), target: t === 'skip' ? '弃票' : this.nameOf(t),
    }));
    const tallyMap = {};
    for (const [id, t] of Object.entries(this.votes)) {
      const w = (this.badge && this.badge.holder === id) ? 1.5 : 1;
      tallyMap[t] = (tallyMap[t] || 0) + w;
    }
    this.broadcast({ t: 'ww_vote_progress', day: this.dayNo,
      detail, tally: tallyMap, ballot: this.ballotText(this.votes),
      count: Object.keys(this.votes).length, total: this.aliveIds().length });
  }

  castVote(p, target) {
    if (this.phase !== 'vote') return { err: '不在投票阶段' };
    const me = this.players.get(p.id);
    if (!me || !me.alive) return { err: '你已出局' };
    // 一人一票：不守规则的玩家重复投票/改票一律拒绝
    if (this.votes[p.id] !== undefined) return { err: '你已经投过票了' };
    // 只校验目标是存活玩家。自投在标准规则里只是一张废票（自己消耗一次放逐权），
    // 不构成作弊，且既有测试/客户端会构造自投场景，不能一刀切拒绝。
    if (target !== 'skip' && !this.aliveIds().includes(target)) return { err: '目标无效' };
    this.votes[p.id] = target;
    this.note(`投票 ${me.name} -> ${target === 'skip' ? '弃票' : this.nameOf(target)}`);
    this.say(`${me.name} 已投票`, 'system');
    // 放逐票型公开：投一票就推一次实时票型，中间显示板同步「谁投了谁」
    this.broadcastVoteProgress();
    const aliveIds = this.aliveIds();
    if (aliveIds.every(id => this.votes[id] !== undefined)) {
      if (this.prompt) this.prompt = null;
      this.tally();
    }
    return { ok: true };
  }

  tally() {
    if (this.phase !== 'vote') return;
    this.cancelTimers();
    this.phase = 'exiled';
    this.prompt = null;
    const count = {};
    // 票一旦合法投出就生效：投完票才断线的玩家，其票依然计入结果。
    // 旧逻辑会把这类票丢掉，等于让掉线玩家自动弃票，可被用来操控放逐。
    for (const [id, t] of Object.entries(this.votes)) {
      // 警长归票按 1.5 票计（参考 Wolfcha / MIT 项目）
      count[t] = (count[t] || 0) + (this.badge && this.badge.holder === id ? 1.5 : 1);
    }
    let top = null, topN = 0, tie = false;
    for (const [id, n] of Object.entries(count)) {
      if (n > topN) { top = id; topN = n; tie = false; }
      else if (n === topN) tie = true;
    }
    const exiled = (!tie && top && top !== 'skip') ? this.players.get(top) : null;
    if (exiled) this.killPlayer(exiled.id, '被投票处决');
    const detail = Object.entries(this.votes).map(([id, t]) => ({
      name: this.nameOf(id), target: t === 'skip' ? '弃票' : this.nameOf(t),
    }));
    this.voteHistory.push({ day: this.dayNo, kind: 'exiled', detail,
      ballot: this.ballotText(this.votes), result: exiled ? exiled.name : null });
    this.note(`开票 最高票=${topN} 平票=${tie} 出局=${exiled?.name || '无'}`);
    this.broadcastSeats();
    // 放逐结果只公布「谁出局」，身份留到终局统一揭晓（旁观者也在听）
    this.broadcast({ t: 'ww_phase', phase: 'exiled', day: this.dayNo,
      exiled: exiled ? { publicId: this.publicIdOf(exiled.id), name: exiled.name } : null,
      tie, detail, history: this.voteHistory });
    if (exiled) {
      this.say(`🗳 ${exiled.name} 被放逐。`, 'system');
    } else {
      this.say('平票或全员弃票，今天无人出局。', 'system');
    }
    this.votes = {};
    if (exiled) {
      // 与天亮死者一致：被放逐者也有一次遗言窗口（服务端发 prompt，客户端屏幕内输入）。
      // phase 仍保持 exiled，兼容「开票即 exiled」的阶段语义与既有测试。
      this.exiledLastwordId = exiled.id;
      this.sendTo(exiled.id, { t: 'ww_prompt', act: 'lastword',
        hint: '请发表放逐遗言（12 秒）', targets: [], deadline: Date.now() + T.lastword });
    }
    const proceedAfterExile = () => {
      this.exiledLastwordId = null;
      if (this.phase === 'gameover') return;
      if (this.pendingHunts.length) {
        // 放逐的是猎人时先开枪，再判定屠边/入夜
        this.processHunt();
      } else {
        if (this.checkWin()) return;
        this.toSpeechOrNight();
      }
    };
    this.later(proceedAfterExile, exiled ? T.lastword : T.exiled);
  }

  toSpeechOrNight() {
    if (this.phase === 'gameover') return;
    // 处决后若有猎人开枪先处理
    if (this.pendingHunts.length) { this.processHunt(); return; }
    // 标准流程：白天投票结束即入夜。此前错误地回到发言阶段，
    // 平票/弃票时会无限重复「发言→投票」，整局永远无法结算。
    this.enterNight();
  }

  // ------------------------------------------------------------ 胜负 / 掉线
  /**
   * 屠边判定：
   *  - 狼人全出局 → 好人胜
   *  - 神职（预言家/女巫/猎人）全出局 或 平民全出局 → 狼人胜
   * 不要求杀光所有玩家。只有开局存在的阵营才参与“全灭”判断。
   */
  checkWin() {
    if (this.phase === 'gameover') return true;
    // 大厅掉线/未开局不能触发结算：否则一个人离开空房也会误判胜负
    if (this.phase === 'lobby') return false;
    const alive = this.alivePlayers();
    const wolves = alive.filter(p => p.role === 'werewolf').length;
    const gods = alive.filter(p => GOD_ROLES.includes(p.role)).length;
    const villagers = alive.filter(p => p.role === 'villager').length;
    const base = this.roleCounts || {
      wolf: [...this.players.values()].filter(p => p.role === 'werewolf').length,
      god: [...this.players.values()].filter(p => GOD_ROLES.includes(p.role)).length,
      villager: [...this.players.values()].filter(p => p.role === 'villager').length,
    };
    const godsGone = base.god > 0 && gods === 0;
    const villagersGone = base.villager > 0 && villagers === 0;
    let winner = null;
    if (wolves === 0) winner = 'good';                    // 三狼全放逐
    else if (godsGone || villagersGone) winner = 'wolf';  // 屠神边 / 屠民边
    if (!winner) return false;
    this.phase = 'gameover';
    this.cancelTimers();
    this.prompt = null;
    this.note(`游戏结束 胜方=${winner}（狼=${wolves} 神=${gods} 民=${villagers}）`);
    const reveal = [...this.players.values()].map(p => ({
      name: p.name, role: p.role, roleName: this.roleName(p.role),
      alive: p.alive, seat: p.seat, deadHow: p.deadHow,
    }));
    this.broadcastSeats();
    const reason = winner === 'wolf'
      ? (godsGone ? '神职全部出局，狼人屠神边获胜！' : '平民全部出局，狼人屠民边获胜！')
      : '狼人已全部出局，好人获胜！';
    this.broadcast({ t: 'ww_phase', phase: 'gameover', winner, reveal, reason,
      text: winner === 'wolf' ? '🐺 狼人获胜！' : '🌙 好人获胜！' });
    // 积分榜结算：服务端权威，失败也给一半；早退/速退由离房路径标记
    this.settleScore(winner);
    // 用 later 而非裸 setTimeout：结算后 8 秒内「再来一局」会复用同一实例，
    // start()->enterNight()->cancelTimers() 会取消这个延时置空，避免新局被旧计时器摧毁。
    this.archiveAfter(8000);
    return true;
  }

  /** 终局后延时归档对局；start() 重开时会被 cancelTimers 取消 */
  archiveAfter(ms) {
    const room = this.room;
    this.later(() => { if (room.game === this && this.phase === 'gameover') {
      room.game = null; if (typeof roomListBroadcaster === 'function') roomListBroadcaster();
    } }, ms);
  }

  /** 积分榜结算：把胜负映射为阵营，交 wolf_score 服务端权威计分 */
  settleScore(winner) {
    if (!this.gameId) return;
    // 用纯对象传阵营，不传函数/Room 实例：事件可序列化、可队列化，
    // 玩家身份只在服务端确定，客户端无从伪造。
    const sides = {};
    for (const [id, p] of this.players) sides[id] = p.role === 'werewolf' ? 'wolf' : 'good';
    const room = this.room;
    events.emit('wolf_end', { gameId: this.gameId, winner, sides,
      roomId: room && room.id, playerCount: this.players.size,
      broadcast: (payload) => { if (room) room.broadcast(payload); } });
  }

  /**
   * 强制结束：仅房主/1号麦位可发起，且麦上超过3人离线或自行下座。
   * 此刻与正常终局一样，向全房间（含旁观者）公布所有真实身份。
   */
  forceEnd(id) {
    if (this.phase === 'lobby' || this.phase === 'gameover')
      return { err: '当前没有进行中的对局' };
    const seat1 = Array.isArray(this.room.seats) ? this.room.seats[0] : null;
    if (id !== this.host && id !== seat1)
      return { err: '只有房主或 1 号麦位玩家可以结束游戏' };
    const absent = [...this.players.values()].filter(p =>
      !this.room.members.has(p.id) ||
      (Array.isArray(this.room.seats) && !this.room.seats.includes(p.id))).length;
    const need = Math.max(3, Math.ceil(this.players.size * 0.3));
    if (absent <= need)
      return { err: `需要超过 ${need} 名玩家离线或下座才能结束（当前 ${absent} 人）` };
    this.phase = 'gameover';
    this.cancelTimers();
    this.prompt = null;
    this.note(`强制结束 离席=${absent}`);
    const reveal = [...this.players.values()].map(p => ({
      name: p.name, role: p.role, roleName: this.roleName(p.role),
      alive: p.alive, seat: p.seat, deadHow: p.deadHow,
    }));
    this.broadcastSeats(); // phase=gameover，身份在此时随座位快照公开
    this.broadcast({ t: 'ww_phase', phase: 'gameover', winner: 'abort', reveal,
      text: `🐺 游戏因 ${absent} 名玩家离线或离席提前结束，身份公布` });
    this.settleScore('abort'); // 强制结束按无效局处理，不计分
    this.archiveAfter(8000);
    return { ok: true };
  }

  onLeave(id) {
    const p = this.players.get(id);
    if (!p) return;
    const wasAlive = p.alive;
    if (wasAlive) {
      p.alive = false;
      p.deadHow = '离开房间';
      this.note(`${p.name} 中途离开`);
      this.say(`${p.name} 离开了房间`, 'system');
      // 积分反作弊：离房即标记逃跑；若在第1天夜晚/第1白天早死，标记为速退
      if (this.gameId) WolfScore.markEscape(this.gameId, id, this.dayNo <= 1);
      // 房主掉线：就地转移裁判主持权，不让整桌人被迫散场
      if (this.host === id) {
        const next = this.alivePlayers()[0];
        if (next) { this.host = next.id; this.note('主持权转移给 ' + next.name); }
      }
      this.broadcastSeats();
    }
    // 注意：猎人开枪提示的目标本身已经是「死亡」状态，旧逻辑在这里直接 return，
    // 导致掉线后提示挂着没人能操作，只能干等超时。因此提示清理不能只看 alive。
    if (this.prompt && this.prompt.ids.includes(id)) {
      const old = this.prompt;
      const ids = old.ids.filter(x => x !== id);
      if (ids.length === 0) {
        this.prompt = null;
        if (old.onTimeout) old.onTimeout(); // 全员掉线：立即超时推进，不空等
      } else {
        // 保留 act/targets/onTimeout/token，只去掉掉线者；超时器仍能在原窗口关闭该阶段
        this.prompt = { ...old, ids };
      }
    }
    // 投票阶段有人掉线：其已投出的票保留（tally 不再丢弃），
    // 若剩下的存活玩家都已投票，无需干等倒计时，立即开票。
    if (this.phase === 'vote' && this.prompt && this.prompt.act === 'vote') {
      const ids = this.aliveIds();
      if (ids.length && ids.every(x => this.votes[x] !== undefined)) {
        this.prompt = null;
        this.tally();
      }
    }
    this.pendingHunts = this.pendingHunts.filter(x => x !== id);
    if (this.phase !== 'gameover') this.checkWin();
  }
}
let roomListBroadcaster = () => {};
function setRoomListBroadcaster(fn) { if (typeof fn === 'function') roomListBroadcaster = fn; }

module.exports = WerewolfGame;
module.exports.setRoomListBroadcaster = setRoomListBroadcaster;
module.exports.ROLE_NAME = ROLE_NAME;
module.exports.ROLE_DESC = ROLE_DESC;
