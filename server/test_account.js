/* 本机权威账户协议回归：注册、token hello、注销解绑、重复在线拦截。 */
'use strict';

const WebSocket = require('ws');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.KM_TEST_PORT || 3998);
const EXTERNAL_URL = process.env.KM_TEST_URL || '';
const URL = EXTERNAL_URL || `ws://127.0.0.1:${PORT}`;
const loginId = 'qa_' + crypto.randomBytes(6).toString('hex');
const password = 'QaPass_' + crypto.randomBytes(6).toString('hex');

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const q = [];
    ws.on('message', raw => { try { q.push(JSON.parse(raw.toString())); } catch (_) {} });
    ws.once('open', () => resolve({ ws, q }));
    ws.once('error', reject);
  });
}
function waitFor(c, pred, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + timeout;
    const tick = () => {
      const hit = c.q.find(pred);
      if (hit) return resolve(hit);
      if (Date.now() > end) return reject(new Error('等待消息超时'));
      setTimeout(tick, 20);
    };
    tick();
  });
}
function close(ws) { try { ws.close(); } catch (_) {} }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function startServer() {
  if (EXTERNAL_URL) return null;
  const dataFile = path.join(__dirname, 'data', 'test-account.json');
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: dataFile,
      KM_CLOUD: '0', SOCIAL_BOTS: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return srv;
    } catch (_) {}
    await sleep(100);
  }
  try { srv.kill(); } catch (_) {}
  throw new Error('账户测试服务器启动失败');
}

(async () => {
  let srv = null;
  let sockets = [];
  try {
    srv = await startServer();
    const first = await connect(); sockets.push(first.ws);
    first.ws.send(JSON.stringify({ t: 'account_register', loginId, password, name: '账户测试' }));
    const registered = await waitFor(first, x => x.t === 'account_ok');
    if (!registered.accountToken || !registered.uid) throw new Error('注册没有返回 token/uid');
    if (registered.accountId || registered.loginId) throw new Error('注册回包泄露内部账号字段');

    const alternate = await connect(); sockets.push(alternate.ws);
    const alternateLoginId = 'qa_' + crypto.randomBytes(6).toString('hex');
    const alternatePassword = 'QaPass_' + crypto.randomBytes(6).toString('hex');
    alternate.ws.send(JSON.stringify({ t: 'account_register', loginId: alternateLoginId,
      password: alternatePassword, name: '切换边界测试' }));
    const alternateAccount = await waitFor(alternate, x => x.t === 'account_ok');
    close(alternate.ws);
    await sleep(100);

    close(first.ws);

    const second = await connect(); sockets.push(second.ws);
    second.ws.send(JSON.stringify({ t: 'hello', accountToken: registered.accountToken, name: '账户测试' }));
    const hello = await waitFor(second, x => x.t === 'hello_ok');
    if (!hello.account || hello.uid !== registered.uid) throw new Error('account token hello 未绑定原账号');
    if (hello.accountId || hello.loginId || hello.accountLoginId) {
      throw new Error('hello 回包泄露内部账号字段');
    }
    second.ws.send(JSON.stringify({ t: 'hello', accountToken: alternateAccount.accountToken }));
    const repeatedHello = await waitFor(second, x => x.t === 'account_error');
    if (repeatedHello.code !== 'identity_already_initialized') {
      throw new Error('已认证连接允许重复 hello 切换身份');
    }

    second.ws.send(JSON.stringify({ t: 'account_logout', accountToken: alternateAccount.accountToken }));
    const crossLogout = await waitFor(second, x => x.t === 'account_error' && x.code === 'account_session_mismatch');
    if (crossLogout.code !== 'account_session_mismatch') throw new Error('退出接口接受了其他账号的令牌');
    second.ws.send(JSON.stringify({ t: 'account_logout', accountToken: registered.accountToken }));
    const loggedOut = await waitFor(second, x => x.t === 'account_logout_ok');
    if (!loggedOut.uid || loggedOut.uid === registered.uid) throw new Error('注销后当前连接未切换为匿名身份');

    const third = await connect(); sockets.push(third.ws);
    third.ws.send(JSON.stringify({ t: 'account_login', loginId, password }));
    const relogin = await waitFor(third, x => x.t === 'account_ok');
    if (!relogin.accountToken || relogin.action !== 'login') throw new Error('注销后原账号无法重新登录');
    if (relogin.accountId || relogin.loginId) throw new Error('登录回包泄露内部账号字段');

    third.ws.send(JSON.stringify({ t: 'account_me', accountToken: alternateAccount.accountToken }));
    const switchDenied = await waitFor(third, x => x.t === 'account_error');
    if (switchDenied.code !== 'account_switch_required') {
      throw new Error('account_me 绕过显式退出切换了账号');
    }
    third.ws.send(JSON.stringify({ t: 'account_me', accountToken: relogin.accountToken }));
    const accountMe = await waitFor(third, x => x.t === 'account_ok' && x.action === 'me');
    if (accountMe.uid !== relogin.uid) throw new Error('同账号会话恢复失败');

    third.ws.send(JSON.stringify({ t: 'account_delete_request', accountToken: relogin.accountToken }));
    const deletion = await waitFor(third, x => x.t === 'account_delete_request_ok');
    if (!deletion.requestId || deletion.status !== 'PENDING' || deletion.accountId) {
      throw new Error('账号注销申请没有按最小隐私字段返回');
    }
    third.ws.send(JSON.stringify({ t: 'account_delete_status', accountToken: relogin.accountToken }));
    const deletionStatus = await waitFor(third, x => x.t === 'account_delete_status');
    if (!deletionStatus.request || deletionStatus.request.requestId !== deletion.requestId) {
      throw new Error('账号注销状态查询不一致');
    }
    third.ws.send(JSON.stringify({ t: 'account_delete_cancel', accountToken: relogin.accountToken, requestId: deletion.requestId }));
    const cancelled = await waitFor(third, x => x.t === 'account_delete_cancel_ok');
    if (cancelled.status !== 'CANCELLED') throw new Error('账号注销申请撤回失败');

    third.ws.send(JSON.stringify({ t: 'room_create', name: '认证边界测试房', kind: 'social' }));
    await waitFor(third, x => x.t === 'room_joined');
    third.ws.send(JSON.stringify({ t: 'account_me', accountToken: relogin.accountToken }));
    const roomDenied = await waitFor(third, x => x.t === 'account_error' && x.code === 'in_room');
    if (roomDenied.code !== 'in_room') throw new Error('房间内 account_me 改写了会话身份');

    const fourth = await connect(); sockets.push(fourth.ws);
    fourth.ws.send(JSON.stringify({ t: 'account_login', loginId, password }));
    const denied = await waitFor(fourth, x => x.t === 'account_error');
    if (denied.code !== 'already_online') throw new Error('重复在线未被拒绝');
    console.log('账户认证协议回归通过');
  } catch (e) {
    console.error('账户协议回归失败:', e.message);
    process.exitCode = 1;
  } finally {
    sockets.forEach(close);
    if (srv) { try { srv.kill(); } catch (_) {} }
  }
})();
