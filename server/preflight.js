/*
 * 上线前配置检查。
 *
 * 这个脚本只读取环境变量和路径，不启动 HTTP/WebSocket，也不打印密钥。
 * --local 允许“支付/短信/微信 QQ 尚未接入”的本机开发状态，但会明确标 WARN；
 * --production 对这些能力返回 FAIL，避免运营把半成品当成可上线版本。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const PhoneOtp = require('./phone_otp');
const Provider = require('./provider_adapter');
const DeploymentGuard = require('./deployment_guard');
const persistence = require('./persistence');
const EconomyMode = require('./economy_mode');
const { spawnSync } = require('child_process');

const ROOT = __dirname;
const args = new Set(process.argv.slice(2));
const mode = args.has('--production') ? 'production'
  : args.has('--local') ? 'local'
    : String(process.env.KM_PRODUCTION || '0') === '1' ? 'production' : 'local';
const production = mode === 'production';
const rows = [];

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key && !process.env[key]) process.env[key] = value;
  }
}

function placeholder(value) {
  return !String(value || '').trim() || /replace-with|请替换|随机字符串/i.test(String(value));
}

function add(name, status, detail, required = false) {
  rows.push({ name, status, detail, required });
}

function validSecret(value, min) {
  return !placeholder(value) && String(value).trim().length >= min;
}

function existingWritable(target) {
  let current = path.resolve(target);
  while (current && !fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  try { fs.accessSync(current, fs.constants.W_OK); return true; } catch (_) { return false; }
}

function pathCheck(name, rawPath) {
  const resolved = path.resolve(ROOT, rawPath);
  const present = fs.existsSync(resolved);
  if (present && existingWritable(resolved)) add(name, 'OK', '路径可写');
  else if (!present && existingWritable(path.dirname(resolved))) add(name, 'WARN', '目录尚未创建，首次保存时会创建');
  else add(name, 'FAIL', '路径不存在且无法写入', true);
}

loadDotEnv();

add('运行模式', 'OK', production ? 'production：缺配置将阻断启动' : 'local：未接入能力只警告');

// 预检命令行的 --production 必须直接传给闸门，不能只依赖外部环境变量；
// 否则手工执行预检时可能把本机 JSON 误显示成生产可用。
const persistenceGate = DeploymentGuard.check({ production });
add('生产持久化适配器', persistenceGate.ok ? 'OK' : production ? 'FAIL' : 'WARN',
  persistenceGate.ok
    ? persistenceGate.detail
    : production
      ? persistenceGate.detail
      : '本机模式使用 JSON 快照；接入自有事务数据库前不得切换 production', production);

if (production && persistenceGate.ok && typeof persistence.ping === 'function') {
  const probe = spawnSync(process.execPath, ['-e',
    `const p=require('./persistence'); Promise.resolve().then(()=>p.ping()).then(()=>process.exit(0)).catch(()=>process.exit(1)).finally(()=>p.close&&p.close())`,
  ], { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 12000 });
  if (probe.status === 0) add('生产数据库连接', 'OK', 'PostgreSQL 在预检时可达', true);
  else add('生产数据库连接', 'FAIL', 'PostgreSQL 连接失败或超时；不会把配置存在误判为数据库可用', true);
}

const pepperMin = production ? 32 : 16;
if (validSecret(process.env.KM_IDENTITY_PEPPER, pepperMin)) {
  add('身份摘要密钥', 'OK', `已配置（不少于 ${pepperMin} 位）`, true);
} else {
  add('身份摘要密钥', production ? 'FAIL' : 'WARN',
    production
      ? `KM_IDENTITY_PEPPER 缺失、占位或少于 ${pepperMin} 位`
      : '本机启动脚本会复用 server/data/.local-identity-pepper，不写入 APK、快照或日志', production);
}

let adminReady = validSecret(process.env.KM_ADMIN_TOKEN, 24);
if (process.env.KM_ADMIN_PRINCIPALS) {
  try {
    const principals = JSON.parse(process.env.KM_ADMIN_PRINCIPALS);
    adminReady = Array.isArray(principals) && principals.length > 0
      && principals.every(x => x && validSecret(x.token, 24));
  } catch (_) { adminReady = false; }
}
add('运营后台凭证', adminReady ? 'OK' : production ? 'FAIL' : 'WARN',
  adminReady
    ? '管理员令牌/角色列表可用'
    : production
      ? 'KM_ADMIN_TOKEN 或 KM_ADMIN_PRINCIPALS 无效'
      : '本机启动脚本会复用 server/data/.local-admin-token；令牌不写入 APK、快照或日志', production);

const strictUid = String(process.env.KM_STRICT_UID || '1') === '1';
add('严格身份模式', strictUid ? 'OK' : 'FAIL', strictUid ? '首次账号由服务端签发' : 'KM_STRICT_UID 不是 1', production);

const testEconomy = EconomyMode.isTestEconomyEnabled();
const testEconomyStatus = testEconomy ? (production ? 'FAIL' : 'WARN') : 'OK';
add('测试经济开关', testEconomyStatus,
  testEconomy ? '当前运行环境会发放测试钻石，禁止上线' : '生产记账开关正常', production);

const dualApproval = String(process.env.KM_REQUIRE_DUAL_APPROVAL || '0') === '1';
add('高风险二次审批', dualApproval ? 'OK' : production ? 'FAIL' : 'WARN',
  dualApproval ? '隐私、商品和提成高风险动作必须由第二名管理员确认' : '未强制二次审批；生产模式必须设置 KM_REQUIRE_DUAL_APPROVAL=1', production);

const dataFile = process.env.KM_DATA_FILE || path.join('data', 'store.json');
const backupDir = process.env.KM_BACKUP_DIR || path.join('data', 'backups');
pathCheck('权威快照目录', path.dirname(dataFile));
pathCheck('轮转备份目录', backupDir);

const paymentReady = validSecret(process.env.KM_PAYMENT_SECRET, 32)
  && !placeholder(process.env.KM_PAYMENT_PROVIDER);
add('支付回调', paymentReady ? 'OK' : production ? 'FAIL' : 'WARN',
  paymentReady ? '服务端回调密钥与渠道已配置' : '支付故意留到最后，当前只能看商品目录，不能入账', production);

let smsReady = false;
try { smsReady = typeof PhoneOtp.envSender() === 'function'; } catch (_) { smsReady = false; }
const smsDev = String(process.env.KM_SMS_MODE || '').toLowerCase() === 'console';
add('手机号短信', smsReady ? 'OK' : production ? 'FAIL' : 'WARN',
  smsReady ? '短信适配器已注入' : smsDev ? '仅 console 开发验证码，不可用于生产' : '未配置真实短信适配器，手机号登录会明确返回未配置', production);

// 当前代码没有接受客户端 openid/unionid 的后门；两种供应商都必须由服务端换取身份。
const providerStatus = Provider.status();
const oauthConfigured = providerStatus.wechat.configured && providerStatus.qq.configured;
const oauthSecure = providerStatus.wechat.redirectSecure && providerStatus.qq.redirectSecure;
const oauthReady = oauthConfigured && (!production || oauthSecure);
add('微信/QQ 登录', oauthReady ? 'OK' : production ? 'FAIL' : 'WARN',
  oauthReady ? '两种服务端 OAuth 适配器均已配置且生产回调使用 HTTPS'
    : !oauthConfigured ? '微信/QQ 的 AppID、密钥或回调地址未完整配置，入口会拒绝未配置授权'
      : '生产回调地址必须使用 HTTPS；本机 kaimaila:// 仅用于隔离开发', production);

let alertReady = false;
try {
  const alertUrl = new URL(String(process.env.KM_ALERT_WEBHOOK_URL || '').trim());
  alertReady = ['https:'].includes(alertUrl.protocol)
    && validSecret(process.env.KM_ALERT_WEBHOOK_SECRET, production ? 32 : 16);
} catch (_) { alertReady = false; }
add('安全告警通道', alertReady ? 'OK' : production ? 'FAIL' : 'WARN',
  alertReady
    ? '异常告警将通过 HTTPS + HMAC 异步投递，正文不含内部 UID/原始请求'
    : production
      ? '必须配置 HTTPS 的 KM_ALERT_WEBHOOK_URL 与不少于 32 位 KM_ALERT_WEBHOOK_SECRET'
      : '未配置外部告警通道；本机仍保留安全日志和告警文件，生产必须接入 HTTPS 通道', production);

const failed = rows.filter(x => x.required && x.status === 'FAIL');
const warnings = rows.filter(x => x.status === 'WARN');
console.log(`开麦啦上线前检查 · ${mode}`);
for (const row of rows) console.log(`[${row.status}] ${row.name}：${row.detail}`);
console.log(`结果：${failed.length ? 'NOT_READY' : 'READY'} · 阻断 ${failed.length} · 警告 ${warnings.length}`);
process.exitCode = failed.length ? 1 : 0;

