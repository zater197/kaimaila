'use strict';
const WebSocket = require('ws');
const uid = 'e2e_' + Date.now().toString(36);
const ws = new WebSocket('ws://127.0.0.1:3000');
const results = [];
function ok(name, cond) { results.push((cond?'✓ ':'✗ ')+name); if(!cond) process.exitCode=1; }
ws.on('open', () => {
  ws.send(JSON.stringify({t:'hello', uid, name:'E2E tester'}));
  setTimeout(()=>ws.send(JSON.stringify({t:'platform_home'})), 200);
  setTimeout(()=>ws.send(JSON.stringify({t:'sign_do'})), 400);
  setTimeout(()=>ws.send(JSON.stringify({t:'wallet_exchange', diamonds:100})), 600);
  setTimeout(()=>ws.send(JSON.stringify({t:'title_wear', zone:'home', title:'送礼达人'})), 800);
  setTimeout(()=>{ console.log(results.join('\n')); console.log('E2E_DONE'); ws.close(); }, 1200);
});
ws.on('message', d => {
  const m = JSON.parse(d.toString());
  if (m.t === 'platform_home') ok('platform_home 返回等级资产', m.profile && typeof m.profile.vip === 'number');
  if (m.t === 'sign_ok') ok('sign_do 签到成功', m.streak === 1);
  if (m.t === 'wallet_exchange_ok') ok('双币兑换成功', m.gained === 10000);
  if (m.t === 'title_wear_ok') ok('称号佩戴成功', !!m.wearing);
  if (m.t === 'err') results.push('! err: ' + m.msg);
});
setTimeout(()=>{ console.log('TIMEOUT'); process.exit(1); }, 5000);
