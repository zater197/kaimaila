/* PostgreSQL 资料更新事务边界：性别收费、资料投影、双桶钱包和幂等。 */
'use strict';

const assert = require('assert');
const Adapter = require('./persistence_postgres');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

const wallets = new Map([
  ['u_profile', { diamonds: 1200, expirable_diamonds: 100, free_gift_tickets: 0, expire_at: 4102444800000 }],
  ['u_profile_empty', { diamonds: 100, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 }],
  ['u_profile_setup', { diamonds: 50, expirable_diamonds: 20, free_gift_tickets: 0, expire_at: 4102444800000 }],
]);
const idempotency = new Set();
const outbox = [];
const entries = [];
const privateProfiles = new Map();
const identities = new Map();
const state = { users: {
  u_profile: { name: '旧名', avatar: '', gender: 'male', birthDate: '2000-01-01', genderChangeCount: 2 },
  u_profile_empty: { name: '余额用户', avatar: '', gender: 'male', birthDate: '2000-01-01', genderChangeCount: 2 },
  u_profile_setup: { name: '新用户', avatar: '', gender: '', birthDate: '', genderChangeCount: 0 },
}, platform: {} };
const pool = {
  async query(sql, params = []) {
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q)) return { rows: [] };
    if (q.includes('INSERT INTO km_users')) {
      identities.set(String(params[0]), String(params[1]));
      return { rows: [] };
    }
    if (q.includes('SELECT public_id FROM km_users')) {
      const publicId = identities.get(String(params[0]));
      return { rows: publicId ? [{ public_id: publicId }] : [] };
    }
    if (q.includes('SELECT user_id FROM km_profiles')) {
      return { rows: privateProfiles.has(String(params[0])) ? [{ user_id: String(params[0]) }] : [] };
    }
    if (q.includes('INSERT INTO km_profiles')) {
      privateProfiles.set(String(params[0]), {
        user_id: String(params[0]), birth_date_ciphertext: Buffer.from(params[4]),
        birth_date_key_version: String(params[5]),
      });
      return { rows: [] };
    }
    if (q.includes('SELECT user_id, birth_date_ciphertext') && q.includes('FROM km_profiles')) {
      return { rows: [...privateProfiles.values()] };
    }
    if (q.includes('SELECT user_id, diamonds') && q.includes('FROM km_wallet_accounts')) return { rows: [] };
    if (q.includes('INSERT INTO km_state_projections')) return { rows: [] };
    if (q.includes('SELECT payload, version FROM km_state_projections')) return { rows: [{ payload: state, version: 1 }] };
    if (q.includes('UPDATE km_state_projections')) { Object.assign(state, JSON.parse(String(params[0]))); return { rows: [] }; }
    if (q.includes('INSERT INTO km_wallet_accounts')) {
      const uid = String(params[0]);
      if (!wallets.has(uid)) wallets.set(uid, { diamonds: 0, expirable_diamonds: 0, free_gift_tickets: 0, expire_at: 0 });
      return { rows: [] };
    }
    if (q.includes('SELECT diamonds, expirable_diamonds') && q.includes('km_wallet_accounts')) {
      const w = wallets.get(String(params[0])); return { rows: w ? [{ ...w }] : [] };
    }
    if (q.includes('UPDATE km_wallet_accounts')) {
      const w = wallets.get(String(params[0]));
      if (w) { w.diamonds = Number(params[1]); w.expirable_diamonds = Number(params[2]); w.free_gift_tickets = Number(params[3]); w.expire_at = Number(params[4]) || 0; }
      return { rows: [] };
    }
    if (q.includes('FROM km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      return { rows: idempotency.has(key) ? [{ request_key: params[1] }] : [] };
    }
    if (q.includes('INSERT INTO km_idempotency_keys')) {
      const key = String(params[0]) + '|' + String(params[1]);
      if (idempotency.has(key)) return { rows: [] };
      idempotency.add(key); return { rows: [{ request_key: params[1] }] };
    }
    if (q.includes('INSERT INTO km_wallet_transactions')) return { rows: [] };
    if (q.includes('INSERT INTO km_wallet_entries')) { entries.push({ bucket: params[3], delta: params[4], reference: params[5] }); return { rows: [] }; }
    if (q.includes('INSERT INTO km_event_outbox')) { outbox.push({ ref: params[0], payload: JSON.parse(String(params[1])) }); return { rows: [] }; }
    return { rows: [] };
  },
  async connect() { return { query: (...args) => pool.query(...args), release() {} }; },
};

const paidProfile = {
  name: '新名', avatar: '', bio: '新的介绍', tags: ['狼人杀'], profileStyle: 'aurora',
  gender: 'female', birthDate: '2000-01-01', nameChangedDay: '', avatarChangedDay: '',
  genderChangeCount: 3, updatedAt: 1000,
};

(async () => {
  console.log('==== PostgreSQL 资料更新事务 ===');
  const adapter = Adapter.create(pool, { available: true, applicationAtomicFlows: true,
    birthDateKey: Buffer.alloc(32, 0x4b), birthDateKeyVersion: 'test_v1' });
  const first = await adapter.atomicProfileUpdate({ uid: 'u_profile', publicId: '100401', requestKey: 'profile-001',
    profile: paidProfile, genderCost: 1000, at: 1000 });
  ok(first.ok && !first.duplicate && first.user.gender === 'female'
    && first.user.genderChangeCount === 3 && wallets.get('u_profile').diamonds === 300
    && wallets.get('u_profile').expirable_diamonds === 0,
    '性别收费与整份资料更新在同一事务完成，优先消耗限时钻');
  const replay = await adapter.atomicProfileUpdate({ uid: 'u_profile', publicId: '100401', requestKey: 'profile-001',
    profile: paidProfile, genderCost: 1000, at: 2000 });
  ok(replay.ok && replay.duplicate && wallets.get('u_profile').diamonds === 300
    && state.users.u_profile.genderChangeCount === 3, '资料请求重放不重复扣款或增加性别次数');
  const invalid = await adapter.atomicProfileUpdate({ uid: 'u_profile', publicId: '100401', requestKey: 'profile-002',
    profile: { ...paidProfile, genderChangeCount: 99 }, genderCost: 1000 });
  ok(!invalid.ok && wallets.get('u_profile').diamonds === 300, '伪造资料状态被服务端拒绝');
  const insufficient = await adapter.atomicProfileUpdate({ uid: 'u_profile_empty', publicId: '100402', requestKey: 'profile-003',
    profile: { ...paidProfile, name: '余额不足' }, genderCost: 1000 });
  ok(!insufficient.ok && insufficient.err === '钻石不足，需1000钻石'
    && wallets.get('u_profile_empty').diamonds === 100, '性别收费余额不足不改变资料');
  const setup = await adapter.atomicProfileUpdate({ uid: 'u_profile_setup', publicId: '100403', requestKey: 'profile-004',
    profile: { ...paidProfile, name: '首登', gender: 'female', genderChangeCount: 1, birthDate: '2010-01-01' }, genderCost: 0 });
  ok(setup.ok && !setup.duplicate && wallets.get('u_profile_setup').diamonds === 50
    && state.users.u_profile_setup.gender === 'female', '首次选择性别不扣钻但仍由服务端写入资料');
  ok(state.users.u_profile.name === '新名' && state.users.u_profile.bio === '新的介绍', '服务端投影保留整份资料字段');
  ok(!Object.prototype.hasOwnProperty.call(state.users.u_profile, 'birthDate')
    && !privateProfiles.get('u_profile').birth_date_ciphertext.includes(Buffer.from('2000-01-01')),
    'JSON 投影不保存生日，PostgreSQL 资料表只保存 AES-GCM 密文');
  const runtimeStore = { state: { users: {}, platform: {} } };
  await adapter.hydrate(runtimeStore, null);
  ok(runtimeStore.state.users.u_profile.birthDate === '2000-01-01',
    '进程启动时仅由服务器解密受保护资料供年龄策略使用');
  state.users.u_legacy = { name: '旧资料', avatar: '', gender: 'female', birthDate: '2002-03-04' };
  identities.set('u_legacy', '100404');
  const migratedStore = { state: { users: {}, platform: {} } };
  await adapter.hydrate(migratedStore, null);
  ok(!Object.prototype.hasOwnProperty.call(state.users.u_legacy, 'birthDate')
    && privateProfiles.has('u_legacy'), '启动时把遗留明文迁入加密资料表并从状态投影删除');
  ok(migratedStore.state.users.u_legacy.birthDate === '2002-03-04', '遗留生日迁移后年龄策略仍可在服务端读取');
  const setupProfile = privateProfiles.get('u_profile_setup');
  privateProfiles.set('u_profile_setup', { ...setupProfile,
    birth_date_ciphertext: privateProfiles.get('u_profile').birth_date_ciphertext });
  let crossUserCipherRejected = false;
  try { await adapter.hydrate({ state: { users: {}, platform: {} } }, null); }
  catch (_) { crossUserCipherRejected = true; }
  privateProfiles.set('u_profile_setup', setupProfile);
  ok(crossUserCipherRejected, '密文与用户身份绑定，数据库行间替换会被认证失败拒绝');
  ok(outbox.some(x => x.ref === 'profile_update:u_profile:profile-001')
    && entries.some(x => x.bucket === 'wallet' && x.delta === -1000),
    '性别收费写入 outbox 和不可变钱包流水');
  console.log(`\n结果: ${pass}/12`);
})().catch(error => { console.error(error); process.exitCode = 1; });
