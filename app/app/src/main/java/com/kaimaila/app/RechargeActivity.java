package com.kaimaila.app;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;
import java.util.UUID;

/**
 * 充值页：展示服务端商品目录。支付通道未配置时明确禁用按钮，
 * 不把“创建订单”或客户端回调伪装成到账。
 */
public final class RechargeActivity extends Activity implements Net.Listener {
    private TextView balance;
    private TextView status;
    private LinearLayout products;
    private boolean configured;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_recharge);
        balance = findViewById(R.id.rechargeBalance);
        status = findViewById(R.id.rechargeStatus);
        products = findViewById(R.id.rechargeProducts);
        findViewById(R.id.rechargeBack).setOnClickListener(v -> finish());
        Net.get().addListener(this);
        renderBalance();
        request("recharge_catalog", null);
        request("wallet_get", null);
    }

    @Override protected void onDestroy() {
        Net.get().removeListener(this);
        super.onDestroy();
    }

    private void request(String type, JSONObject extra) {
        try {
            JSONObject o = extra == null ? new JSONObject() : extra;
            o.put("t", type);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void renderBalance() {
        balance.setText(String.format(Locale.CHINA, "💎 %,d", PlatformManager.get().totalDiamonds()));
    }

    private void renderProducts(JSONArray arr) {
        products.removeAllViews();
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject p = arr.optJSONObject(i);
            if (p == null) continue;
            String id = p.optString("id");
            int fen = p.optInt("priceFen");
            int diamonds = p.optInt("diamonds");
            TextView row = new TextView(this);
            row.setText(String.format(Locale.CHINA, "💎 %d钻石\n¥ %.2f", diamonds, fen / 100.0));
            row.setTextColor(Color.WHITE);
            row.setTextSize(15);
            row.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            row.setGravity(Gravity.CENTER);
            row.setPadding(18, 16, 18, 16);
            row.setBackgroundResource(R.drawable.bg_glass_card);
            row.setEnabled(configured);
            row.setAlpha(configured ? 1f : .55f);
            row.setOnClickListener(v -> {
                String clientOrderId = "app_" + UUID.randomUUID().toString().replace("-", "");
                try {
                    request("recharge_create", new JSONObject().put("productId", id)
                            .put("clientOrderId", clientOrderId));
                } catch (Exception ignored) { }
                status.setText("订单已提交，等待支付渠道确认…");
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.setMargins(0, 0, 0, 10);
            products.addView(row, lp);
        }
    }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("recharge_catalog".equals(t)) {
            configured = m.optBoolean("configured", false);
            renderProducts(m.optJSONArray("products"));
            status.setText(configured ? "支付渠道已连接，选择档位继续" : "支付通道尚未配置，充值暂不可用");
        } else if ("recharge_order".equals(t)) {
            status.setText("订单已创建，完成支付后由服务端自动到账");
        } else if ("recharge_error".equals(t)) {
            status.setText(m.optString("msg", "充值暂不可用"));
        } else if ("wallet".equals(t) || "wallet_exchange_ok".equals(t)) {
            renderBalance();
        }
    }

    @Override public void onOpen() { request("recharge_catalog", null); }
    @Override public void onClosed(String reason) { status.setText("连接已断开，稍后自动重试"); }
    @Override public void onError(String reason) { status.setText("连接异常：" + reason); }
}
