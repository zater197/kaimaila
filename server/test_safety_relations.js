/* 安全关系回归：拉黑后服务端拒绝私信/关注，举报进入确认回包。 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');
const path = require('path');
const os = require('os');
const PORT = 4018;
const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0', KM_DATA_FILE: path.join(os.tmpdir(), 'kaimaila-test-safety-' + process.pid + '-' + PORT + '.json') }, stdio: 'ignore' });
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
const check = (n, ok) => { if (ok) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n); } };
class Client {
  constructor() { this.q = []; this.ws = null; this.id = ''; }
  async open(name) {
    this.ws = new WebSocket('ws://127.0.0.1:' + PORT);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', d => { const m = JSON.parse(d.toString()); if (m.t === 'hello_ok') this.id = m.id; this.q.push(m); });
    this.send({ t: 'hello', name }); await this.wait(m => m.t === 'hello_ok');
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  wait(pred, ms = 3500) { const hit = this.q.findIndex(pred); if (hit >= 0) return Promise.resolve(this.q.splice(hit, 1)[0]); return new Promise(res => { const until = Date.now() + ms; const loop = () => { const i = this.q.findIndex(pred); if (i >= 0) return res(this.q.splice(i, 1)[0]); if (Date.now() >= until) return res(null); setTimeout(loop, 25); }; loop(); }); }
  close() { try { this.ws.close(); } catch (_) {} }
}
(async () => {
  if (!await waitHealth()) { srv.kill(); throw new Error('安全关系测试服务启动失败'); }
  const a = new Client(), b = new Client(); await a.open('安全甲'); await b.open('安全乙');
  a.send({ t: 'block', to: b.id });
  const blockAck = await a.wait(m => m.t === 'block_ok' && m.blocked);
  check('拉黑回包', !!blockAck);
  check('拉黑回包只带公开目标号', !!blockAck && !!blockAck.toPublicId
    && !Object.prototype.hasOwnProperty.call(blockAck, 'to'));
  a.send({ t: 'dm_send', to: b.id, text: '不应送达' }); check('拉黑后拒绝私信', !!(await a.wait(m => m.t === 'err' && m.code === 'blocked')));
  b.send({ t: 'follow', to: a.id }); check('拉黑后拒绝关注', !!(await b.wait(m => m.t === 'err' && m.code === 'blocked')));
  a.send({ t: 'relationship_hub' });
  const hub = await a.wait(m => m.t === 'relationship_hub');
  const blocked = hub && Array.isArray(hub.blocked) ? hub.blocked : [];
  check('关系中心返回可管理的黑名单', blocked.length === 1 && !blocked[0].id && blocked[0].publicId);
  b.send({ t: 'report', to: a.id, reason: '测试举报' });
  const reportAck = await b.wait(m => m.t === 'report_ok');
  check('举报收到服务端确认', !!reportAck);
  check('举报回包只带公开目标号', !!reportAck && !!reportAck.toPublicId
    && !Object.prototype.hasOwnProperty.call(reportAck, 'to'));
  a.close(); b.close(); srv.kill(); console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ==='); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
