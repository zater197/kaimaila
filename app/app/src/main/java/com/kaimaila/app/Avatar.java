package com.kaimaila.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import android.widget.TextView;

import androidx.core.graphics.drawable.RoundedBitmapDrawable;
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 统一头像渲染：有图片显示圆形图片，没有则回退昵称首字。
 * CACHE 是全局唯一的「用户 id -> 头像」映射：任意协议带回头像都会登记，
 * 任何页面渲染时都能按 id 取到同一张图，避免只有单页更新。
 */
public final class Avatar {
    private static final Map<String, String> CACHE = new ConcurrentHashMap<>();
    private Avatar() { }

    public static void remember(String id, String dataUrl) {
        if (id == null || id.isEmpty() || dataUrl == null || dataUrl.isEmpty()) return;
        CACHE.put(id, dataUrl);
    }

    public static String of(String id) {
        return id == null ? "" : CACHE.getOrDefault(id, "");
    }

    /** 从 Net 收到的任意消息里提取头像，统一登记到全局缓存 */
    public static void rememberFrom(JSONObject m) {
        if (m == null) return;
        switch (m.optString("t", "")) {
            case "hello_ok":
            case "avatar_ok":
            case "profile":
                remember(m.optString("publicId", m.optString("id")), m.optString("avatar"));
                break;
            case "dm":
            case "follow":
            case "chat":
                remember(m.optString("fromPublicId", m.optString("from")), m.optString("fromAvatar"));
                break;
            case "dm_sent":
                // 回执里的 from 是我自己；对方的头像在 peerId/peerAvatar
                remember(m.optString("peerPublicId", m.optString("peerId")), m.optString("peerAvatar"));
                break;
            case "room_joined":
                cacheArray(m.optJSONArray("memberInfos"));
                break;
            case "room_member_joined":
                remember(m.optString("publicId", m.optString("id")), m.optString("avatar"));
                break;
            case "user_list":
            case "room_members":
                cacheArray(m.optJSONArray("users"));
                cacheArray(m.optJSONArray("members"));
                break;
            case "room_seats":
            case "ww_seats":
                cacheArray(m.optJSONArray("seats"));
                cacheArray(m.optJSONArray("players"));
                break;
            case "moment_list":
                cacheArray(m.optJSONArray("moments"));
                break;
            default: break;
        }
    }

    private static void cacheArray(JSONArray arr) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            // 朋友圈动态的 id 是动态本身，作者 id 在 from：优先用 from 登记头像，
            // 否则头像会被存到动态 id 下，作者头像缓存永远为空。
            String uid = o.optString("fromPublicId", o.optString("publicId", o.optString("from")));
            if (uid.isEmpty()) uid = o.optString("id");
            remember(uid, o.optString("avatar"));
        }
    }

    public static void apply(TextView view, JSONObject o) {
        if (view == null) return;
        String name = o == null ? "玩家" : o.optString("name", o.optString("fromName", "玩家"));
        String data = o == null ? "" : o.optString("avatar", o.optString("fromAvatar", ""));
        if (data.isEmpty() && o != null) {
            String owner = o.optString("publicId", o.optString("fromPublicId", o.optString("id")));
            data = of(owner);
        }
        apply(view, name, data);
    }

    public static void apply(TextView view, String dataUrl) {
        apply(view, "玩家", dataUrl);
    }

    public static void apply(TextView view, String name, String dataUrl) {
        if (view == null) return;
        Bitmap bmp = decode(dataUrl);
        if (bmp != null) {
            RoundedBitmapDrawable d = RoundedBitmapDrawableFactory.create(view.getResources(), bmp);
            d.setCircular(true);
            view.setBackground(d);
            view.setText("");
        } else {
            view.setBackgroundResource(R.drawable.dm_green_outline);
            view.setText(initial(name));
        }
    }

    // ---- 座位头像：真人真实头像全程一致，AI 用按座位固定的彩色角色头（不显示字母 A）----
    private static final int[] AI_AVATARS = {
            R.drawable.ai_avatar_0, R.drawable.ai_avatar_1, R.drawable.ai_avatar_2,
            R.drawable.ai_avatar_3, R.drawable.ai_avatar_4, R.drawable.ai_avatar_5,
            R.drawable.ai_avatar_6, R.drawable.ai_avatar_7, R.drawable.ai_avatar_8,
            R.drawable.ai_avatar_9, R.drawable.ai_avatar_10, R.drawable.ai_avatar_11
    };
    private static final String[] AI_EMOJI = {"🐺", "🐰", "👻", "🍑", "🐼", "🐯",
            "🦉", "🦊", "🐨", "🦄", "🐳", "🦁"};

    public static boolean isAi(String id, String name) {
        // 只认服务端生成的 bot_ 前缀 id：真人把昵称改成「AI小可爱」也必须显示自己的头像，
        // 不能再被固定 emoji 覆盖（否则用户改了头像在座位上根本看不到）。
        return id != null && id.startsWith("bot_");
    }

    public static void applySeat(TextView v, String id, String name, String avatar, int seatIdx) {
        if (v == null) return;
        if (isAi(id, name)) {
            int k = Math.max(0, seatIdx) % AI_AVATARS.length;
            v.setBackgroundResource(AI_AVATARS[k]);
            v.setText(AI_EMOJI[k]);
            v.setTextSize(20);
            return;
        }
        String av = avatar;
        if (av == null || av.isEmpty()) av = of(id);
        apply(v, name, av);
    }

    public static Bitmap decode(String dataUrl) {
        if (dataUrl == null || dataUrl.length() < 40 || !dataUrl.startsWith("data:image/")) return null;
        int comma = dataUrl.indexOf(',');
        if (comma < 0) return null;
        try {
            byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
            Bitmap b = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (b == null || b.getWidth() < 8) return null;
            int side = Math.min(b.getWidth(), b.getHeight());
            Bitmap cropped = Bitmap.createBitmap(b, (b.getWidth() - side) / 2,
                    (b.getHeight() - side) / 2, side, side);
            return Bitmap.createScaledBitmap(cropped, 128, 128, true);
        } catch (Exception e) {
            return null;
        }
    }

    private static String initial(String s) {
        return s == null || s.isEmpty() ? "?" : s.substring(0, 1);
    }
}
