package com.kaimaila.app;

import android.graphics.Color;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.ListView;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 全局排行榜：财富、魅力、实力、人气、活跃、房间。
 * 只展示服务端 leaderboard 协议返回的数据，客户端不计算排行分数；
 * 兼容旧版 wolf_rank_req / wolf_rank 回包，服务端升级期间也能正常显示。
 */
public class RankActivity extends AppCompatActivity implements Net.Listener {

    private final List<RankItem> items = new ArrayList<>();
    private RankAdapter adapter;
    private String category = "wealth";
    private String scope = "day";

    private static final int[] CATEGORY_IDS = {
            R.id.tabWealth, R.id.tabPop, R.id.tabWin, R.id.tabCharm, R.id.tabContrib, R.id.tabRoom
    };
    private static final String[] CATEGORIES = {"wealth", "charm", "game", "social", "activity", "room"};
    private static final int[] SCOPE_IDS = {R.id.scopeDay, R.id.scopeWeek, R.id.scopeMonth, R.id.scopeAll};
    private static final String[] SCOPES = {"day", "week", "month", "all"};

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_rank);
        EdgeToEdgeHelper.apply(this);

        findViewById(R.id.btnBack).setOnClickListener(v -> finish());
        findViewById(R.id.myRankBar).setOnClickListener(v -> requestRank());
        for (int i = 0; i < CATEGORY_IDS.length; i++) {
            final int index = i;
            View tab = findViewById(CATEGORY_IDS[i]);
            if (tab != null) tab.setOnClickListener(v -> {
                category = CATEGORIES[index];
                refreshSelections();
                requestRank();
            });
        }
        for (int i = 0; i < SCOPE_IDS.length; i++) {
            final int index = i;
            View tab = findViewById(SCOPE_IDS[i]);
            if (tab != null) tab.setOnClickListener(v -> {
                scope = SCOPES[index];
                refreshSelections();
                requestRank();
            });
        }

        adapter = new RankAdapter();
        ListView listView = findViewById(R.id.rankListView);
        if (listView != null) listView.setAdapter(adapter);
        Net.get().addListener(this);
        refreshSelections();
        requestRank();
    }

    @Override protected void onDestroy() {
        Net.get().removeListener(this);
        super.onDestroy();
    }

    private void refreshSelections() {
        for (int i = 0; i < CATEGORY_IDS.length; i++) setSelected(CATEGORY_IDS[i], category.equals(CATEGORIES[i]));
        for (int i = 0; i < SCOPE_IDS.length; i++) setSelected(SCOPE_IDS[i], scope.equals(SCOPES[i]));
    }

    private void setSelected(int id, boolean selected) {
        TextView v = findViewById(id);
        if (v == null) return;
        v.setBackgroundResource(selected ? R.drawable.bg_cat_on : R.drawable.bg_cat_off);
        v.setTextColor(Color.parseColor(selected ? "#04231A" : "#F4F7FA"));
    }

    private void requestRank() {
        try {
            if (!Net.get().isOpen()) return;
            JSONObject o = new JSONObject();
            o.put("t", "leaderboard_req");
            o.put("category", category);
            o.put("scope", scope);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject m) {
        String type = m.optString("t");
        if ("leaderboard".equals(type)) {
            renderLeaderboard(m);
        } else if ("wolf_rank".equals(type)) {
            // 兼容旧服务端，避免本地服务尚未重启时页面完全空白。
            renderLegacyWolf(m);
        }
    }

    private void renderLeaderboard(JSONObject m) {
        JSONArray board = m.optJSONArray("board");
        items.clear();
        if (board != null) {
            for (int i = 0; i < board.length(); i++) {
                JSONObject r = board.optJSONObject(i);
                if (r == null) continue;
                int rank = r.optInt("rank", i + 1);
                String name = r.optString("name", r.optString("host", "玩家"));
                String avatar = r.optString("avatar", "");
                if (avatar.isEmpty()) avatar = "room".equals(r.optString("kind", "")) ? "🏠" : initial(name);
                String publicId = r.optString("publicId", "");
                String valueLabel = r.optString("valueLabel", format(r.optLong("value", 0)));
                String info = r.has("roomId")
                        ? "房间 " + r.optString("roomId") + " · " + valueLabel
                        : (publicId.isEmpty() ? valueLabel : "开麦号 " + publicId + " · " + valueLabel);
                items.add(new RankItem(rank, name, avatar, valueLabel, info,
                        r.optLong("value", 0), r.optString("roomId", "")));
            }
        }
        renderPodium();
        adapter.notifyDataSetChanged();

        JSONObject mine = m.optJSONObject("mine");
        TextView my = findViewById(R.id.myRankTx);
        TextView gap = findViewById(R.id.myRankGap);
        if (mine != null && mine.has("rank")) {
            String label = mine.optString("valueLabel", format(mine.optLong("value", 0)));
            if (my != null) my.setText("我的排名  第 " + mine.optInt("rank") + " 名 · " + label);
            long diff = previousGap(mine.optInt("rank"), mine.optLong("value", 0));
            if (gap != null) gap.setText(diff > 0 ? "距上一名还差 " + format(diff) : "已进入当前榜单前列");
        } else {
            if (my != null) my.setText("我的排名  暂未上榜");
            if (gap != null) gap.setText("完成一局游戏或参与房间互动即可上榜");
        }
    }

    private long previousGap(int rank, long value) {
        if (rank <= 1 || rank > items.size()) return 0;
        long previous = items.get(rank - 2).value;
        return Math.max(0, previous - value);
    }

    private void renderPodium() {
        int[] nameIds = {R.id.pod1Name, R.id.pod2Name, R.id.pod3Name};
        int[] scoreIds = {R.id.pod1Score, R.id.pod2Score, R.id.pod3Score};
        int[] avatarIds = {R.id.pod1Av, R.id.pod2Av, R.id.pod3Av};
        for (int i = 0; i < 3; i++) {
            TextView name = findViewById(nameIds[i]);
            TextView score = findViewById(scoreIds[i]);
            TextView avatar = findViewById(avatarIds[i]);
            if (items.size() > i) {
                RankItem item = items.get(i);
                if (name != null) name.setText(item.name);
                if (score != null) score.setText(item.valueLabel);
                if (avatar != null) avatar.setText(item.avatar);
            } else {
                if (name != null) name.setText("—");
                if (score != null) score.setText("虚位以待");
                if (avatar != null) avatar.setText("·");
            }
        }
    }

    private void renderLegacyWolf(JSONObject m) {
        items.clear();
        JSONArray board = m.optJSONArray("board");
        if (board != null) {
            for (int i = 0; i < board.length(); i++) {
                JSONObject r = board.optJSONObject(i);
                if (r == null) continue;
                String name = r.optString("name", "玩家");
                long score = r.optLong("score", 0);
                items.add(new RankItem(i + 1, name, initial(name), score + " 分",
                        "狼人杀 · " + r.optInt("wins", 0) + " 胜", score, ""));
            }
        }
        renderPodium();
        adapter.notifyDataSetChanged();
    }

    private static String format(long value) {
        if (value >= 10000) return String.format(java.util.Locale.CHINA, "%.1f万", value / 10000.0);
        return String.valueOf(value);
    }

    private static String initial(String s) {
        return s == null || s.isEmpty() ? "?" : s.substring(0, 1);
    }

    @Override public void onOpen() { requestRank(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }

    private static class RankItem {
        final int rank;
        final String name;
        final String avatar;
        final String valueLabel;
        final String info;
        final long value;
        final String roomId;

        RankItem(int rank, String name, String avatar, String valueLabel, String info, long value, String roomId) {
            this.rank = rank;
            this.name = name;
            this.avatar = avatar;
            this.valueLabel = valueLabel;
            this.info = info;
            this.value = value;
            this.roomId = roomId;
        }
    }

    private class RankAdapter extends BaseAdapter {
        @Override public int getCount() { return items.size(); }
        @Override public Object getItem(int position) { return items.get(position); }
        @Override public long getItemId(int position) { return position; }

        @Override public View getView(int position, View convertView, ViewGroup parent) {
            if (convertView == null) convertView = LayoutInflater.from(RankActivity.this)
                    .inflate(R.layout.item_person, parent, false);
            RankItem item = items.get(position);
            TextView name = convertView.findViewById(R.id.pName);
            TextView avatar = convertView.findViewById(R.id.pAvatar);
            TextView info = convertView.findViewById(R.id.pInfo);
            TextView action = convertView.findViewById(R.id.pAction);
            if (name != null) name.setText(item.rank + ".  " + item.name);
            if (avatar != null) avatar.setText(item.avatar);
            if (info != null) info.setText(item.info);
            if (action != null) { action.setText("#" + item.rank); action.setTextColor(Color.parseColor("#F6C86F")); }
            return convertView;
        }
    }
}
