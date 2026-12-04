package com.kaimaila.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/** 红点：服务端统一下发 + 本地缓存（断网读缓存），按优先级显示 */
public final class ReddotManager implements Net.Listener {
    private static ReddotManager inst;
    private final SharedPreferences sp;
    private JSONObject dots = new JSONObject();
    private long fetchedAt = 0;

    private ReddotManager(Context c) {
        sp = c.getSharedPreferences("kaimaila_reddot", Context.MODE_PRIVATE);
        String cached = sp.getString("dots", "");
        try { if (!cached.isEmpty()) dots = new JSONObject(cached); } catch (Exception ignored) { }
    }

    public static synchronized ReddotManager get(Context c) {
        if (inst == null) inst = new ReddotManager(c.getApplicationContext());
        return inst;
    }

    public void refresh() {
        Net.get().addListener(this);
        Net.get().send(new JSONObject() {{ try { put("t", "reddot_get_all"); } catch (Exception ignored) { } }});
    }

    /** show + 未过期 */
    public boolean show(String key) {
        JSONObject d = dots.optJSONObject(key);
        if (d == null) return false;
        if (!d.optBoolean("show", false)) return false;
        long exp = d.optLong("expiresAt", 0);
        return exp == 0 || System.currentTimeMillis() < exp;
    }

    public int count(String key) {
        JSONObject d = dots.optJSONObject(key);
        return d == null ? 0 : d.optInt("count", 0);
    }

    @Override public void onMessage(JSONObject m) {
        if (!"reddot_all".equals(m.optString("t"))) return;
        JSONObject d = m.optJSONObject("dots");
        if (d != null) {
            dots = d; fetchedAt = m.optLong("at", System.currentTimeMillis());
            sp.edit().putString("dots", d.toString()).putLong("at", fetchedAt).apply();
        }
    }
    @Override public void onOpen() { refresh(); }
    @Override public void onClosed(String r) { }
    @Override public void onError(String r) { }
}
