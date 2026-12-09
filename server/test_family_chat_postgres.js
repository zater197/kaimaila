/* PostgreSQL 联盟群聊事务：成员资格、消息窗口、幂等和 outbox。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const clone = value => JSON.parse(JSON.stringify(value));
const message = { messageId: 'fc_chat_001', clientMessageId: 'cm_chat_001', from: 'u_chat', text: '今晚一起开麦', at: 1000 };
const state = { platform: {
  families: { f_chat: { id: 'f_chat', name: '聊天联盟', host: 'u_chat', members: ['u_chat', 'u_member'], messages: [] } },
  familyChatRequests: {},
} };
const idempotency = new Map();
const outbox = [];
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) {
      return { rows: [{ payload: clone(state), version: 1 }] };
    }
    if (q.includes('UPDATE km_state_projections')) {
      const next = JSON.parse(String(params[0]));
      state.platform = next.platform;
      return { rows: [] };
    }
    if (q.includes('SELECT response_payload FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      const row = idempotency.get(key);
      return { rows: row ? [{ response_payload: clone(row.response) }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]) + '|' + String(params[2]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.set(key, { response: JSON.parse(String(params[4])) });
      return { rows: [{ request_key: params[2] }] };
    }
    if (q.includes('INSERT INTO km_event_outbox')) {
      outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) });
      return { rows: [] };
    }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

(async () => {
  console.log('==== PostgreSQL 联盟群聊事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true });
  const expectedFamily = clone(state.platform.families.f_chat);
  const nextFamily = clone(expectedFamily); nextFamily.messages.push(message);
  const input = { uid: 'u_chat', publicId: '500001', familyId: 'f_chat', requestKey: 'family_chat_001',
    expectedFamily, nextFamily, message, at: 1000,
    response: { ok: true, familyId: 'f_chat', message: { messageId: message.messageId } } };
  const first = await adapter.atomicFamilyChatSend(input);
  ok(first.ok && !first.duplicate && first.responsePayload.message.messageId === message.messageId,
    '联盟消息与幂等响应同事务保存');
  ok(state.platform.families.f_chat.messages.length === 1
    && state.platform.families.f_chat.messages[0].from === 'u_chat', '群聊消息进入服务端窗口');
  ok(outbox[0].ref === 'family_chat:f_chat:family_chat_001'
    && outbox[0].payload.publicId === '500001', '群聊 outbox 只发公开身份引用');
  const replay = await adapter.atomicFamilyChatSend(input);
  ok(replay.ok && replay.duplicate && state.platform.families.f_chat.messages.length === 1,
    '群聊重放不重复写消息');
  const stale = await adapter.atomicFamilyChatSend({ ...input, requestKey: 'family_chat_002' });
  ok(!stale.ok && /状态已变化/.test(stale.err), '旧消息窗口不能覆盖新消息');
  const forged = { ...input, requestKey: 'family_chat_003', message: { ...message, from: 'u_other' } };
  ok(!(await adapter.atomicFamilyChatSend(forged)).ok, '服务端拒绝冒用发送者');
  ok(idempotency.size === 1, '群聊请求号唯一幂等');
  console.log(`\n结果: ${pass}/${pass}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
