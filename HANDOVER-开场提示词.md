你接手一个已经在进行中的 Android 项目：中文语音社交 + 狼人杀游戏 App「开麦啦」。项目根目录在 `C:\apkwork\kaimaila\`。

> **当前快照（2026-12-13，品牌字标版）**：ARM64 Debug APK SHA-256 `D57AE594B97F127306E18B637511D2BD253E4D1B357C776873514B16BE2C47B2`。两款用户提供的透明字标已压缩至合计约 300 KB；笔刷款用于一次性首开亮相，霓虹款用于首页常驻品牌位。首开与首页已在 emulator-5560 目视检查，更新安装后确认进入 MainActivity、不重复播放引导；物理手机本轮未连接。
## 第一件事

> **当前覆盖说明（2026-12-08，历史基线）**：旧文中提到的 WorkBuddy 托管与远程默认地址属于历史记录，不是当前运行配置。当前服务端在 `C:\apkwork\kaimaila\server` 本机运行，客户端默认 `ws://127.0.0.1:3000`；账号 token 已改为 Android Keystore 加密保存；手机号验证码登录已改为服务端权威状态机，生产环境未配置短信适配器时会拒绝登录，不向客户端回显验证码；`hello_ok` 不再下发内部 accountId/loginId。标准房已移除 AI 凑人数、中心圆盘和底部游戏链接；街机厅新增服务端权威的你画我猜；公开资料、关系申请、私聊、关注、拉黑和举报切到开麦号优先；公开资料已接入等级/爵位/穿戴摘要/礼物图鉴，礼物精确收礼账本不下发；新增服务端权威装扮目录、背包、购买与穿戴，后台发布的礼物和关系戒指进入对应目录；房间麦位展示穿戴摘要并播放入场横幅，房间动态、房间治理和游戏/语音公开目标切 publicId-first，等待真机复验。
> **历史基线（2026-12-09）**：ARM64 Debug APK SHA256 `172D2FE436689A1D81AA2E19F01D00E24734C908E0D4CA1805EC75AD33930935`。首页/房间/游戏/消息采用 16/12/8/4 触屏密度、52dp 顶栏和 48dp 最小触控区；服务端送礼目标校验与充值回调恢复幂等、凭证校验、跨订单事件复用告警已收紧；质量门禁 119/119、UI 13/13、全量 Node 回归 779/779。未安装真机，不能宣称视觉验收完成。

最新覆盖：关系拍卖已加入服务端冻结/退还/结算/目标同意闭环，Android 关系中心和运营后台均有入口；全量回归 752/752。Debug APK SHA256 `EE091140E7E8D1C53E7CD38D16F65EB86A0BF76DD2A37D0220C4C4225B97F141`，通用 Release unsigned SHA256 `B96A36ADB731E604F79761BFCE87BCC3B8B38D6CC8418DE5F211EC3CE8A9A16A`。

二次构建覆盖：Android 已补上关系拍卖通知、竞得者领取、目标同意/拒绝。当前 Debug SHA256 `844D5E0DC7702E99FB25DDA2970C83E66DB1449B32DD54FA88EADF46288AA891`，通用 Release unsigned SHA256 `290326AEE897E6B18371E9D3BD6264847CD8670ABB288064E096BF63B675E21F`，ARM64 unsigned SHA256 `923F4ED885F0597764CAD5623B9F42378375CC6794BD1AE5D2FD5F8225FBDDC6`。

完整阅读 `C:\apkwork\kaimaila\HANDOVER-移交文档.md`（2026-12-07 更新版）。它回答了：原始「谁是凶手」App 的文件在哪、借鉴了哪些 GitHub 项目、用了哪些第三方接口、做过的改动都存在哪、项目与线上服务在哪、当前最大阻塞是什么。

## 当前状态一句话

客户端代码和本机服务端都在工作区；已授权的 HUAWEI LNA-AL00 真机在线，当前安装 ARM64 Debug 包，应用可启动并连接本机服务；树洞声波图标和首次启动一次性动画已复验。历史自动化结果仍以对应日期记录为准，整款 App 的视觉、语音和游戏体验尚未全部验收；当前没有云端部署依赖。

## 接手后必须知道的三件事

1. **先解决真机连接阻塞。** 本机服务端使用 `C:\apkwork\kaimaila\server`，启动 `node server.js` 后，USB 用 `adb reverse tcp:3000 tcp:3000`，同一 Wi‑Fi 可在应用设置改成 `ws://电脑IP:3000`。不要把历史 WorkBuddy 地址当作当前部署目标；项目无部署脚本。
2. **用户要的是视觉效果，不是测试通过率。** 但设计稿目录 `design/modao/` 已删除，原件在 `C:\Users\sky\Desktop\workspace-19238.zip`，需要时解压到临时目录。不要用门禁分数充当视觉达标，也不要伪造评分。
   |  |  |
   | --- | --- |
3. **真机操作红线。** 手机物理 1220×2700，从截图目测坐标会误触别的 App。只用 `uiautomator dump` 的 bounds 精确坐标；点之前先 `dumpsys activity activities | grep mResumedActivity` 确认前台是 `com.kaimaila.app`。

## 关键路径速查

- Android 工程：`C:\apkwork\kaimaila\app\`
- Node 服务端：`C:\apkwork\kaimaila\server\`
- 最新版式、登录边界与房间等级徽标 Debug APK：`C:\apkwork\kaimaila\app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`（SHA256 `F1BC39E5DE8AB85FC3B4490956B33CC3301F740A1DBDA5A7248453E1AFBDE284`）；普通 ARM64 Release 仍以最近一次 Release 构建记录为准。
- 开源署名：`C:\apkwork\kaimaila\app\licenses\`（4 个文件，不可删）
- 原始逆向资料：`C:\Users\sky\Desktop\app反编译\`（`凶手.apk`、`work\decoded\`、`work\jsrc\`）
- 工作日志：`C:\Users\sky\Desktop\app反编译\.workbuddy\memory\`，最新 `2026-12-06.md`

用中文和用户沟通，直接、如实、不客套。开始吧。

## 体验目标补充（2026-12-13）

用户新增的长期验收目标：语音清晰可诊断，弱网提示与恢复简单；页面、房间关系和游戏反馈有真实动态层次；音效丰富而不压过语音；用户操作后及时得到准确反馈。保持单屏一个主要焦点，减少低风险操作的重复确认；房间迷你浮窗 X 一次关闭。具体探针边界、隐私和真人体验验收方法见 [体验质量目标与探针验收.md](体验质量目标与探针验收.md)；实施优先级见 [PRODUCT-CLOSURE-PLAN.md](PRODUCT-CLOSURE-PLAN.md)。

## 品牌图标与字标（2026-12-13）
Android 桌面图标采用用户提供的树洞声波 WebP，首次打开只播放一次轻摆回正引导，点按可跳过。图标和动效沿用同一份压缩素材，不再重复加入横向 GIF。

两款「开麦啦」透明字标作为品牌识别资产：笔刷涂鸦款用于首开亮相，霓虹描边款固定用于首页品牌位；常规正文、昵称和操作文字继续使用清晰易读的系统字体。两张 1024×576 WebP 合计约 300 KB（原图约 7.56 MB）。
