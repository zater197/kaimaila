# Debug network probes

The app's network probe screen exists only in the Android `debug` variant. Open **我的 → 设置 → 网络联调探针**, then enable it explicitly. The probe tags ordinary business requests with a short random correlation id and shows separate stages:

1. Android accepted the frame into the local WebSocket send queue.
2. The server parsed the frame and returned a receipt.
3. Room chat and online direct messages report the server handling result and socket fanout.
4. A receiving **debug app with probes enabled** reports after the message has been dispatched to its registered page listeners.

The server-side probe is off by default. Start the local service with `KM_NET_PROBES=1` in its environment to enable it. For example, from PowerShell in `server/`:

```powershell
$env:KM_NET_PROBES = '1'
npm start
```

Use **往返检测** for a server round-trip independent of chat. To verify app-level delivery, both devices must run the debug APK and enable the probe. A server fanout count alone means the server wrote to the recipient WebSocket; it does not prove that the remote app rendered the message. If the recipient runs a release APK or has probes off, the screen correctly reports zero peer probe clients.

Probe records are held in memory on the client, capped at 240 entries, and do not include message bodies, account ids, names, avatars, or tokens. The server stores only short-lived in-memory delivery correlations (up to 500, expiring after two minutes). No probe data is written to the product database. Turn the probe off after diagnosis.

The `release` source set supplies a no-op implementation; the debug Activity is declared only in the debug manifest. Release builds therefore contain neither the probe screen nor active probe instrumentation.

## 后续体验诊断范围

当前实现仅证明 WebSocket 的本机入队、服务端接收/处理、服务端扇出、调试接收端监听器分发和往返耗时。它不测实际 RTC 音质、页面是否视觉清晰、动效是否自然、音效是否悦耳，也不代表真实设备间的语音验收。

后续按项目目标逐步增加：

- RTC SDK 可用的连接统计与断线恢复阶段（如 RTT、jitter、packet loss、音频收发量和音频路由）；不保存原始音频，不以本地电平代替远端听感。
- 用户操作至本地反馈、服务端确认、接收页面处理、下一帧绘制的阶段耗时；区分网络延迟和界面掉帧。
- 语音光圈、关系连线、游戏反馈及音效事件的触发/完成状态；探针只帮助找出未触发、迟到或掉帧，视觉和听感仍需人工验收。

这些数据继续采用 Debug 显式开启、短期内存关联和最少必要字段；任何生产观测都需另行定义权限、留存期和用户隐私边界。
