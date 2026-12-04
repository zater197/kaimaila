/*
 * AI 陪玩端到端测试：验证私信机器人的回复来自真实大模型（云端免密钥调用）。
 * 启动独立 server（AI 开启），真人给机器人发私聊，断言收到非空拟人回复。
 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 4002;
const srv = spawn('node', ['server.js'], {
  cwd: __dirname,
  env: {
    ...process.env, PORT: String(PORT), SOCIAL_BOTS: '1', KM_AI_BOTS: '1',
    KM_AI_TIMEOUT_MS: '8000', BOT_MOMENT_INTERVAL_MS: '60000',
    KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-ai-' + PORT + '.json'),
  },
  stdio: 'ignore',
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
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
  await sleep(900);
  const c = new Client();
  await c.open('AI测试真人');

  // 清空上线打招呼等存量消息，确保下面等到的是私聊回复
  await sleep(2500);
  c.q.length = 0;

  // 给陪玩机器人发私聊（bot_nuan 小柔）
  c.send({ t: 'dm_send', to: 'bot_nuan', text: '请用一句话说说你今晚想玩什么，不要说欢迎两个字。' });
  const reply = await c.wait(m => m.t === 'dm' && m.from === 'bot_nuan' && m.text && /[\u4e00-\u9fa5]/.test(m.text), 15000);
  check('机器人返回私聊回复', !!reply, reply ? reply.text.slice(0, 60) : '超时未回复');
  if (reply) {
    const isWelcome = /欢迎来开麦啦|已经关注你啦/.test(reply.text);
    check('回复来自大模型而非固定欢迎语', !isWelcome);
  }
  if (reply) {
    check('回复为非空中文文本', reply.text.length >= 4 && /[\u4e00-\u9fa5]/.test(reply.text));
  }

  c.close();
  srv.kill();
  console.log(`\n结果: ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
