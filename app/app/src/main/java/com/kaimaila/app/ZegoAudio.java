package com.kaimaila.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.TextUtils;
import android.util.Log;

import im.zego.zegoexpress.ZegoExpressEngine;
import im.zego.zegoexpress.callback.IZegoEventHandler;
import im.zego.zegoexpress.constants.ZegoScenario;
import im.zego.zegoexpress.constants.ZegoUpdateType;
import im.zego.zegoexpress.entity.ZegoEngineProfile;
import im.zego.zegoexpress.entity.ZegoRoomConfig;
import im.zego.zegoexpress.entity.ZegoStream;
import im.zego.zegoexpress.entity.ZegoUser;

import java.util.ArrayList;

/**
 * ZEGO 实时语音可选增强层。
 *
 * 设计原则：
 * 1. AppID / AppSign 不写死在代码里，运行时从 SharedPreferences 读取（由用户在设置界面填写）。
 * 2. 未配置凭证时 isConfigured() 返回 false，本类所有方法都是空操作，
 *    现有 VoiceManager(WebRTC) 语音链路完全不受影响。
 * 3. 只负责真实音频传输：登录房间后自己推流，房间内其他人推流时自动拉流。
 *    房间/座位/狼人杀阶段逻辑仍走 App 自己的 Node 服务端。
 */
public final class ZegoAudio {
    private static final String TAG = "ZegoAudio";
    private static final String PREFS = "zego_config";
    private static final String KEY_APP_ID = "zego_app_id";
    private static final String KEY_APP_SIGN = "zego_app_sign";

    private static volatile ZegoAudio instance;
    private static volatile String lastStatus = "未启动";
    private static volatile float lastLevel = 0f;

    /** 本地采集音量回调，供 UI 显示"我在说话"；level 为 0~100 */
    public interface LevelListener { void onLevel(int level); }
    private volatile LevelListener levelListener;
    public void setLevelListener(LevelListener l) { levelListener = l; }
    public static float getLastLevel() { return lastLevel; }

    private final Context appCtx;

    /** 最近一次启动结果，供设置界面显示，便于确认 ZEGO 是否真正生效 */
    public static String getLastStatus() { return lastStatus; }

    private ZegoExpressEngine engine;
    private String roomId;
    private String userId;
    private boolean started;
    private boolean micEnabled = true;

    private ZegoAudio(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
    }

    public static synchronized ZegoAudio get(Context ctx) {
        if (instance == null) instance = new ZegoAudio(ctx);
        return instance;
    }

    // ---------------------------------------------------------------- 凭证（不写死）
    public static void saveCredentials(Context ctx, long appId, String appSign) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        sp.edit().putString(KEY_APP_ID, String.valueOf(appId))
                .putString(KEY_APP_SIGN, appSign == null ? "" : appSign.trim()).apply();
    }

    public static long getAppId(Context ctx) {
        String v = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_APP_ID, "");
        try { return TextUtils.isEmpty(v) ? 0L : Long.parseLong(v.trim()); }
        catch (NumberFormatException e) { return 0L; }
    }

    public static String getAppSign(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_APP_SIGN, "");
    }

    public static boolean isConfigured(Context ctx) {
        return getAppId(ctx) != 0L && !TextUtils.isEmpty(getAppSign(ctx));
    }

    public static void clearCredentials(Context ctx) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
    }

    // ---------------------------------------------------------------- 引擎生命周期
    /** 未配置凭证时静默返回 false；配置好才真正启用 ZEGO。 */
    public synchronized boolean start(String roomId, String userId, String userName) {
        if (!isConfigured(appCtx)) {
            lastStatus = "未配置凭证（使用 WebRTC）";
            Log.w(TAG, "ZEGO 未配置凭证，跳过（继续使用现有 WebRTC 语音）");
            return false;
        }
        if (started) { lastStatus = "已启用"; return true; }

        this.roomId = roomId;
        this.userId = userId;

        ZegoEngineProfile profile = new ZegoEngineProfile();
        profile.appID = getAppId(appCtx);
        profile.appSign = getAppSign(appCtx);
        profile.scenario = ZegoScenario.BROADCAST;
        profile.application = (android.app.Application) appCtx;

        try {
        engine = ZegoExpressEngine.createEngine(profile, new IZegoEventHandler() {
            @Override
            public void onRoomStreamUpdate(String roomID, ZegoUpdateType updateType,
                                           ArrayList<ZegoStream> streamList,
                                           org.json.JSONObject extendedData) {
                if (engine == null || streamList == null) return;
                for (ZegoStream s : streamList) {
                    if (updateType == ZegoUpdateType.ADD) {
                        engine.startPlayingStream(s.streamID);
                    } else if (updateType == ZegoUpdateType.DELETE) {
                        engine.stopPlayingStream(s.streamID);
                    }
                }
            }

            /** 本地麦克风音量（0~100），驱动"我在说话"光圈与音量条 */
            @Override
            public void onCapturedSoundLevelUpdate(float soundLevel) {
                lastLevel = soundLevel;
                LevelListener l = levelListener;
                if (l != null) {
                    try { l.onLevel(Math.round(soundLevel)); } catch (Exception ignored) { }
                }
            }
        });

        ZegoRoomConfig cfg = new ZegoRoomConfig();
        cfg.isUserStatusNotify = true;
        engine.loginRoom(roomId, new ZegoUser(userId, userName), cfg);

        // 只推一条本房间的音频流；WebRTC 那条继续走自己的服务端，互不干扰
        engine.startPublishingStream(roomId + "_" + userId + "_audio");
        engine.muteMicrophone(!micEnabled); // SDK 参数是"是否静音"，与 micEnabled 相反
        // 音量监听：用 ZEGO 自己采集的电平驱动光圈，避免第三方 AudioRecord 抢麦克风
        engine.startSoundLevelMonitor();
        // 耳返：让你能听到自己的声音（戴耳机时效果最好，外放可能轻微回声）
        engine.enableHeadphoneMonitor(true);
        started = true;
        lastStatus = "已启用（房间 " + roomId + "）";
        Log.i(TAG, "ZEGO 已启用 room=" + roomId + " user=" + userId);
        return true;
        } catch (Throwable t) {
            lastStatus = "启动失败：" + String.valueOf(t.getMessage());
            Log.e(TAG, "ZEGO start failed", t);
            engine = null;
            return false;
        }
    }

    public synchronized void setMicEnabled(boolean on) {
        micEnabled = on;
        if (started && engine != null) engine.muteMicrophone(!on);
    }

    public synchronized void setSpeakerOn(boolean on) {
        if (started && engine != null) engine.muteSpeaker(!on);
    }

    public synchronized boolean isStarted() { return started; }

    public synchronized void stop() {
        if (!started || engine == null) return;
        try {
            engine.stopSoundLevelMonitor();
            engine.enableHeadphoneMonitor(false);
            engine.stopPublishingStream();
            engine.logoutRoom(roomId);
            ZegoExpressEngine.destroyEngine(null);
        } catch (Throwable t) {
            Log.w(TAG, "stop error", t);
        } finally {
            engine = null;
            started = false;
            roomId = null;
            userId = null;
        }
    }
}
