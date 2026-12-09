package com.kaimaila.app;

import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 我的装扮：目录、购买、穿戴统一走服务端协议；本地只负责筛选和渲染。
 */
public class WardrobeActivity extends AppCompatActivity implements Net.Listener {
    private LinearLayout slots;
    private LinearLayout items;
    private TextView balance;
    private String activeSlot = "";
    private JSONArray latestItems = new JSONArray();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_wardrobe);
        EdgeToEdgeHelper.apply(this);
        slots = findViewById(R.id.wardrobeSlots);
        items = findViewById(R.id.wardrobeItems);
        balance = findViewById(R.id.wardrobeBalance);
        findViewById(R.id.wardrobeBack).setOnClickListener(v -> finish());
        runOnUiThread(this::renderBalance);
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        requestCatalog();
        PlatformManager.get().refresh();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        super.onPause();
    }

    private void requestCatalog() {
        try { Net.get().send(new JSONObject().put("t", "asset_catalog")); }
        catch (Exception ignored) { }
    }

    private void renderBalance() {
        PlatformManager pm = PlatformManager.get();
        balance.setText("💎 " + pm.totalDiamonds());
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private TextView chip(String text, boolean selected) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setGravity(Gravity.CENTER);
        view.setTextSize(12);
        view.setTextColor(Color.parseColor(selected ? "#111114" : "#20BFA9"));
        view.setPadding(dp(14), dp(8), dp(14), dp(8));
        view.setBackgroundResource(selected ? R.drawable.dm_green_btn : R.drawable.dm_green_outline);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(40));
        lp.setMargins(0, 0, dp(8), 0);
        view.setLayoutParams(lp);
        return view;
    }

    private void render(JSONObject data) {
        if (data == null) return;
        latestItems = data.optJSONArray("items");
        if (latestItems == null) latestItems = new JSONArray();
        slots.removeAllViews();
        TextView all = chip("全部", activeSlot.isEmpty());
        all.setOnClickListener(v -> { activeSlot = ""; render(data); });
        slots.addView(all);
        JSONArray slotData = data.optJSONArray("slots");
        if (slotData != null) for (int i = 0; i < slotData.length(); i++) {
            JSONObject slot = slotData.optJSONObject(i);
            if (slot == null) continue;
            final String id = slot.optString("id");
            TextView tab = chip(slot.optString("name", id), id.equals(activeSlot));
            tab.setOnClickListener(v -> { activeSlot = id; render(data); });
            slots.addView(tab);
        }
        items.removeAllViews();
        for (int i = 0; i < latestItems.length(); i++) {
            JSONObject item = latestItems.optJSONObject(i);
            if (item == null || (!activeSlot.isEmpty() && !activeSlot.equals(item.optString("slot")))) continue;
            items.addView(assetRow(item));
        }
        renderBalance();
    }

    private View assetRow(JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setPadding(dp(12), dp(10), dp(10), dp(10));
        card.setBackgroundResource(R.drawable.dm_card);
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(-1, -2);
        cardLp.setMargins(0, 0, 0, dp(8));
        card.setLayoutParams(cardLp);

        TextView icon = new TextView(this);
        icon.setText(item.optString("icon", "✦"));
        icon.setGravity(Gravity.CENTER);
        icon.setTextSize(24);
        icon.setTextColor(Color.parseColor("#FFD166"));
        card.addView(icon, new LinearLayout.LayoutParams(dp(48), dp(48)));

        LinearLayout text = new LinearLayout(this);
        text.setOrientation(LinearLayout.VERTICAL);
        text.setPadding(dp(10), 0, dp(8), 0);
        TextView name = new TextView(this);
        name.setText(item.optString("name", "装扮"));
        name.setTextColor(Color.parseColor("#F6F7FB"));
        name.setTextSize(14);
        name.setMaxLines(1);
        TextView desc = new TextView(this);
        String detail = item.optString("description", "") + " · " + item.optString("slotName", "装扮");
        if (!item.optBoolean("available", true)) detail += " · 已下架，仅可保留/卸下";
        desc.setText(detail);
        desc.setTextColor(Color.parseColor("#8190AB"));
        desc.setTextSize(11);
        desc.setMaxLines(1);
        text.addView(name);
        text.addView(desc, new LinearLayout.LayoutParams(-1, -2));
        card.addView(text, new LinearLayout.LayoutParams(0, -2, 1f));

        TextView action = new TextView(this);
        boolean owned = item.optBoolean("owned");
        boolean wearing = item.optBoolean("wearing");
        boolean available = item.optBoolean("available", true);
        if (wearing) {
            action.setText("卸下");
            action.setTextColor(Color.parseColor("#8190AB"));
            action.setOnClickListener(v -> sendWear(item.optString("slot"), ""));
        } else if (!available) {
            action.setText("已下架");
            action.setTextColor(Color.parseColor("#65718A"));
            action.setEnabled(false);
        } else if (owned) {
            action.setText("穿戴");
            action.setTextColor(Color.parseColor("#111114"));
            action.setBackgroundResource(R.drawable.dm_green_btn);
            action.setOnClickListener(v -> sendWear(item.optString("slot"), item.optString("id")));
        } else {
            action.setText(item.optInt("price", 0) == 0 ? "领取" : "购买\n" + item.optInt("price") + "💎");
            action.setTextColor(Color.parseColor("#20BFA9"));
            action.setBackgroundResource(R.drawable.dm_green_outline);
            action.setOnClickListener(v -> sendBuy(item.optString("id")));
        }
        action.setGravity(Gravity.CENTER);
        action.setTextSize(11);
        action.setMinWidth(dp(64));
        action.setMinHeight(dp(40));
        action.setPadding(dp(7), dp(5), dp(7), dp(5));
        card.addView(action);
        return card;
    }

    private void sendBuy(String id) {
        try { Net.get().send(new JSONObject().put("t", "asset_buy").put("assetId", id)
                .put("clientOrderId", java.util.UUID.randomUUID().toString())); }
        catch (Exception ignored) { }
    }

    private void sendWear(String slot, String id) {
        try { Net.get().send(new JSONObject().put("t", "asset_wear").put("slot", slot).put("assetId", id)); }
        catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject message) {
        PlatformManager.get().onMessage(message);
        String type = message.optString("t");
        if ("asset_catalog".equals(type) || "asset_inventory".equals(type)) {
            runOnUiThread(() -> render(message));
        } else if ("asset_buy_ok".equals(type)) {
            PlatformManager.get().refresh();
            runOnUiThread(() -> { render(message); toast("装扮已加入库存"); });
        } else if ("asset_wear_ok".equals(type)) {
            runOnUiThread(() -> { render(message); toast("穿戴已同步"); });
        } else if ("err".equals(type) && ("asset_buy_failed".equals(message.optString("code"))
                || "asset_wear_failed".equals(message.optString("code")))) {
            runOnUiThread(() -> toast(message.optString("msg", "装扮操作失败")));
        }
        runOnUiThread(this::renderBalance);
    }

    @Override public void onOpen() { requestCatalog(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }
    private void toast(String value) { android.widget.Toast.makeText(this, value, android.widget.Toast.LENGTH_SHORT).show(); }
}
