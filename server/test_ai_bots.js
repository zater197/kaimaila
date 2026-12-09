/*
 * 服务端陪玩端到端测试：验证私信机器人在不出网时仍能返回脚本化回复。
 * 启动独立 server（AI 开启），真人给机器人发私聊，断言收到非空拟人回复。
 */
'use strict';
const { spawn } = require('child_process');
const net = require('net');
const WebSocket = require('ws');
const os = require('os');
const path = require('path');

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
async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const response = await fetch('http://127.0.0.1:' + PORT + '/health');
      if (response.ok) return true;
    } catch (_) {}
    await sleep(50);
  }
  return false;
}
let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log('  ✓ ' + name + (extra ? ' :: ' + extra : '')); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + extra : '')); }
};

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = null; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.id;
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].res(m);
      else this.q.push(m);
    });
    this.send({ t: 'hello', name });
    await this.wait(m => m.t === 'hello_ok');
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(pred, ms = 12000) {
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
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  console.log('== AI 陪玩端到端测试 ==');
  PORT = await freePort();
  srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: {
      ...process.env, PORT: String(PORT), SOCIAL_BOTS: '1', KM_AI_BOTS: '0',
      BOT_MOMENT_INTERVAL_MS: '60000', KM_CLOUD: '0',
      KM_DATA_FILE: path.join(os.tmpdir(), 'kaimaila-ai-' + process.pid + '-' + PORT + '.json'),
    },
    stdio: 'ignore',
  });
  if (!await waitHealth()) { srv.kill(); throw new Error('AI 陪玩测试服务启动失败'); }
  const c = new Client();
  await c.open('AI测试真人');

  // 清空上线打招呼等存量消息，确保下面等到的是私聊回复
  await sleep(2500);
  c.q.length = 0;

  // 给陪玩机器人发私聊（bot_nuan 小柔）
  c.send({ t: 'dm_send', to: 'bot_nuan', text: '请用一句话说说你今晚想玩什么，不要说欢迎两个字。' });
  // 私信只下发公开开麦号；内部 uid 不能重新暴露给客户端。
  const reply = await c.wait(m => m.t === 'dm' && m.fromPublicId === 'bot_nuan'
    && !Object.prototype.hasOwnProperty.call(m, 'from')
    && m.text && /[\u4e00-\u9fa5]/.test(m.text), 15000);
  check('机器人返回私聊回复', !!reply, reply ? reply.text.slice(0, 60) : '超时未回复');
  if (reply) {
    const isWelcome = /欢迎来开麦啦|已经关注你啦/.test(reply.text);
    check('回复不是重复的固定欢迎语', !isWelcome);
  }
  if (reply) {
    check('回复为非空中文文本', reply.text.length >= 4 && /[\u4e00-\u9fa5]/.test(reply.text));
  }

  c.send({ t: 'user_profile', publicId: 'bot_nuan' });
  const botProfile = await c.wait(m => m.t === 'user_profile_ok' && m.publicId === 'bot_nuan', 6000);
  check('机器人公开资料明确标记自动化账号', !!botProfile && botProfile.user.automated === true
    && botProfile.user.accountLabel === 'AI陪玩');
  check('机器人公开资料仍不下发内部 UID', !!botProfile && !Object.prototype.hasOwnProperty.call(botProfile.user, 'id'));

  c.close();
  srv.kill();
  console.log(`\n结果: ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); if (srv) srv.kill(); process.exit(1); });
