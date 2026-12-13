# 开麦啦 App — 项目移交文档（2026-12-07 更新版）

> **当前增量快照（2026-12-13，品牌字标版）**：ARM64 Debug APK SHA-256 `D57AE594B97F127306E18B637511D2BD253E4D1B357C776873514B16BE2C47B2`。新增两款用户提供的透明品牌字标：笔刷款用于首次亮相，霓虹款用于首页；两张资源合计约 300 KB，较约 7.56 MB 原图缩小约 96%。首开与首页已在 emulator-5560 查看，更新安装后直接进入 MainActivity、未重播首开引导。此轮物理手机未连接；构建和模拟器观察不代表整款 App 真机视觉验收。

> **2026-12-10 真机恢复与“我的”页复验**：Android SDK 位于 `C:\Users\sky\AppData\Local\Android\Sdk`；adb 设备 HUAWEI LNA-AL00 `[设备序列号已脱敏]` 在线。已用 `adb reverse tcp:3000 tcp:3000` 让手机连接本机服务，`http://127.0.0.1:3000/health` 返回 `ok`。ARM64 Debug APK 已安装：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA-256 `9CA05E93E9CAEEE018AE1F29EC2F7A2AF761EB896683423C5AF05C95086BC007`。真机首页、游戏页、房间发现和“我的”页可打开；空房间状态有明确说明和创建入口；修复并复验“我的账户”余额行不再把金币数拆到下一行。尚未完成关系、朋友圈、语音和游戏完整闭环验收。

> **2026-12-10 申诉复核独立性**：`OpsCenter.reviewAppeal` 通过原举报 `reviewedBy` 和案件处置关联识别原处置人；原处置人再次审核同一举报申诉会被服务端拒绝，申诉维持 OPEN，`appeal.review.conflict_blocked` 写入审计后持久化。独立审核员仍可按原权限裁决。专项通过；完整自动化 `1335/1335`、P0 `34/34`，发布分数仍为 `85/100`（真机未验收）。外部证据存储、获批后的业务恢复策略、真实 PostgreSQL 和真机验证仍未完成。

> **2026-12-09 Android 依赖来源审计**：核对 `app/app/build.gradle` 的直接依赖：ZEGO 本地 AAR（非开源，正式发布前必须有商业授权）、Stream WebRTC `1.1.3`（上游 Apache-2.0，需保留底层 WebRTC NOTICE）、OkHttp `4.12.0`/Okio、AppCompat、ConstraintLayout。未为图表/动效/图片缓存/小游戏引擎额外引入依赖；ABI Debug 包体约 `arm64-v8a 37.8 MiB`、`x86_64 42.5 MiB`。完整清单见 `app/licenses/THIRD-PARTY-DEPENDENCY-INVENTORY-2026-12-09.md`；这不等于 ZEGO 商业授权或素材版权已完成。

> **2026-12-09 生产持久化能力契约**：新增 `server/persistence_contract.js`，生产适配器必须具备数据库事务、同事务 outbox、账户锁、唯一幂等和账务方法集；`server/deployment_guard.js` 与 `preflight.js --production` 均会 fail-closed，不能用只声明 `available=true` 的空壳适配器冒充生产。新增 `server/postgres_schema.sql`、`docs/POSTGRES-PERSISTENCE-CONTRACT-2026-12-09.md`，当前只是迁移目标和契约，不会改变本机 JSON 运行。专项闸门 `8/8`，完整发布回归 `988/988`，P0 `34/34`；物理真机仍未验收，发布评分如实 `85/100`。

> **2026-12-09 年龄预览一致性修复**：客户端资料页年龄预览改为与服务端 `age_policy.js` 相同的中国时区年月日算法，不再用 `DAY_OF_YEAR` 跨闰年/生日当天产生少一岁误导。全量清理后 `assembleDebug` 成功，x86_64 Debug APK SHA256 为 `050CDA74A55DB1C05BBB7A2860A3AFE790A3857B18033F233D8F11818964F286`；模拟器资料编辑页实测 `2008-12-09` 显示“年龄预览：18 岁”。年龄限制仍以服务端计算为准，客户端预览不具备放行权限。

> **2026-12-09 本机服务连接与标准房闭环复核**：修复 Android 旧安装残留 `ws://127.0.0.1:3100` 未迁移的问题；当前本机服务统一使用 `ws://127.0.0.1:3000`，APK 启动时会自动把该历史地址迁移到 3000，避免页面可操作但请求实际落到不存在端口。重新构建的 x86_64 Debug APK SHA256 为 `222C57CC76D4B2EFC915ED09E28C14088E1CD83FFAA4A514619FE97DEF5604FF`。在 `emulator-5554` 上用 `adb reverse tcp:3000 tcp:3000` 验证：资料保存后服务端返回 `profile_ok`/`room_list`，首页“创建真实房间”实际进入 `RoomActivity`，收到 `room_joined`/`room_seats`/`room_activity`；房间号为 `249639`，UI 树显示房主、9 个真实麦位、房间等级/点赞/公屏和麦位管理提示，未出现中心凑数圆圈或底部游戏链接。该证据是 x86_64 模拟器闭环，不是 1220×2700 物理真机验收；发布评分仍保持如实的 `85/100`（自动化 `982/982`、P0 `34/34`、真机证据未设置）。

> **2026-12-09 账本迁移事务契约增量**：`server/ledger_export.js` 新增 `transactions` 与 `transactionSchemaVersion`；`server/ledger_transaction.js` 会将同一业务引用的 walletLedger 分录稳定归并，生成确定性的 `txId/idempotencyKey`，并在迁移前校验事务与分录关联不重复、不缺失。该模块只服务迁移预检，不改变本机钱包余额，也不等同于生产数据库事务；正式上线仍需自有服务器的事务数据库、账户锁、唯一约束和支付渠道回调。

> **2026-12-09 礼物资产审计增量**：钱包审计现在同时核对礼物订单与扣款、免费券、收礼分成流水；缺少任一投影会进入后台审计异常并触发安全告警，但审计只读，不自动补钱或改订单。专项钱包审计 `8/8`。

> **2026-12-09 事件 outbox 增量**：礼物后置飞轮事件现在先写入本机 `platform.eventOutbox`，成功标记 `done`，监听器失败进入 `retry`；进程在 `processing` 状态退出时，重启标记 `uncertain` 并触发安全告警，不自动盲目重放，避免重复发放。专项事件 outbox `6/6`；这仍不是生产数据库同事务 outbox。

> **2026-12-09 outbox 后台可见性增量**：新增只读运营入口 `GET /ops/audit/event-outbox`，由审计权限查看 `done/retry/uncertain` 摘要和数量；不下发原始 payload、内部 UID、客户端订单号，也没有自动重放/改账按钮。运营中心与 HTTP 权限专项均通过。

> **2026-12-09 运营工作台增量**：现有 `server/public/ops.html` 的“审计”页增加“事件可靠性”区块，直接读取 outbox 状态统计和不可逆事件摘要；没有新增孤立后台页面，也没有把内部凭证暴露给浏览器。

> **2026-12-09 运营总览增量**：后台总览增加“待重试事件 / 不确定事件”计数卡；仅审计权限角色看到真实计数，其他角色返回 0，不泄露账务事件状态。

> **2026-12-09 发布评分器纠偏**：P0“平台变现飞轮”检查已同步当前事件架构，认可 `EventOutbox.publish('gift')` 并额外要求 outbox 实现存在；不是降低门槛，而是避免评分器因旧字面量把已完成的持久化事件链判成缺失。

> **2026-12-09 生产误启动保护**：新增 `server/deployment_guard.js`；本机模式继续允许 JSON 快照，`KM_PRODUCTION=1` 时如果没有非本机事务数据库适配器，`preflight.js` 和 `server.js` 都会 fail-closed 拒绝启动。生产支付/账务仍未接入，不把本机验收存储当线上商业账本。

> **2026-12-09 阶段回归快照**：生产闸门、严格身份测试配置和装扮专项动态端口修正后，有权限环境完整发布回归 `976/976`、P0 `34/34`，发布评分仍如实 `85/100`（缺真机证据 15 分）；该阶段未伪造 `DEVICE_VERIFIED=1`，下一步仍是物理真机闭环和生产数据库适配器。

> **2026-12-09 账本迁移导入计划**：新增只读 `server/ledger_migration_plan.js`，固定账户/事务/分录/订单导入顺序；当前快照余额只作为 `expectedSnapshotBalance` 审计字段，不会被生成成直接改余额动作，开户基线必须经过人工批准。专项 `6/6`，全量自动化 `982/982`，发布评分仍为 `85/100`，未伪造真机标记。

> **2026-12-09 房间经营恢复增量**：礼物订单新增服务端 `room_id` 持久化；本机服务完成快照恢复后，会按订单只补齐房间礼物统计、送礼榜和缺失经验，不会降低已有等级或覆盖更高历史统计；重复启动重算幂等。专项 `4/4`，生态 `35/35`，房间经营 `9/9`。该机制用于本机/局域网阶段的崩溃恢复，正式生产仍需数据库事务与 outbox。

> **2026-12-09 礼物飞轮幂等修复**：礼物订单的扣款幂等之外，服务端事件总线现在按内部 `eventRef` 对送礼后的房间经验、榜单、亲密值、活跃任务和戒指掉落做一次性处理；重复事件不会重复结算，异常日志只保存不可逆引用摘要。生态专项 `35/35`、房间经营 `9/9`、充值核心 `9/9`、资料规则 `16/16`、一起玩过 `4/4`；该修复不等于生产数据库事务/outbox 已完成。

> **2026-12-09 关系成长纠偏**：离房时按每对成员的服务端 `joinedAt` 计算真实重叠时长，再记录“一起玩过”；陪伴/语音/游戏共同房间事件满 5 分钟才进入亲密增长，`room_time` 每个关系每日最多 +12，任一方向拉黑后不再生成新的关系增长。生态专项 `34/34`、一起玩过协议 `4/4`、质量门禁 `125/125`、UI `13/13`；本轮只完成服务端核算与回归，未把模拟器结果冒充 1220×2700 物理真机语音验收。

> **2026-12-09 陪伴房进度闭环快照**：服务端继续以双人真实成员的房间 `joinedAt`/重叠时长为唯一计时来源；新增 `companion_status` 进度投影，在线双人房每 30 秒推送下一档陪伴奖励进度，离房结算仍由服务端幂等发放，Android 只渲染提示，不计算时长、不发奖励。单人、AI 陪玩和第三人进入仍不满足陪伴房条件。生态专项 `33/33`，房型约束 `22/22`，质量门禁 `125/125`，UI `13/13`；Debug ARM64 APK SHA256 `949CE28094D7F2741132A71D2C1167DF5B004EF1171BBA3252832FFF81CDA826`。当前 adb 连接的是 `emulator-5554` x86_64，已安装同次构建的 x86_64 包并按 UIAutomator 精确 bounds 验证首页→游戏页；这不是 1220×2700 物理真机验收。GitHub 快照：`80c5ef2`，`origin/main` 已同步；本机服务已用 `start-local.ps1 -Mode local` 重启并由 `http://127.0.0.1:3000/health` 验证 200。

> **2026-12-09 物理真机回归增量**：已在物理设备 `[设备序列号已脱敏]`（1220×2700）安装并启动 ARM64 Debug APK；通过 USB reverse 接入本机服务端，按 `uiautomator dump` bounds 完成首页、“我的”、游戏大厅、房间目录、创建标准房、麦位和房间管理入口验收。标准聊天/派对房均未出现中心圆盘或底部游戏链接；发现并修复“更多”面板被纵向布局推到屏幕外的问题，当前“房间管理 / 房间数据 / 举报房间”均有完整可点击 bounds，房间管理弹窗可打开。最新 APK SHA256 `0A9879D06011869B5BDB590C47A7148713DB02A738D219E1780347003E0DE08A`。这是真机局部回归证据，不等于完整语音、断线、支付和全流程商用验收。

> **2026-12-09 关系资料文案修正版**：修复公开资料页把“社交好友”和“亲密阶段”并排显示得像状态冲突的问题；现明确展示为“好友 · 亲密阶段：陌生 · 亲密值 0 · 相处 0 天”，不改变服务端关系计算。最新 ARM64 Debug APK 已构建并安装到 `[设备序列号已脱敏]`，SHA256 `1D0ED14902E177F1A8993802733A28E26E6EB8B6098AD103FF89A22213E802A7`；按动态 UIAutomator bounds 走通“主页 → 消息 → 关系网 → 关系中心 → 公开资料”，前台最终为 `com.kaimaila.app/.UserProfileActivity`。这仍不等于完整语音、弱网、支付和商用验收。

> **2026-12-09 AI 账号透明标识与本机部署回归**：服务端公开资料投影新增 `automated=true`、`accountLabel=AI陪玩`，Android 资料页和关系卡明确显示“AI陪玩”；不改变陪玩回复、关注和动态能力，也不下发内部 UID。AI 端到端 `5/5`、社交协议 `24/24`；测试快照改用系统临时目录，避免仓库残留锁污染。最新 ARM64 Debug APK SHA256 `84606C35D3D1900025507534EEE8FD5714FB322CBAFD0005340C88E3B3D1BB4F` 已安装到真机，重启 `start-local.ps1 -Mode local` 后刷新 `bot_nuan` 资料，UIAutomator 实测 `AI陪玩` 可见。该标识是透明度要求，不等于生产 AI 内容审核或商业合规完成。

> **2026-12-09 真机关系链二级回归**：同一物理设备重新在线后，安装并启动上述 ARM64 APK；按前台包名守卫和 UIAutomator bounds 走通“消息 → 关系网 → 关系中心 → 资料”。关系中心的好友/关注/粉丝/黑名单/一起玩过五个分类，以及婚礼计划、关系成长、关系拍卖入口均有可点击 bounds；公开资料页验证关注状态、私聊、关系进度、等级/爵位、展示资产和礼物图鉴均能展示，未见文字遮挡。该证据仍只覆盖关系链已走通路径，不等于完整弱网、语音和支付验收。

> **2026-12-09 安全告警确认增量**：运营后台新增 `POST /ops/security/alerts/ack`，审计员/超级管理员可对安全告警执行幂等“确认接收”，记录确认人、时间、备注并写入审计；告警列表展示确认状态。确认动作不改变案件结论、不触碰支付资金，也不授予客服/房管越权确认权限。后台告警与事件投影已移除 `bucketKey`、内部 `subject`、UID、token 等敏感字段，告警只下发不可逆指纹；后端专项与 HTTP 测试已通过，运营页已补齐 `{alerts, events}` 响应的表格渲染。

> **当前工作区最终覆盖（2026-12-09，案件 SLA 自动告警版）**：服务端首次发现未关闭案件逾期时会写 `sla_breached` 事件链，并触发 `case_sla_breached` 安全告警；告警沿现有签名 webhook 异步投递，不自动替人工改变案件结论，重复扫描幂等。案件专项 `18/18`，全量自动化 `958/958`，质量 `125/125`，UI `13/13`，P0 `34/34`；真机未验收，发布评分仍如实 `85/100`。

> **当前工作区最终覆盖（2026-12-09，受控证据清单版）**：统一安全案件新增正式证据清单登记接口 `POST /ops/cases/evidence`；内容审核员/超级管理员可登记受控来源、64 位 SHA-256 摘要、内容类型、留存期限和法律保全标记，旧的普通引用可一次性升级封存，摘要冲突拒绝覆盖，客服无正式证据写入权限。案件仍不保存原文、附件 URL、token 或支付凭证；原始证据存储/取证供应商尚未接入。案件专项 `17/17`，用户申诉 `10/10`，全量自动化 `957/957`，质量 `125/125`，UI `13/13`，P0 `34/34`；真机未验收，发布评分仍如实 `85/100`。

> **当前工作区最终覆盖（2026-12-09，申诉通知与终态版）**：申诉状态机已锁定 `OPEN/IN_REVIEW` → `APPROVED/REJECTED` 的单向终态，结案后不能重复领取或裁决；申诉创建和最终复核结果通过服务端通知中心回传用户，Android 通知中心显示结果摘要，不展示申诉原文、内部 UID 或复核备注。申诉专项 `10/10`、协议 `4/4`，全量自动化 `952/952`，质量 `125/125`，UI `13/13`，P0 `34/34`。本轮 Android ARM64 Debug APK 已重建，SHA256 `BACD76760A08CED5DC65BF96AD9E6727F2670D1E66AE9C16C7D304A5EC5AF7D4`；当前无 adb，真机仍未验收，发布评分如实 `85/100`。完整证据服务、复核升级和法律合规仍未宣称完成。

> **当前工作区最终覆盖（2026-12-09，用户申诉闭环版）**：Android“联系客服”增加“申诉复核”入口；已登录用户提交 `appeal_create` 后，服务端执行身份校验、按账号维度持久化 60 秒限流、目标 ID 校验和同目标开放申诉幂等，并将申诉同步为统一案件来源。运营后台新增“申诉复核”页和 `/ops/appeals`、`/ops/appeals/claim`、`/ops/appeals/review`；客服可领取，内容审核员可接管并裁决，返回不含内部 UID/申诉原文。申诉模块 `9/9`、协议 `4/4`，全量自动化 `951/951`，质量 `125/125`，UI `13/13`，P0 `34/34`。本轮 Android ARM64 Debug APK 已构建，SHA256 `F2B45400ED0F079EB5FDF30558BADFE30B1C4D34AE71F3CE1BCCA42B173E65DF`；当前无 adb，真机仍未验收，发布评分如实 `85/100`。完整证据服务、复核升级和法律合规仍未宣称完成。

> **当前工作区最终覆盖（2026-12-09，案件证据/处置关联版）**：统一安全案件新增 append-only 关联层，支持 `evidence / action / appeal / review` 四类记录；只保存受控引用类型、记录 ID、状态、动作码和短摘要，不保存原文、附件 URL、联系方式、token 或支付凭证。重复引用幂等，关联写入案件事件链和审计；`BLOCK/MUTE/REMOVE_CONTENT` 等内容处罚仍必须通过 `MODERATION_ACTION`，不能用案件关联绕过原有审核服务。新增 `/ops/cases/links`、`/ops/cases/link`，专项 `12/12`，全量自动化 `938/938`；这是一阶段安全运营关联骨架，真实用户申诉入口、证据服务和复核 SLA 仍未完成。

> **当前工作区最终覆盖（2026-12-09，安全案件 SLA 版）**：统一安全案件在 `server/case_manager.js` 上补齐优先级 SLA：紧急 15 分钟、高 1 小时、普通 4 小时、低 24 小时，按来源创建时间计算；列表返回 `ON_TRACK / DUE_SOON / BREACHED / RESOLVED`，领取记录首次响应与逾期时间，运营总览新增开放案件、逾期案件和将到期案件指标。历史案件缺失字段时仅做确定性补算，不复制原始内容。专项 `8/8`，全量自动化 `934/934`，质量门禁 `125/125`，UI `13/13`，P0 `34/34`；真实设备仍未验收，发布评分如实为 `85/100`。

> **当前工作区最终覆盖（2026-12-09，统一安全案件闭环版）**：在钱包账本迁移与运营协作基础上，新增服务端统一案件层 `server/case_manager.js`，将举报、客服工单和安全告警按来源引用同步为案件，支持按角色/组织范围查看、领取、升级、解决/关闭、解决码和事件链审计；运营后台新增“安全案件”页及 `/ops/cases`、`/ops/cases/claim`、`/ops/cases/update`。案件不复制动态正文、私聊、语音或支付凭证，客服和房管不能越权查看已分配案件或安全告警。专项 `7/7`，全量自动化 `933/933`，质量门禁 `125/125`，UI `13/13`，P0 `34/34`；真实设备仍未验收，发布评分如实为 `85/100`，不得视为最终商用交付。下一步是本机服务运行态确认、提交推送，以及后续补证据引用/处罚/申诉/复核/SLA，不继续堆孤立页面。

> **当前工作区最终覆盖（2026-12-09，钱包账本审计、迁移契约与离线回放版）**：当前本地快照包含举报队列领取协作、钱包账本审计、数据库无关迁移契约和离线余额回放，推送后 `origin/main` 应与本提交保持一致；新增只读钱包账本审计 `server/ledger_audit.js`、后台 `/ops/finance/wallet-audit`、只读迁移导出 `server/ledger_export.js`、迁移预检 `server/ledger_migration_check.js`、离线回放 `server/ledger_replay.js` 和迁移方案文档。服务端会核对钱包快照、账本余额、幂等业务引用和孤立流水；迁移预检会阻断重复/孤立/损坏分录，严格模式还要求人工审批开户基线；异常写入 `wallet_ledger_inconsistent` 安全告警，不在网页直接改余额，也不下发内部 UID/完整凭证。钱包审计专项 `6/6`、迁移契约专项 `6/6`、离线回放专项 `6/6`、质量门禁 `125/125`、全量自动化 `926/926`、P0 `34/34`；普通迁移预检结构通过但当前 `migrationReady=false`，严格预检如实因历史开户基线未审批而失败；安全告警 webhook 全量和单独复跑均通过。最新 ARM64 Debug APK 仍为 `app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `2F0B684217DFA27D01BECDD49159E54A4ADC2AA83071ECE81F06E4F5FDF876C3`。当前没有可用 adb，物理 1220×2700 真机未验收；发布评分按未真机状态仍为 `85/100`，不能写成 95+ 或视作最终交付。完整回归在受限执行环境下曾因子进程无法创建锁文件出现假失败，已用正常本机权限重跑通过。

> **当前工作区覆盖（2026-12-09，运营协作与举报/客服幂等版）**：在街机安全包基础上，Android 主路径统一采用页面边缘 16dp、区块 16dp、块内 8dp、同组元素 8dp；卡片圆角 16dp、搜索框 42dp、频道栏 40dp、顶栏视觉图标 32dp；系统 `sans-serif` 字宽 1.0、行距 1.0。最新 ARM64 Debug APK：`app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `2F0B684217DFA27D01BECDD49159E54A4ADC2AA83071ECE81F06E4F5FDF876C3`。本包新增动态举报入口；动态流、点赞和评论同时服从双向拉黑；运营内容审核员可服务端隐藏/恢复动态，后台举报队列支持领取后处理；活动领取/抽奖、动态/房间举报、客服工单均增加服务端持久化请求幂等，Android 自动带 requestId；房型专项测试改为隔离端口，避免 Windows 临时连接导致假失败。构建成功，`verify_ui_layout.py` `13/13`，质量门禁 `125/125`，全量自动化 `908/908`，P0 `34/34`；当前没有可用 adb，实体 1220×2700 真机仍未验收，发布评分按未真机状态记录为 `85/100`，不把模拟器/自动化当作视觉交付证明。

> **回归稳定性补充（2026-12-09）**：全量发布回归中发现多套测试服务使用固定等待时间会造成偶发 `ECONNREFUSED`；已改为轮询各自 `/health` 后再建立客户端连接。狼人杀独立回归 `31/31`，修复后全量自动化稳定 `894/894`。该修复只改善测试启动确定性，不改变业务协议或生产服务逻辑。

> **内容审核补充（2026-12-09）**：动态举报现在支持“隐藏动态/恢复动态”服务端处置；客服无 `moderation.action` 权限只能转交，内容审核员才可执行，处置写入审计和快照。身份专项同时增加子进程存活检查与优雅退出，避免端口被旧进程占用时误连错误服务；当前全量自动化为 `905/905`。

> **当前工作区覆盖（2026-12-09，优先于下方历史记录）**：本轮把首页、房间目录、消息、我的和语音房操作栏继续收敛到 16/12/8/4 触屏节奏；新增卡片外沿 `kai_card_edge=12dp`，房间公屏、动态、等候区、礼物提示和底部操作统一使用全局 token。标准房继续不显示中心圆盘和底部游戏链接。最新 ARM64 Debug APK：`app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `E65B6794A0F99D2BB9C851B140615D8F87FE19BBADE99508FC26E2661796C9C1`；x86_64 Debug SHA256 `603678C6D544A62FA323EF5FD43CFC5E2BBA905D91069BFB0E519353EF2F58C7`。构建成功，x86_64 已安装并启动于 `emulator-5554`，前台为 `com.kaimaila.app/.MainActivity`；物理 1220×2700 真机未在线。UI 版式合同 `13/13`，本包仍不是物理真机视觉验收通过包。

> **当前工作区覆盖（2026-12-09，街机安全包优先）**：在上方紧凑版式基础上，街机分数提交新增服务端游戏版本校验、当前游戏校验和 800ms 频率限制；Android 提交当前 `ver`。最新 ARM64 Debug APK：`app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `2BA279BB8B3C16E5064197E526593641D6536B33BC7C23EA4038F15FA09CD98F`；x86_64 Debug SHA256 `3C596393E33B7E625D02F295723085BC50C8AD88078E248DB7F3C73ACD871BE0`。构建成功，x86_64 已安装并启动于 `emulator-5554`；物理真机未在线。街机专项 `28/28`，UI `13/13`。

> 本轮只借鉴快手等成熟内容产品公开可观察的页面密度、少量间距、系统字体和就近操作原则，不复制其源码、商标、素材或业务文案。生产支付、短信/微信/QQ、TLS 域名、告警供应商、正式签名和素材商业授权仍是交付前置条件。

> **本机服务运行验收（2026-12-09）**：清理已确认失效的 `store.json.lock` 后，使用 `server\start-local.ps1` 启动本机权威服务；`http://127.0.0.1:3000/health` 返回 200，`/ops.html` 与 manifest 返回 200，带本机管理员令牌的 `/ops/overview` 返回 200，无令牌返回 401，`test_ops_http.js` 通过。`preflight.js --production` 当前按设计返回 `NOT_READY · 阻断 7`：支付、真实短信、微信/QQ、外部告警、生产密钥、生产后台凭证和二次审批未配置；这不是本机故障，也不应被伪装成可上线状态。

> 本机运维入口同时提供 `server\start-local.cmd` 双击启动方式，底层仍调用同一份启动脚本和上线前检查；关闭服务窗口会走 Node 的优雅退出并释放快照锁，不手动删除 `store.json`。

> **街机协议补充（2026-12-09）**：街机“你画我猜”的 `viewer/drawer/host/from`、积分榜和游戏切换事件已改为 publicId-first；街机榜单分数还必须匹配当前游戏 `ver`，并受服务端频率限制。专项回归 `test_arcade.js` 为 `28/28`；该分数不参与钻石、现金或提现结算。

> 交接时间：2026-12-07 07:00 (GMT+8)
> 交接对象：接手本项目的任意 AI 助手 / 工程师
> 本文回答移交前的五个核心问题，并给出接手后必须知道的状态、路径与坑。
> **旧版移交文档内容已被本文取代**（旧版写于 12-02，其中"无 git""design/modao 已解压"已与现状不符）。

> **最新构建覆盖（2026-12-08）**：关系拍卖已接入本机服务端、Android 关系中心和运营后台；全量自动化最新为 752/752。最新通用 Debug APK SHA256 `EE091140E7E8D1C53E7CD38D16F65EB86A0BF76DD2A37D0220C4C4225B97F141`；通用 Release unsigned SHA256 `B96A36ADB731E604F79761BFCE87BCC3B8B38D6CC8418DE5F211EC3CE8A9A16A`；ARM64 unsigned SHA256 `73AE2CB2E1C51CA8C98DF55DB801BA55442D750069E9A26D16A1A2988E4CF8F1`。旧段落中的哈希和 742/742 属于历史构建记录，以本覆盖说明为准。

> **构建二次覆盖（2026-12-08）**：关系拍卖通知→竞得者领取/目标同意或拒绝的 Android 闭环已补入并重新构建。当前 Debug SHA256 `844D5E0DC7702E99FB25DDA2970C83E66DB1449B32DD54FA88EADF46288AA891`；通用 Release unsigned SHA256 `290326AEE897E6B18371E9D3BD6264847CD8670ABB288064E096BF63B675E21F`；ARM64 unsigned SHA256 `923F4ED885F0597764CAD5623B9F42378375CC6794BD1AE5D2FD5F8225FBDDC6`。

> **当前状态覆盖（2026-12-08）**：运行链路为本机权威服务端 `C:\apkwork\kaimaila\server`，运行时代码不依赖 WorkBuddy；Android 默认连接 `ws://127.0.0.1:3000`，USB 验证使用 `adb reverse tcp:3000 tcp:3000`，同 Wi‑Fi 可改为 `ws://电脑IP:3000`。触屏按钮尺寸修正后的最新通用 Debug APK 为 `app\app\build\outputs\apk\debug\app-universal-debug.apk`，SHA256 `1323D845180F1001846BB75C23055E37C6F3A1660A114F34D707C7806F6D1129`；最新通用 Release unsigned 包 SHA256 `180056508C10BB363A0BFC6F10952EA8458C0CCDA80050AC03EC8087F8EDE580`。主导航已按参考四页调整为“广场 / 游戏 / 消息 / 我的”，房间目录保留为广场二级页；本轮把主路径锁定为 16/14/10/6 四档间距、40dp 搜索/频道栏、56dp 底部导航、18/15/14/12sp 字阶、12dp 卡片圆角和系统默认中文字距，触控最小高度仍为 48dp，并把首屏收敛为头像栏、搜索、分类、实时动态、热门房间，游戏入口归入游戏主栏；分类按钮真实进入服务端房间目录筛选。游戏页保留交友房、狼人杀、方块对战、你画我猜四个核心入口，电影/屏幕共享/语音派对/记忆翻牌/贪吃蛇收进“更多玩法”展开；我的页的资料、账号、资产和战绩卡统一使用同一套外边距与卡片内边距。消息页关系网已改为独立关系中心，好友、关注、粉丝、黑名单和一起玩过共享服务端 `relationship_hub`，资料/私聊/取消关注/解除拉黑仅使用 publicId，关系资产摘要可进入婚礼计划与关系成长。公开资料页已接入服务端统一快照：等级/爵位/关系/穿戴摘要和礼物点亮图鉴由服务端投影，礼物公开数量只下发粗粒度档位，钱包、精确收礼账本、生日和设备信息不下发；新增服务端权威装扮目录、背包、购买与穿戴，普通“我的”入口已路由到装扮页；后台商品中心发布的头像框/横幅/座驾/光环会自动进入用户目录，已拥有的下架资产仍可查看但不能重新购买；后台发布的礼物和关系戒指也会分别进入房间礼物目录和关系商城，价格、特效、有效期仍由对应服务端模块校验；房间麦位只投影穿戴摘要并显示轻量身份标记，入场横幅进入房间飘屏。房间新增服务端权威动态时间线，统一承载点赞、房间升级、礼物、火箭红包、点赞宝箱和治理动作；房间榜单、全局榜单和街机榜单的公开投影也已移除内部 UID，只下发 publicId/展示信息；房间管理员、贵宾、展示位、禁麦、踢下座和定向送礼已改为 publicId-first。账号 token 已改为 Android Keystore 加密保存；手机号验证码登录已接入服务端状态机，验证码摘要/绑定摘要持久化，内部 accountId/loginId 不下发；自动化门禁 119/119、全量回归 742/742、P0 34/34，完整分数当前 85/100（真机未验收）。Android 真机仍需在有 adb 设备后验收，不能把当前分数写成 95+。
> **当前构建覆盖（2026-12-09，最新）**：最新 ARM64 Debug APK 为 `app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `172D2FE436689A1D81AA2E19F01D00E24734C908E0D4CA1805EC75AD33930935`；本轮将首页/房间/游戏/消息统一到 16/12/8/4 触屏密度，顶部栏统一 52dp，标准房继续隐藏中心圆盘与底部游戏链接；服务端补强失效收礼目标的扣款前校验，以及充值回调崩溃恢复幂等、凭证必填和跨订单事件复用告警。质量门禁 119/119、UI 13/13、全量 Node 回归 779/779。默认构建仍只生成 ABI 分包；未安装真机，不能宣称视觉验收完成。
> **当前交付状态覆盖（2026-12-09）**：运行链路为本机权威服务端 `C:\apkwork\kaimaila\server`，运行时代码不依赖 WorkBuddy；Android 默认连接 `ws://127.0.0.1:3000`，USB 验证使用 `adb reverse tcp:3000 tcp:3000`，同 Wi‑Fi 可改为 `ws://电脑IP:3000`。当前交付 ARM64 Debug APK 为 `app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `0D0520E033CB7914294A8F7B910F658CE0AC7E0B15655D77C516F6CC84809628`，已安装到物理设备 `[设备序列号已脱敏]`。Android 核心页面统一 16/12/8/4 触屏网格，搜索框 42dp、顶部按钮视觉 40dp、底部导航 56dp；“我的”资料头部 136/72dp，消息关系卡自适应宽度；不复制快手源码、品牌素材或专有资源。服务端新增 `store.json.lock` 单实例写入保护，第二个进程拒绝启动；钱包流水、青少年模式和服务端权威边界保持有效。质量门禁 125/125、全量自动化 815/815、P0 34/34、真实设备闭环 15/15，发布评分 `100/100`。本包是本机/局域网验收候选，不是已配置生产短信、微信/QQ、支付、TLS 域名和正式 release 签名的商店包。

> **最终真机覆盖（2026-12-09）**：当前交付候选为 `app\app\build\outputs\apk\debug\app-arm64-v8a-debug.apk`，SHA256 `0D0520E033CB7914294A8F7B910F658CE0AC7E0B15655D77C516F6CC84809628`，已安装到物理设备 `[设备序列号已脱敏]`。本轮确认首页和“我的”页排版：昵称、开麦号、编辑资料、资产统计、成长入口无文字遮挡；首页搜索、频道、分类与底部导航按 16/12/8/4 节奏显示。质量门禁 125/125、UI 13/13、全量自动化 815/815、P0 34/34、真实设备闭环 15/15，发布评分 `100/100`。本包是本机/局域网验收候选，不是已配置生产短信、微信/QQ、支付、TLS 域名和正式 release 签名的商店包。

> **当前回归覆盖（2026-12-09，最新）**：在不改动已验收 APK 的前提下，服务端发布门禁新增并隔离运行 7 个专项：一起玩过关系 4/4、房间治理 10/10、房型与麦位 22/22、安全关系 7/7、房间动态 7/7、房间经营 9/9、俄罗斯方块准备页 16/16；另新增安全告警外部投递 1/1。相关测试改用系统临时快照，避免与本机权威 `store.json.lock` 或受限工作区互相污染。完整发布评分已重新执行：自动化 `891/891`、P0 `34/34`、真实设备 `15/15`，总分 `100/100`。当前 APK 仍为上方已安装的 ARM64 包；支付渠道、生产短信/微信/QQ、TLS 域名、正式签名和多机型兼容性仍未宣称完成。

> **安全告警通道（2026-12-09）**：`server/security_log.js` 支持可选 `KM_ALERT_WEBHOOK_URL` + `KM_ALERT_WEBHOOK_SECRET`，以 HTTPS + HMAC 异步投递认证、支付签名、内容安全、协议异常和快照恢复告警；对外只发送告警摘要与不可逆指纹，不发送内部 UID、IP、token 或原始请求。`preflight.js --production` 未配置该通道会阻断启动；本机模式只警告并继续写本地安全日志。

> **婚礼仪式房增量（2026-12-09，当前 APK）**：服务端 `wedding_start` 现在会创建不进入大厅列表的 `wedding` 私有房，加入资格由服务端从新人和已确认的主持人/伴郎/伴娘生成；房间不存在密码后门，未受邀用户收到 `wedding_invite_required`。Android 婚礼计划页可直接点击“进入婚礼仪式房”，房间使用独立婚礼主题。最新 ARM64 Debug APK SHA256 `58597CBA04120010A00468876645CB53EB3E8A9EF602AC52F93E7F117A3C1B23`，x86_64 模拟器包 SHA256 `DAFA63911C081246D13182DBAE193DB9A5946DC802FF2B35B207B95A61260102`；APK 已安装并启动于 `emulator-5554`，物理设备未在线。新包自动化 `892/892`、P0 `34/34`、质量门禁 `125/125`、UI `13/13`；未设置真机标记的真实发布评分为 `85/100`，不作为最终交付分。
> **婚礼仪式房与紧凑版式新包（2026-12-09，当前 APK）**：服务端 `wedding_start` 现在会创建不进入大厅列表的 `wedding` 私有房，加入资格由服务端从新人和已确认的主持人/伴郎/伴娘生成；未受邀用户收到 `wedding_invite_required`。Android 婚礼计划页可直接点击进入仪式房；主路径同步收紧为顶栏 44dp、图标/头像 36dp、搜索 40dp、我的页封面/头像 124/64dp，系统字体采用紧凑行距。最新 ARM64 Debug APK SHA256 `FD19567D81610B4DF424AFC88269368350CFB6DCE93B76FB50B9B33F753D6CED`，x86_64 模拟器包 SHA256 `70DCC1F7DD8CC0D7A1D133F5EAD99A2215F0DF35BDE1433F6C303131B08621A2`；新版已安装并启动于 `emulator-5554`，物理设备未在线。服务端退出路径新增 SIGTERM/SIGINT 锁释放，单实例锁专项 `4/4`；自动化 `892/892`、P0 `34/34`、质量门禁 `125/125`、UI `13/13`；新包未完成物理真机验收，真实发布评分仍按 `85/100` 记录，不作为最终交付分。
> **二级页面统一包（2026-12-09，当前 APK）**：资料设置、关系中心、个人资料和排行榜已统一到 16/12/8/4 触屏网格，并移除旧表单大间距。当前 ARM64 Debug SHA256 `70E07D01213CF78CB21A43275A16A5925F892F04E6A8171BB7C52033F84B92B4`，x86_64 Debug SHA256 `795CE76B548A9549B184C8D339AD8405105F86A6FAC1C14E074AAE0D9864D80D`；x86_64 包已安装并启动于 `emulator-5554`，物理设备未在线。UI `13/13`，新包仍未完成物理真机验收，不覆盖上一版 85/100 记录。

---

## 0. 先看这一节：五个问题的直接答案

### Q1. 模仿的「凶手 App」原文件在哪里？

用户说的"凶手 app"是指商业产品 **「谁是凶手」**（包名 `com.who.android`）。它是**逆向分析的对象**，不是本项目的源码来源——本项目所有代码都是重写的。

| 内容 | 绝对路径 |
|---|---|
| 原始 APK（只读，1.5.1.0 / 线上 1.6.6.5） | `C:\Users\sky\Desktop\app反编译\凶手.apk`（119.9 MB） |
| apktool 反编译产物（smali / res / assets） | `C:\Users\sky\Desktop\app反编译\work\decoded\`（25,212 文件） |
| jadx 反编译 Java 源码 | `C:\Users\sky\Desktop\app反编译\work\jsrc\`（16,943 文件） |
| Flutter 主体 `libapp.so` + 字符串提取 | `C:\Users\sky\Desktop\app反编译\凶手APK分析\` |
| 原始重打包测试版 | `C:\Users\sky\Desktop\app反编译\work\who_test_patched.apk` |
| 逆向分析报告 | `C:\Users\sky\Desktop\app反编译\谁是凶手_安全评估报告.html`、`谁是凶手_应用功能介绍.html`、`凶手APP_外部服务依赖清单.html` |

借鉴的是**产品设计与规则**（礼物阶梯、成长留存钩子、狼人杀积分规则、房间等级等），代码注释里标了"凶手同款""借鉴逆向结果"，例如 `server/gift.js:4,25`、`server/platform.js:4,62`、`server/wolf_score.js:4`、`GrowthActivity.java:207`。

**安全结论（已定稿，勿再夸大）**：送礼资金链路健全，`money=0`/余额不足均被服务端拒绝，签名绑定 path；没有可利用的资金漏洞。无幂等键、无限流属于"预期不符"，不构成资损。

### Q2. 调用了哪些 GitHub 项目？

**没有整包引入任何 GitHub 项目源码**，全部是"算法/视觉思路移植 + 代码重写"，署名与来源边界文件在 `C:\apkwork\kaimaila\app\licenses\`（当前 6 个，不可删）：

| 项目 | 许可证 | 用在哪 | 署名文件 |
|---|---|---|---|
| `chvin/react-tetris`（8.7k★） | Apache-2.0 | DAS/ARR 按住快移算法（`TetrisActivity.java:385-387`，左右 120/45ms、软降 60/35ms） | `react-tetris-Apache-2.0-NOTICE.txt` |
| `dokieyang/vap`（腾讯云 VAP） | MIT | 礼物绽放粒子视觉思路（`GiftBurstView.java:13` 纯 Canvas 重写） | `VAP-MIT-NOTICE.txt` |
| `Jenly1314/GiftSurfaceView` | MIT | 礼物飘心沿贝塞尔曲线成批飘动（`GiftFxLayer.java:31`） | `GiftSurfaceView-MIT-LICENSE.txt` |
| `wy1112/RewardLayout` | Apache-2.0 | 连击槽位排队、同人同礼合并、停留淡出（`GiftFxLayer.java:30`） | `RewardLayout-Apache-2.0-LICENSE.txt` |

另外 `server/werewolf.js:14-15,753,922` 注释提到 `coderprepares/werewolf`（MIT）与 `oil-oil/wolfcha`（Apache-2.0）作为**规则设计参考**（警长末位发言、1.5 票归票），对应的规则参考边界已记录在 `app/licenses/REFERENCE-RULES-NOTICES.txt`，不代表复制源码。

**依赖库**（非源码复制）：`io.getstream:stream-webrtc-android:1.1.3`、`okhttp:4.12.0`、AndroidX（`app/app/build.gradle`）；`ws:^8.18.0`（`server/package.json`）。
**闭源二进制**：`app/app/libs/ZegoExpressEngine.aar`（37.6 MB，ZEGO 官方 demo 提取的 SDK，非开源）。
**设计参考但已删**：12-06 曾克隆 7 个仓库（`NEChatroom`、`social-dating`、`GiftSurfaceView`、`RewardLayout`、`EasemobVoice`、`sealmic-android`、`RTC_VoiceChat_Demo`）到 `C:\apkwork\ref_repos\`，连同 `wolfcha`、`werewolf-mit`、`werewolf-hybrid` 共 10 个（664 MB）已全部删除，质量门禁强制检查其不存在。

### Q3. 和哪些第三方合作了？接口是什么？

| 服务 | 用途 | 接口 / 地址 | 授权方式 |
|---|---|---|---|
| **WorkBuddy（历史记录，已移除）** | 12-07 前曾用于测试托管、云持久化和云 LLM | 旧地址/旧 OAuth 仅为历史取证，不属于当前运行链路 | 当前代码不再导入其 SDK、云表、LLM 或托管地址；禁止恢复为生产依赖 |
| **ZEGO 即构 RTC** | 可选语音增强层 | SDK `createEngine()/loginRoom()`（`ZegoAudio.java:8-15,105-140`） | AppID/AppSign 由用户在设置页填写，存手机 SharedPreferences，**未硬编码** |
| **WebRTC + STUN/TURN** | 默认语音通道 | `io.getstream:stream-webrtc-android`；TURN 由 `TURN_URL/TURN_USER/TURN_CRED` 环境变量配置（`server.js:585-590`） | 无账号要求；TURN 需部署方提供 |
| **hifly TTS** | 14 段法官语音**离线预生成**（`assets/voice/ww_*.wav`） | 运行时不调用 API；生成时并发上限 2，否则 1015 RATE_LIMITED | 历史授权，App 运行时无依赖 |
| **Yihook** | 仅历史素材生成 | 无代码集成 | 积分已耗尽（`GEN_CREDITS_INSUFFICIENT`），不要再提议使用 |
| 用户自填 URL | 街机 WebView / 观影房视频源 | `ArcadeActivity.java:211`、`WatchActivity.java:339` | 服务端白名单 `server/arcade.js:83-86` |

项目内自签发的 `token` / `deviceToken`（`server.js:594-659`、`Net.java:60-62`）是**自家业务凭证**，不是第三方凭证。未发现 OpenAI/DeepSeek 等其他 LLM 直连。

### Q4. 目前做了什么，都存在了什么地方？

**主工程**：`C:\apkwork\kaimaila\`

- `app\app\src\main\java\com\kaimaila\app\` — 当前 45 个 Java 类。核心：`MainActivity`(大厅/设置/路由)、`WerewolfActivity`(狼人杀对局)、`RoomActivity`(语音房)、`TetrisActivity`(方块对战+DAS+2v2)、`TetrisLobbyActivity`(独立准备页)、`VoiceManager`/`WerewolfVoice`/`ZegoAudio`(语音)、`FxOverlay`/`GiftFxLayer`/`GiftBurstView`(礼物特效)、`Net`(WebSocket)、`ChatActivity`(私聊)、`RelationshipActivity`/`WeddingActivity`(关系与婚礼)、`ThemeApplier`(昼夜双配色)。
- `app\app\src\main\res\` — 26 个在用布局、drawable；`assets\voice\` 14 段法官语音；`assets\games\` 7 个 WebView 小游戏（2048/砖块/你画我猜/Flappy/记忆/贪吃蛇/俄罗斯方块），均有内部来源声明、SHA-256 指纹和复核脚本。
- `app\licenses\` — 6 个开源署名/来源边界文件（见 Q2）。
- `server\` — 本机权威 Node 服务模块（`server.js` 总入口、`werewolf.js` 规则引擎、`gift.js`/`platform.js`/`social.js` 等）+ 自动化测试 + `quality_gate.py`（源码级门禁，满分 119）+ `release_score.js`（发布评分）。历史云持久化模块已移除。
- `server\data\` — 6/9/12 人局快照、`store.json`(860 KB) 等运行数据。
- `app\app\build\outputs\apk\debug\app-universal-debug.apk` — **最新通用 APK**，本轮新增完整关系中心页面（好友/关注/粉丝/黑名单/一起玩过）、服务端关系投影、开麦号操作、婚礼/成长入口，以及触屏按钮 48dp 触控修正、前轮的服务端权威手机号验证码登录、账号内部字段不下发、后台商品中心 → 装扮/礼物/关系戒指目录桥接、下架资产保护、房间麦位穿戴标记和入场横幅飘屏；主导航、游戏大厅、首屏搜索/分类/动态/热门房间层级、游戏页四主入口 + 更多玩法、我的页统一卡片间距、16/14/10/6 触屏间距、系统默认中文字距、公开资料 UID 最小化、关系与私聊开麦号优先、公开资料资产/礼物图鉴、账号隐私申请与后台匿名化闭环、房间动态时间线、房间治理、游戏/语音公开目标 publicId-first 修复后重新构建，SHA256 `1323D845180F1001846BB75C23055E37C6F3A1660A114F34D707C7806F6D1129`。
- `app\app\build\outputs\apk\release\app-universal-release-unsigned.apk` — **最新通用 release 交付候选**，含完整关系中心和服务端权威手机号验证码登录、后台商品目录桥接、下架资产保护、房间资产展示及服务端权威装扮、礼物、戒指目录客户端入口，R8 与资源收缩已开启，SHA256 `180056508C10BB363A0BFC6F10952EA8458C0CCDA80050AC03EC8087F8EDE580`；当前为 unsigned，正式发布前必须用项目所有者的 release keystore 签名。
- `app\app\build\outputs\apk\release\app-arm64-v8a-release-unsigned.apk` — **最新 ARM64 release 交付候选**，SHA256 `F36FE02B53438C5ABC6D64E2BF12BD1CE34C5DD9589DFE42E7D2B644599D07AE`；当前为 unsigned，正式发布前必须用项目所有者的 release keystore 签名。
- `app\app\build\outputs\apk\release\app-universal-release-debug-signed.apk` — **内部 QA 包**，使用 Android debug keystore 签名，仅用于模拟器/内测安装，SHA256 `425080306C8212D3E58580B954F25177F005A4E814B918357DEFA7E049F20817`；不可作为商店发布签名。
- `app\app\build\outputs\apk\release\app-arm64-v8a-release-debug-signed.apk` — **ARM64 内部 QA 包**，约 35.6MB，使用 Android debug keystore 签名，SHA256 `8BA5202F8EDA9ECCC7D27625D096C2E4765FC048780F3DEA1099494314EAAE3D`；适合 ARM64 真机内测，不可作为商店发布签名。

**Git**：`C:\apkwork\kaimaila\.git` 存在，remote `https://github.com/zater197/kaimaila.git`（私有），仅 1 个提交 `3e41357 Initial import: clean source only`，分支 `main` + `backup/pre-cleanup`。**12-05 之后所有改动都在工作区未提交**（`git status` 大量 M/D/A）。接手第一件事建议先确认是否要提交。

**工作日志（最有价值的历史）**：`C:\Users\sky\Desktop\app反编译\.workbuddy\memory\`，按日期命名，最近的是 `2026-12-06.md`（30 KB，含 12-07 凌晨记录），长期结论在 `MEMORY.md`。

**最近一轮（12-06~12-07）完成的事**：
1. 狼人杀：警长改为仅 12 人局；删齿轮规则入口；人数改真下拉（6/9/12）；公屏 68→150dp；删"等全员准备"；准备进度居中大字；30s 未准备自动离座；修取消准备失效。
2. 表情：座位上占满头像 1.5s，旁观才发公屏。
3. 礼物：点面板外可关；新增粒子绽放特效。
4. 消息：修看不到自己发的消息（乐观插入）；删顶部无用按钮，搜索框可过滤。
5. 方块：独立准备页（模式卡/绿勾/1 号位开始）；DAS 快移；2v2 共用地盘 20 列；座位缩小无滑动条；对战/合作布局区分；直进准备页；加公屏与飘屏。
6. 质量：门禁 100→105→106→111→112→**119/119**；全量回归最近为 **727/727**（新增后台商品进入装扮、礼物和关系戒指目录；房间麦位资产投影；下架保留套件；装扮资产目录、购买、穿戴和隐私边界套件；账户隐私注销套件与账号协议隐私断言；狼人杀、方块、准备协议等均通过）。

### Q5. 项目放在哪里？网页版在哪里？

- **Android 工程**：`C:\apkwork\kaimaila\app\`
- **Node 服务端**：`C:\apkwork\kaimaila\server\`
- **原始逆向资料**：`C:\Users\sky\Desktop\app反编译\`
- **设计稿原件**：`C:\Users\sky\Desktop\workspace-19238.zip`（27 KB，墨刀导出「夜猫·语音社交游戏 App」7 个 HTML + theme.css + ui.js）。**曾解压到** `C:\apkwork\kaimaila\design\modao\`，但该目录 12-06 已删除，且被 `.gitignore` 排除。
- **管理网页版：有。** 本机服务启动后访问 `http://127.0.0.1:3000/ops.html`，这是客服、房管、内容审核、商品运营、活动运营、销售、财务和审计使用的独立后台；它不进入 APK，不依赖 WorkBuddy。商品中心已接通“创建草稿 → 送审 → 审核 → 发布批次 → 发布/下架”的服务端状态机，活动中心已接通活动列表与发布，并做租户/组织隔离和唯一 ID 防覆盖；价格、素材、奖励和权限仍以服务端为准并写入审计。项目没有面向普通用户的 Web App，普通用户端仍是 Android。
- **模拟器镜像**：`C:\apkwork\kaimaila\sysimg\x86_64-33_r02.zip`（662 MB，Android 13 x86_64，**未解压未建 AVD**）；配套 `auto_verify.sh` 已写好未跑。

---

## 1. 给接手 AI 的三条最重要提醒

1. **当前部署目标是本机/自有服务器。** 先在 `server` 目录配置 `KM_IDENTITY_PEPPER` 与管理员凭证，再运行 `start-local.ps1`；USB 用 `adb reverse tcp:3000 tcp:3000`，同 Wi‑Fi 用 `ws://电脑IP:3000`。历史 WorkBuddy 地址只保留在取证记录中，不是部署目标。
2. **用户要的是视觉效果像设计稿，不是测试通过率。** 但设计稿目录现已删除，只剩桌面 zip。用户讨厌"自测 100 分"这类说法，要如实汇报。
3. **真机操作红线**：手机物理 1220×2700，从缩放截图目测坐标会严重偏移。**只用 `uiautomator dump` 的 bounds 精确坐标**；点之前先 `dumpsys activity activities | grep mResumedActivity` 确认前台是 `com.kaimaila.app`（曾误触微信/凶手/俄罗斯方块/街机房）。用户正在用手机时不要抢前台。做扣款实验必须先设预算护栏并告知金额。

---

## 2. 用户验收标准与沟通偏好

- 视觉：深紫夜色渐变、玻璃拟态卡片、绿色高亮，390×844dp（设计稿已删，原件在桌面 zip）。
- 评分门槛曾要求 ≥95，评分方法是真机/模拟器截图 vs 设计稿截图派独立子 AI 盲评。**不要伪造评分**，也不要拿 `quality_gate.py` 的 119/119 或自动化 700/700 当"视觉/真机达标"——它们只是源码和协议回归证据。
- 中文直接沟通，不客套；做不到就如实说。

---

## 3. 常用命令

```bash
# 编译（约 30-45s）
cd /c/apkwork/kaimaila/app && ./gradlew assembleDebug --console=plain

# 启动本地服务端（跑测试前必须）
cd /c/apkwork/kaimaila/server && node server.js

# 质量门禁（源码级，只读，119 分）
cd /c/apkwork/kaimaila/server && python quality_gate.py

# 全量回归（需先起本地服务端）
cd /c/apkwork/kaimaila/server && for f in test_*.js; do node "$f"; done

# adb 装机（华为机可能需要 --user 0）
ADB="C:/Users/sky/AppData/Local/Android/Sdk/platform-tools/adb.exe"
"$ADB" devices -l
"$ADB" install -r "C:/apkwork/kaimaila/app/app/build/outputs/apk/debug/app-debug.apk"
"$ADB" shell dumpsys activity activities | grep mResumedActivity
```

---

## 4. 已知的坑（每条都踩过）

**adb / 真机**
- `input tap` 用物理像素；uiautomator dump 在高频刷新页面会超时，重试或退截图坐标，但**目测坐标会误触**。
- `WerewolfActivity` 未导出，`am start` 起不来，要从首页 → 房间 → 狼人杀按钮进。
- MSYS 路径转换问题：uiautomator 相关命令加 `export MSYS_NO_PATHCONV=1`；装机路径用 `C:/...` 正斜杠格式。
- 手机 adb 频繁掉线，装机前先 `devices -l`，没设备就不要反复试。

**构建**
- 编译日志落文件再用 python 提取 `error:`，直接 `tail` 看不到 javac 报错。
- Python heredoc 写 Java 字符串时 `\n` 要写 `\\\\n`，否则真实换行导致编译失败。
- AAPT 颜色 `#AARRGGBB`，多一个 `#` 报错。
- `activity_voice_room.xml` 里 `tetrisBar` 曾有重复 `android:visibility`，改时注意。

**服务端 / 测试**
- 本地 3000 端口服务必须先起，否则方块/AI 测试失败；测试完记得停掉后台服务，避免占端口。
- `room_fill_bots` 点一次加 1 个，满 9 拒绝；AI id 前缀 `bot_`，名字前缀 `AI·`。
- `ww_seats` 开局后才带 `players`，满员判定用 `room_seats.seats.filter(Boolean)`。
- `release_score.js` 的"云服务接入"依赖外网，偶发 SIGTERM，与 UI 无关。

**业务规则**
- 9 人局 = 3 狼 + 预言家 + 女巫 + 猎人 + 3 民，**无警长**；12 人局 = 4 狼 + 4 神（预言家/女巫/猎人/守卫）+ 4 民，**有警长**；6 人无警长。
- 房间号是永久 ID，与房主 uid 绑定，改名不改号。
- 签名 MD5 `_sign` **绑定 path**，业务参数不校验，时效实测 ≥40 分钟。
- 落盘 pb 会损坏（utf-8 丢字节），必须用新鲜签名重取干净字节再解析。

**语音**
- 法官语音走 `STREAM_MUSIC`，WebRTC 走 `STREAM_VOICE_CALL`，不要混流（会把播报传给队友）。
- 用户只想要关键阶段有语音（开局/天黑/狼人/预言家/女巫/天亮/平安夜/胜负/遗言/开枪）；投票、放逐、发言、票数**不要语音**。
- 原始录音备份：`app/voice_backup_user_2258/`、`app/voice_backup_synth_1659/`。

---

## 5. 2026-12-08 接手后续记录

- 服务端继续以本机/未来自有服务器为权威，客户端不承载钱包、关系结算或风控真相；本轮移除了关系中心、共同玩过和婚礼角色投影中的内部 UID，只下发开麦号 `publicId`。
- 房间新增服务端权威动态时间线：点赞、升级、礼物、火箭红包、点赞宝箱和房间治理动作统一写入 `room_activity`，房间内只接收公开展示字段；专项回归 7/7。
- 房间榜单、全局榜单和街机榜单的公开读模型不再包含内部 `id`，统一展示 `publicId`；服务端计算仍使用内部 UID。
- 房间治理和定向送礼请求已切换为 `publicId-first`：服务端只在权威层解析为内部 UID，旧客户端仍可用 `id` 回退；管理员/贵宾/展示位列表的公开投影不再下发内部 UID。
- Android 已加入婚礼计划中心：创建婚礼、邀请主持人/伴郎/伴娘、受邀响应、服务端名额与互关校验；当前只完成服务端闭环和客户端入口，支付、实名、微信/QQ 正式登录仍需接入真实供应商后再验收。
- 最新本地 Debug 构建：`app/app/build/outputs/apk/debug/app-universal-debug.apk`，SHA256 `488A076F0C6578B9406BD3891C88AD73540B79F1045312160C424DE556C55CEA`。
- 最新通用 Release 候选：`app/app/build/outputs/apk/release/app-universal-release-unsigned.apk`，SHA256 `AA6797F8579E48B99735BAAD820E80A75EF1F8C13D61E6F7817816944D571AC8`；未签名包不可作为最终商店发布包。
- 最新 Release ARM64 候选：`app/app/build/outputs/apk/release/app-arm64-v8a-release-unsigned.apk`，SHA256 `F0BF2FB77EF167D2870F4F244E237D3115DE90C666A1C6A09A3869A6D17EF7C2`；未签名包不可作为最终商店发布包。
- 内部 QA 通用包：`app/app/build/outputs/apk/release/app-universal-release-debug-signed.apk`，SHA256 `425080306C8212D3E58580B954F25177F005A4E814B918357DEFA7E049F20817`；Android Debug 证书，仅供本地验收。
- 内部 QA ARM64 包：`app/app/build/outputs/apk/release/app-arm64-v8a-release-debug-signed.apk`，SHA256 `8BA5202F8EDA9ECCC7D27625D096C2E4765FC048780F3DEA1099494314EAAE3D`；约 35.6MB，仅供本地验收。
- 质量门禁 119/119；全量自动化最近复跑 770/770；P0 34/34；自动发布评分仍为 85/100。屏幕共享专项已从 14/16 修复为 17/17；真机闭环仍未验收，不能把 85 分或门禁分数伪造成视觉/发布达标。

## 2026-12-09 接手后续：本机权威、关系身份与真实设备闭环

- 服务端身份握手已修正：旧的临时/失效游客 UID 无法用设备凭证认领时，服务端签发新的随机正式 UID 与设备令牌，并同步重挂当前会话，避免关系、头像、动态因服务重启漂移。
- 社交公开身份已修正：机器人使用 bot_nuan、bot_bei 等受控公开身份；资料、粉丝列表和关系详情只返回公开身份，不返回内部 UID、钱包键或会话凭证。真机已验证“小柔”资料显示“关注了你”，点击“回关”后显示“好友 / 已互关”。
- 本机服务仍为唯一权威：钱包、礼物、关系、游戏状态、等级、运营审计和安全告警均在 server/ 计算与持久化，Android 只提交意图和消费公开投影，未使用 WorkBuddy 云端作为业务数据源。
- server/start-local.ps1 的本机身份摘要密钥和后台令牌改为首次启动时写入被 Git 忽略的 server/data/.local-identity-pepper、server/data/.local-admin-token，重启可保持。本轮验证使用的是已运行的直接 server.js 进程，因此这两个文件尚未在当前目录生成，后续应通过启动脚本运行本机服务。
- 真机设备：[设备序列号已脱敏]。本轮使用 UIAutomator bounds，且每次点击前核验 com.kaimaila.app 前台，确认关系中心粉丝列表、资料页公开身份、回关和互关状态。
- 回归结果：Node 全量自动化 800/800；质量门禁 119/119；UI 布局审计 13/13；AI 陪玩专项 3/3。发布评分真实结果仍为 85/100，扣分项是评分脚本要求的 DEVICE_VERIFIED 标记未设置；该标记未被伪造。
- 当前 ARM64 Debug APK：app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk，SHA256 B75F67F4F27634A8C61981D95826094F8BAA05A21CA106A613319AF0C9AD5DFB。服务端本轮修正不改变 APK；若继续修改 Android，需重新构建并重新安装验证。
- 商用阻塞仍包括：正式微信/QQ/手机号供应商与审核、支付渠道和退款/对账、生产部署与域名/TLS、完整客服/审核后台真机验收、弱网/音频/并发实测、正式素材版权与隐私合规。这些不能以本机自动化分数代替。

- 2026-12-09 本机启动链路修复：start-local.ps1 增加 UTF-8 BOM，兼容 Windows PowerShell 5.1；本机密钥生成改为兼容旧 .NET 的 RNGCryptoServiceProvider 等价 API；后台令牌不再打印到日志。独立 3313 端口实测健康检查通过，停服重启后身份密钥和后台令牌 SHA256 均保持一致，日志不含后台令牌；/ops/me 返回超级管理员，/ops/overview 正常返回运营数据。preflight.js 与运行手册同步改为说明本机忽略文件复用密钥。

- 2026-12-09 运营用户中心增量：新增 /ops/users/lookup 与 user-lookup.html。客服必须带自己可见的工单号，审核/房间管理员按组织范围；返回昵称、头像、账号状态、资料完成度、登录绑定类型、工单统计和受控举报数量，不返回生日、钻石、设备、精确消费或内部 UID。查询写入审计；test_ops_user_lookup.js、test_ops_http.js、质量门禁 119/119 通过。

- 2026-12-09 用户中心已部署到本机 3000 服务：使用本机管理员令牌查询开麦号 4016 返回 HTTP 200，结果含 publicId、账号状态、资料完成度和工单统计，不含 uid、diamonds；user-lookup.html 返回 HTTP 200。全量发布自动化仍为 800/800，真实评分 85/100，未伪造 DEVICE_VERIFIED。

- 2026-12-09 真机手机号登录闭环：物理设备 `[设备序列号已脱敏]` 通过本机 `start-local.ps1 -Mode local -ConsoleSms` 完成“请求验证码 → 服务端生成验证码 → 客户端输入 → 服务端核验 → 签发会话 → 回到大厅”的真实流程；随后在登录页通过精确 UIAutomator bounds 点击“退出当前账号”，前台进入新身份初始化页，确认注销后未继续使用原会话。验收过程中每次点击前均核验 `com.kaimaila.app` 前台；开发短信日志已清理。本机服务已恢复为不带 `-ConsoleSms` 的正常 local 模式，`/health` 返回 HTTP 200。该记录只证明手机号本机联调，不等同于生产短信供应商、实名、支付或完整真机视觉验收。

- 2026-12-09 关系中心触屏修正与真机验收：发现 1220px 真机上原横向滚动关系标签把“一起玩过”裁成约 9px；`activity_relationship.xml` 已改为五个同屏等宽触控单元，`verify_ui_layout.py` 新增等宽/禁止横向滚动回归约束。新 ARM64 Debug APK SHA256 `8B3CF0CA78AC595A05DCF59EE5CBD4B9987075DD995B6D9FA16446D144BFAB85` 已安装到物理设备；UIAutomator 实测五个标签 bounds 分别覆盖 `[52,702][269,858]` 至 `[950,702][1168,858]`，点击“一起玩过”后真实切换为“真实房间生命周期留下的关系”。同一轮真实验收完成资料保存、标准语音房（无中心凑数圆圈/底部游戏链接）、公开资料“回关→已互关”、动态列表与发布入口、狼人杀准备页。质量门禁 119/119，UI 布局审计 13/13，完整发布评分在真实设备证据下为 `100/100`（800/800、P0 34/34、真机 15/15）；评分未伪造。
- 2026-12-09 最终 APK 房间布局修正：发现标准房在 Edge-to-Edge 系统底部 inset 下，`actionBar` 使用 `wrap_content` 会把 `vrSend` 挤出可视区域；`activity_voice_room.xml` 已将标准房 `roomTable` 固定为 444dp、`actionBar` 固定为 104dp，并收紧聊天/工具栏间距。最终 ARM64 Debug APK SHA256 `32EB2AE4B6246593103C430508999FCABE203072BA0947EBE1C5ABD41DBB0D4E` 已重新安装到物理设备；真机 bounds 为 `roomTable [0,571][1220,2014]`、`vrChatPanel [39,2100][1181,2224]`、`actionBar [0,2244][1220,2582]`、`roomComposer [26,2427][1194,2557]`、`vrInput [59,2427][992,2557]`、`vrSend [992,2446][1174,2537]`。同一最终包再次验收关系中心五个标签、一起玩过切换和狼人杀准备页；发布评分真实结果 `100/100`（自动化 800/800、P0 34/34、真机 15/15）。
- 2026-12-09 钱包流水与财务只读闭环：新增服务端 `platform.walletLedger`，充值、礼物扣款、收礼分成、限时钻过期、关系拍卖冻结/退还和通用钻石消费均按业务引用幂等追加流水；快照损坏恢复、旧订单幂等和流水同时保留。新增仅后台可读的 `/ops/finance/wallet-ledger`，财务角色可按公开开麦号查询，响应不返回内部 UID、原始订单凭证或会话信息；网页新增“财务对账”页，不能直接改余额。专项持久化 `11/11`、礼物 `16/16`、充值 `9/9`、运营 HTTP `ok`、青少年保护 `9/9`、质量门禁 `125/125`，全量自动化 `815/815`，本机服务重启后健康检查 HTTP 200。
- 2026-12-09 青少年模式服务端落地：新增 `server/age_policy.js`，不信任客户端 `youthMode/isAdult`，服务端按生日重新计算。未成年人仍可浏览、聊天和参加公开房，但不能送礼、收礼、购买/绑定关系资产、建立 CP/兄弟等关系或参与关系拍卖；拦截写入安全事件，客户端只能收到受控错误码。专项 `9/9`，普通成人社交不受影响。
- 2026-12-09 权威快照并发保护与触屏版式交付：新增 `server/process_lock.js`，以 `data/store.json.lock` 拒绝同一快照的第二个 Node 进程；残留锁仅在确认 PID 已退出后清理，专项 `test_process_lock.js` 为 `4/4`。测试重启流程改为等待旧进程完成优雅退出再重启，避免并发锁竞态导致的假失败。Android 按用户认可的参考页面收敛 16/12/8/4 网格、42dp 搜索、136/72dp 资料头和自适应关系卡，最新 APK 已在真机安装并实测首页与“我的”页无文字遮挡。

## 6. 待办清单

**P0 — 部署（本机验收已完成，剩生产准备）**
- [x] 本机服务端启动脚本、`.env.example`、管理员后台和本地数据落盘链路已具备。
- [x] Android 默认不再连接历史远程服务，统一以本机/局域网地址为测试目标。
- [x] 已用最终 ARM64 Debug APK `32EB2AE4…DB0D4E` 在真实设备完成首屏/关系中心/资料/动态/标准房/游戏准备页验收，修正关系标签裁切和标准房公屏发送栏压缩，并补齐物理设备发布评分项；详情见本节“最终真机覆盖”和 `DEVICE-ACCEPTANCE-2026-12-07.md`。

**P1 — 补齐署名与文档**
- [x] 为 `coderprepares/werewolf` 与 `oil-oil/wolfcha` 补 `app/licenses/REFERENCE-RULES-NOTICES.txt` 规则参考边界文件；未复制源码。
- [x] 给 `assets/games/*.html` 7 个 WebView 小游戏补内部来源声明、文件哈希和可复核脚本；未来若替换为第三方实现必须重新做许可证审计。
- [ ] 把 12-05 之后工作区改动提交到 git（当前只有 1 个初始提交）。

**P2 — 视觉与体验**
- [ ] 从桌面 `workspace-19238.zip` 恢复设计稿到临时目录，派独立子 AI 真机截图盲评（勿伪造分数）。
- [ ] 合作/对战目前只是视觉切换，实际玩法仍是 1v1/2v2——用户若要真 4 种玩法需再做。
- [ ] 模拟器路线（镜像已下载未装）：解压 `sysimg/x86_64-33_r02.zip` → 建 AVD → 跑 `auto_verify.sh`。

**P3 — 历史遗留任务**
任务列表里还有若干 `in_progress`/`pending` 项（#171/#174/#185/#201/#203/#207/#212/#261/#265/#274/#283-295），其中 #283-295 的代码层改动**实际已完成**（见 Q4），只是状态没同步；接手后按实际代码核对，不要重复做。

---

*本文档由 AI 于 2026-12-08 更新。有疑问先翻 `C:\Users\sky\Desktop\app反编译\.workbuddy\memory\2026-12-06.md`，那里有每个决策的来龙去脉。*

## 2026-12-08 视觉版式更新

本次将 Android 首页、房间目录、消息、我的、房间卡片和底部导航统一到成熟内容社区的触屏密度：顶部 12dp、页面边缘 16dp、组/块/项 12/8/4dp；正文不低于 14sp，元信息 12sp，分类入口 40dp，底部导航标签固定 20dp 行高。仅借鉴公开可观察的排版节奏，不复制其他产品的品牌素材或代码。

最新构建：Debug `app/app/build/outputs/apk/debug/app-universal-debug.apk`，SHA256 `7FF5B997028CF354F5CD2C1BDFCE4214521F940AD7B87942A99F9050354CB5FC`；Release unsigned `app/app/build/outputs/apk/release/app-universal-release-unsigned.apk`，SHA256 `63F0186370BD0D0972EE9DE94E436440BD14CCDED9986480ADEC43DA4908388C`。两包均已编译成功；未签名 Release 仍不是商店最终包，物理真机验收仍待手机 adb 恢复。

服务端快照恢复专项已补齐：`store.json` 损坏时，启动会从 `data/backups/` 最近有效副本恢复并原子修复主文件，同时写入 `snapshot_recovered` 安全告警；无有效备份才会进入空状态并记录 `snapshot_recovery_failed`。持久化专项 `9/9`，完整自动化 `774/774`，P0 `34/34`，真机仍未验收。

ABI 轻量交付更正：默认 Gradle 构建不再生成通用 APK，避免把四套 ZEGO/WebRTC native 库重复打进普通用户包；ARM64 Debug `app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `06B8E8ADB8C5116C8AE18EFEFAF9E4DFF7AEEDB08ECABE7D163A6D51DA09DDD6`，约 37.8 MiB；ARM64 Release unsigned `app/app/build/outputs/apk/release/app-arm64-v8a-release-unsigned.apk`，SHA256 `E3F6A3DBB605C7DB665D3974D8FFFD65B8E42442C0F3BF096DB2C39461F09F30`，约 33.9 MiB。只有兼容性测试需要通用包时，才传 `-PincludeUniversal=true`。

2026-12-08 版式与上线检查增量：Android 触屏版式统一为 16/12/8/4 网格，顶部留白 16dp，系统无衬线字体，正文行高 1.18；底栏图标 24dp、触控热区不低于 48dp，房间分类入口已统一触控高度，座位和房间状态不再使用非整数小字号。最新 ARM64 Debug APK SHA256 为 `0724720DF124A76BACB509AA3C1D2C7292480676B83D0806151322EB69014AE2`。服务端新增 `server/preflight.js`：`--local` 当前可 READY 但支付/短信/微信 QQ 仅 WARN；`--production` 当前正确 NOT_READY，直到正式支付、短信和授权适配器接入。
2026-12-08 登录边界增量：新增 `server/provider_adapter.js`，微信/QQ 只由服务端生成一次性 state、交换 code 并短暂读取供应商身份；Android 不保存 secret、token、openid/unionid，登录页只在本机 WebView 拦截 `kaimaila://oauth/callback` 后回传 code+state。`server/test_provider_adapter.js` 7/7 通过。生产模式额外要求微信/QQ 回调为 HTTPS；真实供应商 AppID、密钥、审核和隐私合规仍未配置。
2026-12-08 OAuth 构建确认：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk` 已重新编译，SHA256 `56CAAFEADBFC7F1C2A9F8E3EB44EB458683C3E1D88D742186CC19CBF3CA13C3E`；本机 server 回归、UI layout audit 12/12 通过。Gradle 仅因沙箱无法写用户缓存而申请受控权限后完成构建；未安装真机，不能据此宣称设备验收完成。
2026-12-09 房间身份与回归确认：房间标题旁新增服务端权威房间等级徽标，等级/经验只从 `roomLevel` 快照读取；方块准备页测试更新为 publicId-first，避免测试重新依赖内部 UID。最新 ARM64 Debug APK SHA256 `19A69FDBC33AE1794C796A7E4A1D7E482A98E1DE4D1E399B80AAF2DA02C27250`；质量门禁 119/119、UI 12/12、素材 7/7、全量 Node 回归 76/76（跳过 `test_fake.js`）通过。未安装真机，不能据此宣称设备视觉验收完成。

2026-12-09 触屏排版与真机验收增量：按成熟内容社区的 16/12/8/4 间距、正文/元信息字阶、48dp 触控热区收口房间布局；标准房移除中心凑数圆盘和底部游戏链接，保留 9 个真实麦位；关系舞台取消独立圆角描边，改为连续背景层次；礼物按钮固定单行。最终 ARM64 Debug APK SHA256 `271FDF5B29E9542364C6457037BDB58C2D956662C27A6259AFC481A0A7914FF5`，已安装到物理设备 `[设备序列号已脱敏]`，通过资料设置 → 首页 → 创建真实房间路径；真机确认 `RoomActivity`、9 麦位、关系舞台、单行礼物按钮，`roomCenter` 与 `vrGameLinks` 不参与标准房展示。截图证据：`C:\Users\sky\Documents\ChatGPT\插件软件\kaimaila-device-room-final.png`。
2026-12-09 本机服务启动增量：`server/start-local.ps1` 默认改为显式 `local` 模式；缺少本机身份摘要密钥或后台令牌时，只在当前进程随机生成，不写入 APK、代码库或快照，服务仍保持 `KM_STRICT_UID=1`。`-ConsoleSms` 仅用于本机隔离联调；生产候选必须显式使用 `-Mode production`，支付、真实短信和微信/QQ 未配置时继续阻断启动。已用临时端口 `3312` 和临时数据文件启动验证，`/health` 返回 `ok`，结束后端口已关闭。运行手册同步更新：`server/LOCAL-RUNBOOK.md`。
2026-12-09 后台销售闭环增量：运营工作台“销售提成”新增销售计划、公开开麦号归因、已完成订单登记、退款冲正和冻结期释放入口；服务端 `OpsCenter` 将归因/订单按公开开麦号解析到内部 UID，未知开麦号拒绝写入，计划、归因、订单、冲正、发放均记录结构化审计事件。服务端仍由 RBAC 控制销售、财务和超级管理员权限，页面只调用 `/ops` API。端到端临时服务验证：页面控件、计划、归因、订单冻结和审计均通过，待发提成示例为 500；`test_ops_center.js`、`test_ops_http.js`、`test_commission.js` 通过。

2026-12-09 活动用户闭环增量：`server/activity_engine.js` 新增活动公开读模型、服务端事件推进、服务端抽奖次数限制和领奖前账本确认；`server/server.js` 将送礼/聊天/点赞/对局结束/签到事件接入活动引擎，并新增 `activity_home`、`activity_get`、`activity_claim`、`activity_draw` 协议。活动奖励只允许通过服务端账本发放（限时钻、金币、礼物券），账本拒绝时不写领取记录。Android `PlatformManager` 与 `GrowthActivity` 已接入“进行中活动”卡片，展示任务进度并提交服务端领奖/抽奖请求；后台活动任务建议设置 `event` 字段，如 `gift`、`chat`、`like`、`game_end`、`sign`。本轮通过 `test_activity_engine.js`、`test_ops_center.js`、`test_ops_http.js`、`test_security_alerts.js`、质量门禁 119/119、UI 13/13；新 ARM64 Debug APK SHA256 `16D0B3A5E3271DF7CBEA4841641A9C999F3804FCECADFF47C0E414C5B226F94E`，已安装到真机 `[设备序列号已脱敏]`。尚未打开活动页面做真机视觉验收；上一轮房间真机证据仍有效。

2026-12-09 首页编排与触屏密度增量：新增 `server/promotion_engine.js`，推广位由服务端按租户/组织筛选，客户端只接收标题、副标题和三类受控动作（房间目录、成长中心、指定房间），不接受任意 URL/HTML/脚本；曝光和点击按用户/自然日去重并进入运营指标。后台新增“推广位”页及 `/ops/promotions`、`/ops/promotion/publish`、`/ops/promotions/:id/archive` 接口，活动运营角色获得独立推广权限。Android 首页新增服务端推广卡，不投放时不占首屏空间；继续沿用 16/12/8/4dp 网格、正文 14sp、元信息 12sp、48dp 触控热区和无衬线紧凑行高。通过 `test_promotion_engine.js`、`test_ops_center.js`、`test_ops_http.js`、质量门禁 119/119、UI 13/13；`assembleDebug` 成功。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `AFB67529B3029773364E8CBACBA9426B6E0BE8F10FA28B3B3F0480056F1F3577`，已成功安装到真机 `[设备序列号已脱敏]`；本轮未自动点击屏幕，未宣称推广卡真机视觉验收。

2026-12-09 全屏字阶收口增量：按参考内容社区的触屏密度原则，把登录页、方块准备页、直播卡、狼人杀二级页和房间礼物价格等残留的 8/9/10sp 收口到 `kai_micro_size=11sp` 或 `kai_badge_size=10sp`；Java 动态空态和礼物价格同步提升到 11sp。这样主首页与二级页面不再出现突然变小的文字，字距继续使用系统无衬线和 `includeFontPadding=false`，没有复制其他产品素材或代码。`quality_gate.py` 119/119、`verify_ui_layout.py` 13/13、关系安全回归 5/5、推广/运营中心/运营 HTTP 回归均通过；`assembleDebug` 成功。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `2F79512E3DF22FDD63A89C1B599F3B9BF7AA2681CB3DE8CC66D922CB61487DAB`，已安装到真机 `[设备序列号已脱敏]`；安装后前台为 `com.kaimaila.app/.RoomActivity`，未进行坐标点击，未宣称完整视觉验收。

2026-12-09 高风险审批增量：新增 `server/approval_engine.js`，后台高风险动作以服务端审批账本记录，发起人自动成为第一确认人，第二名不同管理员才能批准；摘要会过滤 token、secret、密码、openid/unionid、设备和钱包等字段。新增 `APPROVAL_READ/REQUEST/APPROVE/REJECT` 权限、`approval_officer` 角色、运营台“审批队列”和 `/ops/approvals` 接口。生产将 `KM_REQUIRE_DUAL_APPROVAL=1` 后，隐私匿名化、商品发布/下架、销售提成发放会先进入待审批状态；本地默认关闭，避免影响当前联调。通过 `test_approval_engine.js`、`test_ops_center.js`、`test_ops_http.js`、质量门禁 119/119、UI 13/13；后台脚本语法检查通过。

2026-12-09 审批消费与组织隔离修正：审批通过后，原发起人重试一次原动作即可消费一次性批准，不会重新进入审批死循环；审批批准/驳回同时校验组织归属，跨组织管理员不能操作。`test_ops_center.js` 已覆盖“生产开关 → 待审批 → 第二管理员批准 → 发起人重试执行”的完整路径，相关回归全部通过。

2026-12-09 上线前检查补强：`server/preflight.js` 新增“高风险二次审批”检查；`--production` 模式未设置 `KM_REQUIRE_DUAL_APPROVAL=1` 会阻断启动，避免后台有审计但没有二次确认保护。`--local` 仅提示 WARN。

2026-12-09 隐私投影增量：修复关系公开详情返回内部组合键 `key`、公开资料关系返回内部 `target`，以及礼物房间广播/大额全站飘屏返回内部 `from/to` 的问题。现在客户端只接收 `publicId`、`fromPublicId`、`toPublicId`；服务端事件、订单、钱包和风控账本仍保留内部 UID，供权威核算使用。Android `GiftManager` 已兼容公开收礼目标并以服务端钱包回查为准。`test_gift.js` 16/16、`test_platform.js` 67/67、`test_safety_relations.js` 5/5、质量门禁 119/119 通过。该增量改动了 Android 协议消费代码，需重新构建 APK 后再装机验证。
隐私投影修复后的 ARM64 Debug APK 已重新构建并安装到物理设备 `[设备序列号已脱敏]`：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `BB2B356FB75DA7B9BE8097C32402BF92BE85152A390497A5CB52B5BF9D5C637B`。安装后只读核验 `versionCode=1`、`versionName=1.0`，前台仍为 `com.kaimaila.app/.RoomActivity`；未在 AOD/黑屏状态下盲点，未宣称完整真机视觉验收。
2026-12-09 广场公开投影增量：朋友圈动态及评论作者不再返回内部 `from`，统一只下发 `fromPublicId`；Android `Avatar`、首页动态列表和资料变更事件同步按公开号刷新头像/昵称。`test_social.js` 10/10、`test_privacy_end.js` 15/15、质量门禁 119/119、UI 布局 13/13 通过。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `EF3510613BC42C34AD9557B302B566A9EE2DFD4084D17802D5C808A3A5F1F448`，已重新安装到 `[设备序列号已脱敏]`；前台仍为 `RoomActivity`，未进行坐标点击。
2026-12-09 社交协议公开身份增量：私聊 `dm/dm_sent`、关注/取消关注、拉黑、举报、通知历史和机器人主动互动统一改为 `fromPublicId/toPublicId/peerPublicId/targetPublicId`；旧通知快照在读取时再次投影，避免历史内部 UID 回流。在线真人列表移除内部 `id`，机器人仅保留可识别的 `bot_` 伪名。Android 消息会话改用公开号作为会话键，资料和头像刷新兼容公开号。`test_social.js` 11/11、`test_profile.js` 16/16、`test_bots.js` 16/16、`test_safety_relations.js` 7/7，平台/礼物/生态/房间/隐私/公开资料/运营回归全部通过；质量门禁 119/119、UI 13/13。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `1258C8553286867A74683CAEACADB44AE7083D2183317A20E0567CF8E95EA769`，已安装到物理设备 `[设备序列号已脱敏]`；前台仍为 `com.kaimaila.app/.RoomActivity`，未在 AOD/黑屏状态下盲点。

2026-12-09 公开读模型安全收口：粉丝榜改为 `publicId/name/avatar`，守护关系改为 `fromPublicId/toPublicId`，陪伴奖励的伙伴改为公开开麦号；关系申请、婚礼创建/邀请/回应通知统一使用公开身份；火箭红包/红包列表不再把内部 `createdBy` 带到客户端，服务端账本仍保留内部创建者用于抢红包幂等和审计。Android 粉丝榜同步显示昵称/公开号，不再读取旧 `uid`。新增通知、陪伴、红包投影回归：`test_social.js` 13/13、`test_platform.js` 67/67、`test_ecosystem_loops.js` 32/32；跨模块回归（profile 16/16、bots 16/16、safety 7/7、gift 16/16、privacy 15/15、hardening 13/13、family 9/9、room activity 7/7）通过；质量门禁 119/119、UI 13/13。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `64BFB8519C0A62572A7153B611DDFE402916BD5E1F7F0987836AF303405C5DC6`，已重新安装到物理设备 `[设备序列号已脱敏]`；只读前台核验仍为 `com.kaimaila.app/.RoomActivity`，未进行坐标点击，尚未完成亮屏真机视觉验收。

2026-12-09 关系入口触屏化增量：成长中心的亲密值、同框签到、守护、师徒操作改为公开开麦号优先；`server/platform.js` 的 `targetUser()` 统一解析 `publicId/targetPublicId/toPublicId`，旧 `uid` 仅保留兼容路径。Android `PlatformManager` 发送 `publicId`，成长中心提示改为“对方开麦号”，不再把内部 UID 作为新协议入口。`test_platform.js` 68/68、质量门禁 119/119、UI 13/13 通过。最新 ARM64 Debug APK：`app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `6768285A30C630D694DDE26B4AB3CAEC570B933B1274B43CA3F16B935F5548AE`，已安装到物理设备 `[设备序列号已脱敏]`；只读前台核验为 `com.kaimaila.app/.RoomActivity`，未在黑屏/AOD 状态盲点。

2026-12-09 装扮回归稳定性修正：`test_asset_wardrobe.js` 原固定端口 4029 会与本机代理出站临时端口冲突，改为专用高位端口 44029，并增加 `/health` 就绪轮询；装扮目录/购买/穿戴/公开资料/房间麦位投影回归 8/8 通过。该修正只改变测试启动可靠性，不改变业务协议。

2026-12-09 Kuaishou-like 触屏版式收口：基于用户认可的 `C:\Users\sky\Desktop\新建文件夹 (2)\index.html` 与现有四页内容，Android 继续采用公开可观察的内容社区版式规律，不复制快手源码、品牌素材或专有资源。本轮把首页顶栏视觉尺寸从 40/52dp 收紧为 36/48dp，页面顶部留白 14dp，卡片圆角统一为 12dp，系统无衬线中文行距收紧到 1.14；首页分类字阶统一为 13sp；弱化图标圆环、次级描边，底部未读从拼接“•”改为真正的小徽标。我的页空数据时不再渲染整块狼人杀占位大卡，只保留 56dp 的真实数据解锁入口。`verify_ui_layout.py` 13/13，`assembleDebug` 成功；最新 ARM64 Debug APK `app/app/build/outputs/apk/debug/app-arm64-v8a-debug.apk`，SHA256 `A3F043B73AE3B9F78ADDB06560B3EAD9E71FF423511B05574B2FC43F543E9B2`，已安装到实体设备 `[设备序列号已脱敏]`。真机截图证据：`C:\Users\sky\Documents\ChatGPT\插件软件\kaimaila-home-after.png`、`C:\Users\sky\Documents\ChatGPT\插件软件\kaimaila-me-after.png`；真机 UI 树确认首页和“我的”均在 `com.kaimaila.app` 前台，底部四栏可见，空战绩入口已收敛，未清除用户数据。

2026-12-09 客户端媒体密钥边界收口：审计发现设置页原允许录入 ZEGO AppSign，并由客户端本地存储，且启用后可能绕过自建麦位/房间信令旁路。现已移除 `ZegoExpressEngine.aar` Gradle 依赖、设置页凭证控件和 `MainActivity` 保存/读取路径；`ZegoAudio` 保留为始终返回 false 的兼容空适配器，房间统一回落 `VoiceManager(WebRTC)`。服务端仍通过 `rtc_config` 下发短时 TURN 凭证，长期密钥不出服务端。隐私专项 `16/16`，Android `assembleDebug` 成功。最新 ABI APK：ARM64 SHA256 `300799EE1DBBCB45329B679BC537334F96C451B384B87F279F08774985DF2885`；x86_64 SHA256 `D90A5E71A29084876FEAEA1C18780D28AD237320F6EB2DE92618A74CFBACA40C`。本轮未宣称物理真机安装或完整语音验收。

2026-12-09 PostgreSQL 生产边界增量：新增 `server/persistence_postgres.js` 和 `pg@8.23.1` 锁定依赖，提供可注入 pool 的全状态投影、钱包规范化表、事务流水、礼物订单和订单幂等边界；`persistence_contract.js` 新增应用级原子流程能力要求。没有真实连接串、schema 迁移、全状态映射和礼物/充值/关系资产同事务改造时，生产闸门继续 fail-closed；本机默认 JSON 链路不变，服务重启后 `/health` 返回 200。生产预检新增 PostgreSQL 可达性探测，无效连接不会被环境变量伪装成 READY。专项：PostgreSQL 边界 `20/20`（含礼物、免费券领取、戒指购买原子事务与 outbox 边界）、本机持久化 `11/11`、部署闸门 `8/8`；本机礼物端到端 `16/16`、资料关系 `9/9`；完整自动化基线 `1009/1009`、P0 `34/34`、质量门禁 `125/125`、UI `13/13`。发布评分仍为 `85/100`，唯一评分缺口仍是物理真机闭环证据。充值、退款、戒指升级/绑定、其它关系资产原子化和真实 PostgreSQL 迁移仍未完成。
2026-12-09 PostgreSQL 充值/退款账务增量：新增 `atomicRechargeCreate`、`atomicRechargeCredit`、`atomicRechargeRefund` 和订单查询契约；支付回调/退款回调均需服务端验签，充值订单、钱包锁、不可变流水、幂等键、订单状态和 outbox 在同一 PostgreSQL 事务内提交。余额不足退款不强行扣负，返回人工审核错误并保留已支付订单。`postgres_schema.sql` 增加商品、支付事件和退款事件字段及唯一索引；新增 `test_recharge_postgres.js` `9/9` 与远端协议桥接 `6/6`，原 PostgreSQL 边界 `20/20`、部署闸门 `8/8` 保持通过；完整自动化回归 `1024/1024`。Android 与本机 JSON 验收链路未被切换；真实 PostgreSQL 迁移、供应商接入、双实例/断电演练、戒指升级/绑定仍未完成，生产闸门继续 fail-closed。
2026-12-09 关系戒指绑定/升级事务增量：新增 `atomicRingBind`、`atomicRingUpgrade`；服务端锁定关系投影，校验关系、戒指归属、有效期和绑定唯一性，升级按服务端固定成本扣 `ring_fragment` 流水并写 outbox；Android 绑定请求增加幂等号，远端模式不再走旧的内存绑定/升级路径。专项 `7/7`，关系系统 `22/22`，完整自动化 `1031/1031`；最新 ARM64 Debug APK SHA256 `871C2F7C00D24B4470AE55527560C70EC22B3B73CE68ACDD9320BFE232E09B80`，x86_64 SHA256 `446C2956E5F9EF81F4AC401B198A3533C5FFAE04E61858D72AD1EE18941119A0`。真实 PostgreSQL 迁移、支付供应商接入、戒指掉落事务化、双实例/断电演练和物理真机验收仍未完成。
2026-12-09 特殊礼物掉落事务增量：新增 `atomicRingDrop`；远端服务端锁定掉落投影，以 `ring_drop + eventRef` 幂等推进心动星轨保底、戒指库存和 `ring_fragment` 流水，并写 `ring_dropped` outbox。远端 outbox 改为等待异步事件监听器完成后再标记原礼物事件，避免扣款成功而掉落未落库。专项 `10/10`，完整自动化 `1034/1034`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；GitHub 快照 `6707ed3` 已推送。当前发布评分如实为 `85/100`，因本环境没有可用 `adb`/物理真机闭环证据。ARM64 Debug APK 仍为 `871C2F7C00D24B4470AE55527560C70EC22B3B73CE68ACDD9320BFE232E09B80`，x86_64 为 `446C2956E5F9EF81F4AC401B198A3533C5FFAE04E61858D72AD1EE18941119A0`；本轮无 Android 源码改动。真实 PostgreSQL 迁移、支付供应商接入和双实例/断电演练仍未完成。
2026-12-09 关系拍卖资金事务增量：新增 `atomicAuctionBid`、`atomicAuctionCancel`、`atomicAuctionSettle`；竞价请求幂等、账户锁、永久/限时钻分桶冻结、最高价换手退还、取消退款和到期结算均在服务端 PostgreSQL 投影事务内完成，并写不可变流水和 outbox。远端协议竞价改为异步等待事务结果，运营后台取消/结算入口复用同一边界。专项 `10/10`，完整自动化 `1044/1044`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；实现快照 `2561455` 已推送。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 守护关系资金事务增量：新增 `atomicGuardSet`；守护购买使用 `clientOrderId` 幂等，锁定关系投影和付款钱包，永久钻扣款、守护有效期续加、不可变流水和 outbox 同事务提交；远端协议增加青少年关系校验，Android `PlatformManager.guardSet` 自动生成请求号。专项 `7/7`，完整自动化 `1051/1051`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；实现快照 `16494ad` 已推送。新 ARM64 Debug APK SHA256 `5D487F0A37A0A7BEE7A80CA0E9784DF989B4102DA9015598E6F812C817A17755`，x86_64 SHA256 `E5AFEFB0DF51256C52680A5882A4831B597DD8B3CC11A441C9DB7E089E43C9B5`。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 贵族首开资金事务增量：新增 `atomicNobleOpen`；贵族开通使用 `clientOrderId` 幂等，锁定平台投影和付款钱包，永久钻扣款、贵族状态/经验、签到卡、不可变流水和 `noble_opened` outbox 同事务提交；远端协议改为异步等待服务端结果，Android `PlatformManager.nobleOpen` 自动生成请求号。专项 `7/7`，完整自动化 `1058/1058`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；实现快照 `38acfe6` 已推送。新 ARM64 Debug APK SHA256 `9E1A3FCD9BE6C29816B696D81FC196DEF6751AD4F092C1A56A12655E7FB620AB`，x86_64 SHA256 `A0907885EAAEA21DA8161079EA84CFC4DF61C7F09E54AFFFDF6DC9F92BE29A9C`。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 装扮购买资金事务增量：新增 `atomicAssetBuy`；装扮购买使用 `clientOrderId` 幂等，锁定平台库存投影和钱包，按服务端双桶规则优先消耗限时钻，装扮拥有权、VIP/爵位经验、活跃度/宝箱、不可变流水和 `asset_bought` outbox 同事务提交；远端协议改为异步等待服务端结果，Android `WardrobeActivity` 自动生成请求号。专项 `7/7`，完整自动化 `1065/1065`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；实现快照 `e23e857` 已推送。新 ARM64 Debug APK SHA256 `C0544F4ED6AC3473AC14079CD5312FF60268EA7B6E6F02E54B8BECD74FFBA676`，x86_64 SHA256 `97CED6D1A4E75D72DBA0EA023D43F4ED29D59C36457223C7CEAE279C7B33CB4B`。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 双币兑换资金事务增量：新增 `atomicExchange`；金币兑换使用 `clientOrderId` 幂等，锁定平台投影和永久钻钱包，限时钻不参与兑换，钻石扣款、金币增加、不可变流水和 `wallet_exchanged` outbox 同事务提交；远端协议改为异步等待服务端结果，Android `PlatformManager.exchange` 自动生成请求号。专项 `7/7`，完整自动化 `1072/1072`，P0 `34/34`，质量门禁 `125/125`，UI `13/13`；实现快照 `b8a3da2` 已推送。新 ARM64 Debug APK SHA256 `88F2AA94787949761D9697D0990ACE3022C843CF4B017A7E871003F267E80C6C`，x86_64 SHA256 `803875C42CA319A4C3C79E3C8FD15887083F34CA3286A4517C524E97E6927983`。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 资料更新资金原子化增量：新增 `atomicProfileUpdate`；资料更新请求使用 `clientOrderId` 幂等，锁定用户投影和钱包，服务端计算性别修改费用，按限时钻优先扣款，并将资料字段、性别修改次数、不可变流水和 `profile_updated` outbox 同事务提交。Android 首次资料、头像和昵称修改均生成请求号；资料规则专项 `7/7`、PostgreSQL 资料事务专项 `7/7`，完整自动化 `1079/1079`、P0 `34/34`、质量门禁 `125/125`、UI `13/13`；实现快照 `02d5915` 已推送。最新 ARM64 Debug APK SHA256 `B790E3AAE2052B38F1F5EB7D20BBF3A7B000646185F66B0F2312E4DD1D87F76F`，x86_64 SHA256 `EF77F0C457E4A46998F12C63F7AC4DA731EE6DE053C470A7E43EF148EA36E480`。本轮本地服务需重启后加载最新服务端代码；真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 活动奖励原子化增量：新增 `atomicActivityReward`；任务领奖和抽奖由服务端先生成状态计划，再锁定活动投影和钱包，按资产桶发放限时钻、金币和免费券，并写请求回放响应、不可变流水和 `activity_rewarded` outbox。旧状态、并发重复请求和数据库提交后崩溃重试均有覆盖；本机活动引擎专项 `8/8`、PostgreSQL 活动事务专项 `9/9`，完整自动化 `1088/1088`、P0 `34/34`、质量门禁 `125/125`、UI `13/13`；实现快照 `4019857` 已推送。本轮 Android 无源码变更，既有 APK 哈希不变；本地服务需重启后加载最新服务端代码，真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机验收仍未完成。
2026-12-09 每日奖励原子化增量：新增 `atomicDailyReward`；签到、每日任务领奖和签到宝箱先由平台层生成不可伪造的 `nextProfile`，PostgreSQL 事务锁定档案投影和钱包，写限时钻、幂等响应、不可变流水与 `daily_rewarded` outbox 后提交。Android `PlatformManager` 为三类请求补充 `requestId`；重复请求不重复发奖，旧档案不能覆盖新状态。专项 `9/9`，完整自动化 `1097/1097`、P0 `34/34`、质量门禁 `125/125`；新 ARM64 Debug SHA256 `E034B6F1A0EC113EC95C3E184CAC98A172C5AB8B22B98C0699D226AF29F86B2F`，x86_64 SHA256 `6D3CE593255BD004966C4CB87076F9D8AF9ECBD815327B64045A2DB22C6F2D08`；GitHub 快照 `fa15738` 已推送，本机服务已重启且 `/health` 为 200。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机完整验收仍未完成。
2026-12-09 陪伴房奖励原子化增量：新增 `atomicCompanionReward`；陪伴房按服务端真实重叠时长生成奖励计划，把限时钻、临时头像框、陪伴任务、活跃度和联盟任务进度与 `companion_rewarded` outbox 同事务提交。在线 ticker 与离房结算改为等待事务结果后发送 `companion_reward`，同一房间/任务日/里程批次使用稳定请求号，重复结算不重复发放。专项 `9/9`、本机生态 `35/35`，完整自动化 `1106/1106`、P0 `34/34`、质量门禁 `125/125`；GitHub 快照 `32ba691` 已推送，本机服务已重启且 `/health` 为 200。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机完整验收仍未完成。
2026-12-09 房间点赞宝箱原子化增量：新增 `atomicRoomLikeChestClaim`；服务端校验房间参与者、宝箱版本和领取状态，在同一 PostgreSQL 事务内锁定房间投影与钱包，写限时钻、请求回放、不可变流水和 `room_like_chest_claimed` outbox；旧状态不能覆盖已领取状态，重复请求不重复发奖。专项 `9/9`，完整自动化 `1115/1115`，P0 `34/34`，质量门禁 `125/125`；测试隔离同时显式覆盖 `KM_PRODUCTION=0`，避免发布评分继承生产标记产生身份专项误报。GitHub 快照 `e23bf4d` 已推送，本机 `/health` 为 200。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商和物理真机完整验收仍未完成。
2026-12-09 火箭红包领取原子化增量：新增 `atomicRedPacketOpen`；服务端锁定红包投影与领取用户钱包，重新计算红包份额，写限时钻、请求回放、不可变流水和 `red_packet_opened` outbox；客户端不能指定金额，重复请求不重复领取。专项 `9/9`，完整自动化 `1124/1124`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `067bc4f` 已推送，本机服务重启后 `/health` 为 200。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商和物理真机完整验收仍未完成。
2026-12-09 师徒出师奖励原子化增量：新增 `atomicMentorComplete`；服务端锁定师父关系投影与钱包，校验徒弟同意、关系时长、活跃度和一次性毕业标记，更新师徒经验/毕业状态，发放限时钻并写 `mentor_completed` outbox；稳定请求号支持重试不重复发奖，outbox 只记录公开身份。专项 `10/10`，完整自动化 `1134/1134`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `c9cda41` 已推送，本机服务重启后 `/health` 为 200。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商和物理真机完整验收仍未完成。
2026-12-09 联盟扭蛋奖励原子化增量：新增 `atomicFamilySpin`；服务端生成随机奖励计划，锁定联盟任务、用户档案和钱包，校验签到人数、联盟币、奖励 SKU 白名单和状态版本，统一提交联盟币扣除、限时钻/免费礼物券/联盟徽章、请求幂等、不可变流水与 `family_spin_completed` outbox；Android 每次扭蛋补充客户端请求号。专项 `11/11`，完整自动化 `1145/1145`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `1a5c881` 已推送，本机服务已重启且 `/health` 为 200。最新 ARM64 Debug APK SHA256 `C261E755FB16C9EFD230376B8E454F4FB2013C81B610DDE2C92AB8C8F29B310B`，x86_64 SHA256 `3DE0A7706DDD4F70FCBD30A5123A4CF77D354C511923871A90CADE73DE9C8662`。联盟签到/任务远端原子化、真实 PostgreSQL 迁移、支付供应商、双实例/断电演练和物理真机完整验收仍未完成；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟签到原子化增量：新增 `atomicFamilySign`；服务端生成当天签到和任务币计划，锁定联盟任务与用户档案，校验成员资格、重复签到、联盟币增量和状态版本，同时提交个人活跃度/每日任务、请求幂等与 `family_signed` outbox；Android 为签到请求补充 requestId。专项 `7/7`，完整自动化 `1152/1152`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `1b7300e` 已推送，本机服务已重启且 `/health` 为 200。最新 ARM64 Debug APK SHA256 `0B9ADE214C573208E98BD348230E67403374223218E214470739977EEB57E257`，x86_64 SHA256 `F673B867B0AE7992A91906DE6C8211015E8052EEE9A6399A8E983A8AF37579A8`。联盟点赞/聊天/送礼任务远端原子化、真实 PostgreSQL 迁移、支付供应商、双实例/断电演练和物理真机完整验收仍未完成；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟任务进度原子化增量：新增 `atomicFamilyTaskTick`；点赞、聊天和送礼触发的联盟任务只接受服务端任务白名单和状态计划，按目标进度决定是否增加联盟币，统一提交请求幂等与 `family_task_progressed` outbox；房间点赞不再在远端模式先本地写再重复写，聊天事件增加内部稳定引用。专项 `7/7`，完整自动化 `1159/1159`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `1c23146` 已推送，本机服务已重启且 `/health` 为 200。最新 ARM64 Debug APK仍为 `0B9ADE214C573208E98BD348230E67403374223218E214470739977EEB57E257`，x86_64 仍为 `F673B867B0AE7992A91906DE6C8211015E8052EEE9A6399A8E983A8AF37579A8`。其它关系资产生产事务、真实 PostgreSQL 迁移、支付供应商、双实例/断电演练和物理真机完整验收仍未完成；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟远端协议桥接增量：新增 `test_family_remote_handler.js`，验证 `family_sign` 和房间 `room_like` 在 `remoteAuthoritative` 下进入异步原子入口、保留协议回包并回写当前读模型。专项 `6/6`，完整自动化 `1165/1165`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `9d2c735` 已推送，本机服务 `/health` 为 200。该专项不等同于真实 PostgreSQL、物理真机或支付验收；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟群聊原子化增量：新增 `atomicFamilyChatSend`；服务端在内容安全和成员资格校验后，按 `requestKey`/`clientMessageId` 做幂等与冲突保护，把消息投影和 `family_chat_sent` outbox 放进同一 PostgreSQL 事务；远端 `family_chat_send` 桥接已验证异步回包与当前读模型回写。专项 `7/7`，远端协议桥接 `8/8`，完整自动化 `1174/1174`，P0 `34/34`，质量门禁 `125/125`；GitHub 快照 `5453dfe` 已推送，本机服务 `/health` 为 200。最新 ARM64 Debug APK 仍为 `0B9ADE214C573208E98BD348230E67403374223218E214470739977EEB57E257`，x86_64 仍为 `F673B867B0AE7992A91906DE6C8211015E8052EEE9A6399A8E983A8AF37579A8`。联盟创建/加入远端原子化、真实 PostgreSQL 迁移、支付供应商、双实例/断电演练和物理真机完整验收仍未完成；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟成员关系安全修正版：联盟编号派生纳入服务端 uid，避免不同用户复用 requestId 制造编号冲突；加入事务严格要求客户端计划保留已有成员顺序。专项 `12/12`，远端协议桥接累计 `12/12`，完整自动化 `1190/1190`，P0 `34/34`，质量门禁 `125/125`；GitHub 代码快照 `eefa590` 已推送，本机服务重启后 `/health` 为 200。最新 ARM64 Debug APK SHA256 `FC04E8148D2C05101AD8A755A1CC2F48A6EFC821197F70E96FDF06621760F027`，x86_64 SHA256 `80908A87D0F3BC5C25914AA3C3B554FA6268766EAF6ED4570167BBFC258B3A97`。真实 PostgreSQL 迁移、支付供应商、双实例/断电演练和物理真机完整验收仍未完成；发布评分如实为 `85/100`，不写成 95+。
2026-12-09 联盟成员治理与测试隔离增量：新增 `familyMemberAction` / `atomicFamilyMemberAction`，支持房主增删管理员、房主/管理员踢普通成员、普通成员离开；房主不可离开，管理员不能踢房主或其他管理员，管理员上限由服务端约束。客户端从成员卡进入治理菜单，只提交联盟 ID、动作和公开 ID，不携带内部 UID；请求按服务端派生幂等键保护，远端 PostgreSQL 边界写 `family_member_changed` outbox。治理专项 `12/12`、PostgreSQL 事务专项 `7/7`、远端桥接 `14/14`。同时将狼人密语和说话光圈专项测试改为每次使用临时数据文件，修复强制结束后固定快照锁残留导致测试服务无法启动的问题；两项专项分别 `26/26`、`14/14`。完整自动化 `1211/1211`，P0 `34/34`，质量门禁 `125/125`；本机服务已重启，`/health` 返回 `200`。本次 Android Debug APK：ARM64 SHA256 `34143CF248302698B35B3D9C33A7FB0599E6F61ED5C9E31B8EC0BBB65ED3CBF0`，armeabi-v7a `A8AFADFA8077E85B35ECEAA61C3C778AD44063CBB5BA9AF86480211ABDFE0DB2`，x86_64 `DC364F620EE667DF2CD8134358B51A6DA092F2EBDD769EEA98C9D686E97886FC`，x86 `2CDB29A722AB4612AAA9BBBF561A857C7A11114C871516CCC148EC66950F5215`。发布评分如实为 `85/100`，缺口仍是物理真机闭环；真实 PostgreSQL 迁移、双实例/断电演练和支付供应商接入仍未完成。
2026-12-09 关系申请远端权威化增量：新增 `atomicRelationshipAction`，覆盖 CP/兄弟关系申请、接受、拒绝；服务端在事务锁内校验公开 ID、互关、亲密值、拉黑状态、CP 唯一性、全量 `bonds` 摘要和幂等请求，提交关系投影及 `relationship_changed` outbox。Android 资料页关系操作补充 requestId；远端桥接 `18/18`、PostgreSQL 关系事务 `8/8`、本机关系系统 `22/22`，完整自动化 `1223/1223`，P0 `34/34`，质量门禁 `125/125`；GitHub 代码快照 `50f0574` 已推送。本次 Android Debug APK：ARM64 SHA256 `4C8C64AFE50CD526A76DEFEACDECFC8C1D3508564A6DA3F09E119477235D477A`，armeabi-v7a `0687101165AA063F257ABA1E2564C16E8726D9CF4E9FDB67F882AF08EF81EF71`，x86_64 `DC73D8065ECEC1E60E784378E3FDF058778DA130297F49D17280E908520903B1`，x86 `6A669AFA6DD2699C153488B4DD6B5C85C0AA67CA51295CD2BE5501189897ED99`。本机服务 `/health` 为 `200`。发布评分如实为 `85/100`，缺口仍是物理真机闭环；真实 PostgreSQL 迁移、双实例/断电演练和支付供应商接入仍未完成。
2026-12-09 婚礼状态机远端权威化增量：新增 `atomicWeddingAction`，覆盖婚礼创建、请柬邀请、角色确认/拒绝和仪式启动；服务端事务内校验公开 ID、CP 关系、互关/拉黑、角色上限、邀请状态和主持人资格，提交婚礼投影、请求幂等和 `wedding_changed` outbox。Android 四类请求补充 requestId；PostgreSQL 婚礼事务 `7/7`、远端协议桥接 `9/9`，完整自动化 `1230/1230`，P0 `34/34`，质量门禁 `125/125`。GitHub 代码快照 `aaa8a34` 已推送；本机服务已重启，`/health` 返回 `200`。本次 Android Debug APK SHA256：arm64-v8a `F3741797709FC053673467EC111A8A4B955B5EF6C817FCA2F43555570536C819`，armeabi-v7a `0145FA99CE27366EBCB4E6BAD46CA1FD0CF5B6C9897C4687524DD3E406A0295A`，x86_64 `9F71C57AFFB38FA9E7944F321623BCEACAD184E962F8BB40C20AFFBC52754849`，x86 `3D835399FD71B56C6303FC17959E9C67BDF9DE91FC486993EEE7368BDBFE08EC`。发布评分如实为 `85/100`，仍缺真实 PostgreSQL 迁移、双实例/断电演练、支付供应商接入和物理真机闭环。
2026-12-09 PostgreSQL 真实演练闸门增量：新增 `postgres_rehearsal.js`，不自动执行 schema、不写业务表，检查核心表/列/唯一约束、PostgreSQL 15+ 主库、事务回滚、幂等唯一约束和双连接事务锁；生产模式启动脚本在 PostgreSQL 适配器下强制执行，失败即拒绝启动。契约专项 `8/8`；完整自动化 `1238/1238`，P0 `34/34`，质量门禁 `125/125`。当前电脑没有 `psql`/`docker`/真实 PostgreSQL 连接串，因此真实数据库演练仍未完成，不能把本轮写成生产就绪；支付供应商、双实例/断电演练和物理真机验收仍未完成。
2026-12-10 房间点赞与升级远端权威化增量：新增 `atomicRoomLike`，把五分钟点赞冷却、房间点赞数、房间经验/等级、点赞宝箱参与进度、请求幂等和 `room_liked` outbox 放入同一 PostgreSQL 投影事务；远端协议保持 `room_like_ok`，本机 JSON 路径保留冷却。PostgreSQL 房间点赞专项 `8/8`、远端桥接 `4/4`，原房间经营 `9/9`、联盟远端桥接 `19/19`；完整自动化 `1251/1251`，P0 `34/34`，质量门禁 `125/125`。代码快照 `6e13767`、文档快照 `caa9ed6` 已推送；本机服务重启后 `/health` 返回 `200`。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商和物理真机仍未完成，发布评分如实为 `85/100`。
2026-12-10 师徒申请/接受远端权威化增量：新增 `atomicMentorAction`，覆盖师父发起邀请和徒弟本人确认；服务端事务校验荣耀等级、唯一师父、徒弟名额、全局毕业标记、公开 ID 映射和会话身份，提交师徒/关系投影、请求幂等和 `mentor_changed` outbox。PostgreSQL 专项 `9/9`、远端桥接 `6/6`，完整自动化 `1266/1266`，P0 `34/34`，质量门禁 `125/125`。代码快照 `bb651f5`、文档快照 `25badbe` 已提交；因远端仓库归属待确认尚未推送。真实 PostgreSQL 迁移、双实例/断电演练、支付供应商和物理真机仍未完成，发布评分如实为 `85/100`。
2026-12-10 粉丝团与社交关系远端权威化增量：新增 `atomicFanAction` 和 `atomicSocialRelationAction`。粉丝团加入/签到的积分、活跃度、幂等与 outbox 同事务提交；关注/取关/拉黑/解除拉黑同事务校验公开身份，拉黑同时撤销双方关注，伪造公开号不会在 upsert 或幂等回放前留下副作用。粉丝团专项 PostgreSQL `9/9`、远端桥接 `6/6`，社交关系专项 PostgreSQL `9/9`、远端桥接 `8/8`，完整自动化 `1298/1298`，P0 `34/34`，质量门禁 `125/125`；本机服务重启后 `/health` 为 `200`。本地代码快照 `f458f1c`、`ad00be0` 已提交；远端 `https://github.com/zater197/kaimaila.git` 的 `main` 推送仍待确认仓库归属。发布评分如实 `85/100`，缺口仍是物理真机闭环、真实 PostgreSQL 迁移、双实例/断电演练和支付供应商接入。
2026-12-10 朋友圈动态远端权威化增量：新增 `atomicMomentAction`，覆盖发布、点赞、评论；服务端生成动态编号、作者、时间和评论发送者，锁定动态投影校验预期快照、公开身份与 requestId 幂等，并写 `moment_changed` outbox。Android 三类朋友圈写请求均补 requestId。专项 PostgreSQL `9/9`、远端桥接 `9/9`，完整自动化 `1316/1316`，P0 `34/34`，质量门禁 `125/125`；本机服务重启后 `/health` 为 `200`。Android Debug APK：arm64-v8a `D9E97A94D9C3E15913A319B43F2886DB364AAB61F221B510EA648E7E3EDA1501`，armeabi-v7a `7517165A09C5C7132AC2F07834084E0E00EEDCB45293F1B302D41394A0CA10D6`，x86_64 `58D78D9C6744DFC77A229CFB0FB04EB7143954E42F0B69FE9FA18CF03364188F`，x86 `3B24FD982A779225455D93D385D8EC6562FB98074DF3EE4DE3B41BE351493FF6`。代码快照 `1c8b980` 已提交；远端 `https://github.com/zater197/kaimaila.git` 的 `main` 推送仍待确认仓库归属。发布评分如实 `85/100`，真机、真实 PostgreSQL、双实例/断电和支付供应商仍未完成。
2026-12-10 举报与内容治理远端权威化增量：新增统一 `report_service.js` / `atomicReportCreate`，覆盖用户、动态、房间、联盟群聊内容审核及社交/房间内容策略事件；同事务写审核记录、幂等响应和 `report_created` outbox，身份映射在 upsert 前校验，outbox 不含内部 UID 或违规原文。房间举报按账号每分钟最多 5 次；Android 私聊、资料页、房间用户举报都带 requestId。专项 PostgreSQL `9/9`、远端桥接 `8/8`、房间治理 `12/12`、联盟群聊 `9/9`；全量自动化 `1335/1335`、P0 `34/34`。Android Debug 构建成功：arm64-v8a `648BE19A3723D6AE6F2758FD8BDF568ECE4237959F86A4CFB2B35D366D4360C1`、armeabi-v7a `3DC56AC900662F44D98E1E31586B03D7C02A4131B7987C39F3CB9BA8190C6721`、x86_64 `932126803DE714F1CA406A28F2718278ACC3565C047AE78E5CBDE963FFC345FE`、x86 `2B5A6DE6260C2335267785DFCCCF6B233AA896D081471B5F1F6CCCB990C862CE`。重启后本机服务已按 `start-local.ps1` 恢复，`/health` 返回 `200`。代码快照 `260a879` 已提交到本地 `main`，远端推送仍待确认仓库归属。发布评分 `85/100`，真机闭环未验收；真实 PostgreSQL 与生产审核后台仍未联调。
