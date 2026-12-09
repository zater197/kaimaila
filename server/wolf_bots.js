/*
 * 狼人杀 AI 陪玩：加入指定房间，按分配到的身份自主决策。
 * 用法：node wolf_bots.js <房间号> [人数=1] [名字序号起点=0]
 * 服务端「点一下加一个」每次 spawn 人数=1，并用名字序号保证多个 AI 不重名。
 */
'use strict';
const WebSocket = require('ws');
const ROOM = process.argv[2];
const COUNT = parseInt(process.argv[3] || '1', 10);
const NAME_OFFSET = parseInt(process.argv[4] || '0', 10);
// 仅用于本地演示：设置 DEMO_SPARE_NAME 后 AI 不会把该真人玩家列为技能/投票目标，
// 方便完整验证真人在发言阶段的文字/语音链路。正式运行不设置该变量。
const SPARE_NAME = process.env.DEMO_SPARE_NAME || '';
if (!ROOM) { console.error('用法: node wolf_bots.js <房间号> [人数] [名字序号]'); process.exit(1); }

const NAMES = ['AI·阿尔法', 'AI·布拉沃', 'AI·查理', 'AI·德尔塔', 'AI·艾cho',
               'AI·狐狸', 'AI·戈壁', 'AI·亨利', 'AI·艾薇', 'AI·朱莉',
               'AI·柯基', 'AI·麒麟', 'AI·白桦', 'AI·柠檬'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(i) {
    this.i = i; this.name = NAMES[i % NAMES.length];
    this.role = null; this.id = null; this.players = []; this.finds = [];
    this.saveUsed = false; this.poisonUsed = false;
  }
  start() {
    return new Promise(resolve => {
      const ws = new WebSocket(process.env.KM_BOT_URL || 'ws://127.0.0.1:3000');
      this.ws = ws;
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'hello', name: this.name }));
        ws.send(JSON.stringify({ t: 'room_join', roomId: ROOM }));
      });
      ws.on('message', raw => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        this.onMsg(m);
        if (m.t === 'welcome') { this.id = m.id; resolve(); }
      });
      ws.on('error', e => console.log(this.name, '连接失败', e.message));
    });
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  /** 警长流程：上警、投票、移交都用简单策略，保证少人局也能自动推进。 */
  onBadge(m) {
    if (m.t === 'ww_phase' && m.phase === 'badge' && m.step === 'signup') {
      // 神职和有查验结果的玩家更愿意上警；其他 AI 随机。
      const signup = ['seer', 'witch', 'hunter', 'guard'].includes(this.role) || Math.random() < 0.4;
      setTimeout(() => this.send({ t: 'ww_badge_action', act: 'signup', signup }), 300 + Math.random() * 700);
      return;
    }
    if (m.t === 'ww_phase' && m.phase === 'badge_vote') {
      const cands = m.badge?.candidates || [];
      const me = this.players.find(p => p.id === this.id);
      if (!me || !me.alive || cands.includes(this.id) || !cands.length) return;
      const target = cands[Math.floor(Math.random() * cands.length)];
      setTimeout(() => this.send({ t: 'ww_badge_action', act: 'vote', target }), 300 + Math.random() * 700);
      return;
    }
    if (m.t === 'ww_phase' && m.phase === 'badge_transfer' && m.badge?.holder === this.id) {
      const alive = this.players.filter(p => p.alive && p.id !== this.id);
      const target = alive.length ? alive[Math.floor(Math.random() * alive.length)].id : null;
      setTimeout(() => this.send({ t: 'ww_badge_action', act: 'transfer',
        target, destroy: !target }), 300 + Math.random() * 700);
    }
  }
  onMsg(m) {
    switch (m.t) {
      case 'ww_role':
        this.role = m.role;
        this.players = m.players;
        console.log(`  🎭 ${this.name}(${m.seat}号) = ${m.roleName}`);
        this.send({ t: 'ww_ready', ready: true });
        break;
      case 'ww_mates':
        console.log(`  🐺 ${this.name} 队友: ${(m.mates || []).map(x => x.name).join(',')}`);
        break;
      case 'ww_seats': this.players = m.players; break;
      case 'ww_check':
        this.finds.push({ name: m.target, isWolf: m.isWolf });
        console.log(`  🔮 ${this.name} 查 ${m.target} → ${m.isWolf ? '狼人' : '好人'}`);
        break;
      case 'ww_phase':
        if (m.phase === 'speech' || m.phase === 'badge_speech') {
          const me = this.players.find(p => p.id === this.id);
          if (me && me.alive) {
            const known = this.finds.find(x => x.isWolf);
            const prefix = m.phase === 'badge_speech' ? '【警上】' : '';
            this.send({ t: 'ww_speak', text: prefix + (known ? `查杀 ${known.name}！` :
              this.role === 'werewolf' ? '我村民，先听大家说' : '过，听发言') });
          }
        }
        if (m.t === 'ww_badge' || m.t === 'ww_phase') this.onBadge(m);
        if (m.phase === 'gameover') console.log(`  🏁 ${this.name}: ${m.text}`);
        break;
      case 'ww_badge': this.onBadge(m); break;
      case 'ww_prompt': this.act(m); break;
      case 'err': console.log(`  ⚠️ ${this.name}: ${m.msg}`); break;
    }
  }
  act(m) {
    const targets = m.targets || [];
    const pick = () => {
      // 随机选目标：旧实现固定取第一个候选（通常是 1 号真人座位），
      // 导致真人玩家每局先被刀/被投，既不公平也体验不到完整发言流程。
      let cand = targets.filter(t => t.id !== this.id);
      if (SPARE_NAME) {
        const spared = cand.filter(t => t.name !== SPARE_NAME);
        if (spared.length) cand = spared;
      }
      const arr = cand.length ? cand : targets;
      return arr[Math.floor(Math.random() * arr.length)]?.id || null;
    };
    switch (m.act) {
      case 'guard': {
        const cand = targets.filter(t => t.id !== (m.lastGuard || null));
        const arr = cand.length ? cand : targets;
        this.send({ t: 'ww_action', act: 'guard', target: arr[Math.floor(Math.random() * arr.length)]?.id });
        break;
      }
      case 'kill':
        this.send({ t: 'ww_action', act: 'kill', target: pick() }); break;
      case 'check':
        this.send({ t: 'ww_action', act: 'check', target: pick() }); break;
      case 'witch': {
        const save = !!m.victim && !this.saveUsed;
        const poison = !save && !this.poisonUsed && targets.length > 1;
        if (save) this.saveUsed = true;
        if (poison) this.poisonUsed = true;
        console.log(`  🧪 ${this.name} ${save ? '救人' : poison ? '毒人' : '不用药'}`);
        this.send({ t: 'ww_action', act: 'witch', save, poison: poison ? pick() : null });
        break;
      }
      case 'vote': {
        const known = this.finds.find(x => x.isWolf);
        const t = known ? targets.find(x => x.name === known.name)?.id : pick();
        this.send({ t: 'ww_vote', target: t || 'skip' }); break;
      }
      case 'hunt':
        this.send({ t: 'ww_hunt', target: pick() }); break;
      case 'lastword':
        this.send({ t: 'ww_speak', text: `${this.name} 遗言：注意投票` }); break;
    }
  }
}

(async () => {
  console.log(`派 ${COUNT} 个 AI 加入房间 ${ROOM}（手机玩家 + AI = ${COUNT + 1} 人）`);
  const bots = [];
  for (let i = 0; i < COUNT; i++) { const b = new Bot(NAME_OFFSET + i); await b.start(); bots.push(b); }
  console.log('AI 已就位，请在手机上点「准备」并由房主点「开始」');
  // 保持进程存活；Ctrl+C 退出
  await new Promise(() => {});
})();
