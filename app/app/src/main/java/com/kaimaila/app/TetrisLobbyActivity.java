package com.kaimaila.app;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 方块对战准备页（图2风格）：模式卡片 + 准备按钮 + 玩家头像绿勾 + 1 号位开始。
 *
 * 流程：房主/1 号位点方块进本页 → tr_ready_open 开准备面板 → 各玩家点准备（tr_ready）
 *      → 1 号位点开始（tr_start）→ 收到 tr_started 跳 TetrisActivity。
 * 2v2 时座位区显示 4 个头像；共用地盘、格子翻倍的棋盘在对战页体现。
 */
public class TetrisLobbyActivity extends Activity implements Net.Listener, Net.SessionListener {
    private String mode = "1v1";
    private boolean coop = false;              // 合作/对战仅为视觉切换，不改玩法
    private String myId, myPublicId, roomName, roomId, hostId;
    private boolean isHost = false, isFirst = false, iReady = false;
    private final List<String> readyIds = new ArrayList<>();
    private JSONArray members = new JSONArray();
    private LinearLayout seatsBox;
    private TextView btnReady, hint, roomNo, tlChat;
    private android.widget.ScrollView tlScrollChat;
    private android.widget.EditText tlInput;
    private FxOverlay fx;
    private boolean started = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_tetris_lobby);
        EdgeToEdgeHelper.apply(this);

        seatsBox = findViewById(R.id.tlSeats);
        btnReady = findViewById(R.id.tlReadyBtn);
        hint = findViewById(R.id.tlHint);
        roomNo = findViewById(R.id.tlRoomNo);
        tlChat = findViewById(R.id.tlChat);
        tlScrollChat = findViewById(R.id.tlScrollChat);
        tlInput = findViewById(R.id.tlInput);
        fx = new FxOverlay(this);
        appendChat("欢迎来到方块房间！可以打字聊天，其他人也能旁观。");
        findViewById(R.id.tlSend).setOnClickListener(v -> sendChat());

        myId = Net.get().myId;
        myPublicId = Net.get().myPublicId;
        if (TextUtils.isEmpty(myPublicId)) myPublicId = myId;
        try {
            JSONObject room = new JSONObject(getIntent().getStringExtra("room"));
            room = room.optJSONObject("room") != null ? room.optJSONObject("room") : room;
            roomName = room.optString("name", "方块对战");
            roomId = room.optString("id", "");
            hostId = room.optString("hostPublicId", room.optString("hostId", room.optString("host")));
        } catch (Exception ignored) { roomName = "方块对战"; }
        ((TextView) findViewById(R.id.tlRoomName)).setText(roomName);
        roomNo.setText("房间号 " + (TextUtils.isEmpty(roomId) ? "—" : roomId));
        isHost = myPublicId != null && myPublicId.equals(hostId);
        isFirst = isHost;   // 首屏先用房主判定，收到 tr_lobby 后用 firstSeat 修正

        findViewById(R.id.tlBack).setOnClickListener(v -> {
            send("tr_lobby_close", null);
            finish();
        });

        // 模式卡片
        View card1 = findViewById(R.id.tlCard1v1);
        View card2 = findViewById(R.id.tlCard2v2);
        card1.setOnClickListener(v -> chooseMode("1v1", card1, card2));
        card2.setOnClickListener(v -> chooseMode("2v2", card2, card1));

        // 对战/合作：视觉切换，玩法仍按人数模式
        TextView vs = findViewById(R.id.tlModeVs);
        TextView co = findViewById(R.id.tlModeCoop);
        vs.setOnClickListener(v -> {
            coop = false;
            vs.setBackgroundResource(R.drawable.tl_mode_sel);
            co.setBackgroundResource(R.drawable.tl_mode_unsel);
            renderSeats();   // 对战：两队对坐
            toast("对战模式：两队对坐，攻击只打对方");
        });
        co.setOnClickListener(v -> {
            coop = true;
            co.setBackgroundResource(R.drawable.tl_mode_sel);
            vs.setBackgroundResource(R.drawable.tl_mode_unsel);
            renderSeats();   // 合作：坐一起
            toast("合作模式：队友坐一起并肩作战");
        });

        btnReady.setOnClickListener(v -> onReadyClick());

        // 默认高亮"对战模式"，避免任何残留状态导致合作模式被误选中
        findViewById(R.id.tlModeVs).setBackgroundResource(R.drawable.tl_mode_sel);
        findViewById(R.id.tlModeCoop).setBackgroundResource(R.drawable.tl_mode_unsel);

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        // 请求房间成员列表（服务端在 hello/room_joined 时会推）
        send("tr_ready_open", putMode(new JSONObject(), mode));
        renderSeats();
        updateButton();
    }

    private JSONObject putMode(JSONObject o, String m) {
        try { o.put("mode", m); } catch (Exception ignored) { }
        return o;
    }

    private void send(String type, JSONObject extra) {
        try {
            JSONObject o = extra != null ? extra : new JSONObject();
            o.put("t", type);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void chooseMode(String newMode, View sel, View unsel) {
        if (!isHost && !isFirst) { toast("只有房主或 1 号位能切换模式"); return; }
        mode = newMode;
        sel.setBackgroundResource(R.drawable.tl_card_sel);
        unsel.setBackgroundResource(R.drawable.tl_card_unsel);
        send("tr_ready_open", putMode(new JSONObject(), mode));  // 重开准备面板并广播
        renderSeats();
        toast(newMode.equals("2v2") ? "2v2：两人共用地盘，格子翻倍" : "1v1：各自一块棋盘");
    }

    /** 准备按钮：自己点准备/取消；1 号位且全员准备后变成开始 */
    private void onReadyClick() {
        if (iAmStartButton()) {
            int need = mode.equals("2v2") ? 4 : 2;
            if (readyIds.size() < need) { toast("需要 " + need + " 人准备才能开始"); return; }
            // 经准备页开局：带模式，服务端会校验已准备人数
            send("tr_start", putMode(new JSONObject(), mode));
            return;
        }
        iReady = !iReady;
        JSONObject o = new JSONObject();
        try { o.put("on", iReady); } catch (Exception ignored) { }
        send("tr_ready", o);
        updateButton();
    }

    /** 1 号位：房主或 firstSeat，且自己已准备 */
    private boolean iAmStartButton() {
        return (isHost || isFirst) && iReady;
    }

    private void updateButton() {
        if (iAmStartButton()) {
            btnReady.setText("开 始 对 战  ▶");
            hint.setText("你是 1 号位 · 全员准备后点开始");
        } else {
            btnReady.setText(iReady ? "已准备 ✓（点此取消）" : "准 备");
            btnReady.setBackgroundResource(R.drawable.tl_ready_btn);
            hint.setText(iReady ? "等待 1 号位开始 · 已准备 " + readyIds.size() + " 人"
                    : "点「准备」后头像显示绿色对号");
        }
    }

    /**
     * 渲染座位：座位缩小、无横向滑动条。
     * - 1v1：一排 2 个
     * - 2v2 合作：4 个坐一起（一排）
     * - 2v2 对战：两队对坐（上排我方2 + VS + 下排对方2）
     */
    private void renderSeats() {
        seatsBox.removeAllViews();
        int need = mode.equals("2v2") ? 4 : 2;
        if (mode.equals("2v2") && !coop) {
            // 对战：两队对坐
            LinearLayout top = row();
            top.addView(buildSeat(0));
            top.addView(buildSeat(1));
            TextView vs = new TextView(this);
            vs.setText("VS");
            vs.setTextColor(Color.parseColor("#FFFF8AB4"));
            vs.setTextSize(15);
            vs.setTypeface(null, android.graphics.Typeface.BOLD);
            vs.setGravity(Gravity.CENTER);
            vs.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(24)));
            seatsBox.addView(top);
            seatsBox.addView(vs);
            LinearLayout bottom = row();
            bottom.addView(buildSeat(2));
            bottom.addView(buildSeat(3));
            seatsBox.addView(bottom);
        } else {
            // 1v1 / 2v2 合作：坐一起
            LinearLayout r = row();
            for (int i = 0; i < need; i++) r.addView(buildSeat(i));
            seatsBox.addView(r);
        }
    }

    private LinearLayout row() {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        r.setGravity(Gravity.CENTER);
        r.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return r;
    }

    /** 单个缩小座位（72×92，头像 44dp） */
    private View buildSeat(int i) {
        LinearLayout seat = new LinearLayout(this);
        seat.setOrientation(LinearLayout.VERTICAL);
        seat.setGravity(Gravity.CENTER);
        seat.setBackgroundResource(R.drawable.tl_seat);
        int sw = dp(72);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(sw, dp(92));
        lp.leftMargin = dp(4);
        lp.rightMargin = dp(4);
        seat.setLayoutParams(lp);

        TextView av = new TextView(this);
        av.setBackgroundResource(R.drawable.bg_avatar_circle);
        av.setGravity(Gravity.CENTER);
        av.setTextSize(22);
        av.setLayoutParams(new LinearLayout.LayoutParams(dp(44), dp(44)));

        TextView nm = new TextView(this);
        nm.setTextSize(11);
        nm.setTextColor(Color.parseColor("#FFFFFFFF"));
        nm.setGravity(Gravity.CENTER);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        nm.setLayoutParams(new LinearLayout.LayoutParams(sw - dp(6), ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView st = new TextView(this);
        st.setTextSize(11);
        st.setGravity(Gravity.CENTER);
        st.setLayoutParams(new LinearLayout.LayoutParams(sw - dp(6), ViewGroup.LayoutParams.WRAP_CONTENT));

        String id = i < members.length() ? members.optJSONObject(i).optString("publicId", members.optJSONObject(i).optString("id")) : "";
        String name = i < members.length() ? members.optJSONObject(i).optString("name") : "";
        String avatar = i < members.length() ? members.optJSONObject(i).optString("avatar") : "";
        if (!TextUtils.isEmpty(id)) {
            Avatar.apply(av, name, avatar);
            nm.setText(TextUtils.isEmpty(name) ? "玩家" : name);
            boolean ready = readyIds.contains(id);
            st.setText(ready ? "✔ 已准备" : "未准备");
            st.setTextColor(ready ? Color.parseColor("#FF2FE6A7") : Color.parseColor("#FFA49EC4"));
            if (id.equals(myPublicId)) iReady = ready;
        } else {
            av.setText("+");
            av.setTextColor(Color.parseColor("#FF7C74A0"));
            nm.setText("空位 " + (i + 1));
            nm.setTextColor(Color.parseColor("#FF7C74A0"));
            st.setText("等待加入");
            st.setTextColor(Color.parseColor("#FF7C74A0"));
        }
        seat.addView(av);
        seat.addView(nm);
        seat.addView(st);
        return seat;
    }

    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private void appendChat(String line) {
        if (tlChat == null) return;
        tlChat.append(line);
        tlChat.append("\n");
        CharSequence all = tlChat.getText();
        if (all != null) {
            String s = all.toString();
            int nl = 0;
            for (int i = s.length() - 1; i >= 0; i--) {
                if (s.charAt(i) == '\n' && ++nl >= 40) { tlChat.setText(s.substring(i + 1)); break; }
            }
        }
        tlScrollChat.post(() -> tlScrollChat.fullScroll(View.FOCUS_DOWN));
    }

    private void sendChat() {
        String text = tlInput.getText().toString().trim();
        if (TextUtils.isEmpty(text)) return;
        JSONObject o = new JSONObject();
        try { o.put("t", "chat"); o.put("text", text); } catch (Exception ignored) { }
        Net.get().send(o);   // 房间 chat 服务端会回显给所有人（含自己）
        tlInput.setText("");
    }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("tr_lobby".equals(t)) {
            mode = m.optString("mode", mode);
            String first = m.optString("firstSeatPublicId", m.optString("firstSeat"));
            isFirst = myPublicId != null && myPublicId.equals(first);
            readyIds.clear();
            JSONArray r = m.optJSONArray("ready");
            if (r != null) for (int i = 0; i < r.length(); i++) readyIds.add(r.optString(i));
            // 准备面板广播自带成员卡（头像/昵称），不依赖额外的 room_members
            JSONArray mm = m.optJSONArray("members");
            if (mm != null && mm.length() > 0) members = mm;
            renderSeats();
            updateButton();
        } else if ("room_members".equals(t) || "room_seats".equals(t)) {
            JSONArray mm = m.optJSONArray("members");
            if (mm != null && mm.length() > 0) members = mm;
            renderSeats();
        } else if ("tr_started".equals(t)) {
            started = true;
            Net.get().removeListener(this);
            android.content.Intent it = new android.content.Intent(this, TetrisActivity.class);
            it.putExtra("count", m.optInt("count", members.length()));
            it.putExtra("mode", m.optString("mode", mode));
            JSONArray players = m.optJSONArray("players");
            it.putExtra("players", players != null ? players.toString() : "[]");
            startActivity(it);
            finish();
        } else if ("tr_lobby_closed".equals(t)) {
            toast("房主关闭了准备");
            finish();
        } else if ("chat".equals(t)) {
            appendChat("💬 " + m.optString("from", "玩家") + "：" + m.optString("text"));
        } else if ("global_broadcast".equals(t)) {
            String text = m.optString("text", "");
            if (fx != null) fx.showBarrage(text);
            appendChat("📢 " + text);
        } else if ("gift_broadcast".equals(t)) {
            String toName = m.optString("toName");
            appendChat("🎁 " + m.optString("fromName") + " 送给 "
                    + (TextUtils.isEmpty(toName) ? "全场" : toName) + " "
                    + m.optString("emoji") + " " + m.optString("name"));
        } else if ("room_member_joined".equals(t)) {
            appendChat("👋 " + m.optString("name", "玩家") + " 加入了房间");
        } else if ("err".equals(t)) {
            toast(m.optString("msg"));
        }
    }

    @Override public void onOpen() { }
    private void finishStaleRoomSession() {
        if (isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，准备房间已结束");
        finish();
    }
    @Override public void onSessionEnded(String reason) { finishStaleRoomSession(); }
    @Override public void onClosed(String reason) { finishStaleRoomSession(); }
    @Override public void onError(String reason) { finishStaleRoomSession(); }

    @Override
    protected void onDestroy() {
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
        // 直达准备页后返回大厅要退房，否则房间成员/麦位残留
        if (!started) {
            JSONObject o = new JSONObject();
            try { o.put("t", "tr_lobby_close"); Net.get().send(o); } catch (Exception ignored) { }
            try { o.put("t", "room_leave"); Net.get().send(o); } catch (Exception ignored) { }
        }
        if (fx != null) fx.destroy();
        super.onDestroy();
    }
}
