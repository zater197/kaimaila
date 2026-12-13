package com.kaimaila.app;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONObject;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * 服务器长连接（单例）。
 * 所有回调统一主线程，业务层不用关心线程切换。
 */
public final class Net {
    private static final String TAG = "Net";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    public interface Listener {
        void onMessage(JSONObject m);
        void onOpen();
        void onClosed(String reason);
        void onError(String reason);
    }

    public interface SessionListener {
        void onSessionEnded(String reason);
    }

    /** 二进制帧监听（屏幕共享的 JPEG 帧），与 JSON Listener 分开，避免污染普通页面 */
    public interface BinaryListener {
        void onBinary(byte[] data);
    }

    private static Net inst;
    private final OkHttpClient client = new OkHttpClient.Builder()
            .pingInterval(20, java.util.concurrent.TimeUnit.SECONDS)  // 心跳防中间设备掐连接
            .build();
    private WebSocket ws;
    /** 真正的连接状态。旧实现只看 ws != null，close/failure 后仍报「在线」，是假在线 */
    private volatile boolean open = false;
    private String lastUrl;
    private int generation = 0;      // 每次显式 connect 自增，旧连接的迟到回调一律丢弃
    private int retryCount = 0;
    private boolean reconnectScheduled = false;
    /** 自动重连标记：MainActivity 此时可能在后台（listener 已摘），Net 得自己补 hello */
    private boolean reconnected = false;
    /** 本次 onOpen 是否已由 Net 补发 hello，供 MainActivity 避免重复发 */
    private boolean helloSentByNet = false;
    public boolean didRehello() { return helloSentByNet; }
    /** 多页面同时监听：房间页常驻，游戏页进入时追加，消息广播给全部 */
    private final java.util.List<Listener> listeners = new java.util.ArrayList<>();
    private final java.util.List<SessionListener> sessionListeners = new java.util.ArrayList<>();
    private final java.util.List<BinaryListener> binaryListeners = new java.util.ArrayList<>();

    /** 会话状态：内部 uid 与可展示开麦号分离；后者只用于展示/搜索，不参与鉴权 */
    public String myId;
    public String myPublicId;
    public String myAvatar;
    public String pendingHello;
    public String myToken;   // 服务端签发的身份凭证，重连认领 uid 必须带
    public String myAccountToken; // 注册账号会话凭证；仅客户端保存原文，服务端只存摘要
    public String myDevice;       // 安装标识（非秘密）
    public String myDeviceToken;  // 服务端签发的设备凭证，与 device 一起才能恢复

    public static synchronized Net get() {
        if (inst == null) inst = new Net();
        return inst;
    }

    /** 追加监听者（游戏页等覆盖页），消息会发给所有监听者 */
    public synchronized void addListener(Listener l) {
        if (l != null && !listeners.contains(l)) listeners.add(l);
    }

    /** 移除监听者（页面退出时调用） */
    public synchronized void removeListener(Listener l) {
        listeners.remove(l);
    }

    public synchronized void addSessionListener(SessionListener l) {
        if (l != null && !sessionListeners.contains(l)) sessionListeners.add(l);
    }

    public synchronized void removeSessionListener(SessionListener l) {
        sessionListeners.remove(l);
    }

    public synchronized void addBinaryListener(BinaryListener l) {
        if (l != null && !binaryListeners.contains(l)) binaryListeners.add(l);
    }

    public synchronized void removeBinaryListener(BinaryListener l) {
        binaryListeners.remove(l);
    }

    private void dispatchMsg(JSONObject m) {
        final String type = m.optString("t", "unknown");
        NetworkProbe.onInbound(m);
        // 头像统一登记：无论消息来自哪个页面，所有页面渲染时都能读到同一份
        Avatar.rememberFrom(m);
        MAIN.post(() -> {
            int delivered = 0;
            for (Listener l : new java.util.ArrayList<>(listeners)) {
                try {
                    l.onMessage(m);
                    delivered++;
                } catch (RuntimeException e) {
                    Log.e(TAG, "message listener failed: " + type, e);
                    NetworkProbe.onListenerFailure(type, e);
                }
            }
            NetworkProbe.onDispatched(m, delivered);
        });
    }

    /** 通知房间界面：服务端连接重置后，房间成员关系已不再有效。 */
    private void notifySessionEnded(String reason) {
        Runnable dispatch = () -> {
            for (SessionListener x : new java.util.ArrayList<>(sessionListeners)) x.onSessionEnded(reason);
        };
        if (Looper.myLooper() == MAIN.getLooper()) dispatch.run();
        else MAIN.post(dispatch);
    }

    /** 外部入口：显式换连接；监听者保留，房间状态由会话失效回调清理。 */
    public synchronized void connect(String url, Listener l) {
        if (lastUrl != null) notifySessionEnded("连接已重置");
        generation++;
        lastUrl = url;
        retryCount = 0;
        reconnected = false;
        open = false;
        addListener(l);
        openSocket(url, generation);
    }

    /** 内部：只重建底层 socket，保留现有 listeners，供自动重连复用 */
    private synchronized void openSocket(final String url, final int gen) {
        if (ws != null) { WebSocket old = ws; ws = null; old.close(1000, "bye"); }
        Request req = new Request.Builder().url(url).build();
        ws = client.newWebSocket(req, new WebSocketListener() {
            @Override public void onOpen(WebSocket webSocket, Response response) {
                MAIN.post(() -> {
                    if (gen != generation) return;
                    open = true;
                    retryCount = 0;
                    helloSentByNet = false;
                    NetworkProbe.onSocketOpen();
                    // MainActivity 在前台时会自己发 hello；它在后台时由这里补发，
                    // 否则自动重连会拿到一个新的临时 uid，钱包/头像/私聊全丢。
                    if (reconnected && myId != null) {
                        JSONObject h = new JSONObject();
                        try {
                            h.put("t", "hello");
                            h.put("uid", myId);
                            h.put("name", pendingHello == null ? "玩家" : pendingHello);
                            if (myDevice != null && !myDevice.isEmpty()) h.put("device", myDevice);
                            if (myDeviceToken != null && !myDeviceToken.isEmpty()) h.put("deviceToken", myDeviceToken);
                            if (myToken != null && !myToken.isEmpty()) h.put("token", myToken);
                            if (myAccountToken != null && !myAccountToken.isEmpty()) h.put("accountToken", myAccountToken);
                        } catch (Exception ignored) { }
                        send(h);
                        JSONObject cfg = new JSONObject();
                        try { cfg.put("t", "rtc_config"); } catch (Exception ignored) { }
                        send(cfg);
                        helloSentByNet = true;
                    }
                    for (Listener x : new java.util.ArrayList<>(listeners)) x.onOpen();
                });
            }
            @Override public void onMessage(WebSocket webSocket, String text) {
                if (gen != generation) return;
                try { dispatchMsg(new JSONObject(text)); }
                catch (Exception e) { Log.w(TAG, "bad json frame"); }
            }
            @Override public void onMessage(WebSocket webSocket, ByteString bytes) {
                if (gen != generation) return;
                final byte[] data = bytes.toByteArray();
                MAIN.post(() -> {
                    for (BinaryListener l : new java.util.ArrayList<>(binaryListeners)) l.onBinary(data);
                });
            }
            @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                MAIN.post(() -> {
                    if (gen != generation) return;
                    open = false;
                    NetworkProbe.onSocketClosed(reason, false);
                    notifySessionEnded(reason);
                    for (Listener x : new java.util.ArrayList<>(listeners)) x.onClosed(reason);
                    scheduleReconnect(gen);
                });
            }
            @Override public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                MAIN.post(() -> {
                    if (gen != generation) return;
                    open = false;
                    String reason = t.getMessage() == null ? "连接失败" : t.getMessage();
                    NetworkProbe.onSocketClosed(t.getClass().getSimpleName(), true);
                    notifySessionEnded(reason);
                    for (Listener x : new java.util.ArrayList<>(listeners)) x.onError(reason);
                    scheduleReconnect(gen);
                });
            }
        });
    }

    /** 指数退避自动重连：1/2/4/8/16/30 秒；显式 close() 不重连 */
    private synchronized void scheduleReconnect(final int gen) {
        if (gen != generation || lastUrl == null || reconnectScheduled) return;
        reconnectScheduled = true;
        reconnected = true;
        final long delay = Math.min(30000L, 1000L << Math.min(retryCount, 5));
        retryCount++;
        MAIN.postDelayed(() -> {
            reconnectScheduled = false;
            if (gen != generation || lastUrl == null || open) return;
            Log.d(TAG, "auto reconnect #" + retryCount);
            openSocket(lastUrl, gen);
        }, delay);
    }

    public boolean send(JSONObject o) {
        String probeId = NetworkProbe.beforeSend(o);
        WebSocket cur = ws;
        boolean queued = open && cur != null && cur.send(o.toString());
        NetworkProbe.onSend(o.optString("t", "unknown"), probeId, queued);
        return queued;
    }

    /** 调试控制帧绕过业务探针，避免探针消息互相递归。 */
    public boolean sendProbeControl(String type, String probeId) {
        JSONObject message = new JSONObject();
        try {
            message.put("t", type);
            if (probeId != null && !probeId.isEmpty()) message.put("probeId", probeId);
        } catch (Exception ignored) { }
        WebSocket cur = ws;
        return open && cur != null && cur.send(message.toString());
    }

    /** 发送二进制帧（屏幕共享的 JPEG 帧）。断线时返回 false，不抛异常 */
    public boolean sendBinary(byte[] data) {
        WebSocket cur = ws;
        return open && cur != null && data != null && cur.send(ByteString.of(data));
    }

    /** 断线/失败后立即返回 false，不再出现 ws 对象还在就假装在线 */
    public boolean isOpen() { return open && ws != null; }

    /** 用户主动退出：停掉自动重连 */
    public synchronized void close() {
        if (lastUrl != null) notifySessionEnded("连接已关闭");
        generation++;
        reconnectScheduled = false;
        lastUrl = null;
        open = false;
        if (ws != null) { WebSocket old = ws; ws = null; old.close(1000, "bye"); }
    }
}
