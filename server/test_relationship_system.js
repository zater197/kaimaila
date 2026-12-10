/* 关系生态回归：关系确认 → 戒指库存/绑定/升级 → 相邻麦位投影 → 房间点赞 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-relationship-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
process.env.KM_TEST_ECONOMY = '1';
const Platform = require('./platform');
const store = require('./store');
const Gift = require('./gift');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

const a = 'relA', b = 'relB';
Platform.profile(a); Platform.profile(b);
store.touchUser(a, '关系甲'); store.touchUser(b, '关系乙');
store.follow(a, b); store.follow(b, a);
Platform.addIntimacy(a, b, 520, 'gift');

const pending = Platform.relationshipApplication(a, b, 'cp');
ok(pending.ok && pending.view.pending && pending.view.pending.forMe === false, 'CP申请进入待确认状态');
ok(Platform.relationshipApplication(b, a, 'cp').err === '这段关系已经在等待确认', '重复申请被拒绝');
const accepted = Platform.relationshipAccept(b, a);
ok(accepted.ok && accepted.view.bond && accepted.view.bond.type === 'cp', '对方确认后关系激活');
ok(Platform.relationshipApplication(a, b, 'cp').err === '你们已经有确认关系', '已激活关系不能重复申请');

const officiant = 'relOfficiant';
Platform.profile(officiant); store.touchUser(officiant, '主持人');
store.follow(a, officiant); store.follow(officiant, a);
const wedding = Platform.weddingCreate(a, b);
ok(wedding.ok && wedding.wedding.status === 'planning', '有效CP可以创建婚礼计划');
const stranger = 'relStranger';
Platform.profile(stranger); store.touchUser(stranger, '陌生人');
ok(Platform.weddingInvite(a, wedding.wedding.id, stranger, 'officiant').err === '只能邀请互相关注的好友参加婚礼',
  '婚礼角色不能邀请非好友');
ok(Platform.weddingInvite(a, wedding.wedding.id, officiant, 'officiant').ok, '新人可以发出主持人请柬');
ok(store.notificationsFor(officiant, 20).some(x => x.kind === 'wedding_invite' && x.weddingId === wedding.wedding.id),
  '婚礼请柬写入服务端通知中心');
ok(Platform.weddingStart(a, wedding.wedding.id).err === '请先确认主持人', '主持人未确认不能开始仪式');
ok(Platform.weddingRespond(officiant, wedding.wedding.id, true).ok, '主持人确认请柬');
ok(Platform.weddingStart(a, wedding.wedding.id).ok, '角色齐备后进入婚礼仪式状态');

const ringBalanceBefore = Gift.view(a).diamonds;
const ringRequestId = 'ring_purchase_test_001';
const buy = Platform.ringBuy(a, 'ring_shop_moon', ringRequestId);
ok(buy.ok && buy.ring && buy.ring.active, '商城戒指进入服务端库存并带有效期');
const ringBalanceAfter = Gift.view(a).diamonds;
const ringReplay = Platform.ringBuy(a, 'ring_shop_moon', ringRequestId);
ok(ringReplay.ok && ringReplay.duplicate && ringReplay.ring.id === buy.ring.id
  && Gift.view(a).diamonds === ringBalanceAfter && ringBalanceAfter < ringBalanceBefore,
  '戒指扣款与权益同快照提交，重放返回原戒指且不重复扣款');
const bind = Platform.ringBind(a, buy.ring.id, b);
ok(bind.ok && bind.view.bond.ring && bind.view.bond.ring.id === buy.ring.id, '戒指只能绑定已确认关系');
const links = Platform.relationshipLinks([a, b]);
ok(links.length === 1 && links[0].ring.name === '月光银戒', '相邻麦位生成关系链展示投影');
const relationSummary = Platform.relationshipSummary(a);
ok(relationSummary.bonds && relationSummary.bonds.length === 1
  && relationSummary.bonds[0].targetName === '关系乙'
  && relationSummary.weddingCount === 1, '关系中心返回CP/婚礼安全摘要');
ok(!Object.prototype.hasOwnProperty.call(relationSummary, 'wallet')
  && !Object.prototype.hasOwnProperty.call(relationSummary.family || {}, 'memberIds'),
  '关系中心不下发钱包和家族成员内部ID');

store.state.platform.ringInventories[a].fragments = 10;
const upgraded = Platform.ringUpgrade(a, buy.ring.id, b);
ok(upgraded.ok && upgraded.ring.grade === 'B' && upgraded.fragments === 0, '碎片服务端扣减并升级C到B');

const dropKey = Platform.key2(a, b) + '|heart';
store.state.platform.ringDrops[dropKey] = { giftCount: 999, pity: 999, drops: 0 };
const drop = Platform.giftRingDrop(a, b, 'heart', 1);
ok(drop && drop.drops.length === 1 && drop.drops[0].name === '心动星轨', '特殊礼物保底掉落戒指');
ok(Platform.roomLike('room-rel', a).ok, '房间点赞进入服务端互动事件');
ok(Platform.roomLike('room-rel', a).err === '点赞太快了', '房间点赞服务端节流');

const handler = Platform.makeHandler(new Map());
const sent = [];
const ws = { readyState: 1, send: x => sent.push(JSON.parse(x)) };
ok(handler(ws, { id: a, roomId: 'room-rel' }, { t: 'ring_inventory' }) === true,
  '戒指库存协议命中');
ok(sent.some(x => x.t === 'ring_inventory' && x.items && x.catalog), '戒指库存只返回服务端公开投影');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
