# 内置街机资源来源审计

## 当前结论

`app/app/src/main/assets/games/` 中的 HTML 是随 APK 打包的本地小游戏，当前不依赖运行时外部网址、ROM 或第三方 CDN。逐文件检查后，当前实现按“工程内自研/重写候选”管理；没有把它们伪装成第三方已授权，具体指纹和边界见 `app/licenses/MOBILE-GAME-INTERNAL-SOURCE-NOTICE.txt`。

可复核命令：`python app/verify_game_asset_hashes.py`。任何小游戏文件变更后，该命令会失败，必须同步更新来源审计和人工复核记录。

公开发布前只能走下面两条路径之一：

1. 由项目负责人确认这些文件是开麦啦自有原创，并补充作者与创作日期；或
2. 用已确认许可证的自研/开源实现替换，并在 `app/licenses/` 写明仓库、版本、许可证和修改记录。

在完成确认前，服务端仍允许内置游戏用于本机验收，但不应把当前 APK 当作已完成商业发行的素材包。

## 文件清单

| 文件 | 运行方式 | 外链 | 发布状态 |
|---|---|---:|---|
| `2048.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |
| `brick.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |
| `drawguess.html` | APK 本地 WebView + 服务端画板协议 | 内部自研/重写候选 | 发布前人工复核 |
| `flappy.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |
| `memory.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |
| `snake.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |
| `tetris.html` | APK 本地 WebView | 内部自研/重写候选 | 发布前人工复核 |

## 运行时边界

- 外部街机网址默认拒绝，只有服务端 `KM_MEDIA_ALLOWLIST` 显式允许的 HTTPS 域名才能使用。
- 观影房同样经过服务端 HTTPS 域名白名单；普通客户端不能绕过服务端向 WebView 注入网址。
- 资源来源审计与服务端安全策略是两件事：白名单不能替代版权许可，内置资源也不能因为是本地文件就自动合法。

## 狼人杀身份插画（2026-12-11）

| 身份 | APK 资源 |
|---|---|
| 狼人 | `ww_role_werewolf.jpg` |
| 村民 | `ww_role_villager.jpg` |
| 预言家 | `ww_role_seer.jpg` |
| 女巫 | `ww_role_witch.jpg` |
| 猎人 | `ww_role_hunter.jpg` |
| 守卫 | `ww_role_guard.jpg` |

素材由项目负责人提供，原始图为 1024×1024 JPEG；APK 内使用保持构图的 640×640、JPEG 82% 质量副本，单张约 78–90 KB；六张合计 493,511 字节（约 494 KB），较上一版 768×768 素材减少约 31%。角色卡文字由服务端规则数据提供，插画不包含文字或按钮。商业发布前由负责人确认素材权属与授权范围。
