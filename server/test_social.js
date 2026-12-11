/* 社交协议端到端测试：在线用户 / 私聊 / 朋友圈发布与点赞 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');
const os = require('os');
const path = require('path');
const fs = require('fs');

// 3999 可能被本机微信插件占用；使用测试专用高位端口，避免把外部进程
// 的端口占用误判为社交协议回归失败。
const PORT = 43999;
const DATA_FILE = path.join(os.tmpdir(), 'kaimaila-social-' + process.pid + '-' + PORT + '.json');
const BACKUP_DIR = DATA_FILE + '.backups';
const legacySeedTexts = [
  '开麦啦里有谁一起玩狼人杀，晚上组个局～',
  '今天抽到了预言家，第一晚就验出狼人，太爽了 🎉',
  '有没有人一起海龟汤？我出题超难的。',
];
fs.writeFileSync(DATA_FILE, JSON.stringify({ moments: [
  ...legacySeedTexts.map((text, i) => ({ id: 'm' + (i + 1), from: 'seed' + i,
    name: '开麦啦玩家', text, time: Date.now() - (i + 1) * 3600000, likes: [], comments: [] })),
  { id: 'm10', from: 'history_author', name: '历史作者', text: '保留的历史动态',
    time: Date.now(), likes: [], comments: [] },
] }), 'utf8');
const srv = spawn('node', ['server.js'], { cwd: __dirname, env: { ...process.env,
  PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0', KM_DATA_FILE: DATA_FILE,
  KM_BACKUP_DIR: BACKUP_DIR,
  KM_SECURITY_LOG: path.join(os.tmpdir(), 'kaimaila-social-security-' + process.pid + '.jsonl'),
  KM_ALERT_LOG: path.join(os.tmpdir(), 'kaimaila-social-alerts-' + process.pid + '.jsonl'),
}, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + PORT + '/health');
      if (response.ok) return true;
    } catch (_) {}
    await sleep(50);
  }
  return false;
}
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; this.publicId = null; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'welcome' || m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) { this.waiters.splice(i, 1)[0].res(m); }
      else this.q.push(m);
    });
    this.send({ t: 'hello', name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 3000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(res => {
      const w = { pred, res };
      this.waiters.push(w);
      setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) { this.waiters.splice(k, 1); res(null); } }, ms);
    });
  }
  all(t) { return this.q.filter(m => m.t === t); }
  drop(t) { this.q = this.q.filter(m => m.t !== t); }
  close() { this.ws.close(); }
}

(async () => {
  if (!await waitHealth()) { srv.kill(); throw new Error('社交测试服务启动失败'); }
  const a = new Client(), b = new Client();
  await a.open('测试甲'); await b.open('测试乙');
  a.send({ t: 'moment_list' });
  const initialMoments = await a.wait(m => m.t === 'moment_list');
  check('旧虚构样例被清理且已有动态保留', !!initialMoments
      && initialMoments.moments.length === 1 && initialMoments.moments[0].id === 'm10');
  await sleep(200);
  const persistedMoments = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).moments;
  check('旧样例不会继续留在本机快照', persistedMoments.length === 1 && persistedMoments[0].id === 'm10');
  console.log('\n=== 在线用户 ===');
  a.send({ t: 'user_list' });
  const ul = await a.wait(m => m.t === 'user_list');
  check('user_list 返回在线用户', !!ul && ul.users.length >= 2);
  check('包含两名测试用户', ul && ul.users.some(u => u.name === '测试甲') && ul.users.some(u => u.name === '测试乙'));
  console.log('\n=== 关系中心 ===');
  a.send({ t: 'follow', to: b.id });
  const followAck = await a.wait(m => m.t === 'follow_ok');
  check('关注回包只带公开目标号', !!followAck && !!followAck.toPublicId && !Object.prototype.hasOwnProperty.call(followAck, 'to'));
  b.send({ t: 'notifications' });
  const followNotifications = await b.wait(m => m.t === 'notifications');
  const followNotice = followNotifications && followNotifications.items.find(x => x.kind === 'follow');
  check('关注通知只带公开发送者号', !!followNotice && !!followNotice.fromPublicId
      && !Object.prototype.hasOwnProperty.call(followNotice, 'from'));
  b.send({ t: 'follow', to: a.id });
  await b.wait(m => m.t === 'follow_ok');
  a.send({ t: 'relationship_hub' });
  const hub = await a.wait(m => m.t === 'relationship_hub');
  check('关系中心返回统一快照', !!hub && hub.counts.friends === 1);
  check('关系中心包含好友公开资料', !!hub && hub.friends.some(u => !u.id && u.publicId && u.name === '测试乙'));

  console.log('\n=== 私聊 ===');
  a.send({ t: 'dm_send', to: b.id, text: '你好，一起玩狼人杀吗？' });
  const got = await b.wait(m => m.t === 'dm');
  check('私聊送达对方', !!got && got.text.indexOf('狼人杀') >= 0);
  check('私聊只带公开发送者号', got && got.fromPublicId === a.publicId
      && !Object.prototype.hasOwnProperty.call(got, 'from') && got.fromName === '测试甲');

  console.log('\n=== 朋友圈 ===');
  a.send({ t: 'moment_post', text: '今天开麦啦真开心' });
  await sleep(200);
  const ml = await b.wait(m => m.t === 'moment_list');
  check('发布后广播到所有在线用户', !!ml);
  const mine = ml && ml.moments.find(x => x.text === '今天开麦啦真开心');
  check('新动态内容正确', !!mine && mine.name === '测试甲');
  check('动态作者只返回公开开麦号', !!mine && !!mine.fromPublicId
      && !Object.prototype.hasOwnProperty.call(mine, 'from'));
  b.send({ t: 'moment_like', id: mine.id });
  const ml2 = await a.wait(m => {
    if (m.t !== 'moment_list') return false;
    const x = m.moments.find(y => y.id === mine.id);
    return x && x.likes === 1;
  });
  const liked = ml2 && ml2.moments.find(x => x.id === mine.id);
  check('点赞计数更新', liked && liked.likes === 1);
  a.send({ t: 'notifications' });
  const likeNotifications = await a.wait(m => m.t === 'notifications');
  const likeNotice = likeNotifications && likeNotifications.items.find(x => x.kind === 'moment_like');
  check('点赞通知只带公开发送者号', !!likeNotice && !!likeNotice.fromPublicId
      && !Object.prototype.hasOwnProperty.call(likeNotice, 'from'));

  b.send({ t: 'moment_comment', id: mine.id, text: '一起玩一局吧' });
  const ml3 = await a.wait(m => {
    if (m.t !== 'moment_list') return false;
    const x = m.moments.find(y => y.id === mine.id);
    return x && Array.isArray(x.comments) && x.comments.length === 1;
  });
  const commented = ml3 && ml3.moments.find(x => x.id === mine.id);
  check('评论计数和内容更新', !!commented && commented.comments.length === 1
      && commented.comments[0].text === '一起玩一局吧');
  check('评论作者只返回公开开麦号', !!commented && !!commented.comments[0].fromPublicId
      && !Object.prototype.hasOwnProperty.call(commented.comments[0], 'from'));

  b.send({ t: 'moment_report', id: mine.id, reason: '骚扰辱骂', requestId: 'moment-report-1' });
  const reportAck = await b.wait(m => m.t === 'report_ok' && m.momentId === mine.id);
  check('动态举报回包绑定动态且有审核编号', !!reportAck && !!reportAck.reportId
      && reportAck.momentId === mine.id);
  check('动态举报回包不泄露内部用户号或原文', !!reportAck
      && !Object.prototype.hasOwnProperty.call(reportAck, 'from')
      && !Object.prototype.hasOwnProperty.call(reportAck, 'to')
      && !Object.prototype.hasOwnProperty.call(reportAck, 'text'));
  b.send({ t: 'moment_report', id: mine.id, reason: '骚扰辱骂', requestId: 'moment-report-1' });
  const duplicateReport = await b.wait(m => m.t === 'report_ok' && m.momentId === mine.id);
  check('重复举报请求幂等', !!duplicateReport && duplicateReport.duplicate === true
      && duplicateReport.reportId === reportAck.reportId);

  b.send({ t: 'block', to: a.id });
  const blockAck = await b.wait(m => m.t === 'block_ok');
  check('拉黑动态作者成功', !!blockAck && blockAck.blocked === true
      && blockAck.toPublicId === a.publicId);
  b.drop('moment_list');
  b.send({ t: 'moment_list' });
  const blockedList = await b.wait(m => m.t === 'moment_list');
  check('拉黑后动态从本人动态流消失', !!blockedList
      && !blockedList.moments.some(x => x.id === mine.id));
  b.send({ t: 'moment_like', id: mine.id });
  const blockedLike = await b.wait(m => m.t === 'err' && m.code === 'blocked');
  check('拉黑后不能点赞对方动态', !!blockedLike);
  b.send({ t: 'moment_comment', id: mine.id, text: '不应送达' });
  const blockedComment = await b.wait(m => m.t === 'err' && m.code === 'blocked');
  check('拉黑后不能评论对方动态', !!blockedComment);
  b.send({ t: 'unblock', to: a.id });
  const unblockAck = await b.wait(m => m.t === 'block_ok');
  check('解除拉黑后恢复动态关系', !!unblockAck && unblockAck.blocked === false);
  b.drop('moment_list');
  b.send({ t: 'moment_list' });
  const restoredList = await b.wait(m => m.t === 'moment_list');
  check('解除拉黑后动态重新可见', !!restoredList
      && restoredList.moments.some(x => x.id === mine.id));

  a.close(); b.close();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  srv.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
