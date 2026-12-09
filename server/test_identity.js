/*
 * 身份凭证化：防止任意认领他人 uid 花钱。
 * 独立进程真实 WebSocket，验证 token 绑定与冒领拒绝。
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const WebSocket = require('ws');
const net = require('net');
let PORT = Number(process.env.KM_TEST_PORT || 0);
const DATA = path.join(os.tmpdir(), 'kaimaila-test-identity-' + process.pid + '.json');
try { fs.unlinkSync(DATA); } catch (_) {}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && address.port;
      probe.close(err => err ? reject(err) : resolve(port));
    });
  });
}
async function waitHealth(port, child) {
  for (let i = 0; i < 50; i++) {
    if (child && child.exitCode !== null) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return true;
    } catch (_) {}
    await sleep(100);
  }
  return false;
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 1000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill();
  });
}
let pass = 0, fail = 0;
const ok = (c, n, d) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); } };

function conn(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port || PORT}`);
  const q = [];
  ws.on('message', raw => { try { q.push(JSON.parse(raw)); } catch (_) {} });
  const wait = (t, ms = 2000) => new Promise(res => {
    const st = Date.now();
    const iv = setInterval(() => {
      const i = q.findIndex(m => m.t === t);
      if (i >= 0) { clearInterval(iv); res(q.splice(i, 1)[0]); }
      else if (Date.now() - st > ms) { clearInterval(iv); res(null); }
    }, 15);
  });
  return { ws, q, wait, ready: wait('welcome') };
}

(async () => {
  console.log('==== 身份凭证化单测 ====');
  PORT = PORT || await freePort();
  const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname,
    // 该子进程验证“测试快照下的固定 uid 首次认领”；显式覆盖父进程的生产标记，
    // 避免发布评分从生产启动 shell 继承 KM_PRODUCTION=1 后把环境问题误报成回归。
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: DATA, KM_STRICT_UID: '0', KM_PRODUCTION: '0', SOCIAL_BOTS: '0', KM_CLOUD: '0' },
    stdio: 'ignore' });
  try {
    if (!await waitHealth(PORT, srv)) throw new Error('身份测试服务器启动失败');
    // 1. 首次认领 uid → 拿到 token
    const a = conn(); await a.ready;
    a.ws.send(JSON.stringify({ t: 'hello', uid: 'victim01', name: '真实用户' }));
    const ha = await a.wait('hello_ok');
    ok(ha && ha.id === 'victim01', '首次认领 uid 成功', 'hello=' + JSON.stringify(ha));
    ok(!!ha.token && ha.token.length >= 16, '服务端签发 token', 'token=' + (ha.token || '').slice(0, 8));
    const token = ha.token;

    // 2. 攻击者只知道 uid，无 token → 冒领失败
    const b = conn(); await b.ready;
    b.ws.send(JSON.stringify({ t: 'hello', uid: 'victim01', name: '攻击者' }));
    const hb = await b.wait('hello_ok');
    ok(hb && hb.id !== 'victim01', '无 token 冒领被拒（回退临时 id）', 'got=' + (hb && hb.id));

    // 3. 错误 token 同样被拒
    const c = conn(); await c.ready;
    c.ws.send(JSON.stringify({ t: 'hello', uid: 'victim01', name: '攻击者2', token: 'wrongtoken' }));
    const hc = await c.wait('hello_ok');
    ok(hc && hc.id !== 'victim01', '错误 token 被拒');

    // 4. 正确 token 可认领（重连场景）：先断开原连接模拟掉线
    a.ws.close(); await sleep(300);
    const d = conn(); await d.ready;
    d.ws.send(JSON.stringify({ t: 'hello', uid: 'victim01', name: '真实用户重连', token }));
    const hd = await d.wait('hello_ok');
    ok(hd && hd.id === 'victim01', '正确 token 认领成功（重连）', 'hello=' + JSON.stringify(hd));

    // 5. token 不泄露给他人（各自的 hello_ok 只回自己的）
    ok(hb.token !== token || hb.id === 'victim01', '冒领者拿不到受害者 token');

    a.ws.close(); b.ws.close(); c.ws.close(); d.ws.close();

    // 6. 生产严格模式：自选可读 uid 不允许首次认领（防抢注）
    const PORT2 = await freePort();
    const DATA2 = path.join(os.tmpdir(), 'kaimaila-test-identity-strict-' + process.pid + '.json');
    try { fs.unlinkSync(DATA2); } catch (_) {}
    const srv2 = spawn(process.execPath, ['server.js'], { cwd: __dirname,
      env: { ...process.env, PORT: String(PORT2), KM_DATA_FILE: DATA2,
        KM_STRICT_UID: '1', KM_PRODUCTION: '0', SOCIAL_BOTS: '0', KM_CLOUD: '0' }, stdio: 'ignore' });
    try {
      if (!await waitHealth(PORT2, srv2)) throw new Error('严格身份测试服务器启动失败');
      const e0 = conn(PORT2); await e0.ready;
      e0.ws.send(JSON.stringify({ t: 'hello', uid: 'victim02', name: '抢注者' }));
      const he0 = await e0.wait('hello_ok');
      ok(he0 && he0.id !== 'victim02', '严格模式拒绝自选 uid 首次认领', 'got=' + (he0 && he0.id));

      const randomUid = 'u' + require('crypto').randomBytes(8).toString('hex');
      const device = 'd' + require('crypto').randomBytes(12).toString('hex');
      const f = conn(PORT2); await f.ready;
      f.ws.send(JSON.stringify({ t: 'hello', uid: randomUid, name: '真实用户', device }));
      const hf = await f.wait('hello_ok');
      ok(hf && hf.id === randomUid && !!hf.token && !!hf.deviceToken, '严格模式接受随机 uid 首次认领');
      f.ws.close(); await sleep(200);

      const g = conn(PORT2); await g.ready;
      g.ws.send(JSON.stringify({ t: 'hello', uid: randomUid, name: '冒领者' }));
      const hg = await g.wait('hello_ok');
      ok(hg && hg.id !== randomUid, '知道随机 uid 但无凭证仍被拒', 'got=' + (hg && hg.id));

      const g2 = conn(PORT2); await g2.ready;
      g2.ws.send(JSON.stringify({ t: 'hello', uid: randomUid, name: '只知道设备号', device }));
      const hg2 = await g2.wait('hello_ok');
      ok(hg2 && hg2.id !== randomUid, '只有 device 无 deviceToken 仍被拒');

      const h = conn(PORT2); await h.ready;
      h.ws.send(JSON.stringify({ t: 'hello', uid: randomUid, name: '同设备恢复',
        device, deviceToken: hf.deviceToken }));
      const hh = await h.wait('hello_ok');
      ok(hh && hh.id === randomUid, 'device + deviceToken 双凭证可恢复（卸装场景）');

      const i = conn(PORT2); await i.ready;
      i.ws.send(JSON.stringify({ t: 'hello', uid: randomUid, name: '异设备冒领',
        device: 'd' + Date.now(), deviceToken: hf.deviceToken }));
      const hi = await i.wait('hello_ok');
      ok(hi && hi.id !== randomUid, '异设备且无 token 被拒');
      e0.ws.close(); g.ws.close(); g2.ws.close(); h.ws.close(); i.ws.close();
    } catch (e) { ok(false, '严格模式测试异常', e.message); }
    finally { await stop(srv2); }
  } catch (e) { ok(false, '测试异常', e.message); }
  finally { await stop(srv); }
  console.log(`\n结果: ${pass}/${pass + fail}`);
  process.exit(fail === 0 ? 0 : 1);
})();
