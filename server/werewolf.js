/*
 * 狼人杀裁判引擎（服务器权威）
 * ============================
 * 规则来源：产品提供的规则图
 *  - 9 人标准局：1 预言家 / 1 女巫 / 1 猎人 / 3 狼人 / 3 村民
 *  - 夜晚：狼人袭击 → 预言家查验 → 女巫用药（解药/毒药各一次，同晚只能用一瓶，可自救）
 *  - 白天：公布死者 → 遗言 → 发言 → 投票（可弃票，平票无人出局）→ 处决 → 遗言
 *  - 猎人被刀/被投可开枪，被毒不能开枪
 *  - 狼人投票前可自爆，立刻入夜
 *  - 胜负（屠边）：三个狼人全部出局=好人胜；神职（预言家/女巫/猎人）全部出局
 *    或平民全部出局=狼人胜，不需要杀光所有人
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
} : {
  prompt: 25000,   // 单次技能/投票操作窗口
  lastword: 12000, // 遗言
  speech: 30000,   // 发言阶段（房主可提前开票）
  exiled: 3500,    // 处决结果展示
};

const ROLE_DESC = {
  werewolf: '夜晚与狼队友统一意见袭击一名玩家（可以自刀）。白天隐藏身份，误导好人。',
  seer: '夜晚查验一名玩家的真实身份，结果为「好人」或「狼人」。',
  witch: '有一瓶解药和一瓶毒药，各一次；同一晚只能用一瓶。可救被袭击者（含自己），可毒任意存活玩家。',
  hunter: '被狼人袭击或被投票处决时，可以开枪带走一名玩家；被毒死时技能不触发。',
  villager: '没有技能。白天积极发言、推理、投票放逐狼人。',
};
const ROLE_NAME = {
  werewolf: '狼人', seer: '预言家', witch: '女巫', hunter: '猎人', villager: '村民',
};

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
  alivePlayers() { return [...this.players.values()].filter(p => p.alive); }
  aliveIds() { return this.alivePlayers().map(p => p.id); }
  roleName(r) { return ROLE_NAME[r] || r; }

  publicPlayers() {
    return [...this.players.values()].map(p => ({
      id: p.id, name: p.name, seat: p.seat, alive: p.alive, ready: p.ready,
      avatar: typeof this.room.memberAvatar === 'function' ? this.room.memberAvatar(p.id) : '',
      dead: !p.alive, isHost: p.id === this.host,
      // 身份只在终局统一公布。中途出局也不公开：旁观者同样在收这个快照。
      role: this.phase === 'gameover' ? p.role : null,
    }));
  }
  broadcastSeats() {
    this.broadcast({ t: 'ww_seats', players: this.publicPlayers(),
      seats: typeof this.room.seatInfo === 'function' ? this.room.seatInfo() : [],
      host: this.host, phase: this.phase });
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
    this.broadcast({ t: 'ww_ready', id, ready: p.ready });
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
    if (ids.length < 4) return { err: '至少4人上麦才能开始狼人杀（最多9人）' };
    let bag;
    if (ids.length === 9) {
      bag = ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter',
             'villager', 'villager', 'villager'];
    } else {
      const n = ids.length;
      const wolves = Math.max(1, Math.floor(n / 3));
      const gods = n >= 8 ? ['seer', 'witch', 'hunter'] : (n >= 6 ? ['seer', 'witch'] : ['seer']);
      bag = [...Array(wolves).fill('werewolf'), ...gods,
             ...Array(Math.max(0, n - wolves - gods.length)).fill('villager')];
    }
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
      god: bag.filter(r => ['seer', 'witch', 'hunter'].includes(r)).length,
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
    this.dayNo = 0;                 // 重开必须从第 1 天起，不能沿用上一局的天数
    this.log = [];                  // 裁判日志按局隔离，避免跨局累积
    // 积分榜：开局登记（人数决定有效局时长门槛；我们房间暂不设密码=非加密）
    this.gameId = 'w' + Date.now() + crypto.randomInt(1000, 9999);
    WolfScore.begin({ gameId: this.gameId, startedAt: Date.now(), players: ids, private: false });
    this.note('开局 人数=' + ids.length + ' 配置=' + bag.join(','));
    this.say(`本局共 ${ids.length} 人上麦，身份已随机分配，请查看自己的身份牌。`, 'system');

    // 身份只发本人；狼人互认
    for (const p of this.players.values()) {
      this.sendTo(p.id, {
        t: 'ww_role', role: p.role, roleName: this.roleName(p.role),
        desc: ROLE_DESC[p.role], seat: p.seat, players: this.publicPlayers(),
      });
      if (p.role === 'werewolf') {
        this.sendTo(p.id, { t: 'ww_mates', mates: this.alivePlayers()
          .filter(x => x.role === 'werewolf').map(x => ({ id: x.id, name: x.name, seat: x.seat })) });
      }
    }
    this.enterNight();
    return { ok: true };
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
    return this.alivePlayers().filter(p => p.id !== excludeId).map(p => ({ id: p.id, name: p.name, seat: p.seat }));
  }

  nextNightStep() {
    if (this.phase !== 'night') return;
    const alive = this.alivePlayers();
    const wolves = alive.filter(p => p.role === 'werewolf');
    const seer = alive.find(p => p.role === 'seer');
    const witch = alive.find(p => p.role === 'witch');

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
    for (const id of ids) {
      this.sendTo(id, {
        t: 'ww_prompt', act, hint, targets,
        deadline: Date.now() + T.prompt, ...extra,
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
      this.sendTo(me.id, { t: 'ww_check', target: tgt.name, targetId: target,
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
    if (kill && !this.nightActions.save) {
      const p = this.killPlayer(kill, '被狼人袭击');
      if (p) dead.push(p);
    }
    const poison = this.nightActions.poison;
    if (poison) {
      const p = this.killPlayer(poison, '中毒身亡');
      if (p) dead.push(p);
    }
    // 天亮公告只带死者和死因，不带身份（身份终局才公布）
    this.deathNote = dead.map(p => ({ id: p.id, name: p.name, how: p.deadHow }));
    this.note(`第${this.dayNo}天 天亮 死者=${dead.map(p => p.name).join(',') || '无'}`);
    this.broadcastSeats();
    // saved/poisoned 只用于客户端播放用药特效，不带任何身份信息；老客户端忽略即可
    this.broadcast({ t: 'ww_phase', phase: 'dawn', day: this.dayNo, dead: this.deathNote,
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
    this.toSpeech();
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
      order.push({ id: p.id, name: p.name, seat: p.seat });
    }
    const first = order[0];
    const speechOrder = first ? {
      startSeat: first.seat, startName: first.name,
      direction: dirName, order: order.map(p => p.seat),
      text: `本轮发言从 ${first.seat} 号 ${first.name} 开始，${dirName}依次发言`,
    } : null;
    const notice = `—— 第 ${this.dayNo} 天 —— ${speechOrder ? speechOrder.text + '。' : ''}狼人可在投票前自爆`;
    this.say(notice, 'system');
    this.broadcast({ t: 'ww_phase', phase: 'speech', day: this.dayNo,
      order, speechOrder });
    // 发言阶段超时自动开票；房主可提前开票
    this.later(() => this.beginVote(), T.speech);
  }

  speak(p, text) {
    // exiled 阶段只允许被放逐者说遗言；其他存活者要等天亮/下一轮发言
    const exiledWord = this.phase === 'exiled' && p.id === this.exiledLastwordId;
    if (this.phase === 'exiled' && !exiledWord) return { err: '现在是放逐遗言时间' };
    if (!['speech', 'vote', 'lastword', 'dawn', 'exiled'].includes(this.phase))
      return { err: '现在是夜晚，不能发言' };
    const me = this.players.get(p.id);
    const nightWord = this.phase === 'lastword' && this.deathNote.some(d => d.id === p.id);
    if (!me || (!me.alive && !nightWord && !exiledWord)) return { err: '你已出局' };
    // 遗言阶段只有死者能说：存活者此时插话会扰乱"请死者留下遗言"的流程
    if (this.phase === 'lastword' && !nightWord) return { err: '现在是死者遗言时间' };
    const t = String(text || '').slice(0, 200);
    if (!t) return { err: '内容为空' };
    const kind = (this.phase === 'lastword' || exiledWord) ? 'lastword' : 'speak';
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
      this.sendTo(m.id, { t: 'ww_wolf_chat', from: me.name, fromId: me.id,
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
    this.sendTo(to, { t: 'signal', channel: 'wolf', from: p.id, data: d });
    return { ok: true };
  }

  /** 夜间狼人说话状态（光圈）：只广播给存活狼人，好人/旁观者收不到 */
  wolfVoiceState(p, on, level) {
    const me = this.players.get(p.id);
    if (!me || me.role !== 'werewolf' || !me.alive) return { err: '只有存活狼人能广播夜间说话状态' };
    if (this.phase !== 'night') return { err: '狼人语音只在夜晚开放' };
    const msg = { t: 'voice_state', uid: p.id, name: me.name,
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
      count[t] = (count[t] || 0) + 1;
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
    this.note(`开票 最高票=${topN} 平票=${tie} 出局=${exiled?.name || '无'}`);
    this.broadcastSeats();
    // 放逐结果只公布「谁出局」，身份留到终局统一揭晓（旁观者也在听）
    this.broadcast({ t: 'ww_phase', phase: 'exiled', day: this.dayNo,
      exiled: exiled ? { id: exiled.id, name: exiled.name } : null,
      tie, detail });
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
    const gods = alive.filter(p => ['seer', 'witch', 'hunter'].includes(p.role)).length;
    const villagers = alive.filter(p => p.role === 'villager').length;
    const base = this.roleCounts || {
      wolf: [...this.players.values()].filter(p => p.role === 'werewolf').length,
      god: [...this.players.values()].filter(p => ['seer', 'witch', 'hunter'].includes(p.role)).length,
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
    if (absent <= 3)
      return { err: `需要超过 3 名玩家离线或下座才能结束（当前 ${absent} 人）` };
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
