package com.kaimaila.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 婚礼计划中心：只负责把服务端婚礼状态变成可操作的触屏入口。
 * 角色名额、邀请资格、主持人确认和仪式启动全部由服务端校验。
 */
public class WeddingActivity extends AppCompatActivity implements Net.Listener {
    private LinearLayout list;
    private LinearLayout empty;
    private TextView emptyText;
    private TextView create;
    private String partnerUid = "";
    private String partnerPublicId = "";
    private String partnerName = "玩家";
    private JSONArray friends = new JSONArray();
    private JSONArray weddings = new JSONArray();
    private String pendingCeremonyRoomId = "";

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_wedding);
        EdgeToEdgeHelper.apply(this);
        partnerUid = value(getIntent().getStringExtra("partnerUid"));
        partnerPublicId = value(getIntent().getStringExtra("partnerPublicId"));
        partnerName = value(getIntent().getStringExtra("partnerName"));
        if (partnerName.isEmpty()) partnerName = "玩家";
        list = findViewById(R.id.weddingList);
        empty = findViewById(R.id.weddingEmpty);
        emptyText = findViewById(R.id.weddingEmptyText);
        create = findViewById(R.id.weddingCreate);
        findViewById(R.id.weddingBack).setOnClickListener(v -> finish());
        findViewById(R.id.weddingRefresh).setOnClickListener(v -> request());
        create.setOnClickListener(v -> createWedding());
        render();
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        request();
    }

    @Override protected void onDestroy() {
        Net.get().removeListener(this);
        super.onDestroy();
    }

    private void request() {
        if (!Net.get().isOpen()) return;
        try {
            JSONObject a = new JSONObject(); a.put("t", "wedding_get"); Net.get().send(a);
            JSONObject b = new JSONObject(); b.put("t", "relationship_hub"); Net.get().send(b);
        } catch (Exception ignored) { }
    }

    private void createWedding() {
        if (partnerUid.isEmpty() && partnerPublicId.isEmpty()) { toast("请从已确认的 CP 资料页创建婚礼"); return; }
        try {
            JSONObject o = new JSONObject(); o.put("t", "wedding_create");
            if (!partnerPublicId.isEmpty()) o.put("publicId", partnerPublicId); else o.put("uid", partnerUid);
            o.put("requestId", "wed_create_" + UUID.randomUUID().toString().replace("-", ""));
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("room_joined".equals(t) && !pendingCeremonyRoomId.isEmpty()) {
            pendingCeremonyRoomId = "";
            try {
                Intent it = new Intent(this, RoomActivity.class);
                it.putExtra("room", m.toString());
                startActivity(it);
            } catch (Exception ignored) { }
            return;
        }
        if ("wedding".equals(t)) { weddings = m.optJSONArray("weddings"); if (weddings == null) weddings = new JSONArray(); render(); return; }
        if ("relationship_hub".equals(t)) { friends = m.optJSONArray("friends"); if (friends == null) friends = new JSONArray(); return; }
        if ("wedding_create_ok".equals(t) || "wedding_invite_ok".equals(t)
                || "wedding_respond_ok".equals(t) || "wedding_start_ok".equals(t)) {
            toast(t.startsWith("wedding_start") ? "仪式已开始" : "婚礼计划已更新");
            request(); return;
        }
        if ("err".equals(t) && m.has("msg")) toast(m.optString("msg", "操作失败"));
    }

    private void render() {
        if (list == null) return;
        list.removeAllViews();
        boolean has = weddings.length() > 0;
        empty.setVisibility(has ? View.GONE : View.VISIBLE);
        boolean hasPartner = !partnerUid.isEmpty() || !partnerPublicId.isEmpty();
        create.setVisibility(hasPartner ? View.VISIBLE : View.GONE);
        emptyText.setText(hasPartner ? "只有确认的 CP 才能创建婚礼计划" : "从 CP 资料页进入，或等待好友发来请柬");
        for (int i = 0; i < weddings.length(); i++) {
            JSONObject w = weddings.optJSONObject(i);
            if (w != null) addWeddingCard(w);
        }
    }

    private void addWeddingCard(JSONObject w) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(14), dp(16), dp(14));
        card.setBackgroundResource(R.drawable.dm_card);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, -2);
        cp.setMargins(0, dp(8), 0, 0);
        list.addView(card, cp);

        boolean hasPartner = !partnerUid.isEmpty() || !partnerPublicId.isEmpty();
        TextView title = text("💍  " + (hasPartner ? "与 " + partnerName + " 的婚礼" : "婚礼计划"), 16, Color.WHITE);
        card.addView(title);
        String status = statusText(w.optString("status"));
        TextView state = text(status, 12, Color.parseColor("#FFD166"));
        LinearLayout.LayoutParams st = new LinearLayout.LayoutParams(-2, -2);
        st.setMargins(0, dp(6), 0, 0); card.addView(state, st);

        JSONArray invites = w.optJSONArray("invites");
        StringBuilder roles = new StringBuilder();
        boolean pendingForMe = false;
        String pendingRole = "";
        if (invites != null) for (int i = 0; i < invites.length(); i++) {
            JSONObject in = invites.optJSONObject(i); if (in == null) continue;
            String role = roleText(in.optString("role"));
            if (roles.length() > 0) roles.append("\n");
            roles.append(role).append(" · ").append(roleStatus(in.optString("status")));
            if ("pending".equals(in.optString("status")) && Net.get().myPublicId != null
                    && Net.get().myPublicId.equals(in.optString("publicId"))) { pendingForMe = true; pendingRole = role; }
        }
        TextView roleView = text(roles.length() == 0 ? "还没有安排主持人和伴郎伴娘" : roles.toString(), 12, Color.parseColor("#B7C2D8"));
        LinearLayout.LayoutParams rv = new LinearLayout.LayoutParams(-1, -2);
        rv.setMargins(0, dp(10), 0, 0); card.addView(roleView, rv);

        LinearLayout actions = new LinearLayout(this); actions.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-1, dp(44));
        ap.setMargins(0, dp(12), 0, 0); card.addView(actions, ap);
        if (pendingForMe) {
            addAction(actions, "接受" + pendingRole, v -> respond(w.optString("id"), true), false);
            addAction(actions, "婉拒", v -> respond(w.optString("id"), false), true);
        } else if ("planning".equals(w.optString("status"))) {
            addAction(actions, "邀请角色", v -> chooseInvite(w.optString("id")), false);
            addAction(actions, "开始仪式", v -> start(w.optString("id")), true);
        } else {
            TextView enter = text("进入婚礼仪式房  ·  " + w.optString("ceremonyRoomId", "待生成"), 13, Color.parseColor("#04231A"));
            enter.setGravity(Gravity.CENTER);
            enter.setBackgroundResource(R.drawable.dm_green_btn);
            enter.setOnClickListener(v -> openCeremonyRoom(w));
            actions.addView(enter, new LinearLayout.LayoutParams(-1, -1));
        }
    }

    private void openCeremonyRoom(JSONObject wedding) {
        String id = wedding == null ? "" : wedding.optString("ceremonyRoomId", "");
        if (id.isEmpty()) { toast("仪式房还在准备，请稍后刷新"); return; }
        pendingCeremonyRoomId = id;
        try {
            JSONObject o = new JSONObject(); o.put("t", "room_join"); o.put("roomId", id);
            Net.get().send(o); toast("正在进入婚礼仪式房…");
        } catch (Exception ignored) { pendingCeremonyRoomId = ""; }
    }

    private void chooseInvite(String weddingId) {
        List<JSONObject> candidates = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        for (int i = 0; i < friends.length(); i++) {
            JSONObject u = friends.optJSONObject(i); if (u == null) continue;
            String id = u.optString("publicId");
            if (id.isEmpty() || id.equals(Net.get().myPublicId) || id.equals(partnerPublicId)) continue;
            candidates.add(u); labels.add(u.optString("name", "好友") + " · " + u.optString("publicId", ""));
        }
        if (candidates.isEmpty()) { toast("先和好友互相关注，才能邀请进婚礼"); return; }
        String[] roles = {"主持人", "伴郎", "伴娘"};
        new AlertDialog.Builder(this).setTitle("先选婚礼角色").setItems(roles, (d, roleIndex) ->
                new AlertDialog.Builder(this).setTitle("选择好友").setItems(labels.toArray(new String[0]), (d2, which) -> {
                    try {
                        JSONObject o = new JSONObject(); o.put("t", "wedding_invite"); o.put("weddingId", weddingId);
                        o.put("publicId", candidates.get(which).optString("publicId"));
                        o.put("role", roleIndex == 0 ? "officiant" : roleIndex == 1 ? "groomsman" : "bridesmaid");
                        o.put("requestId", "wed_invite_" + UUID.randomUUID().toString().replace("-", ""));
                        Net.get().send(o);
                    } catch (Exception ignored) { }
                }).setNegativeButton("取消", null).show()).setNegativeButton("取消", null).show();
    }

    private void respond(String weddingId, boolean accept) {
        try { JSONObject o = new JSONObject(); o.put("t", "wedding_respond"); o.put("weddingId", weddingId); o.put("accept", accept);
            o.put("requestId", "wed_respond_" + UUID.randomUUID().toString().replace("-", "")); Net.get().send(o); }
        catch (Exception ignored) { }
    }

    private void start(String weddingId) {
        try { JSONObject o = new JSONObject(); o.put("t", "wedding_start"); o.put("weddingId", weddingId);
            o.put("requestId", "wed_start_" + UUID.randomUUID().toString().replace("-", "")); Net.get().send(o); }
        catch (Exception ignored) { }
    }

    private void addAction(LinearLayout parent, String label, View.OnClickListener listener, boolean secondary) {
        TextView v = text(label, 13, secondary ? Color.parseColor("#FFD166") : Color.parseColor("#04231A"));
        v.setGravity(Gravity.CENTER); v.setOnClickListener(listener);
        v.setBackgroundResource(secondary ? R.drawable.dm_pill : R.drawable.dm_green_btn);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -1, 1f);
        if (parent.getChildCount() > 0) lp.setMargins(dp(8), 0, 0, 0);
        parent.addView(v, lp);
    }

    private TextView text(String value, int size, int color) {
        TextView v = new TextView(this); v.setText(value); v.setTextSize(size); v.setTextColor(color); v.setIncludeFontPadding(false); return v;
    }
    private String statusText(String s) { return "ceremony".equals(s) ? "仪式进行中" : "planning".equals(s) ? "筹备中" : "已结束"; }
    private String roleText(String s) { return "officiant".equals(s) ? "主持人" : "groomsman".equals(s) ? "伴郎" : "bridesmaid".equals(s) ? "伴娘" : "婚礼角色"; }
    private String roleStatus(String s) { return "accepted".equals(s) ? "已确认" : "rejected".equals(s) ? "已婉拒" : "待确认"; }
    private String value(String s) { return s == null ? "" : s; }
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }
    @Override public void onOpen() { request(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }
}
