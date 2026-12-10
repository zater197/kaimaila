package com.kaimaila.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 关系中心：把好友、关注、粉丝、黑名单和一起玩过统一放在同一份服务端投影里。
 * 页面只携带 publicId；资料、私聊、拉黑和关注的权限仍由服务端决定。
 */
public class RelationshipActivity extends AppCompatActivity implements Net.Listener {
    public static final String EXTRA_INITIAL_TAB = "relationship.initialTab";
    private static final String[] KEYS = {"friends", "following", "followers", "blocked", "playedTogether"};
    private static final String[] TITLES = {"好友", "关注", "粉丝", "黑名单", "一起玩过"};
    private static final int[] TAB_IDS = {
            R.id.relationshipTabFriends, R.id.relationshipTabFollowing,
            R.id.relationshipTabFollowers, R.id.relationshipTabBlocked,
            R.id.relationshipTabPlayed
    };

    private JSONObject hub = new JSONObject();
    private int tab = 0;
    private LinearLayout list;
    private LinearLayout empty;
    private TextView emptyTitle, emptyText, emptyAction, summary, detail, hint;
    private final TextView[] tabs = new TextView[5];

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_relationship);
        EdgeToEdgeHelper.apply(this);
        int initialTab = getIntent().getIntExtra(EXTRA_INITIAL_TAB, 0);
        tab = initialTab >= 0 && initialTab < KEYS.length ? initialTab : 0;
        list = findViewById(R.id.relationshipList);
        empty = findViewById(R.id.relationshipEmpty);
        emptyTitle = findViewById(R.id.relationshipEmptyTitle);
        emptyText = findViewById(R.id.relationshipEmptyText);
        emptyAction = findViewById(R.id.relationshipEmptyAction);
        summary = findViewById(R.id.relationshipSummary);
        detail = findViewById(R.id.relationshipSummaryDetail);
        hint = findViewById(R.id.relationshipListHint);
        for (int i = 0; i < TAB_IDS.length; i++) {
            final int next = i;
            tabs[i] = findViewById(TAB_IDS[i]);
            tabs[i].setOnClickListener(v -> { tab = next; render(); });
        }
        findViewById(R.id.relationshipBack).setOnClickListener(v -> finish());
        findViewById(R.id.relationshipRefresh).setOnClickListener(v -> request());
        emptyAction.setOnClickListener(v -> openRoomDiscovery());
        findViewById(R.id.relationshipWedding).setOnClickListener(v ->
                startActivity(new Intent(this, WeddingActivity.class)));
        findViewById(R.id.relationshipGrowth).setOnClickListener(v ->
                startActivity(new Intent(this, GrowthActivity.class)));
        findViewById(R.id.relationshipAuction).setOnClickListener(v ->
                startActivity(new Intent(this, RelationAuctionActivity.class)));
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
        if (!Net.get().isOpen()) {
            if (isFinishing()) return;
            toast("服务器未连接，关系中心稍后重试");
            return;
        }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "relationship_hub");
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject message) {
        String type = message.optString("t");
        if ("relationship_hub".equals(type)) {
            hub = message;
            runOnUiThread(this::render);
            return;
        }
        if ("follow_ok".equals(type) || "block_ok".equals(type)
                || "relationship_apply_ok".equals(type)
                || "relationship_accept_ok".equals(type)
                || "relationship_reject_ok".equals(type)) {
            request();
            return;
        }
        if ("err".equals(type) && message.has("msg")) {
            runOnUiThread(() -> toast(message.optString("msg", "操作失败")));
        }
    }

    private void render() {
        if (list == null) return;
        JSONObject counts = hub.optJSONObject("counts");
        int friends = counts == null ? 0 : counts.optInt("friends", 0);
        int following = counts == null ? 0 : counts.optInt("following", 0);
        int followers = counts == null ? 0 : counts.optInt("followers", 0);
        int blocked = counts == null ? 0 : counts.optInt("blocked", 0);
        tabs[0].setText("好友\n" + friends);
        tabs[1].setText("关注\n" + following);
        tabs[2].setText("粉丝\n" + followers);
        tabs[3].setText("黑名单\n" + blocked);
        JSONArray played = hub.optJSONArray("playedTogether");
        tabs[4].setText("一起玩过\n" + (played == null ? 0 : played.length()));
        for (int i = 0; i < tabs.length; i++) {
            boolean selected = i == tab;
            tabs[i].setTextColor(getResources().getColor(selected ? android.R.color.black : R.color.green));
            tabs[i].setBackgroundResource(selected ? R.drawable.dm_green_btn : R.drawable.dm_green_outline);
        }
        renderSummary();

        hint.setText(tab == 4 ? "真实房间生命周期留下的关系" : TITLES[tab] + " · 只显示服务端允许公开的资料");
        list.removeAllViews();
        JSONArray rows = hub.optJSONArray(KEYS[tab]);
        boolean has = rows != null && rows.length() > 0;
        empty.setVisibility(has ? View.GONE : View.VISIBLE);
        list.setVisibility(has ? View.VISIBLE : View.GONE);
        String[] emptyTitles = {"还没有好友", "还没有关注的人", "还没有粉丝", "黑名单为空", "还没有一起玩过的人"};
        String[] emptyMessages = {
                "互相关注后会成为好友，可以在这里直接私聊",
                "在房间发现感兴趣的人，查看资料后再关注",
                "多参与房间互动，让新朋友认识你",
                "你拉黑的用户会显示在这里，可随时解除",
                "和其他用户进入同一房间或完成一局后，这里会留下记录"
        };
        String[] emptyActions = {"去房间认识", "去房间发现", null, null, "去房间开麦"};
        emptyTitle.setText(emptyTitles[tab]);
        emptyText.setText(emptyMessages[tab]);
        boolean showDiscovery = !has && emptyActions[tab] != null;
        emptyAction.setVisibility(showDiscovery ? View.VISIBLE : View.GONE);
        if (showDiscovery) emptyAction.setText(emptyActions[tab]);
        if (!has) return;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject user = rows.optJSONObject(i);
            if (user != null) addUserCard(user, tab);
        }
    }

    private void renderSummary() {
        JSONObject s = hub.optJSONObject("summary");
        if (s == null) {
            summary.setText("关系资产正在同步…");
            detail.setText("状态由服务端统一计算");
            return;
        }
        JSONArray bonds = s.optJSONArray("bonds");
        int bondCount = bonds == null ? 0 : bonds.length();
        String first = "";
        if (bonds != null && bonds.length() > 0) {
            JSONObject b = bonds.optJSONObject(0);
            if (b != null) first = b.optString("typeName", "关系") + " · " + b.optString("targetName", "对方");
        }
        summary.setText(bondCount == 0 ? "还没有专属关系" : "专属关系 " + bondCount + " 段" + (first.isEmpty() ? "" : " · " + first));
        JSONObject family = s.optJSONObject("family");
        JSONObject mentor = s.optJSONObject("mentor");
        String familyText = family == null ? "未加入联盟" : family.optString("name", "联盟") + " " + family.optInt("memberCount", 0) + "人";
        String mentorText = mentor == null ? "未建立师徒" : "mentor".equals(mentor.optString("role"))
                ? "师徒 " + mentor.optInt("count", 0) + "人" : "已有师父";
        detail.setText(familyText + " · " + mentorText + " · 守护 " + s.optInt("guardCount", 0)
                + " · 婚礼 " + s.optInt("weddingCount", 0));
    }

    private void addUserCard(JSONObject user, int currentTab) {
        String publicId = user.optString("publicId", "");
        if (publicId.isEmpty()) return;
        String name = user.optString("name", "玩家");
        LinearLayout card = new LinearLayout(this);
        card.setGravity(Gravity.CENTER_VERTICAL);
        card.setPadding(dp(12), dp(10), dp(10), dp(10));
        card.setBackgroundResource(R.drawable.dm_card);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, dp(112));
        cp.setMargins(0, 0, 0, dp(6));
        list.addView(card, cp);

        TextView avatar = new TextView(this);
        avatar.setGravity(Gravity.CENTER);
        Avatar.apply(avatar, user);
        LinearLayout.LayoutParams avp = new LinearLayout.LayoutParams(dp(48), dp(48));
        card.addView(avatar, avp);
        avatar.setOnClickListener(v -> openProfile(user));

        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(0, -1, 1f);
        bp.setMargins(dp(10), 0, dp(8), 0);
        card.addView(body, bp);
        TextView title = text(name, 14, R.color.txt);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        body.addView(title);
        TextView meta = text("开麦号 · " + publicId, 11, R.color.faint);
        body.addView(meta);
        String state;
        if (currentTab == 4) {
            state = user.optString("kindLabel", "一起玩过") + " · " + user.optInt("plays", 1) + "局";
        } else if (currentTab == 3) {
            state = "已拉黑 · 已从推荐和私聊隔离";
        } else {
            state = user.optBoolean("online", false) ? "在线" : "最近认识";
            if (user.optInt("fans", 0) > 0) state += " · " + user.optInt("fans", 0) + "位粉丝";
        }
        if (user.optBoolean("automated", false)) state = "AI陪伴 · " + state;
        TextView sub = text(state, 11, currentTab == 3 ? R.color.pink : R.color.txt2);
        body.addView(sub);

        LinearLayout actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        card.addView(actions, new LinearLayout.LayoutParams(dp(68), -1));
        addAction(actions, "资料", v -> openProfile(user), false);
        if (currentTab == 3) {
            addAction(actions, "解除", v -> unblock(publicId), true);
        } else {
            addAction(actions, currentTab == 1 ? "取消关注" : "私聊", v -> {
                if (currentTab == 1) unfollow(publicId); else openChat(user);
            }, true);
        }
    }

    private void addAction(LinearLayout parent, String label, View.OnClickListener listener, boolean secondary) {
        TextView action = text(label, 11, secondary ? R.color.green : R.color.txt);
        action.setGravity(Gravity.CENTER);
        action.setMinHeight(dp(48));
        action.setOnClickListener(listener);
        action.setBackgroundResource(secondary ? R.drawable.dm_green_outline : R.drawable.dm_pill);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(48));
        if (parent.getChildCount() > 0) lp.setMargins(0, dp(4), 0, 0);
        parent.addView(action, lp);
    }

    private void openRoomDiscovery() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.putExtra("tab", "rooms");
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
    }

    private void openProfile(JSONObject user) {
        Intent it = new Intent(this, UserProfileActivity.class);
        it.putExtra("publicId", user.optString("publicId", ""));
        it.putExtra("name", user.optString("name", "玩家"));
        it.putExtra("avatar", user.optString("avatar", ""));
        startActivity(it);
    }

    private void openChat(JSONObject user) {
        Intent it = new Intent(this, ChatActivity.class);
        it.putExtra("publicId", user.optString("publicId", ""));
        it.putExtra("name", user.optString("name", "玩家"));
        it.putExtra("avatar", user.optString("avatar", ""));
        startActivity(it);
    }

    private void unfollow(String publicId) { sendTarget("unfollow", publicId); }
    private void unblock(String publicId) { sendTarget("unblock", publicId); }

    private void sendTarget(String type, String publicId) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", type);
            o.put("toPublicId", publicId);
            if (Net.get().send(o)) toast("操作已提交，正在同步");
        } catch (Exception ignored) { }
    }

    private TextView text(String value, int size, int colorRes) {
        TextView v = new TextView(this);
        v.setText(value);
        v.setTextSize(size);
        v.setTextColor(getResources().getColor(colorRes));
        v.setIncludeFontPadding(false);
        return v;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_SHORT).show(); }
    @Override public void onOpen() { request(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }
}
