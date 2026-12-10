package com.kaimaila.app;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 礼物系统（独立模块，与语音/对话/游戏解耦）。
 *
 * 职责：拉取礼物目录与余额、生成幂等订单号、发起送礼、维护余额快照。
 * 服务端权威定价：客户端只传 giftId/count，价格由服务器目录决定。
 * 网络回包由各页面 Net.Listener 转交给 handleMessage()，用户信息由 Net 全局登记。
 */
public final class GiftManager {
    private static final String TAG = "Gift";

    public static class Gift {
        public final String id, name, emoji, effect, fxStyle;
        public final int price;
        public final boolean free;
        Gift(String id, String name, String emoji, String effect, String fxStyle, int price, boolean free) {
            this.id = id; this.name = name; this.emoji = emoji;
            this.effect = effect; this.fxStyle = fxStyle; this.price = price; this.free = free;
        }
        public String label() { return name + (free ? " · 赠礼券礼物" : " · " + price + "钻"); }
    }

    public interface Listener {
        void onCatalog(List<Gift> gifts, int diamonds, int sent, int received);
        void onGiftResult(boolean ok, String msg, int balance);
        void onGiftReceived(JSONObject broadcast);   // 房间内有人送礼（含自己）
    }

    private final List<Gift> gifts = new ArrayList<>();
    private int diamonds = 0, freeGiftTickets = 0, sent = 0, received = 0;
    private Listener listener;
    private static GiftManager inst;
    /**  pending order：连点/重试复用同一个订单号，服务端幂等去重，不会多扣钻 */
    private String pendingOrderId = null;
    /** 房间页与狼人页会同时把同一条广播转进来，这里按订单号再去重一次，礼物动画只放一遍 */
    private String lastBroadcastOrder = null;
    private long lastBroadcastAt = 0;

    public static synchronized GiftManager get() {
        if (inst == null) inst = new GiftManager();
        return inst;
    }

    public void setListener(Listener l) { listener = l; }
    public List<Gift> gifts() { return gifts; }
    public int diamonds() { return diamonds; }
    public int freeGiftTickets() { return freeGiftTickets; }
    public int sent() { return sent; }
    public int received() { return received; }
    public boolean isPending() { return pendingOrderId != null; }

    /** 请求礼物目录 + 余额 */
    public void requestCatalog() { Net.get().send(new JSONObjectSafe().put("t", "gift_list").get()); }

    /** 请求最新余额 */
    public void requestWallet() { Net.get().send(new JSONObjectSafe().put("t", "wallet_get").get()); }

    /** 送礼：to 可为空（送全房间）；每次生成唯一订单号防重放重复扣款 */
    public void sendGift(Gift gift, String to, int count) {
        sendGiftRequest(gift, to, "", count);
    }

    /** 房间社交目标优先使用开麦号，服务端解析真实 UID。 */
    public void sendGiftPublicId(Gift gift, String toPublicId, int count) {
        sendGiftRequest(gift, "", toPublicId, count);
    }

    private void sendGiftRequest(Gift gift, String to, String toPublicId, int count) {
        if (gift == null || count < 1) return;
        JSONObjectSafe o = new JSONObjectSafe();
        o.put("t", "gift_send");
        o.put("giftId", gift.id);
        if (toPublicId != null && !toPublicId.isEmpty()) o.put("toPublicId", toPublicId);
        else o.put("to", to == null ? "" : to);
        o.put("count", count);
        // 同一笔礼物未回执前复用订单号，避免连点产生两笔真实扣款
        if (pendingOrderId == null) pendingOrderId = UUID.randomUUID().toString();
        o.put("clientOrderId", pendingOrderId);
        final String sent = pendingOrderId;
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            if (sent.equals(pendingOrderId)) pendingOrderId = null;
        }, 8000);
        Net.get().send(o.get());
    }

    /** 由页面的 Net.Listener 转发消息进来 */
    public void handleMessage(JSONObject m) {
        try {
            switch (m.optString("t")) {
                case "gift_catalog": {
                    gifts.clear();
                    JSONArray arr = m.optJSONArray("gifts");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) {
                        JSONObject g = arr.optJSONObject(i);
                        if (g == null) continue;
                        gifts.add(new Gift(
                                g.optString("id"), g.optString("name"),
                                g.optString("emoji"), g.optString("effect", "float"),
                                g.optString("fxStyle", "spark"),
                                g.optInt("price"), g.optBoolean("free", false)));
                    }
                    applyWallet(m.optJSONObject("wallet"));
                    if (listener != null) listener.onCatalog(gifts, diamonds, sent, received);
                    break;
                }
                case "wallet":
                    applyWallet(m.optJSONObject("wallet"));
                    if (listener != null) listener.onCatalog(gifts, diamonds, sent, received);
                    break;
                case "gift_ok": {
                    pendingOrderId = null;
                    int bal = m.optInt("balance", -1);
                    if (bal >= 0) diamonds = bal;
                    int tickets = m.optInt("freeGiftTickets", -1);
                    if (tickets >= 0) freeGiftTickets = tickets;
                    if (listener != null) listener.onGiftResult(true, null, diamonds);
                    break;
                }
                case "gift_broadcast": {
                    // 房间页和游戏页都注册了 Net.Listener，同一条消息会被转发两次；
                    // 按服务端订单 id 去重，避免同一次送礼播放两遍特效/扣两次 UI 计数。
                    String oid = m.optString("id", "");
                    long now = System.currentTimeMillis();
                    if (!oid.isEmpty() && oid.equals(lastBroadcastOrder) && now - lastBroadcastAt < 6000) break;
                    lastBroadcastOrder = oid;
                    lastBroadcastAt = now;
                    // 收礼人收到礼物后主动刷新服务端钱包；客户端不自行计算资产。
                    // 新协议只下发公开开麦号；旧字段仅作升级期兼容，不再由服务端生成。
                    String targetPublicId = m.optString("toPublicId", "");
                    boolean mine = !targetPublicId.isEmpty()
                            ? targetPublicId.equals(Net.get().myPublicId)
                            : m.optString("to", "").equals(Net.get().myId);
                    if (mine) requestWallet();
                    if (listener != null) listener.onGiftReceived(m);
                    break;
                }
                case "err":
                    // 送礼被服务端拒绝时必须立刻释放 pending 订单号，
                    // 否则 8 秒内点另一份礼物会复用旧单号，被服务端当成重复单吞掉。
                    pendingOrderId = null;
                    break;
                default: break;
            }
        } catch (Exception e) {
            Log.e(TAG, "handleMessage", e);
        }
    }

    private void applyWallet(JSONObject w) {
        if (w == null) return;
        diamonds = w.optInt("diamonds", diamonds);
        freeGiftTickets = w.optInt("freeGiftTickets", freeGiftTickets);
        sent = w.optInt("sent", sent);
        received = w.optInt("received", received);
    }

    /** 轻量 JSONObject 包装：避免每处 try-catch put 的噪音 */
    private static class JSONObjectSafe {
        private final JSONObject o = new JSONObject();
        JSONObjectSafe put(String k, Object v) { try { o.put(k, v); } catch (Exception ignored) {} return this; }
        JSONObject get() { return o; }
    }
}
