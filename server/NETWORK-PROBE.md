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
