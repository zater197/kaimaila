package com.kaimaila.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.SystemClock;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsReport;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * 语音核心（独立模块，与礼物/对话/游戏完全解耦）。
 *
 * 传输：WebRTC 网状直连（9 人内声音不经过服务器），信令由服务器中转。
 * 三大增强（相对于最初版本）：
 *  1. NAT 穿透：公共 STUN + 可配置 TURN 中继，弱网/对称 NAT 下也能连通。
 *  2. 音质：开启回声消除、降噪、自动增益、高通滤波（语聊房必备）。
 *  3. 音频路由：通话模式、外放/听筒切换、音量调节、连接质量回调。
 *
 * 频道隔离：channel=room 是房间公麦，channel=wolf 是狼人夜间私密语音，
 * 两者各自维护 PeerConnection，天亮 closeChannel("wolf") 立即断开，互不串音。
 *
 * 麦克风：默认关闭，永远只由用户点击开启，游戏阶段绝不自动开麦。
 */
public final class VoiceManager {
    private static final String TAG = "Voice";
    private static final String AUDIO_TRACK_ID = "kml_a0";
    private static final String MEDIA_STREAM_ID = "kml_ms";

    // WebRTC 的全局初始化是进程级的：反复 initialize/shutdown 会让 native 实例
    // 处于不确定状态，这里只初始化一次，stop() 仅释放 factory 实例本身。
    private static boolean factoryInitialized = false;
    private PeerConnectionFactory factory;
    private AudioSource audioSource;
    /** 公麦与狼人夜间语音各用一条音轨，共用同一个麦克风采集源。
     *  夜里只启用 wolfTrack，roomTrack 被禁用，公麦上没有任何狼人声音。 */
    private AudioTrack roomTrack, wolfTrack;
    private boolean roomAudioMuted = false;
    private final Map<String, Peer> peers = new HashMap<>();
    private final AudioManager audioManager;
    private boolean started = false;
    private boolean micEnabled = false;  // 默认闭麦
    private boolean speakerOn = true;     // 默认外放，插耳机自动切
    private String myId;
    private static VoiceManager inst;
    private final Handler rtcProbeHandler = new Handler(Looper.getMainLooper());
    private final Runnable rtcProbePoll = new Runnable() {
        @Override public void run() {
            pollRtcStats();
            if (VoiceProbe.isActive() && started) rtcProbeHandler.postDelayed(this, 2000);
        }
    };

    /** Called only when the Debug-only probe is explicitly toggled. */
    public static void onRtcProbeChanged() {
        VoiceManager manager;
        synchronized (VoiceManager.class) { manager = inst; }
        if (manager != null) manager.rtcProbeHandler.post(manager::updateRtcProbePolling);
    }

    public static void onRtcProbeCleared() {
        VoiceManager manager;
        synchronized (VoiceManager.class) { manager = inst; }
        if (manager != null) manager.rtcProbeHandler.post(() -> {
            synchronized (manager) {
                for (Peer peer : manager.peers.values()) peer.probeAlias = "";
                manager.updateRtcProbePolling();
            }
        });
    }

    private synchronized void updateRtcProbePolling() {
        rtcProbeHandler.removeCallbacks(rtcProbePoll);
        if (VoiceProbe.isActive() && started) {
            VoiceProbe.onMicEnabled(micEnabled);
            rtcProbeHandler.post(rtcProbePoll);
        }
    }

    private void pollRtcStats() {
        final ArrayList<Peer> snapshot;
        synchronized (this) {
            if (!VoiceProbe.isActive() || !started) return;
            snapshot = new ArrayList<>(peers.values());
            for (Peer peer : snapshot) ensureProbeAlias(peer);
        }
        for (Peer peer : snapshot) {
            final String alias = peer.probeAlias;
            if (alias.isEmpty() || peer.pc == null) continue;
            try {
                peer.pc.getStats(report -> {
                    if (!VoiceProbe.isActive()) return;
                    try { VoiceProbe.onStats(alias, collectAudioStats(report)); }
                    catch (Exception e) { VoiceProbe.onStatsError(alias, e.getClass().getSimpleName()); }
                });
            } catch (Exception e) {
                VoiceProbe.onStatsError(alias, e.getClass().getSimpleName());
            }
        }
        VoiceProbe.onRoute(currentAudioRoute());
    }

    private void ensureProbeAlias(Peer peer) {
        synchronized (peer) {
            if (VoiceProbe.isActive() && peer.probeAlias.isEmpty()) {
                peer.probeAlias = VoiceProbe.registerPeer(peer.channel);
                VoiceProbe.onState(peer.probeAlias, peer.iceState);
            }
        }
    }

    private static Map<String, Double> collectAudioStats(RTCStatsReport report) {
        Map<String, Double> out = new HashMap<>();
        Map<String, RTCStats> stats = report.getStatsMap();
        double rxBytes = 0, txBytes = 0, rxPackets = 0, rxLost = 0, txPackets = 0;
        boolean hasRxBytes = false, hasTxBytes = false, hasRxPackets = false;
        boolean hasRxLost = false, hasTxPackets = false;
        double jitterTotal = 0, jitterCount = 0, audioLevelTotal = 0, audioLevelCount = 0;
        double remoteRtt = -1, txLoss = -1, selectedRtt = -1, fallbackRtt = -1;
        for (RTCStats stat : stats.values()) {
            Map<String, Object> m = stat.getMembers();
            String type = stat.getType();
            if ("inbound-rtp".equals(type) && isAudio(m)) {
                double v = number(m.get("bytesReceived"));
                if (v >= 0) { rxBytes += v; hasRxBytes = true; }
                v = number(m.get("packetsReceived"));
                if (v >= 0) { rxPackets += v; hasRxPackets = true; }
                v = number(m.get("packetsLost"));
                if (v >= 0) { rxLost += v; hasRxLost = true; }
                double jitter = number(m.get("jitter"));
                if (jitter >= 0) { jitterTotal += jitter; jitterCount++; }
                double level = number(m.get("audioLevel"));
                if (level >= 0) { audioLevelTotal += level; audioLevelCount++; }
            } else if ("outbound-rtp".equals(type) && isAudio(m)) {
                double v = number(m.get("bytesSent"));
                if (v >= 0) { txBytes += v; hasTxBytes = true; }
                v = number(m.get("packetsSent"));
                if (v >= 0) { txPackets += v; hasTxPackets = true; }
            } else if ("remote-inbound-rtp".equals(type) && isAudio(m)) {
                remoteRtt = Math.max(remoteRtt, number(m.get("roundTripTime")));
                txLoss = Math.max(txLoss, number(m.get("fractionLost")));
            } else if ("candidate-pair".equals(type)) {
                double rtt = number(m.get("currentRoundTripTime"));
                if ("succeeded".equals(String.valueOf(m.get("state"))) && rtt >= 0)
                    fallbackRtt = fallbackRtt < 0 ? rtt : Math.min(fallbackRtt, rtt);
                if ((Boolean.TRUE.equals(m.get("selected")) || Boolean.TRUE.equals(m.get("nominated"))) && rtt >= 0)
                    selectedRtt = rtt;
            }
        }
        if (hasRxBytes) out.put("rxBytes", rxBytes);
        if (hasTxBytes) out.put("txBytes", txBytes);
        if (hasRxPackets) out.put("rxPackets", rxPackets);
        if (hasRxLost) out.put("rxLost", rxLost);
        if (hasTxPackets) out.put("txPackets", txPackets);
        if (jitterCount > 0) out.put("jitterMs", jitterTotal / jitterCount * 1000d);
        double rtt = selectedRtt >= 0 ? selectedRtt : remoteRtt >= 0 ? remoteRtt : fallbackRtt;
        if (rtt >= 0) out.put("rttMs", rtt * 1000d);
        if (txLoss >= 0) out.put("txLossFraction", txLoss);
        if (audioLevelCount > 0) out.put("audioLevel", audioLevelTotal / audioLevelCount);
        return out;
    }

    private static boolean isAudio(Map<String, Object> members) {
        Object kind = members.get("kind");
        if (kind == null) kind = members.get("mediaType");
        return "audio".equalsIgnoreCase(String.valueOf(kind));
    }

    private static double number(Object value) {
        if (value instanceof Number) return ((Number) value).doubleValue();
        try { return value == null ? -1 : Double.parseDouble(String.valueOf(value)); }
        catch (Exception ignored) { return -1; }
    }

    private String currentAudioRoute() {
        try {
            if (audioManager.isBluetoothScoOn() || audioManager.isBluetoothA2dpOn()) return "蓝牙耳机";
            for (android.media.AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || t == android.media.AudioDeviceInfo.TYPE_BLE_HEADSET) return "蓝牙耳机";
                if (t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                        || t == android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET) return "有线耳机";
                if (t == android.media.AudioDeviceInfo.TYPE_USB_HEADSET) return "USB耳机";
            }
            return audioManager.isSpeakerphoneOn() ? "扬声器" : "听筒/系统路由";
        } catch (Exception ignored) { return "路由读取失败"; }
    }

    /** 连接质量回调：0=未连接 1=弱 2=一般 3=良好 */
    public interface QualityListener { void onQuality(int level, String peerId); }
    private QualityListener qualityListener;

    /**
     * 说话检测回调：音量越过阈值时 on=true，静音/没声音时 on=false。
     * UI 据此点亮或熄灭麦位光圈——没有光圈就说明声音没有传出去。
     */
    public interface SpeakingListener { void onSpeaking(boolean on, int level, String channel); }
    private SpeakingListener speakingListener;
    private String speakingChannel = "room";

    // 音量检测：独立采样麦克风，动态噪声底 + 去抖，避免环境噪声误亮
    private AudioRecord levelRecorder;
    private Thread levelThread;
    private volatile boolean levelRunning = false;
    private volatile boolean speaking = false;
    private int levelBufFrames = 1024;
    private double noiseFloor = 60d;
    private int onFrames = 0, offFrames = 0;
    private long lastLevelReport = 0;
    private int lastReportedLevel = -1;
    private int logTick = 0;   // 真机自检：周期性打印 RMS，便于区分“没检测到”和“没画出来”
    private volatile int lastRms = 0;
    private long lastProbeMicAt = 0;

    /** TURN 中继配置（可选）。自建/公益 TURN 可运行时注入，无需改代码重编译。
     *  格式：url 形如 "turn:host:3478?transport=udp"，user/cred 为账号密码。 */
    private static String turnUrl = "";
    private static String turnUser = "";
    private static String turnCred = "";

    public static synchronized VoiceManager get(Context ctx) {
        if (inst == null) inst = new VoiceManager(ctx.getApplicationContext());
        return inst;
    }

    private static class Peer {
        PeerConnection pc;
        String channel;
        String peerId;
        boolean initiator;              // 只有发起方做 ICE 重协商 offer，避免双方 glare
        boolean negotiating;            // 协商中标志，防止 onRenegotiationNeeded 重入
        long lastIceRestart = 0;
        volatile String probeAlias = "";
        volatile String iceState = "NEW";
        // WebRTC 信令线程 add、业务线程遍历，必须用线程安全容器
        final java.util.List<org.webrtc.MediaStreamTrack> remoteTracks = new CopyOnWriteArrayList<>();
    }

    /** 耳机/蓝牙设备切换时重新路由音频：插耳机自动从外放切到耳机 */
    private final BroadcastReceiver audioRouteReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context ctx, Intent intent) {
            String a = intent.getAction();
            if (!started) return;
            if (AudioManager.ACTION_HEADSET_PLUG.equals(a)
                    || AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED.equals(a)
                    || "android.bluetooth.headset.profile.action.CONNECTION_STATE_CHANGED".equals(a)) {
                applyAudioMode();
                VoiceProbe.onRoute(currentAudioRoute());
                Log.d(TAG, "audio route changed: " + a + " speaker=" + speakerOn);
            }
        }
    };
    private boolean routeReceiverRegistered = false;

    private VoiceManager(Context ctx) {
        audioManager = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
    }

    /** 注入 TURN 中继（由 MainActivity 从服务器下发的 rtc_config 调用） */
    public static synchronized void configureTurn(String url, String user, String cred) {
        turnUrl = url == null ? "" : url;
        turnUser = user == null ? "" : user;
        turnCred = cred == null ? "" : cred;
    }

    public synchronized void setQualityListener(QualityListener l) { qualityListener = l; }
    public synchronized void setSpeakingListener(SpeakingListener l) { speakingListener = l; }

    /**
     * 光圈自检：不依赖麦克风硬件，直接驱动 speaking 回调亮 2 秒再熄灭。
     * 用户点"测试光圈"后，若头像出现绿环 → 渲染链路正常，问题在麦克风/音量；
     * 若仍无绿环 → 渲染链路有问题。这样一眼定位"到底是没检测到还是没画出来"。
     */
    public void selfTestRing() {
        new Thread(() -> {
            SpeakingListener l = speakingListener;
            if (l != null) { try { l.onSpeaking(true, 80, "room"); } catch (Exception ignored) { } }
            try { Thread.sleep(2000); } catch (InterruptedException ignored) { }
            l = speakingListener;
            if (l != null) { try { l.onSpeaking(false, 0, "room"); } catch (Exception ignored) { } }
        }, "kml-ring-selftest").start();
    }
    /** wolf=狼人夜间私密频道，room=公麦，silent=夜晚静默（非狼人）。
     *  切换时立刻改音轨启用状态，不只是改上报标签。 */
    public synchronized void setSpeakingChannel(String channel) {
        // 先按旧频道发 OFF，再切频道：否则"闭麦"消息会带新频道标签，造成身份泄露
        if (speaking) reportSpeaking(false, 0);
        speakingChannel = "wolf".equals(channel) ? "wolf"
                : "room".equals(channel) ? "room" : "silent";
        roomAudioMuted = !"room".equals(speakingChannel);
        applyTrackStates();
    }

    /** 按当前频道决定发送音轨与公麦接收音轨的开关 */
    private void applyTrackStates() {
        if (roomTrack != null) roomTrack.setEnabled(micEnabled && "room".equals(speakingChannel));
        if (wolfTrack != null) wolfTrack.setEnabled(micEnabled && "wolf".equals(speakingChannel));
        for (Peer p : peers.values()) {
            boolean enabled = !("room".equals(p.channel) && roomAudioMuted);
            for (org.webrtc.MediaStreamTrack t : p.remoteTracks) t.setEnabled(enabled);
        }
    }
    public synchronized boolean isSpeaking() { return speaking; }
    /** 真机自检：最近一次麦克风采样 RMS，0 表示采集线程没读到数据 */
    public int getLastRms() { return lastRms; }
    public boolean isLevelRunning() { return levelRunning; }

    /** 外部（如 ZEGO 启用时）停掉本地 AudioRecord 电平检测，避免与第三方 SDK 抢麦克风 */
    public synchronized void stopLevelMonitorForExternal() {
        if (levelRunning) {
            stopLevelMonitor();
            Log.i(TAG, "电平检测已让位给外部语音引擎（如 ZEGO）");
        }
    }

    /** 初始化引擎并采集本地麦克风。必须先拿到 RECORD_AUDIO 权限再调用。 */
    public synchronized void start(String myId) {
        if (started) return;
        this.myId = myId;

        if (!factoryInitialized) {
            PeerConnectionFactory.InitializationOptions init =
                    PeerConnectionFactory.InitializationOptions.builder(KaimailaApp.instance())
                            .setEnableInternalTracer(false)
                            .createInitializationOptions();
            PeerConnectionFactory.initialize(init);
            factoryInitialized = true;
        }
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory();

        // 音质三件套：回声消除 / 降噪 / 自动增益 + 高通滤波（去掉低频轰鸣）
        MediaConstraints audioConstraints = new MediaConstraints();
        audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("echoCancellation", "true"));
        audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("noiseSuppression", "true"));
        audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("autoGainControl", "true"));
        audioConstraints.mandatory.add(new MediaConstraints.KeyValuePair("highpassFilter", "true"));
        audioSource = factory.createAudioSource(audioConstraints);
        roomTrack = factory.createAudioTrack(AUDIO_TRACK_ID, audioSource);
        wolfTrack = factory.createAudioTrack(AUDIO_TRACK_ID + "-wolf", audioSource);
        applyTrackStates();

        applyAudioMode();
        started = true;
        startLevelMonitor();
        registerAudioRouteReceiver();
        VoiceProbe.onMicEnabled(micEnabled);
        VoiceProbe.onRoute(currentAudioRoute());
        updateRtcProbePolling();
        Log.i(TAG, "voice engine started, myId=" + myId + ", turn=" + (turnUrl.isEmpty() ? "off" : "on"));
    }

    /** 通话模式 + 外放；插有线耳机/连蓝牙耳机时自动让系统走耳机，不强制外放 */
    private void applyAudioMode() {
        audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        boolean external = isWiredHeadset() || isBluetoothOn();
        audioManager.setSpeakerphoneOn(speakerOn && !external);
    }
    @SuppressWarnings("deprecation")
    private boolean isWiredHeadset() {
        try { return audioManager.isWiredHeadsetOn(); } catch (Exception e) { return false; }
    }
    private boolean isBluetoothOn() {
        try {
            // 蓝牙 SCO 已连接，或系统音频输出路由里存在蓝牙设备。
            // getDevices() 返回 AudioDeviceInfo[]，蓝牙类型常量在 AudioDeviceInfo 上。
            if (audioManager.isBluetoothScoOn() || audioManager.isBluetoothA2dpOn()) return true;
            for (android.media.AudioDeviceInfo d
                    : audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || t == android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return true;
            }
        } catch (Exception e) { return false; }
        return false;
    }

    public boolean isStarted() { return started; }

    /** 静音/取消静音本地麦克风（只由用户点击触发，游戏阶段绝不自动调用） */
    public synchronized void setMicEnabled(boolean on) {
        micEnabled = on;
        VoiceProbe.onMicEnabled(on);
        applyTrackStates();
        if (!on && speaking) reportSpeaking(false, 0);   // 闭麦立刻熄灭光圈
    }
    public synchronized boolean isMicEnabled() { return micEnabled; }

    /**
     * ZEGO 接管麦克风时由外部电平回调驱动同一套说话状态机。
     * 这样本地光圈、voice_state 广播、夜晚 wolf/silent 频道隔离都仍然生效。
     */
    public void reportExternalSpeaking(boolean on, int level) {
        if (!micEnabled) { if (speaking) reportSpeaking(false, 0); return; }
        reportSpeaking(on, Math.max(0, Math.min(100, level)));
    }

    /** 外放/听筒切换 */
    public synchronized void setSpeakerOn(boolean on) {
        speakerOn = on;
        if (started) audioManager.setSpeakerphoneOn(on && !isWiredHeadset());
    }
    public synchronized boolean isSpeakerOn() { return speakerOn; }

    /** 调节通话音量（0~100） */
    public synchronized void setVolume(int percent) {
        try {
            int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL);
            int v = Math.round(max * Math.max(0, Math.min(100, percent)) / 100f);
            audioManager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, v, 0);
        } catch (Exception e) { Log.w(TAG, "setVolume", e); }
    }
    public synchronized int getVolume() {
        try {
            int max = audioManager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL);
            int cur = audioManager.getStreamVolume(AudioManager.STREAM_VOICE_CALL);
            return max > 0 ? Math.round(cur * 100f / max) : 100;
        } catch (Exception e) { return 100; }
    }

    /**
     * 有新成员进房（我是"老人"，负责向他发起握手）。
     * channel=room 公麦 / channel=wolf 狼人夜间私密语音。
     */
    public synchronized void peerJoined(String peerId, boolean initiator, String channel) {
        if (!started || peerId == null || peerId.equals(myId)) return;
        getOrCreate(peerId, initiator, channel);
    }
    public synchronized void peerJoined(String peerId) { peerJoined(peerId, true, "room"); }

    /** 收到对方信令。data: {type: offer/answer/candidate, ...} */
    public synchronized void onSignal(String from, JSONObject data, String channel) {
        if (!started) return;
        try {
            String type = data.optString("type");
            Peer p = getOrCreate(from, false, channel);
            if (p == null) return;
            if ("offer".equals(type)) {
                p.pc.setRemoteDescription(sdpObs, new SessionDescription(
                        SessionDescription.Type.OFFER, data.getString("sdp")));
                p.pc.createAnswer(new SdpObserver() {
                    @Override public void onCreateSuccess(SessionDescription desc) {
                        p.pc.setLocalDescription(sdpObs, desc);
                        sendSignal(from, "answer", desc.description, null, channel);
                    }
                    @Override public void onSetSuccess() { }
                    @Override public void onCreateFailure(String error) { Log.e(TAG, "answer: " + error); }
                    @Override public void onSetFailure(String error) { Log.e(TAG, "setRemote: " + error); }
                }, new MediaConstraints());
            } else if ("answer".equals(type)) {
                p.pc.setRemoteDescription(sdpObs, new SessionDescription(
                        SessionDescription.Type.ANSWER, data.getString("sdp")));
            } else if ("candidate".equals(type)) {
                JSONObject c = data.getJSONObject("candidate");
                p.pc.addIceCandidate(new IceCandidate(c.getString("sdpMid"),
                        c.getInt("sdpMLineIndex"), c.getString("candidate")));
            } else if ("bye".equals(type)) {
                peerLeft(from, channel);
            }
        } catch (Exception e) {
            Log.e(TAG, "onSignal", e);
        }
    }
    public synchronized void onSignal(String from, JSONObject data) { onSignal(from, data, "room"); }

    /** 成员离开：拆掉和他的专线 */
    public synchronized void peerLeft(String peerId) { peerLeft(peerId, "room"); }
    public synchronized void peerLeft(String peerId, String channel) {
        Peer p = peers.remove(key(peerId, channel));
        if (p != null && p.pc != null) {
            VoiceProbe.onState(p.probeAlias, "CLOSED");
            try { sendBye(peerId, channel); p.pc.close(); } catch (Exception ignored) { }
        }
    }

    /** 天亮/终局时拆掉整个狼人语音频道，其他人无法旁听 */
    public synchronized void closeChannel(String channel) {
        for (String k : new ArrayList<>(peers.keySet())) {
            if (!k.startsWith(channel + "|")) continue;
            Peer p = peers.remove(k);
            if (p != null && p.pc != null) {
                VoiceProbe.onState(p.probeAlias, "CLOSED");
                try { p.pc.close(); } catch (Exception ignored) { }
            }
        }
    }

    private void registerAudioRouteReceiver() {
        if (routeReceiverRegistered) return;
        try {
            IntentFilter f = new IntentFilter();
            f.addAction(AudioManager.ACTION_HEADSET_PLUG);
            f.addAction(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED);
            f.addAction("android.bluetooth.headset.profile.action.CONNECTION_STATE_CHANGED");
            KaimailaApp.instance().registerReceiver(audioRouteReceiver, f);
            routeReceiverRegistered = true;
        } catch (Exception e) { Log.w(TAG, "register audio route receiver", e); }
    }

    private void unregisterAudioRouteReceiver() {
        if (!routeReceiverRegistered) return;
        try { KaimailaApp.instance().unregisterReceiver(audioRouteReceiver); }
        catch (Exception ignored) { }
        routeReceiverRegistered = false;
    }

    /** 退出房间：拆所有专线、释放麦克风 */
    public synchronized void stop() {
        rtcProbeHandler.removeCallbacks(rtcProbePoll);
        unregisterAudioRouteReceiver();
        for (Peer p : peers.values()) {
            VoiceProbe.onState(p.probeAlias, "CLOSED");
            try { if (p.pc != null) p.pc.close(); } catch (Exception ignored) { }
        }
        peers.clear();
        stopLevelMonitor();
        if (roomTrack != null) { roomTrack.dispose(); roomTrack = null; }
        if (wolfTrack != null) { wolfTrack.dispose(); wolfTrack = null; }
        if (audioSource != null) { audioSource.dispose(); audioSource = null; }
        if (factory != null) { factory.dispose(); factory = null; }
        audioManager.setSpeakerphoneOn(false);
        audioManager.setMode(AudioManager.MODE_NORMAL);
        micEnabled = false;
        started = false;
    }

    // ------------------------------------------------------------ 说话音量检测
    private void startLevelMonitor() {
        if (levelRunning) return;
        try {
            // 16k/MIC：华为等机型上 VOICE_RECOGNITION 会被系统重采样+压低增益，
            // 与 WebRTC 的 VOICE_COMMUNICATION 同时打开时读数可能长期低于阈值。
            final int rate = 16000;
            int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) { Log.w(TAG, "音量检测不可用：设备不支持 16k 采样"); return; }
            levelBufFrames = Math.max(min, 1600);
            AudioRecord rec = new AudioRecord(MediaRecorder.AudioSource.MIC,
                    rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                    levelBufFrames * 2);
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                Log.w(TAG, "音量检测不可用：麦克风被占用或权限不足");
                rec.release(); return;
            }
            levelRecorder = rec;
            levelRunning = true;
            levelThread = new Thread(this::levelLoop, "kml-voice-level");
            levelThread.start();
            Log.i(TAG, "音量检测已启动（说话光圈）");
        } catch (Exception e) {
            Log.w(TAG, "startLevelMonitor failed", e);
        }
    }

    private void stopLevelMonitor() {
        levelRunning = false;
        if (levelThread != null) {
            try { levelThread.join(400); } catch (Exception ignored) { }
            levelThread = null;
        }
        if (levelRecorder != null) {
            try { levelRecorder.stop(); } catch (Exception ignored) { }
            levelRecorder.release();
            levelRecorder = null;
        }
        if (speaking) reportSpeaking(false, 0);
    }

    /** 采样循环：动态噪声底自适应，2 帧确认起说、7 帧确认停说，避免闪烁 */
    private void levelLoop() {
        short[] buf = new short[levelBufFrames];
        while (levelRunning) {
            if (!micEnabled || levelRecorder == null) {
                if (speaking) reportSpeaking(false, 0);
                onFrames = 0; offFrames = 0;
                sleepQuiet(80);
                continue;
            }
            int n;
            try { n = levelRecorder.read(buf, 0, buf.length); }
            catch (Exception e) { sleepQuiet(40); continue; }
            if (n <= 0) { sleepQuiet(20); continue; }

            long sum = 0;
            for (int i = 0; i < n; i++) { int v = buf[i]; sum += (long) v * v; }
            double rms = Math.sqrt((double) sum / n);
            lastRms = (int) rms;
            // 只在低能量时缓慢下探噪声底，人声不会把底噪抬高
            if (rms < noiseFloor * 1.6d) noiseFloor = noiseFloor * 0.995d + rms * 0.005d;
            // 阈值大幅下调：真机（尤其华为）上人声 RMS 常在 40~120，
            // 原先 min 60 / 2.4x 会把正常说话判成静音，导致光圈始终不亮。
            double threshold = Math.max(24d, noiseFloor * 1.7d);
            boolean loud = rms > threshold;
            // 真机自检：每 30 帧打印一次，确认“说话没光圈”到底是没检测到还是没画出来
            if (++logTick % 30 == 0) {
                Log.d(TAG, "RMS rms=" + (int) rms + " floor=" + (int) noiseFloor
                        + " th=" + (int) threshold + " loud=" + loud + " speaking=" + speaking);
            }

            if (loud) { onFrames++; offFrames = 0; }
            else { offFrames++; onFrames = 0; }

            // 起说 1 帧即亮、停说 3 帧才灭：说话时立即看到光圈，避免"说完了才亮"
            if (!speaking && onFrames >= 1) {
                reportSpeaking(true, levelOf(rms));
                onFrames = 0;
            } else if (speaking && offFrames >= 3) {
                reportSpeaking(false, 0);
                offFrames = 0;
            } else if (speaking) {
                // 说话中音量明显变强时补报一次，光圈亮度可跟随
                int lv = levelOf(rms);
                if (lv - lastReportedLevel >= 28
                        && SystemClock.elapsedRealtime() - lastLevelReport > 260) {
                    reportSpeaking(true, lv);
                }
            }
            long probeNow = SystemClock.elapsedRealtime();
            if (probeNow - lastProbeMicAt >= 1000) {
                lastProbeMicAt = probeNow;
                VoiceProbe.onMicSample(rms, noiseFloor, speaking);
            }
            sleepQuiet(28);
        }
    }

    private int levelOf(double rms) {
        return (int) Math.max(1, Math.min(100, Math.round(rms / 2600d * 100d)));
    }

    private static void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }

    /** 上报本地说话状态：本地 UI 立即响应，同时经服务端广播给其他玩家 */
    private void reportSpeaking(boolean on, int level) {
        boolean changed = speaking != on;
        speaking = on;
        lastReportedLevel = level;
        lastLevelReport = SystemClock.elapsedRealtime();
        if (changed) Log.i(TAG, "speaking " + (on ? "ON" : "OFF")
                + " level=" + level + " channel=" + speakingChannel);
        SpeakingListener l = speakingListener;
        if (l != null) {
            try { l.onSpeaking(on, level, speakingChannel); }
            catch (Exception e) { Log.w(TAG, "speaking listener", e); }
        }
        // silent=夜晚静默，连"我在说话"都不上报，服务端自然不会广播给任何人
        if ("silent".equals(speakingChannel)) return;
        try {
            JSONObject o = new JSONObject();
            o.put("t", "voice_state");
            o.put("on", on);
            o.put("level", level);
            o.put("channel", speakingChannel);
            Net.get().send(o);
        } catch (Exception e) { Log.w(TAG, "voice_state send", e); }
    }

    // ------------------------------------------------------------------ 内部
    private static String key(String peerId, String channel) {
        return (channel == null ? "room" : channel) + "|" + peerId;
    }

    private List<PeerConnection.IceServer> iceServers() {
        List<PeerConnection.IceServer> ice = new ArrayList<>();
        // 公共 STUN（国内可达性已实测）
        ice.add(PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer());
        ice.add(PeerConnection.IceServer.builder("stun:stun.qq.com:3478").createIceServer());
        ice.add(PeerConnection.IceServer.builder("stun:stun.aliyun.com:3478").createIceServer());
        // 可配置 TURN：对称 NAT /  strict 防火墙下兜底转发
        if (!turnUrl.isEmpty()) {
            ice.add(PeerConnection.IceServer.builder(turnUrl)
                    .setUsername(turnUser).setPassword(turnCred).createIceServer());
        }
        return ice;
    }

    private Peer getOrCreate(String peerId, boolean initiator, String channel) {
        final String ch = channel == null ? "room" : channel;
        Peer p = peers.get(key(peerId, ch));
        if (p != null) return p;

        PeerConnection.RTCConfiguration cfg = new PeerConnection.RTCConfiguration(iceServers());
        cfg.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        // 弱网优化：持续连通性检查，掉线自动尝试重启 ICE
        cfg.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;

        // 远端音轨句柄必须在观察者里可见，先建好容器再创建连接，避免前向引用
        // 先建 Peer 容器，观察者里直接持有它，避免回调时音轨句柄丢失
        p = new Peer();
        p.peerId = peerId;
        p.initiator = initiator;
        final Peer peer = p;
        PeerConnection pc = factory.createPeerConnection(cfg, new PeerConnection.Observer() {
            @Override public void onSignalingChange(PeerConnection.SignalingState state) { }
            @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {
                Log.d(TAG, peerId + " ice: " + state);
                peer.iceState = state.name();
                ensureProbeAlias(peer);
                VoiceProbe.onState(peer.probeAlias, peer.iceState);
                int level;
                switch (state) {
                    case CONNECTED: case COMPLETED: level = 3; break;
                    case CHECKING: level = 2; break;
                    case DISCONNECTED: level = 1; break;
                    default: level = 0; break;
                }
                if (qualityListener != null) qualityListener.onQuality(level, peerId);
                // 弱网自动 ICE 重启：只对 FAILED 立即重启。DISCONNECTED 多为短暂抖动，
                // WebRTC 自身会重连；对它重启会产生大量无效 SDP 交换（5 秒节流）。
                if (state == PeerConnection.IceConnectionState.FAILED
                        && SystemClock.elapsedRealtime() - peer.lastIceRestart > 5000) {
                    peer.lastIceRestart = SystemClock.elapsedRealtime();
                    // 不能引用局部变量 pc：匿名类构造期间它尚未赋值，Java 视为未初始化。
                    // 统一从 Peer 容器取，回调到达时 pc 已挂上。
                    try { if (peer.pc != null) peer.pc.restartIce(); }
                    catch (Exception e) { Log.w(TAG, "restartIce", e); }
                }
            }
            @Override public void onIceConnectionReceivingChange(boolean receiving) { }
            @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) { }
            @Override public void onIceCandidate(IceCandidate candidate) {
                try {
                    JSONObject c = new JSONObject();
                    c.put("sdpMid", candidate.sdpMid);
                    c.put("sdpMLineIndex", candidate.sdpMLineIndex);
                    c.put("candidate", candidate.sdp);
                    sendSignal(peerId, "candidate", null, c, ch);
                } catch (Exception e) { Log.e(TAG, "ice", e); }
            }
            @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) { }
            @Override public void onAddStream(org.webrtc.MediaStream stream) { }
            @Override public void onRemoveStream(org.webrtc.MediaStream stream) { }
            @Override public void onDataChannel(org.webrtc.DataChannel dc) { }
            @Override public void onRenegotiationNeeded() {
                // restartIce() 会改本地 ICE ufrag/password，必须重新交换 SDP 才真正生效。
                // 只让发起方重发 offer；negotiating 标志防重入，避免双方同时 offer 造成 glare。
                if (!peer.initiator || peer.pc == null || peer.negotiating) return;
                peer.negotiating = true;
                peer.pc.createOffer(new SdpObserver() {
                    @Override public void onCreateSuccess(SessionDescription desc) {
                        peer.negotiating = false;
                        if (peer.pc == null) return;
                        peer.pc.setLocalDescription(sdpObs, desc);
                        sendSignal(peerId, "offer", desc.description, null, ch);
                    }
                    @Override public void onSetSuccess() { }
                    @Override public void onCreateFailure(String e) { peer.negotiating = false; Log.w(TAG, "renegotiate offer: " + e); }
                    @Override public void onSetFailure(String e) { peer.negotiating = false; Log.w(TAG, "renegotiate setLocal: " + e); }
                }, new MediaConstraints());
            }
            @Override public void onTrack(org.webrtc.RtpTransceiver transceiver) {
                Log.i(TAG, peerId + " 语音已接通 channel=" + ch);
                org.webrtc.MediaStreamTrack track = transceiver.getReceiver().track();
                if (track != null) {
                    peer.remoteTracks.add(track);
                    // 夜里公麦收端也关掉：狼人听不到别人，别人更听不到狼人
                    track.setEnabled(!("room".equals(ch) && roomAudioMuted));
                }
            }
        });
        if (pc == null) {
            Log.e(TAG, "createPeerConnection failed for " + peerId);
            return null;
        }
        pc.addTrack("wolf".equals(ch) ? wolfTrack : roomTrack,
                java.util.Arrays.asList(MEDIA_STREAM_ID));
        p.pc = pc;
        p.channel = ch;
        peers.put(key(peerId, ch), p);
        ensureProbeAlias(p);
        updateRtcProbePolling();

        if (initiator) {
            pc.createOffer(new SdpObserver() {
                @Override public void onCreateSuccess(SessionDescription desc) {
                    pc.setLocalDescription(sdpObs, desc);
                    sendSignal(peerId, "offer", desc.description, null, ch);
                }
                @Override public void onSetSuccess() { }
                @Override public void onCreateFailure(String error) { Log.e(TAG, "offer: " + error); }
                @Override public void onSetFailure(String error) { }
            }, new MediaConstraints());
        }
        return p;
    }

    private void sendBye(String to, String channel) { sendSignal(to, "bye", null, null, channel); }

    private static final SdpObserver sdpObs = new SdpObserver() {
        @Override public void onCreateSuccess(SessionDescription desc) { }
        @Override public void onSetSuccess() { }
        @Override public void onCreateFailure(String error) { }
        @Override public void onSetFailure(String error) { }
    };

    private void sendSignal(String to, String type, String sdp, JSONObject candidate, String channel) {
        try {
            JSONObject data = new JSONObject();
            data.put("type", type);
            if (sdp != null) data.put("sdp", sdp);
            if (candidate != null) data.put("candidate", candidate);
            JSONObject msg = new JSONObject();
            msg.put("t", "wolf".equals(channel) ? "ww_wolf_signal" : "signal");
            msg.put("to", to);
            msg.put("data", data);
            Net.get().send(msg);
        } catch (Exception e) {
            Log.e(TAG, "sendSignal", e);
        }
    }
}
