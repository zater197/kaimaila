/*
 * 资料贯穿端到端测试：
 *  改昵称(profile_set) / 改头像(avatar_set) 后，服务端必须
 *  1) 广播 profile 给全员
 *  2) 改写 room.members 快照 → room_members 广播新昵称/新头像
 *  3) 刷新 room_list 里的房主名/房主头像
 *  4) 狼人杀开局后同样刷新 ww_seats 里的昵称/头像
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3893;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}
class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
      this.msgs.push(m);
      if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId || ''; }
      for (const w of [...this.waiters]) if (w.p(m)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.tm); this.cursor = Math.max(this.cursor, this.msgs.indexOf(m) + 1); w.res(m);
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    // 多个 Bot 同时构造时，后一个可能在注册监听前就已 OPEN
    if (this.ws.readyState !== 1) {
      await new Promise((res, rej) => {
        const tm = setTimeout(() => rej(new Error('connect timeout')), 3000);
        this.ws.on('open', () => { clearTimeout(tm); res(); });
      });
    }
    this.send({ t: 'hello', name: this.name });
    await this.wait(m => m.t === 'hello_ok', 2500);
  }
  send(o) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  wait(p, ms = 3000) {
    for (let i = this.cursor; i < this.msgs.length; i++) if (p(this.msgs[i])) {
      this.cursor = i + 1; return Promise.resolve(this.msgs[i]);
    }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}
function health() {
  return new Promise(r => http.get(`http://127.0.0.1:${PORT}/health`,
    res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
}
async function waitHealth() { for (let i = 0; i < 80; i++) { if (await health()) return true; await sleep(100); } return false; }
const DATA = `data/profile-sync-${PORT}.json`;

async function main() {
  try { require('fs').unlinkSync(path.join(__dirname, DATA)); } catch (e) {}
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), KM_DATA_FILE: path.join(__dirname, DATA) },
    stdio: ['ignore','pipe','pipe'],
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务未启动');
    const a = new Bot('房主甲'), b = new Bot('客人乙');
    await a.open(); await b.open();

    const INITIAL_ROOM_AVATAR = 'data:image/jpeg;base64,' + 'I'.repeat(300);
    a.send({ t: 'profile_update', setup: true, name: '稳定甲', gender: 'female',
      birthDate: '1990-01-02', avatar: INITIAL_ROOM_AVATAR });
    const setup = await a.wait(m => m.t === 'profile_ok');
    check('创建者资料头像已由服务端确认', !!setup && setup.profile.avatar === INITIAL_ROOM_AVATAR);

    a.send({ t: 'room_create', name: '资料同步测试房', kind: 'chat' });
    const ja = await a.wait(m => m.t === 'room_joined', 3000);
    check('房主建房成功', !!ja, ja ? ja.room.id : '无');
    check('新房间默认快照创建时头像', !!ja && ja.room.avatar === INITIAL_ROOM_AVATAR);
    b.send({ t: 'room_join', roomId: ja.room.id });
    const jb = await b.wait(m => m.t === 'room_joined', 3000);
    check('客人进房成功', !!jb);

    const NEW_NAME = '改名后的甲';
    const NEW_AVATAR = 'data:image/jpeg;base64,' + 'A'.repeat(300);
    a.send({ t: 'profile_set', name: NEW_NAME });
    const prof = await b.wait(m => m.t === 'profile' && m.publicId === a.publicId && m.name === NEW_NAME, 3000);
    check('昵称变更广播给其他玩家', !!prof);
    const memberMsg = await b.wait(m => m.t === 'room_members'
      && (m.members || []).some(x => x.publicId === a.publicId && x.name === NEW_NAME), 3000);
    check('房间成员卡快照同步新昵称', !!memberMsg);

    const mark = b.msgs.length;
    a.send({ t: 'avatar_set', avatar: NEW_AVATAR });
    const avMsg = await b.wait(m => m.t === 'room_members'
      && (m.members || []).some(x => x.publicId === a.publicId && x.avatar === NEW_AVATAR), 3000);
    check('房间成员卡快照同步新头像', !!avMsg);
    // room_list 比 room_members 先广播，光标已越过；从 avatar_set 之后的完整消息里找
    const afterAvatar = b.msgs.slice(mark);
    const listMsg = afterAvatar.find(m => m.t === 'room_list'
      && (m.rooms || []).some(x => x.hostPublicId === a.publicId && x.hostAvatar === NEW_AVATAR));
    check('房间列表房主头像同步', !!listMsg);
    const roomIconSnapshot = afterAvatar.find(m => m.t === 'room_list'
      && (m.rooms || []).some(x => x.id === ja.room.id
        && x.avatar === INITIAL_ROOM_AVATAR && x.hostAvatar === NEW_AVATAR));
    check('改个人头像后房间图标仍是旧快照', !!roomIconSnapshot);
    const listName = afterAvatar.find(m => m.t === 'room_list'
      && (m.rooms || []).some(x => x.hostPublicId === a.publicId && x.host === NEW_NAME));
    check('房间列表房主昵称同步', !!listName);

    // 标准语音房的麦位快照也必须使用服务端最新成员资料。
    a.send({ t: 'room_seats' });
    const seatMsg = await b.wait(m => m.t === 'room_seats'
      && JSON.stringify(m).includes(NEW_NAME), 4000);
    check('语音房座位快照同步新昵称', !!seatMsg);

    const CUSTOM_ROOM_AVATAR = 'data:image/jpeg;base64,' + 'C'.repeat(320);
    a.send({ t: 'room_profile_set', name: '资料同步测试房', avatar: CUSTOM_ROOM_AVATAR });
    const customRoom = await a.wait(m => m.t === 'room_settings' && m.room
      && m.room.id === ja.room.id && m.room.avatar === CUSTOM_ROOM_AVATAR);
    check('房主明确选图后更新独立房间图标', !!customRoom);
    a.send({ t: 'room_profile_set', name: '资料同步测试房·夜聊' });
    const lockedRename = await a.wait(m => m.t === 'err'
      && String(m.msg || '').includes('达到1级后才能修改名称'));
    check('未解锁时服务端单独限制改名', !!lockedRename);
    a.send({ t: 'room_profile_set', name: '资料同步测试房' });
    const keepCustomRoom = await a.wait(m => m.t === 'room_settings' && m.room
      && m.room.id === ja.room.id && m.room.name === '资料同步测试房'
      && m.room.avatar === CUSTOM_ROOM_AVATAR);
    check('不改房名时保留已选房间图标', !!keepCustomRoom);

    a.close(); b.close();
  } finally {
    srv.kill();
    try { require('fs').unlinkSync(path.join(__dirname, DATA)); } catch (e) {}
  }
  console.log(`\n资料贯穿：${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
