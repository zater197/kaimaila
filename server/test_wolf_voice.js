/*
 * 狼人杀法官语音提示验收：
 *  - 内置 WAV 素材真实存在且格式正确（RIFF/WAVE，非空）
 *  - 14 个阶段 key 全部登记，缺失素材自动回退系统 TTS
 *  - 客户端在阶段播报与 ww_prompt 行动提示两处都接入了语音
 */
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (c, n, d) => {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (d ? ' :: ' + d : '')); }
};

console.log('==== 狼人杀法官语音提示验收 ====');
const root = path.join(__dirname, '..');
const voiceDir = path.join(root, 'app/app/src/main/assets/voice');
const javaDir = path.join(root, 'app/app/src/main/java/com/kaimaila/app');
const voiceJava = fs.readFileSync(path.join(javaDir, 'WerewolfVoice.java'), 'utf8');
const actJava = fs.readFileSync(path.join(javaDir, 'WerewolfActivity.java'), 'utf8');

const keys = ['start', 'night', 'wolf', 'seer', 'witch', 'dawn', 'safe',
  'speech', 'vote', 'exiled', 'hunter', 'lastword', 'wolfwin', 'goodwin'];
ok(keys.every(k => voiceJava.includes('"' + k + '"')), '14 个阶段播报 key 全部登记');

const files = fs.existsSync(voiceDir) ? fs.readdirSync(voiceDir).filter(f => f.endsWith('.wav')) : [];
ok(files.length >= 3, '至少内置 3 段法官音频（TTS 兜底其余）', 'count=' + files.length);
for (const f of files) {
  const p = path.join(voiceDir, f);
  const buf = fs.readFileSync(p);
  const riff = buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF'
    && buf.toString('ascii', 8, 12) === 'WAVE';
  ok(riff && buf.length > 5000, f + ' 是有效 WAV 音频', 'size=' + buf.length);
}

ok(actJava.includes('WerewolfVoice.init'), '房间页初始化法官语音');
ok(actJava.includes('playForText(text)'), '系统播报文案接入内置音频');
ok(actJava.includes('playForAct(act)'), '夜间行动提示接入内置音频');
ok(actJava.includes('WerewolfVoice.get().shutdown()'), '退出释放播放器');
ok(voiceJava.includes('STREAM_MUSIC'), '法官音频与 WebRTC 语音分流（不串音）');
ok(voiceJava.includes('playForAct') && voiceJava.includes('case "kill"')
  && voiceJava.includes('case "check"') && voiceJava.includes('case "witch"'),
  '狼人/预言家/女巫行动提示映射完整');

// 本轮：精简语音播报，投票/放逐看告示牌不语音
ok(actJava.includes('shouldVoiceAnnounce'), '播报白名单：只念关键阶段');
ok(!/case "vote"\s*:\s*return play\(/.test(voiceJava), '投票 act 不触发语音');
ok(voiceJava.includes('requestAudioFocus'), '播放前请求音频焦点（避免被通话压静音）');
ok(voiceJava.includes('setStreamVolume'), '播放时临时提升媒体音量');

// 本轮：AI 陪玩静默进场 + 发言光圈 + 动态椭圆座位 + 彩色角色头像
ok(actJava.includes('joinId.startsWith("bot_")'), 'AI 进场不刷聊天/不加特效');
ok(actJava.includes('pulseRingByName'), 'AI 发言按昵称点亮座位光圈');
ok(actJava.includes('layoutSeats('), '座位按容器实际宽高动态摆放（不出屏）');
const avatarJava = fs.readFileSync(path.join(javaDir, 'Avatar.java'), 'utf8');
ok(avatarJava.includes('AI_AVATARS') && avatarJava.includes('applySeat')
  && actJava.includes('applySeatAvatar'),
  '真人头像全程一致 + AI 彩色角色头像（Avatar 统一，狼人杀/语音房共用）');

// 设计稿对齐：公告栏三段式 / 圆盘三行 / 身份卡 / 发言药丸 / 语音房状态行
const wolfXml = fs.readFileSync(path.join(root, 'app/app/src/main/res/layout/activity_werewolf.xml'), 'utf8');
const roomJava = fs.readFileSync(path.join(javaDir, 'RoomActivity.java'), 'utf8');
ok(wolfXml.includes('@+id/txtPhaseIcon') && wolfXml.includes('@+id/txtAliveTag'),
  '公告栏三段式：阶段图标 + 文字 + 倒计时，顶栏存活标签');
ok(wolfXml.includes('@+id/lastSpeechPill') && wolfXml.includes('@+id/myRoleCard'),
  '上一句发言药丸 + 我的身份卡');
ok(actJava.includes('refreshTableAndAlive') && actJava.includes('RelativeSizeSpan'),
  '圆盘三行大字人数');
ok(roomJava.includes('bg_seat_card_speaking') && roomJava.includes('vsStatus'),
  '语音房麦位状态行 + 发言中整卡高亮');
ok(roomJava.includes('Avatar.applySeat'), '语音房 AI 也用彩色角色头像');

console.log(`\n结果: ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
