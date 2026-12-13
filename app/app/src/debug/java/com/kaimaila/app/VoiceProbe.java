package com.kaimaila.app;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Opt-in, in-memory RTC transport diagnostics. Never records audio or user identifiers. */
public final class VoiceProbe {
    private static final Object LOCK = new Object();
    private static final int MAX_PEERS = 32;
    private static final int MAX_EVENTS = 80;
    private static boolean active;
    private static boolean micEnabled;
    private static int micRms;
    private static double micNoiseFloor;
    private static boolean micSpeaking;
    private static long lastMicAt;
    private static int nextPeer = 1;
    private static String route = "等待语音路由";
    private static final LinkedHashMap<String, Sample> PEERS = new LinkedHashMap<>();
    private static final ArrayDeque<String> EVENTS = new ArrayDeque<>();

    private VoiceProbe() { }

    public static void start() {
        synchronized (LOCK) {
            active = true;
            PEERS.clear();
            EVENTS.clear();
            route = "等待语音路由";
            micEnabled = false;
            micRms = 0;
            micNoiseFloor = 0;
            micSpeaking = false;
            lastMicAt = 0;
            addEventLocked("RTC 探针已开启", "仅采集传输统计；不录音、不含用户身份");
        }
        VoiceManager.onRtcProbeChanged();
    }

    public static void stop() {
        synchronized (LOCK) {
            if (!active) return;
            active = false;
            addEventLocked("RTC 探针已停止", "数据仅保留在本机内存");
        }
        VoiceManager.onRtcProbeChanged();
    }

    public static boolean isActive() {
        synchronized (LOCK) { return active; }
    }

    public static void clear() {
        synchronized (LOCK) {
            PEERS.clear();
            EVENTS.clear();
            route = "等待语音路由";
            addEventLocked("RTC 记录已清空", "重新采样后显示当前连接");
        }
        VoiceManager.onRtcProbeCleared();
    }

    /** Alias intentionally contains only channel class and a short-lived sequence number. */
    public static String registerPeer(String channel) {
        synchronized (LOCK) {
            if (!active) return "";
            String alias = ("wolf".equals(channel) ? "游戏" : "房间") + "#" + nextPeer++;
            Sample sample = new Sample(alias);
            PEERS.put(alias, sample);
            trimPeersLocked();
            addEventLocked("RTC 连接已纳入采样", alias);
            return alias;
        }
    }

    public static void onState(String alias, String state) {
        if (alias == null || alias.isEmpty()) return;
        synchronized (LOCK) {
            if (!active) return;
            Sample sample = PEERS.get(alias);
            if (sample == null) return;
            String next = safeState(state);
            if (!next.equals(sample.state)) {
                sample.state = next;
                addEventLocked("RTC 连接状态", alias + " · " + next);
            }
        }
    }

    public static void onRoute(String value) {
        synchronized (LOCK) {
            if (!active) return;
            String next = value == null || value.isEmpty() ? "未知路由" : value;
            if (!next.equals(route)) {
                route = next;
                addEventLocked("音频输出路由", route);
            }
        }
    }

    public static void onMicEnabled(boolean enabled) {
        synchronized (LOCK) {
            if (!active || micEnabled == enabled) return;
            micEnabled = enabled;
            if (!enabled) {
                micRms = 0;
                micSpeaking = false;
                lastMicAt = 0;
            }
            addEventLocked(enabled ? "本机麦克风已开启" : "本机麦克风已关闭", "不会记录音频内容");
        }
    }

    /** Reuses the existing local voice-activity meter; no additional recorder is created. */
    public static void onMicSample(double rms, double noiseFloor, boolean speaking) {
        synchronized (LOCK) {
            if (!active || !micEnabled) return;
            long now = android.os.SystemClock.elapsedRealtime();
            if (lastMicAt > 0 && now - lastMicAt < 1000) return;
            lastMicAt = now;
            micRms = (int) Math.max(0, Math.min(32767, rms));
            micNoiseFloor = Math.max(0, Math.min(32767, noiseFloor));
            micSpeaking = speaking;
        }
    }

    /** values are whitelisted numeric RTCStats fields, never raw SDK objects. */
    public static void onStats(String alias, Map<String, Double> values) {
        if (alias == null || alias.isEmpty() || values == null) return;
        synchronized (LOCK) {
            if (!active) return;
            Sample sample = PEERS.get(alias);
            if (sample == null) return;
            long now = android.os.SystemClock.elapsedRealtime();
            long rx = counter(values, "rxBytes");
            long tx = counter(values, "txBytes");
            if (sample.lastAt > 0 && now > sample.lastAt) {
                double seconds = (now - sample.lastAt) / 1000d;
                sample.rxKbps = Math.max(0, rx - sample.lastRx) * 8d / seconds / 1000d;
                sample.txKbps = Math.max(0, tx - sample.lastTx) * 8d / seconds / 1000d;
                sample.hasRate = true;
            }
            sample.lastAt = now;
            sample.lastRx = rx;
            sample.lastTx = tx;
            sample.rxBytes = rx;
            sample.txBytes = tx;
            sample.rxPackets = counter(values, "rxPackets");
            sample.rxLost = counter(values, "rxLost");
            sample.txPackets = counter(values, "txPackets");
            sample.rttMs = value(values, "rttMs");
            sample.jitterMs = value(values, "jitterMs");
            sample.audioLevel = value(values, "audioLevel");
            sample.txLossFraction = value(values, "txLossFraction");
            sample.hasStats = true;
        }
    }

    public static void onStatsError(String alias, String error) {
        if (alias == null || alias.isEmpty()) return;
        synchronized (LOCK) {
            if (active) addEventLocked("RTC 统计读取失败", alias + " · " + safeState(error));
        }
    }

    public static List<String> snapshot() {
        synchronized (LOCK) {
            ArrayList<String> out = new ArrayList<>();
            out.add("RTC 语音链路 · 输出路由：" + route);
            out.add(micEnabled
                    ? "本机麦克风：RMS " + micRms + " · 动态噪声底 " + String.format(Locale.ROOT, "%.0f", micNoiseFloor) + " · " + (micSpeaking ? "说话" : "静音")
                    : "本机麦克风：闭麦/未采样");
            out.add("提示：电平只辅助定位；媒体包到达不代表人耳听感，清晰度仍需双设备试听");
            if (PEERS.isEmpty()) out.add("尚无 RTC 对端连接（先进入同一语音房间）");
            for (Sample s : PEERS.values()) out.add(format(s));
            out.add("最近 RTC 事件：");
            out.addAll(EVENTS);
            return out;
        }
    }

    public static String summary() {
        synchronized (LOCK) {
            String mic = micEnabled
                    ? "麦克风 RMS " + micRms + " / 底噪 " + String.format(Locale.ROOT, "%.0f", micNoiseFloor)
                    : "麦克风闭麦";
            Sample first = PEERS.isEmpty() ? null : PEERS.values().iterator().next();
            String link;
            if (first == null) link = "暂无 RTC 对端";
            else if (!first.hasStats) link = first.alias + " · ICE " + first.state + " · 等待统计";
            else link = first.alias + " · ICE " + first.state + " · RTT " + millis(first.rttMs)
                    + " · 抖动 " + millis(first.jitterMs)
                    + " · " + (first.hasRate ? String.format(Locale.ROOT, "收/发 %.1f/%.1f kbps", first.rxKbps, first.txKbps) : "速率采样中");
            return route + " · " + mic + "\n" + link;
        }
    }

    private static String format(Sample s) {
        String loss = s.rxPackets + s.rxLost > 0
                ? String.format(Locale.ROOT, "%.1f%%", 100d * s.rxLost / (s.rxPackets + s.rxLost)) : "—";
        String txLoss = s.txLossFraction >= 0
                ? String.format(Locale.ROOT, "%.1f%%", s.txLossFraction * 100d) : "—";
        String rate = s.hasRate
                ? String.format(Locale.ROOT, "收/发 %.1f/%.1f kbps", s.rxKbps, s.txKbps)
                : "收/发速率采样中";
        String packets = s.hasStats
                ? "音频包 收 " + s.rxPackets + "（丢 " + s.rxLost + "）/ 发 " + s.txPackets
                : "等待首个 RTC 统计样本";
        return s.alias + " · ICE " + s.state
                + " · RTT " + millis(s.rttMs)
                + " · 抖动 " + millis(s.jitterMs)
                + " · 收包丢失 " + loss + " · 对端报告发包丢失 " + txLoss
                + " · " + rate + " · " + packets
                + " · 累计收/发 " + bytes(s.rxBytes) + "/" + bytes(s.txBytes)
                + (s.audioLevel >= 0 ? String.format(Locale.ROOT, " · 入站音频电平 %.0f%%", Math.min(100, s.audioLevel * 100d)) : "");
    }

    private static double value(Map<String, Double> values, String key) {
        Double v = values.get(key);
        return v == null || !Double.isFinite(v) ? -1 : v;
    }

    private static long counter(Map<String, Double> values, String key) {
        double v = value(values, key);
        return v < 0 ? 0 : (long) v;
    }

    private static String millis(double value) {
        return value < 0 ? "—" : String.format(Locale.ROOT, "%.0fms", value);
    }

    private static String bytes(long value) {
        return value >= 1024 ? String.format(Locale.ROOT, "%.1fKB", value / 1024d) : value + "B";
    }

    private static String safeState(String value) {
        if (value == null || !value.matches("[A-Za-z0-9_ -]{1,40}")) return "状态不可用";
        return value;
    }

    private static void trimPeersLocked() {
        while (PEERS.size() > MAX_PEERS) PEERS.remove(PEERS.keySet().iterator().next());
    }

    private static void addEventLocked(String title, String detail) {
        String line = new java.text.SimpleDateFormat("HH:mm:ss", Locale.ROOT)
                .format(new java.util.Date()) + "  " + title
                + (detail == null || detail.isEmpty() ? "" : " · " + detail);
        while (EVENTS.size() >= MAX_EVENTS) EVENTS.removeFirst();
        EVENTS.addLast(line);
    }

    private static final class Sample {
        final String alias;
        String state = "NEW";
        long lastAt, lastRx, lastTx, rxBytes, txBytes, rxPackets, rxLost, txPackets;
        double rxKbps, txKbps, rttMs = -1, jitterMs = -1, audioLevel = -1, txLossFraction = -1;
        boolean hasRate, hasStats;
        Sample(String alias) { this.alias = alias; }
    }
}
