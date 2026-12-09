/* 社交陪玩机器人端到端测试：主动关注 / 打招呼 / 朋友圈点赞留言 / 私信回复 / 自动发动态 */
'use strict';
const { spawn } = require('child_process');
const net = require('net');
const WebSocket = require('ws');

let PORT = 0;
let srv = null;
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
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
};

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; this.publicId = null; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'welcome' || m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].res(m);
      else this.q.push(m);
    });
    this.send({ t: 'hello', name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 5000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(res => {
      const w = { pred, res };
      this.waiters.push(w);
      setTimeout(() => {
        const k = this.waiters.indexOf(w);
        if (k >= 0) { this.waiters.splice(k, 1); res(null); }
      }, ms);
    });
  }
  /** 等待累计出现 count 条满足条件的消息（不消耗队列） */
  async collect(pred, count, ms = 5000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.q.filter(pred).length >= count) return this.q.filter(pred);
      await sleep(80);
    }
    return this.q.filter(pred);
  }
  close() { this.ws.close(); }
}

(async () => {
  PORT = await freePort();
  srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '1', BOT_MOMENT_INTERVAL_MS: '3000', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-' + PORT + '.json') },
    stdio: 'ignore',
  });
  await sleep(700);
  console.log('\n=== 机器人常驻在线 ===');
  const a = new Client();
  await a.open('机器人测试甲');
  a.send({ t: 'user_list' });
  const ul = await a.wait(m => m.t === 'user_list');
  const bots = (ul && ul.users || []).filter(u => u.bot === true);
  check('在线列表包含常驻机器人', bots.length >= 3);
  check('机器人带身份标记与昵称', bots.every(b => b.id.startsWith('bot_') && b.name && b.tag));

  console.log('\n=== 新人入场：主动关注 + 打招呼 ===');
  const follows = await a.collect(m => m.t === 'follow' && m.fromPublicId.startsWith('bot_') && m.targetPublicId, 2, 6000);
  check('至少 2 个机器人主动关注新号', follows.length >= 2);
  check('关注事件带机器人昵称', follows.every(f => !!f.fromName));
  const hellos = await a.collect(m => m.t === 'dm' && m.fromPublicId.startsWith('bot_'), 2, 6000);
  check('至少 2 条机器人私信打招呼', hellos.length >= 2);
  check('打招呼内容非空且指向新人', hellos.every(h => h.text && h.text.length > 4));
  a.send({ t: 'user_list' });
  const ul2 = await a.wait(m => m.t === 'user_list');
  const me = ul2 && ul2.users.find(u => u.publicId === a.publicId);
  check('个人粉丝数反映机器人关注', me && me.fans >= 2);

  console.log('\n=== 朋友圈：机器人点赞与评论 ===');
  const postText = '今天开麦啦和机器人一起玩狼人杀，真热闹';
  a.send({ t: 'moment_post', text: postText });
  const liked = await a.wait(m => {
    if (m.t !== 'moment_list') return false;
    const mm = (m.moments || []).find(x => x.text === postText);
    return mm && mm.likes >= 2 && (mm.comments || []).length >= 1;
  }, 8000);
  const mine = liked && liked.moments.find(x => x.text === postText);
  check('真人动态被至少 2 个机器人点赞', !!mine && mine.likes >= 2);
  check('真人动态收到机器人评论', !!mine && mine.comments.length >= 1);
  check('评论携带机器人昵称', !!mine && !!mine.comments[0].name);

  console.log('\n=== 私信机器人：拟人回复 ===');
  a.send({ t: 'dm_send', to: 'bot_nuan', text: '有没有狼人杀局？' });
  const reply = await a.wait(m => m.t === 'dm' && m.fromPublicId === 'bot_nuan' && /狼人|预言家|发言/.test(m.text), 5000);
  check('机器人按关键词回复私聊', !!reply);

  console.log('\n=== 主动关注机器人：回关与回应 ===');
  a.send({ t: 'follow', to: 'bot_tang' });
  const ok = await a.wait(m => m.t === 'follow_ok' && m.toPublicId === 'bot_tang');
  check('关注请求有确认回包', !!ok && ok.name === '糖糖');
  const back = await a.wait(m => m.t === 'follow' && m.fromPublicId === 'bot_tang', 5000);
  check('机器人回关真人', !!back && back.targetPublicId);

  console.log('\n=== 机器人自动发动态 ===');
  const botPost = await a.wait(m => {
    if (m.t !== 'moment_list') return false;
    return (m.moments || []).some(x => x.fromPublicId && x.fromPublicId.startsWith('bot_'));
  }, 7000);
  check('广场出现机器人自己发的动态', !!botPost);

  console.log('\n=== 频控：不刷屏 ===');
  for (let i = 0; i < 15; i++) a.send({ t: 'dm_send', to: 'bot_bei', text: '在吗' });
  await sleep(3000);
  const spam = a.q.filter(m => m.t === 'dm' && m.fromPublicId === 'bot_bei');
  check('连续私信不会被机器人刷屏回复', spam.length <= 12);
  const followAgain = a.q.filter(m => m.t === 'follow' && m.fromPublicId.startsWith('bot_') && m.targetPublicId);
  check('同一新人不被重复打招呼式关注', followAgain.length <= 4);

  a.close();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  srv.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); if (srv) srv.kill(); process.exit(1); });
