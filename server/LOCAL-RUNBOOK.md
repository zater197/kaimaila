# 开麦啦本机服务运行手册

当前服务端是本机权威服务，不依赖任何托管平台。客户端只渲染服务端下发的身份、房间、游戏、关系和资产结果。

婚礼创建、请柬邀请、角色确认/拒绝和仪式启动在远端 PostgreSQL 模式下统一走 `atomicWeddingAction`：平台层生成状态计划，服务端锁定婚礼/关系投影，校验公开 ID、CP 关系、互关/拉黑、角色上限和主持人资格，写幂等响应与 `wedding_changed` outbox 后才返回成功。Android 四类请求带 requestId；专项 PostgreSQL `7/7`、远端桥接 `9/9`，不代表真实 PostgreSQL 已连接。

师徒申请和徒弟确认在远端 PostgreSQL 模式下统一走 `atomicMentorAction`：服务端校验荣耀等级、唯一师父、徒弟名额、全局毕业标记、公开 ID 和会话身份，把师徒投影、关系初始化/确认、幂等响应和 `mentor_changed` outbox 一次提交。专项 PostgreSQL `9/9`、远端桥接 `6/6`，不代表真实 PostgreSQL 已连接。

粉丝团加入和签到在远端 PostgreSQL 模式下统一走 `atomicFanAction`：服务端生成加入/签到计划，锁定粉丝团和用户档案，校验重复签到、积分增量、活跃度和公开 ID 映射，提交幂等响应与 `fan_changed` outbox。关注、取关、拉黑、解除拉黑统一走 `atomicSocialRelationAction`：拉黑同事务撤销双方关注，伪造公开号先于用户 upsert 和幂等回放被拒绝；客户端只提交公开目标编号和 requestId。粉丝团专项 PostgreSQL `9/9`、远端桥接 `6/6`，社交关系专项 PostgreSQL `9/9`、远端桥接 `8/8`，不代表真实 PostgreSQL 已连接。

朋友圈发布、点赞、评论在远端 PostgreSQL 模式下统一走 `atomicMomentAction`：动态编号、作者、时间、点赞集合和评论发送者由服务端生成，锁定动态投影校验版本后提交幂等响应与 `moment_changed` outbox；Android 三类写请求都带 requestId。专项 PostgreSQL `9/9`、远端桥接 `9/9`，不代表真实 PostgreSQL 已连接。

用户、动态、房间及内容审核举报统一通过 `report_service.js` 进入 `atomicReportCreate`：数据库锁内核对身份/动态作者映射，原子写审核记录、幂等响应与 `report_created` outbox；Android 用户举报带 requestId，房间举报按账号每分钟最多 5 次。举报 outbox 不包含内部 UID 或违规原文。专项 PostgreSQL `9/9`、远端桥接 `8/8`、房间治理 `12/12`、联盟群聊 `9/9`；完整自动化 `1335/1335`、P0 `34/34`、发布评分 `85/100`（真机闭环未验收）。这些 fake pool/本机结果不代表真实 PostgreSQL 或审核后台已联通。重启后本机 `start-local.ps1` 启动成功，`/health` 返回 `200`。

每日签到、任务领奖和签到宝箱在远端 PostgreSQL 模式下统一走 `atomicDailyReward`：服务端校验旧档案、更新档案和限时钻桶，写幂等响应、流水与 outbox 后才返回成功。Android 请求带 `requestId`；本机 JSON 模式保留原有同步闭环用于局域网验收。当前专项 `9/9`，不代表真实 PostgreSQL 已连接。

陪伴房奖励在远端模式下走 `atomicCompanionReward`：服务端依据房间生命周期计算的真实重叠时长生成计划，将限时钻、临时头像框、陪伴任务、活跃度和联盟任务状态一次提交；只有事务成功后房间才向客户端发送 `companion_reward`。专项 `9/9`，不代表真实 PostgreSQL 已连接。

房间点赞宝箱在远端模式下走 `atomicRoomLikeChestClaim`：服务端校验参与者、宝箱版本和领取状态，锁定房间投影与钱包，把限时钻、请求回放、流水和 `room_like_chest_claimed` outbox 一次提交；只有事务成功后才向客户端确认领取。专项 `9/9`，不代表真实 PostgreSQL 已连接。

火箭红包领取在远端模式下走 `atomicRedPacketOpen`：服务端锁定红包投影与领取用户钱包，重新计算份额，提交限时钻、请求回放、流水和 `red_packet_opened` outbox；客户端不提交或计算金额。专项 `9/9`，不代表真实 PostgreSQL 已连接。

师徒出师在远端模式下走 `atomicMentorComplete`：服务端锁定师父关系投影与钱包，校验同意/时长/活跃度/毕业唯一性，更新师徒状态并发放限时钻，写 `mentor_completed` outbox；稳定关系请求号保证重试不重复发奖。专项 `10/10`，不代表真实 PostgreSQL 已连接。

联盟扭蛋在远端模式下走 `atomicFamilySpin`：服务端生成随机奖励计划，锁定联盟任务、成员档案和钱包，校验签到人数、联盟币、奖励白名单和状态版本，提交联盟币扣除、限时钻/免费礼物券/联盟徽章、流水、幂等响应与 `family_spin_completed` outbox；Android 每次请求带客户端请求号。专项 `11/11`，不代表真实 PostgreSQL 已连接。

联盟签到在远端模式下走 `atomicFamilySign`：服务端生成当天签到计划，锁定联盟任务和用户档案，校验成员资格、重复签到、联盟币增量、个人活跃/每日任务投影和状态版本，提交幂等响应与 `family_signed` outbox；Android 每次请求带 requestId。专项 `7/7`，不代表真实 PostgreSQL 已连接。

联盟点赞/聊天/送礼触发的任务进度在远端模式下走 `atomicFamilyTaskTick`：服务端只接受任务白名单和服务端生成的状态计划，按目标进度决定是否增加联盟币，写请求幂等与 `family_task_progressed` outbox；房间点赞、房间聊天和私聊事件使用内部稳定引用，重试不会重复加币。专项 `7/7`，不代表真实 PostgreSQL 已连接；陪伴房继续复用 `atomicCompanionReward`。

联盟群聊发送在远端模式下走 `atomicFamilyChatSend`：平台层先执行成员资格、内容安全和速率限制，再把服务端生成的消息、联盟消息窗口、`requestKey`/`clientMessageId` 幂等和 `family_chat_sent` outbox 放进同一事务；远端 `family_chat_send` 桥接只在事务成功后回包和广播。专项 `7/7`，远端协议桥接 `8/8`，不代表真实 PostgreSQL 已连接。

联盟创建/加入在远端模式下分别走 `atomicFamilyCreate` / `atomicFamilyJoin`：创建事务校验贵族资格、跨联盟唯一性并初始化任务投影；加入事务锁定目标联盟，校验成员计划、20 人上限、跨联盟唯一性和幂等；联盟编号派生包含服务端 uid，加入计划必须保持已有成员顺序；成功后才写 `family_created` / `family_joined` outbox 并回包。专项 `12/12`，远端桥接总计 `12/12`，不代表真实 PostgreSQL 已连接；真实迁移和故障演练仍未完成。

联盟成员治理在远端模式下走 `atomicFamilyMemberAction`：房主可增删最多 3 名管理员，房主/管理员可踢普通成员，普通成员可离开，房主不可离开，管理员不能踢房主或其他管理员；服务端锁定联盟投影，校验公开 ID 映射、权限、成员关系和预期版本，提交成员投影、请求幂等与 `family_member_changed` outbox。Android 从成员卡进入菜单，只提交联盟 ID、动作和公开 ID，不暴露内部 UID。专项 `7/7`，本地治理专项 `12/12`，不代表真实 PostgreSQL 已连接。

CP/兄弟关系申请、接受、拒绝在远端模式下走 `atomicRelationshipAction`：平台层先按互关、亲密值、拉黑、年龄和 CP 唯一规则生成下一状态，PostgreSQL 锁定全量关系投影摘要，校验当前关系窗口和公开 ID 后提交 `relationship_changed` outbox；Android 每次操作带 requestId，重放不重复改关系。远端桥接专项 `18/18`，PostgreSQL 事务专项 `8/8`，不代表真实 PostgreSQL 已连接。

`start-local.ps1` 默认以 `local` 模式启动，但仍保持 `KM_STRICT_UID=1`：可读 UID 不能首次抢注，
只有服务端签发的 token / deviceToken 能恢复账号。本机模式把身份摘要密钥和后台令牌写入 Git 忽略的
`server/data/.local-identity-pepper`、`server/data/.local-admin-token`，不会写入 APK、快照或日志；
支付、真实短信、微信/QQ 未配置时会明确告警。生产候选必须显式使用
`start-local.ps1 -Mode production`，届时缺配置会阻断启动。`KM_DATA_FILE` 只是权威快照路径，
不是测试开关；测试套件会自行使用临时数据文件和端口。

同一份 `data/store.json` 只允许一个 Node 进程写入。启动时会创建 `data/store.json.lock`，第二个进程会以
`DATA_FILE_LOCKED` 拒绝启动；只有确认锁内 PID 已退出时才会清理残留锁。正式多实例部署必须迁移到具备事务和锁语义的数据库，不能关闭这个保护。

## 启动

本机开发直接执行即可。脚本默认使用 `local` 模式：首次启动生成并复用本机忽略文件中的身份密钥和后台令牌，支付、真实短信、微信/QQ 未配置时只警告，不会伪造成功：

```powershell
cd C:\apkwork\kaimaila\server
.\start-local.ps1
```

不熟悉 PowerShell 的运营同事可以直接双击 `server\start-local.cmd`；它只是启动同一个
`start-local.ps1`，不会绕过上线前检查，也不会把管理员令牌写进代码或 APK。停止服务时关闭该窗口，
服务端会释放 `data\store.json.lock`；不要手动删除 `store.json`。

需要在本机联调手机号登录时，再显式打开控制台验证码；验证码只打印到服务端控制台：

```powershell
.\start-local.ps1 -ConsoleSms
```

生产候选必须显式使用 `production` 模式，并提前由部署系统注入全部密钥；缺少支付、短信或 OAuth 配置会阻断启动：

```powershell
.\start-local.ps1 -Mode production
```

默认监听 `0.0.0.0:3000`，也可以通过 `HOST` 收窄为 `127.0.0.1` 或指定内网接口；权威快照为 `server/data/store.json`，默认每 15 分钟在 `server/data/backups/` 保留最近 7 份轮转副本。服务启动发现主快照损坏时，会按时间倒序读取最近有效 `.bak`，恢复主快照后再继续启动；没有有效备份才会进入空状态并记录错误。健康检查：

启动脚本会先执行上线前检查。也可以单独查看结果：

```powershell
node .\preflight.js --local
node .\preflight.js --production
```

`--production` 返回 `READY` 才能交给运营发布；当前支付按计划留到最后，因此在支付供应商和微信/QQ/短信适配器接入前，生产检查应当保持 `NOT_READY`。
预检与礼物服务共用同一有效经济模式规则：除显式 `KM_TEST_ECONOMY=1` 外，非生产环境使用 `KM_DATA_FILE` 或 `KM_CLOUD=0` 也会启用 10,000 钻测试余额。生产预检会检查这些派生条件；请通过 `start-local.ps1 -Mode production` 设置与服务一致的 `KM_PRODUCTION=1`，避免只用 `--production` 参数检查却仍以本机测试模式启动。

真实 PostgreSQL 演练使用 `node .\postgres_rehearsal.js`。脚本不会自动执行 schema、不会写业务表、不会打印连接串；它会检查核心表/列/唯一约束、PostgreSQL 15+ 主库、事务回滚、幂等唯一约束和双连接事务锁。未配置 `KM_PG_URL`/`DATABASE_URL` 时必须失败，不把 fake pool 当成真实库。`start-local.ps1 -Mode production` 会在 PostgreSQL 模式下自动执行该闸门，演练失败就拒绝启动。

### PostgreSQL 生产候选

当前本机默认仍是 `local_json`。PostgreSQL 适配器只在显式选择 `KM_PERSISTENCE_ADAPTER=postgres` 且安装依赖、执行 `postgres_schema.sql`、通过 `postgres_rehearsal.js`、完成数据迁移和应用级事务演练后使用。当前已接入礼物扣款/收礼分成/免费券领取、戒指购买/绑定/升级/特殊礼物掉落、关系申请/接受/拒绝、婚礼创建/邀请/角色确认/仪式启动、房间点赞/升级、师徒申请/接受/出师、关系拍卖竞价/取消/结算、守护购买、贵族首开、装扮购买、双币兑换、资料更新、活动任务领奖/抽奖、联盟与房间奖励、充值入账与退款冲正的数据库原子流程；其它关系资产仍未接入，生产开关不能打开。至少需要部署环境注入：

```powershell
$env:KM_PERSISTENCE_ADAPTER = 'postgres'
$env:KM_PG_URL = 'postgresql://用户:密码@数据库:5432/kaimaila'
$env:KM_PG_SSL = 'require'
$env:KM_PG_SCHEMA_READY = '1'
# 只有剩余关系资产消费也接入同一事务，并完成真实数据库演练后才能设置
$env:KM_PG_APPLICATION_ATOMIC_FLOWS = '1'
```

缺少任意能力时生产闸门必须保持阻断；不要用 `KM_PG_APPLICATION_ATOMIC_FLOWS=1` 代替真实代码审计和断电/并发演练。适配器边界专项可用 `node .\test_persistence_postgres.js`、`node .\test_recharge_postgres.js`、`node .\test_ring_assets_postgres.js`、`node .\test_auction_postgres.js`、`node .\test_auction_remote_handler.js`、`node .\test_guard_postgres.js`、`node .\test_asset_postgres.js`、`node .\test_exchange_postgres.js`、`node .\test_profile_postgres.js` 与 `node .\test_activity_postgres.js` 在无数据库环境运行；关系拍卖事务专项应看到 `15/15`，远端领取/同意路由 `5/5`，资料事务专项 `12/12`，活动事务专项 `9/9`。这些 fake pool/协议回归不代表真实数据库已连接。

生产还必须配置安全告警通道：`KM_ALERT_WEBHOOK_URL` 必须是 HTTPS，`KM_ALERT_WEBHOOK_SECRET` 至少 32 位。达到阈值的认证失败、支付验签异常、内容安全、异常协议和快照恢复事件会异步发送 HMAC 告警；告警正文只包含事件摘要和不可逆指纹，不包含内部 UID、IP、token 或原始请求。接收端应校验 `x-kaimaila-alert-timestamp` 的时间窗和 `x-kaimaila-alert-signature`，并配置值班通知/升级策略。本机模式不配置也能运行，但只保留本地 JSONL 告警并明确 WARN。

```powershell
$env:KM_ALERT_WEBHOOK_URL = 'https://alerts.example.com/hooks/kaimaila'
$env:KM_ALERT_WEBHOOK_SECRET = '替换成至少 32 位随机密钥'
node .\preflight.js --production
```

```powershell
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/health).Content
```

## 运营后台接口

运营接口只在服务端执行，默认拒绝；生产启动前通过部署环境注入 `KM_ADMIN_TOKEN`，或用
`KM_ADMIN_PRINCIPALS` 配置多角色管理员。令牌不进 APK、不写日志。本机用启动脚本生成的令牌联调后台时，
只在当前 PowerShell 会话读取忽略文件，不要把令牌复制进代码或提交记录：

```powershell
$env:KM_ADMIN_TOKEN = (Get-Content .\data\.local-admin-token -Raw).Trim()
```

```powershell
$env:KM_ADMIN_TOKEN = '请替换成长随机字符串'
Invoke-RestMethod http://127.0.0.1:3000/ops/overview -Headers @{ Authorization = "Bearer $env:KM_ADMIN_TOKEN" }
```

目前已接入：举报查询与处理、实时房间巡检、真人客服领取队列、房间审核员禁麦/请出/冻结房间、房间/活动概览、礼物/头像框/横幅/座驾/戒指等商品目录，审核与灰度发布，活动任务与抽奖，销售归因、退款冻结期和提成账本，钱包流水财务只读对账、礼物订单与资产流水交叉审计，以及审计查询。所有写操作先经过 RBAC，状态变化写入服务端快照和审计事件。客服只读房间，`room_moderator` 或 `content_moderator` 才能执行房间处置；`finance_operator` 只能读取 `/ops/finance/wallet-ledger`，不能直接修改余额。

钱包审计迁移边界：首个带礼物资产账本的版本为 `2026-12-09 09:26:15 +08:00`。此前创建且缺少扣款流水的订单会标记为 `legacy_gift_order_unverifiable`，作为待财务人工核对的警告保留；这不代表订单已对平，也不会自动补账。账本启用后缺少扣款流水、或订单时间戳缺失的记录继续触发严重告警。核账前不得删除旧订单、伪造开户余额或手工改钱包快照。

财务审计的 `ok` 表示没有已确认的严重账本错误，`coverageComplete` 才表示历史基线和订单流水覆盖完整。开发模式新钱包默认体验余额不能被当成旧账户的开户凭证；后台审计覆盖不完整时会记为“警告”，不会显示“审计成功”。

事件 outbox 只读审计入口为 `GET /ops/audit/event-outbox?status=uncertain&limit=100`，运营工作台“审计”页已提供同一视图；仅授予 `auditor`/审计权限，返回事件摘要、状态和次数，不返回原始 payload、内部 UID 或客户端订单号。`uncertain` 事件必须结合订单审计人工处理，后台没有自动重放按钮。

统一安全案件入口为运营工作台的“安全案件”页，也可直接调用 `GET /ops/cases`。它会把举报、客服工单和安全告警按来源引用同步成一个服务端案件，工作人员按角色和组织范围领取；领取后进入处理中，必要时升级为紧急处置，解决/关闭必须填写解决码，所有状态变更写入事件链和审计。案件按优先级计算 SLA：紧急 15 分钟、高 1 小时、普通 4 小时、低 24 小时；后台展示正常、将到期和已逾期状态，总览提供开放/逾期统计。案件还支持 append-only 的 `evidence / action / appeal / review` 关联，关联只接受受控记录 ID、状态、动作码和短摘要，重复提交幂等；`BLOCK/MUTE/REMOVE_CONTENT` 等动作仍需内容处置权限，不能靠案件关联绕过原有审核服务。案件不复制动态正文、私聊、语音或支付凭证；客服/房管看不到不属于自己的已领取案件，也不能直接领取安全告警，内容审核员/审计角色按权限处理。接口为 `GET /ops/cases/links`、`POST /ops/cases/link`，以及原有的领取/更新接口；正式部署前仍应接入真实证据服务、用户申诉入口、复核人和升级值班策略。

用户申诉入口已接入 Android“联系客服 → 申诉复核”：仅已登录账号可提交 `appeal_create`，服务端按目标类型/受控 ID 校验，按账号维度在服务端快照中执行 60 秒限流，同一用户对同一目标存在开放申诉时幂等返回；申诉只能从 `OPEN/IN_REVIEW` 单向进入 `APPROVED/REJECTED`，结案后不能重复领取或裁决。创建和最终复核结果通过通知中心回传用户，通知只含目标摘要和状态，不含内部 UID、申诉原文或复核备注。申诉会进入 `platform.ops.appeals`，并由案件同步进入统一案件队列。后台接口为 `GET /ops/appeals`、`POST /ops/appeals/claim`、`POST /ops/appeals/review`；客服可领取，内容审核员可接管并裁决。完整证据裁决、复核升级和法律合规仍需后续接入。

案件证据登记使用 `POST /ops/cases/evidence`：内容审核员或超级管理员必须提供受控 `refType/refId`、64 位 SHA-256 `evidenceDigest`、内容类型；服务端补齐采集时间和默认 90 天留存期，也支持 `legalHold=true`。同一案件/来源的普通引用可以被正式清单一次性封存升级，摘要不一致会拒绝覆盖；客服没有 `case.evidence.write`。此接口只登记证据清单，不接收原文、附件 URL、token、联系方式或支付凭证，原始证据存储和访问控制仍需后续接入。

案件 SLA 会在总览、案件列表和统计读取路径上由服务端扫描；未关闭案件首次逾期会追加 `sla_breached` 事件并触发 `case_sla_breached` 安全告警，复用 `KM_ALERT_WEBHOOK_URL/KM_ALERT_WEBHOOK_SECRET` 的签名异步投递。告警不会替工作人员自动解决案件，重复读取不会重复触发；正式部署仍需把 webhook 接到值班系统并配置二级升级。

账号隐私已接入独立闭环：用户在 Android 账号页提交注销申请后进入 7 天冷静期，冷静期内可以撤回；后台 `privacy_operator` 负责审核，冷静期结束后才允许执行匿名化。执行会撤销登录会话、清除个人资料和第三方绑定，钱包、订单和审计流水不删除，只保留不可识别的合规账务链。客服拥有隐私请求只读权限，不能直接执行。

手机号登录已接入服务端验证码状态机：客户端只提交手机号、一次性 deliveryId 和验证码，服务端负责发送、冷却、过期、错误次数锁定、一次性消费和会话签发；快照只保存手机号摘要和验证码摘要。生产环境必须实现 `sendCode` 短信适配器并设置合规供应商配置，未配置时会明确返回 `sms_not_configured`，不会伪造登录成功。本机隔离调试可显式设置 `KM_SMS_MODE=console`、`KM_SMS_DEV_MODE=1`、`KM_PRODUCTION=0`，验证码只打印在服务端控制台，不会回包给 App：

```powershell
$env:KM_PRODUCTION = '0'
$env:KM_SMS_MODE = 'console'
$env:KM_SMS_DEV_MODE = '1'
```

微信/QQ 登录已经接入服务端授权适配边界：Android 只打开服务端返回的授权地址，回传一次性 `code + state`；App 不接收或保存 `app_secret`、`access_token`、`openid/unionid`。服务端只在内存短暂交换供应商身份，再通过本地身份账本签发自己的会话，state 只允许使用一次且 5 分钟过期。没有 AppID、密钥或回调地址时，入口明确返回 `provider_not_configured`，不会伪造登录成功。配置示例见 `.env.example`。

本机隔离开发默认使用 `kaimaila://oauth/callback`，Android 在登录页内拦截这个回调，不新增可被其他应用唤起的导出 Activity。正式部署必须把微信和 QQ 的回调改为已在供应商后台登记的 HTTPS 地址（或经过验证的 Android App Link/官方移动 SDK 回调），并通过 `preflight.js --production`；生产模式会阻断自定义 scheme。正式环境还要把 OAuth 供应商隐私政策、授权范围、注销/解绑和未成年人规则纳入审核，不能只填密钥就上线。

服务端 OAuth 适配器的本地回归：

```powershell
node .\test_provider_adapter.js
```

后台入口：`http://127.0.0.1:3000/ops.html`。用户中心入口：`http://127.0.0.1:3000/user-lookup.html`。
用户中心只返回最小安全摘要；客服查询必须同时提供自己可见的工单号，内容审核员/房间审核员按组织范围查询。冻结房间后，服务端会拒绝聊天、语音信令、上麦和游戏推进；离房和工作人员查看仍然可用。后台不会读取或落盘私聊原文、私密语音内容。

用户级举报处置在本机单实例模式已接入：警告写入用户通知；文字禁言由服务端统一拦截聊天、私信、动态、评论、家族聊天和狼人杀文字发言入口；临时账号冻结会拒绝普通业务消息，并保留申诉、客服、通知和账号注销请求通道。禁言/冻结时长限制为 1 分钟至 7 天；冻结要求第二名工作人员审批。处置状态和关联举报号写入本机服务端快照，重复执行同一举报动作幂等。后台显示实际期限。该能力当前不在远端 PostgreSQL 模式启用，避免在没有数据库原子事务时出现“已处罚但举报/审计状态未提交”的分裂状态；远端模式需先实现同事务持久化再开放。文字禁言不会切断已建立的点对点语音媒体连接，临时冻结也不能保证阻止未登录游客通过更换身份规避，正式上线前需接入强身份认证、服务端音频转发/断流能力和分布式原子处罚事务。

财务对账入口在运营工作台的“财务对账”页，也可直接调用 `GET /ops/finance/wallet-ledger?publicId=开麦号&limit=100`。返回的是服务端钱包流水的最小公开投影：开麦号、对手方开麦号、桶、增减、业务类型和必要商品摘要；不会返回内部 UID、客户端幂等键、支付签名或会话信息。余额修改只能通过真实业务状态机，网页没有改余额接口。

数据库迁移预检是只读操作：`node .\ledger_migration_check.js`。它读取当前本机快照，检查分录版本、余额、重复业务引用、孤立流水和损坏记录；`server\ledger_export.js` 输出数据库无关的账户/分录/充值订单/送礼订单契约。`--strict` 会额外要求每个有历史流水的钱包都提供人工确认的开户基线；可通过不提交到仓库的 JSON 映射传入：`node .\ledger_migration_check.js --strict --approved-opening C:\secure\kaimaila-opening.json`，格式为 `{ "内部UID": 10000 }` 或 `[ { "ownerUid": "内部UID", "available": 10000 } ]`。出现 `wallet_without_ledger` 或 `opening_balance_unverified` 不会自动改余额；正式迁移前必须先完成开户分录和人工对账。

本机可直接打开运营工作台：`http://127.0.0.1:3000/ops.html`。页面只保存本次浏览器会话里的管理员令牌，接口仍会在服务端做角色和范围校验；公网部署前应放在 HTTPS、VPN 或公司内网之后。管理员令牌错误尝试由 HTTP 接入层按来源限速，超过阈值返回 429；公网仍应叠加统一身份、IP/VPN 白名单和告警值班。

## 外部媒体白名单

### TURN 短时凭证

WebRTC 只把媒体连接所需的临时 TURN 凭证发给客户端；正式环境应配置 coturn 的 shared secret，
不要把长期 `TURN_USER` / `TURN_CRED` 放在公网进程环境里：

```powershell
$env:TURN_URL = 'turn:voice.example.com:3478?transport=udp'
$env:TURN_SHARED_SECRET = '替换成仅服务端与 coturn 共享的随机密钥'
$env:TURN_TTL_SECONDS = '600'
```

服务端按会话和过期时间计算账号，默认 10 分钟失效；客户端仍只负责建立媒体连接，
关系、资产、礼物和游戏状态继续以本机服务端为准。`TURN_USER` / `TURN_CRED` 仅保留本机兼容兜底，
正式公网部署前必须切换到 shared secret。

街机自定义网址和观影房只接受 HTTPS，且域名必须命中 `KM_MEDIA_ALLOWLIST`；内置街机仍使用 APK 本地资源。未配置白名单时，用户只能使用内置游戏，避免任意网页脚本、追踪器或未审核视频进入 App。多个域名用逗号分隔，例如：

```powershell
$env:KM_MEDIA_ALLOWLIST = 'cdn.example.com,media.example.com'
```

安全告警可由管理员读取：

```powershell
Invoke-RestMethod http://127.0.0.1:3000/ops/security/alerts -Headers @{ Authorization = "Bearer $env:KM_ADMIN_TOKEN" }
```

认证失败、支付签名异常、重复举报、超大协议包等事件会在服务端按时间窗口聚合；告警不会下发给普通客户端。

内容安全第一道闸门

公屏、狼人杀公开发言/密语、私信、朋友圈动态/评论、个人签名、房间公告和房间名称均先经过服务端 `content_policy.js`。明显涉黄、未成年人性内容、诈骗博彩和暴力威胁直接拦截；政治敏感、自伤风险、辱骂骚扰暂不发送并创建人工审核记录。安全日志和审核记录只保存分类、长度、频道、房间/目标及摘要，不保存原文。

本机可按业务需要追加规则（多个词用逗号分隔）：

```powershell
$env:KM_CONTENT_BLOCKLIST = '自定义拦截词1,自定义拦截词2'
$env:KM_CONTENT_REVIEWLIST = '自定义审核词1,自定义审核词2'
```

这是确定性第一道防线，不等于完整 AI 审核或法律合规。客服/内容审核员仍需在后台处理队列、申诉、未成年人保护和紧急风险事件；正式公网部署前应接入合规的人工审核与告警值班。

## 手机连接

USB 调试时先确认：

```powershell
adb devices
adb reverse tcp:3000 tcp:3000
```

应用默认使用 `ws://127.0.0.1:3000`。同一 Wi‑Fi 下，在应用“我的 → 设置”中把服务端改成电脑局域网地址，例如 `ws://192.168.1.10:3000`，并允许 Windows 防火墙放行 TCP 3000。

真机点击前必须先确认前台包名为 `com.kaimaila.app`，坐标只使用 `uiautomator dump` 的 bounds。

## 安全事件

认证失败、重复在线、支付签名失败、订单异常等事件写入：

```powershell
Get-Content .\data\security-events.jsonl -Wait
```

达到阈值的安全告警写入 `data/security-alerts.jsonl`，待投状态与重试时间通过 fsync + 原子替换保存在 `data/security-alerts.delivery.json`。外部 webhook 使用稳定告警 ID，异步重试间隔从 1 秒逐步增长到最多 15 分钟；服务重启后会恢复显式待投任务，后台 `/ops/security/alerts` 显示“已送达 / 重试中 / 仅本机留存 / 通道配置错误”和尝试次数。接收端应按告警 ID 幂等去重；HTTP 仅允许 loopback 测试地址，外部地址必须 HTTPS。历史上没有投递状态的告警标记“历史状态未知”，不会冒险重复补投。快照自动恢复和恢复失败分别记录 `snapshot_recovered` / `snapshot_recovery_failed`，便于值班人员发现数据层异常。安全日志与告警会限流和轮转，不记录密码、会话 token、支付签名或原始请求体。购买正式服务器后，应把这些记录接入日志采集、值班告警和备份系统。

## 支付边界

未设置 `KM_PAYMENT_SECRET` 时，充值不会伪造成功，只能查看商品目录并创建不了可支付订单。真实支付接入时由部署平台注入密钥，服务端验签、幂等入账和退款状态机是唯一记账来源；不要把密钥写进 APK 或提交到仓库。

## 礼物分成

当前非支付测试经济规则已经闭环：送礼人扣礼物目录全额，收礼人必须是同房间成员，获得礼物总价值 50%（向下取整）的永久钻石；收入累计在 `giftIncomeDiamonds`，钱包和订单均由服务端持久化。重复 `clientOrderId` 不会重复扣款或重复发放分成。正式上线前还要把收入、退款、冻结期和提现接入正式财务账本。

本机 JSON 模式保留完整钱包流水、礼物订单历史和安全案件时间线，不按固定条数静默截断；避免审计证据丢失、旧请求重新扣款或未结案件从队列消失。后台案件列表使用稳定游标分页：默认 100 条、单页最多 200 条，响应包含 `total/hasMore/nextCursor`；工作台提供“加载更多”。快照会随业务增长；此模式适合单机开发和小规模验证，上云前仍需制定冷热归档策略并迁移到 PostgreSQL 等事务数据库。

## 首次资料与年龄分层

首次连接收到 `hello_ok.profile.profileComplete=false` 时，客户端必须完成昵称、性别和出生日期；生日只保存在服务端资料，不广播给其他用户。服务端按中国标准时间计算年龄：未满 18 岁返回 `youthMode=true`，客户端只展示分层提示，不能自行改写结果。

年龄分层还会在服务端业务入口再次计算：青少年可以浏览、聊天和进入公开房，但不能送礼/收礼、购买或绑定关系资产、建立 CP/兄弟关系或参与关系拍卖。客户端伪造 `youthMode`、`isAdult` 或绕过页面直接发协议都不能解除限制；这些拒绝会写入安全事件。普通成人之间的聊天、礼物和关系操作不受这条策略误伤。

首登资料属于创建，不占用当天的修改次数。完成首登后，昵称和头像各自每天最多修改一次；性别首次选择后允许免费修改一次，第二次及以后每次修改扣 1000 钻石，扣款复用服务端钱包账本。生日可以随时更新，但每次仍由服务端校验真实日期和年龄范围。所有规则同时覆盖 `profile_update`、旧版 `profile_set` 和 `avatar_set`，避免旧客户端路径绕过限制。远端 PostgreSQL 模式下三条路径都必须携带 `clientOrderId`，由 `atomicProfileUpdate` 串行化资料字段、性别费用、钱包、流水和 outbox；Android 只提交请求意图，不在本地计算性别收费或写入余额。

## 迁移到正式服务器

迁移前备份 `data/store.json` 和安全日志；使用反向代理 TLS，客户端改为 `wss://`，配置防火墙、自动备份、日志轮转、告警和数据删除流程。当前本机脚本不负责公网部署。


### 举报后台的数据边界与实际处置

举报列表、领取和复核接口只返回公开开麦号、受控房间/动态编号、原因类别、风险和处理状态；不返回内部用户 UID、原始上下文、请求令牌或工作人员备注。客服和审核员必须先领取再处理；升级案件允许具备内容审核权限的人员接手。动态下架/恢复、房间冻结和本机模式的用户警告/文字禁言/临时账号冻结会调用真实服务端处置器；用户冻结必须双人审批。历史快照中没有执行时间的旧用户动作标为“未执行、待复核”。结论与动作组合由服务端校验，处理说明至少 4 字。启用双人审批时，第一次提交只创建审批请求；批准后须重新提交同一举报处置，才能消费审批并执行。远端 PostgreSQL 模式暂不开放用户处罚，直到处罚、举报和审计记录能在一个原子事务中提交。
