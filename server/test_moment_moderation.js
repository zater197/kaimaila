/* 动态内容审核回归：服务端隐藏/恢复、持久化和公开投影。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaimaila-moment-'));
  process.env.KM_DATA_FILE = path.join(dir, 'store.json');
  process.env.KM_BACKUP_DIR = path.join(dir, 'backups');
  process.env.KM_BACKUP_INTERVAL_MS = '0';
  const store = require('./store');
  const Social = require('./social');

  const moment = Social.addMoment('u_author', '作者', '一条待审核动态');
  assert.ok(moment && moment.id);
  assert.strictEqual(Social.momentListFor('u_viewer').some(x => x.id === moment.id), true);

  const hidden = Social.moderateMoment(moment.id, 'remove_content', { adminId: 'mod-01' }, '确认违规');
  assert.deepStrictEqual(hidden, { ok: true, momentId: moment.id, status: 'hidden' });
  assert.strictEqual(Social.momentListFor('u_viewer').some(x => x.id === moment.id), false);

  await store.save();
  const persisted = store.state.moments.find(x => x.id === moment.id);
  assert.strictEqual(persisted.moderation.status, 'hidden');

  const restored = Social.moderateMoment(moment.id, 'restore_content', { adminId: 'mod-01' }, '复核通过');
  assert.deepStrictEqual(restored, { ok: true, momentId: moment.id, status: 'visible' });
  assert.strictEqual(Social.momentListFor('u_viewer').some(x => x.id === moment.id), true);

  await store.save();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('moment_moderation tests: ok');
})().catch(error => { console.error(error); process.exit(1); });
