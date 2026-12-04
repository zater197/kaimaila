package com.kaimaila.app;

import android.content.Context;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 私聊页面：与指定用户收发 dm 消息 */
public class ChatActivity extends AppCompatActivity implements Net.Listener {

    private final List<JSONObject> msgs = new ArrayList<>();
    private MsgAdapter adapter;
    private String peerId, peerName, peerAvatar;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_chat);
        peerId = getIntent().getStringExtra("id");
        peerName = getIntent().getStringExtra("name");
        peerAvatar = getIntent().getStringExtra("avatar");
        if (peerName == null) peerName = "玩家";

        ((TextView) findViewById(R.id.chatTitle)).setText(peerName);
        boolean isBot = peerId != null && peerId.startsWith("bot_");
        ((TextView) findViewById(R.id.chatSub)).setText(isBot
                ? "AI 陪玩 · 在线秒回" : "私信 · 仅两人可见");

        adapter = new MsgAdapter(this, msgs, Net.get().myId, peerAvatar);
        ((ListView) findViewById(R.id.chatList)).setAdapter(adapter);

        findViewById(R.id.chatBack).setOnClickListener(v -> finish());
        findViewById(R.id.chatSend).setOnClickListener(v -> {
            EditText input = findViewById(R.id.chatInput);
            String text = input.getText().toString().trim();
            if (text.isEmpty()) return;
            try {
                JSONObject o = new JSONObject();
                o.put("t", "dm_send"); o.put("to", peerId); o.put("text", text);
                Net.get().send(o);
            } catch (Exception ignored) { }
            input.setText("");
        });
    }

    @Override protected void onResume() { super.onResume(); Net.get().addListener(this); }
    @Override protected void onDestroy() { Net.get().removeListener(this); super.onDestroy(); }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("profile".equals(t) || "avatar_ok".equals(t)) {
            String id = m.optString("id");
            String av = m.optString("avatar", "");
            if (av.isEmpty()) return;
            if (id.equals(peerId)) { peerAvatar = av; ((TextView) findViewById(R.id.chatTitle)).setText(peerName); }
            else if (id.equals(Net.get().myId)) Net.get().myAvatar = av;
            try {
                for (JSONObject msg : msgs) if (id.equals(msg.optString("from"))) msg.put("avatar", av);
            } catch (Exception ignored) { }
            adapter.notifyDataSetChanged();
            return;
        }
        boolean sentAck = "dm_sent".equals(t);
        if (!"dm".equals(t) && !sentAck) return;
        String from = m.optString("from");
        // dm_sent 是「我发给对方」的回执；只接受属于当前会话对象(to)的那一条。
        if (sentAck ? !peerId.equals(m.optString("to")) : !peerId.equals(from)) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("from", from);
            msg.put("text", m.optString("text"));
            String av = m.optString("fromAvatar", "");
            if (av.isEmpty()) av = from.equals(peerId)
                    ? (peerAvatar == null ? Avatar.of(from) : peerAvatar)
                    : (Net.get().myAvatar == null ? Avatar.of(from) : Net.get().myAvatar);
            msg.put("avatar", av);
            msgs.add(msg);
            adapter.notifyDataSetChanged();
        } catch (Exception ignored) { }
    }

    @Override public void onOpen() { }
    @Override public void onClosed(String reason) { toast("连接已断开"); }
    @Override public void onError(String reason) { toast("连接失败"); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    private static class MsgAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        private final String myId;
        private final String peerAvatar;
        MsgAdapter(Context c, List<JSONObject> d, String id, String pa) {
            ctx = c; data = d; myId = id; peerAvatar = pa;
        }
        public int getCount() { return data.size(); }
        public Object getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_chat_msg, parent, false) : cv;
            JSONObject msg = data.get(i);
            boolean mine = msg.optString("from").equals(myId);
            TextView bubble = v.findViewById(R.id.chatBubble);
            TextView avatar = v.findViewById(R.id.chatAvatar);
            bubble.setText(msg.optString("text"));
            bubble.setBackgroundResource(mine ? R.drawable.dm_bubble_out : R.drawable.dm_bubble_in);
            Avatar.apply(avatar, msg.optString("avatar", mine ? "" : peerAvatar));
            if (Avatar.decode(msg.optString("avatar", "")) == null) avatar.setText(mine ? "我" : "?");
            LinearLayout row = v.findViewById(R.id.chatRow);
            row.setGravity(mine ? android.view.Gravity.END : android.view.Gravity.START);
            // 我方气泡在左、头像在右：通过翻转子 view 顺序实现
            if (mine) {
                row.removeAllViews();
                row.addView(bubble);
                row.addView(avatar);
                LinearLayout.LayoutParams bp = (LinearLayout.LayoutParams) bubble.getLayoutParams();
                bp.setMargins(0, 0, 8, 0);
                bubble.setLayoutParams(bp);
            }
            return v;
        }
    }
}
