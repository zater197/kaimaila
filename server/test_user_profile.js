/* 用户公开资料与关系协议回归：资料最小化、关注互关、拉黑后的服务端状态 */
'use strict';
const { spawn } = require('child_process');
const WebSocket = require('ws');
const path = require('path');

const PORT = 4012;
const srv = spawn('node', ['server.js'], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_TEST_ECONOMY: '1',
    KM_DATA_FILE: path.join(__dirname, 'data', 'test-' + PORT + '.json') },
  stdio: 'ignore',
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };

class Client {
  constructor() { this.q = []; this.waiters = []; this.id = ''; this.publicId = ''; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      const i = this.waiters.findIndex(w => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].res(m); else this.q.push(m);
    });
    this.ws.send(JSON.stringify({ t: 'hello', name }));
    await this.wait(m => m.t === 'hello_ok');
  }
  wait(pred, ms = 4000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(res => {
      const w = { pred, res }; this.waiters.push(w);
      setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) { this.waiters.splice(k, 1); res(null); } }, ms);
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { this.ws.close(); }
}

(async () => {
  await sleep(700);
  const a = new Client(), b = new Client();
  await a.open('资料甲'); await b.open('资料乙');

  a.send({ t: 'user_profile', publicId: b.publicId });
  let p = await a.wait(m => m.t === 'user_profile_ok');
  check('公开资料协议返回用户和平台身份', !!p && p.user && p.platform && p.platform.vip);
  check('公开资料不下发内部 UID', !!p && !('uid' in p) && !('id' in p.user) && p.publicId === b.publicId && p.user.publicId === b.publicId);
  check('资料不下发生日和钱包', !!p && !('birthDate' in p.user) && !('gold' in p.platform) && !('diamonds' in p.platform));
  check('资料不下发精确收礼账本', !!p && !('giftValueReceived' in p.platform)
    && !('giftValueSent' in p.platform) && !('vipExp' in p.platform) && !('popExp' in p.platform));
  check('陌生关系可私聊但未互关', !!p && p.relation.state === 'stranger' && p.relation.canMessage && !p.relation.friend);
  check('礼物图鉴由服务端下发', !!p && Array.isArray(p.platform.giftAlbum) && p.platform.giftAlbum.length >= 10
    && typeof p.platform.giftAlbum[0].countLabel === 'string');

  b.send({ t: 'follow', toPublicId: a.publicId });
  await b.wait(m => m.t === 'follow_ok');
  a.send({ t: 'user_profile', publicId: b.publicId });
  p = await a.wait(m => m.t === 'user_profile_ok');
  check('单向关注显示关注了你', !!p && p.relation.state === 'follower' && p.relation.follower === true);

  a.send({ t: 'follow', toPublicId: b.publicId });
  await a.wait(m => m.t === 'follow_ok');
  a.send({ t: 'user_profile', publicId: b.publicId });
  p = await a.wait(m => m.t === 'user_profile_ok');
  check('互关显示好友', !!p && p.relation.state === 'friend' && p.relation.friend === true);

  a.send({ t: 'block', toPublicId: b.publicId });
  await a.wait(m => m.t === 'block_ok');
  a.send({ t: 'user_profile', publicId: b.publicId });
  p = await a.wait(m => m.t === 'user_profile_ok');
  check('拉黑撤销关系且禁止私聊', !!p && p.relation.state === 'blocked' && !p.relation.canMessage && p.relation.canUnblock);

  a.close(); b.close(); srv.kill();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
