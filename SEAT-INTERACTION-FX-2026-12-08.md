# 麦位情绪与礼物特效

## 麦位情绪

- 客户端发送 `seat_emotion {id}`，不发送任意 emoji 或文本。
- 服务端只接受 `server/seat_emotion.js` 白名单，并校验发送者当前确实坐在麦位上。
- 服务端广播 `seat_emotion {seat, uid, id, emoji, color, at, until}`；客户端按 `seat + uid` 绑定到头像上方气泡。
- 情绪只在内存保留约 3.2 秒，换座、下座、离房会清除；每人 1.2 秒间隔、每分钟最多 30 次。
- 狼人杀页和普通语音房共用同一协议，旁观者不能通过客户端伪造座位情绪。

## 礼物特效

- 礼物扣款、收礼 50% 钻石、礼物价格和效果档位均由服务端 `gift.js` 决定。
- `float`：连击栏 + 少量上浮图标，不遮挡游戏画面。
- `banner`：连击栏 + 顶部飘屏。
- `fullscreen`：全屏礼物层 + 服务端指定的 Canvas 粒子风格（heart/star/rocket/galaxy 等）。
- 客户端保留队列上限和粒子数量上限，避免大房间礼物风暴造成掉帧；客户端不改变价格或收益。

## 开源方案取舍

项目原有 `GiftSurfaceView-MIT-LICENSE.txt`、`RewardLayout-Apache-2.0-LICENSE.txt`、`VAP-MIT-NOTICE.txt` 已保留。现阶段没有把 VAP/Lottie SDK 和大批动画资源塞进首包，而是沿用项目内的 Canvas 渲染器：体积更小、无远程资源依赖、效果类型仍由服务端可控。后续确实需要视频级透明特效时，再按礼物 SKU 单独接入 VAP，不影响基础房间交互。
