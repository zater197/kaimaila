package com.kaimaila.app;

import android.os.Bundle;
import android.view.View;
import android.widget.EditText;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 成长中心：把逆向出的身份资产 / 签到 / 双币 / 称号 / 贵族 / 亲密 / 粉丝团 /
 * 守护 / 师徒 / 家族，全部做成屏幕内触屏操作，不弹任何文字列表对话框。
 * 所有数值以服务端为准，本页只发协议 + 展示回执。
 */
public class GrowthActivity extends AppCompatActivity implements Net.Listener, PlatformManager.Listener {
    public static final String EXTRA_SECTION = "growth_section";
    private static final String[] ZONES = {"home", "room", "wolf", "turtle"};
    private static final int[] ZONE_BTNS = {
            R.id.btnZoneHome, R.id.btnZoneRoom, R.id.btnZoneWolf, R.id.btnZoneTurtle
    };

    private PlatformManager pm;
    private int zone = 0;
    private String requestedSection = "";
    private boolean sectionFocusedOnce;
    private boolean sectionFocusedWithData;
    private TextView tvResult;
    private TextView gvVip, gvPop, gvGlory, gvGold, gvNoble, gvTitle, gvSign, gvRoom;
    private TextView gvSignDetail, gvDiamonds, gvTitles, gvNobleDetail;
    private TextView gvTomorrow, gvChest, btnChestSmall, btnChestBig;
    private android.widget.LinearLayout gvMissionList;
    private android.widget.LinearLayout gvActivityList;
    private TextView gvIntResult, gvFans, gvFansRank, gvGuardResult, gvMentorResult, gvFamilyResult, gvFamilyMembers;
    private EditText etDiamonds, etTitle, etIntUid, etGuardUid, etMentorUid, etFamilyName, etFamilyId;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_growth);
        EdgeToEdgeHelper.apply(this);
        pm = PlatformManager.get();
        requestedSection = getIntent().getStringExtra(EXTRA_SECTION);
        if (requestedSection == null) requestedSection = "";

        tvResult = tv(R.id.tvResult);
        gvVip = tv(R.id.gvVip); gvPop = tv(R.id.gvPop); gvGlory = tv(R.id.gvGlory); gvGold = tv(R.id.gvGold);
        gvNoble = tv(R.id.gvNoble); gvTitle = tv(R.id.gvTitle); gvSign = tv(R.id.gvSign); gvRoom = tv(R.id.gvRoom);
        gvSignDetail = tv(R.id.gvSignDetail); gvDiamonds = tv(R.id.gvDiamonds);
        gvTomorrow = tv(R.id.gvTomorrow); gvChest = tv(R.id.gvChest);
        btnChestSmall = tv(R.id.btnChestSmall); btnChestBig = tv(R.id.btnChestBig);
        gvMissionList = findViewById(R.id.gvMissionList);
        gvActivityList = findViewById(R.id.gvActivityList);
        gvTitles = tv(R.id.gvTitles); gvNobleDetail = tv(R.id.gvNobleDetail);
        gvIntResult = tv(R.id.gvIntResult); gvFans = tv(R.id.gvFans); gvFansRank = tv(R.id.gvFansRank);
        gvGuardResult = tv(R.id.gvGuardResult); gvMentorResult = tv(R.id.gvMentorResult);
        gvFamilyResult = tv(R.id.gvFamilyResult); gvFamilyMembers = tv(R.id.gvFamilyMembers);
        etDiamonds = et(R.id.etDiamonds); etTitle = et(R.id.etTitle); etIntUid = et(R.id.etIntUid);
        etGuardUid = et(R.id.etGuardUid); etMentorUid = et(R.id.etMentorUid);
        etFamilyName = et(R.id.etFamilyName); etFamilyId = et(R.id.etFamilyId);

        click(R.id.btnBack, this::finish);
        click(R.id.btnSign, pm::sign);
        click(R.id.btnChestSmall, () -> { result("开启7天宝箱中…"); pm.claimChest("small"); });
        click(R.id.btnChestBig, () -> { result("开启30天宝箱中…"); pm.claimChest("big"); });
        click(R.id.btnFreeGift, () -> { result("领取今日免费小花中…"); pm.claimFreeGift(); });
        click(R.id.btnReSign, () -> {
            JSONObject sign = pm.profile.optJSONObject("sign");
            int streak = sign == null ? 1 : sign.optInt("streak", 0) + 1;
            pm.signReSign(Math.max(1, Math.min(30, streak)));
        });
        click(R.id.btnExchange, () -> {
            String s = etDiamonds.getText().toString().trim();
            if (s.isEmpty()) { result("请先输入钻石数量"); return; }
            try { pm.exchange(Integer.parseInt(s)); }
            catch (Exception e) { result("钻石数量无效"); }
        });
        click(R.id.btnWear, () -> {
            String t = etTitle.getText().toString().trim();
            if (t.isEmpty()) { result("请先点上方已获得称号，或输入称号"); return; }
            pm.titleWear(ZONES[zone], t);
        });
        click(R.id.btnClearTitle, () -> pm.titleWear(ZONES[zone], ""));
        gvTitles.setOnClickListener(v -> {
            JSONArray arr = pm.profile.optJSONArray("titles");
            if (arr != null && arr.length() > 0) etTitle.setText(arr.optString(0));
            else result("还没有称号，送礼 / 保持活跃可解锁");
        });
        for (int i = 0; i < ZONE_BTNS.length; i++) {
            final int idx = i;
            click(ZONE_BTNS[i], () -> selectZone(idx));
        }
        click(R.id.btnNoble, pm::nobleOpen);
        click(R.id.btnIntGet, () -> {
            String publicId = publicId(etIntUid); if (publicId == null) return;
            pm.intimacyGet(publicId);
        });
        click(R.id.btnIntSign, () -> {
            String publicId = publicId(etIntUid); if (publicId == null) return;
            pm.intimacySignin(publicId);
        });
        click(R.id.btnFansJoin, pm::fansJoin);
        click(R.id.btnFansSign, pm::fansSign);
        click(R.id.btnFansRank, () -> send("fans_rank", null));
        click(R.id.btnGuard1, () -> guard(1));
        click(R.id.btnGuard7, () -> guard(7));
        click(R.id.btnGuard30, () -> guard(30));
        click(R.id.btnMentorApply, () -> {
            String publicId = publicId(etMentorUid); if (publicId == null) return;
            pm.mentorApply(publicId);
        });
        click(R.id.btnMentorAccept, () -> {
            String publicId = publicId(etMentorUid); if (publicId == null) return;
            result("确认拜师中…"); pm.mentorAccept(publicId);
        });
        click(R.id.btnMentorComplete, () -> {
            String publicId = publicId(etMentorUid); if (publicId == null) return;
            pm.mentorComplete(publicId);
        });
        click(R.id.btnFamilyCreate, () -> {
            String name = etFamilyName.getText().toString().trim();
            if (name.length() < 2 || name.length() > 8) { result("家族名需 2-8 字"); return; }
            pm.familyCreate(name);
        });
        click(R.id.btnFamilyJoin, () -> {
            String id = etFamilyId.getText().toString().trim();
            if (id.isEmpty()) { result("请先输入家族 ID"); return; }
            pm.familyJoin(id);
        });
        click(R.id.btnFamilySign, () -> { result("联盟签到中…"); pm.familySign(); });
        click(R.id.btnFamilySpin, () -> { result("检查签到比例和联盟币…"); pm.familySpin(); });
        click(R.id.btnFamilyChat, () -> startActivity(new android.content.Intent(this, FamilyActivity.class)));

        selectZone(0);
        render();
    }

    @Override protected void onResume() {
        super.onResume();
        Net.get().addListener(this);
        pm.addListener(this);
        pm.refresh();
    }

    @Override protected void onPause() {
        Net.get().removeListener(this);
        pm.removeListener(this);
        super.onPause();
    }

    // ---------------------------------------------------------------- UI 工具
    private TextView tv(int id) { return findViewById(id); }
    private EditText et(int id) { return findViewById(id); }
    private void click(int id, Runnable r) { findViewById(id).setOnClickListener(v -> r.run()); }

    private String publicId(EditText e) {
        String s = e.getText().toString().trim();
        if (s.isEmpty()) result("请先输入对方开麦号");
        return s.isEmpty() ? null : s;
    }

    private void guard(int days) {
        String publicId = publicId(etGuardUid);
        if (publicId != null) pm.guardSet(publicId, days);
    }

    private void result(String s) {
        if (tvResult != null) {
            tvResult.setText(s);
            tvResult.setVisibility(s == null || s.isEmpty() ? android.view.View.GONE : android.view.View.VISIBLE);
        }
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    private void selectZone(int idx) {
        zone = idx;
        for (int i = 0; i < ZONE_BTNS.length; i++) {
            TextView t = tv(ZONE_BTNS[i]);
            t.setTextColor(getResources().getColor(i == idx ? android.R.color.black : R.color.green));
            t.setBackgroundResource(i == idx ? R.drawable.dm_green_btn : R.drawable.dm_green_outline);
        }
    }

    private void send(String t, JSONObject extra) {
        try {
            JSONObject o = extra == null ? new JSONObject() : extra;
            o.put("t", t);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- 数据渲染
    @Override public void onPlatformData() { runOnUiThread(() -> { render(); focusRequestedSection(); }); }

    private void render() {
        if (pm == null || gvVip == null) return;
        try {
            gvVip.setText("VIP " + pm.vip());
            gvPop.setText("人气 " + pm.popularity());
            gvGlory.setText("荣耀 " + pm.glory());
            gvGold.setText("金币 " + pm.gold());
            gvNoble.setText(pm.noble() ? "贵族：已开通 · 专属进场特效" : "贵族：未开通");
            String w = pm.wearing("home");
            if (w.isEmpty()) w = pm.wearing("room");
            JSONObject badge = pm.profile.optJSONObject("badge");
            gvTitle.setText("身份：" + (badge == null ? "新朋友" : badge.optString("name", "新朋友"))
                    + " · 佩戴称号：" + (w.isEmpty() ? "无" : w)
                    + " · 免费礼物券 " + pm.profile.optInt("freeGiftTickets", 0));
            JSONObject sign = pm.profile.optJSONObject("sign");
            if (sign != null) {
                gvSign.setText("签到：连续 " + sign.optInt("streak") + " 天 · 累计 " + sign.optInt("total") + " 天");
                gvSignDetail.setText("连续 " + sign.optInt("streak") + " 天 · 累计 " + sign.optInt("total")
                        + " 天 · 补签卡 " + sign.optInt("cards") + (sign.optBoolean("today") ? " · 今日已签到 ✓" : ""));
            }
            // 余额分栏展示：永久钻 + 限时钻（带到期），避免"领了奖励余额没变"的错觉
            String walletText = "当前钻石：" + pm.totalDiamonds() + "（永久 " + pm.diamonds()
                    + " + 限时 " + pm.expirable() + ")";
            if (pm.giftIncomeDiamonds() > 0) {
                walletText += " · 收礼分成累计 " + pm.giftIncomeDiamonds() + " 钻";
            }
            if (pm.expirable() > 0 && pm.expireAt() > 0) {
                java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.getDefault());
                walletText += " · 限时钻 " + sdf.format(new java.util.Date(pm.expireAt())) + " 到期";
            }
            gvDiamonds.setText(walletText);
            // 明日预告 + 30天宝箱（凶手同款留存钩子）
            if (pm.tomorrowReward > 0)
                gvTomorrow.setText("明日签到可获得 " + pm.tomorrowReward + " 钻石");
            if (pm.chest != null && pm.chest.length() > 0) {
                int toNext = pm.chest.optInt("daysToNext", 7);
                int total = pm.chest.optInt("total", 0);
                int toBig = pm.chest.optInt("daysToBig", 30);
                boolean smallReady = pm.chest.optBoolean("smallReady");
                boolean bigReady = pm.chest.optBoolean("bigReady");
                gvChest.setText("签到宝箱：累计 " + total + " 天 · 距7天奖 " + toNext
                        + " 天 · 距30天奖 " + toBig + " 天");
                btnChestSmall.setText(smallReady ? "7天宝箱 +" + pm.chest.optInt("smallReward") + "💎 可领" : "7天宝箱 未解锁");
                btnChestSmall.setTextColor(smallReady ? 0xFF111114 : getResources().getColor(R.color.faint));
                btnChestSmall.setBackgroundResource(smallReady ? R.drawable.dm_green_btn : R.drawable.dm_green_outline);
                btnChestBig.setText(bigReady ? "30天宝箱 +" + pm.chest.optInt("bigReward") + "💎 可领" : "30天宝箱 未解锁");
                btnChestBig.setTextColor(bigReady ? 0xFF111114 : getResources().getColor(R.color.faint));
                btnChestBig.setBackgroundResource(bigReady ? R.drawable.dm_green_btn : R.drawable.dm_green_outline);
            }
            renderMissions();
            renderActivities();
            JSONArray titles = pm.profile.optJSONArray("titles");
            if (titles != null && titles.length() > 0) {
                StringBuilder sb = new StringBuilder("已获得称号：");
                for (int i = 0; i < titles.length(); i++) sb.append(titles.optString(i)).append("  ");
                gvTitles.setText(sb.toString().trim());
            }
            gvNobleDetail.setText(pm.noble()
                    ? "贵族生效中 · 可创建家族 · 专属进场特效"
                    : "专属进场特效 · 家族创建权限 · 贵族标识");
            if (pm.family != null && pm.family.length() > 0) {
                gvFamilyResult.setText("联盟：" + pm.family.optString("name", "未命名")
                        + " · 联盟币 " + pm.family.optInt("coins", 0)
                        + " · 今日签到 " + pm.family.optInt("signedCount", 0)
                        + "/" + pm.family.optInt("requiredSignins", 0)
                        + (pm.family.optBoolean("signedToday") ? " · 已签到" : " · 待签到"));
                JSONArray members = pm.family.optJSONArray("memberList");
                if (members != null && members.length() > 0) {
                    StringBuilder ms = new StringBuilder("成员：");
                    for (int i = 0; i < Math.min(5, members.length()); i++) {
                        JSONObject member = members.optJSONObject(i);
                        if (member == null) continue;
                        if (i > 0) ms.append("  ");
                        if (member.optBoolean("isHost")) ms.append("👑");
                        ms.append(member.optString("name", "玩家"))
                                .append("·").append(member.optString("publicId", ""));
                    }
                    if (members.length() > 5) ms.append("  +").append(members.length() - 5);
                    gvFamilyMembers.setText(ms.toString());
                } else {
                    gvFamilyMembers.setText("成员会显示在这里");
                }
            } else {
                gvFamilyMembers.setText("成员会显示在这里");
            }
            JSONObject room = pm.roomLevel;
            if (room != null && room.length() > 0) {
                gvRoom.setText("房间等级：Lv" + room.optInt("level") + " · 经验 " + room.optInt("exp")
                        + (room.optInt("next") > 0 ? " · 下级 " + room.optInt("next") : " · 已满级"));
            }
            JSONArray guards = pm.guards;
            if (guards != null && guards.length() > 0) {
                JSONObject g = guards.optJSONObject(0);
                gvGuardResult.setText("当前守护 " + guards.length() + " 人 · 最近至 "
                        + new java.text.SimpleDateFormat("MM-dd", java.util.Locale.CHINA)
                        .format(new java.util.Date(g.optLong("until"))));
            }
        } catch (Exception ignored) { }
        focusRequestedSection();
    }

    private void focusRequestedSection() {
        if (requestedSection.isEmpty()) return;
        boolean hasLoadedData = pm != null && pm.homeLoaded;
        if (sectionFocusedWithData || (sectionFocusedOnce && !hasLoadedData)) return;
        int targetId;
        switch (requestedSection) {
            case "tasks": targetId = R.id.growthTaskCard; break;
            case "noble": targetId = R.id.growthNobleCard; break;
            case "intimacy": targetId = R.id.growthIntimacyCard; break;
            case "family": targetId = R.id.growthFamilyCard; break;
            default: return;
        }
        ScrollView scroll = findViewById(R.id.growthScroll);
        View target = findViewById(targetId);
        if (scroll == null || target == null) return;
        if (hasLoadedData) sectionFocusedWithData = true;
        sectionFocusedOnce = true;
        scroll.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            int top = Math.max(0, target.getTop() - dp(12));
            scroll.smoothScrollTo(0, top);
        });
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    /** 每日任务：一点直达行为 + 完成可领（奖励进限时钻桶） */
    private void renderMissions() {
        if (gvMissionList == null) return;
        gvMissionList.removeAllViews();
        if (pm.missions == null || pm.missions.length() == 0) {
            TextView empty = new TextView(this);
            empty.setText(pm.homeLoaded ? "今日暂无任务" : "正在同步任务…");
            empty.setTextColor(getResources().getColor(R.color.faint));
            empty.setTextSize(12);
            empty.setPadding(0, 8, 0, 8);
            gvMissionList.addView(empty);
            TextView retry = new TextView(this);
            retry.setText(pm.homeLoaded ? "刷新任务" : "重试");
            retry.setTextColor(getResources().getColor(R.color.green));
            retry.setTextSize(12);
            retry.setGravity(android.view.Gravity.CENTER);
            retry.setPadding(14, 9, 14, 9);
            retry.setBackgroundResource(R.drawable.dm_green_outline);
            retry.setOnClickListener(v -> {
                pm.homeLoaded = false;
                renderMissions();
                pm.refresh();
            });
            gvMissionList.addView(retry);
            return;
        }
        for (int i = 0; i < pm.missions.length(); i++) {
            JSONObject m = pm.missions.optJSONObject(i);
            if (m == null) continue;
            final String key = m.optString("id");
            int prog = m.optInt("progress"), target = m.optInt("target", 1);
            boolean done = m.optBoolean("done"), claimed = m.optBoolean("claimed");
            android.widget.LinearLayout row = new android.widget.LinearLayout(this);
            row.setLayoutParams(new android.widget.LinearLayout.LayoutParams(
                    android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT));
            row.setOrientation(android.widget.LinearLayout.HORIZONTAL);
            row.setGravity(android.view.Gravity.CENTER_VERTICAL);
            row.setPadding(0, 10, 0, 10);
            TextView label = new TextView(this);
            label.setLayoutParams(new android.widget.LinearLayout.LayoutParams(0,
                    android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            label.setText(m.optString("name") + " (" + prog + "/" + target + ")\n💎" + m.optInt("reward") + " 限时钻");
            label.setTextColor(getResources().getColor(R.color.txt2));
            label.setTextSize(12);
            TextView btn = new TextView(this);
            btn.setPadding(18, 12, 18, 12);
            btn.setTextSize(12);
            if (claimed) { btn.setText("已领取"); btn.setTextColor(getResources().getColor(R.color.faint)); }
            else if (done) {
                btn.setText("领取"); btn.setTextColor(0xFF111114);
                btn.setBackgroundResource(R.drawable.dm_green_btn);
                btn.setOnClickListener(v -> { pm.claimMission(key); result("领取任务奖励中…"); });
            } else {
                String action = m.optString("action", "goRoom");
                btn.setText(action.equals("goGift") ? "去赠送"
                        : action.equals("goChat") ? "去私聊"
                        : action.equals("goMoment") ? "去点赞"
                        : action.equals("goGrowth") ? "去签到"
                        : action.equals("goCompanion") ? "去陪伴房"
                        : action.equals("goFamily") ? "去联盟签到" : "去进房");
                btn.setTextColor(getResources().getColor(R.color.green));
                btn.setBackgroundResource(R.drawable.dm_green_outline);
                if ("goGrowth".equals(action)) {
                    btn.setOnClickListener(v -> findViewById(R.id.btnSign).performClick());
                } else if ("goFamily".equals(action)) {
                    btn.setOnClickListener(v -> { result("联盟签到中…"); pm.familySign(); });
                } else {
                    btn.setOnClickListener(v -> toastGo(action));
                }
            }
            row.addView(label);
            row.addView(btn);
            gvMissionList.addView(row);
        }
    }

    /** 运营活动：活动任务和奖励来自服务端，客户端不自行推进进度或发奖。 */
    private void renderActivities() {
        if (gvActivityList == null) return;
        gvActivityList.removeAllViews();
        if (pm.activities == null || pm.activities.length() == 0) {
            TextView empty = new TextView(this);
            empty.setText("暂无进行中的活动");
            empty.setTextColor(getResources().getColor(R.color.faint));
            empty.setTextSize(12);
            gvActivityList.addView(empty);
            return;
        }
        for (int i = 0; i < pm.activities.length(); i++) {
            JSONObject item = pm.activities.optJSONObject(i);
            if (item == null) continue;
            final JSONObject activity = item.optJSONObject("activity");
            if (activity == null) continue;
            final String activityId = activity.optString("id");
            TextView title = new TextView(this);
            title.setText(activity.optString("title", "活动") + "  · 任务 " + activity.optInt("taskCount", 0));
            title.setTextColor(getResources().getColor(R.color.txt));
            title.setTextSize(14);
            title.setTypeface(null, android.graphics.Typeface.BOLD);
            title.setPadding(0, 12, 0, 4);
            gvActivityList.addView(title);
            JSONArray tasks = item.optJSONArray("tasks");
            if (tasks == null) continue;
            for (int j = 0; j < tasks.length(); j++) {
                JSONObject task = tasks.optJSONObject(j);
                if (task == null) continue;
                android.widget.LinearLayout row = new android.widget.LinearLayout(this);
                row.setOrientation(android.widget.LinearLayout.HORIZONTAL);
                row.setGravity(android.view.Gravity.CENTER_VERTICAL);
                row.setPadding(0, 5, 0, 5);
                TextView label = new TextView(this);
                label.setLayoutParams(new android.widget.LinearLayout.LayoutParams(0,
                        android.widget.LinearLayout.LayoutParams.WRAP_CONTENT, 1));
                int progress = task.optInt("progress"), target = task.optInt("target", 1);
                JSONObject reward = task.optJSONObject("reward");
                String rewardText = reward == null ? "" : (reward.has("diamonds") ? "💎" + reward.optInt("diamonds")
                        : reward.has("gold") ? "金币" + reward.optInt("gold")
                        : reward.has("tickets") ? "礼物券" + reward.optInt("tickets") : "奖励");
                label.setText(task.optString("name", task.optString("id", "任务")) + "  " + progress + "/" + target + (rewardText.isEmpty() ? "" : "  " + rewardText));
                label.setTextColor(getResources().getColor(R.color.txt2));
                label.setTextSize(12);
                TextView button = new TextView(this);
                button.setTextSize(12);
                button.setPadding(16, 9, 16, 9);
                if (task.optBoolean("claimed")) {
                    button.setText("已领取");
                    button.setTextColor(getResources().getColor(R.color.faint));
                } else if (task.optBoolean("done")) {
                    button.setText("领取");
                    button.setTextColor(0xFF111114);
                    button.setBackgroundResource(R.drawable.dm_green_btn);
                    final String taskId = task.optString("id");
                    button.setOnClickListener(v -> { result("领取活动奖励中…"); pm.activityClaim(activityId, taskId); });
                } else {
                    button.setText("进行中");
                    button.setTextColor(getResources().getColor(R.color.faint));
                }
                row.addView(label);
                row.addView(button);
                gvActivityList.addView(row);
            }
            if (activity.optBoolean("hasDraw") && activity.optInt("drawsUsed", 0) < activity.optInt("drawLimit", 1)) {
                TextView draw = new TextView(this);
                draw.setText("抽一次");
                draw.setTextSize(12);
                draw.setGravity(android.view.Gravity.CENTER);
                draw.setPadding(0, 8, 0, 8);
                draw.setTextColor(getResources().getColor(R.color.green));
                draw.setBackgroundResource(R.drawable.dm_green_outline);
                draw.setOnClickListener(v -> { result("活动抽奖中…"); pm.activityDraw(activityId); });
                gvActivityList.addView(draw);
            } else if (activity.optBoolean("hasDraw")) {
                TextView used = new TextView(this);
                used.setText("抽奖次数已用完");
                used.setTextSize(12);
                used.setTextColor(getResources().getColor(R.color.faint));
                used.setPadding(0, 8, 0, 4);
                gvActivityList.addView(used);
            }
        }
    }

    /** 任务按钮一点直达行为所在页（此前只弹 Toast，属假跳转） */
    private void toastGo(String action) {
        android.content.Intent it;
        switch (action) {
            case "goChat":
                it = new android.content.Intent(this, MainActivity.class);
                it.putExtra("tab", "msgs");
                break;
            case "goMoment":
                it = new android.content.Intent(this, MainActivity.class);
                it.putExtra("tab", "square");
                break;
            case "goGift":
            case "goRoom":
            case "goCompanion":
            default:
                it = new android.content.Intent(this, MainActivity.class);
                it.putExtra("tab", "rooms");
                break;
        }
        it.addFlags(android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP);
        startActivity(it);
        finish();
    }

    // ---------------------------------------------------------------- 网络回执
    @Override
    public void onMessage(JSONObject m) {
        pm.onMessage(m); // 先让数据层刷新缓存与资产
        String t = m.optString("t");
        switch (t) {
            case "platform_home": {
                String status = tvResult == null ? "" : tvResult.getText().toString();
                if (status.startsWith("网络异常：") || status.startsWith("连接断开")) {
                    tvResult.setText("");
                    tvResult.setVisibility(android.view.View.GONE);
                }
                break;
            }
            case "sign_ok":
                result("签到成功 · 连续 " + m.optInt("streak") + " 天（限时钻 " + m.optInt("reward") + "）"); break;
            case "mission_claim_ok":
                result("任务奖励 +" + m.optInt("reward") + " 限时钻（2个月后回收）");
                pm.refresh(); break;
            case "chest_claim_ok":
                result("宝箱开启 · +" + m.optInt("reward") + " 限时钻（2个月后回收）");
                pm.refresh(); break;
            case "free_gift_claim_ok":
                result("今日免费小花已领取 · 礼物券 " + m.optInt("tickets"));
                pm.refresh(); break;
            case "sign_resign_ok":
                result("补签成功 · 连续 " + m.optInt("streak") + " 天"); break;
            case "wallet_exchange_ok":
                result("兑换成功 · 获得 " + m.optInt("gained") + " 金币"); break;
            case "title_wear_ok":
                result("称号已更新"); break;
            case "noble_open_ok":
                result("贵族开通成功 · 解锁专属权益"); break;
            case "intimacy":
                gvIntResult.setText("亲密值 " + m.optInt("score") + " · " + m.optString("degreeName", "陌生")
                        + (m.optBoolean("canCP") ? " · 可结为伴侣" : m.optBoolean("canPropose") ? " · 可求婚" : ""));
                result("亲密值查询完成"); break;
            case "intimacy_signin_ok":
                result("同框签到成功 · 亲密值 +5"); break;
            case "fans_join_ok":
                gvFans.setText("已加入粉丝团 · 积分 " + m.optInt("points")); result("加入粉丝团成功"); break;
            case "fans_sign_ok":
                result("粉丝团签到成功 · 积分 " + m.optInt("points")); break;
            case "fans_rank": {
                JSONArray rank = m.optJSONArray("rank");
                if (rank == null || rank.length() == 0) { gvFansRank.setText("暂无粉丝团成员"); break; }
                StringBuilder sb = new StringBuilder("粉丝榜：");
                for (int i = 0; i < Math.min(5, rank.length()); i++) {
                    JSONObject r = rank.optJSONObject(i);
                    String label = r.optString("name", r.optString("publicId", "玩家"));
                    sb.append(i + 1).append(". ").append(label).append(" ")
                            .append(r.optInt("points")).append("  ");
                }
                gvFansRank.setText(sb.toString()); break;
            }
            case "guard_set_ok":
                gvGuardResult.setText("守护生效 · 花费 " + m.optInt("cost") + " 钻");
                result("守护设置成功"); break;
            case "mentor_apply_ok":
                gvMentorResult.setText("徒弟 " + m.optInt("apprentices") + " 人 · 待对方同意"); result("邀请已发出，等对方点同意拜师"); break;
            case "mentor_accept_ok":
                result("已同意拜师：" + m.optString("mentor")); break;
            case "mentor_complete_ok":
                gvMentorResult.setText("出师完成 · 名师经验 " + m.optInt("exp"));
                result("出师成功 · 师父奖励 100 钻"); break;
            case "family_create_ok":
                gvFamilyResult.setText("家族 " + m.optString("name") + " · ID " + m.optString("id"));
                etFamilyId.setText(m.optString("id")); result("家族创建成功"); break;
            case "family_join_ok":
                gvFamilyResult.setText("已加入 " + m.optString("name") + " · " + m.optInt("members") + " 人");
                result("加入家族成功"); break;
            case "family_sign_ok": {
                JSONObject family = m.optJSONObject("family");
                if (family != null) gvFamilyResult.setText("联盟：" + family.optString("name") + " · 联盟币 " + family.optInt("coins")
                        + " · 今日签到 " + family.optInt("signedCount") + "/" + family.optInt("requiredSignins"));
                result("联盟签到成功"); break;
            }
            case "family_spin_ok":
                JSONObject spinReward = m.optJSONObject("reward");
                result("联盟扭蛋：" + (spinReward == null ? "已获得奖励" : spinReward.optString("name", "已获得奖励")));
                pm.refresh(); break;
            case "activity_claim_ok":
                result("活动奖励已到账");
                pm.refresh(); break;
            case "activity_draw_ok": {
                JSONObject draw = m.optJSONObject("result");
                JSONObject reward = draw == null ? null : draw.optJSONObject("reward");
                result("活动抽中：" + (reward == null ? "奖励已到账" : reward.toString()));
                pm.refresh(); break;
            }
            case "room_level":
                gvRoom.setText("房间等级：Lv" + m.optInt("level") + " · 经验 " + m.optInt("exp"));
                break;
            case "err":
                result(m.optString("msg", "操作失败")); break;
            default: break;
        }
    }

    @Override public void onOpen() { pm.refresh(); }
    @Override public void onClosed(String reason) { result("连接断开，正在重连…"); }
    @Override public void onError(String reason) { result("网络异常：" + reason); }
}
