/* 联盟成员治理：管理员、踢出、退出、权限和公开投影。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-family-governance-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Platform = require('./platform');
const PublicId = require('./public_id');
const store = require('./store');

let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }
const ids = ['governHost', 'governAdmin', 'governMember', 'governOther'];
for (const uid of ids) store.touchUser(uid, uid);
Platform.profile('governHost').noble = true;
const family = Platform.familyCreate('governHost', '治理联盟');
ok(family.ok, '房主创建联盟');
ok(Platform.familyJoin(family.id, 'governAdmin').ok, '成员加入联盟');
ok(Platform.familyJoin(family.id, 'governMember').ok, '第二成员加入联盟');
ok(Platform.familyJoin(family.id, 'governOther').ok, '第三成员加入联盟');

const adminPublicId = PublicId.publicIdOf(store, 'governAdmin');
const memberPublicId = PublicId.publicIdOf(store, 'governMember');
const otherPublicId = PublicId.publicIdOf(store, 'governOther');
ok(Platform.familyMemberAction('governHost', family.id, 'admin_add', adminPublicId, 'govern_admin_add_001').ok,
  '房主可以设置联盟管理员');
const afterAdmin = Platform.familyHome('governAdmin');
const adminRow = afterAdmin.memberList.find(x => x.publicId === adminPublicId);
ok(afterAdmin.canManage && adminRow && adminRow.isAdmin && !Object.prototype.hasOwnProperty.call(adminRow, 'id'),
  '管理员身份进入公开投影且不泄露内部UID');
ok(Platform.familyMemberAction('governMember', family.id, 'kick', otherPublicId, 'govern_bad_kick_001').err
  === '只有房主或联盟管理员可以踢出成员', '普通成员不能踢人');
ok(Platform.familyMemberAction('governAdmin', family.id, 'kick', otherPublicId, 'govern_admin_kick_001').ok,
  '联盟管理员可以踢出普通成员');
ok(Platform.familyHome('governHost').memberList.every(x => x.publicId !== otherPublicId), '被踢成员从服务端成员投影移除');
ok(Platform.familyMemberAction('governMember', family.id, 'leave', memberPublicId, 'govern_leave_001').ok,
  '普通成员可以退出联盟');
ok(Platform.familyMemberAction('governHost', family.id, 'leave', '', 'govern_host_leave_001').err
  === '房主不能直接退出，请先移交联盟', '房主不能直接退出留下孤儿联盟');
const duplicate = Platform.familyMemberAction('governAdmin', family.id, 'kick', otherPublicId, 'govern_admin_kick_001');
ok(duplicate.duplicate === true, '成员治理请求重放幂等');
console.log(`\n结果: ${pass}/${pass}`);
