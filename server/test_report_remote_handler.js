/* 举报远端桥接：用户举报和动态举报都进入 atomicReportCreate。 */
'use strict';

process.env.KM_DATA_FILE = require('path').join(require('os').tmpdir(), 'kaimaila-report-remote-' + process.pid + '.json');
process.env.KM_CLOUD = '0';

const assert = require('assert');
const Social = require('./social');
const PublicId = require('./public_id');
const ReportService = require('./report_service');
const persistence = require('./persistence');
const store = require('./store');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let pass = 0;
function ok(value, name) { assert.ok(value, name); pass++; console.log('  ✓ ' + name); }

(async () => {
  console.log('==== 举报远端桥接 ===');
  const originalRemote = persistence.remoteAuthoritative;
  const originalReport = persistence.atomicReportCreate;
  try {
    persistence.remoteAuthoritative = true;
    const inputs = [];
    persistence.atomicReportCreate = async input => {
      inputs.push(input);
      const report = { reportId: 'r_remote_' + inputs.length, from: input.uid, to: input.targetRef,
        reason: input.reason, context: input.context, requestId: input.requestKey, status: 'open' };
      return { ok: true, duplicate: false, responsePayload: { ok: true, reportId: report.reportId }, report };
    };
    const me = 'reportRemoteMe', other = 'reportRemoteOther';
    store.touchUser(me, '举报甲'); store.touchUser(other, '举报乙');
    const moment = Social.addMoment(other, '举报乙', '待举报动态');
    const messages = [];
    const ws = { readyState: 1, send: raw => messages.push(JSON.parse(raw)) };
    const sessions = new Map([[me, { id: me, name: '举报甲', ws }]]);
    const bots = { list() { return []; }, isBot() { return false; } };
    const handler = Social.makeHandler(sessions, () => {}, bots, () => {});
    const otherPublicId = PublicId.publicIdOf(store, other);
    handler(ws, sessions.get(me), { t: 'report', toPublicId: otherPublicId, reason: '骚扰辱骂',
      context: '私聊', requestId: 'report_user_remote_001' });
    await sleep(40);
    ok(inputs[0] && inputs[0].targetRef === other && inputs[0].targetPublicId === otherPublicId,
      '用户举报进入远端原子入口并使用公开目标身份');
    ok(messages.some(item => item.t === 'report_ok' && item.reportId === 'r_remote_1'), '用户举报返回成功回执');
    handler(ws, sessions.get(me), { t: 'moment_report', id: moment.id, reason: '诈骗引流',
      requestId: 'report_moment_remote_001' });
    await sleep(40);
    ok(inputs[1] && inputs[1].targetRef === `moment:${moment.id}` && inputs[1].category === 'moment',
      '动态举报进入远端原子入口');
    ok(messages.some(item => item.t === 'report_ok' && item.momentId === moment.id
      && item.reportId === 'r_remote_2'), '动态举报返回成功回执');
    const roomReport = await ReportService.create(me, 'room:102030', '涉黄/低俗', '房间现场',
      { roomId: '102030', category: 'room', source: 'user_report' }, 'room_report_remote_001');
    ok(roomReport.ok && inputs[2] && inputs[2].targetRef === 'room:102030'
      && inputs[2].targetPublicId === '', '房间举报进入统一原子入口且不伪造用户目标号');
    const policyReport = await ReportService.create(me, 'family:f_001', '内容安全：诈骗', '联盟群聊内容审核',
      { category: 'fraud', source: 'content_policy', risk: 'high' }, 'policy_remote_001');
    ok(policyReport.ok && inputs[3] && inputs[3].targetRef === 'family:f_001'
      && inputs[3].risk === 'high', '运营内容审核进入统一服务端举报入口');
    handler(ws, sessions.get(me), { t: 'report', to: 'unknownReportTarget', reason: '诈骗',
      requestId: 'report_missing_target_001' });
    ok(inputs.length === 4 && messages.some(item => item.t === 'err' && item.code === 'user_not_found')
      && !(store.state.platform.publicIds.byUid || {}).unknownReportTarget,
    '不存在的目标举报被拒且不创建本地公开身份');
    ok(store.state.reports.length >= 4 && store.state.reports.every(item => item.reportId),
      '远端返回的审核读模型已回写');
    console.log(`结果: ${pass}/${pass}`);
  } finally {
    persistence.remoteAuthoritative = originalRemote;
    persistence.atomicReportCreate = originalReport;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
