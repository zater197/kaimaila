/*
 * 云服务接入测试：验证本地数据异步落云 + 重启恢复 + 免密钥大模型
 * 用独立 uid 命名空间，测试后清理云数据库，不污染正式数据。
 */
'use strict';
const assert = require('assert');
const cloud = require('./cloud_store');
const store = require('./store');
const gift = require('./gift');

const UID = 'cloudtest_' + Date.now();
let pass = 0, fail = 0;
function T(name, fn) {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.log('  ✗', name, '-', e.message); fail++; }
}
async function AT(name, fn) {
  try { await fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.log('  ✗', name, '-', e.message); fail++; }
}

(async () => {
  console.log('== 云服务接入测试 ==');
  T('SDK 初始化可用', () => assert.strictEqual(cloud.available, true));

  // 清理历史残留，保证测试隔离
  // km_moments 云表用的是 from_uid（见 cloud_store.upsertMoment），不是本地的 from
  for (const [table, col] of [['km_moments', 'from_uid'], ['km_users', 'uid'], ['km_wallets', 'uid'], ['km_orders', 'uid']]) {
    await cloud.cloud.database.from(table).delete().like(col, 'cloudtest_%');
  }

  // 1) 写本地 + 镜像云
  store.touchUser(UID, '云测用户');
  store.setAvatar(UID, 'data:image/jpeg;base64,AAAA');
  store.follow(UID, 'friendA');
  const moment = { id: 'm_' + UID, from: UID, name: '云测用户', text: '云同步测试', time: Date.now(), likes: new Set(), comments: [] };
  store.state.moments.push(moment);
  store.saveMoments(store.state.moments);
  const w = gift.walletOf(UID);
  w.diamonds -= 5;
  cloud.upsertWallet(UID, w);
  // 限时钻双桶：只有 km_platform 快照能保存 expirable/expireAt，
  // 必须走真实云往返验证，不能像旧 test_expirable.js 那样在 KM_CLOUD=0 下假验证。
  gift.grantExpirable(UID, 321);
  const savedBucket = {
    expirable: gift.walletOf(UID).expirable,
    expireAt: gift.walletOf(UID).expireAt,
  };
  const savedIdentity = { token: 'tok_' + UID, device: 'dev_' + UID, deviceToken: 'dt_' + UID };
  if (!store.state.platform.identities) store.state.platform.identities = {};
  store.state.platform.identities[UID] = { ...savedIdentity };
  if (!store.state.platform.mentorGraduates) store.state.platform.mentorGraduates = {};
  store.state.platform.mentorGraduates[UID] = true;
  cloud.upsertPlatform(store.state.platform);
  cloud.insertOrder('o_' + UID, UID, 'tea', 5, 1, 'friendA');

  // 等待串行写队列全部落库
  await cloud.flush();

  await AT('用户资料已落云', async () => {
    const r = await cloud.cloud.database.from('km_users').select('*').eq('uid', UID);
    assert.ok(!r.error, r.error && r.error.message);
    assert.strictEqual(r.data[0].name, '云测用户');
    assert.ok(r.data[0].avatar.includes('base64'));
  });
  await AT('关注关系已落云', async () => {
    const r = await cloud.cloud.database.from('km_follows').select('*').eq('from_uid', UID).eq('to_uid', 'friendA');
    assert.ok(!r.error && r.data.length === 1);
  });
  await AT('朋友圈动态已落云', async () => {
    const r = await cloud.cloud.database.from('km_moments').select('*').eq('id', moment.id);
    assert.ok(!r.error && r.data.length === 1);
    assert.strictEqual(r.data[0].text, '云同步测试');
  });
  await AT('钱包余额已落云（永久+限时总额）', async () => {
    const r = await cloud.cloud.database.from('km_wallets').select('diamonds').eq('uid', UID);
    // km_wallets 只有总额列；永久钻与限时钻的分桶在 platform.walletBuckets。
    assert.ok(!r.error && r.data[0].diamonds === w.diamonds + savedBucket.expirable,
      'cloud=' + JSON.stringify(r.data) + ' want=' + (w.diamonds + savedBucket.expirable));
  });
  await AT('限时钻双桶进平台快照', async () => {
    // 双桶明细写在 platform 快照（km_wallets 无此列）
    const bucket = store.state.platform.walletBuckets && store.state.platform.walletBuckets[UID];
    assert.ok(bucket, 'walletBuckets 有该 uid');
    assert.strictEqual(typeof bucket.expirable, 'number');
    assert.strictEqual(typeof bucket.expireAt, 'number');
  });
  await AT('礼物订单已落云', async () => {
    const r = await cloud.cloud.database.from('km_orders').select('cost').eq('order_id', 'o_' + UID);
    assert.ok(!r.error && r.data[0].cost === 5);
  });
  await AT('幂等键可从云端读回（跨重启防重放）', async () => {
    const keys = await cloud.loadOrderKeys();
    assert.ok(Array.isArray(keys));
    assert.ok(keys.some(x => x.key === 'o_' + UID), '订单键未出现在恢复列表');
  });

  // 2) 模拟重启：清空本地 state，从云恢复
  store.state.users = {};
  store.state.follows = {};
  store.state.moments = [];
  // 模拟进程重启：内存桶被清空，但云端 km_platform 快照仍在。
  // 注意先记下期望值，再清本地桶；不清本地桶会变成"自己验证自己"。
  delete store.state.platform.walletBuckets[UID];
  delete store.state.platform.identities[UID];
  delete store.state.platform.mentorGraduates[UID];
  gift.hydrateWallet(UID, { diamonds: 0, expirable: 0, expireAt: 0, sent: 0, received: 0 });
  const freshGift = require('./gift');
  await AT('从云恢复数据（hydrate）', async () => {
    // 云数据库最终一致性：直查已可见，但全量分页拉取会滞后数秒。
    // 每轮都重新清空本地镜像，避免上一轮的部分结果被"本地优先"锁死。
    let lastErr = null, r = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      store.state.users = {};
      store.state.follows = {};
      store.state.moments = [];
      delete store.state.platform.walletBuckets[UID];
      delete store.state.platform.identities[UID];
      delete store.state.platform.mentorGraduates[UID];
      freshGift.hydrateWallet(UID, { diamonds: 0, expirable: 0, expireAt: 0, sent: 0, received: 0 });
      r = await cloud.hydrate(store, freshGift.hydrateWallet);
      try {
        assert.ok(r.ok, r.reason);
        assert.ok(store.state.users[UID], '用户未恢复');
        assert.strictEqual(store.state.users[UID].name, '云测用户');
        assert.ok(store.state.follows[UID] && store.state.follows[UID].includes('friendA'), '关注未恢复');
        assert.ok(store.state.moments.some(m => m.id === moment.id), '动态未恢复');
        const wv = freshGift.view(UID);
        assert.strictEqual(wv.diamonds, w.diamonds, '钱包余额未恢复');
        assert.strictEqual(wv.expirable, savedBucket.expirable, '限时钻未从云端恢复');
        assert.strictEqual(wv.expireAt, savedBucket.expireAt, '到期时间未从云端恢复');
        assert.deepStrictEqual(store.state.platform.identities[UID], savedIdentity, '身份凭证未从云端恢复');
        assert.strictEqual(store.state.platform.mentorGraduates[UID], true, '师徒毕业防刷标记未从云端恢复');
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        await new Promise(resolve => setTimeout(resolve, 900));
      }
    }
    if (lastErr) throw lastErr;
  });

  // 3) 免密钥大模型
  await AT('大模型对话返回真实内容', async () => {
    const reply = await cloud.aiReply('晚上一起玩狼人杀吗？', '小柔', 8000);
    assert.ok(reply && reply.length > 0, '无回复');
    console.log('     回复:', reply.slice(0, 40));
  });

  // 清理云测试数据
  await cloud.cloud.database.from('km_users').delete().eq('uid', UID);
  await cloud.cloud.database.from('km_follows').delete().eq('from_uid', UID);
  await cloud.cloud.database.from('km_moments').delete().eq('id', moment.id);
  await cloud.cloud.database.from('km_wallets').delete().eq('uid', UID);
  await cloud.cloud.database.from('km_orders').delete().eq('order_id', 'o_' + UID);
  // 平台快照是全表单行，测试不能把 uid 永久留在生产快照里。
  const buckets = store.state.platform.walletBuckets;
  let dirty = false;
  if (buckets && buckets[UID]) { delete buckets[UID]; dirty = true; }
  if (store.state.platform.identities && store.state.platform.identities[UID]) {
    delete store.state.platform.identities[UID]; dirty = true;
  }
  if (store.state.platform.mentorGraduates && store.state.platform.mentorGraduates[UID]) {
    delete store.state.platform.mentorGraduates[UID]; dirty = true;
  }
  if (dirty) {
    cloud.upsertPlatform(store.state.platform);
    await cloud.flush();
  }
  console.log(`\n结果: ${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
})();
