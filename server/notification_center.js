/*
 * 服务端通知中心：点赞、评论、关注、礼物和运营事件统一入口。
 * 通知只保存必要的展示字段，禁止把密码、token、私聊原文放入通知。
 */
'use strict';

class NotificationCenter {
  constructor(state, maxPerUser = 100) {
    this.state = state || {};
    this.maxPerUser = Math.max(20, Math.min(500, Number(maxPerUser) || 100));
    if (!this.state.notifications || typeof this.state.notifications !== 'object') this.state.notifications = {};
    this.seq = Number(this.state.notificationSeq) || 1;
  }

  add(to, kind, data = {}) {
    const uid = String(to || '');
    if (!uid || uid.startsWith('bot_')) return null;
    const safe = {};
    for (const [key, value] of Object.entries(data || {})) {
      if (/password|token|secret|raw|authorization|private|text/i.test(key)) continue;
      if (value == null || typeof value === 'function') continue;
      safe[key] = typeof value === 'string' ? value.slice(0, 160) : value;
    }
    const item = { id: 'n' + (this.seq++), kind: String(kind || 'system').slice(0, 40),
      at: Date.now(), read: false, ...safe };
    if (!Array.isArray(this.state.notifications[uid])) this.state.notifications[uid] = [];
    this.state.notifications[uid].push(item);
    if (this.state.notifications[uid].length > this.maxPerUser) {
      this.state.notifications[uid].splice(0, this.state.notifications[uid].length - this.maxPerUser);
    }
    this.state.notificationSeq = this.seq;
    return item;
  }

  list(uid, limit = 50) {
    const rows = Array.isArray(this.state.notifications[String(uid || '')])
      ? this.state.notifications[String(uid || '')] : [];
    return rows.slice(-Math.max(1, Math.min(100, Number(limit) || 50))).reverse();
  }

  unreadCount(uid) { return this.list(uid, this.maxPerUser).filter(x => !x.read).length; }

  markRead(uid, id) {
    const rows = this.state.notifications[String(uid || '')] || [];
    for (const item of rows) if (!id || item.id === String(id)) item.read = true;
    return true;
  }
}

module.exports = NotificationCenter;
