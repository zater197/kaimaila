package com.kaimaila.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * 大厅：5 个 Tab（首页/房间/消息/广场/我的）+ 服务器连接。
 * 房间列表、在线用户、私聊、朋友圈均来自服务器真实数据。
 */
public class MainActivity extends AppCompatActivity implements Net.Listener {

    private final ArrayList<JSONObject> rooms = new ArrayList<>();
    private final ArrayList<JSONObject> allRooms = new ArrayList<>();
    private final ArrayList<JSONObject> users = new ArrayList<>();
    private final ArrayList<JSONObject> moments = new ArrayList<>();
    private final Map<String, JSONObject> convMap = new LinkedHashMap<>();

    private RoomAdapter roomAdapter;
    private PersonAdapter personAdapter;
    private MomentAdapter momentAdapter;
    private ConvAdapter convAdapter;

    private View tabHome, tabRooms, tabMsgs, tabSquare, tabMe;
    private String serverUrl, myName, myUid, myAvatar, myToken, myDevice, myDeviceToken;
    private static final int REQ_PICK_AVATAR = 1001;
    private String roomKind = "all", roomQuery = "";
    private int unread = 0;
    private boolean onMsgsTab = false;
    // 平台资产刷新监听用同一个实例字段，确保 add/remove 成对（方法引用每次求值可能是不同对象）
    private final PlatformManager.Listener platformListener = this::renderPlatform;
    private FxOverlay fx; // 全服飘屏：大厅也可见的大额礼物广播

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        fx = new FxOverlay(this);

        tabHome = findViewById(R.id.tabHome);
        tabRooms = findViewById(R.id.tabRooms);
        tabMsgs = findViewById(R.id.tabMsgs);
        tabSquare = findViewById(R.id.tabSquare);
        tabMe = findViewById(R.id.tabMe);

        SharedPreferences sp = getSharedPreferences("kaimaila", MODE_PRIVATE);
        myName = sp.getString("name", "客人" + (int) (Math.random() * 9000 + 1000));
        myUid = sp.getString("uid", null);
        myToken = sp.getString("token", null);
        Net.get().myToken = myToken;
        // 安装凭证：uid 被他人拿到时也不能在没有 token 的情况下抢绑。
        // 卸载重装后重新生成，此时只能靠 token 恢复；token 也在云端快照留底。
        myDevice = sp.getString("device", null);
        if (myDevice == null || myDevice.isEmpty()) {
            myDevice = "d" + UUID.randomUUID().toString().replace("-", "").substring(0, 24);
            sp.edit().putString("device", myDevice).apply();
        }
        Net.get().myDevice = myDevice;
        myDeviceToken = sp.getString("deviceToken", null);
        Net.get().myDeviceToken = myDeviceToken;
        if (myUid == null || myUid.isEmpty()) {
            myUid = "u" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            sp.edit().putString("uid", myUid).apply();
        }
        myAvatar = sp.getString("avatar", "");
        Net.get().myAvatar = myAvatar;
        serverUrl = sp.getString("server",
                "wss://kaimaila-test.app.workbuddy.host/?sharecode=D4WDJKR5VJ");

        setupTabs();
        // 任务中心"去进房/去赠送/去私聊/去点赞"跳转落地：按 tab 直达对应页
        String jumpTab = getIntent().getStringExtra("tab");
        if ("msgs".equals(jumpTab)) findViewById(R.id.navMsgs).performClick();
        else if ("square".equals(jumpTab)) findViewById(R.id.navSquare).performClick();
        else if ("rooms".equals(jumpTab)) findViewById(R.id.navRooms).performClick();
        setupHome();
        setupRooms();
        setupMsgs();
        setupSquare();
        setupMe();

        doConnect();
    }

    private boolean resumed = false;

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        Net.get().addListener(this);
        if (!Net.get().isOpen()) doConnect();
        else send("user_list", null);
    }

    @Override
    protected void onPause() {
        resumed = false; // 后台不响应 room_joined 等会打开新页面的消息，避免页面栈堆积
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        Net.get().removeListener(this);
        PlatformManager.get().removeListener(platformListener);
        if (fx != null) fx.destroy();
        super.onDestroy();
    }

    // ---------------------------------------------------------------- 导航
    private void setupTabs() {
        bindNav(R.id.navHome, tabHome);
        bindNav(R.id.navRooms, tabRooms);
        bindNav(R.id.navMsgs, tabMsgs);
        bindNav(R.id.navSquare, tabSquare);
        bindNav(R.id.navMe, tabMe);
    }

    /** 红点：每个 Tab 只看自己的业务键，互不串台（此前共用一个 keys 导致全 Tab 同亮） */
    private void applyReddots() {
        ReddotManager rd = ReddotManager.get(this);
        runOnUiThread(() -> {
            int[] navs = {R.id.navHome, R.id.navRooms, R.id.navMsgs, R.id.navSquare, R.id.navMe};
            String[][] perTab = {
                {"activity", "mission", "sign", "chest"}, // 首页：活动/任务/签到/宝箱
                {"gift"},                                  // 房间：礼物
                {"intimacy", "fans"},                      // 消息：亲密/粉丝
                {},                                        // 广场：无
                {"mission", "sign"}                        // 我的：任务/签到
            };
            String[] base = {"广场", "游戏", "消息", "广场", "我的"};
            for (int i = 0; i < navs.length; i++) {
                TextView label = findViewById(navs[i]).findViewById(
                        getResources().getIdentifier("navLabel" + i, "id", getPackageName()));
                if (label == null) continue;
                boolean on = false;
                for (String k : perTab[i]) if (rd.show(k)) { on = true; break; }
                label.setText(base[i] + (on ? " •" : ""));
            }
        });
    }

    private void bindNav(int navId, View target) {
        findViewById(navId).setOnClickListener(v -> {
            for (View t : new View[]{tabHome, tabRooms, tabMsgs, tabSquare, tabMe}) {
                t.setVisibility(t == target ? View.VISIBLE : View.GONE);
            }
            int[] navs = {R.id.navHome, R.id.navRooms, R.id.navMsgs, R.id.navSquare, R.id.navMe};
            View[] tabs = {tabHome, tabRooms, tabMsgs, tabSquare, tabMe};
            for (int i = 0; i < navs.length; i++) {
                View nav = findViewById(navs[i]);
                TextView label = (TextView) nav.findViewById(
                        getResources().getIdentifier("navLabel" + i, "id", getPackageName()));
                if (label != null) label.setTextColor(getResources().getColor(
                        tabs[i] == target ? R.color.green : R.color.txt2));
                // 墨刀线性图标：选中绿、未选中灰
                TextView icon = (TextView) nav.findViewById(
                        getResources().getIdentifier("navIcon" + i, "id", getPackageName()));
                if (icon != null && icon.getBackground() != null) {
                    icon.getBackground().setTint(getResources().getColor(
                            tabs[i] == target ? R.color.green : R.color.txt2));
                }
            }
            onMsgsTab = target == tabMsgs;
            if (target == tabMsgs) { refreshConversations(); clearUnread(); }
            if (target == tabSquare) send("moment_list", null);
            if (target == tabHome) send("user_list", null);
        });
    }

    // ---------------------------------------------------------------- 首页
    private void setupHome() {
        ((TextView) findViewById(R.id.homeName)).setText(myName);
        Avatar.apply((TextView) findViewById(R.id.homeAvatar), myName, myAvatar);

        findViewById(R.id.btnMoreGames).setOnClickListener(v -> {
            View p1 = findViewById(R.id.moreGamesPanel);
            boolean open = p1.getVisibility() == View.VISIBLE;
            p1.setVisibility(open ? View.GONE : View.VISIBLE);
            ((TextView) v).setText(open ? "更多玩法 ⌄" : "收起 ▲");
        });
        click(R.id.gameWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.gameTetris, () -> createGameRoom("俄罗斯方块局", "tr"));
        // 其余入口全部导向真实数据面板（成长中心），不再有"开发中"的假入口
        click(R.id.gameUnder, this::openGrowth);
        click(R.id.gameDraw, this::openGrowth);   // 排行榜 / 粉丝榜
        click(R.id.gameSoup, this::openGrowth);   // 任务中心 / 签到
        click(R.id.gameKtv, this::openGrowth);    // 亲密关系

        click(R.id.btnCreateParty, this::showCreateRoomDialog);
        click(R.id.btnRank, this::openGrowth);
        click(R.id.btnTask, this::openGrowth);
        click(R.id.btnSearch, this::showSearchDialog);
        click(R.id.btnDoSearch, () -> {
            EditText edt = findViewById(R.id.roomSearch);
            doSearch(edt != null ? edt.getText().toString().trim() : "");
        });

        personAdapter = new PersonAdapter(this, users, false);
        LinearLayout rec = findViewById(R.id.homeRecommend);
        for (int i = 0; i < personAdapter.getCount(); i++) {
            rec.addView(personAdapter.getView(i, null, rec));
        }
    }

    private void refreshHomeRecommend() {
        LinearLayout rec = findViewById(R.id.homeRecommend);
        rec.removeAllViews();
        for (int i = 0; i < personAdapter.getCount() && i < 8; i++) {
            View v = personAdapter.getView(i, null, rec);
            final JSONObject u = users.get(i);
            TextView action = v.findViewById(R.id.pAction);
            action.setVisibility(View.VISIBLE);
            action.setText(u.optBoolean("following", false) ? "已关注" : "+ 关注");
            action.setOnClickListener(x -> toggleFollow(u));
            v.setOnClickListener(x -> openChat(u));
            rec.addView(v);
        }
    }

    private void refreshHomeParties() {
        LinearLayout box = findViewById(R.id.homeParties);
        box.removeAllViews();
        int[] covers = {R.drawable.au_cover_night, R.drawable.au_cover_cafe,
                R.drawable.au_cover_music, R.drawable.au_cover_city};
        for (int i = 0; i < rooms.size() && i < 10; i++) {
            JSONObject r = rooms.get(i);
            View v = LayoutInflater.from(this).inflate(R.layout.item_live_card, box, false);
            ((android.widget.ImageView) v.findViewById(R.id.lcCover)).setImageResource(covers[i % covers.length]);
            ((TextView) v.findViewById(R.id.lcName)).setText(r.optString("name", "房间"));
            ((TextView) v.findViewById(R.id.lcInfo)).setText(r.optInt("count", 0) + " 人在听");
            final JSONObject room = r;
            v.setOnClickListener(x -> joinRoom(room.optString("id")));
            v.findViewById(R.id.lcEnter).setOnClickListener(x -> joinRoom(room.optString("id")));
            box.addView(v);
        }
    }

    // ---------------------------------------------------------------- 房间
    private void setupRooms() {
        roomAdapter = new RoomAdapter(this, rooms);
        ((ListView) findViewById(R.id.roomList)).setAdapter(roomAdapter);
        ((ListView) findViewById(R.id.roomList)).setOnItemClickListener((p, v, pos, id) ->
                joinRoom(rooms.get(pos).optString("id")));
        click(R.id.btnReserve, () -> showCreateRoomDialog("game"));
        click(R.id.catFriend, () -> setRoomKind("chat"));
        click(R.id.catGame, () -> setRoomKind("game"));
        click(R.id.catMusic, () -> setRoomKind("music"));
    }

    // ---------------------------------------------------------------- 消息
    private void setupMsgs() {
        convAdapter = new ConvAdapter(this, new ArrayList<>(convMap.values()));
        ((ListView) findViewById(R.id.convList)).setAdapter(convAdapter);
        ((ListView) findViewById(R.id.convList)).setOnItemClickListener((p, v, pos, id) -> {
            JSONObject c = convAdapter.getItem(pos);
            openChat(c);
        });
        click(R.id.btnNewChat, this::showUserPicker);
    }

    private void refreshConversations() {
        convAdapter.clear();
        convAdapter.addAll(new ArrayList<>(convMap.values()));
        convAdapter.notifyDataSetChanged();
        // 不再在这里请求 user_list：follow/dm 高频触发会形成
        // follow→refresh→user_list→follow 反馈环，把真机 UI 刷到永不空闲。
        // 在线用户列表只在进首页/重新连接时拉取一次。
    }

    private void openChat(JSONObject u) {
        Intent it = new Intent(this, ChatActivity.class);
        it.putExtra("id", u.optString("id"));
        it.putExtra("name", u.optString("name", u.optString("fromName", "玩家")));
        it.putExtra("avatar", u.optString("avatar", ""));
        startActivity(it);
    }

    private void toggleFollow(JSONObject u) {
        String id = u.optString("id");
        if (id == null || id.isEmpty()) return;
        boolean following = u.optBoolean("following", false);
        send(following ? "unfollow" : "follow", put(new JSONObject(), "to", id));
        try { u.put("following", !following); } catch (Exception ignored) { }
        refreshHomeRecommend();
    }

    // ---------------------------------------------------------------- 广场
    private void setupSquare() {
        momentAdapter = new MomentAdapter(this, new ArrayList<>(), (mid, text) -> {
            try {
                JSONObject o = new JSONObject();
                o.put("t", "moment_comment"); o.put("id", mid); o.put("text", text);
                Net.get().send(o);
            } catch (Exception ignored) { }
        });
        ((ListView) findViewById(R.id.momentList)).setAdapter(momentAdapter);
        click(R.id.btnPost, this::showPostDialog);
        click(R.id.btnDoPost, this::doPost);
        click(R.id.sqTabRec, () -> { squareSort = "rec"; refreshMoments(); toast("已按热度排序"); });
        click(R.id.sqTabNew, () -> { squareSort = "new"; refreshMoments(); toast("已按最新排序"); });
    }

    private String squareSort = "new";

    private void refreshMoments() {
        ArrayList<JSONObject> sorted = new ArrayList<>(moments);
        if ("rec".equals(squareSort)) {
            // 推荐=热度优先（点赞多、评论多的排前面）
            sorted.sort((a, b) -> {
                int la = a.optInt("likes", 0) + (a.optJSONArray("comments") == null ? 0 : a.optJSONArray("comments").length());
                int lb = b.optInt("likes", 0) + (b.optJSONArray("comments") == null ? 0 : b.optJSONArray("comments").length());
                return Integer.compare(lb, la);
            });
        } else {
            sorted.sort((a, b) -> Long.compare(b.optLong("time"), a.optLong("time")));
        }
        momentAdapter.replaceAll(sorted);
        momentAdapter.notifyDataSetChanged();
    }

    /** 头像变更是全端事件：五个 Tab 中所有头像一次性重绘 */
    private void refreshAllAvatars() {
        Avatar.apply((TextView) findViewById(R.id.homeAvatar), myName, myAvatar);
        Avatar.apply((TextView) findViewById(R.id.meAvatar), myName, myAvatar);
        refreshHomeRecommend();
        refreshConversations();
        refreshMoments();
        if (roomAdapter != null) roomAdapter.notifyDataSetChanged();
    }

    // ---------------------------------------------------------------- 我的
    private void setupMe() {
        ((TextView) findViewById(R.id.meName)).setText(myName);
        Avatar.apply((TextView) findViewById(R.id.meAvatar), myName, myAvatar);
        ((TextView) findViewById(R.id.meId)).setText("ID " + (Net.get().myId == null ? "--" : Net.get().myId));
        click(R.id.meAvatar, this::pickAvatar);
        click(R.id.btnSettings, this::showServerDialog);
        click(R.id.btnServer, this::showServerDialog);
        click(R.id.btnSaveSettings, this::saveSettings);
        click(R.id.btnRecharge, () -> toast("钻石送礼可升级，兑换入口在成长中心"));
        // 成长中心：身份资产 / 签到 / 称号 / 亲密 / 粉丝团 / 守护 / 师徒 / 家族
        click(R.id.btnGrowth, this::openGrowth);
        click(R.id.btnSignIn, () -> PlatformManager.get().sign());
        // 我的页所有入口全部导向真实数据面板，消除静态假入口
        click(R.id.entClub, this::openGrowth);
        click(R.id.entTask, this::openGrowth);
        click(R.id.entUnion, this::openGrowth);
        click(R.id.entMentor, this::openGrowth);
        click(R.id.entEvent, this::openGrowth);
        click(R.id.entBag, this::openGrowth);
        click(R.id.entShop, this::openGrowth);
        click(R.id.entIntimacy, this::openGrowth);
        click(R.id.entShare, this::openGrowth);
        click(R.id.btnRank2, this::openGrowth);
        PlatformManager.get().addListener(platformListener);
        renderPlatform();
    }

    /** 身份资产条：数值全部来自服务端权威，客户端只格式化展示 */
    private void renderPlatform() {
        PlatformManager pm = PlatformManager.get();
        try {
            TextView vip = findViewById(R.id.pmeVip);
            if (vip == null) return; // 我的页尚未 inflate
            vip.setText("VIP " + pm.vip());
            ((TextView) findViewById(R.id.pmePop)).setText("人气 " + pm.popularity());
            ((TextView) findViewById(R.id.pmeGlory)).setText("荣耀 " + pm.glory());
            ((TextView) findViewById(R.id.pmeGold)).setText("金币 " + pm.gold());
            JSONObject sign = pm.profile.optJSONObject("sign");
            String title = pm.noble() ? "贵族" : "游客";
            String wearing = pm.wearing("home");
            if (wearing.isEmpty()) wearing = pm.wearing("room");
            if (!wearing.isEmpty()) title = wearing;
            ((TextView) findViewById(R.id.pmeTitle)).setText(title);
            ((TextView) findViewById(R.id.btnSignIn)).setText(
                    sign != null && sign.optBoolean("today") ? "已签到 ✓" : "每日签到");
            TextView diamond = findViewById(R.id.meDiamond);
            if (diamond != null) diamond.setText("我的账户：💎 " + pm.diamonds() + " · 金币 " + pm.gold());
        } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- 网络
    private void doConnect() {
        if (serverUrl == null || serverUrl.isEmpty()) { showServerDialog(); return; }
        Net.get().connect(serverUrl, this);
    }

    private void send(String t, JSONObject extra) {
        try {
            JSONObject o = extra == null ? new JSONObject() : extra;
            o.put("t", t);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void createGameRoom(String name, String kind) {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "room_create");
            o.put("name", name);
            o.put("kind", kind);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void joinRoom(String id) {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "room_join");
            o.put("roomId", id);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    @Override public void onOpen() {
        // 自动重连时 Net 已经用持久 uid 补发过 hello，这里再发会造成双 hello、
        // 服务端推两遍 rooms/user_list/moment_list。
        if (Net.get().didRehello()) return;
        try {
            JSONObject o = new JSONObject();
            o.put("t", "hello");
            o.put("name", myName);
            o.put("uid", myUid);
            if (myDevice != null && !myDevice.isEmpty()) o.put("device", myDevice);
            if (myDeviceToken != null && !myDeviceToken.isEmpty()) o.put("deviceToken", myDeviceToken);
            if (myToken != null && !myToken.isEmpty()) o.put("token", myToken);
            Net.get().send(o);
            // 拉取语音 TURN 配置（可选），能力握手先于进房
            JSONObject cfg = new JSONObject();
            cfg.put("t", "rtc_config");
            Net.get().send(cfg);
        } catch (Exception ignored) { }
        ReddotManager.get(this).refresh(); // 服务端统一下发红点
    }

    @Override
    public void onMessage(JSONObject m) {
        try {
            // 平台变现系统（等级 / 钱包 / 亲密 / 签到 / 称号 …）由数据层统一消化，
            // 其余消息继续走本页原有的大厅逻辑。
            PlatformManager.get().onMessage(m);
            ReddotManager.get(this).onMessage(m);
            if ("reddot_all".equals(m.optString("t"))) applyReddots();
            switch (m.optString("t")) {
                case "global_broadcast":
                    if (fx != null) fx.showBarrage(m.optString("text", "全服飘屏：送出大额礼物"));
                    break;
                case "rtc_config": {
                    // 语音中继配置：有 TURN 就注入，弱网/对称 NAT 也能连通
                    VoiceManager.configureTurn(m.optString("turnUrl", ""),
                            m.optString("turnUser", ""), m.optString("turnCred", ""));
                    break;
                }
                case "hello_ok": {
                    Net.get().myId = m.optString("id", null);
                    myAvatar = m.optString("avatar", myAvatar);
                    Net.get().myAvatar = myAvatar;
                    myName = m.optString("name", myName);
                    // 同步给 Net：随机昵称用户没进过设置页也能在断线重连时带回正确昵称/uid
                    Net.get().pendingHello = myName;
                    myUid = Net.get().myId;
                    myToken = m.optString("token", "");
                    Net.get().myToken = myToken;
                    if (!m.isNull("deviceToken")) {
                        myDeviceToken = m.optString("deviceToken", "");
                        Net.get().myDeviceToken = myDeviceToken;
                    }
                    getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                            .putString("uid", Net.get().myId)
                            .putString("token", myToken)
                            .putString("deviceToken", myDeviceToken == null ? "" : myDeviceToken)
                            .putString("avatar", myAvatar).apply();
                    ((TextView) findViewById(R.id.meName)).setText(myName);
                    ((TextView) findViewById(R.id.meId)).setText("ID " + Net.get().myId);
                    parseRooms(m.optJSONArray("rooms"));
                    refreshAllAvatars();
                    send("user_list", null);
                    send("moment_list", null);
                    PlatformManager.get().refresh(); // 拉取平台身份资产（等级/钱包/签到/称号）
                    break;
                }
                case "avatar_ok": {
                    myAvatar = m.optString("avatar", myAvatar);
                    Net.get().myAvatar = myAvatar;
                    refreshAllAvatars();
                    send("user_list", null);
                    send("moment_list", null);
                    break;
                }
                case "profile": {
                    String pid = m.optString("id");
                    String pname = m.optString("name");
                    String pavatar = m.optString("avatar");
                    for (JSONObject u : users) {
                        if (pid.equals(u.optString("id"))) {
                            u.put("name", pname);
                            u.put("avatar", pavatar);
                        }
                    }
                    JSONObject conv = convMap.get(pid);
                    if (conv != null) { conv.put("name", pname); conv.put("avatar", pavatar); }
                    for (JSONObject mo : moments) {
                        if (pid.equals(mo.optString("from"))) mo.put("avatar", pavatar);
                    }
                    if (pid.equals(Net.get().myId)) {
                        myName = pname;
                        myAvatar = pavatar;
                        Net.get().myAvatar = pavatar;
                        ((TextView) findViewById(R.id.meName)).setText(myName);
                    }
                    refreshAllAvatars();
                    break;
                }
                case "room_list": parseRooms(m.optJSONArray("rooms")); break;
                case "user_list": {
                    users.clear();
                    JSONArray arr = m.optJSONArray("users");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) users.add(arr.getJSONObject(i));
                    String myId = Net.get().myId;
                    for (JSONObject u : users) {
                        if (myId != null && myId.equals(u.optString("id"))
                                && !u.optString("avatar", "").isEmpty()) {
                            myAvatar = u.optString("avatar");
                            Net.get().myAvatar = myAvatar;
                        }
                    }
                    JSONObject stats = m.optJSONObject("stats");
                    int fans = stats == null ? 0 : stats.optInt("followers", 0);
                    ((TextView) findViewById(R.id.meId)).setText("ID " + (myId == null ? "--" : myId)
                            + " · 粉丝 " + fans);
                    ((TextView) findViewById(R.id.meFansNum)).setText(String.valueOf(fans));
                    ((TextView) findViewById(R.id.meFollowNum)).setText(String.valueOf(
                            stats == null ? 0 : stats.optInt("following", 0)));
                    ((TextView) findViewById(R.id.meFriendNum)).setText(String.valueOf(
                            stats == null ? 0 : stats.optInt("friends", 0)));
                    refreshAllAvatars();
                    break;
                }
                case "moment_list": {
                    moments.clear();
                    JSONArray arr = m.optJSONArray("moments");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) moments.add(arr.getJSONObject(i));
                    refreshMoments();
                    break;
                }
                case "follow": {
                    // 机器人主动关注：落到消息列表，真人关注再额外弹提示
                    String fid = m.optString("from");
                    String fname = m.optString("fromName", "玩家");
                    JSONObject c = convMap.get(fid);
                    if (c == null) {
                        c = new JSONObject();
                        c.put("id", fid);
                        c.put("name", fname);
                        c.put("avatar", m.optString("fromAvatar", ""));
                        convMap.put(fid, c);
                    }
                    c.put("last", "关注了你");
                    c.put("time", m.optLong("at", System.currentTimeMillis()));
                    refreshConversations();
                    bumpUnread();
                    if (resumed && !fid.startsWith("bot_")) toast(fname + " 关注了你");
                    break;
                }
                case "follow_ok": {
                    boolean on = m.optBoolean("follow", true);
                    if (resumed) toast((on ? "已关注 " : "已取消关注 ") + m.optString("name", "对方"));
                    JSONObject st = m.optJSONObject("stats");
                    if (st != null) {
                        ((TextView) findViewById(R.id.meFriendNum)).setText(String.valueOf(st.optInt("friends", 0)));
                        ((TextView) findViewById(R.id.meFollowNum)).setText(String.valueOf(st.optInt("following", 0)));
                        ((TextView) findViewById(R.id.meFansNum)).setText(String.valueOf(st.optInt("followers", 0)));
                    }
                    // 不回拉 user_list：follow 消息本身已含 fromAvatar，
                    // 头像由 Net 全局登记，避免 follow↔user_list 反馈环。
                    break;
                }
                case "unfollow": {
                    JSONObject c = convMap.get(m.optString("from"));
                    if (c != null) c.put("last", "取消关注了你");
                    refreshConversations();
                    break;
                }
                case "dm":
                case "dm_sent": {
                    // dm_sent 是服务端给发送方的回执：会话对象是「对方」(to)，不是自己(from)。
                    // 旧版把回执当普通 dm，用 from 建会话，于是「我发给别人」变成了「我和自己聊天」。
                    boolean sent = "dm_sent".equals(m.optString("t"));
                    String id = sent ? m.optString("to") : m.optString("from");
                    if (id == null || id.isEmpty()) break;
                    String peerName = sent ? m.optString("peerName", "玩家") : m.optString("fromName", "玩家");
                    String peerAvatar = sent ? m.optString("peerAvatar", "") : m.optString("fromAvatar", "");
                    JSONObject c = convMap.get(id);
                    if (c == null) {
                        c = new JSONObject();
                        c.put("id", id);
                        c.put("name", peerName);
                        c.put("avatar", peerAvatar);
                        convMap.put(id, c);
                    } else {
                        // 离线发送建的会话名是占位的「玩家」，对方上线回复后要纠正
                        String old = c.optString("name", "玩家");
                        if ("玩家".equals(old) && !"玩家".equals(peerName)) c.put("name", peerName);
                        if (c.optString("avatar").isEmpty() && !peerAvatar.isEmpty()) c.put("avatar", peerAvatar);
                    }
                    // 服务端标记 delivered:false 表示对方离线、消息暂存待补投
                    boolean undelivered = sent && !m.optBoolean("delivered", true);
                    c.put("last", (sent ? "我: " : "") + (undelivered ? "（未送达）" : "") + m.optString("text"));
                    c.put("time", m.optLong("time"));
                    refreshConversations();
                    if (!sent) bumpUnread(); // 自己发的消息不计未读
                    break;
                }
                case "room_joined": {
                    // 后台收到（如重连重推）时不开页，避免房间页反复堆叠
                    if (!resumed) break;
                    Intent it = new Intent(this, RoomActivity.class);
                    it.putExtra("room", m.toString());
                    startActivity(it);
                    break;
                }
                case "err": if (resumed) toast(m.optString("msg")); break;
                default: break;
            }
        } catch (Exception ignored) { }
    }

    private void setRoomKind(String kind) {
        roomKind = roomKind.equals(kind) ? "all" : kind;
        roomQuery = "";
        applyRoomFilter();
        toast(roomKind.equals("all") ? "已显示全部房间"
                : "已筛选：" + (kind.equals("chat") ? "交友派对" : kind.equals("game") ? "游戏对战" : "音乐语音"));
    }

    private void applyRoomFilter() {
        rooms.clear();
        String q = roomQuery.trim().toLowerCase();
        for (JSONObject r : allRooms) {
            String kind = r.optString("kind", "chat");
            if (!roomKind.equals("all") && !roomKind.equals(kind)) continue;
            if (!q.isEmpty()) {
                String hay = (r.optString("id", "") + " " + r.optString("name", "")
                        + " " + r.optString("host", "")).toLowerCase();
                if (!hay.contains(q)) continue;
            }
            rooms.add(r);
        }
        roomAdapter.notifyDataSetChanged();
        refreshHomeParties();
    }

    private void parseRooms(JSONArray arr) {
        if (arr == null) return;
        allRooms.clear();
        for (int i = 0; i < arr.length(); i++) {
            try { allRooms.add(arr.getJSONObject(i)); } catch (Exception ignored) { }
        }
        applyRoomFilter();
    }

    @Override public void onClosed(String reason) { toast("连接已断开"); }
    @Override public void onError(String reason) { toast("连接失败：" + reason); }

    // ---------------------------------------------------------------- 弹窗
    private void showCreateRoomDialog() { showCreateRoomDialog("chat"); }

    /** 触屏一步到位：点「创建派对」直接开房，不弹输入框 */
    private void showCreateRoomDialog(String kind) {
        String name = myName + (kind.equals("game") ? "的对战局" : "的派对");
        createGameRoom(name, kind);
        toast("已创建：" + name);
    }

    // ---------------------------------------------------------------- 头像
    private void pickAvatar() {
        Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        it.addCategory(Intent.CATEGORY_OPENABLE);
        it.setType("image/*");
        startActivityForResult(it, REQ_PICK_AVATAR);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_PICK_AVATAR || res != RESULT_OK || data == null || data.getData() == null) return;
        String encoded = encodeAvatar(data.getData());
        if (encoded == null) { toast("图片处理失败，请换一张试试"); return; }
        myAvatar = encoded;
        Net.get().myAvatar = encoded;
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit().putString("avatar", encoded).apply();
        Avatar.apply((TextView) findViewById(R.id.meAvatar), myName, myAvatar);
        send("avatar_set", put(new JSONObject(), "avatar", encoded));
        toast("头像已更新");
    }

    /** 居中裁剪 + 128x128 JPEG 压缩，控制在服务端 256KB 帧限制内 */
    private String encodeAvatar(Uri uri) {
        try (InputStream is = getContentResolver().openInputStream(uri)) {
            Bitmap src = BitmapFactory.decodeStream(is);
            if (src == null) return null;
            int side = Math.min(src.getWidth(), src.getHeight());
            Bitmap cropped = Bitmap.createBitmap(src, (src.getWidth() - side) / 2,
                    (src.getHeight() - side) / 2, side, side);
            Bitmap small = Bitmap.createScaledBitmap(cropped, 128, 128, true);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, 72, bos);
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    /** 触屏：设置在本页展开/收起，不再弹系统对话框 */
    private void showServerDialog() {
        findViewById(R.id.navMe).performClick();
        View panel = findViewById(R.id.settingsPanel);
        boolean show = panel.getVisibility() != View.VISIBLE;
        panel.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) {
            ((EditText) findViewById(R.id.dlgName)).setText(myName);
            ((EditText) findViewById(R.id.dlgServer)).setText(serverUrl);
        }
    }

    private void saveSettings() {
        String name = ((EditText) findViewById(R.id.dlgName)).getText().toString().trim();
        String url = ((EditText) findViewById(R.id.dlgServer)).getText().toString().trim();
        myName = name.isEmpty() ? "客人" : name;
        serverUrl = url;
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                .putString("name", myName).putString("server", serverUrl).apply();
        ((TextView) findViewById(R.id.homeName)).setText(myName);
        ((TextView) findViewById(R.id.meName)).setText(myName);
        Net.get().pendingHello = myName;
        findViewById(R.id.settingsPanel).setVisibility(View.GONE);
        doConnect();
    }

    /** 触屏：会话列表常驻消息页，点会话即可私聊，不弹文字选择列表 */
    private void showUserPicker() {
        findViewById(R.id.navMsgs).performClick();
        toast("点一个会话开始私聊");
    }

    /** 触屏：搜索框常驻房间页，点顶部搜索直接聚焦它 */
    private void showSearchDialog() {
        findViewById(R.id.navRooms).performClick();
        EditText edt = findViewById(R.id.roomSearch);
        if (edt != null) edt.requestFocus();
    }

    private void doSearch(String q) {
        if (q.isEmpty()) return;
        if (q.matches("\\d{6}")) {
            boolean found = false;
            for (JSONObject r : allRooms) if (q.equals(r.optString("id"))) { found = true; break; }
            if (found) joinRoom(q); else toast("没有找到房间 " + q);
            return;
        }
        for (JSONObject u : users) {
            if (q.equalsIgnoreCase(u.optString("name"))
                    && !u.optString("id").equals(Net.get().myId)) { openChat(u); return; }
        }
        roomQuery = q;
        roomKind = "all";
        applyRoomFilter();
        findViewById(R.id.navRooms).performClick();
        toast("找到 " + rooms.size() + " 个相关房间");
    }

    /** 触屏：点＋展开广场页内的发布条 */
    private void showPostDialog() {
        findViewById(R.id.postBar).setVisibility(View.VISIBLE);
        EditText edt = findViewById(R.id.postInput);
        if (edt != null) edt.requestFocus();
    }

    private void doPost() {
        EditText edt = findViewById(R.id.postInput);
        String text = edt == null ? "" : edt.getText().toString().trim();
        if (!text.isEmpty()) send("moment_post", put(new JSONObject(), "text", text));
        if (edt != null) edt.setText("");
        findViewById(R.id.postBar).setVisibility(View.GONE);
    }

    private JSONObject put(JSONObject o, String k, String v) {
        try { o.put(k, v); } catch (Exception ignored) { }
        return o;
    }

    /** 打开成长中心：签到/任务/排行/亲密/等级等真实数据都在这里 */
    private void openGrowth() {
        startActivity(new Intent(this, GrowthActivity.class));
    }

    private void placeholder(int id, String name) {
        findViewById(id).setOnClickListener(x -> toast(name + " 功能开发中"));
    }

    private void click(int id, Runnable r) {
        findViewById(id).setOnClickListener(v -> r.run());
    }

    private void bumpUnread() {
        if (onMsgsTab) return;
        unread++;
        setMsgsLabel("消息 " + unread);
    }

    private void clearUnread() {
        unread = 0;
        setMsgsLabel("消息");
    }

    private void setMsgsLabel(String text) {
        View nav = findViewById(R.id.navMsgs);
        if (nav == null) return;
        TextView label = nav.findViewById(getResources().getIdentifier("navLabel2", "id", getPackageName()));
        if (label != null) label.setText(text);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    private static String initial(String s) {
        return s == null || s.isEmpty() ? "?" : s.substring(0, 1);
    }

    // ---------------------------------------------------------------- 适配器
    private static class RoomAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        RoomAdapter(Context c, List<JSONObject> d) { ctx = c; data = d; }
        public int getCount() { return data.size(); }
        public JSONObject getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_room_card, parent, false) : cv;
            JSONObject r = data.get(i);
            String ha = r.optString("hostAvatar", "");
            if (ha.isEmpty()) ha = Avatar.of(r.optString("hostId", ""));
            Avatar.apply((TextView) v.findViewById(R.id.rcAvatar), r.optString("host", "房"), ha);
            ((TextView) v.findViewById(R.id.rcName)).setText(r.optString("name", "房间"));
            ((TextView) v.findViewById(R.id.rcHost)).setText("房主 " + r.optString("host", ""));
            ((TextView) v.findViewById(R.id.rcCount)).setText(r.optInt("count", 0) + " 人");
            ((TextView) v.findViewById(R.id.rcStatus)).setText(r.isNull("playing") || "null".equals(r.optString("playing")) ? "空闲" : "游戏中");
            return v;
        }
    }

    private static class PersonAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        private final boolean showAction;
        PersonAdapter(Context c, List<JSONObject> d, boolean a) { ctx = c; data = d; showAction = a; }
        public int getCount() { return data.size(); }
        public JSONObject getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_person, parent, false) : cv;
            JSONObject u = data.get(i);
            Avatar.apply((TextView) v.findViewById(R.id.pAvatar), u);
            ((TextView) v.findViewById(R.id.pName)).setText(u.optString("name", "玩家"));
            boolean bot = u.optBoolean("bot", false);
            ((TextView) v.findViewById(R.id.pInfo)).setText(bot
                    ? u.optString("tag", "AI 陪玩") + " · 在线"
                    : "在线 · 点击查看资料");
            v.findViewById(R.id.pAction).setVisibility(showAction ? View.VISIBLE : View.GONE);
            return v;
        }
    }

    private static class ConvAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        ConvAdapter(Context c, List<JSONObject> d) { ctx = c; data = d; }
        public int getCount() { return data.size(); }
        public JSONObject getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public void clear() { data.clear(); }
        public void addAll(List<JSONObject> l) { data.addAll(l); }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_person, parent, false) : cv;
            JSONObject c = data.get(i);
            Avatar.apply((TextView) v.findViewById(R.id.pAvatar), c);
            ((TextView) v.findViewById(R.id.pName)).setText(c.optString("name", "玩家"));
            ((TextView) v.findViewById(R.id.pInfo)).setText(c.optString("last", "开始聊天"));
            ((TextView) v.findViewById(R.id.pAction)).setText("›");
            return v;
        }
    }

    interface CommentCallback { void send(String momentId, String text); }

    private static class MomentAdapter extends BaseAdapter {
        private final List<JSONObject> data;
        private final Context ctx;
        private final CommentCallback callback;
        MomentAdapter(Context c, List<JSONObject> d, CommentCallback cb) {
            ctx = c; data = d; callback = cb;
        }
        public int getCount() { return data.size(); }
        public JSONObject getItem(int i) { return data.get(i); }
        public long getItemId(int i) { return i; }
        public void clear() { data.clear(); }
        public void addAll(List<JSONObject> l) { data.addAll(l); }
        public void replaceAll(List<JSONObject> l) { data.clear(); data.addAll(l); }
        public View getView(int i, View cv, ViewGroup parent) {
            View v = cv == null ? LayoutInflater.from(ctx).inflate(R.layout.item_moment, parent, false) : cv;
            JSONObject mo = data.get(i);
            Avatar.apply((TextView) v.findViewById(R.id.mAvatar), mo);
            ((TextView) v.findViewById(R.id.mName)).setText(mo.optString("name", "玩家"));
            ((TextView) v.findViewById(R.id.mTime)).setText("刚刚");
            ((TextView) v.findViewById(R.id.mText)).setText(mo.optString("text"));
            ((TextView) v.findViewById(R.id.mLike)).setText("♡ " + mo.optInt("likes", 0));
            JSONArray comments = mo.optJSONArray("comments");
            ((TextView) v.findViewById(R.id.mComment)).setText("💬 " + (comments == null ? 0 : comments.length()));
            StringBuilder cb = new StringBuilder();
            if (comments != null) {
                for (int j = 0; j < comments.length(); j++) {
                    try {
                        JSONObject one = comments.getJSONObject(j);
                        if (cb.length() > 0) cb.append("\n");
                        cb.append(one.optString("name", "玩家")).append("：").append(one.optString("text"));
                    } catch (Exception ignored) { }
                }
            }
            ((TextView) v.findViewById(R.id.mCommentText)).setText(cb.toString());
            // 列表复用：每次绑定都收起上一条残留的评论框
            View cbar = v.findViewById(R.id.commentBar);
            EditText cinput = v.findViewById(R.id.commentInput);
            cbar.setVisibility(View.GONE);
            cinput.setText("");
            v.findViewById(R.id.mComment).setOnClickListener(x -> {
                boolean show = cbar.getVisibility() != View.VISIBLE;
                cbar.setVisibility(show ? View.VISIBLE : View.GONE);
                if (show) cinput.requestFocus();
            });
            v.findViewById(R.id.btnDoComment).setOnClickListener(x -> {
                String text = cinput.getText().toString().trim();
                if (!text.isEmpty()) callback.send(mo.optString("id"), text);
                cinput.setText("");
                cbar.setVisibility(View.GONE);
            });
            v.findViewById(R.id.mLike).setOnClickListener(x -> {
                try {
                    JSONObject o = new JSONObject(); o.put("t", "moment_like"); o.put("id", mo.optString("id"));
                    Net.get().send(o);
                } catch (Exception ignored) { }
            });
            return v;
        }
    }
}
