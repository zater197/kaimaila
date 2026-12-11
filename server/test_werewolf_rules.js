/*
 * 狼人杀规则引擎确定性单元测试
 * 直接构造裁判对象，逐条验证规则图里的硬性条款（不依赖随机发牌结果）。
 */
'use strict';
const WerewolfGame = require('./werewolf');

function makeRoom(n = 9) {
  const sent = [];
  const members = new Map();
  for (let i = 0; i < n; i++) {
    const id = 'u' + i;
    members.set(id, { id, name: 'P' + (i + 1),
      ws: { readyState: 1, send: raw => sent.push(JSON.parse(raw)) } });
  }
  return {
    id: 'TEST', members, game: null, sent,
    broadcast: payload => sent.push(payload),
    memberName: id => members.get(id)?.name || '?',
  };
}
const ROLES = ['werewolf', 'werewolf', 'werewolf', 'seer', 'witch', 'hunter',
               'villager', 'villager', 'villager'];

/** 构造一局并强制固定角色布局（方便逐条验证） */
function fixedGame() {
  const room = makeRoom(9);
  const g = new WerewolfGame(room, 'u0');
  g.start();
  [...g.players.keys()].forEach((id, i) => { g.players.get(id).role = ROLES[i]; });
  // 角色被固定后，重新发起夜晚，保证 prompt 发给的是新角色
  g.cancelTimers();
  g.enterNight();
  return { room, g, ids: [...g.players.keys()] };
}
const byRole = (g, role) => [...g.players.values()].find(p => p.role === role);

function runRuleChecks(check) {
  console.log('\n===== 规则引擎确定性测试 =====');

  check('预言家提示准确说明查验阵营', /阵营/.test(WerewolfGame.ROLE_DESC.seer) && /好人/.test(WerewolfGame.ROLE_DESC.seer), WerewolfGame.ROLE_DESC.seer);
  check('守卫提示包含可自守和不可连续守护', /可守自己/.test(WerewolfGame.ROLE_DESC.guard) && /不能连续两晚/.test(WerewolfGame.ROLE_DESC.guard), WerewolfGame.ROLE_DESC.guard);
  check('六类身份提示都明确阵营', WerewolfGame.ROLE_DESC.werewolf.includes('【狼人】') && ['seer','witch','hunter','guard','villager'].every(role => WerewolfGame.ROLE_DESC[role].includes('【好人】')));

  // 死因角标只使用服务端已公开的四类原因，不夹带身份信息。
  {
    const { g, ids } = fixedGame();
    const cases = [
      [ids[0], '被狼人袭击', 'wolf'],
      [ids[1], '中毒身亡', 'poison'],
      [ids[2], '被投票处决', 'vote'],
      [ids[3], '被猎人射杀', 'hunter'],
    ];
    cases.forEach(([id, how]) => g.killPlayer(id, how));
    const rows = g.publicPlayers();
    check('四类公开死因映射为稳定角标编码',
      cases.every(([id, , mark]) => rows.find(row => row.publicId === id)?.deathMark === mark),
      rows.filter(row => !row.alive).map(row => row.deathMark).join(','));
    check('中途出局仍不公开身份', rows.filter(row => !row.alive).every(row => row.role === null));
    g.cancelTimers();
  }

  // 1) 同晚双药被拒 + 合法用药生效
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf'), seer = byRole(g, 'seer'), witch = byRole(g, 'witch');
    const victim = byRole(g, 'villager');
    g.nightAction(wolf, { target: victim.id });
    g.nightAction(seer, { target: byRole(g, 'hunter').id });
    const err = g.nightAction(witch, { save: true, poison: byRole(g, 'hunter').id });
    check('同晚双药被拒', !!err.err && err.err.includes('一瓶'), err.err || '未拒绝');
    const ok = g.nightAction(witch, { save: true });
    check('女巫合法救人与结算', ok.ok && g.saveUsed === true && victim.alive === true,
      'saveUsed=' + g.saveUsed + ' victim.alive=' + victim.alive);
    check('解药用后当日不重复', !!g.nightAction(witch, { save: true }).err);
    g.cancelTimers();
  }

  // 2) 解药跨夜不可复用（每局仅一次）
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf'), seer = byRole(g, 'seer'), witch = byRole(g, 'witch');
    const victim = byRole(g, 'villager');
    g.nightAction(wolf, { target: victim.id });
    g.nightAction(seer, { target: byRole(g, 'hunter').id });
    g.nightAction(witch, { save: true });
    check('首夜救人成功', victim.alive, 'victim.alive=' + victim.alive);
    g.enterNight();  // 第二夜
    g.nightAction(wolf, { target: byRole(g, 'villager').id });
    g.nightAction(seer, { target: byRole(g, 'hunter').id });
    const err = g.nightAction(witch, { save: true });
    check('解药跨夜二次被拒', !!err.err && err.err.includes('解药'), err.err || '未拒绝');
    g.cancelTimers();
  }

  // 3) 女巫可自救
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf'), seer = byRole(g, 'seer'), witch = byRole(g, 'witch');
    g.nightAction(wolf, { target: witch.id });
    g.nightAction(seer, { target: byRole(g, 'hunter').id });
    g.nightAction(witch, { save: true });
    check('女巫可自救', witch.alive, 'witch.alive=' + witch.alive);
    g.cancelTimers();
  }

  // 4) 猎人被狼人袭击 → 可开枪
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf'), seer = byRole(g, 'seer'), witch = byRole(g, 'witch');
    const hunter = byRole(g, 'hunter');
    g.nightAction(wolf, { target: hunter.id });
    g.nightAction(seer, { target: byRole(g, 'villager').id });
    g.nightAction(witch, {});
    check('猎人被刀登记开枪', g.pendingHunts.length === 1 && g.phase !== 'hunt',
      'phase=' + g.phase);
    g.processHunt();
    check('猎人开枪提示发出', g.phase === 'hunt', 'phase=' + g.phase);
    const target = byRole(g, 'villager');
    const r = g.huntAction(hunter, { target: target.id });
    check('猎人开枪带走目标', r.ok && !target.alive, 'target.alive=' + target.alive);
    g.cancelTimers();
  }

  // 5) 猎人被毒 → 技能不触发
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf'), seer = byRole(g, 'seer'), witch = byRole(g, 'witch');
    const hunter = byRole(g, 'hunter');
    g.nightAction(wolf, { target: byRole(g, 'villager').id });
    g.nightAction(seer, { target: byRole(g, 'villager').id });
    g.nightAction(witch, { poison: hunter.id });
    check('猎人被毒不开枪', !hunter.alive && g.pendingHunts.length === 0 &&
      g.phase !== 'hunt', 'phase=' + g.phase);
    g.cancelTimers();
  }

  // 6) 狼人自爆 → 立即进入下一夜
  {
    const { g } = fixedGame();
    const wolf = byRole(g, 'werewolf');
    g.cancelTimers();
    g.phase = 'speech';
    const before = g.dayNo;
    const r = g.suicide(wolf);
    check('狼人自爆立即入夜', r.ok && g.phase === 'night' && g.dayNo === before + 1,
      `phase=${g.phase} day=${before}->${g.dayNo}`);
    const err = g.suicide(wolf);
    check('已出局狼人不能再次自爆', !!err.err && err.err.includes('存活'));
    g.cancelTimers();
  }

  // 7) 平票无人出局
  {
    const { g } = fixedGame();
    g.cancelTimers();
    g.phase = 'vote';
    const alive = g.aliveIds();
    alive.forEach((id, i) => { g.castVote({ id }, alive[(i + 1) % alive.length]); });
    check('平票无人出局', g.phase === 'exiled' && g.aliveIds().length === 9,
      'alive=' + g.aliveIds().length);
    g.cancelTimers();
  }

  // 8) 弃票不计入最高票
  {
    const { g } = fixedGame();
    g.cancelTimers();
    g.phase = 'vote';
    const alive = g.aliveIds();
    for (let i = 0; i < alive.length - 1; i++) g.castVote({ id: alive[i] }, alive[1]);
    g.castVote({ id: alive[alive.length - 1] }, 'skip');
    check('多数票放逐+弃票不干扰', g.phase === 'exiled' && !g.players.get(alive[1]).alive,
      'target.alive=' + g.players.get(alive[1]).alive);
    g.cancelTimers();
  }

  // 9) 屠边：神职全灭 / 平民全灭即狼胜，不要求杀光所有人
  {
    const { g, room } = fixedGame();
    g.cancelTimers();
    const gods = [...g.players.values()].filter(p =>
      ['seer', 'witch', 'hunter'].includes(p.role));
    const villagers = [...g.players.values()].filter(p => p.role === 'villager');
    gods.slice(0, 2).forEach(p => { p.alive = false; });
    villagers.slice(0, 2).forEach(p => { p.alive = false; });
    check('屠边未达成时不提前结算', !g.checkWin() && g.phase !== 'gameover',
      'phase=' + g.phase);
    gods[2].alive = false;
    const won = g.checkWin();
    const over = room.sent.filter(x => x.t === 'ww_phase' && x.phase === 'gameover').pop();
    check('神职全灭判狼人胜（屠神边）',
      won && g.phase === 'gameover' && over?.winner === 'wolf' && /屠神边/.test(over.reason || ''),
      'winner=' + (over && over.winner) + ' reason=' + (over && over.reason));
    g.cancelTimers();
  }
  {
    const { g, room } = fixedGame();
    g.cancelTimers();
    [...g.players.values()].filter(p => p.role === 'villager')
      .forEach(p => { p.alive = false; });
    const won = g.checkWin();
    const over = room.sent.filter(x => x.t === 'ww_phase' && x.phase === 'gameover').pop();
    check('平民全灭判狼人胜（屠民边）',
      won && over?.winner === 'wolf' && /屠民边/.test(over.reason || ''),
      'winner=' + (over && over.winner));
    g.cancelTimers();
  }
  {
    const { g, room } = fixedGame();
    g.cancelTimers();
    [...g.players.values()].filter(p => p.role === 'werewolf')
      .forEach(p => { p.alive = false; });
    const won = g.checkWin();
    const over = room.sent.filter(x => x.t === 'ww_phase' && x.phase === 'gameover').pop();
    check('三狼全出局判好人胜', won && over?.winner === 'good',
      'winner=' + (over && over.winner));
    g.cancelTimers();
  }

  // 10) 掉线不卡死
  {
    const { g, ids } = fixedGame();
    const before = g.phase;
    g.onLeave(ids[0]);
    check('掉线玩家标记出局且不阻塞', !g.players.get(ids[0]).alive && g.phase === before,
      'phase=' + g.phase);
    g.cancelTimers();
  }
}

module.exports = runRuleChecks;
