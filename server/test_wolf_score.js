/*
 * 狼人杀积分榜 + 反作弊四闸门测试（纯模块级，不启服务）
 * 覆盖：有效局时长、失败给一半、逃跑本局0分/当月第5次扣分、速退冻结3局、日周榜。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-wolf-score.json');
process.env.KM_CLOUD = '0';
const W = require('./wolf_score');

let pass = 0, fail = 0;
function ok(c, name, detail) {
  if (c) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' :: ' + detail : '')); }
}

console.log('==== 狼人杀积分反作弊单测 ====');

// 用假 store 状态避免污染真实数据：wolf_score 用 store.state.platform
const store = require('./store');
store.state.platform.wolfRank = { players: {}, day: { key: '', board: [] }, week: { key: '', board: [] } };

const sideOf = id => (id.startsWith('w') ? 'wolf' : 'good');

// 1. 正常有效局（9人，胜利给8、失败给4）
let g = W.begin({ gameId: 'g1', startedAt: Date.now() - 6 * 60 * 1000,
  players: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: false });
let r = W.settle('g1', 'good', sideOf);
const a1 = W.rankState().players.a1;
ok(a1.score === 8, '9人局胜利 +8 分', 'score=' + a1.score);
const w1 = W.rankState().players.w1;
ok(w1.score === 4, '9人局失败也给一半 +4 分', 'score=' + w1.score);

// 2. 时长不足 → 本局无效，0分
W.begin({ gameId: 'g2', startedAt: Date.now() - 60 * 1000,
  players: ['fresh1', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: false });
r = W.settle('g2', 'good', sideOf);
ok(r.valid === false, '时长不足判无效局');
ok(W.rankState().players.fresh1.score === 0, '无效局不给分');

// 3. 加密房不计分
W.begin({ gameId: 'g3', startedAt: Date.now() - 6 * 60 * 1000,
  players: ['fresh2', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: true });
W.settle('g3', 'good', sideOf);
ok(W.rankState().players.fresh2.score === 0, '加密房不计分');

// 4. 逃跑：本局0分，当月第5次起扣10
W.begin({ gameId: 'g4', startedAt: Date.now() - 6 * 60 * 1000,
  players: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: false });
W.markEscape('g4', 'a4', false);
const before4 = W.rankState().players.a4.score;
W.settle('g4', 'good', sideOf);
ok(W.rankState().players.a4.score === before4, '逃跑本局不得分');
ok(W.rankState().players.a4.escapeCount === 1, '逃跑计数 +1');

// 造到第4次（仍不扣）
for (let i = 5; i <= 7; i++) {
  W.begin({ gameId: 'g' + i, startedAt: Date.now() - 6 * 60 * 1000,
    players: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: false });
  W.markEscape('g' + i, 'a4', false);
  W.settle('g' + i, 'good', sideOf);
}
ok(W.rankState().players.a4.escapeCount === 4, '第4次逃跑计数=4');
const before5 = W.rankState().players.a4.score;
W.begin({ gameId: 'g8', startedAt: Date.now() - 6 * 60 * 1000,
  players: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'w1', 'w2', 'w3'], private: false });
W.markEscape('g8', 'a4', false);
W.settle('g8', 'good', sideOf);
const after5 = W.rankState().players.a4.score;
ok(after5 <= Math.max(0, before5 - 10), '第5次逃跑扣10分（不足按0）',
  'before=' + before5 + ' after=' + after5);

// 5. 速退冻结：连续3局早死离场 → 冻结3局
for (let i = 10; i <= 12; i++) {
  W.begin({ gameId: 'g' + i, startedAt: Date.now() - 6 * 60 * 1000,
    players: ['a5', 'a2', 'a3', 'a6', 'w1', 'w2', 'w3', 'x1', 'x2'], private: false });
  W.markEscape('g' + i, 'a5', true); // 早死离场
  W.settle('g' + i, 'good', sideOf);
}
ok(W.rankState().players.a5.freezeLeft === 3, '连续3局速退→冻结3局',
  'freeze=' + W.rankState().players.a5.freezeLeft);

// 6. 榜结构
const bd = W.board('day');
ok(Array.isArray(bd.board) && bd.board.length > 0, '日榜有数据');
ok(bd.board[0].score >= bd.board[bd.board.length - 1].score, '日榜按分数降序');
const bdw = W.board('week');
ok(typeof bdw.key === 'string' && bdw.key.length === 10, '周榜 key 正确');

// 7. 重复结算幂等
const beforeDup = W.rankState().players.a1.score;
const dup = W.settle('g1', 'good', sideOf);
ok(dup === null && W.rankState().players.a1.score === beforeDup, '重复结算不重复加分');

console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
