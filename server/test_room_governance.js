/* 房间权威治理协议：密码房/等候区/房间资料/统计读取 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const PORT = 3892;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(v, n) { if (v) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n); } }
class Bot {
  constructor(name) { this.name = name; this.msgs = []; this.waiters = []; this.ws = null; }
  async open() { this.ws = new WebSocket(URL);
    this.ws.on('message', raw => { let m; try { m = JSON.parse(raw.toString()); } catch (_) { return; }
      this.msgs.push(m); if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; }
      for (const w of [...this.waiters]) if (w.p(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.tm); w.r(m); } });
    await new Promise((r, j) => { const t = setTimeout(() => j(new Error('connect ' + this.name)), 5000); this.ws.on('open', () => { clearTimeout(t); r(); }); this.ws.on('error', () => {}); });
    this.send({ t: 'hello', name: this.name }); await this.wait(m => m.t === 'hello_ok'); }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  wait(p, ms = 2500) { for (const m of this.msgs) if (p(m)) return Promise.resolve(m); return new Promise(r => { const w = { p, r }; w.tm = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); r(null); }, ms); this.waiters.push(w); }); }
  close() { try { this.ws.close(); } catch (_) {} }
}
function health() { return new Promise(r => http.get(`http://127.0.0.1:${PORT}/health`, x => { x.resume(); r(x.statusCode === 200); }).on('error', () => r(false))); }
async function main() {
  const data = path.join(os.tmpdir(), 'kaimaila-test-room-governance-' + process.pid + '.json');
  const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: String(PORT), KM_CLOUD: '0', KM_DATA_FILE: data }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 40 && !(await health()); i++) await sleep(100);
    const host = new Bot('房主'), guest = new Bot('等候玩家'); await host.open(); await guest.open();
    host.send({ t: 'room_create', name: '星河客厅', kind: 'chat', password: '1234' });
    const created = await host.wait(m => m.t === 'room_joined');
    ok(!!created && created.room.locked === true, '创建密码房且不下发密码');
    const rid = created.room.id;
    guest.send({ t: 'room_join', roomId: rid, password: '0000' });
    const denied = await guest.wait(m => m.t === 'err');
    ok(!!denied && denied.code === 'room_password_required', '错误密码被服务端拒绝');
    guest.send({ t: 'room_join', roomId: rid, password: '1234' });
    const joined = await guest.wait(m => m.t === 'room_joined');
    ok(!!joined && joined.room.count === 2, '正确密码加入并进入房间');
    host.send({ t: 'gift_send', giftId: 'tea', toPublicId: guest.publicId, count: 99, clientOrderId: 'governance-' + Date.now() });
    await host.wait(m => m.t === 'gift_ok');
    host.send({ t: 'room_admin_set', publicId: guest.publicId, admin: true });
    const admins = await host.wait(m => m.t === 'room_admins');
    ok(!!admins && admins.admins.includes(guest.publicId) && !admins.admins.includes(guest.id), '管理员列表只下发开麦号');
    host.send({ t: 'room_vip_set', publicId: guest.publicId, vip: true });
    const vips = await host.wait(m => m.t === 'room_vips');
    ok(!!vips && vips.vips.includes(guest.publicId) && !vips.vips.includes(guest.id), '贵宾列表只下发开麦号');
    host.send({ t: 'room_display_set', publicId: guest.publicId, display: true });
    const displays = await host.wait(m => m.t === 'room_displays');
    ok(!!displays && displays.displays.some(x => x.publicId === guest.publicId && !x.id), '展示位目标使用开麦号');
    host.send({ t: 'room_stats' });
    const stats = await host.wait(m => m.t === 'room_stats');
    ok(!!stats && stats.roomId === rid && Array.isArray(stats.topLikers), '房间统计从服务端读取');
    host.send({ t: 'room_profile_set', name: '星河客厅·夜话' });
    const settings = await host.wait(m => m.t === 'room_settings');
    ok(!!settings && settings.room.name === '星河客厅·夜话', '房主更新房间资料');
    host.send({ t: 'room_lock_set', locked: false });
    const unlocked = await host.wait(m => m.t === 'room_settings' && m.room && m.room.locked === false);
    ok(!!unlocked && unlocked.room.locked === false, '房主解除密码房');
    host.send({ t: 'room_like' });
    ok(!!(await host.wait(m => m.t === 'room_like_ok')), '房间点赞协议成功');
    host.send({ t: 'room_report', reason: '骚扰辱骂', requestId: 'room-report-main-001' });
    const report = await host.wait(m => m.t === 'room_report_ok');
    ok(!!report && !!report.reportId, '房间举报写入审核队列并返回编号');
    for (let i = 0; i < 5; i++) host.send({ t: 'room_report', reason: '其他', requestId: `room-report-burst-${i}-001` });
    const limited = await host.wait(m => m.t === 'err' && m.code === 'rate_limited');
    ok(!!limited, '房间举报按账号限流，避免刷队列');
    console.log(`房间治理协议：${pass}/${pass + fail}`);
  } finally { try { host && host.close(); guest && guest.close(); } catch (_) {} srv.kill(); }
  process.exitCode = fail ? 1 : 0;
}
let host, guest;
main().catch(e => { console.error(e); process.exitCode = 1; });
