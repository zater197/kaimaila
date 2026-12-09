/*
 * 麦位情绪目录：内容固定、服务端白名单、客户端只负责渲染。
 * 不接受客户端自带 emoji/文本，避免刷屏和跨端字体不一致。
 */
'use strict';

const CATALOG = Object.freeze([
  { id: 'happy', emoji: '😀', label: '开心', color: '#FFD166' },
  { id: 'laugh', emoji: '😂', label: '笑死', color: '#FFB703' },
  { id: 'love', emoji: '💗', label: '心动', color: '#FF6B9A' },
  { id: 'wow', emoji: '😮', label: '惊讶', color: '#8B7CFF' },
  { id: 'shy', emoji: '😊', label: '害羞', color: '#FF9F68' },
  { id: 'cry', emoji: '😭', label: '委屈', color: '#63B3ED' },
  { id: 'angry', emoji: '😤', label: '生气', color: '#F56565' },
  { id: 'think', emoji: '🤔', label: '思考', color: '#A78BFA' },
  { id: 'clap', emoji: '👏', label: '鼓掌', color: '#F6C453' },
  { id: 'party', emoji: '🎉', label: '庆祝', color: '#2DD4BF' },
  { id: 'fire', emoji: '🔥', label: '热烈', color: '#FF7849' },
  { id: 'sleepy', emoji: '😴', label: '困了', color: '#94A3B8' },
  { id: 'like', emoji: '👍', label: '赞', color: '#38BDF8' },
  { id: 'question', emoji: '❓', label: '疑问', color: '#60A5FA' },
  { id: 'cool', emoji: '😎', label: '酷', color: '#22D3EE' },
  { id: 'pray', emoji: '🙏', label: '拜托', color: '#C4B5FD' },
]);

const BY_ID = new Map(CATALOG.map(x => [x.id, x]));
const TTL_MS = 3200;
const MIN_INTERVAL_MS = 1200;
const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 30;

function get(id) { return BY_ID.get(String(id || '')) || null; }

function allow(session, now = Date.now()) {
  const times = (session.seatEmotionTimes || []).filter(t => now - t < WINDOW_MS);
  if (times.length >= MAX_PER_WINDOW) {
    session.seatEmotionTimes = times;
    return { ok: false, msg: '表情太密集了，请稍后再发' };
  }
  if (times.length && now - times[times.length - 1] < MIN_INTERVAL_MS) {
    session.seatEmotionTimes = times;
    return { ok: false, msg: '表情发送太快了，请稍等一下' };
  }
  times.push(now);
  session.seatEmotionTimes = times;
  return { ok: true };
}

function snapshot(item, now = Date.now()) {
  if (!item || !item.id || item.until <= now) return null;
  const def = get(item.id);
  if (!def) return null;
  return { id: def.id, emoji: def.emoji, color: def.color, at: item.at, until: item.until };
}

module.exports = { CATALOG, BY_ID, TTL_MS, get, allow, snapshot };
