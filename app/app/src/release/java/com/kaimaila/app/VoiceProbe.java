package com.kaimaila.app;

import java.util.Collections;
import java.util.List;
import java.util.Map;

/** Release stub: RTC diagnostics are unavailable and collect nothing. */
public final class VoiceProbe {
    private VoiceProbe() { }
    public static void start() { }
    public static void stop() { }
    public static boolean isActive() { return false; }
    public static void clear() { }
    public static String registerPeer(String channel) { return ""; }
    public static void onState(String alias, String state) { }
    public static void onRoute(String route) { }
    public static void onMicEnabled(boolean enabled) { }
    public static void onMicSample(double rms, double noiseFloor, boolean speaking) { }
    public static void onStats(String alias, Map<String, Double> values) { }
    public static void onStatsError(String alias, String error) { }
    public static List<String> snapshot() { return Collections.emptyList(); }
}
