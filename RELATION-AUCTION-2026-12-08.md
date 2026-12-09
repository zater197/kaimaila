# 关系拍卖闭环（2026-12-08）

## 定位

关系拍卖是关系生态的入口活动，不是直接出售关系。竞得者获得关系邀请凭证，最终是否建立 CP/兄弟等关系，仍由服务端关系规则和目标用户明确同意决定。

## 服务端权威边界

- 公开请求只使用 `auctionId`、金额和 `clientOrderId`；内部 UID、冻结桶和审计字段不下发客户端。
- 起拍价、加价幅度、关系类型、目标开麦号、开始/结束时间由后台草稿发布流程控制。
- 最高出价先冻结钱包；限时钻和永久钻分别记录冻结数量。
- 新竞买人超过当前最高价后，旧最高价按原钻石桶退回；同一人加价先释放旧冻结，再冻结新金额，失败则恢复旧冻结。
- `clientOrderId` 幂等，网络重试不会重复冻结。
- 到期自动结算；取消拍卖退还当前最高价冻结；结算后的最高价不再退款。
- CP/兄弟拍卖结算后只进入 `PENDING_TARGET_CONSENT`，不强制改写双方关系。

## 协议和运营入口

Android：`auction_list`、`auction_get`、`auction_bid`、`auction_claim`、`auction_offer_respond`。

运营后台：`GET /ops/auctions`、`POST /ops/auctions`、`POST /ops/auctions/{id}/publish`、`POST /ops/auctions/{id}/cancel`、`POST /ops/auctions/{id}/settle`。

关系运营拥有创建/发布权限；财务拥有结算权限；超级管理员具备全局权限。所有后台操作进入审计日志，并按租户/组织隔离。

## 当前验证

`server/test_relation_auction.js`：10/10；全量自动化 752/752；源码质量门禁 119/119。Android Debug/Release 均编译通过。由于当前没有稳定 adb 设备，真机安装、页面截图和弱网竞价仍未宣称完成。
