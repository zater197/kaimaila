# 开麦啦 App — 项目移交文档

> 交接时间：2026-12-02 06:50 (GMT+8)
> 交接对象：接手本项目的任意 AI 助手 / 工程师
> 项目根目录：`C:\apkwork\kaimaila\`（**无 git，所有改动都在工作区，请勿随意 reset/覆盖**）

---

## 0. 给接手 AI 的三条最重要的提醒

1. **先读第 2 节「用户的验收标准」再动手。** 这个项目的用户对"工程测试 100 分"不买账，他要的是**视觉效果像设计稿**。不要再拿测试通过率当交付标准。
2. **当前最新代码未装机验证。** 手机一直没连上电脑（USB 设备列表里没有华为设备），所以 2026-12-01 23:00 之后的全部改动只编译通过、未真机截图。**第一件事是把模拟器跑起来截图验证**（见第 7 节，镜像已下载好）。
3. **不要伪造评分。** 用户要求"低于 95 分不交付"。评分必须用真机/模拟器截图与设计稿并排、由独立评审打分。做不到就如实说，用户能接受诚实，不能接受糊弄。

---

## 1. 项目是什么

**「开麦啦」**：一款中文语音社交 + 狼人杀游戏的 Android App，对标商业产品（参考过"凶手 App"的界面）。
- **客户端**：原生 Android，Java + XML 布局，`minSdk 26 / targetSdk 34`，WebRTC 实时语音
- **服务端**：Node.js + WebSocket（`ws`），端口 3000，本地运行
- **AI 陪玩**：服务端 spawn 的 WebSocket 机器人（`bot_` 前缀 id），能自主发言/投票/用技能
- 包名：`com.kaimaila.app`，当前 versionName 1.0

---

## 2. 用户的验收标准（必须理解）

### 2.1 视觉标准
用户在**墨刀 AI** 里做了一套高保真设计稿，明确说"压缩包里的效果是我比较认可的"，要求 App **"和压缩包里的效果一样或类似"**。
- 设计稿压缩包：`C:\Users\sky\Desktop\workspace-19238.zip`
- 已解压到：`C:\apkwork\kaimaila\design\modao\`
- 5 个页面 + 设计系统：
  | 文件 | 页面 | 对应 App 布局 |
  |---|---|---|
  | `lobby.html` | 首页/广场 | `res/layout/tab_home.xml` |
  | `room.html` | 9 麦位语音房 | `res/layout/activity_voice_room.xml` + `item_voice_seat.xml` |
  | `werewolf.html` | 狼人杀对局 | `res/layout/activity_werewolf.xml` + `ww_seat.xml` |
  | `messages.html` | 消息 | `res/layout/tab_msgs.xml` |
  | `profile.html` | 我的 | `res/layout/tab_me.xml` |
  | `assets/theme.css` | **设计系统（颜色/玻璃卡/渐变/动画的精确值都在这）** | `res/values/colors.xml` + 各 drawable |
  | `assets/ui.js` | 底栏/交互脚本 | — |
- 设计稿规格：390×844 dp，深紫夜色渐变背景，玻璃拟态卡片，绿色高亮。

### 2.2 评分门槛
- **≥ 95 分才交付**，低于 95 不要给用户看"成品"。
- 评分方法：真机/模拟器截图 vs 设计稿截图（用 Chrome headless 渲染 `design/modao/*.html` 得到，已存于 `design/modao/shots/`），逐页对比，派**独立子 AI**盲评（0–100），取平均。
- 评分历史（供参考，不要当成就）：
  | 轮次 | 平均 | 说明 |
  |---|---|---|
  | 2026-12-01 早 | 73.2 | 5Tab、首页多余宫格 |
  | 12-01 中 | 78.2 | 隐态差异 + 结构性偏差 |
  | 12-01 晚（AI 凑满 9 人后） | 81 | 狼人杀游戏态，评审说"3D 动物头像素材无、身份卡弹窗设计稿没有" |
  | 12-01 23:00 之后 | **未评分** | 大量改动未装机截图 |

### 2.3 用户明确提出的 6 个问题（已全部在代码层修复，未真机验证）
| # | 用户原话要点 | 根因 | 已做的修复 | 验证状态 |
|---|---|---|---|---|
| 1 | AI 进场不要特效、不要一个一个播报；真人特效可叠加 | `room_member_joined` 对所有人都 addChat + 特效 | 判断 `id.startsWith("bot_")`，AI 静默入场；真人保留特效 | 编译过 |
| 2 | 光圈一直没修好 | AI 不走 WebRTC，`voice_state` 永远不上报 | 收到 AI 的 `ww_speech` 按昵称匹配座位点亮 1.6s；光圈 drawable 改纯描边不遮头像 | 编译过 |
| 3 | 语音太差、自己录的没听到、投票类不要语音 | 录音 -21.5dB 偏低 + 匹配不上时走 TTS 机械音 + 投票也播 | 录音增益 1.6x；播放加音频焦点并临时推高媒体音量；加 `shouldVoiceAnnounce()` 白名单，投票/放逐/发言一律不语音 | 编译过 |
| 4 | 圆桌座位跑到屏幕外 | 椭圆半径写死 165/192dp | `layoutSeats()` 测量容器后动态算半径 | 编译过 |
| 5 | 文字互相遮挡 | 中心区多个控件绝对 margin 叠在一个 FrameLayout | 改 LinearLayout 垂直分层；聊天区限 40 行 | 编译过 |
| 6 | 游戏中不用用户头像 | AI 无头像回退字母 A | `Avatar.applySeat()`：真人走服务端 avatar + 全局缓存；AI 用 9 个固定彩色角色头 | 编译过 |

### 2.4 用户的沟通偏好
- 中文，直接，不要客套；要**如实汇报**做不到的事。
- 讨厌"自测 100 分"这种说法。
- 用户之前把手机连上过几次，后来一直没连。**装机前先 `adb devices` 确认，没设备就不要反复问，改用模拟器**。

---

## 3. 目录地图

```
C:\apkwork\kaimaila\
├── app\                          Android 工程（Gradle）
│   └── app\src\main\
│       ├── java\com\kaimaila\app\
│       │   ├── MainActivity.java        四 Tab 主页（首页/房间/消息/我的）
│       │   ├── RoomActivity.java        语音房
│       │   ├── WerewolfActivity.java    狼人杀（最大文件，~1600 行）
│       │   ├── WerewolfVoice.java       法官语音播放（assets/voice/*.wav）
│       │   ├── WerewolfBgView.java      狼人杀背景 Canvas（已按设计稿重写）
│       │   ├── Avatar.java              头像统一渲染 + AI 角色头 + 全局缓存
│       │   ├── SpeakRing.java           说话光圈
│       │   ├── FxOverlay.java           进场/礼物特效
│       │   ├── Net.java                 WebSocket 客户端
│       │   └── VoiceManager.java       WebRTC 语音
│       ├── res\layout\                  XML 布局（见 2.1 表）
│       ├── res\drawable\                背景/卡片/图标 shape
│       └── assets\voice\               用户录制的 14 段法官语音（已增益）
├── server\                       Node 服务端
│   ├── server.js                 WS 服务、房间、麦位、voice_state
│   ├── werewolf.js               狼人杀游戏逻辑（阶段机）
│   ├── wolf_bots.js              AI 陪玩机器人
│   ├── release_score.js          全量评分脚本（跑所有 test_*.js）
│   └── test_*.js                 各模块自动化测试
├── design\
│   ├── modao\                    墨刀设计稿（HTML + CSS + 截图）
│   ├── concepts\                 早期 ImageGen 概念图（已过时，以 modao 为准）
│   └── 墨刀AI出图提示词与操作指导.md
├── shots\                        历次真机截图
├── sysimg\x86_64-33_r02.zip      Android 13 模拟器镜像（662MB，已下载未安装）
├── auto_verify.sh                模拟器自动验收脚本（已写好未跑）
├── 交付状态报告.html
└── build*.log                    历次编译日志（可删）
```

工作日志（最有价值的历史记录）：
`C:\Users\sky\Desktop\app反编译\.workbuddy\memory\2026-12-01.md`（以及 11-30.md）

---

## 4. 常用命令（直接可用）

```bash
# 编译 APK（约 30-45s），产物 app/app/build/outputs/apk/debug/app-debug.apk
cd /c/apkwork/kaimaila/app && /c/Users/sky/.gradle/wrapper/dists/gradle-9.3.1-bin/23ovyewtku6u96viwx3xl3oks/gradle-9.3.1/bin/gradle assembleDebug --no-daemon

# 启动本地服务端（必须先启动，否则俄罗斯方块/AI 测试会挂）
cd /c/apkwork/kaimaila/server && node server.js

# 全量评分（约 6 分钟）——注意"云服务接入"一项依赖外网，偶发超时 SIGTERM，与 UI 无关
cd /c/apkwork/kaimaila/server && node release_score.js

# 单项测试
node test_werewolf.js        # 狼人杀 55 条
node test_wolf_voice.js      # 语音+UI 接入断言 35 条
node test_voice_state.js     # 光圈 14 条
node test_ai_fill_wolf.js    # AI 凑人数 5 条
node test_profile.js         # 上线闭环 20 条

# adb
ADB=/c/Users/sky/AppData/Local/Android/Sdk/platform-tools/adb.exe
"$ADB" devices
"$ADB" install -r "C:\apkwork\kaimaila\app\app\build\outputs\apk\debug\app-debug.apk"
"$ADB" shell am start -n com.kaimaila.app/.MainActivity

# 用 Chrome 渲染设计稿截图（对比用）
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu --hide-scrollbars --window-size=390,844 --screenshot=<out.png> file:///C:/apkwork/kaimaila/design/modao/werewolf.html
```

---

## 5. 当前测试状态（2026-12-02 00:30 最后一次运行）

- 编译：`BUILD SUCCESSFUL`
- `test_werewolf` 55/55、`test_wolf_voice` 35/35、`test_voice_state` 14/14、`test_profile` 20/20、`test_ai_fill_wolf` 5/5
- 全量最近一次 529/530（唯一失败"云服务接入"是外网超时，非代码问题）

---

## 6. 2026-12-01 23:00 之后做了什么（全部未真机验证）

按设计稿精确对齐：
- **狼人杀**：顶栏改圆形返回 + 紫色存活标签 `txtAliveTag`；公告栏改三段式（`txtPhaseIcon` 阶段图标 + 双行 `txtNotice` + `txtCountdown` 倒计时）；中心圆盘 140dp 三行 SpannableString 大字人数（`refreshTableAndAlive()`）；新增「上一句发言」药丸 `lastSpeechPill` 和「我的身份卡」`myRoleCard`（`ww_role` 时显示）；出局改骷髅 💀 + 灰度滤镜；"你"改 ★；底栏投票按钮加 `N/存活` 计数
- **背景** `WerewolfBgView`：删掉狼影/枯枝，严格复刻设计稿（渐变 + 三光斑 + 雾光 + 8 星 + 右上小月亮 + 暗角）
- **语音房**：麦位加状态行 `vsStatus`；发言中整卡绿框、我蓝框、空位虚线
- **头像**：`Avatar.applySeat()` 统一，AI 用设计稿 g1–g6 精确三色渐变 + 🐰👻🍑🐼🐯🦉🦊🐨
- 新 drawable：`bg_icon_circle / bg_phase_icon / bg_tag_purple / bg_tag_blue / bg_speech_pill / bg_role_icon / bg_btn_ghost / bg_seat_card_{speaking,me,empty} / ai_avatar_0..8`

---

## 7. 下一步：先用模拟器验证（镜像已就绪）

手机连不上，改用模拟器。已完成：下载镜像 `sysimg/x86_64-33_r02.zip`（662MB）。
**未完成**：安装镜像 → 创建 AVD → 启动 → 跑 `auto_verify.sh`。

```bash
SDK=/c/Users/sky/AppData/Local/Android/Sdk
# 1) 安装镜像（任选其一）
#    a) sdkmanager（会重新下载，慢，不推荐）
#    b) 手动：解压到 $SDK/system-images/android-33/default/x86_64/，并把 zip 里的文件放好即可
mkdir -p "$SDK/system-images/android-33/default/x86_64" && cd "$_" && unzip -o /c/apkwork/kaimaila/sysimg/x86_64-33_r02.zip

# 2) 创建 AVD（390x844dp 规格 = 1170x2532px @480dpi，与设计稿比例一致）
echo no | "$SDK/cmdline-tools/latest/bin/avdmanager.bat" create avd -n kml -k "system-images;android-33;default;x86_64" -d pixel_6

# 3) 启动（WHPX 硬件加速，系统已支持：C:\Windows\System32\WinHvPlatform.dll 存在）
"$SDK/emulator/emulator.exe" -avd kml -no-snapshot -no-audio -gpu swiftshader_indirect &

# 4) 等待 boot 完成
"$ADB" wait-for-device && "$ADB" shell getprop sys.boot_completed   # 返回 1 即可

# 5) 一键验收：装机 → 四 Tab 截图 → 进狼人杀 → 凑 8 AI → 开局 → 截图
bash /c/apkwork/kaimaila/auto_verify.sh emu_v1
```

截图产出在 `shots/emu_v1/`，拿去和 `design/modao/shots/*.png` 并排派子 AI 评审。

---

## 8. 已知的坑（每一条都踩过，别重蹈）

**adb / 真机操作**
- 手机物理 1220×2700，density≈2.55。`adb shell input tap` 用**物理像素**，不是截图缩放后的坐标。
- `uiautomator dump` 在语音房/狼人杀页经常超时（页面高频刷新），重试 3 次或退回截图坐标。
- 点 Tab 前先 `dumpsys activity activities | grep mResumedActivity` 确认前台是 `com.kaimaila.app`，否则会误触用户正在用的别的 App。
- `WerewolfActivity` 未导出，`am start` 直接起不来，要从首页 → 立即匹配 → 语音房 → 狼人杀按钮进。
- 装机路径用 Windows 反斜杠格式 `"C:\...\app-debug.apk"`，MSYS 路径在 `MSYS_NO_PATHCONV=1` 下会失效。
- 用户在用手机时不要抢前台。

**Gradle / 构建**
- 编译日志要落到文件再用 python 提取 `error:` 行，直接 `tail` 看不到 javac 报错。
- Python heredoc 写 Java 字符串时 `\n` 要写成 `\\\\n`，否则变成真实换行导致编译失败。
- AAPT 颜色值格式 `#AARRGGBB`，多一个 `#` 就报 `incompatible with attribute color`。

**服务端 / 测试**
- 本地 3000 端口服务必须先 `node server.js`，否则俄罗斯方块、AI 凑人数测试失败。
- `room_fill_bots` 点一次加 1 个，满 9 拒绝；AI id 前缀 `bot_`，名字前缀 `AI·`。
- `ww_seats` 开局后才带 `players`，满员判定要用 `room_seats.seats.filter(Boolean)`。
- `release_score` 里"云服务接入"依赖外网，偶发 SIGTERM，忽略。

**语音**
- hifly TTS 并发上限 2，批量生成要 ≤2 并发逐批轮询，否则 1015 RATE_LIMITED。
- 法官语音走 `STREAM_MUSIC` / `USAGE_ASSISTANCE_SONIFICATION`，和 WebRTC 的 `STREAM_VOICE_CALL` 分流，不要改成通话流（会把播报传给队友）。
- 录音原始备份：`app/voice_backup_user_2258/`（增益前）、`app/voice_backup_synth_1659/`（最早合成音）。
- 用户只想要关键阶段有语音：开局/天黑/狼人睁眼/预言家/女巫/天亮/平安夜/胜负/遗言/开枪。**投票、放逐、发言、票数不要语音**。

**设计稿对齐**
- 设计稿 `.app-bg` 的 `linear-gradient(178deg, ...)` 对应 Android `angle=315`（四舍五入近似）。
- 设计稿用 CSS `backdrop-filter: blur`，Android 无原生等价，用半透明渐变 + 1dp 描边模拟，评审时可说明。
- 设计稿的 3D 动物头像就是 emoji + 渐变圆底（`.av.g1~g6` + `<span>🐰</span>`），**不需要图片素材**——之前评审说"无素材"是误判。

---

## 9. 待办清单（按优先级）

**P0 — 立刻做**
- [ ] 跑模拟器（第 7 节），截图，验证 23:00 后的所有改动没崩、没重叠、座位不出屏
- [ ] 狼人杀页逐项核对：公告栏三段式、圆盘大字、身份卡、发言药丸、AI 彩色头像、出局骷髅、投票计数
- [ ] 语音房核对：状态行、发言中绿框、AI 头像
- [ ] 光圈：模拟器里 AI 发言时座位光圈是否亮

**P1 — 评分与迭代**
- [ ] 派独立子 AI 盲评 5 页（模拟器截图 vs `design/modao/shots/`），给出 <95 的具体差距
- [ ] 按差距修，再评，循环到 ≥95
- [ ] 首页「热门房间」在无房间时是空态，设计稿有 3 张卡——考虑做空态引导卡（不要造假房间）
- [ ] 消息页空态同理

**P2 — 收尾**
- [ ] 更新 `交付状态报告.html`（数字停留在 11-30）
- [ ] 清理根目录 `build*.log`
- [ ] 手机连上后真机复验一遍（模拟器和真机字体渲染有差异）
- [ ] 把 12-02 的日志追加到 `.workbuddy/memory/2026-12-02.md`

---

## 10. 关键人设补充

- 用户有华为 LNA-AL00（YPL0223308054325），之前授权过 USB 调试。
- 用户自己录了 14 段法官语音（在 `assets/voice/`），很在意能不能听到。
- 用户对"AI 一个一个进场刷屏""文字压在一起""光圈不亮"这三点最恼火，修复后要**主动截图证明**。
- 用户在墨刀有 200 积分，Yihook 积分已耗尽（`GEN_CREDITS_INSUFFICIENT`），Motiff/Figma/Stitch 均无账号——**不要再提议用这些工具**，设计稿已经有了，照着做就行。

---

*本文档由上一任 AI 于 2026-12-02 06:50 生成。接手后请先跑通第 7 节模拟器，再按第 9 节推进。有任何不确定的，翻 `.workbuddy/memory/2026-12-01.md` 工作日志，那里有每个决策的来龙去脉。*
