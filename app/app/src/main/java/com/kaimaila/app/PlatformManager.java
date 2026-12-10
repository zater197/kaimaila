package com.kaimaila.app;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 平台变现系统数据层（单例）。
 * 缓存服务端下发的身份资产：双币/三重等级/称号/亲密值/粉丝团/守护/房间等级。
 * 只负责收发协议与缓存；UI 由各页面自行订阅 Net 消息刷新（避免跨页回调链）。
 */
public final class PlatformManager {
    private static final String TAG = "PlatformMgr";
    private static PlatformManager inst;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());

    public JSONObject profile = new JSONObject();       // 我的身份资产
    public boolean homeLoaded = false;                   // 至少收到一次服务端权威主页快照
    public JSONObject roomLevel = new JSONObject();     // 当前房间等级
    public JSONObject fans = new JSONObject();          // 我的粉丝团数据
    public JSONObject intimacy = new JSONObject();      // 最近查询的亲密值
    public JSONArray guards = new JSONArray();          // 我的守护关系
    public JSONObject wallet = new JSONObject();        // 钻石钱包
    public JSONArray missions = new JSONArray();        // 每日任务
    public JSONArray activities = new JSONArray();      // 运营活动（服务端读模型）
    public JSONObject chest = new JSONObject();         // 30天宝箱进度
    public JSONObject family = new JSONObject();        // 当前联盟任务/签到/联盟币
    public int tomorrowReward = 0;                      // 明日签到奖励预览

    public interface Listener { void onPlatformData(); }
    private final java.util.List<Listener> listeners = new java.util.ArrayList<>();

    public static synchronized PlatformManager get() {
        if (inst == null) inst = new PlatformManager();
        return inst;
    }

    public void addListener(Listener l) { synchronized (listeners) { if (l != null && !listeners.contains(l)) listeners.add(l); } }
    public void removeListener(Listener l) { synchronized (listeners) { listeners.remove(l); } }

    /** 请求全量身份数据（进 App / 进成长中心时调用） */
    public void refresh() {
        send("platform_home", null);
        send("wallet_get", null);
        send("activity_home", null);
    }

    public void activityGet(String activityId) {
        try { send("activity_get", new JSONObject().put("activityId", activityId)); }
        catch (Exception ignored) { }
    }

    public void activityClaim(String activityId, String taskId) {
        try { send("activity_claim", new JSONObject().put("activityId", activityId).put("taskId", taskId)
                .put("requestId", requestId("activity_claim"))); }
        catch (Exception ignored) { }
    }

    public void activityDraw(String activityId) {
        try { send("activity_draw", new JSONObject().put("activityId", activityId)
                .put("requestId", requestId("activity_draw"))); }
        catch (Exception ignored) { }
    }

    private String requestId(String prefix) {
        return prefix + "_" + java.util.UUID.randomUUID().toString().replace("-", "");
    }

    /** 领取每日任务奖励（服务端校验完成状态，奖励进限时钻桶） */
    public void claimMission(String key) {
        JSONObject o = new JSONObject();
        try { o.put("key", key).put("requestId", requestId("mission_claim")); } catch (Exception ignored) { }
        send("mission_claim", o);
    }

    /** 领取签到宝箱：tier=small(每7天) / big(每30天)，服务端校验幂等 */
    public void claimChest(String tier) {
        JSONObject o = new JSONObject();
        try { o.put("tier", tier).put("requestId", requestId("chest_claim")); } catch (Exception ignored) { }
        send("chest_claim", o);
    }

    private void send(String t, JSONObject extra) {
        JSONObject o = new JSONObject();
        try {
            o.put("t", t);
            if (extra != null) {
                java.util.Iterator<String> it = extra.keys();
                while (it.hasNext()) { String k = it.next(); o.put(k, extra.get(k)); }
            }
        } catch (Exception ignored) { }
        Net.get().send(o);
    }

    /** 处理平台相关消息，返回 true 表示已处理 */
    public boolean onMessage(JSONObject m) {
        String t = m.optString("t");
        try {
            switch (t) {
                case "platform_home": {
                    homeLoaded = true;
                    JSONObject p = m.optJSONObject("profile"); if (p != null) profile = p;
                    JSONObject r = m.optJSONObject("room"); if (r != null) roomLevel = r;
                    JSONObject f = m.optJSONObject("fans"); if (f != null) fans = f;
                    JSONArray g = m.optJSONArray("guards"); if (g != null) guards = g;
                    JSONArray ms = m.optJSONArray("missions"); missions = ms == null ? new JSONArray() : ms;
                    JSONObject c = m.optJSONObject("chest"); if (c != null) chest = c;
                    JSONObject fy = m.optJSONObject("family"); if (fy != null) family = fy;
                    tomorrowReward = m.optInt("tomorrowReward", 0);
                    notifyListeners();
                    return true;
                }
                case "wallet": {
                    wallet = m.optJSONObject("wallet");
                    if (wallet == null) wallet = new JSONObject();
                    notifyListeners();
                    return true;
                }
                case "activity_home": {
                    JSONArray a = m.optJSONArray("activities");
                    if (a != null) activities = a;
                    notifyListeners();
                    return true;
                }
                case "activity_get":
                    notifyListeners();
                    return true;
                case "activity_claim_ok":
                case "activity_draw_ok":
                    refresh();
                    return true;
                case "wallet_exchange_ok": {
                    int gold = m.optInt("gold", 0);
                    try { profile.put("gold", gold); } catch (Exception ignored) { }
                    notifyListeners();
                    return true;
                }
                case "gift_ok": {
                    refresh(); // 送礼改变 VIP/人气/房间经验，重新拉取
                    return true;
                }
                case "intimacy": {
                    intimacy = m;
                    notifyListeners();
                    return true;
                }
                case "chest_claim_ok":
                case "free_gift_claim_ok":
                case "sign_ok":
                case "sign_resign_ok":
                case "fans_join_ok":
                case "fans_sign_ok":
                case "title_wear_ok":
                case "noble_open_ok":
                case "guard_set_ok":
                case "mentor_apply_ok":
                case "mentor_complete_ok":
                case "family_create_ok":
                case "family_join_ok":
                case "family_sign_ok":
                case "family_spin_ok":
                case "intimacy_signin_ok": {
                    refresh(); // 关键资产变更后刷新，确保金币/等级/称号不滞后
                    return true;
                }
                default: return false;
            }
        } catch (Exception e) {
            Log.w(TAG, "onMessage " + t + ": " + e.getMessage());
            return false;
        }
    }

    private void notifyListeners() {
        main.post(() -> {
            synchronized (listeners) {
                for (Listener l : new java.util.ArrayList<>(listeners)) {
                    try { l.onPlatformData(); } catch (Exception ignored) { }
                }
            }
        });
    }

    // ---- 展示辅助（服务端权威数值，客户端只做格式化） ----
    public int vip() { return profile.optInt("vip", 0); }
    public int popularity() { return profile.optInt("popularity", 0); }
    public int glory() { return profile.optInt("glory", 0); }
    public int gold() { return profile.optInt("gold", 0); }
    public boolean noble() { return profile.optBoolean("noble", false); }
    public String wearing(String zone) {
        JSONObject w = profile.optJSONObject("wearing");
        return w == null ? "" : w.optString(zone, "");
    }
    public int roomLv() { return roomLevel.optInt("level", 0); }
    public int diamonds() { return wallet.optInt("diamonds", 0); }
    public int expirable() { return wallet.optInt("expirable", 0); }
    public int giftIncomeDiamonds() { return wallet.optInt("giftIncomeDiamonds", 0); }
    public int totalDiamonds() { return diamonds() + expirable(); }
    public long expireAt() { return wallet.optLong("expireAt", 0); }

    // ---- 协议快捷方法（全部触屏按钮调用） ----
    public void sign() {
        try { send("sign_do", new JSONObject().put("requestId", requestId("sign_do"))); }
        catch (Exception ignored) { send("sign_do", null); }
    }
    public void signReSign(int streak) {
        try { send("sign_resign", new JSONObject().put("streak", streak)
                .put("requestId", requestId("sign_resign"))); }
        catch (Exception ignored) {}
    }
    public void exchange(int diamonds) {
        try { send("wallet_exchange", new JSONObject().put("diamonds", diamonds)
                .put("clientOrderId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) {}
    }
    public void fansJoin() { send("fans_join", null); }
    public void fansSign() { send("fans_sign", null); }
    public void intimacyGet(String publicId) { try { send("intimacy_get", new JSONObject().put("publicId", publicId)); } catch (Exception ignored) {} }
    public void intimacySignin(String publicId) { try { send("intimacy_signin", new JSONObject().put("publicId", publicId)); } catch (Exception ignored) {} }
    public void titleWear(String zone, String title) {
        try { send("title_wear", new JSONObject().put("zone", zone).put("title", title)); } catch (Exception ignored) {}
    }
    public void nobleOpen() {
        try { send("noble_open", new JSONObject().put("clientOrderId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) {}
    }
    public void guardSet(String publicId, int days) {
        try { send("guard_set", new JSONObject().put("publicId", publicId).put("days", days)
                .put("clientOrderId", java.util.UUID.randomUUID().toString())); } catch (Exception ignored) {}
    }
    public void mentorApply(String publicId) { try { send("mentor_apply", new JSONObject().put("publicId", publicId)); } catch (Exception ignored) {} }
    public void mentorAccept(String publicId) { try { send("mentor_accept", new JSONObject().put("publicId", publicId)); } catch (Exception ignored) {} }
    public void mentorComplete(String publicId) { try { send("mentor_complete", new JSONObject().put("publicId", publicId)); } catch (Exception ignored) {} }
    public void familyCreate(String name) { try { send("family_create", new JSONObject().put("name", name).put("requestId", java.util.UUID.randomUUID().toString())); } catch (Exception ignored) {} }
    public void familyJoin(String id) { try { send("family_join", new JSONObject().put("familyId", id).put("requestId", java.util.UUID.randomUUID().toString())); } catch (Exception ignored) {} }
    public void familyMemberAction(String familyId, String action, String targetPublicId) {
        try { send("family_member_action", new JSONObject().put("familyId", familyId).put("action", action)
                .put("targetPublicId", targetPublicId).put("requestId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) {}
    }
    public void claimFreeGift() { send("free_gift_claim", null); }
    public void familyHome() { send("family_home", null); }
    public void familySign() {
        try { send("family_sign", new JSONObject().put("requestId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) {}
    }
    public void familySpin() {
        try { send("family_spin", new JSONObject().put("clientOrderId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) {}
    }
}
