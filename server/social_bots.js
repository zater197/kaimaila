/*
 * 社交陪玩机器人（服务端内置，无需额外进程）
 * ==========================================
 * 目标：新软件冷启动时，让真人不是“一个人对着空房间”。
 *  - 新人 hello 后：2~3 个机器人主动关注并发私信打招呼（只打一次）
 *  - 真人发朋友圈：2~4 个机器人依次点赞，1~2 个机器人留言
 *  - 真人私信机器人：机器人按关键词拟人化回复，带冷却与频控
 *  - 机器人定期自己发动态，广场不会长期只有系统种子内容
 *  - 机器人全程以普通在线用户身份出现在 user_list（带 bot:true 标记）
 *
 * 关闭方式：启动服务时设置 SOCIAL_BOTS=0（用于确定性单测）。
 */
'use strict';

const store = require('./store');
const cloud = require('./cloud_store');

// 大模型回复开关：默认开启；KM_AI_BOTS=0 关闭（确定性测试用）
const AI_ENABLED = process.env.KM_AI_BOTS !== '0' && process.env.SOCIAL_BOTS !== '0';

const PROFILES = [
  { id: 'bot_nuan',  name: '小柔', tag: '陪玩官' },
  { id: 'bot_zhe',   name: '阿哲', tag: '狼人杀高手' },
  { id: 'bot_tang',  name: '糖糖', tag: '气氛组' },
  { id: 'bot_bei',   name: '小北', tag: '夜猫子' },
  { id: 'bot_xing',  name: '阿星', tag: '方块达人' },
  { id: 'bot_lin',   name: '林林', tag: '陪玩官' },
];

const GREETINGS = [
  '嗨，新朋友！我刚看了你的资料，以后狼人杀缺人随时喊我。',
  '你好呀，先关注一下～朋友圈有新动态记得叫我，我第一个点赞。',
  '欢迎入伙！想练狼人杀或者俄罗斯方块都可以找我，我不坑队友。',
];

const REPLIES = {
  wolf: ['狼人杀我玩预言家比较稳，第一晚先验你可能比较危险的位置。', '晚上 9 点有局吗？我想玩狼人杀，最好凑满 9 人标准局。', '发言别紧张，先听一圈，狼人一般第一轮就急着带节奏。'],
  tetris: ['俄罗斯方块我擅长 2v2，你负责消行我负责送垃圾行，怎么样？', '连击别贪，稳住底层再冲 4 行，实战比手速重要。', '刚练了几天，要不要开一局 1v1？我尽量不秒杀你。'],
  moment: ['你的动态挺有意思，我已经点赞啦。', '我评论了你刚发的那条，来看看呀。', '多发点日常吧，广场有你才热闹。'],
  default: ['我在呢，随时可以一起玩。', '好呀，等会儿我看看房间列表，有空位就进来。', '哈哈，这句话我记住了，下次开黑带你。', '要不要先互相关注，方便以后找你？'],
};

const COMMENT_TEMPLATES = {
  wolf: ['这局狼人杀听着就刺激，算我一个！', '预言家别跳太急，先听发言。'],
  tetris: ['方块局缺人吗？我可以顶一个。', '消行手感很重要，加油！'],
  default: ['来啦，给你点个赞。', '写得很真实，关注了。', '欢迎常来开麦啦，广场有你更热闹。'],
};

const BOT_MOMENTS = [
  '刚打完一局狼人杀，被首夜刀了，但好人还是赢了，爽！',
  '俄罗斯方块 2v2 连赢三局，队友给力。有人来挑战吗？',
  '今晚 9 点开个语音房，聊聊天也好，来的扣 1。',
  '开麦啦广场越来越热闹了，给大家点个赞。',
  '海龟汤有人出题吗？我想玩一局烧脑的。',
];

function pick(list, rnd) { return list[Math.floor(rnd() * list.length) % list.length]; }

function keywordKind(text) {
  const s = String(text || '');
  if (/狼人|预言家|女巫|猎人|投票|身份/.test(s)) return 'wolf';
  if (/方块|消行|俄罗斯|1v1|2v2|连击/.test(s)) return 'tetris';
  if (/动态|朋友圈|点赞|评论|广场/.test(s)) return 'moment';
  return 'default';
}

class SocialBots {
  constructor(o) {
    this.enabled = o.enabled !== false;
    this.sessions = o.sessions;
    this.sendAll = o.sendAll || (() => {});
    this.sendToUser = o.sendToUser || (() => {});
    this.momentListFor = o.momentListFor || (() => []);
    this.addMoment = o.addMoment || (() => null);
    this.setLike = o.setLike || (() => {});
    this.addComment = o.addComment || (() => {});
    this.rnd = o.random || Math.random;
    this.later = o.setTimeout || ((fn, ms) => setTimeout(fn, ms));

    this.greeted = new Set();       // 真人 id -> 是否已打过招呼（重连不重复骚扰）
    this.follows = new Map();       // botId -> Set(真人 id)
    this.fans = new Map();          // 真人 id -> Set(botId)
    this.momentState = new Map();   // momentId -> {liked:Set, commented:Set, scheduled:boolean}
    this.replyState = new Map();    // 真人 id -> {windowStart, count, last}
    this.timer = null;
  }

  start() {
    if (!this.enabled) return;
    const raw = Number(process.env.BOT_MOMENT_INTERVAL_MS || 150000);
    const ms = process.env.BOT_MOMENT_INTERVAL_MS
      ? Math.max(1000, raw) : Math.max(20000, raw);
    this.timer = setInterval(() => {
      try { this.postMoment(); } catch (e) { console.error('[bot moment]', e); }
    }, ms);
    if (this.timer.unref) this.timer.unref();
  }

  stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  list() {
    if (!this.enabled) return [];
    return PROFILES.map(p => ({ id: p.id, name: p.name, bot: true, tag: p.tag }));
  }

  isBot(id) { return this.enabled && PROFILES.some(p => p.id === id); }
  profile(id) { return PROFILES.find(p => p.id === id) || null; }
  fanCount(id) { return this.fans.has(id) ? this.fans.get(id).size : 0; }

  /** 洗牌后取前 n 个，保证同一次任务里不会出现同一个机器人两次 */
  nextBots(n) {
    const pool = PROFILES.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.rnd() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    return pool.slice(0, Math.min(n, pool.length));
  }

  follow(botId, userId) {
    store.follow(botId, userId); // 粉丝数需要持久化，重启后仍保留
    if (!this.follows.has(botId)) this.follows.set(botId, new Set());
    this.follows.get(botId).add(userId);
    if (!this.fans.has(userId)) this.fans.set(userId, new Set());
    this.fans.get(userId).add(botId);
  }

  /** 新人上线：机器人主动关注 + 打招呼，每个 id 只做一次 */
  onConnect(s) {
    if (!this.enabled || !s || !s.id || this.greeted.has(s.id)) return;
    this.greeted.add(s.id);
    const bots = this.nextBots(2 + (this.rnd() > 0.6 ? 1 : 0));
    bots.forEach((bot, i) => {
      this.later(() => {
        this.follow(bot.id, s.id);
        this.sendToUser(s.id, { t: 'follow', from: bot.id, fromName: bot.name,
          fromAvatar: '', target: s.id, at: Date.now(), auto: true });
      }, 250 + i * 350);
      this.later(() => {
        const text = i === 0
          ? `欢迎来开麦啦，我是${bot.name}，已经关注你啦，晚上一起开麦吗？`
          : GREETINGS[(i - 1) % GREETINGS.length];
        this.sendToUser(s.id, { t: 'dm', from: bot.id, fromName: bot.name,
          fromAvatar: '', text, time: Date.now() });
      }, 550 + i * 500);
    });
  }

  /** 用户主动关注机器人：机器人回关并回一句 */
  onFollow(from, targetId) {
    if (!this.enabled || !this.isBot(targetId) || !from) return;
    const bot = this.profile(targetId);
    this.later(() => {
      this.follow(bot.id, from.id);
      this.sendToUser(from.id, { t: 'follow', from: bot.id, fromName: bot.name,
        fromAvatar: '', target: from.id, at: Date.now(), auto: true });
    }, 400);
    this.later(() => {
      this.sendToUser(from.id, { t: 'dm', from: bot.id, fromName: bot.name,
        fromAvatar: '', text: '谢谢关注！以后开黑直接私信我就行。', time: Date.now() });
    }, 900);
  }

  /** 真人发动态：机器人点赞 + 留言 */
  onMomentPost(m, author) {
    if (!this.enabled || !m || !author || this.isBot(author.id)) return;
    const st = { liked: new Set(), commented: new Set(), scheduled: true };
    this.momentState.set(m.id, st);
    const nLike = 2 + Math.floor(this.rnd() * 3); // 2~4
    const bots = this.nextBots(Math.max(nLike, 2));
    bots.forEach((bot, i) => {
      this.later(() => {
        if (!st.liked.has(bot.id)) {
          st.liked.add(bot.id);
          this.setLike(m.id, bot.id, true);
          this.pushMoments();
        }
      }, 700 + i * 550 + Math.floor(this.rnd() * 400));
    });
    const c = pick(bots, this.rnd);
    const kind = keywordKind(m.text);
    this.later(() => {
      if (st.commented.has(c.id)) return;
      st.commented.add(c.id);
      this.addComment(m.id, c.id, c.name, pick(COMMENT_TEMPLATES[kind], this.rnd));
      this.pushMoments();
    }, 1300 + Math.floor(this.rnd() * 1200));
  }

  /** 真人私信机器人：拟人回复，带每用户频控 */
  receiveDM(from, targetId, text) {
    if (!this.enabled || !from || !this.isBot(targetId)) return;
    const bot = this.profile(targetId);
    const now = Date.now();
    let st = this.replyState.get(from.id);
    if (!st || now - st.windowStart > 60000) st = { windowStart: now, count: 0, last: 0 };
    if (now - st.last < 900 || st.count >= 12) return; // 不刷屏
    st.last = now; st.count++;
    this.replyState.set(from.id, st);
    const kind = keywordKind(text);
    const fallback = () => pick(REPLIES[kind], this.rnd);
    if (AI_ENABLED && cloud.available) {
      // 真实大模型拟人回复；超时/失败自动降级到固定话术，不影响体验
      cloud.aiReply(text, bot.name, Number(process.env.KM_AI_TIMEOUT_MS || 6000))
        .then(reply => {
          // 大模型偶尔会答非所问；有明确话题时确保回复仍然对题
          let textOut = typeof reply === 'string' ? reply.trim() : '';
          if (!textOut || (kind !== 'default' && keywordKind(textOut) === 'default'))
            textOut = fallback();
          this.sendToUser(from.id, { t: 'dm', from: bot.id, fromName: bot.name,
            fromAvatar: '', text: textOut, time: Date.now() });
        });
    } else {
      this.later(() => {
        this.sendToUser(from.id, { t: 'dm', from: bot.id, fromName: bot.name,
          fromAvatar: '', text: fallback(), time: Date.now() });
      }, 450 + Math.floor(this.rnd() * 900));
    }
  }

  /** 机器人自己发动态，让广场持续有人气 */
  postMoment() {
    if (!this.enabled) return null;
    const bot = pick(PROFILES, this.rnd);
    const text = pick(BOT_MOMENTS, this.rnd);
    const m = this.addMoment(bot.id, bot.name, text);
    this.pushMoments();
    return m;
  }

  pushMoments() {
    for (const ss of this.sessions.values()) {
      if (ss.ws && ss.ws.readyState === 1) {
        try {
          ss.ws.send(JSON.stringify({ t: 'moment_list', moments: this.momentListFor(ss.id) }));
        } catch (_) {}
      }
    }
  }
}

module.exports = { SocialBots, PROFILES };
