package com.kaimaila.app;

import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/** Debug-only, opt-in transport diagnostics. Payloads and identities are never recorded. */
public final class NetworkProbe {
    private static final int MAX_EVENTS = 240;
    private static final Object LOCK = new Object();
    private static final ArrayDeque<String> EVENTS = new ArrayDeque<>();
    private static final Map<String, Runnable> PING_TIMEOUTS = new LinkedHashMap<>();
    private static final Map<String, Long> PING_STARTED_AT = new LinkedHashMap<>();
    private static final Map<String, Runnable> DELIVERY_TIMEOUTS = new LinkedHashMap<>();
    private static final Map<String, Integer> DELIVERY_RECEIVED = new LinkedHashMap<>();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile boolean active, serverEnabled, socketOpen, negotiationTimedOut, negotiationComplete;
    private static Runnable negotiationTimeout;

    private NetworkProbe() { }

    public static void open(Context context) {
        context.startActivity(new Intent(context, NetworkProbeActivity.class));
    }
    public static boolean isAvailable() { return true; }
    public static boolean isActive() { return active; }

    public static void start() {
        active = true;
        VoiceProbe.start();
        serverEnabled = false;
        negotiationTimedOut = false;
        negotiationComplete = false;
        add("探针已开启", "等待服务端能力确认");
        if (socketOpen) requestEnable();
        else add("连接未就绪", "连接恢复后自动协商");
    }

    public static void stop() {
        VoiceProbe.stop();
        if (active && socketOpen) Net.get().sendProbeControl("net_probe_disable", null);
        active = false;
        serverEnabled = false;
        negotiationTimedOut = false;
        negotiationComplete = false;
        if (negotiationTimeout != null) MAIN.removeCallbacks(negotiationTimeout);
        synchronized (LOCK) {
            for (Runnable task : PING_TIMEOUTS.values()) MAIN.removeCallbacks(task);
            PING_TIMEOUTS.clear();
            PING_STARTED_AT.clear();
            for (Runnable task : DELIVERY_TIMEOUTS.values()) MAIN.removeCallbacks(task);
            DELIVERY_TIMEOUTS.clear();
            DELIVERY_RECEIVED.clear();
        }
        add("探针已关闭", "后续业务流量不附加探针字段");
    }

    public static void clear() {
        synchronized (LOCK) { EVENTS.clear(); }
        VoiceProbe.clear();
        add("记录已清空", "");
    }

    public static String status() {
        if (!active) return "已关闭";
        if (!socketOpen) return "探针已开启 · 等待连接";
        if (!serverEnabled && negotiationComplete) return "已连接 · 服务端未开启探针";
        if (!serverEnabled && negotiationTimedOut) return "已连接 · 服务端未响应探针协商";
        if (!serverEnabled) return "已连接 · 等待服务端探针支持";
        return "已连接 · 服务端探针已启用";
    }

    public static List<String> snapshot() {
        synchronized (LOCK) { return new ArrayList<>(EVENTS); }
    }

    public static void ping() {
        if (!active || !serverEnabled || !socketOpen) {
            add("连通性检测未发送", "先开启探针并等待服务端确认");
            return;
        }
        String id = newId();
        long started = android.os.SystemClock.elapsedRealtime();
        Runnable timeout = () -> {
            synchronized (LOCK) { PING_TIMEOUTS.remove(id); PING_STARTED_AT.remove(id); }
            add("服务端往返超时", "id=" + shortId(id) + " · 5秒无回执");
        };
        synchronized (LOCK) { PING_TIMEOUTS.put(id, timeout); PING_STARTED_AT.put(id, started); }
        MAIN.postDelayed(timeout, 5000);
        add("连通性检测已发送", "id=" + shortId(id));
        if (!Net.get().sendProbeControl("net_probe_ping", id)) {
            MAIN.removeCallbacks(timeout);
            synchronized (LOCK) { PING_TIMEOUTS.remove(id); PING_STARTED_AT.remove(id); }
            add("连通性检测未入队", "id=" + shortId(id));
        }
    }

    /** Adds a correlation id only to ordinary business requests, and only after opt-in negotiation. */
    public static String beforeSend(JSONObject message) {
        if (!active || !serverEnabled || message == null) return "";
        String type = message.optString("t", "");
        if (type.isEmpty() || isNoisy(type) || type.startsWith("net_probe_")) return "";
        String id = newId();
        try { message.put("_probeId", id); }
        catch (Exception ignored) { return ""; }
        return id;
    }

    public static void onSend(String type, String id, boolean queued) {
        if (active && id != null && !id.isEmpty())
            add(queued ? "本机发送队列已接收" : "本机发送队列拒绝", "id=" + shortId(id) + " · " + safeType(type));
    }

    public static void onSocketOpen() {
        socketOpen = true;
        if (active) add("WebSocket 已连接", "");
        if (active) {
            serverEnabled = false;
            negotiationTimedOut = false;
            negotiationComplete = false;
            requestEnable();
        }
    }

    public static void onSocketClosed(String reason, boolean error) {
        socketOpen = false;
        serverEnabled = false;
        if (active) add(error ? "WebSocket 连接错误" : "WebSocket 已断开", safeReason(reason));
    }

    public static void onInbound(JSONObject message) {
        if (!active || message == null) return;
        String type = message.optString("t", "unknown");
        switch (type) {
            case "net_probe_enabled":
                if (negotiationTimeout != null) MAIN.removeCallbacks(negotiationTimeout);
                negotiationTimeout = null;
                negotiationTimedOut = false;
                negotiationComplete = true;
                serverEnabled = message.optBoolean("enabled", false);
                add(serverEnabled ? "服务端探针已启用" : "服务端未启用探针", "请检查服务端启动配置");
                return;
            case "net_probe_ack":
                add("服务端已解析请求", "id=" + shortId(message.optString("probeId"))
                        + " · " + safeType(message.optString("messageType")));
                return;
            case "net_probe_result":
                String resultId = message.optString("probeId");
                int expected = nonNegative(message.optInt("peerExpected"));
                add("服务端业务处理结果", "id=" + shortId(resultId)
                        + " · " + safeType(message.optString("messageType"))
                        + " · " + safeType(message.optString("status"))
                        + " · 服务端发送=" + nonNegative(message.optInt("serverRecipients"))
                        + " · 对端探针=" + expected);
                if (expected > 0) watchPeerDelivery(resultId, expected);
                return;
            case "net_probe_delivery": {
                String deliveryId = message.optString("probeId");
                int received = nonNegative(message.optInt("received"));
                int peers = nonNegative(message.optInt("expected"));
                synchronized (LOCK) {
                    DELIVERY_RECEIVED.put(deliveryId, received);
                    trimMap(DELIVERY_RECEIVED);
                    if (received >= peers) {
                        Runnable task = DELIVERY_TIMEOUTS.remove(deliveryId);
                        if (task != null) MAIN.removeCallbacks(task);
                    }
                }
                add("对端客户端已分发", "id=" + shortId(deliveryId) + " · " + received + "/" + peers);
                return;
            }
            case "net_probe_pong": {
                String id = message.optString("probeId");
                Runnable timeout;
                Long started;
                synchronized (LOCK) { timeout = PING_TIMEOUTS.remove(id); started = PING_STARTED_AT.remove(id); }
                if (timeout != null) {
                    MAIN.removeCallbacks(timeout);
                    add("服务端往返成功", "id=" + shortId(id) + " · "
                            + Math.max(0, android.os.SystemClock.elapsedRealtime() - (started == null ? 0 : started)) + "ms");
                } else add("收到服务端往返回执", "id=" + shortId(id));
                return;
            }
            default: break;
        }
        String id = message.optString("_probeId", "");
        String deliveryId = message.optString("_probeDeliveryId", "");
        if (!id.isEmpty()) add("收到关联业务回包", "id=" + shortId(id) + " · " + safeType(type));
        if (!deliveryId.isEmpty()) add("收到待观测消息", "id=" + shortId(deliveryId) + " · " + safeType(type));
    }

    public static void onDispatched(JSONObject message, int listenerCount) {
        if (!active || !serverEnabled || message == null) return;
        String deliveryId = message.optString("_probeDeliveryId", "");
        if (deliveryId.isEmpty() || listenerCount <= 0) return;
        add("消息已分发到本机页面", "id=" + shortId(deliveryId) + " · 监听器=" + nonNegative(listenerCount));
        Net.get().sendProbeControl("net_probe_seen", deliveryId);
    }

    public static void onListenerFailure(String type, RuntimeException error) {
        if (active) add("页面消息处理异常", safeType(type) + " · "
                + (error == null ? "RuntimeException" : error.getClass().getSimpleName()));
    }

    private static boolean isNoisy(String type) {
        return "voice_state".equals(type) || "signal".equals(type) || "ping".equals(type)
                || "pong".equals(type) || "screen_frame".equals(type) || "tr_board".equals(type)
                || "arcade_action".equals(type) || "ww_wolf_voice".equals(type)
                || type.startsWith("rtc_") || type.startsWith("net_probe_");
    }
    private static void requestEnable() {
        if (!Net.get().sendProbeControl("net_probe_enable", null)) {
            add("探针协商未入队", "WebSocket 当前不可写");
            return;
        }
        if (negotiationTimeout != null) MAIN.removeCallbacks(negotiationTimeout);
        negotiationTimeout = () -> {
            negotiationTimedOut = true;
            add("服务端未返回探针协商", "版本可能未更新，或探针未开启");
        };
        MAIN.postDelayed(negotiationTimeout, 3000);
    }
    private static void watchPeerDelivery(String id, int expected) {
        synchronized (LOCK) {
            if (DELIVERY_RECEIVED.getOrDefault(id, 0) >= expected) return;
            Runnable previous = DELIVERY_TIMEOUTS.remove(id);
            if (previous != null) MAIN.removeCallbacks(previous);
            Runnable timeout = () -> {
                int received;
                synchronized (LOCK) {
                    DELIVERY_TIMEOUTS.remove(id);
                    received = DELIVERY_RECEIVED.getOrDefault(id, 0);
                }
                if (received < expected) add("对端页面分发回执不完整",
                        "id=" + shortId(id) + " · " + received + "/" + expected + " · 10秒未齐");
            };
            DELIVERY_TIMEOUTS.put(id, timeout);
            MAIN.postDelayed(timeout, 10000);
        }
    }
    private static <T> void trimMap(Map<String, T> values) {
        while (values.size() > MAX_EVENTS) values.remove(values.keySet().iterator().next());
    }
    private static String newId() { return "p" + UUID.randomUUID().toString().replace("-", "").substring(0, 12); }
    private static String shortId(String id) {
        if (id == null || id.isEmpty()) return "无关联号";
        String clean = id.replaceAll("[^A-Za-z0-9]", "");
        return clean.length() <= 8 ? clean : clean.substring(clean.length() - 8);
    }
    private static String safeType(String value) {
        return value != null && value.matches("[A-Za-z0-9_.-]{1,32}") ? value : "状态";
    }
    private static String safeReason(String value) {
        if (value == null || value.isEmpty()) return "";
        return value.matches("[\u4e00-\u9fa5A-Za-z0-9 _.-]{1,40}") ? value : "连接状态已变化";
    }
    private static int nonNegative(int value) { return Math.max(0, value); }
    private static void add(String title, String detail) {
        String time = new SimpleDateFormat("HH:mm:ss.SSS", Locale.ROOT).format(new Date());
        synchronized (LOCK) {
            while (EVENTS.size() >= MAX_EVENTS) EVENTS.removeFirst();
            EVENTS.addLast(time + "  " + title + (detail == null || detail.isEmpty() ? "" : "  ·  " + detail));
        }
    }
}
