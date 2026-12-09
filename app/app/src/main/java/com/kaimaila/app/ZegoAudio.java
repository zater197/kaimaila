package com.kaimaila.app;

import android.content.Context;

/**
 * 语音供应商兼容接口。
 *
 * 当前产品统一使用 VoiceManager(WebRTC) + 自建服务端信令，房间权限、麦位
 * 状态和临时 TURN 凭证都由服务端决定。这里保留旧调用面的空适配器，避免
 * 房间页面大范围改动；不再引入厂商 SDK，也不再接受或持久化厂商凭证。
 */
public final class ZegoAudio {
    private static volatile ZegoAudio instance;

    public interface LevelListener { void onLevel(int level); }
    private volatile LevelListener levelListener;

    private ZegoAudio(Context ctx) { }

    public static synchronized ZegoAudio get(Context ctx) {
        if (instance == null) instance = new ZegoAudio(ctx);
        return instance;
    }

    public static float getLastLevel() { return 0f; }
    public void setLevelListener(LevelListener listener) { levelListener = listener; }

    /** 返回 false，让调用方继续使用服务端权威的 VoiceManager(WebRTC)。 */
    public synchronized boolean start(String roomId, String userId, String userName) { return false; }
    public synchronized void setMicEnabled(boolean on) { }
    public synchronized void setSpeakerOn(boolean on) { }
    public synchronized boolean isStarted() { return false; }
    public synchronized void stop() { levelListener = null; }
}
