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
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.BaseAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.Spinner;
import android.widget.ArrayAdapter;

import androidx.appcompat.app.AlertDialog;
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
 * 大厅：4 个主 Tab（广场/游戏/消息/我的）+ 房间目录与动态二级页 + 服务器连接。
 * 房间列表、在线用户、私聊、朋友圈均来自服务器真实数据。
 */
public class MainActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    private final ArrayList<JSONObject> rooms = new ArrayList<>();
    private final ArrayList<JSONObject> allRooms = new ArrayList<>();
    private boolean roomSnapshotAvailable = false;
    private boolean roomConnectionWarningShown = false;
    private final ArrayList<JSONObject> users = new ArrayList<>();
    private final ArrayList<JSONObject> moments = new ArrayList<>();
    private final Map<String, JSONObject> convMap = new LinkedHashMap<>();

    private RoomAdapter roomAdapter;
    private PersonAdapter personAdapter;
    private MomentAdapter momentAdapter;
    private ConvAdapter convAdapter;

    private View tabHome, tabGames, tabRooms, tabMsgs, tabSquare, tabMe;
    private String serverUrl, myName, myUid, myPublicId, myAvatar, myToken, myDevice, myDeviceToken;
    private static final int REQ_PICK_AVATAR = 1001;
    private static final int REQ_ACCOUNT = 1002;
    private static final int REQ_PROFILE = 1003;
    private String roomKind = "all", roomQuery = "";
    private int homeSort = 0; // 首页热门排序：0 热度 / 1 人数 / 2 收礼
    private String pendingOverlay = null; // 从大厅建房后要自动打开的房间内功能
    private String pendingArcadeGame = null; // 玩法卡进入街机房时指定的内置游戏
    private final ArrayList<JSONObject> playedTogether = new ArrayList<>();
    /** 关系中心唯一投影：消息页和资料入口都只消费服务端返回的关系摘要。 */
    private JSONObject relationshipHub = new JSONObject();
    private JSONArray notificationItems = new JSONArray();
    private AlertDialog roomPicker;
    private boolean openNotificationsOnReply;
    private int unread = 0;
    private boolean onMsgsTab = false;
    private boolean profileOpening = false;
    private boolean waitingProfileEditor = false;
    private String pendingAvatar = null;
    // 平台资产刷新监听用同一个实例字段，确保 add/remove 成对（方法引用每次求值可能是不同对象）
    private final PlatformManager.Listener platformListener = this::renderPlatform;
    private FxOverlay fx; // 全服飘屏：大厅也可见的大额礼物广播

    private boolean showFirstRunBrandIntro() {
        SharedPreferences introPrefs = getSharedPreferences("kaimaila_brand", MODE_PRIVATE);
        if (introPrefs.getBoolean("intro_shown_v1", false)) return false;
        // 写入后再播：被系统回收或用户跳过后，下次不重复打扰。
        introPrefs.edit().putBoolean("intro_shown_v1", true).apply();
        startActivity(new Intent(this, BrandIntroActivity.class));
        finish();
        return true;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (showFirstRunBrandIntro()) return;
        // 清除旧版本曾缓存的生日明文；年龄分层状态仍以服务端返回为准。
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit().remove("birthDate").apply();
        setContentView(R.layout.activity_main);
        EdgeToEdgeHelper.apply(this);
        fx = new FxOverlay(this);

        tabHome = findViewById(R.id.tabHome);
        tabGames = findViewById(R.id.tabGames);
        tabRooms = findViewById(R.id.tabRooms);
        tabMsgs = findViewById(R.id.tabMsgs);
        tabSquare = findViewById(R.id.tabSquare);
        tabMe = findViewById(R.id.tabMe);

        SharedPreferences sp = getSharedPreferences("kaimaila", MODE_PRIVATE);
        myName = sp.getString("name", "客人" + (int) (Math.random() * 9000 + 1000));
        myUid = sp.getString("uid", null);
        myPublicId = sp.getString("publicId", null);
        Net.get().myPublicId = myPublicId;
        myToken = sp.getString("token", null);
        Net.get().myToken = myToken;
        Net.get().myAccountToken = SecurePrefs.migrateLegacyToken(this, sp);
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
        // 本机 USB 联调默认走 adb reverse；局域网测试可在设置中改为 ws://电脑IP:3000。
        // 旧安装若还留有历史远程托管地址，自动迁移到本机，避免客户端继续访问旧服务。
        String savedServer = sp.getString("server", "");
        // 旧版本机联调曾使用 3001/3100；当前自有服务端统一监听 3000。
        // 迁移旧地址，避免 APK 安装后悄悄反复重连一个不存在的端口，
        // 导致房间/关系等页面看起来能点、实际请求却没有到达服务端。
        boolean legacyLocalPort = "ws://127.0.0.1:3100".equalsIgnoreCase(savedServer.trim())
                || "ws://127.0.0.1:3001".equalsIgnoreCase(savedServer.trim());
        if (savedServer.isEmpty()
                || savedServer.toLowerCase(java.util.Locale.ROOT).startsWith("wss://")
                || legacyLocalPort) {
            savedServer = "ws://127.0.0.1:3000";
            sp.edit().putString("server", savedServer).apply();
        }
        serverUrl = savedServer;

        setupTabs();
        applyJumpTab(getIntent());
        setupHome();
        setupGames();
        setupRooms();
        setupMsgs();
        setupSquare();
        setupMe();

        Net.get().addSessionListener(this);
        doConnect();
    }

    private boolean resumed = false;

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        Net.get().addListener(this);
        if (!Net.get().isOpen()) doConnect();
        else { send("user_list", null); send("room_list", null); send("promotion_home", null); }
    }

    @Override
    protected void onPause() {
        resumed = false; // 后台不响应 room_joined 等会打开新页面的消息，避免页面栈堆积
        // 房型选择器属于大厅窗口。进入 RoomActivity 前 Android 可能先暂停大厅，
        // 此时主动收掉它，避免旧 Dialog 残留在新房间页上方。
        if (roomPicker != null && roomPicker.isShowing()) {
            roomPicker.dismiss();
            roomPicker = null;
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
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
        int[] navs = {R.id.navHome, R.id.navRooms, R.id.navMsgs, R.id.navSquare, R.id.navMe};
        for (int i = 0; i < navs.length; i++) {
            View nav = findViewById(navs[i]);
            int color = getResources().getColor(i == 0 ? R.color.green : R.color.txt2);
            TextView label = nav.findViewById(getResources().getIdentifier("navLabel" + i, "id", getPackageName()));
            TextView icon = nav.findViewById(getResources().getIdentifier("navIcon" + i, "id", getPackageName()));
            if (label != null) label.setTextColor(color);
            if (icon != null) {
                if (icon.getBackground() != null) icon.getBackground().setTint(color);
                else icon.setTextColor(color);
            }
        }
    }

    /** 红点：每个 Tab 只看自己的业务键，互不串台（此前共用一个 keys 导致全 Tab 同亮） */
    private void applyReddots() {
        ReddotManager rd = ReddotManager.get(this);
        runOnUiThread(() -> {
            int[] navs = {R.id.navHome, R.id.navRooms, R.id.navMsgs, R.id.navSquare, R.id.navMe};
            String[][] perTab = {
                {"activity"},                // 首页：运营活动
                {"gift"},                    // 房间大厅：房间互动
                {"intimacy", "fans"},       // 消息列表：关系通知
                {},                           // 动态广场：动态由列表本身呈现
                {"mission", "sign", "chest"} // 个人中心：任务与奖励
            };
            String[] base = {"首页", "房间大厅", "消息列表", "动态广场", "个人中心"};
            for (int i = 0; i < navs.length; i++) {
                TextView label = findViewById(navs[i]).findViewById(
                        getResources().getIdentifier("navLabel" + i, "id", getPackageName()));
                if (label == null) continue;
                boolean on = false;
                for (String k : perTab[i]) if (rd.show(k)) { on = true; break; }
                // 选中态只用颜色/图标表达；未读用小徽标，不把圆点拼进中文文案。
                label.setText(base[i]);
                label.setCompoundDrawablesWithIntrinsicBounds(0, 0, on ? R.drawable.nav_dot : 0, 0);
                label.setCompoundDrawablePadding(2);
            }
        });
    }

    private void bindNav(int navId, View target) {
        findViewById(navId).setOnClickListener(v -> {
            for (View t : new View[]{tabHome, tabGames, tabRooms, tabMsgs, tabSquare, tabMe})
                t.setVisibility(t == target ? View.VISIBLE : View.GONE);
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
                if (icon != null) {
                    int color = getResources().getColor(tabs[i] == target ? R.color.green : R.color.txt2);
                    if (icon.getBackground() != null) icon.getBackground().setTint(color);
                    else icon.setTextColor(color);
                }
            }
            onMsgsTab = target == tabMsgs;
            if (target == tabMsgs) {
                refreshConversations(); clearUnread(); send("played_together", null); send("notifications", null); send("relationship_hub", null);
            }
            if (target == tabRooms) send("room_list", null);
            if (target == tabSquare) send("moment_list", null);
            if (target == tabHome) send("user_list", null);
        });
    }

    // ---------------------------------------------------------------- 首页
    private void setupHome() {
        ((TextView) findViewById(R.id.homeName)).setText(myName);
        Avatar.apply((TextView) findViewById(R.id.homeAvatar), myName, myAvatar);
        // 广场顶部频道是可操作的轻导航：房间进入二级目录，动态进入朋友圈页。
        click(R.id.homeChannelRooms, this::showRoomsDirectory);
        click(R.id.homeChannelSquare, () -> findViewById(R.id.navSquare).performClick());
        // 首屏分类直接进入同一份房间目录，不再制造只负责展示的“假入口”。
        click(R.id.homeCatRecommend, () -> openHomeRoomCategory("all"));
        click(R.id.homeCatChat, () -> openHomeRoomCategory("chat"));
        click(R.id.homeCatWolf, () -> openHomeRoomCategory("ww"));
        click(R.id.homeCatMusic, () -> openHomeRoomCategory("music"));
        click(R.id.homeCatGame, () -> openHomeRoomCategory("game"));

        findViewById(R.id.btnMoreGames).setOnClickListener(v -> {
            View p1 = findViewById(R.id.moreGamesPanel);
            boolean open = p1.getVisibility() == View.VISIBLE;
            p1.setVisibility(open ? View.GONE : View.VISIBLE);
            ((TextView) v).setText(open ? "更多玩法 ⌄" : "收起 ▲");
        });
        click(R.id.gameWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.gameTetris, () -> createGameRoom("俄罗斯方块局", "tr"));
        click(R.id.gameCompanion, () -> createGameRoom("二人陪伴房", "companion"));
        click(R.id.gameParty, () -> createGameRoom("欢乐聚会房", "party"));
        // 其余入口全部导向真实数据面板（成长中心），不再有"开发中"的假入口
        click(R.id.gameUnder, this::openGrowth);
        click(R.id.gameDraw, () -> startActivity(new Intent(this, RankActivity.class))); // 排行榜 / 粉丝榜
        click(R.id.gameSoup, this::openGrowth);   // 任务中心 / 签到
        click(R.id.gameKtv, this::openGrowth);    // 亲密关系

        // 首页玩法大厅：所有入口均进入真实房间或已有服务端权威小游戏。
        click(R.id.homeGameWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.homeGameDraw, () -> openRoomThenGame("drawguess", "你画我猜房"));
        click(R.id.homeGameTetris, () -> createGameRoom("方块对战局", "tr"));
        click(R.id.homeGameMemory, () -> openRoomThenGame("memory", "记忆翻牌房"));
        click(R.id.homeGameSnake, () -> openRoomThenGame("snake", "贪吃蛇房"));
        click(R.id.topGameWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.topGameDraw, () -> openRoomThenGame("drawguess", "你画我猜房"));
        click(R.id.topGameTetris, () -> createGameRoom("方块对战局", "tr"));
        click(R.id.topGameParty, () -> showCreateRoomDialog("music"));
        click(R.id.topGameSnake, () -> openRoomThenGame("snake", "贪吃蛇房"));
        click(R.id.btnHomeCreate, () -> showCreateRoomDialog("chat"));

        click(R.id.btnCreateParty, this::showCreateRoomDialog);
        click(R.id.btnRank, () -> startActivity(new Intent(this, RankActivity.class)));
        click(R.id.btnRankHome, () -> startActivity(new Intent(this, RankActivity.class)));
        click(R.id.btnTopRank, () -> startActivity(new Intent(this, RankActivity.class)));
        click(R.id.btnTopSearch, this::showRoomsDirectory);
        click(R.id.homeSearch, this::showRoomsDirectory);
        // 热门排序：三个 tab 真正改变列表顺序并高亮当前项
        click(R.id.btnSortHeat, () -> setHomeSort(0));
        click(R.id.btnSortOnline, () -> setHomeSort(1));
        click(R.id.btnSortGifts, () -> setHomeSort(2));
        click(R.id.btnTask, this::openGrowth);
        click(R.id.btnSearch, this::showSearchDialog);
        // 首页推广位由服务端投放；没有投放时不占首屏空间。
        View promo = findViewById(R.id.homePromoBanner);
        if (promo != null) promo.setVisibility(View.GONE);

        personAdapter = new PersonAdapter(this, users, false);
        LinearLayout rec = findViewById(R.id.homeRecommend);
        for (int i = 0; i < personAdapter.getCount(); i++) {
            rec.addView(personAdapter.getView(i, null, rec));
        }
    }

    /** 游戏页只列出游戏；语音房、观影和屏幕围观从找房及房间内工具进入。 */
    private void setupGames() {
        click(R.id.gameHallRoom, this::showRoomsDirectory);
        click(R.id.gameEntryWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.gameEntryTetris, () -> createGameRoom("俄罗斯方块局", "tr"));
        click(R.id.gameEntryDraw, () -> openRoomThenGame("drawguess", "你画我猜房"));
        click(R.id.gameEntryMemory, () -> openRoomThenGame("memory", "记忆翻牌房"));
        click(R.id.gameEntrySnake, () -> openRoomThenGame("snake", "贪吃蛇房"));
    }

    /** 统一从房间大厅入口进入房间目录，顶部和首页快捷入口复用同一条导航。 */
    private void showRoomsDirectory() {
        View roomsNav = findViewById(R.id.navRooms);
        if (roomsNav != null) roomsNav.performClick();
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
            v.setOnClickListener(x -> openUserProfile(u));
            rec.addView(v);
        }
    }

    private void setHomeSort(int sort) {
        homeSort = sort;
        int[] tabs = {R.id.btnSortHeat, R.id.btnSortOnline, R.id.btnSortGifts};
        for (int i = 0; i < tabs.length; i++) {
            TextView t = findViewById(tabs[i]);
            if (t == null) continue;
            t.setBackgroundResource(i == sort ? R.drawable.bg_cat_on : 0);
            t.setTextColor(i == sort ? 0xFF04231A : 0xFF8A92B2);
        }
        refreshHomeParties();
    }

    private void refreshHomeParties() {
        LinearLayout box = findViewById(R.id.homeParties);
        box.removeAllViews();
        // 按用户点选的维度排序，三个 tab 必须真的影响列表，不能是摆设
        java.util.List<JSONObject> shown = new ArrayList<>(rooms);
        if (homeSort == 1) {
            shown.sort((a, b) -> Integer.compare(b.optInt("count", 0), a.optInt("count", 0)));
        } else if (homeSort == 2) {
            shown.sort((a, b) -> Integer.compare(b.optInt("gifts", 0), a.optInt("gifts", 0)));
        } else {
            shown.sort((a, b) -> Integer.compare(
                    b.optInt("count", 0) + b.optInt("gifts", 0) / 10,
                    a.optInt("count", 0) + a.optInt("gifts", 0) / 10));
        }
        View empty = findViewById(R.id.homePartiesEmpty);
        if (empty != null) empty.setVisibility(shown.isEmpty() ? View.VISIBLE : View.GONE);
        for (int i = 0; i < shown.size() && i < 10; i++) {
            JSONObject r = shown.get(i);
            View v = LayoutInflater.from(this).inflate(R.layout.item_live_card, box, false);
            String k = r.optString("kind", "chat");
            int cover = "companion".equals(k) ? R.drawable.au_cover_companion
                    : "ww".equals(k) ? R.drawable.au_cover_wolf
                    : "game".equals(k) || "tr".equals(k) || "arcade".equals(k)
                    ? R.drawable.au_cover_arcade : R.drawable.au_cover_chat;
            ((android.widget.ImageView) v.findViewById(R.id.lcCover)).setImageResource(cover);
            String kl = "companion".equals(k) ? "陪伴房 · " : "party".equals(k) ? "聚会房 · "
                    : "ww".equals(k) ? "狼人杀 · " : "";
            ((TextView) v.findViewById(R.id.lcName)).setText(kl + r.optString("name", "房间"));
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
        View roomListView = findViewById(R.id.roomList);
        if (roomListView instanceof ListView) {
            ((ListView) roomListView).setAdapter(roomAdapter);
            ((ListView) roomListView).setOnItemClickListener((p, v, pos, id) ->
                    joinRoom(rooms.get(pos).optString("id")));
        }
        click(R.id.btnReserve, this::showCreateRoomPicker);
        click(R.id.catHot, () -> setRoomKind("all"));
        click(R.id.catFriend, () -> setRoomKind("dating"));
        click(R.id.catCompanion, () -> setRoomKind("companion"));
        click(R.id.catGame, () -> setRoomKind("game"));
        click(R.id.catMusic, () -> setRoomKind("music"));
        updateRoomCategorySelection();

        EditText search = findViewById(R.id.roomSearch);
        if (search != null) {
            search.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
            search.setOnEditorActionListener((view, actionId, event) -> {
                boolean enter = event != null && event.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER
                        && event.getAction() == android.view.KeyEvent.ACTION_DOWN;
                if (actionId != EditorInfo.IME_ACTION_SEARCH && !enter) return false;
                doSearch(view.getText().toString().trim());
                android.view.inputmethod.InputMethodManager keyboard = (android.view.inputmethod.InputMethodManager)
                        getSystemService(INPUT_METHOD_SERVICE);
                if (keyboard != null) keyboard.hideSoftInputFromWindow(view.getWindowToken(), 0);
                view.clearFocus();
                return true;
            });
            search.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
                @Override public void onTextChanged(CharSequence s, int start, int before, int count) { }
                @Override public void afterTextChanged(android.text.Editable value) {
                    roomQuery = value == null ? "" : value.toString().trim();
                    roomKind = "all";
                    updateRoomCategorySelection();
                    applyRoomFilter();
                }
            });
        }
        findViewById(R.id.btnEmptyCreate).setOnClickListener(v -> {
            if (!roomQuery.trim().isEmpty()) {
                EditText field = findViewById(R.id.roomSearch);
                if (field != null) {
                    field.setText("");
                    field.clearFocus();
                }
                roomQuery = "";
                roomKind = "all";
                updateRoomCategorySelection();
                applyRoomFilter();
                android.view.inputmethod.InputMethodManager keyboard = (android.view.inputmethod.InputMethodManager)
                        getSystemService(INPUT_METHOD_SERVICE);
                if (keyboard != null && field != null) keyboard.hideSoftInputFromWindow(field.getWindowToken(), 0);
            } else {
                showCreateRoomPicker();
            }
        });

        click(R.id.gItemWolf, () -> createGameRoom("狼人杀局", "ww"));
        click(R.id.gItemTetris, () -> createGameRoom("俄罗斯方块局", "tr"));
        // 观影/街机/共享都依赖房间上下文：先建房再直达对应页。
        // 过去直接 startActivity 会进到没有 roomId 的空壳页，所有操作都被服务端拒绝。
        click(R.id.gItemWatch, () -> openRoomThen("watch", "一起看电影房"));
        click(R.id.gItemScreen, () -> openRoomThen("screen", "屏幕共享房"));
        click(R.id.gItemDraw, () -> openRoomThen("arcade", "街机对战房"));
        click(R.id.gItemKtv, () -> showCreateRoomDialog("music"));
        click(R.id.gItemArcade, () -> openRoomThen("arcade", "街机对战房"));
    }

    // ---------------------------------------------------------------- 消息
    private void setupMsgs() {
        convAdapter = new ConvAdapter(this, new ArrayList<>(convMap.values()));
        ListView conversationList = findViewById(R.id.convList);
        conversationList.setAdapter(convAdapter);
        conversationList.setEmptyView(findViewById(R.id.convEmpty));
        conversationList.setOnItemClickListener((p, v, pos, id) -> {
            JSONObject c = convAdapter.getItem(pos);
            openChat(c);
        });
        click(R.id.btnNewChat, this::showUserPicker);
        click(R.id.convEmptyAction, this::showRoomsDirectory);
        click(R.id.msgRelationshipCard, this::openRelationshipCenter);
        click(R.id.msgFollowTab, this::openFollowingCenter);
        // 搜索框：按昵称或最后一句消息实时过滤会话
        EditText search = findViewById(R.id.msgSearchKw);
        if (search != null) search.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {
                applyConversationFilter();
            }
            @Override public void afterTextChanged(android.text.Editable s) { }
        });
        refreshPlayedTogether();
        click(R.id.msgNotice, () -> {
            openNotificationsOnReply = true;
            send("notifications", null);
        });
        click(R.id.msgNoticeTab, () -> {
            openNotificationsOnReply = true;
            send("notifications", null);
        });
        refreshOnlineFriends();
    }

    /** 只显示服务端确认的互相关注关系；没有真实在线好友时明确展示空态，不用静态头像凑热闹。 */
    private void refreshOnlineFriends() {
        LinearLayout box = findViewById(R.id.onlineFriendsList);
        if (box == null) return;
        box.removeAllViews();
        int count = 0;
        for (JSONObject u : users) {
            if (myPublicId != null && !myPublicId.isEmpty() && myPublicId.equals(u.optString("publicId"))) continue;
            if (!u.optBoolean("friend", false)) continue;
            TextView avatar = new TextView(this);
            int size = (int) (42 * getResources().getDisplayMetrics().density + 0.5f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(size, size);
            lp.setMargins(0, 0, (int) (8 * getResources().getDisplayMetrics().density + 0.5f), 0);
            avatar.setLayoutParams(lp);
            avatar.setGravity(Gravity.CENTER);
            avatar.setTextSize(17);
            Avatar.apply(avatar, u);
            avatar.setContentDescription(u.optString("name", "在线好友"));
            final JSONObject peer = u;
            avatar.setOnClickListener(v -> openUserProfile(peer));
            box.addView(avatar);
            count++;
            if (count >= 8) break;
        }
        int sectionVisibility = count == 0 ? View.GONE : View.VISIBLE;
        View title = findViewById(R.id.msgOnlineTitle);
        View strip = findViewById(R.id.msgOnlineScroll);
        if (title != null) title.setVisibility(sectionVisibility);
        if (strip != null) strip.setVisibility(sectionVisibility);
    }

    /** 关系网进入统一页面，好友/关注/粉丝/黑名单/一起玩过共享同一份服务端投影。 */
    private void openRelationshipCenter() {
        startActivity(new Intent(this, RelationshipActivity.class));
    }

    private void openFollowingCenter() {
        Intent intent = new Intent(this, RelationshipActivity.class);
        intent.putExtra(RelationshipActivity.EXTRA_INITIAL_TAB, 1);
        startActivity(intent);
    }

    /** 旧版弹窗保留为兼容辅助，不再作为主入口。 */
    private void showRelationshipHub() {
        JSONObject counts = relationshipHub.optJSONObject("counts");
        int following = counts == null ? 0 : counts.optInt("following", 0);
        int followers = counts == null ? 0 : counts.optInt("followers", 0);
        int friends = counts == null ? 0 : counts.optInt("friends", 0);
        int blocked = counts == null ? 0 : counts.optInt("blocked", 0);
        String[] labels = {"好友  " + friends, "关注  " + following, "粉丝  " + followers,
                "黑名单  " + blocked};
        new AlertDialog.Builder(this).setTitle("关系网")
                .setMessage(relationshipSummaryText())
                .setItems(labels, (d, which) -> {
            if (which == 3) {
                showRelationshipList(labels[which], relationshipHub.optJSONArray("blocked"));
                return;
            }
            String key = which == 0 ? "friends" : which == 1 ? "following" : "followers";
            showRelationshipList(labels[which], relationshipHub.optJSONArray(key));
        }).setNeutralButton("婚礼计划", (d, which) -> openWeddingCenter())
                .setNegativeButton("关闭", null).show();
    }

    private void openWeddingCenter() {
        startActivity(new Intent(this, WeddingActivity.class));
    }

    private void openRelationAuctionCenter() {
        startActivity(new Intent(this, RelationAuctionActivity.class));
    }

    private String relationshipSummaryText() {
        JSONObject summary = relationshipHub.optJSONObject("summary");
        if (summary == null) return "关系资产还未同步";
        JSONArray bonds = summary.optJSONArray("bonds");
        int bondCount = bonds == null ? 0 : bonds.length();
        StringBuilder line = new StringBuilder("关系资产  ").append(bondCount).append(" 段");
        if (bonds != null && bonds.length() > 0) {
            JSONObject b = bonds.optJSONObject(0);
            if (b != null) line.append(" · ").append(b.optString("typeName", "关系"))
                    .append("：").append(b.optString("targetName", "对方"));
        }
        JSONObject mentor = summary.optJSONObject("mentor");
        if (mentor != null) line.append("\n").append("mentor".equals(mentor.optString("role"))
                ? "师徒：" + mentor.optInt("count", 0) + " 位徒弟"
                : "师徒：师父 " + mentor.optString("mentorName", "已建立"));
        JSONObject family = summary.optJSONObject("family");
        if (family != null) line.append("\n联盟：").append(family.optString("name", "已加入"))
                .append(" · ").append(family.optInt("memberCount", 0)).append(" 人");
        line.append("\n守护 ").append(summary.optInt("guardCount", 0))
                .append(" · 婚礼计划 ").append(summary.optInt("weddingCount", 0));
        return line.toString();
    }

    private void showRelationshipList(String title, JSONArray source) {
        if (source == null || source.length() == 0) {
            toast("这里还没有用户");
            return;
        }
        ArrayList<JSONObject> people = new ArrayList<>();
        ArrayList<String> labels = new ArrayList<>();
        for (int i = 0; i < source.length(); i++) {
            JSONObject u = source.optJSONObject(i);
            if (u == null) continue;
            people.add(u);
            String publicId = u.optString("publicId", "");
            labels.add(u.optString("name", "玩家") + (publicId.isEmpty() ? "" : "  ·  " + publicId));
        }
        if (people.isEmpty()) { toast("这里还没有用户"); return; }
        new AlertDialog.Builder(this).setTitle(title).setItems(labels.toArray(new String[0]),
                (d, which) -> openUserProfile(people.get(which)))
                .setNegativeButton("关闭", null).show();
    }

    private void renderNotifications(JSONArray items, int unread, boolean showDialog) {
        notificationItems = items == null ? new JSONArray() : items;
        TextView notice = findViewById(R.id.msgNotice);
        if (notice == null) return;
        notice.setVisibility(unread > 0 || notificationItems.length() > 0 ? View.VISIBLE : View.GONE);
        notice.setText(unread > 0 ? "🔔 " + unread + " 条新通知" : "通知中心");
        if (!showDialog) return;
        StringBuilder body = new StringBuilder();
        boolean weddingNotice = false;
        boolean auctionNotice = false;
        JSONObject relationshipInvite = null;
        for (int i = 0; i < notificationItems.length() && i < 20; i++) {
            JSONObject n = notificationItems.optJSONObject(i);
            if (n == null) continue;
            String who = n.optString("fromName", "有人");
            String kind = n.optString("kind", "");
            String relationType = n.optString("type", "");
            String line = "system".equals(n.optString("kind")) ? n.optString("title", "系统通知")
                    : "follow".equals(n.optString("kind")) ? who + " 关注了你"
                    : "moment_like".equals(n.optString("kind")) ? who + " 点赞了你的动态"
                    : "moment_comment".equals(n.optString("kind")) ? who + " 评论了你的动态"
                    : "relationship_apply".equals(kind) ? who + " 邀请你建立" + ("cp".equals(relationType) ? "CP" : "兄弟") + "关系"
                    : n.optString("kind", "").startsWith("wedding_") ? "💍 婚礼计划有新的进展"
                    : n.optString("kind", "").startsWith("auction_") ? "◇ 关系拍卖有新的出价或关系邀请"
                    : "appeal_created".equals(n.optString("kind")) ? "申诉已提交，等待平台复核"
                    : "appeal_reviewed".equals(n.optString("kind"))
                        ? ("APPROVED".equals(n.optString("status")) ? "申诉复核已通过"
                            : "REJECTED".equals(n.optString("status")) ? "申诉复核未通过" : "申诉复核状态已更新")
                    : "收到一条通知";
            if (n.optString("kind", "").startsWith("wedding_")) weddingNotice = true;
            if (n.optString("kind", "").startsWith("auction_")) auctionNotice = true;
            if (relationshipInvite == null && "relationship_apply".equals(kind)
                    && !n.optString("fromPublicId", "").isEmpty()) relationshipInvite = n;
            body.append("• ").append(line).append('\n');
        }
        if (body.length() == 0) body.append("暂时没有通知");
        AlertDialog.Builder noticeDialog = new AlertDialog.Builder(this).setTitle("通知中心").setMessage(body.toString());
        if (relationshipInvite != null) {
            JSONObject invite = relationshipInvite;
            noticeDialog.setNeutralButton("处理关系邀请", (d, w) -> {
                JSONObject read = new JSONObject();
                try { read.put("id", invite.optString("id", "")); } catch (Exception ignored) { }
                send("notifications_read", read);
                openUserProfile(invite);
            });
        } else if (auctionNotice) noticeDialog.setNeutralButton("查看关系拍卖", (d, w) -> openRelationAuctionCenter());
        else if (weddingNotice) noticeDialog.setNeutralButton("查看婚礼", (d, w) -> openWeddingCenter());
        noticeDialog
                .setPositiveButton("知道了", (d, w) -> send("notifications_read", null)).show();
    }

    /** 一起玩过由服务端根据真实房间生命周期生成，客户端只负责展示。 */
    private void refreshPlayedTogether() {
        LinearLayout box = findViewById(R.id.togetherList);
        if (box == null) return;
        box.removeAllViews();
        int sectionVisibility = playedTogether.isEmpty() ? View.GONE : View.VISIBLE;
        View title = findViewById(R.id.msgTogetherTitle);
        View strip = findViewById(R.id.msgTogetherScroll);
        if (title != null) title.setVisibility(sectionVisibility);
        if (strip != null) strip.setVisibility(sectionVisibility);
        for (JSONObject item : playedTogether) {
            TextView chip = new TextView(this);
            String name = item.optString("name", "玩家");
            String kind = item.optString("kindLabel", "一起玩过");
            String publicId = item.optString("publicId", "").trim();
            int plays = item.optInt("plays", 1);
            String identityLine = publicId.isEmpty() ? kind + " · " + plays + "局"
                    : "ID " + publicId + " · " + plays + "局";
            chip.setText("🎙 " + name + "\n" + identityLine);
            chip.setContentDescription(name + "，开麦号 "
                    + (publicId.isEmpty() ? "未知" : publicId) + "，" + kind + "，一起玩过 " + plays + " 局");
            chip.setTextColor(getResources().getColor(R.color.txt));
            chip.setTextSize(11);
            chip.setGravity(android.view.Gravity.CENTER_VERTICAL);
            chip.setPadding(14, 0, 14, 0);
            chip.setBackgroundResource(R.drawable.bg_glass_card);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(128), dp(48));
            lp.setMargins(0, 0, dp(8), 0);
            box.addView(chip, lp);
            chip.setOnClickListener(v -> openUserProfile(item));
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void refreshConversations() {
        applyConversationFilter();
        // 不在这里请求 user_list：follow/dm 高频触发会形成
        // follow→refresh→user_list→follow 反馈环，把真机 UI 刷到永不空闲。
        // 在线用户列表只在进首页/重新连接时拉取一次。
    }

    private void applyConversationFilter() {
        if (convAdapter == null) return;
        EditText search = findViewById(R.id.msgSearchKw);
        String kw = search == null ? "" : search.getText().toString().trim().toLowerCase();
        convAdapter.clear();
        for (JSONObject conv : convMap.values()) {
            String hay = (conv.optString("name", "") + " " + conv.optString("last", "")).toLowerCase();
            if (kw.isEmpty() || hay.contains(kw)) convAdapter.add(conv);
        }
        convAdapter.notifyDataSetChanged();
        TextView title = findViewById(R.id.convEmptyTitle);
        TextView hint = findViewById(R.id.convEmptyHint);
        TextView action = findViewById(R.id.convEmptyAction);
        if (title == null || hint == null || action == null) return;
        boolean searching = !kw.isEmpty();
        title.setText(searching ? "没有找到相关会话" : "还没有私信");
        hint.setText(searching ? "换个昵称或聊天内容试试" : "进房认识新朋友，或联系在线用户");
        action.setText("去房间找人");
        action.setVisibility(searching ? View.GONE : View.VISIBLE);
    }

    private void openChat(JSONObject u) {
        Intent it = new Intent(this, ChatActivity.class);
        it.putExtra("id", u.optString("id"));
        it.putExtra("publicId", u.optString("publicId"));
        it.putExtra("name", u.optString("name", u.optString("fromName", "玩家")));
        it.putExtra("avatar", u.optString("avatar", ""));
        startActivity(it);
    }

    /** 所有用户卡片先进入同一公开资料页；私聊从资料页的明确按钮进入。 */
    private void openUserProfile(JSONObject u) {
        if (u == null) return;
        Intent it = new Intent(this, UserProfileActivity.class);
        it.putExtra("id", u.optString("id"));
        it.putExtra("publicId", u.optString("publicId", u.optString("fromPublicId")));
        it.putExtra("name", u.optString("name", u.optString("fromName", "玩家")));
        it.putExtra("avatar", u.optString("avatar", u.optString("fromAvatar", "")));
        startActivity(it);
    }

    private void openMyProfile() {
        try {
            JSONObject u = new JSONObject();
            u.put("id", Net.get().myId == null ? myUid : Net.get().myId);
            u.put("publicId", myPublicId == null ? "" : myPublicId);
            u.put("name", myName); u.put("avatar", myAvatar);
            openUserProfile(u);
        } catch (Exception ignored) { }
    }

    private void toggleFollow(JSONObject u) {
        String id = u.optString("id");
        String publicId = u.optString("publicId", "");
        if ((id == null || id.isEmpty()) && publicId.isEmpty()) return;
        boolean following = u.optBoolean("following", false);
        JSONObject target = new JSONObject();
        if (!publicId.isEmpty()) put(target, "toPublicId", publicId);
        else put(target, "to", id);
        send(following ? "unfollow" : "follow", target);
        try { u.put("following", !following); } catch (Exception ignored) { }
        refreshHomeRecommend();
    }

    // ---------------------------------------------------------------- 广场
    private void setupSquare() {
        momentAdapter = new MomentAdapter(this, new ArrayList<>(), new MomentCallback() {
            @Override public void sendComment(String mid, String text) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("t", "moment_comment"); o.put("id", mid); o.put("text", text);
                    o.put("requestId", "moment_comment_" + UUID.randomUUID().toString().replace("-", ""));
                    Net.get().send(o);
                } catch (Exception ignored) { }
            }
            @Override public void report(String mid) { showMomentReport(mid); }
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

    /** 资料变更是全端事件：五个 Tab 中所有头像与昵称一次性重绘 */
    private void refreshAllAvatars() {
        if (myAvatar != null && !myAvatar.isEmpty() && Net.get().myId != null) {
            Avatar.remember(Net.get().myId, myAvatar);
        }
        Avatar.apply((TextView) findViewById(R.id.homeAvatar), myName, myAvatar);
        Avatar.apply((TextView) findViewById(R.id.meAvatar), myName, myAvatar);
        setTextIfExists(R.id.homeName, myName);
        setTextIfExists(R.id.meName, myName);
        try {
            for (JSONObject u : users) {
                if (myPublicId != null && !myPublicId.isEmpty() && myPublicId.equals(u.optString("publicId"))) {
                    u.put("name", myName); u.put("avatar", myAvatar);
                }
            }
            for (JSONObject mo : moments) {
                String authorPublicId = mo.optString("fromPublicId", "");
                boolean mine = (myPublicId != null && !myPublicId.isEmpty() && myPublicId.equals(authorPublicId))
                        || (authorPublicId.isEmpty() && Net.get().myId != null
                        && Net.get().myId.equals(mo.optString("from")));
                if (mine) {
                    mo.put("name", myName); mo.put("avatar", myAvatar);
                }
            }
        } catch (Exception ignored) { }
        refreshHomeRecommend();
        refreshConversations();
        refreshMoments();
        if (roomAdapter != null) roomAdapter.notifyDataSetChanged();
    }

    private void setTextIfExists(int id, String text) {
        TextView v = findViewById(id);
        if (v != null && text != null) v.setText(text);
    }

    /** 只展示服务端签发的开麦号，不把内部 uid 当作用户号码暴露给用户。 */
    private void renderMyPublicId(String suffix) {
        String number = myPublicId == null || myPublicId.isEmpty() ? "同步中…" : myPublicId;
        setTextIfExists(R.id.meId, "开麦号 " + number + (suffix == null ? "" : suffix));
    }

    // ---------------------------------------------------------------- 我的
    private void setupMe() {
        ((TextView) findViewById(R.id.meName)).setText(myName);
        Avatar.apply((TextView) findViewById(R.id.meAvatar), myName, myAvatar);
        renderMyPublicId("");
        click(R.id.meAvatar, this::pickAvatar);
        click(R.id.meName, this::openMyProfile);
        click(R.id.btnEditProfile, this::openProfileEditor);
        click(R.id.btnSettings, this::showServerDialog);
        click(R.id.btnAccountQuick, () -> startActivityForResult(
                new Intent(this, LoginActivity.class), REQ_ACCOUNT));
        click(R.id.btnAccount, () -> startActivityForResult(
                new Intent(this, LoginActivity.class), REQ_ACCOUNT));
        click(R.id.btnSupport, this::showSupportDialog);
        click(R.id.btnThemeNight, () -> switchTheme(false));
        click(R.id.btnThemeDay, () -> switchTheme(true));
        click(R.id.btnSaveSettings, this::saveSettings);
        View probeButton = findViewById(R.id.btnNetworkProbe);
        if (probeButton != null) {
            probeButton.setVisibility(NetworkProbe.isAvailable() ? View.VISIBLE : View.GONE);
            click(R.id.btnNetworkProbe, () -> NetworkProbe.open(this));
        }
        click(R.id.btnRecharge, this::openRecharge);
        // 成长中心：身份资产 / 签到 / 称号 / 亲密 / 粉丝团 / 守护 / 师徒 / 家族
        click(R.id.btnGrowth, this::openGrowth);
        click(R.id.btnSignIn, () -> PlatformManager.get().sign());
        // 我的页所有入口全部导向真实数据面板，消除静态假入口
        click(R.id.entTask, () -> openGrowth("tasks"));
        click(R.id.entBag, () -> openWardrobe(WardrobeActivity.TAB_INVENTORY));
        click(R.id.entIntimacy, () -> openGrowth("intimacy"));
        click(R.id.entShare, this::shareInvite);
        PlatformManager.get().addListener(platformListener);
        renderPlatform();
        refreshAccountEntry();
    }

    private void refreshAccountEntry() {
        boolean loggedIn = Net.get().myAccountToken != null && !Net.get().myAccountToken.isEmpty();
        TextView v = findViewById(R.id.btnAccount);
        if (v != null) v.setText(loggedIn ? "账号已登录 · 管理" : "登录 / 注册账号");
        TextView quick = findViewById(R.id.btnAccountQuick);
        if (quick != null) quick.setText(loggedIn ? "账号已登录 · 管理" : "登录 / 注册账号");
        TextView recharge = findViewById(R.id.btnRecharge);
        if (recharge != null) recharge.setText(loggedIn ? "充值" : "登录后充值");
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
            // 金币已在身份统计行单独展示；钱包标题只保留主钻石余额，避免小屏换行截断。
            boolean loggedIn = Net.get().myAccountToken != null && !Net.get().myAccountToken.isEmpty();
            if (diamond != null) diamond.setText((loggedIn ? "我的账户：💎 " : "游客余额：💎 ") + pm.diamonds());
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

    /** 从大厅直达房间内功能：先建房，进房后由 RoomActivity 自动打开对应页 */
    private void openRoomThen(String overlay, String roomName) {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        pendingOverlay = overlay;
        createGameRoom(roomName, "chat");
        toast("已建房，正在进入…");
    }

    private void openRoomThenGame(String game, String roomName) {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        pendingOverlay = "arcade";
        pendingArcadeGame = game;
        createGameRoom(roomName, "chat");
        toast("已建房，正在进入「" + roomName + "」…");
    }

    private boolean createGameRoom(String name, String kind) {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return false; }
        try {
            JSONObject o = new JSONObject();
            o.put("t", "room_create");
            o.put("name", name);
            o.put("kind", kind);
            return Net.get().send(o);
        } catch (Exception ignored) { return false; }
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
        roomConnectionWarningShown = false;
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
            if (Net.get().myAccountToken != null && !Net.get().myAccountToken.isEmpty())
                o.put("accountToken", Net.get().myAccountToken);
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
                    if (fx != null) {
                        final String broadcastRoomId = m.optString("roomId", "");
                        final String broadcastText = m.optString("text", "全服飘屏：送出大额礼物");
                        fx.showBarrage(broadcastText, broadcastRoomId.isEmpty() ? null : () -> joinRoom(broadcastRoomId));
                    }
                    break;
                case "rocket_broadcast": {
                    if (fx != null) {
                        final String rocketRoomId = m.optString("roomId", "");
                        final String rocketText = m.optString("text", "🚀 房间红包正在掉落");
                        fx.showBarrage(rocketText, rocketRoomId.isEmpty() ? null : () -> joinRoom(rocketRoomId));
                    }
                    break;
                }
                case "promotion_home":
                    if (!"room_quicklinks".equals(m.optString("placement"))) {
                        renderPromotionHome(m.optJSONArray("promotions"));
                    }
                    break;
                case "promotion_event_ok":
                    // 曝光/点击由服务端按用户和自然日去重，客户端不自行累计。
                    break;
                case "rtc_config": {
                    // 语音中继配置：有 TURN 就注入，弱网/对称 NAT 也能连通
                    VoiceManager.configureTurn(m.optString("turnUrl", ""),
                            m.optString("turnUser", ""), m.optString("turnCred", ""));
                    break;
                }
                case "user_lookup_ok": {
                    JSONObject found = m.optJSONObject("user");
                    if (found != null) {
                        openUserProfile(found);
                        toast("已找到开麦号 " + found.optString("publicId", ""));
                    }
                    break;
                }
                case "user_lookup_error":
                    toast(m.optString("msg", "没有找到这个开麦号"));
                    break;
                case "hello_ok": {
                    Net.get().myId = m.optString("id", null);
                    myPublicId = m.optString("publicId", myPublicId);
                    Net.get().myPublicId = myPublicId;
                    myAvatar = m.optString("avatar", myAvatar);
                    Net.get().myAvatar = myAvatar;
                    myName = m.optString("name", myName);
                    // 同步给 Net：随机昵称用户没进过设置页也能在断线重连时带回正确昵称/uid
                    Net.get().pendingHello = myName;
                    myUid = Net.get().myId;
                    // 服务端只在首次签发/卸载恢复时回传长期 token；正常重连回空串，
                    // 不能用空串覆盖本地凭证，否则下一次重连会退化成临时访客。
                    String returnedToken = m.optString("token", "");
                    if (!returnedToken.isEmpty()) myToken = returnedToken;
                    Net.get().myToken = myToken;
                    if (!m.isNull("deviceToken")) {
                        myDeviceToken = m.optString("deviceToken", "");
                        Net.get().myDeviceToken = myDeviceToken;
                    }
                    getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                            .putString("uid", Net.get().myId)
                            .putString("publicId", myPublicId == null ? "" : myPublicId)
                            .putString("token", myToken)
                            .putString("deviceToken", myDeviceToken == null ? "" : myDeviceToken)
                            .putString("name", myName)
                            .putString("avatar", myAvatar).apply();
                    JSONObject serverProfile = m.optJSONObject("profile");
                    persistProfileState(serverProfile);
                    setTextIfExists(R.id.meName, myName);
                    setTextIfExists(R.id.homeName, myName);
                    renderMyPublicId("");
                    parseRooms(m.optJSONArray("rooms"));
                    refreshAllAvatars();
                    send("user_list", null);
                    send("moment_list", null);
                    send("relationship_hub", null);
                    PlatformManager.get().refresh(); // 拉取平台身份资产（等级/钱包/签到/称号）
                    if (serverProfile != null && !serverProfile.optBoolean("profileComplete", false)
                            && !profileOpening) openProfileSetup(serverProfile, false);
                    send("promotion_home", null);
                    break;
                }
                case "account_ok": {
                    String accountToken = m.optString("accountToken", "");
                    if (!accountToken.isEmpty()) {
                        Net.get().myAccountToken = accountToken;
                        myUid = m.optString("uid", myUid);
                        myPublicId = m.optString("publicId", myPublicId);
                        Net.get().myPublicId = myPublicId;
                        myName = m.optString("name", myName);
                        Net.get().myId = myUid;
                        Net.get().pendingHello = myName;
                        SecurePrefs.putAccountToken(this, accountToken);
                        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                                .putString("uid", myUid)
                                .putString("publicId", myPublicId == null ? "" : myPublicId)
                                .putString("name", myName).apply();
                    }
                    setTextIfExists(R.id.meName, myName);
                    setTextIfExists(R.id.homeName, myName);
                    renderMyPublicId("");
                    refreshAccountEntry();
                    PlatformManager.get().refresh();
                    send("promotion_home", null);
                    break;
                }
                case "avatar_ok": {
                    myAvatar = m.optString("avatar", myAvatar);
                    Net.get().myAvatar = myAvatar;
                    pendingAvatar = null;
                    getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                            .putString("avatar", myAvatar).apply();
                    refreshAllAvatars();
                    send("user_list", null);
                    send("moment_list", null);
                    break;
                }
                case "profile": {
                    String pid = m.optString("publicId", m.optString("id"));
                    String pname = m.optString("name");
                    String pavatar = m.optString("avatar");
                    for (JSONObject u : users) {
                        if (pid.equals(u.optString("publicId", u.optString("id")))) {
                            u.put("name", pname);
                            u.put("avatar", pavatar);
                        }
                    }
                    JSONObject conv = convMap.get(pid);
                    if (conv != null) { conv.put("name", pname); conv.put("avatar", pavatar); }
                    for (JSONObject mo : moments) {
                        if (pid.equals(mo.optString("fromPublicId", mo.optString("from")))) {
                            mo.put("avatar", pavatar); mo.put("name", pname);
                        }
                    }
                    if (pid.equals(Net.get().myId)) {
                        myName = pname;
                        myAvatar = pavatar;
                        Net.get().myAvatar = pavatar;
                        Net.get().pendingHello = myName;
                        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                                .putString("name", myName).putString("avatar", myAvatar).apply();
                        setTextIfExists(R.id.meName, myName);
                    }
                    refreshAllAvatars();
                    break;
                }
                case "profile_ok": {
                    JSONObject p = m.optJSONObject("profile");
                    if (p != null) {
                        myName = p.optString("name", myName);
                        myAvatar = p.optString("avatar", myAvatar);
                        Net.get().myAvatar = myAvatar;
                        Net.get().pendingHello = myName;
                        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                                .putString("name", myName)
                                .putString("avatar", myAvatar).apply();
                        setTextIfExists(R.id.meName, myName);
                        setTextIfExists(R.id.homeName, myName);
                        refreshAllAvatars();
                    }
                    persistProfileState(p);
                    if (waitingProfileEditor) {
                        waitingProfileEditor = false;
                        openProfileSetup(p, true);
                    }
                    break;
                }
                case "profile_error":
                    toast(m.optString("msg", "资料更新失败"));
                    break;
                case "support_ticket_ok":
                    toast(m.optString("msg", "客服工单已提交"));
                    break;
                case "appeal_create_ok":
                    toast(m.optString("msg", "申诉已提交，平台会进行复核"));
                    break;
                case "room_list": parseRooms(m.optJSONArray("rooms")); break;
                case "user_list": {
                    users.clear();
                    JSONArray arr = m.optJSONArray("users");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) users.add(arr.getJSONObject(i));
                    setTextIfExists(R.id.homeOnlineStat, String.valueOf(users.size()));
                    String myId = Net.get().myId;
                    for (JSONObject u : users) {
                        if (myPublicId != null && !myPublicId.isEmpty() && myPublicId.equals(u.optString("publicId"))
                                && !u.optString("avatar", "").isEmpty()) {
                            myAvatar = u.optString("avatar");
                            Net.get().myAvatar = myAvatar;
                        }
                        if (myPublicId != null && !myPublicId.isEmpty() && myPublicId.equals(u.optString("publicId"))
                                && !u.optString("name", "").isEmpty()) {
                            myName = u.optString("name");
                            Net.get().pendingHello = myName;
                            getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                                    .putString("name", myName).apply();
                        }
                    }
                    JSONObject stats = m.optJSONObject("stats");
                    int fans = stats == null ? 0 : stats.optInt("followers", 0);
                    renderMyPublicId(" · 粉丝 " + fans);
                    ((TextView) findViewById(R.id.meFansNum)).setText(String.valueOf(fans));
                    ((TextView) findViewById(R.id.meFollowNum)).setText(String.valueOf(
                            stats == null ? 0 : stats.optInt("following", 0)));
                    ((TextView) findViewById(R.id.meFriendNum)).setText(String.valueOf(
                            stats == null ? 0 : stats.optInt("friends", 0)));
                    refreshAllAvatars();
                    refreshOnlineFriends();
                    break;
                }
                case "moment_list": {
                    moments.clear();
                    JSONArray arr = m.optJSONArray("moments");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) moments.add(arr.getJSONObject(i));
                    refreshMoments();
                    break;
                }
                case "relationship_hub": {
                    relationshipHub = m;
                    JSONObject counts = m.optJSONObject("counts");
                    if (counts != null) {
                        setTextIfExists(R.id.msgRelationFollowing, "关注\n" + counts.optInt("following", 0));
                        setTextIfExists(R.id.msgRelationFollowers, "粉丝\n" + counts.optInt("followers", 0));
                        setTextIfExists(R.id.msgRelationFriends, "好友\n" + counts.optInt("friends", 0));
                        setTextIfExists(R.id.msgRelationBlocked, "黑名单\n" + counts.optInt("blocked", 0));
                    }
                    break;
                }
                case "follow": {
                    // 关注事件落到消息列表；AI 陪伴不会自动产生关注事件
                    String fid = m.optString("fromPublicId", m.optString("from"));
                    String fname = m.optString("fromName", "玩家");
                    JSONObject c = convMap.get(fid);
                    if (c == null) {
                        c = new JSONObject();
                        c.put("id", fid);
                        c.put("publicId", fid);
                        c.put("name", fname);
                        c.put("avatar", m.optString("fromAvatar", ""));
                        convMap.put(fid, c);
                    }
                    c.put("last", "关注了你");
                    c.put("time", m.optLong("at", System.currentTimeMillis()));
                    refreshConversations();
                    bumpUnread();
                    send("relationship_hub", null);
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
                    send("relationship_hub", null);
                    // 不回拉 user_list：follow 消息本身已含 fromAvatar，
                    // 头像由 Net 全局登记，避免 follow↔user_list 反馈环。
                    break;
                }
                case "unfollow": {
                    JSONObject c = convMap.get(m.optString("fromPublicId", m.optString("from")));
                    if (c != null) c.put("last", "取消关注了你");
                    refreshConversations();
                    break;
                }
                case "dm":
                case "dm_sent": {
                    // dm_sent 是服务端给发送方的回执：会话对象是「对方」(to)，不是自己(from)。
                    // 旧版把回执当普通 dm，用 from 建会话，于是「我发给别人」变成了「我和自己聊天」。
                    boolean sent = "dm_sent".equals(m.optString("t"));
                    String id = sent
                            ? m.optString("peerPublicId", m.optString("toPublicId", m.optString("to")))
                            : m.optString("fromPublicId", m.optString("from"));
                    if (id == null || id.isEmpty()) break;
                    String peerName = sent ? m.optString("peerName", "玩家") : m.optString("fromName", "玩家");
                    String peerAvatar = sent ? m.optString("peerAvatar", "") : m.optString("fromAvatar", "");
                    JSONObject c = convMap.get(id);
                    if (c == null) {
                        c = new JSONObject();
                        c.put("id", id);
                        c.put("publicId", id);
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
                    if (roomPicker != null) {
                        roomPicker.dismiss();
                        roomPicker = null;
                    }
                    JSONObject room = m.optJSONObject("room");
                    String kind = room == null ? "" : room.optString("kind", "");
                    String name = room == null ? "" : room.optString("name", "");
                    // 狼人杀房间只有一个入口：直接进圆桌页。
                    // 旧流程会先进 RoomActivity 九宫格语音房，再手动跳狼人杀，
                    // 用户看到两套完全不同的界面，返回键也会掉回旧页面。
                    boolean wolfRoom = "ww".equals(kind) || name.contains("狼人杀");
                    // 方块房直达准备页，不先进九宫格语音房过渡
                    boolean tetrisRoom = "tr".equals(kind) || name.contains("俄罗斯方块");
                    Class<?> target = wolfRoom ? WerewolfActivity.class
                            : (tetrisRoom ? TetrisLobbyActivity.class : RoomActivity.class);
                    Intent it = new Intent(this, target);
                    it.putExtra("room", m.toString());
                    if (target == RoomActivity.class) it.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
                    it.putExtra("overlay", pendingOverlay == null ? "" : pendingOverlay);
                    if (pendingArcadeGame != null) it.putExtra("arcadeGame", pendingArcadeGame);
                    pendingOverlay = null;
                    pendingArcadeGame = null;
                    startActivity(it);
                    break;
                }
                case "played_together": {
                    playedTogether.clear();
                    JSONArray arr = m.optJSONArray("items");
                    if (arr != null) for (int i = 0; i < arr.length(); i++) {
                        JSONObject item = arr.optJSONObject(i);
                        if (item != null) playedTogether.add(item);
                    }
                    refreshPlayedTogether();
                    break;
                }
                case "notifications": {
                    renderNotifications(m.optJSONArray("items"), m.optInt("unread", 0), openNotificationsOnReply);
                    openNotificationsOnReply = false;
                    break;
                }
                case "notifications_ok": {
                    renderNotifications(notificationItems, m.optInt("unread", 0), false);
                    break;
                }
                case "report_ok": if (resumed) toast(m.optString("msg", "举报已提交")); break;
                case "err": if (resumed) toast(m.optString("msg")); break;
                default: break;
            }
        } catch (Exception ignored) { }
    }

    private void setRoomKind(String kind) {
        roomQuery = "";
        EditText search = findViewById(R.id.roomSearch);
        if (search != null && search.length() > 0) search.setText("");
        roomKind = kind == null || kind.isEmpty() ? "all" : kind;
        updateRoomCategorySelection();
        applyRoomFilter();
    }

    private void openHomeRoomCategory(String kind) {
        setRoomKind(kind);
        showRoomsDirectory();
    }

    private boolean isGameRoomKind(String kind) {
        return "game".equals(kind) || "ww".equals(kind) || "tr".equals(kind)
                || "arcade".equals(kind) || "drawguess".equals(kind)
                || "memory".equals(kind) || "snake".equals(kind);
    }

    private boolean matchesRoomKind(String actualKind) {
        if ("all".equals(roomKind)) return true;
        if ("game".equals(roomKind)) return isGameRoomKind(actualKind);
        if ("music".equals(roomKind) || "party".equals(roomKind)) {
            return "music".equals(actualKind) || "party".equals(actualKind);
        }
        return roomKind.equals(actualKind);
    }

    private void updateRoomCategorySelection() {
        int[] ids = {R.id.catHot, R.id.catFriend, R.id.catCompanion, R.id.catGame, R.id.catMusic};
        String[] filters = {"all", "dating", "companion", "game", "music"};
        for (int i = 0; i < ids.length; i++) {
            TextView chip = findViewById(ids[i]);
            if (chip == null) continue;
            boolean selected = roomKind.equals(filters[i])
                    || ("game".equals(filters[i]) && isGameRoomKind(roomKind))
                    || ("music".equals(filters[i]) && ("music".equals(roomKind) || "party".equals(roomKind)));
            chip.setBackgroundResource(selected ? R.drawable.bg_cat_on : R.drawable.bg_cat_off);
            chip.setTextColor(getResources().getColor(selected ? R.color.bg_page : R.color.txt2));
        }
    }

    private void applyRoomFilter() {
        rooms.clear();
        String q = roomQuery.trim().toLowerCase();
        for (JSONObject r : allRooms) {
            String kind = r.optString("kind", "chat");
            if (!matchesRoomKind(kind)) continue;
            if (!q.isEmpty()) {
                String hay = (r.optString("id", "") + " " + r.optString("name", "")
                        + " " + r.optString("host", "")).toLowerCase();
                if (!hay.contains(q)) continue;
            }
            rooms.add(r);
        }
        roomAdapter.notifyDataSetChanged();
        View empty = findViewById(R.id.roomEmpty);
        boolean noRooms = rooms.isEmpty();
        if (empty != null) empty.setVisibility(noRooms ? View.VISIBLE : View.GONE);
        View createTop = findViewById(R.id.btnReserve);
        if (createTop != null) createTop.setVisibility(View.VISIBLE);
        TextView emptyTitle = findViewById(R.id.roomEmptyTitle);
        TextView emptySubtitle = findViewById(R.id.roomEmptySubtitle);
        TextView emptyAction = findViewById(R.id.btnEmptyCreate);
        boolean searching = !roomQuery.trim().isEmpty();
        if (emptyTitle != null) emptyTitle.setText(!roomSnapshotAvailable ? "房间列表不可用"
                : searching ? "没有找到相关房间"
                : "all".equals(roomKind) ? "现在还没有开放房间" : "这个分类暂无房间");
        if (emptySubtitle != null) emptySubtitle.setText(!roomSnapshotAvailable ? "连接恢复后自动刷新"
                : searching ? "试试房号、房主昵称或开麦号"
                : "all".equals(roomKind) ? "开一间，邀请朋友来开麦" : "切换分类看看，或创建一间");
        if (emptyAction != null) {
            emptyAction.setText(!roomSnapshotAvailable ? (searching ? "清除搜索" : "等待连接")
                    : searching ? "清除搜索" : "创建房间");
            emptyAction.setEnabled(roomSnapshotAvailable || searching);
            // 搜索无结果时提供“清除搜索”；普通空态由顶部常驻的“创建房间”承接，避免重复 CTA。
            emptyAction.setVisibility(searching ? View.VISIBLE : View.GONE);
        }
        refreshHomeParties();
        int playing = 0;
        for (JSONObject r : allRooms) if (!r.optString("playing", "").isEmpty()) playing++;
        setTextIfExists(R.id.homeRoomsStat, (roomSnapshotAvailable ? String.valueOf(allRooms.size()) : "—"));
        setTextIfExists(R.id.homeGamesStat, (roomSnapshotAvailable ? String.valueOf(playing) : "—"));
    }

    private void parseRooms(JSONArray arr) {
        if (arr == null) return;
        roomSnapshotAvailable = true;
        roomConnectionWarningShown = false;
        allRooms.clear();
        for (int i = 0; i < arr.length(); i++) {
            try { allRooms.add(arr.getJSONObject(i)); } catch (Exception ignored) { }
        }
        applyRoomFilter();
    }

    private void invalidateRoomSnapshot() {
        roomSnapshotAvailable = false;
        allRooms.clear();
        applyRoomFilter();
    }
    private void showConnectionWarning(String message) {
        if (resumed && !roomConnectionWarningShown) {
            toast(message);
            roomConnectionWarningShown = true;
        }
    }
    @Override public void onSessionEnded(String reason) { invalidateRoomSnapshot(); }
    @Override public void onClosed(String reason) {
        invalidateRoomSnapshot();
        showConnectionWarning("连接已断开");
    }
    @Override public void onError(String reason) {
        invalidateRoomSnapshot();
        showConnectionWarning("连接失败，正在重试");
    }

    // ---------------------------------------------------------------- 弹窗
    private void showCreateRoomDialog() { showCreateRoomDialog("chat"); }

    /** 创建入口先选房型，避免把所有新房间都变成没有主题的“凑数房”。 */
    private void showCreateRoomPicker() {
        final String[] labels = {"交友房  ·  8 人语音互动", "聊天房  ·  随时进来聊几句",
                "陪伴房  ·  两个人安静开麦", "派对房  ·  多人互动更热闹",
                "狼人杀  ·  6～12 人推理", "方块对战  ·  1v1 / 2v2"};
        final String[] kinds = {"dating", "chat", "companion", "party", "ww", "game"};
        roomPicker = new AlertDialog.Builder(this).setTitle("选择房型").setItems(labels, (d, which) -> {
            String kind = kinds[which];
            String name = myName + ("companion".equals(kind) ? "的陪伴房"
                    : "dating".equals(kind) ? "的交友房" : "chat".equals(kind) ? "的聊天房"
                    : "party".equals(kind) ? "的派对房"
                    : "ww".equals(kind) ? "的狼人杀房" : "的方块对战房");
            // 必须等 Dialog 真正收到 onDismiss 后再发起创建请求。
            // 仅调用 dismiss 后立刻发请求，服务端回包可能先于窗口移除，
            // 新 RoomActivity 就会被旧的“选择房型”窗口盖住。
            if (roomPicker != null && roomPicker.isShowing()) {
                roomPicker.setOnDismissListener(ignored -> {
                    roomPicker = null;
                    if (createGameRoom(name, kind)) toast("已创建：" + name);
                });
                roomPicker.dismiss();
            } else if (createGameRoom(name, kind)) {
                toast("已创建：" + name);
            }
        }).setNegativeButton("取消", null).create();
        roomPicker.show();
    }

    /** 触屏一步到位：点「创建派对」直接开房，不弹输入框 */
    private void showCreateRoomDialog(String kind) {
        String suffix;
        switch (kind == null ? "" : kind) {
            case "dating": suffix = "的交友房"; break;
            case "companion": suffix = "的陪伴房"; break;
            case "chat": suffix = "的聊天房"; break;
            case "music": suffix = "的音乐房"; break;
            case "party": suffix = "的派对房"; break;
            case "ww": suffix = "的狼人杀房"; break;
            case "tr": suffix = "的方块对战房"; break;
            case "game": suffix = "的对战局"; break;
            default: suffix = "的语音房"; break;
        }
        String name = myName + suffix;
        if (createGameRoom(name, kind)) toast("已创建：" + name);
    }

    // ---------------------------------------------------------------- 头像
    private void pickAvatar() {
        Intent it = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        it.addCategory(Intent.CATEGORY_OPENABLE);
        it.setType("image/*");
        startActivityForResult(it, REQ_PICK_AVATAR);
    }

    private void openProfileEditor() {
        if (!Net.get().isOpen()) {
            toast("服务器未连接，暂时无法读取资料");
            return;
        }
        waitingProfileEditor = true;
        send("profile_get", null);
    }

    private void openProfileSetup(JSONObject profile, boolean edit) {
        profileOpening = true;
        Intent it = new Intent(this, ProfileSetupActivity.class);
        it.putExtra("edit", edit);
        if (profile != null) {
            it.putExtra("name", profile.optString("name", myName));
            it.putExtra("avatar", profile.optString("avatar", myAvatar));
            it.putExtra("gender", profile.optString("gender", ""));
            it.putExtra("birthDateSet", profile.optBoolean("birthDateSet", false));
            it.putExtra("bio", profile.optString("bio", ""));
            it.putExtra("tags", profile.optJSONArray("tags") == null ? "[]" : profile.optJSONArray("tags").toString());
            it.putExtra("profileStyle", profile.optString("profileStyle", "aurora"));
        } else {
            SharedPreferences sp = getSharedPreferences("kaimaila", MODE_PRIVATE);
            it.putExtra("name", myName);
            it.putExtra("avatar", myAvatar);
            it.putExtra("gender", sp.getString("gender", ""));
            it.putExtra("birthDateSet", sp.getBoolean("profileComplete", false));
            it.putExtra("bio", sp.getString("bio", ""));
            it.putExtra("tags", sp.getString("tags", "[]"));
            it.putExtra("profileStyle", sp.getString("profileStyle", "aurora"));
        }
        startActivityForResult(it, REQ_PROFILE);
    }

    private void persistProfileState(JSONObject profile) {
        if (profile == null) return;
        boolean youth = profile.optBoolean("youthMode", false);
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                .putString("gender", profile.optString("gender", ""))
                .remove("birthDate")
                .putString("bio", profile.optString("bio", ""))
                .putString("tags", profile.optJSONArray("tags") == null ? "[]" : profile.optJSONArray("tags").toString())
                .putString("profileStyle", profile.optString("profileStyle", "aurora"))
                .putBoolean("profileComplete", profile.optBoolean("profileComplete", false))
                .putBoolean("isAdult", profile.optBoolean("isAdult", false))
                .putBoolean("youthMode", profile.optBoolean("youthMode", false))
                .apply();
        boolean complete = profile.optBoolean("profileComplete", false);
        setTextIfExists(R.id.meSignature, !complete ? "还差一步 · 完成资料后开始玩"
                : youth ? "青少年模式 · 已按年龄分层保护"
                : profile.optBoolean("isAdult", false) ? "已成年 · 去房间认识新朋友" : "资料已完成 · 去房间认识新朋友");
    }

    /** 任务中心跳转落地：按 tab 直达对应页 */
    private void applyJumpTab(Intent intent) {
        if (intent == null) return;
        String jumpTab = intent.getStringExtra("tab");
        if ("msgs".equals(jumpTab)) findViewById(R.id.navMsgs).performClick();
        else if ("square".equals(jumpTab)) findViewById(R.id.navSquare).performClick();
        else if ("rooms".equals(jumpTab)) showRoomsDirectory();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // 成长中心用 CLEAR_TOP 复用本 Activity，onCreate 不会重跑；
        // 不在这里处理，"去私聊/去进房/去点赞"就永远停在"我的"页。
        applyJumpTab(intent);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_ACCOUNT && res == RESULT_OK) {
            SharedPreferences sp = getSharedPreferences("kaimaila", MODE_PRIVATE);
            Net.get().myAccountToken = SecurePrefs.getAccountToken(this);
            if (Net.get().myAccountToken == null || Net.get().myAccountToken.isEmpty()) {
                // 服务端确认注销后切换到全新的游客身份，不能继续携带旧账号 uid/token 重连。
                myUid = "u" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
                myPublicId = null;
                myToken = null;
                myDeviceToken = null;
                Net.get().myId = myUid;
                Net.get().myPublicId = null;
                Net.get().myToken = null;
                Net.get().myDeviceToken = null;
                sp.edit().putString("uid", myUid).remove("publicId")
                        .remove("token").remove("deviceToken").apply();
            } else {
                myUid = sp.getString("uid", myUid);
                myPublicId = sp.getString("publicId", myPublicId);
            }
            Net.get().myPublicId = myPublicId;
            myName = sp.getString("name", myName);
            refreshAccountEntry();
            setTextIfExists(R.id.meName, myName);
            setTextIfExists(R.id.homeName, myName);
            renderMyPublicId("");
            send("user_list", null);
        }
        if (req == REQ_PROFILE) {
            profileOpening = false;
            if (res == RESULT_OK) {
                SharedPreferences sp = getSharedPreferences("kaimaila", MODE_PRIVATE);
                myName = sp.getString("name", myName);
                myAvatar = sp.getString("avatar", myAvatar);
                Net.get().myAvatar = myAvatar;
                Net.get().pendingHello = myName;
                refreshAllAvatars();
                toast(sp.getBoolean("youthMode", false) ? "资料已保存 · 已进入青少年模式" : "资料已保存");
            }
        }
        if (req != REQ_PICK_AVATAR || res != RESULT_OK || data == null || data.getData() == null) return;
        String encoded = encodeAvatar(data.getData());
        if (encoded == null) { toast("图片处理失败，请换一张试试"); return; }
        pendingAvatar = encoded;
        if (!Net.get().isOpen()) { toast("服务器未连接，头像暂未提交"); return; }
        JSONObject avatarRequest = put(new JSONObject(), "avatar", encoded);
        try { avatarRequest.put("clientOrderId", java.util.UUID.randomUUID().toString()); } catch (Exception ignored) {}
        send("avatar_set", avatarRequest);
        toast("正在由服务端校验头像…");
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
            updateThemeButtons();
            ((EditText) findViewById(R.id.dlgName)).setText(myName);
            ((EditText) findViewById(R.id.dlgServer)).setText(serverUrl);
        }
    }

    /** 客服入口：轻量表单只负责采集意图，工单编号、状态和处理权限全部在服务端。 */
    private void showSupportDialog() {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (18 * getResources().getDisplayMetrics().density + 0.5f);
        box.setPadding(pad, 0, pad, 0);
        Spinner category = new Spinner(this);
        String[] labels = {"账号与登录", "充值与资产", "房间与语音", "内容举报", "游戏问题", "隐私与安全", "其他"};
        String[] values = {"account", "payment", "room", "content", "game", "privacy", "other"};
        category.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, labels));
        EditText subject = new EditText(this);
        subject.setHint("问题标题");
        subject.setSingleLine(true);
        EditText detail = new EditText(this);
        detail.setHint("请描述遇到的问题，不要填写密码或验证码");
        detail.setMinLines(4);
        detail.setGravity(Gravity.TOP);
        box.addView(category, new LinearLayout.LayoutParams(-1, -2));
        box.addView(subject, new LinearLayout.LayoutParams(-1, -2));
        box.addView(detail, new LinearLayout.LayoutParams(-1, -2));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("联系客服")
                .setView(box)
                .setNegativeButton("取消", null)
                .setNeutralButton("申诉复核", (d, which) -> showAppealDialog())
                .setPositiveButton("提交", null)
                .create();
        dialog.setOnShowListener(x -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String title = subject.getText().toString().trim();
            String body = detail.getText().toString().trim();
            if (title.isEmpty() || body.isEmpty()) { toast("请填写标题和问题描述"); return; }
            try {
                JSONObject o = new JSONObject();
                o.put("t", "support_ticket_create");
                o.put("category", values[Math.max(0, category.getSelectedItemPosition())]);
                o.put("subject", title);
                o.put("description", body);
                o.put("requestId", "support_" + java.util.UUID.randomUUID().toString().replace("-", ""));
                if (Net.get().send(o)) { dialog.dismiss(); toast("正在提交工单…"); }
                else toast("服务器未连接");
            } catch (Exception ignored) { toast("提交失败，请稍后再试"); }
        }));
        dialog.show();
    }

    /** 用户申诉入口：只提交受控目标 ID 和说明，服务端要求已登录并负责复核状态。 */
    private void showAppealDialog() {
        if (!Net.get().isOpen()) { toast("请先连接服务器"); return; }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (18 * getResources().getDisplayMetrics().density + 0.5f);
        box.setPadding(pad, 0, pad, 0);
        Spinner targetType = new Spinner(this);
        String[] labels = {"举报记录", "内容处理", "房间处置", "账号处置", "客服工单"};
        String[] values = {"report", "content", "room", "account", "ticket"};
        targetType.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, labels));
        EditText targetId = new EditText(this);
        targetId.setHint("目标编号，例如 reportId / 工单号");
        targetId.setSingleLine(true);
        EditText reason = new EditText(this);
        reason.setHint("请说明申诉理由，不要填写密码、验证码或支付凭证");
        reason.setMinLines(4);
        reason.setGravity(Gravity.TOP);
        box.addView(targetType, new LinearLayout.LayoutParams(-1, -2));
        box.addView(targetId, new LinearLayout.LayoutParams(-1, -2));
        box.addView(reason, new LinearLayout.LayoutParams(-1, -2));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("申请复核")
                .setView(box)
                .setNegativeButton("取消", null)
                .setPositiveButton("提交申诉", null)
                .create();
        dialog.setOnShowListener(x -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String id = targetId.getText().toString().trim();
            String body = reason.getText().toString().trim();
            if (id.isEmpty() || body.length() < 4) { toast("请填写目标编号和申诉理由"); return; }
            try {
                JSONObject o = new JSONObject();
                o.put("t", "appeal_create");
                o.put("targetType", values[Math.max(0, targetType.getSelectedItemPosition())]);
                o.put("targetId", id);
                o.put("reason", body);
                o.put("requestId", "appeal_" + UUID.randomUUID().toString().replace("-", ""));
                if (Net.get().send(o)) { dialog.dismiss(); toast("正在提交申诉…"); }
                else toast("服务器未连接");
            } catch (Exception ignored) { toast("提交失败，请稍后再试"); }
        }));
        dialog.show();
    }

    /** 配色切换：只重绘当前页，不重建 Activity，语音/连接不受影响 */
    private void switchTheme(boolean day) {
        ThemeApplier.setLightMode(day, this);
        updateThemeButtons();
        toast(day ? "已切换到白天配色" : "已切换到夜间配色");
    }

    private void updateThemeButtons() {
        TextView night = findViewById(R.id.btnThemeNight);
        TextView day = findViewById(R.id.btnThemeDay);
        if (night == null || day == null) return;
        night.setTag("theme_skip");
        day.setTag("theme_skip");
        boolean light = ThemeApplier.isLight();
        night.setBackgroundResource(light ? R.drawable.bg_cat_off : R.drawable.bg_cat_on);
        day.setBackgroundResource(light ? R.drawable.bg_cat_on : R.drawable.bg_cat_off);
        night.setTextColor(light ? 0xFF8A92B2 : 0xFF04231A);
        day.setTextColor(light ? 0xFF04231A : 0xFF8A92B2);
    }

    private void saveSettings() {
        String name = ((EditText) findViewById(R.id.dlgName)).getText().toString().trim();
        String url = ((EditText) findViewById(R.id.dlgServer)).getText().toString().trim();
        String oldServer = serverUrl;
        String nextName = name.isEmpty() ? "客人" : name;
        boolean nameChanged = !myName.equals(nextName);
        serverUrl = url;
        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                .putString("server", serverUrl).apply();
        // 昵称走专用协议即时广播，不再为了改个名字就断线丢房间
        if (nameChanged && Net.get().isOpen()) {
            JSONObject nameRequest = put(new JSONObject(), "name", nextName);
            try { nameRequest.put("clientOrderId", java.util.UUID.randomUUID().toString()); } catch (Exception ignored) {}
            send("profile_set", nameRequest);
        }
        findViewById(R.id.settingsPanel).setVisibility(View.GONE);
        // 只有服务器地址真的变了才需要重连
        if (oldServer != null && !oldServer.equals(serverUrl)) doConnect();
        else if (nameChanged) toast(Net.get().isOpen() ? "正在由服务端校验昵称…" : "服务器未连接，昵称暂未提交");
        else toast("设置已保存");
    }

    /** 在线用户选择只打开私聊页；实际发送仍由用户主动确认。 */
    private void showUserPicker() {
        ArrayList<JSONObject> candidates = new ArrayList<>();
        for (JSONObject user : users) {
            String publicId = user.optString("publicId", "").trim();
            if (publicId.isEmpty() || publicId.equals(myPublicId)) continue;
            candidates.add(user);
        }
        if (candidates.isEmpty()) {
            showRoomsDirectory();
            toast("当前没有其他在线用户，已打开房间目录");
            return;
        }
        String[] labels = new String[candidates.size()];
        for (int i = 0; i < candidates.size(); i++) {
            JSONObject user = candidates.get(i);
            String name = user.optString("name", "玩家").trim();
            String publicId = user.optString("publicId", "");
            labels[i] = name + "  ·  开麦号 " + publicId;
        }
        new AlertDialog.Builder(this).setTitle("发起私信")
                .setItems(labels, (dialog, which) -> {
                    if (which >= 0 && which < candidates.size()) openChat(candidates.get(which));
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 顶部搜索：切到房间页并真正聚焦搜索框（延迟到切页渲染完成后） */
    private void showSearchDialog() {
        showRoomsDirectory();
        EditText edt = findViewById(R.id.roomSearch);
        if (edt == null) return;
        edt.post(() -> {
            edt.requestFocus();
            android.view.inputmethod.InputMethodManager imm =
                    (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(edt, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
        });
    }

    private void doSearch(String q) {
        if (q.isEmpty()) return;
        if (q.matches("\\d{1,12}")) {
            boolean found = false;
            if (q.length() == 6) {
                for (JSONObject r : allRooms) if (q.equals(r.optString("id"))) { found = true; break; }
            }
            if (found) {
                joinRoom(q);
            } else {
                JSONObject lookup = new JSONObject();
                try { lookup.put("t", "user_lookup"); lookup.put("publicId", q); } catch (Exception ignored) { }
                if (!Net.get().send(lookup)) toast("请先连接服务器");
            }
            return;
        }
        for (JSONObject u : users) {
            if (q.equalsIgnoreCase(u.optString("name"))
                    && !u.optString("publicId").equals(myPublicId)) { openUserProfile(u); return; }
        }
        roomQuery = q;
        roomKind = "all";
        updateRoomCategorySelection();
        applyRoomFilter();
        showRoomsDirectory();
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
        if (!text.isEmpty()) {
            JSONObject request = put(new JSONObject(), "text", text);
            put(request, "requestId", "moment_post_" + UUID.randomUUID().toString().replace("-", ""));
            send("moment_post", request);
        }
        if (edt != null) edt.setText("");
        findViewById(R.id.postBar).setVisibility(View.GONE);
    }

    private void showMomentReport(String momentId) {
        final String[] reasons = {"色情低俗", "政治敏感", "骚扰辱骂", "诈骗引流", "未成年人风险", "其他"};
        new AlertDialog.Builder(this)
                .setTitle("举报动态")
                .setItems(reasons, (dialog, which) -> {
                    try {
                        JSONObject o = new JSONObject();
                        o.put("t", "moment_report");
                        o.put("id", momentId);
                        o.put("reason", reasons[which]);
                        o.put("requestId", "moment_report_" + java.util.UUID.randomUUID().toString().replace("-", ""));
                        Net.get().send(o);
                    } catch (Exception ignored) { }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private JSONObject put(JSONObject o, String k, String v) {
        try { o.put(k, v); } catch (Exception ignored) { }
        return o;
    }

    /**
     * 首页推广位只消费服务端安全投影：不执行 HTML/脚本，不打开任意 URL，
     * 动作只能落到房间目录、成长中心或指定房间。
     */
    private void renderPromotionHome(JSONArray rows) {
        View banner = findViewById(R.id.homePromoBanner);
        if (banner == null) return;
        if (rows == null || rows.length() == 0) {
            banner.setVisibility(View.GONE);
            return;
        }
        JSONObject p = rows.optJSONObject(0);
        if (p == null) { banner.setVisibility(View.GONE); return; }
        TextView title = findViewById(R.id.homePromoTitle);
        TextView subtitle = findViewById(R.id.homePromoSubtitle);
        TextView action = findViewById(R.id.homePromoAction);
        if (title != null) title.setText(p.optString("title", "开麦啦精选"));
        if (subtitle != null) subtitle.setText(p.optString("subtitle", "现在去看看"));
        String actionType = p.optString("actionType", "rooms");
        if (action != null) action.setText("room".equals(actionType) ? "去看看"
                : ("growth".equals(actionType) ? "去领取" : "去逛逛"));
        banner.setVisibility(View.VISIBLE);
        try {
            JSONObject impression = new JSONObject();
            impression.put("promotionId", p.optString("id", ""));
            impression.put("event", "impression");
            impression.put("placement", "home_banner");
            impression.put("version", p.optInt("version", 0));
            send("promotion_event", impression);
        } catch (Exception ignored) { }
        banner.setOnClickListener(v -> {
            try {
                JSONObject click = new JSONObject();
                click.put("promotionId", p.optString("id", ""));
                click.put("event", "click");
                click.put("placement", "home_banner");
                click.put("version", p.optInt("version", 0));
                send("promotion_event", click);
            } catch (Exception ignored) { }
            if ("growth".equals(actionType)) openGrowth();
            else if ("room".equals(actionType) && !p.optString("roomId", "").isEmpty()) joinRoom(p.optString("roomId"));
            else showRoomsDirectory();
        });
    }

    /** 打开成长中心：签到/任务/排行/亲密/等级等真实数据都在这里 */
    private void openGrowth() {
        startActivity(new Intent(this, GrowthActivity.class));
    }

    private void openGrowth(String section) {
        Intent intent = new Intent(this, GrowthActivity.class);
        intent.putExtra(GrowthActivity.EXTRA_SECTION, section);
        startActivity(intent);
    }

    private void openWardrobe() {
        openWardrobe(WardrobeActivity.TAB_INVENTORY);
    }

    private void openWardrobe(String tab) {
        Intent intent = new Intent(this, WardrobeActivity.class);
        intent.putExtra(WardrobeActivity.EXTRA_TAB, tab);
        startActivity(intent);
    }

    private void shareInvite() {
        String text = "我在开麦啦等你，一起语音聊天、开房开黑。";
        if (myPublicId != null && !myPublicId.trim().isEmpty()) {
            text += " 搜索我的开麦号：" + myPublicId.trim();
        }
        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType("text/plain");
        share.putExtra(Intent.EXTRA_TEXT, text);
        try {
            startActivity(Intent.createChooser(share, "邀请朋友来开麦啦"));
        } catch (android.content.ActivityNotFoundException e) {
            toast("当前设备没有可用的分享方式");
        }
    }

    private void openRecharge() {
        if (Net.get().myAccountToken == null || Net.get().myAccountToken.isEmpty()) {
            startActivityForResult(new Intent(this, LoginActivity.class), REQ_ACCOUNT);
            return;
        }
        startActivity(new Intent(this, RechargeActivity.class));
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
        if (label != null) label.setText("消息列表");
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
            if (ha.isEmpty()) ha = Avatar.of(r.optString("hostPublicId", r.optString("hostId", "")));
            Avatar.apply((TextView) v.findViewById(R.id.rcAvatar), r.optString("host", "房"), ha);
            String kind = r.optString("kind", "chat");
            int cover = "companion".equals(kind) ? R.drawable.au_cover_companion
                    : "ww".equals(kind) ? R.drawable.au_cover_wolf
                    : "game".equals(kind) || "tr".equals(kind) || "arcade".equals(kind)
                    ? R.drawable.au_cover_arcade : R.drawable.au_cover_chat;
            ((android.widget.ImageView) v.findViewById(R.id.rcCover)).setImageResource(cover);
            String name = r.optString("name", "房间");
            String label = r.optString("kindLabel", "");
            if (label.isEmpty()) {
                label = "companion".equals(kind) ? "陪伴房" : "dating".equals(kind) ? "交友房"
                        : ("party".equals(kind) || "music".equals(kind)) ? "派对房"
                        : "ww".equals(kind) ? "狼人杀"
                        : ("game".equals(kind) || "tr".equals(kind) || "arcade".equals(kind)) ? "游戏房"
                        : "chat".equals(kind) ? "聊天房" : "房间";
            }
            ((TextView) v.findViewById(R.id.rcName)).setText("[" + label + "] " + name);
            String hostPublicId = r.optString("hostPublicId", "");
            ((TextView) v.findViewById(R.id.rcHost)).setText("房主 " + r.optString("host", "")
                    + (hostPublicId.isEmpty() ? "" : " · 开麦号 " + hostPublicId));
            int limit = r.optInt("seatLimit", 9);
            if ("companion".equals(kind) || "party".equals(kind) || "dating".equals(kind)) {
                ((TextView) v.findViewById(R.id.rcCount))
                        .setText(r.optInt("seatsFilled", 0) + "/" + limit + " 座");
            } else {
                ((TextView) v.findViewById(R.id.rcCount)).setText(r.optInt("count", 0) + " 人");
            }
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
            String publicId = u.optString("publicId", "");
            ((TextView) v.findViewById(R.id.pInfo)).setText(bot
                    ? u.optString("accountLabel", "AI陪伴") + " · " + u.optString("tag", "陪伴")
                    : (publicId.isEmpty() ? "在线 · 点击查看资料"
                    : "开麦号 " + publicId + " · 在线"));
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
        public void add(JSONObject o) { data.add(o); }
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
        private final MomentCallback callback;
        MomentAdapter(Context c, List<JSONObject> d, MomentCallback cb) {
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
                if (!text.isEmpty()) callback.sendComment(mo.optString("id"), text);
                cinput.setText("");
                cbar.setVisibility(View.GONE);
            });
            v.findViewById(R.id.mLike).setOnClickListener(x -> {
                try {
                    JSONObject o = new JSONObject(); o.put("t", "moment_like"); o.put("id", mo.optString("id"));
                    o.put("requestId", "moment_like_" + UUID.randomUUID().toString().replace("-", ""));
                    Net.get().send(o);
                } catch (Exception ignored) { }
            });
            v.findViewById(R.id.mMore).setOnClickListener(x -> callback.report(mo.optString("id")));
            return v;
        }
    }

    interface MomentCallback {
        void sendComment(String momentId, String text);
        void report(String momentId);
    }
}
