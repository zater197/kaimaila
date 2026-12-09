# PostgreSQL 生产持久化契约（2026-12-09）

本轮没有把 PostgreSQL 假装成已接入，而是先把生产目标和启动闸门固定下来：

- `server/persistence_contract.js` 要求生产适配器具备事务、同事务 outbox、账户锁、唯一幂等、应用级原子流程，以及钱包/订单/流水/全状态投影的方法集。
- `server/deployment_guard.js` 现在不接受只声明 `available=true` 的空壳适配器；缺任一能力就 fail-closed。
- `server/postgres_schema.sql` 是目标表结构，覆盖账号/公开身份、受保护生日、钱包、事务/分录、充值订单、礼物订单、outbox 和请求幂等。
- `server/persistence_postgres.js` 已提供可注入 pool 的 PostgreSQL 边界：远端全状态投影、规范化钱包/流水/充值订单/礼物订单、付费/免费礼物、戒指购买/绑定/升级/特殊礼物掉落、关系拍卖资金、守护关系资金、贵族首开、装扮购买、双币兑换和充值退款的应用级原子事务、数据库 outbox 消费和缺配置 fail-closed；`test_persistence_postgres.js`、`test_recharge_postgres.js`、`test_ring_assets_postgres.js`、`test_auction_postgres.js`、`test_guard_postgres.js`、`test_asset_postgres.js` 与 `test_exchange_postgres.js` 使用 fake pool 回归，不宣称已连接真实数据库。
- 生产环境还必须显式设置 `KM_PG_SCHEMA_READY=1` 与 `KM_PG_APPLICATION_ATOMIC_FLOWS=1`；后者代表应用业务已经把扣款、订单、流水、余额投影和 outbox 接入同一事务，不能只靠环境变量“打勾”。
- 本机 `local_json` 仍只用于开发与局域网验收；不会因为新增 schema 就自动切换生产，也不会自动把当前快照余额当开户分录。

## 事务边界

买钻、送礼、退款和关系资产消费必须在同一数据库事务中完成：锁定账户或权威投影（固定锁顺序）→校验幂等键→写业务订单/关系变更→写不可变分录→更新余额/投影→写 outbox→提交。当前已把礼物、免费券领取、戒指购买/绑定/升级、特殊礼物掉落、关系拍卖竞价/取消/结算、守护购买、充值入账和退款冲正接入这一边界；其它关系资产消费仍未打开生产原子流程开关。提交后由消费器按 `event_ref` 幂等推进等级、榜单、关系亲密度和活动任务。

## 迁移顺序

1. 先执行 `ledger_migration_check.js --strict`，提供不入库、不进 Git 的人工开户基线审批文件。
2. 导入用户和公开身份，再导入事务/分录，最后导入充值订单、礼物订单和可重建的投影。
3. 每个账户用开户分录 + 历史分录回放，与快照余额逐项比对；有差异就停止，不自动改余额。
4. 做双实例并发、重复回调、断电恢复、outbox 不确定状态和退款余额不足演练，并完成特殊礼物掉落及其它剩余关系资产消费的真实数据库故障演练后，才允许打开 `KM_PERSISTENCE_ADAPTER=postgres` 与原子流程开关。

## 隐私与客户端边界

生产库不保存客户端可直接读取的生日明文；客户端只收到年龄分层结果和受控能力。内部用户 ID、供应商订单号、支付回调摘要、钱包分录和风控原因不进入公开投影。Android 不携带数据库凭证、支付密钥或开奖/收益计算。

