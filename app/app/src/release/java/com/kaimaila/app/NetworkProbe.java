package com.kaimaila.app;

import android.content.Context;
import org.json.JSONObject;

/** Release implementation: diagnostic UI and instrumentation are inert. */
public final class NetworkProbe {
    private NetworkProbe() { }
    public static void open(Context context) { }
    public static boolean isAvailable() { return false; }
    public static boolean isActive() { return false; }
    public static void start() { }
    public static void stop() { }
    public static void clear() { }
    public static String status() { return "已关闭"; }
    public static java.util.List<String> snapshot() { return java.util.Collections.emptyList(); }
    public static void ping() { }
    public static String beforeSend(JSONObject message) { return ""; }
    public static void onSend(String type, String id, boolean queued) { }
    public static void onSocketOpen() { }
    public static void onSocketClosed(String reason, boolean error) { }
    public static void onInbound(JSONObject message) { }
    public static void onDispatched(JSONObject message, int listenerCount) { }
    public static void onListenerFailure(String type, RuntimeException error) { }
}
