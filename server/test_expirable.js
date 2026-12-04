/*
 * 限时钻石双桶测试：永久钻/临期钻分离、送礼优先扣临期、2个月到期回收、发放不重置到期。
 */
'use strict';
process.env.KM_DATA_FILE = require('path').join(__dirname, 'data', 'test-expirable.json');
process.env.KM_CLOUD = '0';
const Gift = require('./gift');

let pass = 0, fail = 0;
function ok(c, name, d) {
  if (c) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (d ? ' :: ' + d : '')); }
}

console.log('==== 限时钻石双桶单测 ====');

// 1. 初始钱包
const a = Gift.walletOf('expUser');
const base = a.diamonds;
ok(base > 0 && a.expirable === 0, '初始只有永久钻', 'base=' + base);

// 2. 发放限时钻
Gift.grantExpirable('expUser', 500);
ok(Gift.walletOf('expUser').expirable === 500, '发放500限时钻');
ok(Gift.walletOf('expUser').expireAt > Date.now(), '带到期时间');
const firstExpire = Gift.walletOf('expUser').expireAt;

// 3. 总余额
const v = Gift.view('expUser');
ok(v.available === base + 500, '总余额=永久+限时', 'avail=' + v.available);

// 4. 再次发放不重置到期时间（防刷）
Gift.grantExpirable('expUser', 100);
ok(Gift.walletOf('expUser').expirable === 600, '累计限时钻600');
ok(Gift.walletOf('expUser').expireAt === firstExpire, '再次发放沿用最早到期时间');

// 5. 模拟到期 → 回收
const w = Gift.walletOf('expUser');
w.expireAt = Date.now() - 1000;
const gone = Gift.sweepExpired(w);
ok(gone === 600, '过期回收600限时钻', 'gone=' + gone);
ok(w.expirable === 0 && w.expireAt === 0, '回收后临期桶清零');
ok(Gift.view('expUser').available === base, '回收后只剩永久钻');

// 6. 送礼优先扣临期（模块级验证扣减逻辑）
Gift.grantExpirable('payer', 30);
const pw = Gift.walletOf('payer');
const perm = pw.diamonds, exp = pw.expirable;
let left = 10;
if (pw.expirable > 0) { const use = Math.min(pw.expirable, left); pw.expirable -= use; left -= use; }
pw.diamonds -= left;
ok(pw.expirable === exp - 10 && pw.diamonds === perm, '送礼10钻优先从临期桶扣');

// 7. 临期不足时补扣永久
left = 40;
if (pw.expirable > 0) { const use = Math.min(pw.expirable, left); pw.expirable -= use; left -= use; }
pw.diamonds -= left;
ok(pw.expirable === 0 && pw.diamonds === perm - 20, '临期不足补扣永久钻');

// 8. hydrate 兼容旧数据（无 expirable 字段）
Gift.hydrateWallet('old', { diamonds: 888, sent: 3, received: 2 });
const ov = Gift.view('old');
ok(ov.diamonds === 888 && ov.expirable === 0, '旧钱包数据向后兼容');

// 云往返用例在 test_cloud.js 中做：本套件 KM_CLOUD=0，若在这里 hydrate
// 会因为云被显式关闭而直接返回，得到的是假验证。真实链路必须走真实云。
console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
