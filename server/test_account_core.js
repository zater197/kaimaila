'use strict';

const assert = require('assert');
const A = require('./account_core');
let pass = 0;
function ok(condition, name) { assert.ok(condition, name); pass++; console.log('  ✓ ' + name); }

console.log('==== 账户安全核心单测 ====');
const a = A.createAccount({ accountId: 'acct_001', loginId: 'User_001', password: 'correct horse battery' });
ok(a.loginId === 'user_001' && a.passwordVerifier.startsWith('scrypt$'), '账号规范化且只保存 scrypt 验证器');
ok(A.verifyPassword('correct horse battery', a.passwordVerifier), '正确密码验证通过');
ok(!A.verifyPassword('wrong password', a.passwordVerifier), '错误密码验证失败');
ok(!a.passwordVerifier.includes('correct horse'), '验证器不包含明文密码');
const s = A.authenticate(a, 'correct horse battery', 1000);
ok(!!s.token && s.tokenHash && s.expiresAt > 1000, '登录签发随机会话 token 摘要');
ok(A.sessionMatches(s, s.token, 1001), '有效会话通过恒时比较');
ok(!A.sessionMatches(s, 'not-the-token', 1001), '伪造会话被拒');
ok(!A.sessionMatches(s, s.token, s.expiresAt), '过期会话被拒');
console.log(`\n结果: ${pass}/8`);
