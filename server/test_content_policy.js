'use strict';

const assert = require('assert');
const Policy = require('./content_policy');

function check(name, fn) {
  fn();
  console.log('PASS ' + name);
}

check('正常房间文字允许广播', () => {
  const r = Policy.evaluate('今晚一起开麦聊天');
  assert.strictEqual(r.action, 'allow');
  assert.strictEqual(r.displayText, '今晚一起开麦聊天');
});

check('零宽字符不能绕过露骨内容拦截', () => {
  const r = Policy.evaluate('裸\u200b聊');
  assert.strictEqual(r.action, 'block');
  assert.strictEqual(r.category, 'sexual_explicit');
});

check('未成年人相关高风险内容拦截', () => {
  const r = Policy.evaluate('未成年裸照');
  assert.strictEqual(r.action, 'block');
  assert.strictEqual(r.category, 'minor_safety');
});

check('诈骗博彩诱导拦截', () => {
  const r = Policy.evaluate('稳赚不赔的博彩项目');
  assert.strictEqual(r.action, 'block');
  assert.strictEqual(r.category, 'fraud');
});

check('政治敏感内容进入人工审核', () => {
  const r = Policy.evaluate('这是一段政治敏感内容');
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.category, 'political_sensitive');
});

check('自伤风险进入人工审核', () => {
  const r = Policy.evaluate('我不想活了，想要自杀');
  assert.strictEqual(r.action, 'review');
  assert.strictEqual(r.category, 'self_harm');
});

check('审计结果只带摘要不带原文', () => {
  const raw = '请把这段私密内容永远不要写入日志';
  const r = Policy.evaluate(raw);
  assert.strictEqual(typeof r.digest, 'string');
  assert.strictEqual(r.digest.length, 16);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(r, 'matched'), false);
});

console.log('content_policy tests: 7/7');
