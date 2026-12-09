/*
 * 一起打游戏（手机街机厅）专项测试（独立端口 3293）
 * 覆盖：内置游戏目录、房主切换、URL 安全、权威榜单只增、越界分数丢弃、
 *       榜单排序与广播、成员握手、房间隔离。
 */
'use strict';
process.env.PORT = '3293';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-arcade.json');
try { require('fs').unlinkSync(require('path').join(__dirname, 'data', 'test-arcade.json')); } catch (_) {}
process.env.SOCIAL_BOTS = '0';
process.env.KM_CLOUD = '0';
process.env.KM_MEDIA_ALLOWLIST = 'example.com';

const WebSocket = require('ws');
const { spawn } = require('child_process');
const path = require('path');
const crypto = require('crypto');
const Arcade = require('./arcade');

const PORT = 3293;
const HOST_UID = 'u' + crypto.randomBytes(8).toString('hex');
const GUEST_UID = 'u' + crypto.randomBytes(8).toString('hex');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' :: ' + detail : ''));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

class Client {
  constructor() {
    this.id = null; this.publicId = null; this.q = [];
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ws.on('message', raw => { try { const m = JSON.parse(raw); if (m.t === 'hello_ok') { this.id = m.id; this.publicId = m.publicId; } this.q.push(m); } catch (_) {} });
  }
  ready() { return new Promise((res, rej) => {
    const t = setInterval(() => { if (this.q.some(m => m.t === 'welcome')) { clearInterval(t); res(); } }, 20);
    setTimeout(() => { clearInterval(t); rej(new Error('welcome timeout')); }, 3000);
  }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(t, ms = 1500) { return new Promise((res, rej) => {
    const start = Date.now();
    const t0 = setInterval(() => {
      const i = this.q.findIndex(m => m.t === t);
      if (i >= 0) { clearInterval(t0); res(this.q.splice(i, 1)[0]); }
      else if (Date.now() - start > ms) { clearInterval(t0); rej(new Error('wait ' + t + ' timeout; got=' + this.q.map(x=>x.t).join(','))); }
    }, 15);
  }); }
  has(t) { return this.q.some(m => m.t === t); }
  drain() { this.q.length = 0; }
  close() { try { this.ws.close(); } catch (_) {} }
}

(async () => {
  // --- 纯目录检查 ---
  const ids = Arcade.BUILTIN_GAMES.map(g => g.id);
  check('内置 7 款街机', Arcade.BUILTIN_GAMES.length === 7,
    'count=' + Arcade.BUILTIN_GAMES.length);
  check('内置游戏含贪吃蛇/2048/方块', ['snake', 'game2048', 'tetris'].every(x => ids.includes(x)),
    'ids=' + ids.join(','));
  check('内置游戏走 assets 本地路径', Arcade.BUILTIN_GAMES.every(g => g.url.startsWith('file:///android_asset/games/')));
  check('内置游戏含你画我猜', ids.includes('drawguess'));

  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: process.env, stdio: 'ignore',
  });
  await sleep(600);

  const host = new Client(), guest = new Client();
  try {
    await Promise.all([host.ready(), guest.ready()]);
    host.send({ t: 'hello', uid: HOST_UID, name: '房主' });
    guest.send({ t: 'hello', uid: GUEST_UID, name: '玩家' });
    await sleep(200);

    host.send({ t: 'room_create', name: '街机测试房', kind: 'chat' });
    const joined = await host.wait('room_joined');
    const roomId = joined.room.id;
    guest.send({ t: 'room_join', roomId });
    await guest.wait('room_joined');
    await sleep(100);
    host.drain(); guest.drain();

    // arcade_peers
    host.send({ t: 'arcade_peers' });
    const peers = await host.wait('arcade_peers');
    check('arcade_peers 返回房间成员', Array.isArray(peers.peers)
      && peers.peers.includes(host.publicId) && peers.peers.includes(guest.publicId),
      'peers=' + JSON.stringify(peers.peers));

    // arcade_list
    host.send({ t: 'arcade_list' });
    const list = await host.wait('arcade_state');
    check('arcade_list 返回游戏目录', Array.isArray(list.games) && list.games.length === 7,
      'games=' + (list.games || []).length);

    // 非房主不能切换游戏
    guest.send({ t: 'arcade_open', game: 'snake' });
    const e1 = await guest.wait('err');
    check('非房主切换游戏被拒', /只有房主/.test(e1.msg), e1.msg);

    // 房主切换内置游戏
    host.drain(); guest.drain();
    host.send({ t: 'arcade_open', game: 'snake' });
    const open = await host.wait('arcade_state');
    check('房主切换内置游戏成功', open.game === 'snake'
      && open.url === 'file:///android_asset/games/snake.html', 'url=' + open.url);
    const openGuest = await guest.wait('arcade_state');
    check('游戏切换广播到玩家', openGuest.game === 'snake' && openGuest.by === host.publicId
      && openGuest.by !== HOST_UID);
    check('切换版本递增', open.ver >= 1, 'ver=' + open.ver);

    // 你画我猜：服务端持有词语、画笔回放、回合和计分，猜词玩家看不到答案
    host.drain(); guest.drain();
    host.send({ t: 'arcade_open', game: 'drawguess' });
    await host.wait('arcade_state');
    const idleHost = await host.wait('drawguess_state');
    const idleGuest = await guest.wait('drawguess_state');
    check('你画我猜初始状态同步', idleHost.status === 'idle' && idleGuest.status === 'idle');
    host.drain(); guest.drain();
    host.send({ t: 'drawguess_start' });
    const drawHost = await host.wait('drawguess_state');
    const drawGuest = await guest.wait('drawguess_state');
    check('房主可开始你画我猜', drawHost.status === 'playing' && drawHost.drawer === host.publicId
      && drawHost.viewer === host.publicId && drawHost.host === host.publicId);
    check('答案只发给画手', !!drawHost.word && !drawGuest.word && drawGuest.hint);
    host.send({ t: 'drawguess_stroke', x0: 0.1, y0: 0.1, x1: 0.8, y1: 0.8, color: '#fff', size: 5 });
    const strokeGuest = await guest.wait('drawguess_stroke');
    check('画笔由服务端广播且只下发公开 ID', strokeGuest.stroke && strokeGuest.stroke.x0 === 0.1
      && strokeGuest.from === host.publicId && strokeGuest.from !== HOST_UID);
    guest.send({ t: 'drawguess_guess', guess: '不是答案' });
    const wrong = await host.wait('drawguess_guess');
    check('错误猜词不泄露答案且不下发内部 ID', wrong.correct === false && wrong.text === '不是答案'
      && wrong.from === guest.publicId && wrong.from !== GUEST_UID);
    await new Promise(r => setTimeout(r, 400));
    guest.send({ t: 'drawguess_guess', guess: drawHost.word });
    const roundEnd = await host.wait('drawguess_round_end');
    check('猜中后服务端结束回合', roundEnd.reason === 'correct' && roundEnd.word === drawHost.word);

    // 非法自定义网址被拒
    host.drain(); guest.drain();
    host.send({ t: 'arcade_open', game: 'custom', url: 'javascript:alert(1)' });
    const e2 = await host.wait('err');
    check('非法网址被拒', /网址无效/.test(e2.msg), e2.msg);

    // 合法自定义 http 网址
    host.drain(); guest.drain();
    host.send({ t: 'arcade_open', game: 'custom', url: 'https://example.com/game.html' });
    const custom = await host.wait('arcade_state');
    check('合法自定义网址生效', custom.game === 'custom'
      && custom.url === 'https://example.com/game.html', 'url=' + custom.url);

    // 切回内置，清空榜单重新开始
    host.drain(); guest.drain();
    host.send({ t: 'arcade_open', game: 'snake' });
    const snakeState = await host.wait('arcade_state');
    await host.wait('arcade_board'); // 消费 arcade_open 附带推送的空榜单
    const snakeVer = snakeState.ver;
    guest.drain();
    await sleep(100);

    // 报分：guest 100 → 上榜
    guest.send({ t: 'arcade_score', game: 'snake', ver: snakeVer, score: 100 });
    const b1 = await guest.wait('arcade_board');
    const guestPublicId = b1.board.find(x => x.score === 100)?.publicId || '';
    check('首次报分上榜', !!guestPublicId && b1.board.some(x => x.publicId === guestPublicId && !x.id && x.score === 100),
      'board=' + JSON.stringify(b1.board));
    const b1Host = await host.wait('arcade_board');
    check('榜单广播到房主', b1Host.board.some(x => x.publicId === guestPublicId));

    // host 报更高分 300 → 榜首
    host.drain(); guest.drain();
    host.send({ t: 'arcade_score', game: 'snake', ver: snakeVer, score: 300 });
    const b2 = await host.wait('arcade_board');
    const hostPublicId = b2.board.find(x => x.score === 300)?.publicId || '';
    check('更高分上榜', !!hostPublicId && b2.board.some(x => x.publicId === hostPublicId && x.score === 300));
    check('榜单按分数降序', b2.board[0].score >= b2.board[1].score,
      'top=' + b2.board[0].score + ' second=' + (b2.board[1] || {}).score);

    // 同一玩家提交更低分：不更新榜单
    guest.drain();
    await sleep(850);
    guest.send({ t: 'arcade_score', game: 'snake', ver: snakeVer, score: 50 });
    const b3 = await guest.wait('arcade_board');
    check('低分不覆盖高分', b3.board.find(x => x.publicId === guestPublicId).score === 100,
      'score=' + b3.board.find(x => x.publicId === guestPublicId).score);

    // 越界分数（负数 / 超上限）丢弃
    host.drain(); guest.drain();
    await sleep(850);
    guest.send({ t: 'arcade_score', game: 'snake', ver: snakeVer, score: -5 });
    guest.send({ t: 'arcade_score', game: 'snake', ver: snakeVer, score: 999999999 });
    await sleep(250);
    check('越界分数被丢弃（无广播）', !guest.has('arcade_board'),
      'msgs=' + guest.q.map(x=>x.t).join(','));

    // 旧游戏版本与非当前游戏不得提交，避免重放旧局分数。
    host.drain(); guest.drain();
    guest.send({ t: 'arcade_score', game: 'snake', ver: snakeVer - 1, score: 999 });
    const stale = await guest.wait('arcade_score_rejected');
    check('旧游戏版本分数被拒', stale.code === 'stale_game');
    guest.send({ t: 'arcade_score', game: 'memory', ver: snakeVer, score: 999 });
    const inactive = await guest.wait('arcade_score_rejected');
    check('非当前游戏分数被拒', inactive.code === 'game_not_active');

    // arcade_sync 一次性拿到状态和榜单
    host.drain();
    host.send({ t: 'arcade_sync' });
    const syncState = await host.wait('arcade_state');
    const syncBoard = await host.wait('arcade_board');
    check('arcade_sync 返回当前游戏', syncState.game === 'snake');
    check('arcade_sync 返回榜单', syncBoard.board.length >= 2, 'n=' + syncBoard.board.length);

  } catch (e) {
    check('测试执行异常', false, e.message);
  } finally {
    host.close(); guest.close();
    srv.kill();
  }

  const pass = results.filter(r => r.ok).length;
  console.log(`\n结果: ${pass}/${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
