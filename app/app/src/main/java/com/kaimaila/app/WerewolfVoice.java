package com.kaimaila.app;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.media.MediaPlayer;
import android.text.TextUtils;


/**
 * 狼人杀法官语音提示。
 *
 * 优先播放 App 内置的中文音频（assets/voice/*.wav），这样即使手机没装中文
 * TextToSpeech 引擎也能听到标准播报；内置音频缺失或播放失败时回退到系统 TTS。
 *
 * 设计要点：
 *  - 只播报公开阶段信息，不播报身份、查验结果、狼人密语等私密内容；
 *  - 3 秒内同 key 不重复播，避免服务端重发导致刷屏；
 *  - 使用 MediaPlayer 走 STREAM_MUSIC，和 WebRTC 语音（STREAM_VOICE_CALL）
 *    物理分流，不会把法官提示回声传给队友。
 */
public final class WerewolfVoice {
    private static final String TAG = "WerewolfVoice";
    private static WerewolfVoice inst;

    private final Context app;
    private final java.util.Set<String> assets = new java.util.HashSet<>();
    private MediaPlayer player;
    private String lastKey = "";
    private long lastAt = 0;
    // 播放前记录的媒体音量，stop/完成时恢复，避免被打断后一直保持大音量
    private int restoreVol = -1;

    private WerewolfVoice(Context c) {
        app = c.getApplicationContext();
        // 内置法官播报素材：assets/voice/<key>.wav。
        // 未生成的条目不登记，自动回退系统 TTS，保证全阶段都有声音。
        String[] builtin = { "start", "night", "wolf", "seer", "witch", "dawn",
                "safe", "speech", "vote", "exiled", "hunter", "lastword", "wolfwin", "goodwin" };
        try {
            java.util.Set<String> present = new java.util.HashSet<>(
                    java.util.Arrays.asList(app.getAssets().list("voice")));
            for (String k : builtin) if (present.contains(k + ".wav")) assets.add(k);
        } catch (Exception e) {
            android.util.Log.w(TAG, "list voice assets failed: " + e.getMessage());
        }
        android.util.Log.i(TAG, "builtin voice prompts: " + assets.size() + "/" + builtin.length);
    }

    public static synchronized WerewolfVoice init(Context c) {
        if (inst == null) inst = new WerewolfVoice(c);
        return inst;
    }

    public static synchronized WerewolfVoice get() {
        return inst;
    }

    /** 服务端 ww_prompt 的 act → 内置音频 key。投票/放逐看告示牌即可，不语音提醒 */
    public boolean playForAct(String act) {
        if (TextUtils.isEmpty(act)) return false;
        switch (act) {
            case "kill": return play("wolf");
            case "check": return play("seer");
            case "witch": return play("witch");
            case "hunt": return play("hunter");
            case "lastword": return play("lastword");
            // vote / exiled 刻意不播：玩家看阶段公告牌，避免夜间/投票时语音刷屏
            default: return false;
        }
    }

    /** 从公开系统播报文案识别该播哪一段法官语音；返回 true 表示已用内置音频播放 */
    public boolean playForText(String text) {
        if (TextUtils.isEmpty(text)) return false;
        String t = text;
        if (t.contains("身份已随机分配") || t.contains("查看自己的身份")) return play("start");
        if (t.contains("请闭眼")) return play("night");
        if (t.contains("狼人请睁眼")) return play("wolf");
        if (t.contains("预言家请睁眼") || t.contains("查验结果")) return play("seer");
        if (t.contains("女巫请睁眼") || t.contains("药水")) return play("witch");
        if (t.contains("平安夜")) return play("safe");
        if (t.contains("天亮了")) return play("dawn");
        // 投票 / 放逐 / 发言：看告示牌即可，不语音提醒
        if (t.contains("狼人获胜")) return play("wolfwin");
        if (t.contains("好人获胜")) return play("goodwin");
        if (t.contains("遗言")) return play("lastword");
        if (t.contains("开枪")) return play("hunter");
        return false;
    }

    /** 播放内置音频；没有素材或播放失败返回 false，让调用方回退系统 TTS */
    public boolean play(String key) {
        if (TextUtils.isEmpty(key) || !assets.contains(key)) return false;
        long now = System.currentTimeMillis();
        if (key.equals(lastKey) && now - lastAt < 3000) return true; // 已处理，别再让 TTS 念一遍
        lastKey = key; lastAt = now;
        try {
            stop();
            player = new MediaPlayer();
            AssetFileDescriptor afd = app.getAssets().openFd("voice/" + key + ".wav");
            player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            afd.close();
            // 法官播报走媒体流，并显式请求音频焦点：避免被 WebRTC 通话压成静音。
            // 用 SONIFICATION 用法，系统不会因语音通话把它彻底淡出。
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP) {
                android.media.AudioAttributes attrs = new android.media.AudioAttributes.Builder()
                        .setUsage(android.media.AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                        .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                player.setAudioAttributes(attrs);
            } else {
                player.setAudioStreamType(android.media.AudioManager.STREAM_MUSIC);
            }
            player.setVolume(1f, 1f);
            // 把媒体音量临时推到足够大（保留原值，播放结束后恢复），解决手机媒体音量过低听不到
            android.media.AudioManager am =
                    (android.media.AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            final int prevVol = am != null ? am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC) : 0;
            final int maxVol = am != null ? am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC) : 0;
            restoreVol = prevVol;
            if (am != null && maxVol > 0) {
                int target = Math.max(prevVol, (int) Math.ceil(maxVol * 0.75f));
                try { am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, target, 0); } catch (Exception ignored) { }
            }
            if (am != null) {
                try { am.requestAudioFocus(null, android.media.AudioManager.STREAM_MUSIC,
                        android.media.AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK); } catch (Exception ignored) { }
            }
            player.setOnCompletionListener(mp -> {
                try { mp.release(); } catch (Exception ignored) { }
                if (player == mp) player = null;
                restoreMediaVolume();
            });
            player.setOnErrorListener((mp, what, extra) -> false);
            player.prepare();
            player.start();
            return true;
        } catch (Exception e) {
            stop();
            lastKey = ""; // 播放失败才允许 TTS 回退
            return false;
        }
    }

    /** 恢复播放前记录的媒体音量（只恢复一次） */
    private void restoreMediaVolume() {
        if (restoreVol < 0) return;
        try {
            android.media.AudioManager am =
                    (android.media.AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) am.setStreamVolume(android.media.AudioManager.STREAM_MUSIC, restoreVol, 0);
        } catch (Exception ignored) { }
        restoreVol = -1;
    }

    public void stop() {
        try {
            if (player != null) {
                if (player.isPlaying()) player.stop();
                player.release();
            }
        } catch (Exception ignored) { }
        player = null;
        restoreMediaVolume();
    }

    public void shutdown() {
        stop();
        inst = null;
    }
}
