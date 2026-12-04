package com.kaimaila.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.ArrayAdapter;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridView;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 麦位语音房（替代原空白聊天页）。
 * 三大系统在页面层彻底分离：
 *  - 语音：VoiceManager（麦克风/扬声器/音量/质量，狼人私密频道独立）
 *  - 礼物：GiftManager（目录/余额/幂等送礼/特效广播）
 *  - 对话：ChatManager（房间公聊，游戏内发言走各自裁判通道）
 * 游戏入口（狼人杀/俄罗斯方块）作为房间内的可选玩法，不再占据空聊天区。
 */
public class RoomActivity extends AppCompatActivity implements Net.Listener {

    private static final int REQ_MIC = 1;

    private TextView txtTitle, txtRoomNo, txtMembers, txtQuality, txtChat, txtDiamonds;
    private GiftManager.Listener giftListener;
    private EditText edtMsg;
    private ImageButton btnMic;
    private Button btnSpeaker;
    private GridView gridSeats, gridGifts;
    private LinearLayout giftPanel;
    private View tetrisBar;
    private View screenBar;
    private ScrollView dummyScroll;

    private final String[] seatNames = new String[9];
    private final String[] seatIds = new String[9];
    private final String[] seatAvatars = new String[9];
    private final boolean[] seatHost = new boolean[9];
    private final String[] seatMult = new String[9];   // 送礼倍率气泡 1.0/1.1/1.2
    private final boolean[] seatNoble = new boolean[9];
    private final boolean[] seatMic = new boolean[9];
    private final boolean[] seatMuted = new boolean[9];
    private final boolean[] seatSpeaking = new boolean[9];
    private final View[] seatRings = new View[9];
    private int seatedCount = 0;

    private final ArrayList<String> chatLines = new ArrayList<>();
    private ArrayAdapter<String> chatAdapter;
    private int selectedGift = -1;

    private VoiceManager voice;
    private FxOverlay fx;
    private VoiceManager.SpeakingListener speakingCb;
    private final Handler diagHandler = new Handler(Looper.getMainLooper());
    private String qualityLabel = "语音良好";
    private String myId, myName, roomId, roomName;
    private boolean isHost = false, micOn = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_voice_room);

        txtTitle = findViewById(R.id.vrTitle);
        txtRoomNo = findViewById(R.id.vrRoomNo);
        txtMembers = findViewById(R.id.vrMembers);
        txtQuality = findViewById(R.id.vrQuality);
        txtChat = findViewById(R.id.vrChat);
        txtDiamonds = findViewById(R.id.vrDiamonds);
        edtMsg = findViewById(R.id.vrInput);
        btnMic = findViewById(R.id.vrMic);
        btnSpeaker = findViewById(R.id.vrSpeaker);
        gridSeats = findViewById(R.id.vrSeats);
        gridGifts = findViewById(R.id.vrGiftGrid);
        giftPanel = findViewById(R.id.vrGiftPanel);
        tetrisBar = findViewById(R.id.tetrisBar);
        screenBar = findViewById(R.id.screenBar);

        myName = getSharedPreferences("kaimaila", MODE_PRIVATE).getString("name", "");
        myId = Net.get().myId;
        fx = new FxOverlay(this);
        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();

        JSONObject room = null;
        try {
            JSONObject msg = new JSONObject(getIntent().getStringExtra("room"));
            room = msg.optJSONObject("room");
            if (room == null) room = msg;
        } catch (Exception ignored) { }
        roomName = room != null ? room.optString("name") : "语音房";
        roomId = room != null ? room.optString("id") : "";
        txtTitle.setText(roomName);
        txtRoomNo.setText("房间号 " + roomId);
        hostIdOfLast = room != null ? room.optString("hostId", room.optString("host")) : null;
        isHost = myId != null && myId.equals(hostIdOfLast);

        // 座位网格
        gridSeats.setAdapter(new SeatAdapter());
        gridSeats.setOnItemClickListener((p, v, pos, id) -> toggleSeat(pos + 1));

        // 对话区
        chatAdapter = new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, chatLines);

        // 礼物面板
        buildGiftPanel();
        giftListener = new GiftManager.Listener() {
            @Override public void onCatalog(List<GiftManager.Gift> gifts, int diamonds,
                                            int sentGifts, int received) {
                txtDiamonds.setText("💎 余额 " + diamonds);
                ((BaseAdapter) gridGifts.getAdapter()).notifyDataSetChanged();
            }
            @Override public void onGiftResult(boolean ok, String msg, int balance) {
                if (!ok) toast(msg);
            }
            @Override public void onGiftReceived(JSONObject b) {
                String line = "🎁 " + b.optString("fromName") + " → "
                        + (b.optString("toName").isEmpty() ? "全场" : b.optString("toName"))
                        + " " + b.optString("emoji") + " " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                addChat(line);
                // 表现层：礼物到达即全屏渲染，让花钱被房间所有人看见
                String fromName = b.optString("fromName", "玩家");
                String toName = b.optString("toName");
                String sub = fromName + " → " + (toName.isEmpty() ? "全场" : toName)
                        + " 送出 " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                fx.showGift(b.optString("emoji"), b.optString("name"), sub, b.optString("color"));
            }
        };
        GiftManager.get().setListener(giftListener);
        GiftManager.get().requestCatalog();

        // 语音质量 + 本地音量自检：一眼区分「没开麦 / 没检测到声音 / 网络断开」
        voice.setQualityListener((level, peerId) -> runOnUiThread(() -> {
            String[] labels = {"语音断开", "语音较弱", "语音一般", "语音良好"};
            qualityLabel = level >= 0 && level < labels.length ? labels[level] : "语音良好";
        }));
        diagHandler.post(new Runnable() {
            @Override public void run() {
                String mic;
                if (!voice.isMicEnabled()) mic = "🎙未开麦（点底部话筒）";
                else if (!voice.isLevelRunning()) mic = "🎙检测失败";
                else mic = "🎙" + voice.getLastRms() + (voice.isSpeaking() ? " 说话中✓" : " 静音");
                txtQuality.setText(qualityLabel + " · " + mic);
                diagHandler.postDelayed(this, 700);
            }
        });

        // 本地说话检测：我的光圈立即亮/灭，不必等服务器回传
        speakingCb = (on, level, channel) -> {
            if (!"room".equals(channel)) return;
            runOnUiThread(() -> {
                if (myId == null) myId = Net.get().myId; // 身份可能晚于本页到达，实时取一次
                if (myId == null) return;
                for (int i = 0; i < 9; i++) {
                    if (myId.equals(seatIds[i])) {
                        seatSpeaking[i] = on;
                        // 统一走 adapter 渲染：GridView 会复用 View，直接改缓存引用可能点亮错位麦位
                        ((BaseAdapter) gridSeats.getAdapter()).notifyDataSetChanged();
                        android.util.Log.d("VoiceRing", "local speaking=" + on
                                + " level=" + level + " seat=" + (i + 1));
                        break;
                    }
                }
            });
        };
        voice.setSpeakingListener(speakingCb);

        // 麦克风权限
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } else startVoice();

        bindClicks();
        updateMicIcon();
        btnSpeaker.setText(voice.isSpeakerOn() ? "🔊" : "🎧");

        Net.get().addListener(this);
        send("room_seats", null);   // 拉取当前麦位快照
        addChat("欢迎来到「" + roomName + "」：点麦位上麦 → 点底部红色麦克风开麦 → "
                + "说话时头像出现绿色光圈（没有光圈=没检测到声音或还没开麦）。");
    }

    private void bindClicks() {
        findViewById(R.id.vrLeave).setOnClickListener(v -> {
            try { Net.get().send(new JSONObject("{\"t\":\"room_leave\"}")); } catch (Exception ignored) { }
            finish();
        });
        btnMic.setOnClickListener(v -> {
            micOn = !voice.isMicEnabled();
            voice.setMicEnabled(micOn);
            updateMicIcon();
            toast(micOn ? "已开麦 · 说话时你的头像会亮绿色光圈"
                    : "已闭麦 · 光圈熄灭，点底部麦克风重新开麦");
        });
        btnSpeaker.setOnClickListener(v -> {
            boolean on = !voice.isSpeakerOn();
            voice.setSpeakerOn(on);
            btnSpeaker.setText(on ? "🔊" : "🎧");
            toast(on ? "已切换外放" : "已切换听筒/耳机");
        });
        findViewById(R.id.vrSend).setOnClickListener(v -> {
            String text = edtMsg.getText().toString().trim();
            if (text.isEmpty()) return;
            if (ChatManager.get().sendRoom(text)) edtMsg.setText("");
            else toast("发送太快了");
        });
        findViewById(R.id.vrGift).setOnClickListener(v -> {
            giftPanel.setVisibility(giftPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            tetrisBar.setVisibility(View.GONE);
            GiftManager.get().requestWallet();
        });
        // 送礼软引导：一点直接展开礼物面板
        findViewById(R.id.vrNudgeSend).setOnClickListener(v -> {
            giftPanel.setVisibility(View.VISIBLE);
            tetrisBar.setVisibility(View.GONE);
            screenBar.setVisibility(View.GONE);
            GiftManager.get().requestWallet();
        });
        findViewById(R.id.vrSendGift).setOnClickListener(v -> {
            if (selectedGift < 0) { toast("请先选择一个礼物"); return; }
            List<GiftManager.Gift> gs = GiftManager.get().gifts();
            if (selectedGift >= gs.size()) { toast("礼物列表加载中"); return; }
            GiftManager.get().sendGift(gs.get(selectedGift), "", 1);
            giftPanel.setVisibility(View.GONE);
            selectedGift = -1;
        });
        // 光圈自检：不依赖麦克风，直接点亮自己的头像光圈 2 秒
        // 用于一眼区分"渲染坏了"还是"麦克风没检测到声音"
        findViewById(R.id.vrTestRing).setOnClickListener(v -> {
            if (myId == null) myId = Net.get().myId;
            if (myId == null) { toast("还没连上服务器"); return; }
            boolean seated = false;
            for (int i = 0; i < 9; i++) if (myId.equals(seatIds[i])) { seated = true; break; }
            if (!seated) { toast("请先点自己的头像上麦，再测光圈"); return; }
            toast("看你的头像：绿环亮 2 秒＝光圈正常");
            voice.selfTestRing();
        });
        // AI 陪玩：点一下加一个，可连点直到坐满 9 人，不再一次塞满
        findViewById(R.id.vrAiFill).setOnClickListener(v -> {
            if (!isHost) { toast("只有房主能邀请 AI 陪玩"); return; }
            JSONObject o = new JSONObject();
            try { o.put("t", "room_fill_bots"); } catch (Exception ignored) { }
            Net.get().send(o);
            toast("正在邀请 1 位 AI 陪玩上麦…（可继续点添加）");
        });
        // 游戏入口：从房间内进入各自的游戏页
        // 一起看电影：覆盖页接管语音握手与播放同步，进房前先摘掉本页监听
        findViewById(R.id.vrWatch).setOnClickListener(v -> openOverlay(WatchActivity.class));
        // 一起打街机：内置 H5 街机 + 权威比分榜
        findViewById(R.id.vrArcade).setOnClickListener(v -> openOverlay(ArcadeActivity.class));
        // 屏幕共享：展开两个触屏大按钮（共享我的 / 看朋友的）
        findViewById(R.id.vrScreen).setOnClickListener(v -> {
            screenBar.setVisibility(screenBar.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            tetrisBar.setVisibility(View.GONE);
            giftPanel.setVisibility(View.GONE);
        });
        findViewById(R.id.svShareMine).setOnClickListener(v -> openScreenShare(true));
        findViewById(R.id.svWatchOther).setOnClickListener(v -> openScreenShare(false));

        findViewById(R.id.vrWolf).setOnClickListener(v -> {
            // 让位给游戏页：摘掉本页监听，避免 signal/room_member 事件被房间页和
            // 游戏页各处理一次（voice.onSignal 重复调用会扰动 WebRTC 协商）。
            Net.get().removeListener(this);
            android.content.Intent it = new android.content.Intent(this, WerewolfActivity.class);
            it.putExtra("room", getIntent().getStringExtra("room"));
            startActivity(it);
        });
        // 点方块：屏幕内展开三个玩法大按钮，一点即开局
        findViewById(R.id.vrTetris).setOnClickListener(v -> {
            if (!isHost) { toast("只有房主能开启对战"); return; }
            tetrisBar.setVisibility(tetrisBar.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            giftPanel.setVisibility(View.GONE);
        });
        findViewById(R.id.tetris1v1).setOnClickListener(v -> startTetris("1v1"));
        findViewById(R.id.tetris2v2).setOnClickListener(v -> startTetris("2v2"));
        findViewById(R.id.tetrisFfa).setOnClickListener(v -> startTetris("ffa"));
    }

    /** 进入观影/街机覆盖页：摘掉房间监听，传递 room，避免语音信令双处理 */
    private void openOverlay(Class<?> cls) {
        Net.get().removeListener(this);
        android.content.Intent it = new android.content.Intent(this, cls);
        it.putExtra("room", getIntent().getStringExtra("room"));
        startActivity(it);
    }

    /** 进入屏幕共享页：共享者/观看者两种角色，覆盖页接管语音握手 */
    private void openScreenShare(boolean shareMine) {
        Net.get().removeListener(this);
        android.content.Intent it = new android.content.Intent(this, ScreenViewActivity.class);
        it.putExtra("room", getIntent().getStringExtra("room"));
        it.putExtra("role", shareMine ? "share" : "watch");
        startActivity(it);
    }

    private void startTetris(String mode) {
        JSONObject o = new JSONObject();
        try { o.put("t", "tr_start"); o.put("mode", mode); } catch (Exception ignored) { }
        Net.get().send(o);
        tetrisBar.setVisibility(View.GONE);
    }

    private void toggleSeat(int seat) {
        JSONObject o = new JSONObject();
        String holder = seatIds[seat - 1];
        try {
            if (holder != null && !holder.isEmpty()) {
                if (holder.equals(myId)) o.put("t", "room_leave_seat");
                else { toast("这个位置已经有人了"); return; }
            } else {
                o.put("t", "room_take_seat"); o.put("seat", seat);
            }
        } catch (Exception ignored) { return; }
        Net.get().send(o);
    }

    private void startVoice() {
        voice.start(myId);
        voice.setMicEnabled(micOn);
        updateMicIcon();
        toast("已闭麦，想说话请点底部麦克风按钮");
    }

    private void updateMicIcon() {
        btnMic.setImageResource(micOn ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_delete);
    }

    @Override public void onRequestPermissionsResult(int code, @NonNull String[] perms,
                                                      @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_MIC) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startVoice();
            else toast("没有麦克风权限，将只能打字聊天");
        }
    }

    private void addChat(String line) {
        chatLines.add(line);
        if (chatLines.size() > 100) chatLines.remove(0);
        StringBuilder sb = new StringBuilder();
        for (String s : chatLines) sb.append(s).append("\n");
        txtChat.setText(sb.toString());
    }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }
    private void send(String type, JSONObject extra) {
        try {
            JSONObject o = extra != null ? extra : new JSONObject();
            o.put("t", type);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------ 服务器消息
    @Override
    public void onMessage(JSONObject m) {
        try {
            String t = m.optString("t");
            // 礼物系统独立处理。err 不 return：先让 GiftManager 释放 pending 订单号，
            // 再继续走下面的 case "err" 弹提示给用户。
            if ("gift_catalog".equals(t) || "wallet".equals(t)
                    || "gift_ok".equals(t) || "gift_broadcast".equals(t)) {
                GiftManager.get().handleMessage(m);
                return;
            }
            if ("err".equals(t)) GiftManager.get().handleMessage(m);
            switch (t) {
                case "room_joined":
                case "room_seats": {
                    JSONArray sa = m.optJSONArray("seats");
                    if (sa != null) applySeats(sa);
                    break;
                }
                case "room_members": {
                    JSONArray ma = m.optJSONArray("members");
                    if (ma != null) for (int i = 0; i < ma.length(); i++) {
                        JSONObject mm = ma.optJSONObject(i);
                        if (mm == null) continue;
                        Avatar.remember(mm.optString("id"), mm.optString("avatar", ""));
                    }
                    break;
                }
                case "global_broadcast":
                    // 全服飘屏：大额礼物让全场看见，字符串在 native 层由服务端权威生成
                    fx.showBarrage(m.optString("text", "全服飘屏：送出大额礼物"));
                    addChat("📢 " + m.optString("text"));
                    break;
                case "room_member_joined": {
                    String joinId = m.optString("id");
                    boolean bot = joinId.startsWith("bot_");
                    // AI 陪玩静默入场：不刷聊天、不弹特效，只更新人数；真人进场特效可叠加
                    txtMembers.setText("本房间 " + m.optInt("count") + " 人"
                            + (bot ? "" : " · " + m.optString("name") + " 进来了"));
                    if (!bot) {
                        addChat(m.optString("name") + " 进来了");
                        if (joinId != null && !joinId.equals(myId))
                            fx.showEnter(m.optString("name", "玩家"), m.optBoolean("noble", false));
                        if (voice.isStarted()) voice.peerJoined(joinId, true, "room");
                    }
                    break;
                }
                case "room_member_left": {
                    String leftId = m.optString("id");
                    boolean bot = leftId.startsWith("bot_");
                    txtMembers.setText("本房间 " + m.optInt("count") + " 人"
                            + (bot ? "" : " · " + m.optString("name") + " 离开了"));
                    if (!bot) addChat(m.optString("name") + " 离开了");
                    voice.peerLeft(leftId, "room");
                    break;
                }
                case "room_host_changed":
                    hostIdOfLast = m.optString("host");
                    isHost = myId != null && myId.equals(hostIdOfLast);
                    ((BaseAdapter) gridSeats.getAdapter()).notifyDataSetChanged();
                    toast(m.optString("name") + " 接任房主");
                    break;
                case "voice_state": {
                    if (!"room".equals(m.optString("channel", "room"))) break;
                    String uid = m.optString("uid");
                    boolean on = m.optBoolean("on");
                    for (int i = 0; i < 9; i++) {
                        if (uid.equals(seatIds[i])) {
                            seatSpeaking[i] = on;
                            ((BaseAdapter) gridSeats.getAdapter()).notifyDataSetChanged();
                            android.util.Log.d("VoiceRing", "net voice_state on=" + on + " seat=" + (i + 1));
                            break;
                        }
                    }
                    break;
                }
                case "chat":
                    addChat(m.optString("from") + "：" + m.optString("text"));
                    break;
                case "signal":
                    voice.onSignal(m.optString("from"), m.optJSONObject("data"),
                            m.optString("channel", "room"));
                    break;
                case "profile":
                    applySeats(lastSeats != null ? lastSeats : new JSONArray());
                    break;
                case "tr_started": {
                    // 与狼人页一致：进方块游戏页前摘掉房间监听，避免同屏双处理
                    Net.get().removeListener(this);
                    android.content.Intent it = new android.content.Intent(this, TetrisActivity.class);
                    it.putExtra("count", seatedCount);
                    it.putExtra("mode", m.optString("mode", "ffa"));
                    JSONArray players = m.optJSONArray("players");
                    it.putExtra("players", players != null ? players.toString() : "[]");
                    startActivity(it);
                    break;
                }
                case "room_closed":
                    toast("房主解散了房间");
                    finish();
                    break;
                case "err":
                    toast(m.optString("msg"));
                    break;
                default: break;
            }
        } catch (Exception e) {
            android.util.Log.e("VoiceRoomMsg", "handle fail: " + m, e);
        }
    }

    private JSONArray lastSeats;

    private void applySeats(JSONArray sa) {
        lastSeats = sa;
        // 快照刷新不熄灭正在说话的人的光圈
        String[] speakingIds = new String[9];
        boolean[] speakingFlags = new boolean[9];
        for (int i = 0; i < 9; i++) {
            speakingIds[i] = seatIds[i]; speakingFlags[i] = seatSpeaking[i];
            seatNames[i] = null; seatIds[i] = null; seatAvatars[i] = null;
            seatHost[i] = false; seatMic[i] = false; seatMuted[i] = false;
            seatSpeaking[i] = false; seatMult[i] = null; seatNoble[i] = false;
        }
        seatedCount = 0;
        for (int i = 0; i < sa.length(); i++) {
            JSONObject s = sa.optJSONObject(i);
            if (s == null) continue;
            String id = s.optString("id");
            if (id == null || id.isEmpty()) continue;
            int seat = s.optInt("seat", i + 1);
            if (seat < 1 || seat > 9) continue;
            int idx = seat - 1;
            seatNames[idx] = s.optString("name");
            seatIds[idx] = id;
            String av = s.optString("avatar", "");
            seatAvatars[idx] = av.isEmpty() ? Avatar.of(id) : av;
            Avatar.remember(id, seatAvatars[idx]);
            seatHost[idx] = id.equals(hostIdOfLast);
            seatNoble[idx] = s.optBoolean("noble", false);
            seatMult[idx] = s.has("mult") ? String.valueOf(s.optDouble("mult", 1.0)) : null;
            seatMic[idx] = false;
            seatMuted[idx] = id.equals(myId) && !micOn;
            for (int k = 0; k < 9; k++) {
                if (speakingFlags[k] && id.equals(speakingIds[k])) { seatSpeaking[idx] = true; break; }
            }
            seatedCount++;
        }
        txtMembers.setText("本房间 " + seatedCount + "/9 麦位 · 点空位上麦");
        ((BaseAdapter) gridSeats.getAdapter()).notifyDataSetChanged();
    }
    private String hostIdOfLast;

    // ------------------------------------------------------------ 座位适配器
    private class SeatAdapter extends BaseAdapter {
        @Override public int getCount() { return 9; }
        @Override public Object getItem(int i) { return null; }
        @Override public long getItemId(int i) { return i; }
        @Override public View getView(int i, View cv, @NonNull ViewGroup parent) {
            View v = cv;
            if (v == null) v = LayoutInflater.from(RoomActivity.this)
                    .inflate(R.layout.item_voice_seat, parent, false);
            TextView avatar = v.findViewById(R.id.vsAvatar);
            TextView name = v.findViewById(R.id.vsName);
            TextView crown = v.findViewById(R.id.vsCrown);
            TextView mic = v.findViewById(R.id.vsMic);
            TextView muted = v.findViewById(R.id.vsMuted);
            TextView bubble = v.findViewById(R.id.vsLevelBubble);
            TextView badge = v.findViewById(R.id.vsBadge);
            TextView status = v.findViewById(R.id.vsStatus);
            seatRings[i] = v.findViewById(R.id.vsSpeakRing);
            boolean speaking = seatNames[i] != null && seatSpeaking[i];
            boolean isMe = seatIds[i] != null && seatIds[i].equals(myId);
            SpeakRing.set(seatRings[i], speaking);
            if (seatNames[i] == null) {
                avatar.setText("+");
                avatar.setBackgroundResource(R.drawable.ww_seat_empty);
                name.setText("空位 " + (i + 1));
                v.setBackgroundResource(R.drawable.bg_seat_card_empty);
                status.setText("点击上麦");
                status.setTextColor(0xFF8A92B2);
                crown.setVisibility(View.GONE);
                mic.setVisibility(View.GONE);
                muted.setVisibility(View.GONE);
                bubble.setVisibility(View.GONE);
                badge.setVisibility(View.GONE);
            } else {
                Avatar.applySeat(avatar, seatIds[i], seatNames[i], seatAvatars[i], i);
                name.setText(seatNames[i]);
                // 卡片背景按状态：发言中绿 > 我蓝 > 普通玻璃
                v.setBackgroundResource(speaking ? R.drawable.bg_seat_card_speaking
                        : isMe ? R.drawable.bg_seat_card_me : R.drawable.bg_seat_card);
                if (speaking) {
                    status.setText("发言中");
                    status.setTextColor(0xFF2DE2A8);
                } else if (isMe) {
                    status.setText("你 · " + (i + 1) + " 麦");
                    status.setTextColor(0xFF38BDF8);
                } else if (seatHost[i]) {
                    status.setText("房主");
                    status.setTextColor(0xFFFFC978);
                } else if (seatMuted[i]) {
                    status.setText("闭麦");
                    status.setTextColor(0xFF8A92B2);
                } else {
                    status.setText((i + 1) + " 麦");
                    status.setTextColor(0xFF8A92B2);
                }
                crown.setVisibility(seatHost[i] ? View.VISIBLE : View.GONE);
                mic.setVisibility(seatMic[i] ? View.VISIBLE : View.GONE);
                muted.setVisibility(seatMuted[i] ? View.VISIBLE : View.GONE);
                // 粉红倍率气泡：让"送谁更划算"一眼可见（凶手同款）
                if (seatMult[i] != null && !"1.0".equals(seatMult[i])) {
                    bubble.setText(seatMult[i]);
                    bubble.setVisibility(View.VISIBLE);
                } else bubble.setVisibility(View.GONE);
                badge.setVisibility(seatNoble[i] ? View.VISIBLE : View.GONE);
            }
            return v;
        }
    }

    private void buildGiftPanel() {
        final ArrayList<String> labels = new ArrayList<>();
        labels.add("礼物加载中…");
        ArrayAdapter<String> adapter = new ArrayAdapter<String>(this,
                android.R.layout.simple_list_item_1, labels) {
            @NonNull @Override public View getView(int position, View cv, @NonNull ViewGroup parent) {
                View v = super.getView(position, cv, parent);
                TextView t = v.findViewById(android.R.id.text1);
                List<GiftManager.Gift> gs = GiftManager.get().gifts();
                t.setText(position < gs.size() ? gs.get(position).label() : labels.get(0));
                t.setTextColor(position == selectedGift ? 0xFFFFD25E : 0xFFF5F6FA);
                t.setTextSize(12);
                t.setGravity(android.view.Gravity.CENTER);
                return v;
            }
        };
        gridGifts.setAdapter(adapter);
        gridGifts.setOnItemClickListener((p, v, pos, id) -> {
            selectedGift = pos;
            ((BaseAdapter) gridGifts.getAdapter()).notifyDataSetChanged();
        });
    }

    @Override public void onOpen() {
        // 断线重连后重拉麦位/成员，避免座位停在断线前的旧快照
        if (Net.get().didRehello()) { send("room_seats", null); send("room_members", null); }
    }
    @Override public void onClosed(String reason) { toast("与服务器断开"); }
    @Override public void onError(String reason) { toast("网络错误: " + reason); }

    @Override protected void onResume() {
        super.onResume();
        // 从游戏页返回时恢复监听（Net.addListener 幂等，已存在则不会重复）
        Net.get().addListener(this);
        // 狼人页 onDestroy 会把 GiftManager listener 置空，返回房间必须重设，
        // 否则余额/送礼回执/礼物广播全部不再回调，礼物面板失效。
        if (giftListener != null) GiftManager.get().setListener(giftListener);
        voice.setSpeakingListener(speakingCb);
        voice.setSpeakingChannel("room");
    }

    @Override protected void onPause() {
        super.onPause();
        voice.setSpeakingListener(null);
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        Net.get().removeListener(this);
        if (fx != null) fx.destroy();
        diagHandler.removeCallbacksAndMessages(null);
        GiftManager.get().setListener(null);
        voice.setQualityListener(null);
        voice.setSpeakingListener(null);
        voice.stop();
    }
}
