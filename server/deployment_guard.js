/*
 * 部署模式安全闸门。
 *
 * 本机 JSON 快照是当前局域网验收版的权威存储，但不具备生产多实例所需
 * 的数据库事务、唯一约束和同事务 outbox。生产模式必须由真正的持久化
 * 适配器接管；宁可拒绝启动，也不能把本机文件误当成线上账务库。
 */
'use strict';

const persistence = require('./persistence');

function isProduction() {
  return String(process.env.KM_PRODUCTION || '0') === '1';
}

function check() {
  if (!isProduction()) {
    return {
      ok: true,
      mode: 'local',
      adapter: 'local_json',
      detail: '本机模式允许 JSON 快照；生产模式仍需事务数据库与同事务 outbox',
    };
  }
  const adapter = String(process.env.KM_PERSISTENCE_ADAPTER || '').trim().toLowerCase();
  const ready = adapter && adapter !== 'local_json'
    && persistence && persistence.available === true && persistence.local !== true;
  return {
    ok: !!ready,
    mode: 'production',
    adapter: adapter || 'unset',
    code: ready ? '' : 'production_persistence_unavailable',
    detail: ready
      ? '生产持久化适配器已声明且可用'
      : '当前仍是本机 JSON 持久化；生产必须先接入事务数据库与同事务 outbox',
  };
}

module.exports = { isProduction, check };
