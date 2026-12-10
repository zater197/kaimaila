/*
 * 异常玩家 / 网络故障 / 意外情况 压力测试
 * ========================================
 * 独立端口启动服务器（WW_FAST=1 仅压缩测试阶段超时，正式游戏不变）。
 * 覆盖：越权、伪造、乱序、重放、超长文本、高频刷屏、超大包、断线、
 *       房主掉线、游戏中逃跑、超时后迟到动作、攻击行数伪造等。
 */
'use strict';
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');

const PORT = 3201;
const URL = 'ws://127.0.0.1:' + PORT;
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; failures.push(name + (detail ? ' | ' + detail : '')); console.log('  ❌ ' + name + (detail ? ' | ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Bot {
  constructor(name) {
    this.name = name; this.id = null; this.msgs = []; this.waiters = []; this.cursor = 0;
    this.ws = new WebSocket(URL);
    this.ws.on('message', raw => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      this.msgs.push(m);
      const idx = this.msgs.length - 1;
      if (m.t === 'welcome' || m.t === 'hello_ok') this.id = m.publicId || m.id;
      for (const w of [...this.waiters]) {
        if (w.p(m)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          clearTimeout(w.tm);
          this.cursor = Math.max(this.cursor, idx + 1);
          w.res(m);
        }
      }
    });
    this.ws.on('error', () => {});
  }
  async open() {
    await new Promise(r => this.ws.on('open', r));
    this.send({ t: 'hello', name: this.name }); // 让服务端昵称与本地标签一致
    await this.wait(m => m.t === 'hello_ok', 1500);
  }
  send(obj) { if (this.ws.readyState === 1) this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); }
  wait(p, ms = 3000) {
    for (let i = this.cursor; i < this.msgs.length; i++) {
      if (p(this.msgs[i])) { this.cursor = i + 1; return Promise.resolve(this.msgs[i]); }
    }
    return new Promise(res => {
      const w = { p, res };
      w.tm = setTimeout(() => { const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1); res(null); }, ms);
      this.waiters.push(w);
    });
  }
  all(t) { return this.msgs.filter(m => m.t === t); }
  last(t) { const a = this.all(t); return a[a.length - 1] || null; }
  terminate() { try { this.ws.terminate(); } catch (_) {} }
  close() { try { this.ws.close(); } catch (_) {} }
}
async function health() {
  return new Promise(r => {
    http.get('http://127.0.0.1:' + PORT + '/health', res => { res.resume(); r(res.statusCode === 200); })
      .on('error', () => r(false));
  });
}
async function waitHealth(n = 60) { for (let i = 0; i < n; i++) { if (await health()) return true; await sleep(100); } return false; }
async function makeRoom(prefix, n) {
  const bots = [];
  for (let i = 0; i < n; i++) { const b = new Bot(prefix + i); await b.open(); bots.push(b); }
  bots[0].send({ t: 'room_create', name: prefix + '房' });
  const j = await bots[0].wait(m => m.t === 'room_joined', 2000);
  for (let i = 1; i < n; i++) {
    bots[i].send({ t: 'room_join', roomId: j.room.id });
    await bots[i].wait(m => m.t === 'room_joined', 2000);
  }
  bots.roomId = j.room.id;
  return bots;
}
function roleOf(b) { const m = b.last('ww_role'); return m ? m.role : null; }
async function waitPhase(b, phase, ms = 8000) { return b.wait(m => m.t === 'ww_phase' && m.phase === phase, ms); }

(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname, env: { ...process.env, PORT: String(PORT), WW_FAST: '1', WW_RELAX_START: '1', SOCIAL_BOTS: '0', KM_DATA_FILE: require('path').join(__dirname, 'data', 'test-' + PORT + '.json') },
    stdio: 'ignore',
  });
  try {
    if (!await waitHealth()) throw new Error('测试服务器启动失败');
    console.log('=== 异常玩家 / 网络故障 / 意外情况 测试开始 ===');

    // ============================================================ S1 协议越权与伪造
    console.log('\n[S1] 协议越权 / 伪造发送者 / 畸形包');
    {
      const s1 = await makeRoom('S1', 4);
      s1[1].send({ t: 'ww_start' });
      const e1 = await s1[1].wait(m => m.t === 'err', 1500);
      check('非房主发起狼人杀被拒', !!e1 && e1.msg.includes('房主'), e1 && e1.msg);
      s1[2].send({ t: 'tr_start', mode: '1v1' });
      const e2 = await s1[2].wait(m => m.t === 'err', 1500);
      check('非房主发起俄罗斯方块被拒', !!e2 && e2.msg.includes('房主'), e2 && e2.msg);
      s1[3].send({ t: 'ww_begin_vote' });
      const e3 = await s1[3].wait(m => m.t === 'err', 1500);
      check('非房主提前开票被拒', !!e3 && e3.msg.includes('房主'), e3 && e3.msg);

      s1[1].send({ t: 'chat', from: '系统管理员', name: '冒牌货', text: '伪造发送者测试' });
      const chat = await s1[0].wait(m => m.t === 'chat' && m.text === '伪造发送者测试', 1500);
      check('伪造 from/name 无效，广播用真实昵称', !!chat && chat.from === s1[1].name, chat && chat.from);
      check('聊天广播包含服务端公开ID且不下发内部UID',
        !!chat && chat.fromPublicId === s1[1].id
          && !Object.prototype.hasOwnProperty.call(chat, 'uid')
          && !Object.prototype.hasOwnProperty.call(chat, 'fromUid'));

      s1[1].send('{ this is not json');
      s1[1].send({ t: 'no_such_protocol', data: { x: 1 } });
      await sleep(250);
      check('畸形JSON与未知协议不拖垮服务器', await health());

      const out = new Bot('S1局外人'); await out.open();
      out.send({ t: 'ww_vote', target: 'fake' });
      out.send({ t: 'ww_action', act: 'kill', target: 'fake' });
      out.send({ t: 'tr_attack', lines: 999 });
      out.send({ t: 'chat', text: '我不在房间' });
      await sleep(250);
      check('不在房间的越权/攻击消息被忽略且服务健康', await health());
      out.close(); s1.forEach(b => b.close());
    }

    // ============================================================ S2 夜间技能作弊
    console.log('\n[S2] 夜里不守规则的玩家（6人局：2狼+预言家+女巫+2村民）');
    let s2, wolf1, wolf2, seer, witch, victim;
    {
      s2 = await makeRoom('S2', 6);
      s2[0].send({ t: 'ww_start' });
      for (let i = 0; i < 6; i++) await s2[i].wait(m => m.t === 'ww_role', 2000);
      const roles = s2.map(roleOf);
      wolf1 = s2[roles.indexOf('werewolf')];
      wolf2 = s2[roles.lastIndexOf('werewolf')];
      seer = s2[roles.indexOf('seer')];
      witch = s2[roles.indexOf('witch')];
      const villager = s2[roles.indexOf('villager')];
      check('6人局角色配置正确（2狼/预言家/女巫/2村民）',
        roles.filter(r => r === 'werewolf').length === 2 && roles.includes('seer') &&
        roles.includes('witch') && roles.filter(r => r === 'villager').length === 2, roles.join(','));

      await wolf1.wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
      villager.send({ t: 'ww_action', act: 'kill', target: seer.id });
      const e1 = await villager.wait(m => m.t === 'err', 1500);
      check('村民夜里伪造刀人指令被拒', !!e1, e1 && e1.msg);
      seer.send({ t: 'ww_action', act: 'kill', target: villager.id });
      const e2 = await seer.wait(m => m.t === 'err', 1500);
      check('预言家夜里伪造刀人指令被拒', !!e2, e2 && e2.msg);
      wolf1.send({ t: 'ww_action', act: 'kill', target: 'ghost-id' });
      const e3 = await wolf1.wait(m => m.t === 'err', 1500);
      check('刀人目标不存在被拒', !!e3 && e3.msg.includes('目标'), e3 && e3.msg);

      victim = s2.find(b => b !== wolf1 && b !== wolf2 && b !== witch && b !== seer).id;
      wolf1.send({ t: 'ww_action', act: 'kill', target: victim });
      // 注意：check 提示只发给预言家，不能先在狼人连接上空等 4 秒（会错过操作窗口）
      const ok1 = await seer.wait(m => m.t === 'ww_prompt' && m.act === 'check', 4000);
      check('合法刀人后流程推进到预言家', !!ok1);
      // 队友重复提交不同目标（重放攻击）：不得改写已确定的袭击目标
      wolf2.send({ t: 'ww_action', act: 'kill', target: witch.id });
      await sleep(300);

      wolf1.send({ t: 'ww_action', act: 'check', target: seer.id });
      const e4 = await wolf1.wait(m => m.t === 'err', 1200);
      check('狼人伪造查验指令被拒', !!e4, e4 && e4.msg);
      seer.send({ t: 'ww_action', act: 'check', target: seer.id });
      const e5 = await seer.wait(m => m.t === 'err', 1200);
      check('预言家查自己被拒', !!e5, e5 && e5.msg);
      seer.send({ t: 'ww_action', act: 'check', target: wolf1.id });
      const chk = await seer.wait(m => m.t === 'ww_check', 4000);
      check('合法查验返回真实身份', !!chk && chk.isWolf === true, chk && JSON.stringify(chk));

      await witch.wait(m => m.t === 'ww_prompt' && m.act === 'witch', 4000);
      seer.send({ t: 'ww_action', act: 'witch', save: true });
      const e6 = await seer.wait(m => m.t === 'err', 1200);
      check('非女巫伪造用药被拒', !!e6, e6 && e6.msg);
      witch.send({ t: 'ww_action', act: 'witch', save: true, poison: wolf1.id });
      const e7 = await witch.wait(m => m.t === 'err', 1200);
      check('同晚解药+毒药双用被拒', !!e7, e7 && e7.msg);
      witch.send({ t: 'ww_action', act: 'witch', poison: witch.id });
      const e8 = await witch.wait(m => m.t === 'err', 1200);
      check('女巫毒自己被拒', !!e8, e8 && e8.msg);
      // 女巫放弃用药（不做任何提交），等天亮
      const dawn = await waitPhase(witch, 'dawn', 6000);
      check('夜间阶段能正常推进到天亮', !!dawn);
      const dead = dawn ? dawn.dead || [] : [];
      check('队友重复提交未改写袭击目标（重放无害）',
        dead.some(d => d.publicId === victim) && !dead.some(d => d.publicId === witch.id), JSON.stringify(dead));

      // 游戏进行中房主再次开局：必须拒绝，不能重置已发的身份/盘面
      s2[0].send({ t: 'ww_start' });
      const e9 = await s2[0].wait(m => m.t === 'err', 1500);
      check('对局进行中重复开局被拒', !!e9, e9 && e9.msg);
    }

    // ============================================================ S3 投票作弊
    console.log('\n[S3] 投票阶段作弊（4人局）');
    {
      const s3 = await makeRoom('S3', 4);
      s3[0].send({ t: 'ww_start' });
      for (let i = 0; i < 4; i++) await s3[i].wait(m => m.t === 'ww_role', 2000);
      const roles = s3.map(roleOf);
      const wolf = s3[roles.indexOf('werewolf')];
      const witch = s3[roles.indexOf('witch')];
      await wolf.wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
      // 屠边规则下刀死预言家会立刻结算，投票作弊用例要求对局继续，因此只刀村民
      const villager3 = s3.find((b, i) => roles[i] === 'villager');
      const t = (villager3 || s3.find(b => b !== wolf && b !== witch)).id;
      wolf.send({ t: 'ww_action', act: 'kill', target: t });
      const dawn = await waitPhase(wolf, 'dawn', 8000);
      const deadId = dawn && dawn.dead && dawn.dead[0] ? dawn.dead[0].publicId : null;
      if (deadId) {
        await sleep(300);
        const ghost = s3.find(b => b.id === deadId);
        ghost.send({ t: 'ww_vote', target: wolf.id });
        const e1 = await ghost.wait(m => m.t === 'err', 1200);
        check('出局玩家投票被拒', !!e1, e1 && e1.msg);
      } else check('出局玩家投票被拒（本局无死者，跳过）', true);

      await waitPhase(wolf, 'vote', 8000);
      // 投票者必须是在投票阶段存活的玩家（被刀者是死者，不能作为投票者）
      const voter = s3.find(b => b !== wolf && b.id !== deadId && b.ws.readyState === 1);
      voter.send({ t: 'ww_vote', target: 'not-exist' });
      const e2 = await voter.wait(m => m.t === 'err', 1200);
      check('投票给不存在的目标被拒', !!e2 && e2.msg.includes('目标'), e2 && e2.msg);

      const first = wolf.id;
      voter.send({ t: 'ww_vote', target: first });
      voter.send({ t: 'ww_vote', target: voter.id });
      await sleep(400);
      const votesInEngine = null; // 通过开票详情间接验证
      const exiled = await waitPhase(voter, 'exiled', 8000);
      check('重复投票不会被第二次改写', !!exiled && !!exiled.detail &&
        exiled.detail.filter(d => d.name === voter.name).length === 1,
        exiled && JSON.stringify(exiled.detail));
      check('重复投票不可改票（首票生效）', !!exiled && !!exiled.detail &&
        exiled.detail.find(d => d.name === voter.name)?.target === wolf.name,
        exiled && JSON.stringify(exiled.detail));

      voter.send({ t: 'ww_suicide' });
      const e3 = await voter.wait(m => m.t === 'err', 1200);
      check('好人自爆被拒', !!e3, e3 && e3.msg);
      if (wolf.ws.readyState === 1) {
        wolf.send({ t: 'ww_suicide' });
        await sleep(300);
        wolf.send({ t: 'ww_suicide' });
        const e4 = await wolf.wait(m => m.t === 'err', 1200);
        check('狼人二次自爆被拒', !!e4, e4 && e4.msg);
      }
      s3.forEach(b => b.close());
    }

    // ============================================================ S4 网络故障
    console.log('\n[S4] 网络故障：掉线 / 房主离线 / 迟到消息 / 重连');
    {
      // 4.1 狼人行动中断线：另一狼/预言家必须能继续，超时后流程不卡死
      const s4 = await makeRoom('S4', 6);
      s4[0].send({ t: 'ww_start' });
      for (let i = 0; i < 6; i++) await s4[i].wait(m => m.t === 'ww_role', 2000);
      const roles = s4.map(roleOf);
      const wolves = s4.filter((b, i) => roles[i] === 'werewolf');
      const seer4 = s4[roles.indexOf('seer')];
      if (wolves.length >= 2) {
        await wolves[0].wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
        wolves[0].terminate();          // 模拟对方网络突然断开
        await sleep(400);
        const stillAlive = wolves[1];
        const advanced = await stillAlive.wait(m => m.t === 'ww_prompt' && m.act === 'kill', 2000)
          || await seer4.wait(m => m.t === 'ww_prompt' && m.act === 'check', 7000);
        check('狼人行动中断线后队友仍可收到提示', !!advanced, advanced && advanced.act);
        const next = await seer4.wait(m => m.t === 'ww_prompt' && m.act === 'check', 6000)
          || await waitPhase(seer4, 'dawn', 6000);
        check('掉线者所在阶段的超时计时不会被永久破坏', !!next,
          next ? (next.act || next.phase) : 'timeout');
      } else check('狼人掉线场景（本局狼人数不足，跳过）', true);
      s4.forEach(b => { if (b.ws.readyState === 1) b.close(); });

      // 4.2 房主断线：房间应转移房主而不是把其他玩家踹回大厅、销毁对局
      const s5 = await makeRoom('S5', 4);
      s5[0].send({ t: 'ww_start' });
      for (let i = 0; i < 4; i++) await s5[i].wait(m => m.t === 'ww_role', 2000);
      const oldHost = s5[0].id;
      s5[1].cursor = s5[1].msgs.length; // 只看掉线之后的新座位快照，避免匹配开局时的旧快照
      s5[0].terminate();
      await sleep(600);
      const seats = await s5[1].wait(m => m.t === 'ww_seats', 2000);
      check('房主掉线后房间仍存在并广播新座位', !!seats);
      // 直接校验转移事件；夜间阶段推进也会广播旧 host 的座位快照，不能拿它做断言
      const changed = await s5[1].wait(m => m.t === 'room_host_changed', 2000);
      check('房主掉线后自动转移房主', !!changed && changed.hostPublicId && changed.hostPublicId !== oldHost,
        changed && changed.hostPublicId);
      const outsider = new Bot('S5观察者'); await outsider.open();
      outsider.send({ t: 'room_list' });
      const list = await outsider.wait(m => m.t === 'room_list', 1500);
      check('房主掉线后房间未从大厅列表消失',
        !!list && list.rooms.some(r => r.id === s5.roomId), list && JSON.stringify(list.rooms.map(r => r.id)));
      outsider.close();
      s5.slice(1).forEach(b => b.close());

      // 4.3 迟到消息：超过操作窗口后才发出的技能必须被拒绝，不能影响后续阶段
      const s6 = await makeRoom('S6', 4);
      s6[0].send({ t: 'ww_start' });
      for (let i = 0; i < 4; i++) await s6[i].wait(m => m.t === 'ww_role', 2000);
      const roles6 = s6.map(roleOf);
      const wolf6 = s6[roles6.indexOf('werewolf')];
      const seer6 = s6[roles6.indexOf('seer')];
      await wolf6.wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
      await sleep(3200); // 超过 2.5s 的操作窗口
      wolf6.send({ t: 'ww_action', act: 'kill', target: seer6.id });
      const lateErr = await wolf6.wait(m => m.t === 'err', 1500);
      check('超时后迟到的技能指令被拒', !!lateErr, lateErr && lateErr.msg);
      const seerPrompt = await seer6.wait(m => m.t === 'ww_prompt' && m.act === 'check', 4000);
      check('迟到指令不会卡住后续阶段', !!seerPrompt);
      s6.forEach(b => b.close());

      // 4.4 游戏中重连：新连接拿新 id，不能冒充掉线玩家继续操作；
      // 正式对局禁止中途加入，重连连接只能得到明确拒绝。
      const s7 = await makeRoom('S7', 4);
      s7[0].send({ t: 'ww_start' });
      for (let i = 0; i < 4; i++) await s7[i].wait(m => m.t === 'ww_role', 2000);
      const roles7 = s7.map(roleOf);
      const wolf7 = s7[roles7.indexOf('werewolf')];
      const oldId = wolf7.id;
      wolf7.terminate();
      await sleep(300);
      const reborn = new Bot('S7重连者'); await reborn.open();
      reborn.send({ t: 'ww_action', act: 'kill', target: 'x' });
      await sleep(200);
      reborn.send({ t: 'room_join', roomId: s7.roomId });
      const joinErr = await reborn.wait(m => m.t === 'err', 1500);
      check('进行中禁止新连接冒充重连加入', !!joinErr && !reborn.all('room_joined').length,
        joinErr && joinErr.msg);
      check('新连接 id 与掉线玩家不同', reborn.id !== oldId, oldId + ' vs ' + reborn.id);
      reborn.close(); s7.forEach(b => { if (b.ws.readyState === 1) b.close(); });
    }

    // ============================================================ S8 方块攻击伪造
    console.log('\n[S8] 俄罗斯方块攻击伪造与中途掉线');
    {
      const t1 = await makeRoom('T1', 2);
      t1[0].send({ t: 'tr_start', mode: '1v1' });
      await t1[0].wait(m => m.t === 'tr_started', 2000);
      t1[1].send({ t: 'tr_attack', lines: 999999 });
      const gb = await t1[0].wait(m => m.t === 'tr_garbage', 1500);
      check('伪造999999行攻击被限制在合法范围(1-4)', !!gb && gb.lines >= 0 && gb.lines <= 4,
        gb && String(gb.lines));
      t1[0].msgs.length = 0;
      t1[1].send({ t: 'tr_attack', lines: -7 });
      t1[1].send({ t: 'tr_attack', lines: 'abc' });
      t1[1].send({ t: 'tr_attack' });
      await sleep(400);
      const bad = t1[0].all('tr_garbage');
      check('负数/字符串/空值攻击被拒或归零',
        bad.every(m => m.lines === 0 || (m.lines >= 1 && m.lines <= 4)), JSON.stringify(bad.map(m => m.lines)));
      t1[1].terminate();
      const over = await t1[0].wait(m => m.t === 'tr_gameover', 2500);
      check('对手突然掉线后正常结算不卡死', !!over, over && JSON.stringify(over.winners));
      t1[0].close();
    }

    // ============================================================ S9 刷屏 / 超大包
    console.log('\n[S9] 高频刷屏 / 超大包 / 未知消息洪泛');
    {
      const s9 = await makeRoom('S9', 2);
      s9[0].msgs.length = 0;
      for (let i = 0; i < 100; i++) s9[1].send({ t: 'chat', text: '刷屏' + i });
      await sleep(900);
      const got = s9[0].all('chat').length;
      check('1秒内100条刷屏被限流（广播<=20条）', got <= 20, '收到=' + got);

      // 头像上传后单帧上限放宽到 256KB；300KB 超大包仍应被服务端断开
      s9[0].send({ t: 'chat', text: 'X'.repeat(300 * 1024) });
      await sleep(500);
      const closed = s9[0].ws.readyState >= 2;
      check('超大包连接被服务端拒绝/断开', closed, 'readyState=' + s9[0].ws.readyState);
      check('超大包后服务器仍健康', await health());

      for (let i = 0; i < 1000; i++) s9[1].send({ t: 'unknown_' + i });
      await sleep(500);
      check('1000条未知协议洪泛后服务器仍健康', await health());
      s9.forEach(b => { if (b.ws.readyState === 1) b.close(); });
    }

    // ============================================================ S10 其它意外
    console.log('\n[S10] 其它意外：进行中房间 / 逃跑 / 不存在房间 / 结束后动作');
    {
      const s10 = await makeRoom('S10', 4);
      s10[0].send({ t: 'ww_start' });
      for (let i = 0; i < 4; i++) await s10[i].wait(m => m.t === 'ww_role', 2000);
      const outsider = new Bot('S10外人'); await outsider.open();
      outsider.send({ t: 'room_join', roomId: s10.roomId });
      const e1 = await outsider.wait(m => m.t === 'err', 1500);
      check('游戏进行中禁止加入', !!e1 && e1.msg.includes('进行中'), e1 && e1.msg);
      outsider.send({ t: 'room_join', roomId: '000000' });
      const e2 = await outsider.wait(m => m.t === 'err', 1500);
      check('加入不存在房间被拒', !!e2 && e2.msg.includes('不存在'), e2 && e2.msg);

      // 游戏中玩家逃跑：原局继续推进，新房独立
      const roles = s10.map(roleOf);
      const wolf10 = s10[roles.indexOf('werewolf')];
      const seer10 = s10[roles.indexOf('seer')];
      if (wolf10 && seer10) {
        await wolf10.wait(m => m.t === 'ww_prompt' && m.act === 'kill', 4000);
        seer10.send({ t: 'room_create', name: '逃跑者的新房' });
        const escaped = await seer10.wait(m => m.t === 'room_joined', 1500);
        check('游戏中可创建新房间（逃跑不被卡住）', !!escaped);
        // 4人局里跑掉的是预言家：按屠边规则应直接结算狼人胜，而不是卡住
        const moved = await seer10.wait(m => m.t === 'ww_prompt' && m.act === 'check', 8000)
          || await waitPhase(wolf10, 'dawn', 8000)
          || await wolf10.wait(m => m.t === 'ww_phase' && m.phase === 'gameover', 8000);
        check('有人逃跑后原对局继续推进或按屠边结算', !!moved);
      } else check('游戏中逃跑场景（角色缺失，跳过）', true);
      outsider.close(); s10.forEach(b => { if (b.ws.readyState === 1) b.close(); });
    }

    console.log('\n=== 测试结束：服务器健康 =', await health(), '===');
    console.log('通过 ' + pass + ' / ' + (pass + fail) + '，失败 ' + fail);
    if (failures.length) { console.log('\n失败项：'); failures.forEach((f, i) => console.log(' ' + (i + 1) + '. ' + f)); }
    console.log('SCORE=' + (pass / (pass + fail) * 100).toFixed(1));
  } catch (e) {
    console.error('测试脚本异常:', e);
  } finally {
    srv.kill();
  }
})();
