/* 装扮目录、服务端购买、穿戴和公开资料投影回归。 */
'use strict';

const { spawn } = require('child_process');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const fs = require('fs');
const net = require('net');

let PORT = 0;
let dataFile = '';
let srv = null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && address.port;
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}
function healthy() {
  return new Promise(resolve => {
    const req = http.get(`http://127.0.0.1:${PORT}/health`, res => {
      res.resume(); resolve(res.statusCode === 200);
    });
    req.setTimeout(500, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    if (await healthy()) return;
    await sleep(100);
  }
  throw new Error(`server did not become healthy on ${PORT}`);
}
let pass = 0, fail = 0;
const check = (name, ok) => { if (ok) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } };

class Client {
  constructor() { this.q = []; this.waiters = []; this.publicId = ''; }
  async open(name) {
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    await new Promise((resolve, reject) => { this.ws.once('open', resolve); this.ws.once('error', reject); });
    this.ws.on('message', raw => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'hello_ok') this.publicId = m.publicId;
      const i = this.waiters.findIndex(x => x.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0].resolve(m); else this.q.push(m);
    });
    this.ws.send(JSON.stringify({ t: 'hello', name }));
    await this.wait(m => m.t === 'hello_ok');
  }
  wait(pred, ms = 4000) {
    const i = this.q.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.q.splice(i, 1)[0]);
    return new Promise(resolve => {
      const item = { pred, resolve }; this.waiters.push(item);
      setTimeout(() => { const at = this.waiters.indexOf(item); if (at >= 0) { this.waiters.splice(at, 1); resolve(null); } }, ms);
    });
  }
  send(message) { this.ws.send(JSON.stringify(message)); }
  close() { this.ws.close(); }
}

(async () => {
  PORT = await freePort();
  dataFile = path.join(__dirname, 'data', 'test-' + PORT + '.json');
  srv = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), SOCIAL_BOTS: '0', KM_TEST_ECONOMY: '1',
      KM_DATA_FILE: dataFile },
    stdio: 'ignore',
  });
  await waitForServer();
  const c = new Client();
  await c.open('装扮验收');

  c.send({ t: 'asset_catalog' });
  let m = await c.wait(x => x.t === 'asset_catalog');
  const basic = m && m.items && m.items.find(x => x.id === 'frame_basic');
  const moon = m && m.items && m.items.find(x => x.id === 'frame_moon');
  check('目录由服务端下发且默认头像框已拥有', !!basic && basic.owned && basic.wearing);
  check('目录只返回公开商品字段', !!moon && !('uid' in moon) && !('diamonds' in moon) && moon.price === 199);

  const assetRequestId = 'asset_purchase_test_0001';
  c.send({ t: 'asset_buy', assetId: 'frame_moon', clientOrderId: assetRequestId });
  m = await c.wait(x => x.t === 'asset_buy_ok' || x.t === 'err');
  check('购买由服务端扣款并写入拥有权', !!m && m.t === 'asset_buy_ok' && m.asset && m.asset.owned);
  const purchased = JSON.parse(fs.readFileSync(dataFile, 'utf8')).platform;
  const uid = purchased.publicIds.byId[c.publicId];
  check('扣款、流水、请求幂等键和装扮库存同快照提交',
    !!uid && purchased.walletBuckets[uid].diamonds === 9801
      && purchased.assetInventories[uid].owned.includes('frame_moon')
      && purchased.walletLedger.some(row => row.uid === uid && row.reference === `wallet:asset_buy:${uid}:${assetRequestId}:debit`)
      && !!purchased.walletActions[`${uid}|asset_buy|${assetRequestId}`]);
  c.send({ t: 'asset_buy', assetId: 'frame_moon', clientOrderId: assetRequestId });
  m = await c.wait(x => x.t === 'asset_buy_ok' || x.t === 'err');
  check('购买请求重放返回重复成功且不再次扣款', !!m && m.t === 'asset_buy_ok' && m.duplicate
    && m.wallet && m.wallet.diamonds === 9801);
  c.send({ t: 'asset_buy', assetId: 'mount_cloud', clientOrderId: assetRequestId });
  m = await c.wait(x => x.t === 'asset_buy_ok' || x.t === 'err');
  check('同一请求号不能换商品重放', !!m && m.t === 'err' && /请求号/.test(m.msg));

  c.send({ t: 'asset_wear', slot: 'frame', assetId: 'frame_moon' });
  m = await c.wait(x => x.t === 'asset_wear_ok' || x.t === 'err');
  check('穿戴由服务端校验位置与拥有权', !!m && m.t === 'asset_wear_ok' && m.wearing.frame === 'frame_moon');

  c.send({ t: 'user_profile', publicId: c.publicId });
  m = await c.wait(x => x.t === 'user_profile_ok');
  check('公开资料反映当前穿戴结果', !!m && m.platform && m.platform.assets && m.platform.assets.frame === '月光边框');
  check('公开资料仍不下发钱包和资产账本', !!m && !('gold' in m.platform) && !('diamonds' in m.platform)
    && !('assetInventory' in m.platform));

  c.send({ t: 'room_create', name: '装扮展示房', kind: 'chat' });
  m = await c.wait(x => x.t === 'room_joined');
  const seat = m && m.seats && m.seats.find(x => x && x.publicId === c.publicId);
  check('房间麦位只投影当前穿戴的公开资产', !!seat && seat.assets && seat.assets.frame === '月光边框'
    && !('owned' in seat.assets) && !('price' in seat.assets));

  c.send({ t: 'asset_wear', slot: 'aura', assetId: 'mount_cloud' });
  m = await c.wait(x => x.t === 'err');
  check('服务端拒绝跨位置穿戴', !!m && m.code === 'asset_wear_failed');

  c.close(); if (srv) srv.kill();
  console.log(`\n=== 汇总：通过 ${pass} / 失败 ${fail} ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); if (srv) srv.kill(); process.exit(1); });
