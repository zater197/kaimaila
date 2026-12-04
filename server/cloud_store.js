/*
 * 云服务适配层：把开麦啦的本地数据镜像到 WorkBuddy 云数据库 + 免密钥大模型
 * =========================================================================
 * 设计原则：
 *  1. 本地内存仍是运行权威（同步 API 不变，保证狼人杀/方块等实时逻辑与既有测试零回归）；
 *     云数据库是「持久化镜像」——写入异步落云，进程重启后从云恢复，解决「重启丢数据」。
 *  2. 写入串行化队列：同一 uid 的多次更新按序落库，避免余额/资料被旧值覆盖。
 *  3. 云调用失败只记日志、绝不让本地请求失败（云是增强，不是单点）。
 *  4. 单一 SDK 客户端初始化，endpoint/publishableKey 全部来自 cloud_config（publicConfig）。
 *  5. 大模型免密钥调用，仅用于陪玩机器人的拟人回复；失败降级到原有固定话术。
 */
'use strict';

const cfg = require('./cloud_config');
const { createWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk');

let cloud = null;
let available = false;
try {
  if (cfg.enabled) {
    cloud = createWorkBuddyCloud({
      endpoint: cfg.endpoint,
      oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
      publishableKey: cfg.publishableKey,
    });
    available = true;
  }
} catch (e) {
  console.error('[cloud] init failed', e.message);
  available = false;
}

// 串行写入队列：保证落库顺序与本地变更顺序一致。
// 网络抖动/云端 429 时按序重试 2 次（指数退避），重试耗尽才告警，避免静默丢数据。
let queue = Promise.resolve();
const MAX_WRITE_RETRY = 2;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function enqueue(fn) {
  if (!available) return;
  const WRITE_TIMEOUT = 8000; // 单次云写超时：挂起的 upsert 不能永久阻塞整条串行队列
  const run = async () => {
    let lastErr;
    for (let attempt = 0; attempt <= MAX_WRITE_RETRY; attempt++) {
      let timer;
      try {
        return await Promise.race([
          Promise.resolve().then(fn),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('cloud write timeout')), WRITE_TIMEOUT); }),
        ]);
      } catch (e) {
        lastErr = e;
        if (attempt < MAX_WRITE_RETRY) await sleep(200 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    // 重试耗尽：按时间限频告警（每 30 秒最多一次），既能提醒运维又不会刷屏，
    // 也不会像旧版 _warned 那样首次之后全部静默。本地仍权威，不让业务请求失败。
    const now = Date.now();
    if (!enqueue._lastWarn || now - enqueue._lastWarn > 30000) {
      console.error('[cloud] write failed after retries (local still authoritative):',
        lastErr && (lastErr.message || lastErr));
      enqueue._lastWarn = now;
    }
  };
  queue = queue.then(run).catch(e => {
    // run 内部已消化异常；这里只兜底防止队列链断裂
  });
}

function ok(r) { return r && !r.error; }

/** 等待所有已排队的云写入完成（测试/优雅退出用） */
function flush() { return available ? queue : Promise.resolve(); }

/* ------------------------------ 启动恢复 ------------------------------ */

/** 云数据库单次 select 最多返回 1000 行，必须分页拉全，否则新用户永远恢复不到 */
async function selectAll(table) {
  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    // 云查询必须有超时：否则一次挂起会让 cloudReady 永远不 resolve，
    // 所有持久化写都排在它后面，整个服务等于假死。超时后本地仍是权威。
    let timer;
    const r = await Promise.race([
      cloud.database.from(table).select('*').range(from, from + PAGE - 1),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('cloud read timeout: ' + table)), 6000); }),
    ]).finally(() => clearTimeout(timer));
    if (!ok(r) || !Array.isArray(r.data)) break;
    rows.push(...r.data);
    if (r.data.length < PAGE) break;
  }
  return rows;
}

/** 从云数据库拉回全部持久化数据，合并进本地 store / wallet 提供者 */
async function hydrate(store, walletHydrate) {
  if (!available) return { ok: false, reason: 'disabled' };
  try {
    // 逐表容错：一张表超时不能把其它已成功恢复的数据全部丢掉。
    // Promise.all 的"全有或全无"会让一次慢查询把整个 hydrate 判失败，
    // 服务随后以本地默认数据运行，反而可能用默认余额覆盖云端真实钱包。
    const tables = ['km_users', 'km_follows', 'km_moments', 'km_wallets', 'km_platform'];
    const rows = {};
    for (const t of tables) {
      try { rows[t] = await selectAll(t); }
      catch (e) { rows[t] = []; console.error('[cloud] partial hydrate failed:', t, e.message); }
    }
    const [userRows, followRows, momentRows, walletRows, platformRows] =
      tables.map(t => rows[t]);
    const users = { data: userRows }, follows = { data: followRows };
    const moments = { data: momentRows }, wallets = { data: walletRows };
    let nUsers = 0, nFollows = 0, nMoments = 0, nWallets = 0, nPlatform = 0;
    // 平台资产：整包镜像只存一行（row_key='all'）。恢复时合并进 store.state.platform。
    // 云端是镜像、本地是权威：只有当本地该子表为空时才接受云端快照，避免覆盖新数据。
    if (Array.isArray(platformRows) && platformRows.length) {
      const row = platformRows.find(r => r && r.row_key === 'all');
      if (row && row.data) {
        try {
          const snap = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
          if (snap && typeof snap === 'object') {
            const cur = store.state.platform || {};
            // 云端 rev 更新时以云端为准（冷启动 cur=0 也属此列）；
            // 本地 rev 更高才保留本地新写入，避免旧快照回滚。
            const cloudAuthoritative = Number(snap.rev || 0) > Number(cur.rev || 0);
            // 版本守卫：串行写队列里超时重试可能让旧快照后到，不能反过来覆盖新状态。
            if (Number(snap.rev || 0) < Number(cur.rev || 0)) {
              console.warn('[cloud] skip stale platform snapshot', snap.rev, '<', cur.rev);
            } else {
            cur.rev = Math.max(Number(cur.rev || 0), Number(snap.rev || 0));
            // 整包镜像类（本地权威）：本地非空时不覆盖，避免旧快照冲掉新数据
            for (const k of ['profiles', 'relations', 'fans', 'mentors', 'families', 'guards',
              'roomLevels', 'orders']) {
              if (snap[k] && typeof snap[k] === 'object' && Object.keys(snap[k]).length) {
                if (!cur[k] || !Object.keys(cur[k]).length) cur[k] = snap[k];
              }
            }
            // 关键状态按字段合并：云端有的键补齐到本地，本地已有的更值优先（不整包丢弃）
            for (const k of ['wolfRank', 'reddots', 'identities', 'walletBuckets', 'mentorGraduates']) {
              if (!snap[k] || typeof snap[k] !== 'object') continue;
              if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
              if (k === 'walletBuckets' || k === 'identities' || k === 'reddots' || k === 'mentorGraduates') {
                // 扁平 map：逐 uid 补齐，本地值优先
                for (const [id, val] of Object.entries(snap[k])) {
                  if (cloudAuthoritative || cur[k][id] === undefined) cur[k][id] = val;
                }
              } else if (k === 'wolfRank') {
                // 榜单根对象：冷启动整体采用云端，运行期只补本地缺字段
                for (const [f, val] of Object.entries(snap[k])) {
                  if (cloudAuthoritative || cur[k][f] === undefined) cur[k][f] = val;
                }
              }
            }
            // 在途对局记录不跨进程恢复，避免重启后结算幽灵局
            if (cur.wolfRank && cur.wolfRank.live) cur.wolfRank.live = {};
            nPlatform = 1;
            }
          }
        } catch (e) { console.error('[cloud] platform snapshot parse failed:', e.message); }
      }
    }
    if (ok(users) && Array.isArray(users.data)) {
      for (const u of users.data) {
        if (!u || !u.uid) continue;
        const cur = store.state.users[u.uid] || {};
        store.state.users[u.uid] = {
          name: u.name || cur.name || '玩家',
          avatar: u.avatar || cur.avatar || '',
          lastSeen: u.last_seen || cur.lastSeen || 0,
        };
        nUsers++;
      }
    }
    if (ok(follows) && Array.isArray(follows.data)) {
      for (const f of follows.data) {
        if (!f || !f.from_uid) continue;
        if (!store.state.follows[f.from_uid]) store.state.follows[f.from_uid] = [];
        if (!store.state.follows[f.from_uid].includes(f.to_uid)) store.state.follows[f.from_uid].push(f.to_uid);
        nFollows++;
      }
    }
    if (ok(moments) && Array.isArray(moments.data) && moments.data.length) {
      store.state.moments = moments.data.map(m => ({
        id: m.id, from: m.from_uid, name: m.name, text: m.text, time: m.time,
        // 内存里 likes 必须是 Set：social.js 的 momentView/setLike 用 .has/.delete
        likes: new Set(safeParseArr(m.likes)), comments: safeParseArr(m.comments),
      }));
      nMoments = store.state.moments.length;
    }
    if (ok(wallets) && Array.isArray(wallets.data) && walletHydrate) {
      // 双桶准确值存在 platform 快照的 walletBuckets（km_wallets 表只有合并总额），
      // platform 快照已在上方恢复，这里优先读回桶明细，缺失时回退到总额。
      const buckets = (store.state.platform && store.state.platform.walletBuckets) || {};
      for (const w of wallets.data) {
        if (!w || !w.uid) continue;
        const b = buckets[String(w.uid)];
        walletHydrate(w.uid, b ? {
          diamonds: b.diamonds, expirable: b.expirable, expireAt: b.expireAt,
          sent: w.sent, received: w.received,
        } : {
          diamonds: w.diamonds, expirable: 0, expireAt: 0,
          sent: w.sent, received: w.received,
        });
        nWallets++;
      }
    }
    console.log(`[cloud] hydrated users=${nUsers} follows=${nFollows} moments=${nMoments} wallets=${nWallets} platform=${nPlatform}`);
    return { ok: true, users: nUsers, follows: nFollows, moments: nMoments, wallets: nWallets, platform: nPlatform };
  } catch (e) {
    console.error('[cloud] hydrate failed (local data kept):', e.message);
    return { ok: false, reason: e.message };
  }
}

function safeParseArr(s) {
  try { const a = JSON.parse(s); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

/* ------------------------------ 写入镜像 ------------------------------ */

function upsertUser(uid, profile) {
  enqueue(() => cloud.database.from('km_users').upsert({
    uid: String(uid),
    name: profile.name || '玩家',
    avatar: profile.avatar || '',
    last_seen: profile.lastSeen || Date.now(),
  }, { onConflict: 'uid' }));
}

function upsertFollow(from, to) {
  enqueue(() => cloud.database.from('km_follows').upsert({
    from_uid: String(from), to_uid: String(to),
  }, { onConflict: 'from_uid,to_uid' }));
}

function deleteFollow(from, to) {
  enqueue(() => cloud.database.from('km_follows').delete()
    .eq('from_uid', String(from)).eq('to_uid', String(to)));
}

/** Set / 数组统一转数组：内存里 likes 是 Set，Array.isArray(Set) 恒 false，
 *  之前用 Array.isArray 判断会把所有点赞写成 []，重启后点赞全丢。 */
function toArray(v) {
  if (v instanceof Set) return [...v];
  if (Array.isArray(v)) return v;
  return [];
}

function upsertMoment(m) {
  enqueue(() => cloud.database.from('km_moments').upsert({
    id: String(m.id), from_uid: m.from, name: m.name, text: m.text, time: m.time,
    likes: JSON.stringify(toArray(m.likes)),
    comments: JSON.stringify(toArray(m.comments)),
  }, { onConflict: 'id' }));
}

function upsertWallet(uid, w) {
  // km_wallets 表只有 diamonds/sent/received 三列（云端 schema 不可动态加列），
  // 保持这三列向后兼容；限时钻双桶写进 platform 的 JSON 快照（schema-free）。
  enqueue(() => cloud.database.from('km_wallets').upsert({
    uid: String(uid), diamonds: (w.diamonds || 0) + (w.expirable || 0),
    sent: w.sent || 0, received: w.received || 0,
  }, { onConflict: 'uid' }));
  // 双桶明细进 platform 快照（延迟 require 避免与 store.js 循环依赖）
  const store = require('./store');
  const p = store.state.platform;
  if (!p.walletBuckets) p.walletBuckets = {};
  p.walletBuckets[String(uid)] = { diamonds: w.diamonds || 0,
    expirable: w.expirable || 0, expireAt: w.expireAt || 0 };
  upsertPlatform(p);
}

/** 启动时读回历史订单幂等键：跨进程重启后重放旧 clientOrderId 不能二次扣款 */
async function loadOrderKeys() {
  if (!available) return [];
  try {
    const rows = await selectAll('km_orders');
    return rows.filter(r => r && r.order_id)
      .map(r => ({ key: String(r.order_id), at: Number(r.created_at) || Date.now() }));
  } catch (e) {
    console.error('[cloud] load order keys failed:', e.message);
    return [];
  }
}

function insertOrder(orderId, uid, giftId, cost, cnt, toUid) {
  enqueue(() => cloud.database.from('km_orders').upsert({
    order_id: String(orderId), uid: String(uid), gift_id: giftId,
    cost, cnt, to_uid: String(toUid || ''), created_at: Date.now(),
  }, { onConflict: 'order_id' }));
}

/** 平台资产整包镜像：金币/等级/称号/亲密/粉丝团/师徒/家族/守护/房间等级/签到。
 *  单行存储（row_key='all'），由 store.save() 触发，避免每个子系统各自埋点遗漏。 */
function upsertPlatform(platform) {
  if (!platform) return;
  // 单调递增版本号：旧快照迟到的场景由 hydrate 的 rev 守卫丢弃。
  platform.rev = (Number(platform.rev) || 0) + 1;
  const rev = platform.rev;
  const payload = JSON.stringify(platform);
  enqueue(() => cloud.database.from('km_platform').upsert({
    row_key: 'all', data: payload, updated_at: Date.now(),
  }, { onConflict: 'row_key' }));
}

/* --------------------------- 免密钥大模型 --------------------------- */

let modelCache = null;
const REPLY_SYSTEM = '你是「开麦啦」语音社交App里的陪玩机器人。用简短、口语化、友好的中文回复，' +
  '围绕语音房、狼人杀、俄罗斯方块、交朋友等话题，不超过40个字。不要暴露你是AI，不要输出表情符号以外的特殊格式。';

async function pickModel() {
  if (modelCache) return modelCache;
  // 模型列表调用也要有超时，否则 aiReply 的 AbortController 根本轮不到执行
  const list = await Promise.race([
    cloud.llm.models.list(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('model list timeout')), 3000)),
  ]);
  const m = (list || []).find(x => x.disabled !== true);
  if (!m) throw new Error('no available model');
  modelCache = m.id;
  return modelCache;
}

/** 生成陪玩机器人回复；超时/失败返回 null，由调用方降级到固定话术 */
async function aiReply(text, botName, timeoutMs) {
  if (!available) return null;
  const ms = Math.max(1500, Number(timeoutMs || 6000));
  const clean = String(text || '').slice(0, 200).replace(/[\r\n]+/g, ' ');
  if (!clean) return null;
  try {
    const model = await pickModel();
    let out = '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      for await (const ch of cloud.llm.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: REPLY_SYSTEM + ` 你的昵称是「${String(botName || '陪玩').slice(0, 8)}」。` },
          { role: 'user', content: clean },
        ],
        stream: true,
        signal: controller.signal,
        temperature: 0.8,
      })) {
        const d = ch.choices && ch.choices[0] && ch.choices[0].delta;
        if (d && d.content) out += d.content;
        if (out.length > 120) break;
      }
    } finally {
      clearTimeout(timer);
    }
    out = out.replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
    return out || null;
  } catch (e) {
    if (!aiReply._warned) {
      console.error('[cloud] llm failed (fallback to scripted reply):', e && (e.message || e));
      aiReply._warned = true;
    }
    return null;
  }
}

module.exports = {
  available, cloud, hydrate, flush, loadOrderKeys,
  upsertUser, upsertFollow, deleteFollow, upsertMoment, upsertWallet, insertOrder, upsertPlatform,
  aiReply,
};
