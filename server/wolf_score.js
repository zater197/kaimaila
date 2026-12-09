/*
 * 狼人杀积分榜 + 反作弊四闸门（服务端权威）
 * ==========================================
 * 规则来源：凶手 App「狼人杀积分榜说明」真机公示，择优实现（不学其后台暗改概率）：
 *  1. 有效局：非加密房 + 达到最低时长（6人3分钟 / 9人5分钟 / 12人10分钟）
 *  2. 失败也给一半分（降低"输就跑"动机）
 *  3. 离线逃跑：本局不得分；当月第5次起每次扣10分，不足10按0
 *  4. 防速退刷分：连续3局在首夜/第1白天出局后退场 → 冻结3局不得分；
 *     需累计3次正常完成对局才解冻（第4次正常局起恢复加分）
 *  5. 日榜每日24点、周榜每周日24点结算快照（北京时间）
 *
 * 状态挂在 store.state.platform.wolfRank，随平台状态一起落云/恢复。
 * 客户端只读：wolf_rank_req {scope:'day'|'week'} → wolf_rank
 */
'use strict';

const store = require('./store');
const events = require('./events');

const P = () => store.state.platform;
const RULES = {
  6:  { win: 4,  lose: 2, minMs: 3 * 60 * 1000 },
  9:  { win: 8,  lose: 4, minMs: 5 * 60 * 1000 },
  12: { win: 15, lose: 7, minMs: 10 * 60 * 1000 },
};
const ESCAPE_FREE_COUNT = 5;   // 当月前4次逃跑只本局0分，第5次起扣分
const ESCAPE_PENALTY = 10;
const FAST_RETREAT_LIMIT = 3;  // 连续3局早退 → 冻结
const FREEZE_GAMES = 3;        // 冻结3局
const NORMAL_TO_UNFREEZE = 3;  // 累计3次正常局解冻

function rankState() {
  if (!P().wolfRank || typeof P().wolfRank !== 'object') {
    P().wolfRank = { players: {}, day: { key: '', board: [] }, week: { key: '', board: [] } };
  }
  return P().wolfRank;
}
function player(id) {
  const r = rankState();
  const k = String(id);
  if (!r.players[k]) r.players[k] = {
    score: 0, dayScore: 0, weekScore: 0,
    escapeMonth: '', escapeCount: 0,
    fastStreak: 0, freezeLeft: 0, normalStreak: 0,
    games: 0, wins: 0, valid: 0,
  };
  return r.players[k];
}
function monthKey() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 7);
}
function dayKey() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}
function weekKey() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const day = (d.getUTCDay() + 6) % 7; // 周一=0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}
function ruleFor(n) {
  const cnt = Number(n) || 9;
  if (cnt <= 6) return { n: 6, ...RULES[6] };
  if (cnt >= 10) return { n: 12, ...RULES[12] };
  return { n: 9, ...RULES[9] };
}
/** 惰性跨日/跨周重置：读/写前先归零，避免"先加分再清零"和无人结算时的旧分残留 */
function rollover() {
  const st = rankState();
  const d = dayKey(), w = weekKey();
  for (const p of Object.values(st.players)) {
    if (!p._day) p._day = d;
    if (!p._week) p._week = w;
    if (p._day !== d) { p._day = d; p.dayScore = 0; }
    if (p._week !== w) { p._week = w; p.weekScore = 0; }
  }
  return { d, w };
}

/** 开局登记：记录开始时间/人数/是否加密房（加密房不计分） */
function begin(ctx) {
  if (!ctx || !ctx.gameId) return null;
  const rec = {
    gameId: String(ctx.gameId),
    startedAt: ctx.startedAt || Date.now(),
    players: ctx.players ? [...ctx.players].map(String) : [],
    private: !!ctx.private,
    rule: ruleFor((ctx.players || []).length),
    settled: false,
  };
  rankState().live = rankState().live || {};
  rankState().live[rec.gameId] = rec;
  return rec;
}

/** 标记早退（出局时不在房/首夜或第1白天出局后离场） */
function markEscape(gameId, uid, earlyDeath) {
  const rec = rankState().live && rankState().live[String(gameId)];
  if (!rec) return;
  rec.escapes = rec.escapes || {};
  rec.escapes[String(uid)] = { escape: true, earlyDeath: !!earlyDeath };
}

/** 结束结算：返回每个玩家的得分明细 */
function settle(gameId, winner /* 'good' | 'wolf' | 'abort' */, sideOf) {
  const st = rankState();
  const rec = st.live && st.live[String(gameId)];
  if (!rec || rec.settled) return null;
  rec.settled = true;
  const elapsed = Date.now() - rec.startedAt;
  const valid = !rec.private && elapsed >= rec.rule.minMs && winner !== 'abort';
  rollover(); // 先重置旧周期分，再加本局得分
  const d = dayKey(), w = weekKey(), mk = monthKey();
  const out = [];

  for (const id of rec.players) {
    const p = player(id);
    p.games++;
    const esc = rec.escapes && rec.escapes[String(id)];
    const isEscape = !!(esc && esc.escape);
    const early = !!(esc && esc.earlyDeath);
    let gained = 0, reason = '';

    // 冻结优先：仅"正常完成"的对局才能递减冻结额度（逃跑不能解冻）
    if (p.freezeLeft > 0) {
      if (!isEscape) p.freezeLeft--;
      reason = '速退冻结期';
    } else if (isEscape) {
      // 逃跑：本局0分；当月第5次起扣10（不足10按0）
      if (p.escapeMonth !== mk) { p.escapeMonth = mk; p.escapeCount = 0; }
      p.escapeCount++;
      reason = p.escapeCount >= ESCAPE_FREE_COUNT ? '本月逃跑扣分' : '逃跑本局0分';
      if (p.escapeCount >= ESCAPE_FREE_COUNT) {
        const before = p.score;
        p.score = Math.max(0, p.score - ESCAPE_PENALTY);
        gained = p.score - before;
      }
      // 早死+离场同样计入速退链（不能因为走了就绕过速退冻结）
      if (early) {
        p.fastStreak++;
        p.normalStreak = 0;
        if (p.fastStreak >= FAST_RETREAT_LIMIT) {
          p.freezeLeft = FREEZE_GAMES;
          p.fastStreak = 0;
        }
      } else { p.fastStreak = 0; p.normalStreak = 0; }
    } else if (!valid) {
      reason = rec.private ? '加密房不计分' : (winner === 'abort' ? '强制结束不计分' : '有效局时长不足');
      p.fastStreak = 0; p.normalStreak = 0;
    } else {
      const side = sideOf ? sideOf(id) : null;
      const win = side && winner === side;
      gained = win ? rec.rule.win : rec.rule.lose; // 失败给一半
      p.score += gained;
      p.dayScore += gained; p.weekScore += gained;
      p.valid++;
      if (win) p.wins++;
      // 速退链：早死且离场 → 累加；正常完成 → 累计解冻
      if (early) {
        p.fastStreak++;
        p.normalStreak = 0;
        if (p.fastStreak >= FAST_RETREAT_LIMIT) {
          p.freezeLeft = FREEZE_GAMES;
          p.fastStreak = 0;
          reason = '连续速退，冻结3局';
          gained = 0; // 本局也不给分
        }
      } else {
        p.normalStreak++;
        p.fastStreak = 0;
        if (p.normalStreak >= NORMAL_TO_UNFREEZE) p.normalStreak = 0;
      }
    }
    out.push({ id, gained, reason, score: p.score, won: !!(valid && sideOf && sideOf(id) && winner === sideOf(id)) });
  }

  // 结算后清理 live 记录（保留最近20条便于审计）
  st.history = (st.history || []).concat([{ gameId: rec.gameId, at: Date.now(),
    players: out, elapsed, valid, winner }]).slice(-20);
  // 单独的狼人杀结算事件供排行榜读取；不复用 game_end，避免重复推进任务/称号。
  events.emit('wolf_game_end', { gameId: rec.gameId, valid, winner, results: out });
  delete st.live[String(gameId)];
  store.saveSoon();
  return { valid, elapsed, rule: rec.rule, results: out };
}

function board(scope) {
  rollover(); // 无人结算时也能正确清零
  const st = rankState();
  const key = scope === 'week' ? 'weekKey' : 'dayKey';
  const field = scope === 'week' ? 'weekScore' : 'dayScore';
  const got = scope === 'week' ? weekKey() : dayKey();
  // 快照：结算时写入；首次访问用实时分兜底
  let snap = st[scope === 'week' ? 'week' : 'day'];
  if (!snap || snap.key !== got) {
    snap = st[scope === 'week' ? 'week' : 'day'] = { key: got, board: [] };
  }
  const rows = Object.entries(st.players)
    .map(([id, p]) => {
      const prof = store.getProfile(id) || {};
      return { id, name: prof.name || p.name || '玩家', avatar: prof.avatar || '',
        score: p[field] || 0, games: p.games, wins: p.wins,
        valid: p.valid, freezeLeft: p.freezeLeft, escapeCount: p.escapeCount };
    })
    .filter(r => r.score > 0 || r.games > 0)
    .sort((a, b) => b.score - a.score || b.wins - a.wins)
    .slice(0, 50);
  snap.board = rows.slice(0, 10); // 真正写入快照，供结算日展示
  return { scope, key: got, board: rows, snapshot: snap.board };
}

function summary(id) {
  rollover();
  const p = player(id);
  const all = Object.entries(rankState().players)
    .map(([uid, x]) => x.score)
    .sort((a, b) => b - a);
  return {
    score: p.score, dayScore: p.dayScore, weekScore: p.weekScore,
    games: p.games, wins: p.wins, valid: p.valid,
    freezeLeft: p.freezeLeft, escapeCount: p.escapeCount,
    rank: all.indexOf(p.score) + 1 || all.length + 1,
  };
}

function makeHandler() {
  return function handleWolfRank(ws, s, m) {
    const t = m && m.t;
    if (!t || t.indexOf('wolf_rank') !== 0) return false;
    if (t === 'wolf_rank_req') {
      ws.send(JSON.stringify({ t: 'wolf_rank', ...board(m.scope === 'week' ? 'week' : 'day'),
        mine: summary(s && s.id) }));
      return true;
    }
    return false;
  };
}

// 订阅狼人终局事件：由 werewolf.js 在 checkWin/forceEnd 中 emit('wolf_end', {...})
events.on((type, p) => {
  if (type !== 'wolf_end') return;
  try {
    // sides 是普通对象；兼容旧调用（闭包 sideOf）
    const sideOf = p.sides
      ? (id) => p.sides[id] || null
      : (typeof p.sideOf === 'function' ? p.sideOf : null);
    const r = settle(p.gameId, p.winner, sideOf);
    if (r && typeof p.broadcast === 'function') {
      p.broadcast({ t: 'wolf_rank_settle', valid: r.valid, results: r.results });
    }
  } catch (e) { console.error('[wolf_score] settle error', e.message); }
});

module.exports = { makeHandler, begin, markEscape, settle, board, summary,
  RULES, dayKey, weekKey, monthKey, rankState };
