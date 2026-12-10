package com.kaimaila.app;

import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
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
 * 公开资料页：身份、关系、成长、展示资产和礼物图鉴统一从服务端快照渲染。
 * 钱包/生日/设备等私密信息不在协议里，页面也不从本地推算等级。
 */
public class UserProfileActivity extends AppCompatActivity implements Net.Listener {
    private String uid = "";
    private String publicId = "";
    private String name = "玩家";
    private String avatar = "";
    private JSONObject latest;
    private boolean assetsExpanded;
    private boolean waitingProfileEditor;
    private String waitingReportId = "";
    private String waitingBlockId = "";
    private String waitingRelationshipId = "";
    private String waitingRelationshipAction = "";

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_user_profile);
        EdgeToEdgeHelper.apply(this);
        uid = getIntent().getStringExtra("id");
        publicId = getIntent().getStringExtra("publicId");
        name = getIntent().getStringExtra("name");
        avatar = getIntent().getStringExtra("avatar");
        if (uid == null) uid = "";
        if (publicId == null) publicId = "";
        if (name == null || name.isEmpty()) name = "玩家";
        if (avatar == null) avatar = "";

        ((TextView) findViewById(R.id.profileBack)).setOnClickListener(v -> finish());
        View more = findViewById(R.id.profileMore);
        more.setContentDescription("更多用户操作");
        more.setOnClickListener(v -> showMore());
        findViewById(R.id.profileMessage).setOnClickListener(v -> openChat());
        findViewById(R.id.profileFollow).setOnClickListener(v -> toggleFollow());
        findViewById(R.id.profileCpAction).setOnClickListener(v -> relationshipAction("cp"));
        findViewById(R.id.profileBrotherAction).setOnClickListener(v -> relationshipAction("brother"));
        findViewById(R.id.profileRingAction).setOnClickListener(v -> requestRingInventory());
        findViewById(R.id.profileRelationshipReject).setOnClickListener(v -> confirmRejectRelationship());
        findViewById(R.id.profileWeddingAction).setOnClickListener(v -> openWeddingCenter());
        findViewById(R.id.profileHero).setOnClickListener(v -> requestProfile());
        renderPreview();
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        requestProfile();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        super.onPause();
    }

    @Override protected void onDestroy() {
        Net.get().removeListener(this);
        super.onDestroy();
    }

    private void renderPreview() {
        ((TextView) findViewById(R.id.profileName)).setText(name);
        ((TextView) findViewById(R.id.profileId)).setText("开麦号 · " + (publicId.isEmpty() ? "加载中" : publicId));
        ((TextView) findViewById(R.id.profileOnline)).setText("资料加载中 · 服务端校验关系");
        Avatar.apply((TextView) findViewById(R.id.profileAvatar), name, avatar);
    }

    private void openProfileEditor() {
        if (!Net.get().isOpen()) {
            toast("服务器未连接，暂时无法读取资料");
            return;
        }
        if (waitingProfileEditor) return;
        waitingProfileEditor = true;
        JSONObject request = new JSONObject();
        try { request.put("t", "profile_get"); }
        catch (Exception ignored) { waitingProfileEditor = false; return; }
        if (!Net.get().send(request)) {
            waitingProfileEditor = false;
            toast("资料读取请求未送达");
        }
    }

    private void openProfileSetup(JSONObject profile) {
        Intent intent = new Intent(this, ProfileSetupActivity.class);
        intent.putExtra("edit", true);
        if (profile != null) {
            intent.putExtra("name", profile.optString("name", name));
            intent.putExtra("avatar", profile.optString("avatar", avatar));
            intent.putExtra("gender", profile.optString("gender", ""));
            intent.putExtra("birthDateSet", profile.optBoolean("birthDateSet", false));
            intent.putExtra("bio", profile.optString("bio", ""));
            JSONArray tags = profile.optJSONArray("tags");
            intent.putExtra("tags", tags == null ? "[]" : tags.toString());
            intent.putExtra("profileStyle", profile.optString("profileStyle", "aurora"));
        }
        startActivity(intent);
    }
    private void requestProfile() {
        if (!Net.get().isOpen()) {
            toast("服务器未连接");
            return;
        }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "user_profile");
            if (!publicId.isEmpty()) o.put("publicId", publicId);
            else if (!uid.isEmpty()) o.put("uid", uid); // 兼容旧版服务端/房间快照
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void render(JSONObject data) {
        latest = data;
        JSONObject u = data.optJSONObject("user");
        JSONObject rel = data.optJSONObject("relation");
        JSONObject p = data.optJSONObject("platform");
        if (u == null) return;
        String serverUid = u.optString("id", "");
        if (!serverUid.isEmpty()) uid = serverUid; // 新版公开资料不再下发此字段
        publicId = u.optString("publicId", publicId);
        name = u.optString("name", name);
        avatar = u.optString("avatar", avatar);
        ((TextView) findViewById(R.id.profileName)).setText(name);
        ((TextView) findViewById(R.id.profileId)).setText("开麦号 · " + publicId);
        ((TextView) findViewById(R.id.profileOnline)).setText(u.optBoolean("online") ? "● 在线" : "○ 最近不在线");
        ((TextView) findViewById(R.id.profileOnline)).setTextColor(Color.parseColor(u.optBoolean("online") ? "#2DE6C1" : "#8190AB"));
        Avatar.apply((TextView) findViewById(R.id.profileAvatar), name, avatar);
        renderIdentity(u);

        boolean self = isSelfProfile();
        String state = rel == null ? "stranger" : rel.optString("state", "stranger");
        TextView follow = findViewById(R.id.profileFollow);
        TextView message = findViewById(R.id.profileMessage);
        View more = findViewById(R.id.profileMore);
        View relationCard = findViewById(R.id.profileRelationCard);
        if (self) {
            more.setVisibility(View.GONE);
            follow.setVisibility(View.GONE);
            message.setText("编辑资料");
            message.setOnClickListener(v -> openProfileEditor());
            LinearLayout.LayoutParams messageParams = (LinearLayout.LayoutParams) message.getLayoutParams();
            messageParams.leftMargin = 0;
            message.setLayoutParams(messageParams);
            relationCard.setVisibility(View.GONE);
        } else {
            more.setVisibility(View.VISIBLE);
            follow.setVisibility(View.VISIBLE);
            follow.setEnabled(!"blocked_by".equals(state));
            follow.setText(followLabel(state));
            message.setEnabled(rel == null || rel.optBoolean("canMessage", true));
            message.setText(message.isEnabled() ? "私聊" : "暂不可私聊");
            LinearLayout.LayoutParams messageParams = (LinearLayout.LayoutParams) message.getLayoutParams();
            messageParams.leftMargin = dp(10);
            message.setLayoutParams(messageParams);
            relationCard.setVisibility(View.VISIBLE);
        }
        ((TextView) findViewById(R.id.profileRelationBadge)).setText(self ? "本人" : relationLabel(state));
        if (!self) renderRelation(rel);
        renderPlatform(p);
    }

    /** 把“我是谁”压缩成一眼能读懂的签名、标签和风格，不让资料页变成表格。 */
    private void renderIdentity(JSONObject u) {
        TextView bioView = findViewById(R.id.profileBio);
        String bio = u.optString("bio", "").trim();
        bioView.setText(bio.isEmpty() ? "这个人还没有写介绍" : "“" + bio + "”");
        bioView.setTextColor(Color.parseColor(bio.isEmpty() ? "#8190AB" : "#DCE6F7"));

        LinearLayout tags = findViewById(R.id.profileTags);
        tags.removeAllViews();
        JSONArray values = u.optJSONArray("tags");
        if (values != null) for (int i = 0; i < values.length(); i++) {
            String value = values.optString(i, "");
            if (value.isEmpty()) continue;
            TextView chip = new TextView(this);
            chip.setText("#" + value);
            chip.setTextSize(12);
            chip.setTextColor(Color.parseColor("#BDEFE2"));
            chip.setGravity(android.view.Gravity.CENTER);
            chip.setPadding(dp(10), dp(5), dp(10), dp(5));
            chip.setBackgroundResource(R.drawable.bg_pill_purple);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(30));
            lp.setMargins(0, 0, dp(7), 0);
            tags.addView(chip, lp);
        }
        if (u.optBoolean("automated", false)) addProfileTag(tags,
                u.optString("accountLabel", "AI陪伴"));

        String style = u.optString("profileStyle", "aurora");
        int[] colors;
        if ("midnight".equals(style)) colors = new int[]{0xFF171A37, 0xFF252A55};
        else if ("sunset".equals(style)) colors = new int[]{0xFF3A203E, 0xFF7C3E57};
        else if ("ocean".equals(style)) colors = new int[]{0xFF102D46, 0xFF1B596C};
        else if ("rose".equals(style)) colors = new int[]{0xFF3D203C, 0xFF75415E};
        else colors = new int[]{0xFF172A41, 0xFF233C57};
        GradientDrawable hero = new GradientDrawable(GradientDrawable.Orientation.TL_BR, colors);
        hero.setCornerRadius(dp(18));
        findViewById(R.id.profileHero).setBackground(hero);
    }

    private void addProfileTag(LinearLayout tags, String value) {
        TextView chip = new TextView(this);
        chip.setText(value == null || value.trim().isEmpty() ? "AI陪伴" : value.trim());
        chip.setTextSize(12);
        chip.setTextColor(Color.parseColor("#F6D58A"));
        chip.setGravity(android.view.Gravity.CENTER);
        chip.setPadding(dp(10), dp(5), dp(10), dp(5));
        chip.setBackgroundResource(R.drawable.bg_badge_gold);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(30));
        lp.setMargins(0, 0, dp(7), 0);
        tags.addView(chip, lp);
    }

    private String followLabel(String state) {
        if ("friend".equals(state)) return "已互关";
        if ("following".equals(state)) return "已关注";
        if ("follower".equals(state)) return "回关";
        if ("blocked".equals(state)) return "已拉黑";
        if ("blocked_by".equals(state)) return "不可操作";
        return "＋ 关注";
    }

    private String relationLabel(String state) {
        if ("friend".equals(state)) return "好友";
        if ("following".equals(state)) return "已关注";
        if ("follower".equals(state)) return "关注了你";
        if ("blocked".equals(state)) return "已拉黑";
        if ("blocked_by".equals(state)) return "暂不可见";
        return "陌生人";
    }

    private void renderRelation(JSONObject rel) {
        TextView text = findViewById(R.id.profileRelation);
        TextView next = findViewById(R.id.profileRelationNext);
        TextView relationship = findViewById(R.id.profileRelationship);
        TextView cp = findViewById(R.id.profileCpAction);
        TextView brother = findViewById(R.id.profileBrotherAction);
        TextView ring = findViewById(R.id.profileRingAction);
        LinearLayout actions = findViewById(R.id.profileRelationshipActions);
        TextView reject = findViewById(R.id.profileRelationshipReject);
        TextView wedding = findViewById(R.id.profileWeddingAction);
        boolean self = isSelfProfile();
        cp.setVisibility(View.GONE);
        brother.setVisibility(View.GONE);
        ring.setVisibility(View.GONE);
        actions.setVisibility(View.GONE);
        reject.setVisibility(View.GONE);
        wedding.setVisibility(View.GONE);
        setRelationshipActionWidth(cp, false);
        setRelationshipActionWidth(brother, false);
        setRelationshipActionWidth(ring, false);
        if (self) { text.setText("这是你自己的公开资料"); next.setText(""); return; }
        if (rel == null) { text.setText("还没有互动，从关注开始认识"); next.setText(""); return; }
        JSONObject intimacy = rel.optJSONObject("intimacy");
        if (intimacy == null) { text.setText("关系资料暂不可用"); next.setText(""); return; }
        String degree = intimacy.optString("degreeName", "陌生");
        int score = intimacy.optInt("score", 0);
        String social = rel.optBoolean("friend") ? "好友"
                : rel.optBoolean("following") ? "已关注"
                : rel.optBoolean("follower") ? "关注了你" : "未关注";
        text.setText(social + " · 亲密阶段：" + degree + " · 亲密值 " + score
                + " · 相处 " + intimacy.optInt("days", 0) + " 天");
        int target = intimacy.optInt("next", 0);
        next.setText(target > 0 ? "距离下一阶段还差 " + Math.max(0, target - score) + " 点，聊天、同玩和送礼会留下真实关系" : "已达到当前最高阶段");

        JSONObject rv = rel.optJSONObject("relationship");
        JSONObject bond = rv == null ? null : rv.optJSONObject("bond");
        JSONObject pending = rv == null ? null : rv.optJSONObject("pending");
        boolean blocked = rel.optBoolean("blocked") || rel.optBoolean("blockedBy");
        if (blocked) {
            relationship.setText("关系资产暂不可操作");
            return;
        }
        if (bond != null) {
            JSONObject br = bond.optJSONObject("ring");
            String line = "已建立 " + bond.optString("typeName", "关系");
            if (br != null) line += " · " + br.optString("name", "戒指") + " " + br.optString("grade", "C");
            else line += " · 还没有绑定戒指";
            relationship.setText(line);
            ring.setVisibility(View.VISIBLE);
            ring.setText(br == null ? "绑定戒指" : "查看戒指");
            ring.setEnabled(waitingRelationshipId.isEmpty());
            ring.setTextColor(getColor(waitingRelationshipId.isEmpty() ? R.color.gold : R.color.faint));
            setRelationshipActionWidth(ring, true);
            actions.setVisibility(View.VISIBLE);
            if (!self && "cp".equals(bond.optString("type"))) {
                wedding.setVisibility(View.VISIBLE);
                wedding.setText("婚礼计划 · 与 " + name);
            }
            return;
        }
        if (pending != null) {
            boolean forMe = pending.optBoolean("forMe");
            String type = pending.optString("type");
            relationship.setText(forMe ? "收到一份 " + pending.optString("typeName", "关系") + " 邀请" : "关系邀请已发出，等待对方确认");
            if (forMe && "cp".equals(type)) {
                cp.setText("同意 CP");
                cp.setVisibility(View.VISIBLE);
                cp.setEnabled(waitingRelationshipId.isEmpty());
                cp.setTextColor(getColor(waitingRelationshipId.isEmpty() ? R.color.green : R.color.faint));
                setRelationshipActionWidth(cp, true);
                actions.setVisibility(View.VISIBLE);
                reject.setVisibility(View.VISIBLE);
                reject.setEnabled(waitingRelationshipId.isEmpty());
                reject.setTextColor(getColor(waitingRelationshipId.isEmpty() ? R.color.pink : R.color.faint));
            } else if (forMe && "brother".equals(type)) {
                brother.setText("同意兄弟");
                brother.setVisibility(View.VISIBLE);
                brother.setEnabled(waitingRelationshipId.isEmpty());
                brother.setTextColor(getColor(waitingRelationshipId.isEmpty() ? R.color.green : R.color.faint));
                setRelationshipActionWidth(brother, true);
                actions.setVisibility(View.VISIBLE);
                reject.setVisibility(View.VISIBLE);
                reject.setEnabled(waitingRelationshipId.isEmpty());
                reject.setTextColor(getColor(waitingRelationshipId.isEmpty() ? R.color.pink : R.color.faint));
            }
            return;
        }
        boolean canCp = rv != null && rv.optBoolean("canApplyCp");
        boolean canBrother = rv != null && rv.optBoolean("canApplyBrother");
        relationship.setText(canCp ? "互关且亲密值已达 CP 门槛" : "关系申请需要互关，并按真实互动积累亲密值");
        cp.setVisibility(View.VISIBLE);
        brother.setVisibility(View.VISIBLE);
        cp.setEnabled(canCp && waitingRelationshipId.isEmpty());
        brother.setEnabled(canBrother && waitingRelationshipId.isEmpty());
        cp.setTextColor(getColor(canCp && waitingRelationshipId.isEmpty() ? R.color.green : R.color.faint));
        brother.setTextColor(getColor(canBrother && waitingRelationshipId.isEmpty() ? R.color.txt : R.color.faint));
        actions.setVisibility(View.VISIBLE);
    }

    private void setRelationshipActionWidth(TextView action, boolean fullWidth) {
        LinearLayout.LayoutParams params = (LinearLayout.LayoutParams) action.getLayoutParams();
        params.width = fullWidth ? LinearLayout.LayoutParams.MATCH_PARENT : 0;
        params.weight = fullWidth ? 0f : 1f;
        int margin = fullWidth || action.getId() == R.id.profileCpAction ? 0 : dp(7);
        params.leftMargin = margin;
        params.setMarginStart(margin);
        action.setLayoutParams(params);
    }

    private void confirmRejectRelationship() {
        if (latest == null || !hasTarget()) { toast("关系资料尚未同步"); return; }
        JSONObject relation = latest.optJSONObject("relation");
        JSONObject rv = relation == null ? null : relation.optJSONObject("relationship");
        JSONObject pending = rv == null ? null : rv.optJSONObject("pending");
        if (pending == null || !pending.optBoolean("forMe")) {
            toast("这份邀请已失效，请刷新资料");
            requestProfile();
            return;
        }
        if (!waitingRelationshipId.isEmpty()) { toast("关系操作正在提交"); return; }
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("拒绝关系邀请")
                .setMessage("拒绝后不会建立这段关系，对方会收到状态更新。")
                .setNegativeButton("再看看", null)
                .setPositiveButton("拒绝邀请", (d, which) -> rejectRelationship())
                .create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void rejectRelationship() {
        if (latest == null || !hasTarget() || !waitingRelationshipId.isEmpty()) return;
        JSONObject relation = latest.optJSONObject("relation");
        JSONObject rv = relation == null ? null : relation.optJSONObject("relationship");
        JSONObject pending = rv == null ? null : rv.optJSONObject("pending");
        if (pending == null || !pending.optBoolean("forMe")) {
            toast("邀请状态已变化，请刷新资料");
            requestProfile();
            return;
        }
        String requestId = "rel_" + UUID.randomUUID().toString().replace("-", "");
        try {
            JSONObject request = new JSONObject();
            request.put("t", "relationship_reject");
            if (!publicId.isEmpty()) request.put("publicId", publicId); else request.put("uid", uid);
            request.put("requestId", requestId);
            if (!Net.get().send(request)) { toast("服务器未连接，邀请未拒绝"); return; }
            waitingRelationshipId = requestId;
            waitingRelationshipAction = "reject";
            renderRelation(relation);
            expireRelationshipRequest(requestId);
        } catch (Exception ignored) { toast("拒绝邀请未能提交，请重试"); }
    }

    private void openWeddingCenter() {
        if (!hasTarget()) { toast("关系对象还未同步"); return; }
        Intent it = new Intent(this, WeddingActivity.class);
        it.putExtra("partnerUid", uid);
        it.putExtra("partnerPublicId", publicId);
        it.putExtra("partnerName", name);
        startActivity(it);
    }

    private void relationshipAction(String type) {
        if (latest == null || !hasTarget()) return;
        if (!waitingRelationshipId.isEmpty()) { toast("关系操作正在提交"); return; }
        JSONObject relation = latest.optJSONObject("relation");
        JSONObject rv = relation == null ? null : relation.optJSONObject("relationship");
        JSONObject pending = rv == null ? null : rv.optJSONObject("pending");
        try {
            JSONObject o = new JSONObject();
            String action;
            if (pending != null && pending.optBoolean("forMe") && type.equals(pending.optString("type"))) {
                o.put("t", "relationship_accept");
                action = "accept";
                String fromPublicId = pending.optString("fromPublicId", "");
                if (!fromPublicId.isEmpty()) o.put("publicId", fromPublicId);
                else o.put("uid", pending.optString("from", uid)); // 兼容旧版服务端
            } else {
                boolean can = rv != null && rv.optBoolean("canApply" + ("cp".equals(type) ? "Cp" : "Brother"));
                if (!can) { toast("先互相关注并继续互动，关系条件还未满足"); return; }
                o.put("t", "relationship_apply");
                action = "apply";
                if (!publicId.isEmpty()) o.put("publicId", publicId); else o.put("uid", uid);
                o.put("type", type);
            }
            String requestId = "rel_" + UUID.randomUUID().toString().replace("-", "");
            o.put("requestId", requestId);
            if (!Net.get().send(o)) { toast("服务器未连接，关系操作未提交"); return; }
            waitingRelationshipId = requestId;
            waitingRelationshipAction = action;
            renderRelation(relation);
            expireRelationshipRequest(requestId);
        } catch (Exception ignored) { toast("关系操作未能提交，请重试"); }
    }

    private void expireRelationshipRequest(String requestId) {
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            if (!requestId.equals(waitingRelationshipId)) return;
            waitingRelationshipId = "";
            waitingRelationshipAction = "";
            toast("服务器暂未确认关系操作，稍后可重试");
            requestProfile();
        }, 15000L);
    }

    private void requestRingInventory() {
        JSONObject relation = latest == null ? null : latest.optJSONObject("relation");
        JSONObject rv = relation == null ? null : relation.optJSONObject("relationship");
        if (rv == null || rv.optJSONObject("bond") == null) { toast("先建立 CP 或兄弟关系"); return; }
        try { JSONObject o = new JSONObject(); o.put("t", "ring_inventory"); Net.get().send(o); }
        catch (Exception ignored) { }
    }

    private void showRingPicker(JSONObject inv) {
        JSONObject relation = latest == null ? null : latest.optJSONObject("relation");
        JSONObject rv = relation == null ? null : relation.optJSONObject("relationship");
        JSONObject bond = rv == null ? null : rv.optJSONObject("bond");
        if (bond == null) return;
        JSONArray items = inv.optJSONArray("items");
        List<String> labels = new ArrayList<>();
        List<String> ids = new ArrayList<>();
        if (items != null) for (int i = 0; i < items.length(); i++) {
            JSONObject r = items.optJSONObject(i); if (r == null) continue;
            labels.add(r.optString("name", "戒指") + " · " + r.optString("grade", "C")
                    + (r.optBoolean("active", true) ? "" : " · 已过期"));
            ids.add(r.optString("id"));
        }
        JSONObject catalog = inv.optJSONObject("catalog");
        JSONArray shop = catalog == null ? null : catalog.optJSONArray("shop");
        if (labels.isEmpty() && shop != null) {
            for (int i = 0; i < shop.length(); i++) {
                JSONObject r = shop.optJSONObject(i); if (r == null) continue;
                labels.add("购买 " + r.optString("name", "戒指") + " · " + r.optInt("price") + "钻");
                ids.add("buy:" + r.optString("skuId"));
            }
        }
        if (labels.isEmpty()) { toast("暂时没有可用戒指"); return; }
        new AlertDialog.Builder(this).setTitle("关系戒指").setItems(labels.toArray(new String[0]), (d, which) -> {
            try {
                String id = ids.get(which);
                JSONObject o = new JSONObject();
                if (id.startsWith("buy:")) {
                    o.put("t", "ring_buy"); o.put("skuId", id.substring(4));
                    o.put("clientOrderId", "ring_" + UUID.randomUUID().toString().replace("-", ""));
                }
                else {
                    o.put("t", "ring_bind"); o.put("ringId", id);
                    o.put("clientOrderId", "ring_bind_" + UUID.randomUUID().toString().replace("-", ""));
                    if (!publicId.isEmpty()) o.put("publicId", publicId); else o.put("uid", uid);
                }
                Net.get().send(o);
            } catch (Exception ignored) { }
        }).setNegativeButton("取消", null).show();
    }

    private void renderPlatform(JSONObject p) {
        if (p == null) return;
        JSONObject vip = p.optJSONObject("vip");
        JSONObject pop = p.optJSONObject("popularity");
        JSONObject glory = p.optJSONObject("glory");
        JSONObject noble = p.optJSONObject("noble");
        ((TextView) findViewById(R.id.profileVip)).setText("消费 VIP\nLv." + (vip == null ? 0 : vip.optInt("level")));
        ((TextView) findViewById(R.id.profilePop)).setText("魅力 人气\nLv." + (pop == null ? 0 : pop.optInt("level")));
        ((TextView) findViewById(R.id.profileGlory)).setText("活跃 荣耀\nLv." + (glory == null ? 0 : glory.optInt("level")));
        int nobleLevel = noble == null ? 0 : noble.optInt("level");
        String nobleName = noble == null ? "无爵位" : noble.optString("name", "无爵位");
        int stars = noble == null ? 0 : noble.optInt("stars", 0);
        String starText = stars > 0 ? "  " + stars(stars) : "";
        ((TextView) findViewById(R.id.profileNoble)).setText("爵位\n" + nobleName + starText);
        ((TextView) findViewById(R.id.profileVipBadge)).setText("VIP " + (vip == null ? 0 : vip.optInt("level")));
        ((TextView) findViewById(R.id.profileNobleBadge)).setText(nobleName + (nobleLevel > 0 ? " · " + stars + "星" : ""));

        LinearLayout assets = findViewById(R.id.profileAssets);
        assets.removeAllViews();
        JSONObject a = p.optJSONObject("assets");
        String[] slots = {"头像框", "入场横幅", "座驾", "戒指", "光环"};
        String[] values = {
                a == null ? "" : a.optString("frame"),
                a == null ? "" : a.optString("banner"),
                a == null ? "" : a.optString("mount"),
                a == null ? "" : a.optString("ring"),
                a == null ? "" : a.optString("aura")
        };
        String[] empty = {"基础星环", "暂未装备", "暂未装备", "暂无关系戒指", "暂未装备"};
        if (values[0].isEmpty()) values[0] = empty[0];
        int equipped = 0;
        for (String value : values) if (value != null && !value.isEmpty()) equipped++;
        TextView toggle = findViewById(R.id.profileAssetsToggle);
        toggle.setText(assetsExpanded ? "收起" : "全部 " + equipped + "/" + slots.length + " ›");
        toggle.setContentDescription(assetsExpanded ? "收起未装备槽位" : "已装备 " + equipped + " 项，共 " + slots.length + " 项，展开查看全部");
        toggle.setVisibility(equipped == slots.length ? View.GONE : View.VISIBLE);
        toggle.setOnClickListener(v -> {
            assetsExpanded = !assetsExpanded;
            renderPlatform(p);
        });
        if (equipped == 0 && !assetsExpanded) {
            TextView emptyState = new TextView(this);
            emptyState.setText("暂无已装备装扮");
            emptyState.setTextColor(Color.parseColor("#8190AB"));
            emptyState.setTextSize(12);
            emptyState.setPadding(dp(2), dp(6), dp(2), dp(6));
            assets.addView(emptyState);
        } else {
            for (int i = 0; i < slots.length; i++) {
                if (!assetsExpanded && (values[i] == null || values[i].isEmpty())) continue;
                addAsset(assets, slots[i], values[i], empty[i]);
            }
        }

        JSONArray album = p.optJSONArray("giftAlbum");
        LinearLayout gifts = findViewById(R.id.profileGiftAlbum);
        gifts.removeAllViews();
        int lit = 0, total = album == null ? 0 : album.length();
        if (album != null) for (int i = 0; i < album.length(); i++) {
            JSONObject g = album.optJSONObject(i);
            if (g == null) continue;
            boolean on = g.optBoolean("lit");
            if (on) lit++;
            TextView tile = new TextView(this);
            String giftName = g.optString("name", "礼物");
            String state = g.optString("countLabel", on ? "已点亮" : "未点亮");
            tile.setText((on ? "● " : "○ ") + g.optString("emoji", "🎁") + "\n"
                    + giftName + "\n" + state);
            tile.setContentDescription(giftName + "，" + state);
            tile.setGravity(android.view.Gravity.CENTER);
            tile.setMaxLines(3);
            tile.setEllipsize(android.text.TextUtils.TruncateAt.END);
            tile.setTextColor(Color.parseColor(on ? "#F6F7FB" : "#8190AB"));
            tile.setTextSize(12);
            tile.setLineSpacing(0, 1.05f);
            tile.setPadding(dp(4), dp(7), dp(4), dp(7));
            tile.setMinHeight(dp(66));
            tile.setBackgroundResource(on ? R.drawable.bg_badge_gold : R.drawable.bg_pill_purple);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(82), -2);
            lp.rightMargin = dp(6);
            gifts.addView(tile, lp);
        }
        ((TextView) findViewById(R.id.profileGiftCount)).setText(lit + " / " + total + " 已点亮");
    }

    private void addAsset(LinearLayout parent, String slot, String value, String empty) {
        TextView row = new TextView(this);
        row.setText(slot + "    " + (value == null || value.isEmpty() ? empty : value));
        row.setTextColor(Color.parseColor(value == null || value.isEmpty() ? "#8190AB" : "#F6F7FB"));
        row.setTextSize(12);
        row.setPadding(2, 6, 2, 6);
        parent.addView(row);
    }

    private String stars(int n) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < Math.min(5, Math.max(0, n)); i++) b.append('★');
        return b.toString();
    }

    private void toggleFollow() {
        if (latest == null || !hasTarget()) return;
        JSONObject rel = latest.optJSONObject("relation");
        if (rel != null && rel.optBoolean("blocked")) { toast("请先解除拉黑"); return; }
        boolean on = rel == null || !rel.optBoolean("following");
        try {
            JSONObject o = new JSONObject(); o.put("t", on ? "follow" : "unfollow");
            if (!publicId.isEmpty()) o.put("toPublicId", publicId); else o.put("to", uid);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void openChat() {
        if (latest != null) {
            JSONObject rel = latest.optJSONObject("relation");
            if (rel != null && !rel.optBoolean("canMessage", true)) { toast("对方暂时不可联系"); return; }
        }
        Intent it = new Intent(this, ChatActivity.class);
        it.putExtra("id", uid); it.putExtra("publicId", publicId);
        it.putExtra("name", name); it.putExtra("avatar", avatar);
        startActivity(it);
    }

    private void toggleBlock() {
        if (!hasTarget() || isSelfProfile()) return;
        JSONObject rel = latest == null ? null : latest.optJSONObject("relation");
        boolean on = rel == null || !rel.optBoolean("blocked");
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle(on ? "拉黑这个用户？" : "解除拉黑？")
                .setMessage(on ? "拉黑后将互相无法私聊、关注，且不会出现在推荐中。" : "解除后是否能私聊仍以双方关系和风控规则为准。")
                .setNegativeButton("取消", null)
                .setPositiveButton(on ? "拉黑" : "解除", (d, w) -> {
                    try {
                        String requestId = "block_profile_" + UUID.randomUUID().toString().replace("-", "");
                        JSONObject o = new JSONObject(); o.put("t", on ? "block" : "unblock");
                        if (!publicId.isEmpty()) o.put("toPublicId", publicId); else o.put("to", uid);
                        o.put("requestId", requestId);
                        if (Net.get().send(o)) {
                            waitingBlockId = requestId;
                            expireRequest(requestId, false);
                        }
                        else toast("服务器未连接，操作未完成");
                    }
                    catch (Exception ignored) { }
                }).create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void showMore() {
        if (!hasTarget() || isSelfProfile()) return;
        JSONObject rel = latest == null ? null : latest.optJSONObject("relation");
        boolean blocked = rel != null && rel.optBoolean("blocked");
        String[] items = {"举报该用户", blocked ? "解除拉黑" : "拉黑该用户"};
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("关系与安全")
                .setItems(items, (d, which) -> {
                    if (which == 0) report(); else toggleBlock();
                }).setNegativeButton("取消", null).create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void report() {
        if (!waitingReportId.isEmpty()) { toast("举报正在提交"); return; }
        UserReportDialog.show(this, name, (reason, requestId) -> {
            try {
                JSONObject o = new JSONObject(); o.put("t", "report");
                if (!publicId.isEmpty()) o.put("toPublicId", publicId); else o.put("to", uid);
                o.put("reason", reason); o.put("context", "公开资料页"); o.put("requestId", requestId);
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

    @Override public void onMessage(JSONObject m) {
        if ("profile_ok".equals(m.optString("t")) && waitingProfileEditor) {
            waitingProfileEditor = false;
            JSONObject profile = m.optJSONObject("profile");
            if (profile != null) openProfileSetup(profile);
            else toast("资料读取失败");
            return;
        }
        String t = m.optString("t");
        if ("user_profile_ok".equals(t)
                && (publicId.isEmpty() || publicId.equals(m.optString("publicId"))
                || (!uid.isEmpty() && uid.equals(m.optString("uid"))))) {
            render(m); return;
        }
        if ("user_profile_error".equals(t)) { toast(m.optString("msg", "资料加载失败")); return; }
        if ("follow_ok".equals(t) && targetMatches(m)) { requestProfile(); return; }
        if ("block_ok".equals(t) && !waitingBlockId.isEmpty()
                && waitingBlockId.equals(m.optString("requestId")) && targetMatches(m)) {
            waitingBlockId = "";
            toast(m.optBoolean("blocked") ? "已拉黑" : "已解除拉黑");
            requestProfile();
            return;
        }
        if ("relationship_apply_ok".equals(t) || "relationship_accept_ok".equals(t)
                || "relationship_reject_ok".equals(t)) {
            if (!waitingRelationshipId.isEmpty() && waitingRelationshipId.equals(m.optString("requestId"))) {
                String action = waitingRelationshipAction;
                waitingRelationshipId = "";
                waitingRelationshipAction = "";
                toast("reject".equals(action) ? "已拒绝关系邀请"
                        : "accept".equals(action) ? "已接受关系邀请" : "关系邀请已发送");
                requestProfile();
            }
            return;
        }
        if ("ring_inventory".equals(t)) { showRingPicker(m); return; }
        if ("ring_buy_ok".equals(t)) { toast("戒指已加入库存"); requestRingInventory(); return; }
        if ("ring_bind_ok".equals(t)) { toast("戒指已绑定，进入相邻麦位即可展示"); requestProfile(); return; }
        if ("ring_drop".equals(t)) { toast("获得特殊戒指/碎片奖励"); requestRingInventory(); return; }
        if ("report_ok".equals(t) && !waitingReportId.isEmpty()
                && waitingReportId.equals(m.optString("requestId")) && targetMatches(m)) {
            waitingReportId = "";
            toast(m.optString("msg", "举报已提交"));
            return;
        }
        if ("err".equals(t)) {
            String requestId = m.optString("requestId");
            if (!waitingReportId.isEmpty() && waitingReportId.equals(requestId)) {
                waitingReportId = "";
                toast(m.optString("msg", "举报未能提交"));
                return;
            }
            if (!waitingBlockId.isEmpty() && waitingBlockId.equals(requestId)) {
                waitingBlockId = "";
                toast(m.optString("msg", "操作未能完成"));
                return;
            }
            if (!waitingRelationshipId.isEmpty() && waitingRelationshipId.equals(requestId)) {
                waitingRelationshipId = "";
                waitingRelationshipAction = "";
                toast(m.optString("msg", "关系操作未能完成"));
                requestProfile();
                return;
            }
        }
        if ("err".equals(t) && ("blocked".equals(m.optString("code")) || m.has("msg"))) {
            String msg = m.optString("msg", "操作失败");
            if (msg.contains("关注") || msg.contains("拉黑") || msg.contains("联系") || msg.contains("关系")) toast(msg);
        }
    }

    @Override public void onOpen() { requestProfile(); }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    private void expireRequest(String requestId, boolean report) {
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
            String active = report ? waitingReportId : waitingBlockId;
            if (!requestId.equals(active)) return;
            if (report) waitingReportId = ""; else waitingBlockId = "";
            toast("服务器暂未确认，稍后可重试");
        }, 15000L);
    }

    private boolean hasTarget() { return !publicId.isEmpty() || !uid.isEmpty(); }

    private boolean isSelfProfile() {
        return (!publicId.isEmpty() && publicId.equals(Net.get().myPublicId))
                || (!uid.isEmpty() && uid.equals(Net.get().myId));
    }

    private boolean targetMatches(JSONObject m) {
        return (!publicId.isEmpty() && publicId.equals(m.optString("toPublicId")))
                || (!uid.isEmpty() && uid.equals(m.optString("to")));
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
