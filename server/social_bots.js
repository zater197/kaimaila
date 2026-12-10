/*
 * Explicitly labeled AI companion accounts.
 * They never generate fake follows, likes, comments, feed posts, gifts, or rankings.
 * They only answer a direct message started by the user, with the AI identity stated
 * in both the sender label and the message text.
 */
'use strict';

const PROFILES = [
  { id: 'bot_nuan', name: '小柔', tag: '狼人杀陪伴' },
  { id: 'bot_zhe', name: '阿哲', tag: '狼人杀助手' },
  { id: 'bot_tang', name: '糖糖', tag: '派对陪伴' },
  { id: 'bot_bei', name: '小北', tag: '夜聊陪伴' },
  { id: 'bot_xing', name: '阿星', tag: '方块助手' },
  { id: 'bot_lin', name: '林林', tag: '语音陪伴' },
];

const REPLIES = {
  wolf: [
    '狼人杀里可以先记录每个人的发言，再比较投票理由。',
    '预言家身份要不要公开，取决于局势和当前规则。',
    '我可以帮你复盘发言逻辑，但不能代替真人玩家参加对局。',
  ],
  tetris: [
    '方块对战可以先保持底部平整，再根据洞口安排消行。',
    '连击要看当前棋盘和模式；你也可以把局面描述给我一起分析。',
  ],
  default: [
    '我可以陪你聊聊，也能介绍开麦啦里的玩法。',
    '想找真人一起玩，可以去房间列表看看当前开放的房间。',
    '你可以继续问我玩法、房间或安全设置相关的问题。',
  ],
};

function pick(list, random) {
  return list[Math.floor(random() * list.length) % list.length];
}

function keywordKind(text) {
  const s = String(text || '');
  if (/狼人|预言家|女巫|猎人|投票|身份/.test(s)) return 'wolf';
  if (/方块|消行|俄罗斯|1v1|2v2|连击/.test(s)) return 'tetris';
  return 'default';
}

class SocialBots {
  constructor(options = {}) {
    this.enabled = options.enabled === true;

    this.sendToUser = options.sendToUser || (() => {});
    this.random = options.random || Math.random;
    this.later = options.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    this.replyState = new Map();
  }

  // AI accounts are available only when explicitly enabled by the operator.
  // There are no scheduled or unsolicited social actions.
  start() {}
  stop() {}

  list() {
    if (!this.enabled) return [];
    return PROFILES.map(profile => ({
      ...profile,
      bot: true,
      automated: true,
      accountLabel: 'AI陪伴',
    }));
  }

  isBot(id) {
    return PROFILES.some(profile => profile.id === String(id || ''));
  }

  profile(id) {
    return PROFILES.find(profile => profile.id === String(id || '')) || null;
  }

  // Retain protocol hooks so callers cannot accidentally reintroduce fake engagement.
  onConnect() {}
  onFollow() {}
  onMomentPost() {}

  receiveDM(from, targetId, text) {
    if (!this.enabled || !this.isBot(targetId) || !from || !from.id) return;
    const now = Date.now();
    let state = this.replyState.get(from.id);
    if (!state || now - state.windowStart > 60000) state = { windowStart: now, count: 0, last: 0 };
    if (now - state.last < 900 || state.count >= 12) return;
    state.last = now;
    state.count++;
    this.replyState.set(from.id, state);

    const bot = this.profile(targetId);
    const reply = pick(REPLIES[keywordKind(text)], this.random);
    this.later(() => {
      this.sendToUser(from.id, {
        t: 'dm',
        fromPublicId: bot.id,
        fromName: bot.name + ' · AI陪伴',
        fromAvatar: '',
        automated: true,
        accountLabel: 'AI陪伴',
        text: '我是 AI 陪伴账号，不是真人用户。' + reply,
        time: Date.now(),
      });
    }, 450 + Math.floor(this.random() * 900));
  }
}

module.exports = { SocialBots, PROFILES };
