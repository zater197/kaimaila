package com.kaimaila.app;

import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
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

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;

/** 联盟群聊：消息、成员和身份均来自服务端公开投影。 */
public class FamilyActivity extends AppCompatActivity implements Net.Listener {
    private final List<JSONObject> messages = new ArrayList<>();
    private final HashSet<String> seen = new HashSet<>();
    private MessageAdapter adapter;
    private String familyId = "";
    private JSONObject currentFamily;
    private TextView title, meta, members;
    private ListView list;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_family);
        EdgeToEdgeHelper.apply(this);
        title = findViewById(R.id.familyTitle);
        meta = findViewById(R.id.familyMeta);
        members = findViewById(R.id.familyMembers);
        list = findViewById(R.id.familyChatList);
        adapter = new MessageAdapter();
        list.setAdapter(adapter);
        findViewById(R.id.familyBack).setOnClickListener(v -> finish());
        findViewById(R.id.familyRefresh).setOnClickListener(v -> requestHistory());
        findViewById(R.id.familyChatSend).setOnClickListener(v -> sendMessage());
        members.setOnClickListener(v -> openMemberManager());
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        requestHistory();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        super.onPause();
    }

    private void requestHistory() {
        try {
            JSONObject o = new JSONObject().put("t", "family_chat_history");
            if (!familyId.isEmpty()) o.put("familyId", familyId);
            if (!Net.get().send(o)) toast("连接未就绪");
        } catch (Exception ignored) { }
    }

    private void sendMessage() {
        EditText input = findViewById(R.id.familyChatInput);
        String text = input.getText().toString().trim();
        if (text.isEmpty()) return;
        try {
            JSONObject o = new JSONObject()
                    .put("t", "family_chat_send")
                    .put("text", text)
                    .put("clientMessageId", "cm_" + UUID.randomUUID());
            if (!Net.get().send(o)) { toast("连接未就绪"); return; }
            input.setText("");
        } catch (Exception ignored) { }
    }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("family_chat_history".equals(t)) {
            runOnUiThread(() -> {
                familyId = m.optString("familyId", familyId);
                renderFamily(m.optJSONObject("family"));
                messages.clear(); seen.clear();
                JSONArray arr = m.optJSONArray("messages");
                if (arr != null) for (int i = 0; i < arr.length(); i++) addMessage(arr.optJSONObject(i));
                adapter.notifyDataSetChanged();
                if (adapter.getCount() > 0) list.setSelection(adapter.getCount() - 1);
            });
            return;
        }
        if ("family_chat_message".equals(t)) {
            if (!familyId.isEmpty() && !familyId.equals(m.optString("familyId"))) return;
            runOnUiThread(() -> {
                if (familyId.isEmpty()) familyId = m.optString("familyId", "");
                addMessage(m.optJSONObject("message"));
                adapter.notifyDataSetChanged();
                if (adapter.getCount() > 0) list.setSelection(adapter.getCount() - 1);
            });
            return;
        }
        if ("err".equals(t) && m.optString("code").startsWith("family_chat")) {
            runOnUiThread(() -> toast(m.optString("msg", "联盟消息发送失败")));
            return;
        }
        if ("family_member_action_ok".equals(t)) {
            runOnUiThread(() -> {
                toast("联盟成员状态已更新");
                requestHistory();
            });
            return;
        }
        if ("err".equals(t) && m.optString("code").startsWith("family_member_action")) {
            runOnUiThread(() -> toast(m.optString("msg", "联盟成员操作失败")));
        }
    }

    private void addMessage(JSONObject message) {
        if (message == null) return;
        String id = message.optString("messageId", "");
        if (!id.isEmpty() && !seen.add(id)) return;
        messages.add(message);
        if (messages.size() > 80) messages.remove(0);
    }

    private void renderFamily(JSONObject family) {
        if (family == null) return;
        currentFamily = family;
        title.setText(family.optString("name", "联盟群聊"));
        meta.setText(family.optInt("members", 0) + " 人 · 联盟币 " + family.optInt("coins", 0)
                + " · 签到 " + family.optInt("signedCount", 0) + "/" + family.optInt("requiredSignins", 0));
        JSONArray arr = family.optJSONArray("memberList");
        StringBuilder sb = new StringBuilder("成员：");
        if (arr != null) {
            for (int i = 0; i < Math.min(6, arr.length()); i++) {
                JSONObject x = arr.optJSONObject(i);
                if (x == null) continue;
                if (i > 0) sb.append("  ");
                if (x.optBoolean("isHost")) sb.append("👑");
                else if (x.optBoolean("isAdmin")) sb.append("🛡");
                sb.append(x.optString("name", "玩家"));
            }
            if (arr.length() > 6) sb.append("  +").append(arr.length() - 6);
        }
        members.setText(sb.toString());
        members.setClickable(family.optBoolean("canManage") || hasCurrentMember(family));
        members.setContentDescription(family.optBoolean("canManage") ? "点击管理联盟成员" : "联盟成员列表");
    }

    private boolean hasCurrentMember(JSONObject family) {
        String me = PlatformManager.get().profile.optString("publicId", "");
        JSONArray arr = family == null ? null : family.optJSONArray("memberList");
        if (me.isEmpty() || arr == null) return false;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject row = arr.optJSONObject(i);
            if (row != null && me.equals(row.optString("publicId", ""))) return true;
        }
        return false;
    }

    /** 成员卡是联盟治理入口：服务端再次校验房主/管理员权限，客户端只提交公开开麦号。 */
    private void openMemberManager() {
        if (currentFamily == null) return;
        JSONArray arr = currentFamily.optJSONArray("memberList");
        if (arr == null || arr.length() == 0) return;
        String me = PlatformManager.get().profile.optString("publicId", "");
        ArrayList<JSONObject> rows = new ArrayList<>();
        ArrayList<String> labels = new ArrayList<>();
        boolean canManage = currentFamily.optBoolean("canManage");
        for (int i = 0; i < arr.length(); i++) {
            JSONObject row = arr.optJSONObject(i);
            if (row == null) continue;
            String prefix = row.optBoolean("isHost") ? "👑 " : row.optBoolean("isAdmin") ? "🛡 " : "";
            rows.add(row);
            labels.add(prefix + row.optString("name", "玩家") + " · " + row.optString("publicId", ""));
        }
        if (!canManage) {
            toast("你可以点击自己的成员卡退出联盟");
            int mine = -1;
            for (int i = 0; i < rows.size(); i++) if (me.equals(rows.get(i).optString("publicId", ""))) { mine = i; break; }
            if (mine >= 0) openMemberActions(rows.get(mine), true);
            return;
        }
        final ArrayList<JSONObject> safeRows = rows;
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle("联盟成员")
                .setItems(labels.toArray(new String[0]), (dialog, which) -> openMemberActions(safeRows.get(which), false))
                .setNegativeButton("关闭", null)
                .show();
    }

    private void openMemberActions(JSONObject row, boolean selfOnly) {
        if (row == null) return;
        String publicId = row.optString("publicId", "");
        if (publicId.isEmpty()) return;
        if (row.optBoolean("isHost") && !selfOnly) { toast("房主不能被踢出"); return; }
        String me = PlatformManager.get().profile.optString("publicId", "");
        ArrayList<String> actions = new ArrayList<>();
        ArrayList<String> keys = new ArrayList<>();
        if (selfOnly || me.equals(publicId)) { actions.add("退出联盟"); keys.add("leave"); }
        if (!selfOnly && !row.optBoolean("isHost")) {
            actions.add(row.optBoolean("isAdmin") ? "取消管理员" : "设置管理员");
            keys.add(row.optBoolean("isAdmin") ? "admin_remove" : "admin_add");
            actions.add("踢出联盟"); keys.add("kick");
        }
        if (actions.isEmpty()) return;
        new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(row.optString("name", "成员"))
                .setItems(actions.toArray(new String[0]), (dialog, which) -> {
                    PlatformManager.get().familyMemberAction(familyId, keys.get(which), publicId);
                    toast("已提交联盟成员操作");
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private int dp(int n) { return (int) (n * getResources().getDisplayMetrics().density + 0.5f); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    @Override public void onOpen() { }
    @Override public void onClosed(String reason) { toast("连接已断开"); }
    @Override public void onError(String reason) { toast("连接失败"); }

    private final class MessageAdapter extends BaseAdapter {
        @Override public int getCount() { return messages.size(); }
        @Override public Object getItem(int position) { return messages.get(position); }
        @Override public long getItemId(int position) { return position; }

        @Override public View getView(int position, View convertView, ViewGroup parent) {
            JSONObject m = messages.get(position);
            LinearLayout row = new LinearLayout(FamilyActivity.this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(4), dp(6), dp(4), dp(6));

            TextView avatar = new TextView(FamilyActivity.this);
            avatar.setLayoutParams(new LinearLayout.LayoutParams(dp(36), dp(36)));
            avatar.setGravity(Gravity.CENTER);
            avatar.setTextSize(15);
            avatar.setBackgroundResource(R.drawable.bg_avatar_circle);
            Avatar.apply(avatar, m.optString("fromName", "玩家"), m.optString("fromAvatar", ""));

            LinearLayout body = new LinearLayout(FamilyActivity.this);
            body.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams bodyLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            bodyLp.setMargins(dp(8), 0, 0, 0);
            body.setLayoutParams(bodyLp);

            TextView name = new TextView(FamilyActivity.this);
            name.setText(m.optString("fromName", "玩家") + "  开麦号 " + m.optString("fromPublicId", ""));
            name.setTextColor(getResources().getColor(R.color.faint));
            name.setTextSize(12);
            TextView text = new TextView(FamilyActivity.this);
            text.setText(m.optString("text", ""));
            text.setTextColor(getResources().getColor(R.color.txt));
            text.setTextSize(14);
            text.setPadding(dp(10), dp(8), dp(10), dp(8));
            text.setBackgroundResource(R.drawable.dm_card);
            LinearLayout.LayoutParams textLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            textLp.setMargins(0, dp(3), 0, 0);
            text.setLayoutParams(textLp);
            body.addView(name); body.addView(text); row.addView(avatar); row.addView(body);

            avatar.setOnClickListener(v -> {
                Intent it = new Intent(FamilyActivity.this, UserProfileActivity.class);
                it.putExtra("publicId", m.optString("fromPublicId", ""));
                it.putExtra("name", m.optString("fromName", "玩家"));
                it.putExtra("avatar", m.optString("fromAvatar", ""));
                startActivity(it);
            });
            return row;
        }
    }
}
