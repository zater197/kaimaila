package com.kaimaila.app;

import android.util.Log;

import org.json.JSONObject;

/**
 * 对话系统（独立模块，与礼物/语音/游戏解耦）。
 *
 * 统一三条文本管道，全部经 Net 单例收发，页面只管渲染：
 *  1. 房间公聊：房间内所有人可见。
 *  2. 私聊 DM：点对点，服务器转发（social.js 的 dm_send/dm）。
 *  3. 狼人密语：仅存活狼人可见（ww_wolf_chat），服务端身份隔离。
 *
 * 发送带本地节流（1 秒最多 8 条），避免用户狂点造成刷屏；
 * 真正限流仍以服务端为准。礼物消息走 GiftManager，不进这里。
 */
public final class ChatManager {
    private static final String TAG = "Chat";
    private static final long MIN_INTERVAL_MS = 120;
    private long lastSendAt = 0;
    private static ChatManager inst;

    public static synchronized ChatManager get() {
        if (inst == null) inst = new ChatManager();
        return inst;
    }

    /** 房间公聊 */
    public boolean sendRoom(String text) {
        text = safe(text);
        if (text.isEmpty()) return false;
        if (!throttle()) return false;
        Net.get().send(new JSONObjectSafe().put("t", "chat").put("text", text).get());
        return true;
    }

    /** 狼人发言（白天公开，走游戏裁判通道） */
    public boolean sendWolfSpeak(String text) {
        text = safe(text);
        if (text.isEmpty()) return false;
        if (!throttle()) return false;
        Net.get().send(new JSONObjectSafe().put("t", "ww_speak").put("text", text).get());
        return true;
    }

    /** 狼人密语（夜间私密，仅狼人可见） */
    public boolean sendWolfSecret(String text) {
        text = safe(text);
        if (text.isEmpty()) return false;
        if (!throttle()) return false;
        Net.get().send(new JSONObjectSafe().put("t", "ww_wolf_chat").put("text", text).get());
        return true;
    }

    /** 私聊 DM */
    public boolean sendDirect(String toUid, String text) {
        text = safe(text);
        if (text.isEmpty() || toUid == null || toUid.isEmpty()) return false;
        if (!throttle()) return false;
        Net.get().send(new JSONObjectSafe()
                .put("t", "dm_send").put("to", toUid).put("text", text).get());
        return true;
    }

    private String safe(String s) {
        if (s == null) return "";
        s = s.trim();
        return s.length() > 200 ? s.substring(0, 200) : s;
    }

    private boolean throttle() {
        long now = System.currentTimeMillis();
        if (now - lastSendAt < MIN_INTERVAL_MS) return false;
        lastSendAt = now;
        return true;
    }

    private static class JSONObjectSafe {
        private final JSONObject o = new JSONObject();
        JSONObjectSafe put(String k, Object v) { try { o.put(k, v); } catch (Exception ignored) {} return this; }
        JSONObject get() { return o; }
    }
}
