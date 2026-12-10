/* 首次资料与修改规则回归：年龄分层、昵称/头像每日一次、性别免费次数与扣钻。 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = 4023;
const DATA = path.join(__dirname, 'data', 'test-profile-rules-' + PORT + '.json');
try { fs.unlinkSync(DATA); } catch (_) {}
const AVATAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX0AAAAASUVORK5CYII=';
const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: {
  ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_CLOUD: '0', KM_DATA_FILE: DATA,
}, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitForPort(port, timeoutMs = 8000) {
  const net = require('net');
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const ok = await new Promise(resolve => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => { socket.destroy(); resolve(false); });
      socket.setTimeout(250, () => { socket.destroy(); resolve(false); });
    });
    if (ok) return true;
    await sleep(100);
  }
  return false;
}
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };
class Client {
  constructor() { this.q = []; }
  async open() {
    this.ws = new WebSocket('ws://127.0.0.1:' + PORT);
    await new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
    this.ws.on('message', d => this.q.push(JSON.parse(d.toString())));
    this.ws.send(JSON.stringify({ t: 'hello', uid: 'profile_rules_user', name: '初始名' }));
    return this.wait(m => m.t === 'hello_ok');
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  wait(pred, ms = 4000) {
    const hit = this.q.findIndex(pred); if (hit >= 0) return Promise.resolve(this.q.splice(hit, 1)[0]);
    return new Promise(res => { const until = Date.now() + ms; const loop = () => {
      const i = this.q.findIndex(pred); if (i >= 0) return res(this.q.splice(i, 1)[0]);
      if (Date.now() >= until) return res(null); setTimeout(loop, 20);
    }; loop(); });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}
(async () => {
  if (!await waitForPort(PORT)) throw new Error('profile rules server did not start');
  const c = new Client(); const hello = await c.open();
  check('首次 hello 返回未完成资料', hello && hello.profile && !hello.profile.profileComplete);
  c.send({ t: 'profile_update', setup: true, name: '晚风', gender: 'female', birthDate: '2010-01-02', avatar: AVATAR,
    bio: '晚上一起玩一局？', tags: ['狼人杀', '夜猫子', '不是服务端认可的标签'], profileStyle: 'ocean' });
  const setup = await c.wait(m => m.t === 'profile_ok');
  check('首次资料保存并进入青少年模式', !!setup && setup.profile.youthMode && !setup.profile.isAdult);
  check('生日和精确年龄不从资料协议回传客户端', !!setup && !('birthDate' in setup.profile)
    && !('age' in setup.profile) && setup.profile.birthDateSet && setup.profile.ageBand === 'youth');
  c.send({ t: 'profile_get' });
  const privateProfile = await c.wait(m => m.t === 'profile_ok');
  check('资料读取只返回年龄分层，不回传生日明文', !!privateProfile && !('birthDate' in privateProfile.profile)
    && privateProfile.profile.ageBand === 'youth');
  check('签名、预设标签和个人风格由服务端保存', !!setup && setup.profile.bio === '晚上一起玩一局？'
    && Array.isArray(setup.profile.tags) && setup.profile.tags.length === 2
    && setup.profile.profileStyle === 'ocean');
  c.send({ t: 'profile_update', name: '星河', gender: 'female', birthDate: '2010-01-02' });
  const rename = await c.wait(m => m.t === 'profile_error' || (m.t === 'profile_ok' && m.profile.name === '星河'));
  check('昵称当日可修改一次', !!rename && rename.t === 'profile_ok');
  c.send({ t: 'profile_update', name: '柚子', gender: 'female', birthDate: '2010-01-02' });
  const renameAgain = await c.wait(m => m.t === 'profile_error');
  check('昵称第二次修改被服务端拒绝', !!renameAgain && /每天/.test(renameAgain.msg));
  c.send({ t: 'profile_update', name: '星河', gender: 'male', birthDate: '2010-01-02' });
  const genderFree = await c.wait(m => m.t === 'profile_ok');
  check('性别第一次修改免费', !!genderFree && genderFree.genderCost === 0);
  c.send({ t: 'profile_update', name: '星河', gender: 'secret', birthDate: '2010-01-02' });
  const genderPaid = await c.wait(m => m.t === 'profile_ok' || m.t === 'profile_error');
  check('性别再次修改需要钻石', !!genderPaid && genderPaid.t === 'profile_ok' && genderPaid.genderCost === 1000);
  c.close(); srv.kill();
  try { fs.unlinkSync(DATA); } catch (_) {}
  console.log('\n=== 汇总：通过 ' + pass + ' / 失败 ' + fail + ' ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
