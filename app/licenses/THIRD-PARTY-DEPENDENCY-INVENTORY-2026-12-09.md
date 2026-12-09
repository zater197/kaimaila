# Android 直接依赖与商业发布审计清单（2026-12-09）

这不是“看到开源就默认可商用”的名单，而是当前 `app/app/build.gradle` 的直接依赖登记。正式发布前必须固定版本、生成完整 Gradle 依赖树、保留上游 LICENSE/NOTICE，并让法务确认商用范围。

| 依赖 | 当前版本/来源 | 许可证或授权状态 | APK/业务边界 | 发布结论 |
|---|---|---|---|---|
| `libs/ZegoExpressEngine.aar` | 本地 AAR，来自官方 demo 提取 | **非开源 SDK；需 ZEGO 商业授权、SDK 使用条款和音频服务配置** | 只负责媒体能力；身份、房间权限、关系、礼物和账务不能交给 SDK | **当前仅本机/联调；正式发布前必须补合同和凭证管理** |
| `io.getstream:stream-webrtc-android` | `1.1.3` | 上游仓库标注 Apache-2.0；底层 WebRTC 及第三方组件仍需按上游 NOTICE 归档 | 当前用于 WebRTC 音频能力，不允许把 SDK 的连接身份当作业务身份 | 可保留；发布前冻结版本并补齐 NOTICE |
| `com.squareup.okhttp3:okhttp` | `4.12.0` | Apache-2.0；传递依赖 Okio 也要保留对应 NOTICE | 仅用于 WebSocket/HTTP 传输；不存放支付密钥和后台令牌 | 可保留 |
| `androidx.appcompat:appcompat` | `1.6.1` | Apache-2.0 | Android UI 基础组件，不承载业务权限 | 可保留 |
| `androidx.constraintlayout:constraintlayout` | `2.1.4` | Apache-2.0 | 轻量布局，不把服务端状态写入 View 本地判定 | 可保留 |

## 必须补齐的交付动作

1. 用 `gradlew :app:dependencies` 和 Release APK Analyzer 固定直接/传递依赖版本与体积；不能只凭 `build.gradle` 推断最终包。
2. 从每个上游版本仓库保存 LICENSE、NOTICE、版权声明和修改记录；Apache-2.0 依赖的 NOTICE 不能因为“没有改源码”而省略。
3. 对 ZEGO AAR 保存供应商合同编号、授权范围、区域/并发限制、数据处理条款和版本对应关系；没有这些材料，Release 只能视为内部测试包。
4. 每次升级媒体 SDK 都要跑语音权限、断线重连、后台切换、耳机/扬声器、弱网和 ABI 体积回归；不能只跑 Java 单元测试。
5. 礼物动效、头像框、座驾、音乐、表情包和游戏 HTML 不因依赖许可证而自动获得版权许可，继续遵守 `GAME-ASSET-PROVENANCE-2026-12-08.md`。

## 当前瘦身结论

当前没有为了图表、动画、图片缓存或小游戏引擎额外引入 Lottie、Glide、MPAndroidChart、Colyseus 或 libGDX。先使用已有 Canvas、WebView、AndroidX 和服务端协议，等真实场景证明需要再按 `OPEN-SOURCE-ADOPTION-MATRIX-2026-12-09.md` 做隔离 PoC；这样可避免普通用户 APK 被无关 native 库和资源拖大。

本次依赖树核对确认直接媒体/网络依赖为 ZEGO AAR、Stream WebRTC 1.1.3、OkHttp 4.12.0（传递 Okio 3.6.0）、AppCompat 1.6.1 和 ConstraintLayout 2.1.4。现有 Debug 分 ABI 包体约为：`arm64-v8a 37.8 MiB`、`armeabi-v7a 29.6 MiB`、`x86_64 42.5 MiB`、`x86 40.3 MiB`；普通发布不生成 universal APK，避免重复携带四套 native 库。

