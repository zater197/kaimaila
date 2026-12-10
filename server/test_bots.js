/* AI 陪伴账号策略：默认关闭、明确标记、无伪造社交互动，只答复主动私聊。 */
'use strict';
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const os = require('os');
const WebSocket = require('ws');

let PORT = 0;
let srv = null;
let pass = 0, fail = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (name, ok) => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(mode) {
  PORT = await freePort();
  const env = {
    ...process.env,
    PORT: String(PORT),
    KM_CLOUD: '0',
    KM_DATA_FILE: path.join(os.tmpdir(), 'kaimaila-ai-policy-' + process.pid + '-' + PORT + '.json'),
  };
  delete env.SOCIAL_BOTS;
  if (mode === 'enabled') env.SOCIAL_BOTS = '1';
  srv = spawn('node', ['server.js'], { cwd: __dirname, env, stdio: 'ignore' });
  await sleep(800);
}

async function stopServer() {
  if (!srv) return;
  const current = srv;
  srv = null;
  if (current.exitCode !== null) return;
  await new Promise(resolve => {
    current.once('exit', resolve);
    current.kill();
    setTimeout(resolve, 1500);
  });
}

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; }
  async open(name) {
    this.ws = new WebSocket('ws://127.0.0.1:' + PORT);
    await new Promise((resolve, reject) => { this.ws.once('open', resolve); this.ws.once('error', reject); });
    this.ws.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.t === 'hello_ok' || message.t === 'welcome') this.id = message.id;
      const index = this.waiters.findIndex(waiter => waiter.pred(message));
      if (index >= 0) this.waiters.splice(index, 1)[0].resolve(message);
      else this.q.push(message);
    });
    this.send({ t: 'hello', name });
    await this.wait(message => message.t === 'hello_ok');
  }
  send(message) { this.ws.send(JSON.stringify(message)); }
  wait(pred, timeout = 5000) {
    const index = this.q.findIndex(pred);
    if (index >= 0) return Promise.resolve(this.q.splice(index, 1)[0]);
    return new Promise(resolve => {
      const waiter = { pred, resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        const pending = this.waiters.indexOf(waiter);
        if (pending >= 0) { this.waiters.splice(pending, 1); resolve(null); }
      }, timeout);
    });
  }
  close() { if (this.ws) this.ws.close(); }
}

function containsBotContact(messages) {
  return messages.some(message =>
    ['follow', 'dm'].includes(message.t) && String(message.fromPublicId || '').startsWith('bot_'));
}

function verifyStoredBotIsolation() {
  process.env.KM_CLOUD = '0';
  process.env.SOCIAL_BOTS = '0';
  process.env.KM_DATA_FILE = path.join(os.tmpdir(), 'kaimaila-ai-policy-unit-' + process.pid + '.json');
  const store = require('./store');
  const Social = require('./social');
  const oldFollows = store.state.follows;
  const oldMoments = store.state.moments;
  try {
    store.state.follows = {
      human_a: ['target', 'bot_nuan'],
      bot_legacy: ['target'],
      target: ['bot_legacy'],
    };
    check('历史 AI 关注不计入真人粉丝数',
      store.followersOf('target').length === 1 && store.followersOf('target')[0] === 'human_a');
    check('历史 AI 关注不能构成真人关系',
      !store.isFollowing('bot_legacy', 'target') && !store.friendsOf('target').includes('bot_legacy'));

    store.state.moments = [
      { id: 'real_post', from: 'human_a', name: '真人', text: '真实动态', time: 1,
        likes: new Set(['friend_b', 'bot_legacy']),
        comments: [
          { from: 'friend_b', name: '真人好友', text: '真实评论' },
          { from: 'bot_legacy', name: '旧机器人', text: '旧机器人评论' },
        ], moderation: null },
      { id: 'bot_post', from: 'bot_legacy', name: '旧机器人', text: '旧机器人动态', time: 2,
        likes: new Set(), comments: [], moderation: null },
    ];
    const moments = Social.momentListFor('friend_b');
    const realPost = moments.find(moment => moment.id === 'real_post');
    check('历史 AI 点赞和评论不进入真人互动数',
      !!realPost && realPost.likes === 1 && realPost.comments.length === 1
        && realPost.comments[0].name === '真人好友');
    check('历史 AI 动态不会出现在真人动态流',
      !moments.some(moment => moment.id === 'bot_post'));
  } finally {
    store.state.follows = oldFollows;
    store.state.moments = oldMoments;
  }
}

(async () => {
  verifyStoredBotIsolation();
  console.log('\n=== 默认关闭 ===');
  await startServer('default');
  const newUser = new Client();
  await newUser.open('默认策略验收');
  newUser.send({ t: 'user_list' });
  const defaultList = await newUser.wait(message => message.t === 'user_list');
  check('未显式启用时列表不出现 AI 陪伴账号',
    !!defaultList && !(defaultList.users || []).some(user => user.bot || user.automated));
  newUser.send({ t: 'user_profile', publicId: 'bot_nuan' });
  const disabledBotProfile = await newUser.wait(message => message.t === 'user_profile_ok'
    && message.publicId === 'bot_nuan');
  check('即使隐藏入口，已知 AI 身份也不会被误标为真人',
    !!disabledBotProfile && disabledBotProfile.user.automated === true
      && disabledBotProfile.user.accountLabel === 'AI陪伴');
  await sleep(1100);
  check('新用户上线不会收到 AI 关注或私信', !containsBotContact(newUser.q));
  newUser.close();
  await stopServer();

  console.log('\n=== 显式启用且透明 ===');
  await startServer('enabled');
  const user = new Client();
  await user.open('AI策略验收');
  user.send({ t: 'user_list' });
  const list = await user.wait(message => message.t === 'user_list');
  const bots = list ? (list.users || []).filter(entry => entry.bot === true) : [];
  check('显式启用后提供 AI 陪伴入口', bots.length >= 3);
  check('每个入口均标记 automated 与 AI陪伴',
    bots.length >= 3 && bots.every(bot => bot.automated === true && bot.accountLabel === 'AI陪伴'));

  await sleep(1100);
  check('新用户上线不会被 AI 主动关注或私信', !containsBotContact(user.q));

  const postText = 'AI策略测试动态';
  user.send({ t: 'moment_post', text: postText });
  const momentList = await user.wait(message => message.t === 'moment_list'
    && (message.moments || []).some(moment => moment.text === postText));
  const ownMoment = momentList && momentList.moments.find(moment => moment.text === postText);
  check('新动态互动数只由真实用户产生',
    !!ownMoment && ownMoment.likes === 0 && ownMoment.comments.length === 0);

  user.send({ t: 'follow', to: 'bot_tang' });
  const followOk = await user.wait(message => message.t === 'follow_ok' && message.toPublicId === 'bot_tang');
  await sleep(600);
  check('用户可主动关注 AI，但 AI 不伪造回关',
    !!followOk && !user.q.some(message => message.t === 'follow'
      && message.fromPublicId === 'bot_tang' && message.targetPublicId));

  user.send({ t: 'dm_send', to: 'bot_nuan', text: '狼人杀怎么玩？' });
  const reply = await user.wait(message => message.t === 'dm' && message.fromPublicId === 'bot_nuan');
  check('AI 只回应用户主动私聊且明确说明身份',
    !!reply && reply.fromName.includes('AI陪伴') && reply.text.includes('我是 AI 陪伴账号，不是真人用户'));

  await sleep(1200);
  check('AI 不会自动发布动态', !user.q.some(message => message.t === 'moment_list'
    && (message.moments || []).some(moment => String(moment.fromPublicId || '').startsWith('bot_'))));

  user.close();
  await stopServer();

  console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
  process.exit(fail ? 1 : 0);
})().catch(async error => {
  console.error(error);
  await stopServer();
  process.exit(1);
});