package com.kaimaila.app;

import android.content.Context;
import android.content.Intent;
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

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 私聊页面：与指定用户收发 dm 消息 */
public class ChatActivity extends AppCompatActivity implements Net.Listener {

    private final List<JSONObject> msgs = new ArrayList<>();
    private MsgAdapter adapter;
    private String peerId, peerPublicId, peerName, peerAvatar;
    private String waitingReportId = "";
    private String waitingBlockId = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_chat);
        EdgeToEdgeHelper.apply(this);
        peerId = getIntent().getStringExtra("id");
        peerPublicId = getIntent().getStringExtra("publicId");
        peerName = getIntent().getStringExtra("name");
        peerAvatar = getIntent().getStringExtra("avatar");
        if (peerId == null) peerId = "";
        if (peerPublicId == null) peerPublicId = "";
        if (peerName == null) peerName = "玩家";

        ((TextView) findViewById(R.id.chatTitle)).setText(peerName);
        Avatar.apply((TextView) findViewById(R.id.chatProfileAvatar), peerName, peerAvatar);
        boolean isBot = peerId != null && peerId.startsWith("bot_");
        ((TextView) findViewById(R.id.chatSub)).setText(isBot
                ? "AI陪伴 · 自动回复" : "私信 · 仅两人可见");
        findViewById(R.id.chatSafety).setOnClickListener(v -> showSafetyMenu());
        findViewById(R.id.chatProfileAvatar).setOnClickListener(v -> openProfile());
        findViewById(R.id.chatTitle).setOnClickListener(v -> openProfile());

        adapter = new MsgAdapter(this, msgs, Net.get().myId);
        ((ListView) findViewById(R.id.chatList)).setAdapter(adapter);

        findViewById(R.id.chatBack).setOnClickListener(v -> finish());
        findViewById(R.id.chatSend).setOnClickListener(v -> {
            EditText input = findViewById(R.id.chatInput);
            String text = input.getText().toString().trim();
            if (text.isEmpty()) return;
            boolean sent = false;
            String probeId = "";
            try {
                JSONObject o = new JSONObject();
                o.put("t", "dm_send");
                if (!peerPublicId.isEmpty()) o.put("toPublicId", peerPublicId); else o.put("to", peerId);
                o.put("text", text);
                sent = Net.get().send(o);
                probeId = o.optString("_probeId", "");
            } catch (Exception ignored) { }
            if (!sent) {
                toast("未连接，消息未发出");
                return; // 保留输入，且不把未入队的消息伪装成本地已发送。
            }
            // 本机队列接收后先展示；dm_sent 回执到达时会用服务端消息替换这条临时消息。
            try {
                JSONObject mine = new JSONObject();
                mine.put("from", Net.get().myPublicId == null || Net.get().myPublicId.isEmpty()
                        ? (Net.get().myId == null ? "me" : Net.get().myId) : Net.get().myPublicId);
                mine.put("text", text);
                mine.put("avatar", Net.get().myAvatar == null ? "" : Net.get().myAvatar);
                mine.put("localId", text + "|" + System.currentTimeMillis());
                if (!probeId.isEmpty()) mine.put("_probeId", probeId);
                msgs.add(mine);
                adapter.notifyDataSetChanged();
                ((ListView) findViewById(R.id.chatList)).setSelection(msgs.size() - 1);
            } catch (Exception ignored) { }
            input.setText("");
        });
    }

    @Override protected void onResume() { super.onResume(); Net.get().addListener(this); }
    @Override protected void onPause() { Net.get().removeListener(this); super.onPause(); }
    @Override protected void onDestroy() { Net.get().removeListener(this); super.onDestroy(); }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("profile".equals(t) || "avatar_ok".equals(t)) {
            String id = m.optString("id");
            String publicId = m.optString("publicId", "");
            String av = m.optString("avatar", "");
            String nm = m.optString("name", "");
            if (matchesPeer(id, publicId)) {
                if (!av.isEmpty()) peerAvatar = av;
                if (!nm.isEmpty()) {
                    peerName = nm;
                    ((TextView) findViewById(R.id.chatTitle)).setText(peerName);
                }
                Avatar.apply((TextView) findViewById(R.id.chatProfileAvatar), peerName, peerAvatar);
            } else if (id.equals(Net.get().myId) || publicId.equals(Net.get().myPublicId)) {
                if (!av.isEmpty()) Net.get().myAvatar = av;
            }
            try {
                for (JSONObject msg : msgs) {
                    if (!id.equals(msg.optString("from")) && !publicId.equals(msg.optString("from"))) continue;
                    if (!av.isEmpty()) msg.put("avatar", av);
                    if (!nm.isEmpty()) msg.put("name", nm);
                }
            } catch (Exception ignored) { }
            adapter.notifyDataSetChanged();
            return;
        }
        if ("report_ok".equals(t) && !waitingReportId.isEmpty()
                && waitingReportId.equals(m.optString("requestId"))) {
            waitingReportId = "";
            toast(m.optString("msg", "举报已提交"));
            return;
        }
        if ("block_ok".equals(t) && !waitingBlockId.isEmpty()
                && waitingBlockId.equals(m.optString("requestId"))) {
            waitingBlockId = "";
            toast(m.optBoolean("blocked") ? "已拉黑，对方无法继续私信或关注你" : "已解除拉黑");
            finish();
            return;
        }
        if ("err".equals(t)) {
            String failedProbeId = m.optString("_probeId", "");
            if (!failedProbeId.isEmpty()) {
                for (int i = msgs.size() - 1; i >= 0; i--) {
                    if (failedProbeId.equals(msgs.get(i).optString("_probeId"))) {
                        msgs.remove(i);
                        adapter.notifyDataSetChanged();
                        break;
                    }
                }
            }
            String requestId = m.optString("requestId");
            if (!waitingReportId.isEmpty() && waitingReportId.equals(requestId)) {
                waitingReportId = "";
                toast(m.optString("msg", "举报未能提交"));
                return;
            }
            if (!waitingBlockId.isEmpty() && waitingBlockId.equals(requestId)) {
                waitingBlockId = "";
                toast(m.optString("msg", "拉黑未能完成"));
                return;
            }
        }
        if ("err".equals(t) && "blocked".equals(m.optString("code"))) {
            toast(m.optString("msg", "你们之间暂时无法发送消息")); return;
        }
        boolean sentAck = "dm_sent".equals(t);
        if (!"dm".equals(t) && !sentAck) return;
        String from = m.optString("from", "");
        String fromPublicId = m.optString("fromPublicId", from);
        // dm_sent 是「我发给对方」的回执。会话校验：to 或 peerId 命中当前会话才处理；
        // 失配时直接忽略（乐观插入已经显示了消息，不依赖回执）。
        if (sentAck) {
            String to = m.optString("to"), pid = m.optString("peerId");
            String toPublicId = m.optString("peerPublicId", m.optString("toPublicId", ""));
            if (!matchesPeer(to, toPublicId) && !matchesPeer(pid, toPublicId)) return;
        } else if (!matchesPeer(from, fromPublicId)) return;
        try {
            if (sentAck) {
                // 回执到达：移除一条本地乐观插入的同文消息，避免重复显示
                String ackText = m.optString("text");
                String ackProbeId = m.optString("_probeId", "");
                for (int i = msgs.size() - 1; i >= 0; i--) {
                    JSONObject lm = msgs.get(i);
                    if (!ackProbeId.isEmpty() && ackProbeId.equals(lm.optString("_probeId"))) {
                        msgs.remove(i); break;
                    }
                    if (lm.has("localId") && ackText.equals(lm.optString("text"))) {
                        msgs.remove(i); break;
                    }
                }
            }
            JSONObject msg = new JSONObject();
            msg.put("from", fromPublicId);
            msg.put("text", m.optString("text"));
            String av = m.optString("fromAvatar", "");
            if (av.isEmpty()) av = matchesPeer(from, fromPublicId)
                    ? (peerAvatar == null ? Avatar.of(fromPublicId) : peerAvatar)
                    : (Net.get().myAvatar == null ? Avatar.of(fromPublicId) : Net.get().myAvatar);
            msg.put("avatar", av);
            msgs.add(msg);
            adapter.notifyDataSetChanged();
        } catch (Exception ignored) { }
    }

    @Override public void onOpen() { }
    @Override public void onClosed(String reason) { toast("连接已断开"); }
    @Override public void onError(String reason) { toast("连接失败"); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    private void showSafetyMenu() {
        if (!hasPeer()) return;
        String[] choices = {"举报该用户", "拉黑该用户"};
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("关系与安全")
                .setItems(choices, (d, which) -> {
                    if (which == 0) reportPeer();
                    else blockPeer();
                }).setNegativeButton("取消", null).create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void openProfile() {
        if (!hasPeer()) return;
        Intent it = new Intent(this, UserProfileActivity.class);
        it.putExtra("id", peerId); it.putExtra("publicId", peerPublicId);
        it.putExtra("name", peerName); it.putExtra("avatar", peerAvatar);
        startActivity(it);
    }

    private void reportPeer() {
        if (!waitingReportId.isEmpty()) { toast("举报正在提交"); return; }
        UserReportDialog.show(this, peerName, (reason, requestId) -> {
            try {
                JSONObject o = new JSONObject();
                o.put("t", "report");
                if (!peerPublicId.isEmpty()) o.put("toPublicId", peerPublicId); else o.put("to", peerId);
                o.put("reason", reason);
                o.put("context", "私聊会话");
                o.put("requestId", requestId);
                boolean sent = Net.get().send(o);
                if (sent) {
                    waitingReportId = requestId;
                    expireRequest(requestId, true);
                }
                else toast("服务器未连接，举报未提交");
                return sent;
            } catch (Exception ignored) {
                toast("举报未能提交，请重试");
                return false;
            }
        });
    }

    private void blockPeer() {
        if (!waitingBlockId.isEmpty()) { toast("拉黑请求正在处理"); return; }
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("拉黑 " + peerName + "？")
                .setMessage("拉黑后将互相无法私聊、关注，对方也不会出现在你的推荐中。")
                .setNegativeButton("取消", null)
                .setPositiveButton("拉黑", (d, w) -> {
                    try {
                        String requestId = "block_chat_" + java.util.UUID.randomUUID().toString().replace("-", "");
                        JSONObject o = new JSONObject();
                        o.put("t", "block");
                        if (!peerPublicId.isEmpty()) o.put("toPublicId", peerPublicId); else o.put("to", peerId);
                        o.put("requestId", requestId);
                        if (Net.get().send(o)) {
                            waitingBlockId = requestId;
                            expireRequest(requestId, false);
                        }
                        else toast("服务器未连接，拉黑未完成");
                    } catch (Exception ignored) { toast("拉黑未能完成，请重试"); }
                }).create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void expireRequest(String requestId, boolean report) {
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            String active = report ? waitingReportId : waitingBlockId;
            if (!requestId.equals(active)) return;
            if (report) waitingReportId = ""; else waitingBlockId = "";
            toast("服务器暂未确认，稍后可重试");
        }, 15000L);
    }

    private boolean hasPeer() { return !peerPublicId.isEmpty() || !peerId.isEmpty(); }

    private boolean matchesPeer(String id, String publicId) {
        return (!peerPublicId.isEmpty() && peerPublicId.equals(publicId))
                || (!peerId.isEmpty() && peerId.equals(id));
    }

    private static class MsgAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        private final String myId;
        MsgAdapter(Context c, List<JSONObject> d, String id) {
            ctx = c; data = d; myId = id;
        }
        public int getCount() { return data.size(); }
        public Object getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_chat_msg, parent, false) : cv;
            JSONObject msg = data.get(i);
            String curMyId = (Net.get().myPublicId == null || Net.get().myPublicId.isEmpty())
                    ? Net.get().myId : Net.get().myPublicId;
            boolean mine = msg.optString("from").equals(curMyId != null ? curMyId : myId);
            TextView bubble = v.findViewById(R.id.chatBubble);
            TextView avatar = v.findViewById(R.id.chatAvatar);
            bubble.setText(msg.optString("text"));
            bubble.setBackgroundResource(mine ? R.drawable.dm_bubble_out : R.drawable.dm_bubble_in);
            // 头像以消息快照为准（profile 事件会改写它），全局缓存兜底，
            // 不再用构造时的 final peerAvatar——对方改头像后会永远显示旧图。
            Avatar.apply(avatar, msg.optString("avatar",
                    mine ? "" : Avatar.of(msg.optString("from"))));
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
