/* 联盟群聊协议专项：公开投影、成员广播、历史读取、内容安全。 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-family-chat-' + process.pid + '.json');
process.env.KM_CLOUD = '0';
process.env.KM_SECURITY_LOG = require('path').join(require('os').tmpdir(), 'kaimaila-family-chat-security-' + process.pid + '.jsonl');
const Platform = require('./platform');
const store = require('./store');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
function client(id) {
  const messages = [];
  return { id, roomId: '', ws: { readyState: 1, send: raw => messages.push(JSON.parse(raw)) }, messages };
}

console.log('==== 联盟群聊协议 ===');
const host = client('familyChatHost');
const member = client('familyChatMember');
store.touchUser(host.id, '联盟房主'); store.touchUser(member.id, '联盟成员');
Platform.profile(host.id).noble = true;
const family = Platform.familyCreate(host.id, '群聊联盟');
ok(family.ok, '创建联盟');
ok(Platform.familyJoin(family.id, member.id).ok, '加入联盟');

const sessions = new Map([[host.ws, host], [member.ws, member]]);
const handle = Platform.makeHandler(new Map(), sessions);
handle(host.ws, host, { t: 'family_chat_send', text: '今晚一起开麦', clientMessageId: 'family-client-1' });
ok(host.messages.some(x => x.t === 'family_chat_send_ok'), '发送者收到群聊回执');
const broadcast = member.messages.find(x => x.t === 'family_chat_message');
ok(!!broadcast && broadcast.message && broadcast.message.text === '今晚一起开麦', '联盟成员收到实时广播');
ok(!!broadcast && broadcast.message.fromPublicId && !Object.prototype.hasOwnProperty.call(broadcast.message, 'from'),
  '广播不包含内部UID');

handle(member.ws, member, { t: 'family_chat_history' });
const history = member.messages.find(x => x.t === 'family_chat_history');
ok(!!history && history.messages.length === 1 && history.family.memberList.length === 2,
  '成员可以读取服务端群聊历史和公开成员列表');
ok(!!history && !Object.prototype.hasOwnProperty.call(history.family, 'memberIds')
  && !Object.prototype.hasOwnProperty.call(history.family, 'host'),
  '历史响应不包含家族内部成员ID');

const before = member.messages.filter(x => x.t === 'family_chat_message').length;
handle(host.ws, host, { t: 'family_chat_send', text: '这里有色情服务', clientMessageId: 'family-client-block' });
const blocked = host.messages.find(x => x.t === 'err' && x.code === 'content_blocked');
ok(!!blocked, '联盟群聊拦截涉黄消息');
ok(member.messages.filter(x => x.t === 'family_chat_message').length === before,
  '被拦截消息不会广播给联盟成员');

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
