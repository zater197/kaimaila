package com.kaimaila.app;

import android.app.AlertDialog;
import android.content.DialogInterface;
import android.graphics.Typeface;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.UUID;

/**
 * 关系拍卖公开页：只显示服务端公开投影，金额和钱包都由服务端校验。
 * 支付尚未接入，本页使用现有测试钱包验证冻结/出价闭环。
 */
public class RelationAuctionActivity extends AppCompatActivity implements Net.Listener {
    private LinearLayout list, empty;
    private TextView result;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_relation_auction);
        EdgeToEdgeHelper.apply(this);
        list = findViewById(R.id.auctionList);
        empty = findViewById(R.id.auctionEmpty);
        result = findViewById(R.id.auctionResult);
        findViewById(R.id.auctionBack).setOnClickListener(v -> finish());
        findViewById(R.id.auctionRefresh).setOnClickListener(v -> request());
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        request();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        super.onPause();
    }

    private void request() {
        if (!Net.get().isOpen()) { toast("服务器未连接，稍后重试"); return; }
        try { Net.get().send(new JSONObject().put("t", "auction_list")); }
        catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject message) {
        String type = message.optString("t");
        if ("auction_list".equals(type)) {
            runOnUiThread(() -> render(message.optJSONArray("auctions")));
        } else if ("auction_bid_ok".equals(type)) {
            runOnUiThread(() -> {
                JSONObject auction = message.optJSONObject("auction");
                result.setText("出价已冻结：" + (auction == null ? 0 : auction.optInt("currentBid", 0)) + "钻");
                toast("出价成功，超价后原额退回");
                request();
            });
        } else if ("auction_claim_ok".equals(type) || "auction_offer_respond_ok".equals(type)) {
            runOnUiThread(() -> { result.setText("关系拍卖状态已更新"); toast("操作成功"); request(); });
        } else if ("err".equals(type) && message.has("msg")) {
            runOnUiThread(() -> { result.setText(message.optString("msg")); toast(message.optString("msg")); });
        }
    }

    private void render(JSONArray rows) {
        list.removeAllViews();
        boolean has = rows != null && rows.length() > 0;
        list.setVisibility(has ? View.VISIBLE : View.GONE);
        empty.setVisibility(has ? View.GONE : View.VISIBLE);
        if (!has) return;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null) addCard(row);
        }
    }

    private void addCard(JSONObject row) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(14), dp(12), dp(14), dp(12));
        card.setBackgroundResource(R.drawable.dm_card);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, -2);
        cp.setMargins(0, 0, 0, dp(8));
        list.addView(card, cp);

        TextView title = text(row.optString("title", "关系拍卖"), 16, R.color.txt);
        title.setTypeface(null, Typeface.BOLD);
        card.addView(title);
        String relation = row.optString("relationName", row.optString("relationType", "关系"));
        String target = row.optString("targetName", "指定对象");
        TextView desc = text(relation + " · " + target, 12, R.color.faint);
        desc.setPadding(0, dp(5), 0, 0);
        card.addView(desc);
        TextView bid = text("当前 " + row.optInt("currentBid", 0) + " 钻 · 起拍 " + row.optInt("minBid", 0) + " 钻", 14, R.color.green);
        bid.setPadding(0, dp(7), 0, 0);
        card.addView(bid);
        TextView note = text(row.optString("description", "竞得后仍需目标用户同意"), 12, R.color.txt2);
        note.setPadding(0, dp(5), 0, dp(8));
        card.addView(note);
        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        card.addView(actions, new LinearLayout.LayoutParams(-1, dp(48)));
        String status = row.optString("status", "ACTIVE");
        JSONObject claim = row.optJSONObject("claim");
        if ("ACTIVE".equals(status)) {
            addAction(actions, "出价", v -> bid(row), false);
        } else if (claim != null && "PENDING_TARGET_CONSENT".equals(claim.optString("status"))
                && claim.optString("targetPublicId", "").equals(Net.get().myPublicId)) {
            addAction(actions, "同意", v -> respond(row, true), false);
            addAction(actions, "拒绝", v -> respond(row, false), true);
        } else if (claim != null && claim.optString("winnerPublicId", "").equals(Net.get().myPublicId)
                && !"CLAIMED".equals(claim.optString("status"))) {
            addAction(actions, "领取邀请", v -> claim(row), false);
        } else {
            TextView settled = text("已结算 · 等待双方确认", 12, R.color.faint);
            settled.setGravity(Gravity.CENTER_VERTICAL);
            actions.addView(settled, new LinearLayout.LayoutParams(-1, -1));
        }
    }

    private void addAction(LinearLayout parent, String label, View.OnClickListener listener, boolean secondary) {
        TextView action = text(label, 13, secondary ? R.color.green : R.color.green);
        action.setGravity(Gravity.CENTER);
        action.setMinHeight(dp(48));
        action.setBackgroundResource(secondary ? R.drawable.dm_pill : R.drawable.dm_green_outline);
        action.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -1, 1f);
        if (parent.getChildCount() > 0) lp.setMargins(dp(6), 0, 0, 0);
        parent.addView(action, lp);
    }

    private void claim(JSONObject row) {
        try { Net.get().send(new JSONObject().put("t", "auction_claim").put("auctionId", row.optString("auctionId"))
                .put("requestId", UUID.randomUUID().toString())); }
        catch (Exception ignored) { }
    }

    private void respond(JSONObject row, boolean accept) {
        try { Net.get().send(new JSONObject().put("t", "auction_offer_respond")
                .put("auctionId", row.optString("auctionId")).put("accept", accept)
                .put("requestId", UUID.randomUUID().toString())); }
        catch (Exception ignored) { }
    }

    private void bid(JSONObject row) {
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_NUMBER);
        input.setHint("输入钻石数");
        input.setSingleLine(true);
        input.setPadding(dp(12), dp(8), dp(12), dp(8));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(row.optString("title", "关系拍卖"))
                .setMessage("加价幅度 " + row.optInt("step", 1) + " 钻，出价会先冻结")
                .setView(input)
                .setNegativeButton("取消", null)
                .setPositiveButton("确认出价", null)
                .create();
        dialog.setOnShowListener(d -> dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(v -> {
            String value = input.getText().toString().trim();
            try {
                int amount = Integer.parseInt(value);
                JSONObject o = new JSONObject().put("t", "auction_bid")
                        .put("auctionId", row.optString("auctionId"))
                        .put("amount", amount)
                        .put("clientOrderId", UUID.randomUUID().toString());
                if (Net.get().send(o)) { result.setText("正在提交出价…"); dialog.dismiss(); }
            } catch (Exception ignored) { toast("请输入有效钻石数"); }
        }));
        dialog.show();
    }

    private TextView text(String value, int size, int color) {
        TextView v = new TextView(this);
        v.setText(value);
        v.setTextSize(size);
        v.setTextColor(getResources().getColor(color));
        v.setIncludeFontPadding(false);
        return v;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void toast(String value) { Toast.makeText(this, value, Toast.LENGTH_SHORT).show(); }
    @Override public void onOpen() { request(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }
}
