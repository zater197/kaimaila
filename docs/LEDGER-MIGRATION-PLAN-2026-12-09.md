# 钱包账本数据库迁移方案（2026-12-09）

## 目标

当前 `server/data/store.json` 继续作为本机/局域网阶段的权威快照；生产环境不把 JSON 文件直接当作收款账本。迁移目标是数据库事务 + 不可变分录 + 唯一幂等键 + 可回放对账，Android 不参与余额核算、充值成功判断、奖励发放或抽奖概率。

本轮已落地数据库无关迁移契约：`server/ledger_export.js`。它只读当前快照，输出账户、分录、充值订单和送礼订单，并在写入目标库前校验版本、币种、余额、分录 ID 和业务引用。

本轮补充了 `server/ledger_transaction.js`：导出中的 `transactions` 将同一业务引用的分录稳定归并，并为每笔事务生成确定性的 `txId/idempotencyKey`，校验事务与分录是一对多且不重叠。它只是迁移契约，不是生产数据库事务；目标库仍必须在锁定账户的 SQL 事务中真正提交。

本轮再补充 `server/ledger_migration_plan.js`：把经过 `ledger_export.validateExport` 的快照转换为有固定顺序的账户/事务/分录/订单导入计划，并把快照当前余额只保留为 `expectedSnapshotBalance` 审计字段，不生成“直接写余额”的导入步骤。开户基线仍单独列出，只有人工批准后才能转成目标库开户分录。专项 `6/6`；它仍不连接数据库、不执行迁移。

钱包审计还会把现存礼物订单和钱包流水交叉核对，发现“订单已落但扣款/券消耗/收礼分成流水缺失”时只读报警，不自动修账，避免审计模块制造新的资产变化。

本机事件后置飞轮使用 `server/event_outbox.js`：事件先入本机 outbox，成功标记 `done`，监听器失败进入 `retry`；如果进程在 `processing` 中退出，重启会标记 `uncertain` 并触发安全告警，后台不能把不确定事件自动重复执行。这样优先避免重复发放，人工/恢复任务再结合礼物订单审计处理；生产数据库仍应使用同事务 outbox 与消费幂等表。

## 目标表（SQL 中立）

| 表 | 必要字段 | 约束 |
|---|---|---|
| `wallet_accounts` | `account_id, owner_uid, bucket, currency, balance, expire_at, version` | `(owner_uid, bucket, currency)` 唯一；`balance >= 0`；乐观锁 `version` |
| `wallet_transactions` | `tx_id, idempotency_key, kind, status, source, created_at` | `idempotency_key` 唯一；状态只能前进或进入冲正 |
| `wallet_entries` | `entry_id, tx_id, account_id, delta, reference, metadata, occurred_at` | `entry_id` 唯一；`delta != 0`；同一业务引用不可重复 |
| `recharge_orders` | `order_id, uid, provider, provider_event_id, price_fen, diamonds, status` | `(provider, provider_event_id)` 唯一；支付回调是唯一入账来源 |
| `gift_orders` | `order_id, from_uid, to_uid, gift_id, cost, income, status` | `order_id` 唯一；扣款、收礼、平台收入同一事务 |
| `audit_events` | `event_id, actor, action, target, metadata, created_at` | 只追加；禁止原始 token、签名、内部敏感资料 |

## 事务边界

1. 充值回调：验签 → 锁定订单 → 校验金额/商品/渠道事件 → 写入充值订单状态 → 钱包入账分录 → 提交；重复回调只返回原结果。
2. 送礼：锁定发送方钱包 → 校验房间目标/年龄/余额 → 扣款 → 收礼 50% → 平台剩余收入 → 礼物订单 → 提交；广播只发生在事务提交后。
3. 任务奖励：服务端生成唯一 `claim_id` → 写奖励事务与限时钻分录 → 提交；客户端 requestId 只能作为重试幂等键，不能决定金额。
4. 退款/冲正：不删除原分录，只新增反向分录并关联原 `tx_id`；已消费钻石、礼物收益和提成要按规则冻结/追缴。

## 迁移步骤

1. 停止写入或进入只读维护窗口，复制 `store.json` 和备份目录，计算 SHA-256。
2. `node server/ledger_migration_check.js` 生成结构预检摘要；出现重复引用、孤立流水或损坏分录时停止迁移。再准备不入库、不提交仓库的人工审批基线文件，执行 `node server/ledger_migration_check.js --strict --approved-opening <file>`；没有审批基线时严格模式必须失败，不能把从快照倒推的数值当作开户事实。
3. 导出 `ledger_export.exportLedger(store)`，先导入账户和订单，再按 `transactions` 的事务顺序和 `occurredAt/createdAt` 导入分录；任何事务关联缺失或幂等键冲突都必须停止迁移。
4. 在目标数据库事务中用经过审批的开户分录回放每个账户余额，与快照 `diamonds + expirable` 逐账户比对；差异必须为 0。`server/ledger_replay.js` 只证明回放关系，不替代财务审批。
5. 以只读影子模式运行至少一个完整结算周期，比较充值、送礼、任务、关系拍卖、退款和提成的事件数/金额/幂等命中数。
6. 通过人工审批后切换写入，保留 JSON 快照为只读回滚证据；禁止双写时让客户端选择数据源。

## 当前未宣称完成

本方案不是生产数据库，也没有伪造支付渠道、短信、提现或多实例部署。正式上线前仍需选定数据库、连接池/事务驱动、备份恢复演练、密钥管理、TLS、支付供应商和财务对账值班流程。
