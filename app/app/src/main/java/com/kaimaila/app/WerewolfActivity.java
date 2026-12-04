package com.kaimaila.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.speech.tts.TextToSpeech;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.animation.AnimationUtils;
import android.widget.FrameLayout;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridView;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Queue;
import java.util.LinkedList;
import java.util.Set;

/**
 * 狼人杀房间（9 人标准局）
 * 视觉：紫色夜空 + 狼影圆月 + 环形座位（左1-6 / 右7-9 + 空位锁）
 * 规则：服务器权威裁判；客户端只负责展示身份、操作面板、聊天与投票。
 */
public class WerewolfActivity extends AppCompatActivity implements Net.Listener {

    private static final String[] GIFT_NAMES = {
            "🐻 熊熊曲奇", "🍵 小花杯", "🌈 彩虹云朵", "🍔 汉堡", "🌙 月念星湫安", "👍 赞"
    };
    private static final String[] GIFT_EMOJI = {"🐻", "🍵", "🌈", "🍔", "🌙", "👍"};

    private TextView txtRoomName, txtNotice, txtMyRole, txtCountdown, txtChat, txtTableInfo;
    // 设计稿对齐：公告栏图标 / 存活标签 / 上一句发言 / 我的身份卡
    private TextView txtPhaseIcon, txtAliveTag, txtLastSpeech, txtLastSpeechNo, txtRoleIcon, txtRoleDesc;
    private View lastSpeechPill, myRoleCard;
    private Button btnReady, btnStart, btnEnd;
    private ImageButton btnMic;
    private EditText edtChat;
    private ScrollView scrollChat;
    private LinearLayout giftPanel;
    private GridView gridGifts;
    private View wolfPanel;
    private TextView wolfChat;
    private EditText wolfInput;
    private ScrollView wolfScroll;
    private TextView wolfVoiceBtn;
    private JSONArray wolfMates;
    private JSONArray lastSeats, lastPlayers;
    private boolean wolfVoiceOn = false;
    private static final int REQ_WOLF_MIC = 2201;

    private final View[] seats = new View[9];
    private final TextView[] avatars = new TextView[9];
    private final TextView[] names = new TextView[9];
    private final TextView[] statuses = new TextView[9];
    private final TextView[] badges = new TextView[9];
    private final TextView[] crowns = new TextView[9];
    private final TextView[] mics = new TextView[9];
    private final View[] rings = new View[9];
    private final boolean[] speaking = new boolean[9];
    private final boolean[] aliveFlags = new boolean[9];

    /** 本地说话 → 我的座位光圈立即亮/灭；夜间狼人走私密频道 */
    private VoiceManager.SpeakingListener speakingCb;

    private String myId, myName, myRole, roomId, roomName, hostId;
    private int mySeat = -1;
    private boolean isHost = false, ready = false, micOn = false;
    private boolean isSeat1 = false;
    private int seatedCount = 0;
    private VoiceManager voice;
    private String phase = "lobby";
    private int selectedGift = -1;
    private long promptDeadline = 0;

    // 触屏优先：行动时点屏幕上的座位/大按钮即可，不再弹文字列表
    private View actionBar, witchBar, ruleCard;
    private TextView cardTitle, cardText;
    private TextView actionTitle, actionIcon, actionHint, actionSkip, actionTimer;
    private TextView witchTimer, waitBar;
    private Button btnWitchSave, btnWitchPoison, btnWitchSkip;

    // 参考图版式：身份卡 / 提示卡 / 投票结果卡 / 全屏技能特效
    private View popCard, voteCard, fxOverlay;
    private TextView popTab, popIcon, popName, popText;
    private TextView voteText, fxIcon, fxTitle;
    private String voteBrief, voteFull;
    private boolean voteDetailOn = false;
    private String pendingTipRole = null;
    private final Queue<String[]> fxQueue = new LinkedList<>();
    private boolean fxPlaying = false;
    private int fxSeq = 0;
    private FxOverlay fxOverlayGlobal; // 礼物全屏特效 + 全服飘屏（与语音房统一表现）
    private int waitDot = 0;
    private final TextView[] roleBadges = new TextView[9];
    private final Set<String> wolfMateIds = new HashSet<>();
    private JSONArray lastReveal = null;
    private String pendingAct = null;       // 等待点座位的行动
    private String pendingSkipMode = null;  // 跳过按钮该走哪条协议
    private boolean witchPoisonMode = false;
    private final String[] targetIdsBySeat = new String[9];
    private final Handler handler = new Handler();
    // 屏幕按钮二连击确认，替代确认弹窗
    private View armedView = null;
    private long armedUntil = 0;
    private String armedOriginal = null;
    private final Runnable disarmTick = new Runnable() {
        @Override public void run() {
            if (armedUntil > 0 && System.currentTimeMillis() > armedUntil) disarmConfirm();
            handler.postDelayed(this, 400);
        }
    };
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private final Queue<String> ttsQueue = new LinkedList<>();
    private String lastSpoken = "";
    private long lastSpokenAt = 0;
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            long left = promptDeadline > 0
                    ? (promptDeadline - System.currentTimeMillis()) / 1000 : 0;
            if (promptDeadline > 0) {
                txtCountdown.setText(left > 0 ? left + " 秒内操作" : "操作时间到");
            }
            if (actionBar != null && actionBar.getVisibility() == View.VISIBLE) {
                String label = actionActorLabel();
                actionTimer.setText(label + "行动中：(" + Math.max(0, left) + "s)");
            }
            if (witchBar != null && witchBar.getVisibility() == View.VISIBLE) {
                witchTimer.setText("女巫行动中：(" + Math.max(0, left) + "s)");
            }
            if (waitBar != null && waitBar.getVisibility() == View.VISIBLE) {
                waitDot = (waitDot + 1) % 3;
                String dots = waitDot == 0 ? "●○○" : waitDot == 1 ? "○●○" : "○○●";
                waitBar.setText("其他玩家行动中　" + dots);
            }
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_werewolf);

        txtRoomName = findViewById(R.id.txtRoomName);
        txtNotice = findViewById(R.id.txtNotice);
        txtTableInfo = findViewById(R.id.txtTableInfo);
        txtPhaseIcon = findViewById(R.id.txtPhaseIcon);
        txtAliveTag = findViewById(R.id.txtAliveTag);
        txtLastSpeech = findViewById(R.id.txtLastSpeech);
        txtLastSpeechNo = findViewById(R.id.txtLastSpeechNo);
        lastSpeechPill = findViewById(R.id.lastSpeechPill);
        myRoleCard = findViewById(R.id.myRoleCard);
        txtRoleIcon = findViewById(R.id.txtRoleIcon);
        txtRoleDesc = findViewById(R.id.txtRoleDesc);
        txtMyRole = findViewById(R.id.txtMyRole);
        txtCountdown = findViewById(R.id.txtCountdown);
        txtChat = findViewById(R.id.txtChat);
        btnReady = findViewById(R.id.btnReady);
        btnStart = findViewById(R.id.btnStart);
        btnEnd = findViewById(R.id.btnEnd);
        btnMic = findViewById(R.id.btnMic);
        edtChat = findViewById(R.id.edtChat);
        scrollChat = findViewById(R.id.scrollChat);
        giftPanel = findViewById(R.id.giftPanel);
        gridGifts = findViewById(R.id.gridGifts);
        wolfPanel = findViewById(R.id.wolfPanel);
        wolfChat = findViewById(R.id.wolfChat);
        wolfInput = findViewById(R.id.wolfInput);
        wolfScroll = findViewById(R.id.wolfScroll);
        wolfVoiceBtn = findViewById(R.id.wolfVoice);
        actionBar = findViewById(R.id.actionBar);
        actionTitle = findViewById(R.id.actionTitle);
        actionIcon = findViewById(R.id.actionIcon);
        actionHint = findViewById(R.id.actionHint);
        actionSkip = findViewById(R.id.actionSkip);
        actionTimer = findViewById(R.id.actionTimer);
        witchTimer = findViewById(R.id.witchTimer);
        waitBar = findViewById(R.id.waitBar);
        popCard = findViewById(R.id.popCard);
        popTab = findViewById(R.id.popTab);
        popIcon = findViewById(R.id.popIcon);
        popName = findViewById(R.id.popName);
        popText = findViewById(R.id.popText);
        voteCard = findViewById(R.id.voteCard);
        voteText = findViewById(R.id.voteText);
        fxOverlay = findViewById(R.id.fxOverlay);
        fxIcon = findViewById(R.id.fxIcon);
        fxTitle = findViewById(R.id.fxTitle);
        fxOverlayGlobal = new FxOverlay(this);
        popOkBind();
        witchBar = findViewById(R.id.witchBar);
        btnWitchSave = findViewById(R.id.btnWitchSave);
        btnWitchPoison = findViewById(R.id.btnWitchPoison);
        btnWitchSkip = findViewById(R.id.btnWitchSkip);
        actionSkip.setOnClickListener(v -> onActionSkip());
        ruleCard = findViewById(R.id.ruleCard);
        cardTitle = findViewById(R.id.cardTitle);
        cardText = findViewById(R.id.cardText);
        findViewById(R.id.btnCardClose).setOnClickListener(v -> ruleCard.setVisibility(View.GONE));
        handler.post(disarmTick);
        btnWitchSave.setOnClickListener(v -> witchSave());
        btnWitchPoison.setOnClickListener(v -> witchPoisonSelect());
        btnWitchSkip.setOnClickListener(v -> witchSkip());

        myName = getSharedPreferences("kaimaila", MODE_PRIVATE).getString("name", "");
        myId = Net.get().myId;
        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();
        btnMic.setImageResource(micOn ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_delete);
        try {
            JSONObject room = new JSONObject(getIntent().getStringExtra("room"));
            room = room.optJSONObject("room") != null ? room.optJSONObject("room") : room;
            roomName = room.optString("name", "狼人杀房间");
            roomId = room.optString("id", "");
            hostId = room.optString("hostId", room.optString("host"));
        } catch (Exception ignored) { }
        isHost = myId != null && myId.equals(hostId);
        txtRoomName.setText(roomName);
        btnStart.setVisibility(isHost ? View.VISIBLE : View.GONE);

        buildSeats();
        buildGiftPanel();

        findViewById(R.id.btnBack).setOnClickListener(v -> finish());
        // AI 凑人数：点一次邀请 1 位 AI 陪玩入座，可连点到 9 人
        findViewById(R.id.btnFillAI).setOnClickListener(v -> {
            if (!isHost) { toast("只有房主能邀请 AI 陪玩"); return; }
            JSONObject o = new JSONObject();
            try { o.put("t", "room_fill_bots"); } catch (Exception ignored) { }
            Net.get().send(o);
            toast("已邀请 1 位 AI 陪玩，可继续点添加");
        });
        findViewById(R.id.btnRules).setOnClickListener(v -> showRules());
        findViewById(R.id.btnFind).setOnClickListener(v -> toast("分享房间号 " + roomId + "，快叫朋友来玩"));
        findViewById(R.id.btnShare).setOnClickListener(v -> toast("房间号：" + roomId));
        findViewById(R.id.btnMore).setOnClickListener(v -> showRules());
        // 墨刀底栏：举手发言 / 投票（接入现有行动流程）
        findViewById(R.id.btnHand).setOnClickListener(v -> {
            if ("speech".equals(phase)) toast("轮到你发言时点麦克风开麦说话");
            else toast("当前不是发言阶段，请等待法官提示");
        });
        findViewById(R.id.btnVoteBar).setOnClickListener(v -> {
            if ("vote".equals(phase)) {
                pendingAct = "vote";
                pendingSkipMode = "vote";
                highlightTargets();
                toast("请点一个玩家头像投票，或点行动栏弃票");
            } else toast("投票阶段开始后再投票");
        });
        btnMic.setOnClickListener(v -> {
            // 只由用户点击控制，任何阶段/轮次都不会自动开麦
            micOn = !voice.isMicEnabled();
            voice.setMicEnabled(micOn);
            btnMic.setImageResource(micOn ? android.R.drawable.ic_btn_speak_now : android.R.drawable.ic_delete);
            toast(micOn ? "已开麦 · 说话时你的座位会亮绿色光圈"
                    : "已闭麦 · 光圈熄灭，点麦克风重新开麦");
        });
        findViewById(R.id.btnWolf).setOnClickListener(v -> {
            if (!"werewolf".equals(myRole)) { toast("只有狼人能看到密语"); return; }
            wolfPanel.setVisibility(wolfPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            giftPanel.setVisibility(View.GONE);
            wolfScroll.post(() -> wolfScroll.fullScroll(View.FOCUS_DOWN));
        });
        findViewById(R.id.wolfSend).setOnClickListener(v -> sendWolfChat());
        wolfVoiceBtn.setOnClickListener(v -> toggleWolfVoice());
        btnReady.setOnClickListener(v -> toggleReady());
        // 二连击确认：按钮本身变成"再点确认"，不用弹窗挡住屏幕
        findViewById(R.id.btnSuicide).setOnClickListener(v ->
                armConfirm(v, "再点确认自爆", () -> send("ww_suicide", null)));
        btnStart.setOnClickListener(v -> {
            if ("speech".equals(phase)) { send("ww_begin_vote", null); return; }
            if (!isHost && !isSeat1) { toast("只有房主或 1 号麦位玩家可以开局"); return; }
            if (seatedCount < 9) { toast("需要 9 人全部上麦才能开局（当前 " + seatedCount + " 人）"); return; }
            send("ww_start", null);
        });
        btnEnd.setOnClickListener(v -> {
            if (!isHost && !isSeat1) { toast("只有房主或 1 号麦位玩家可以结束"); return; }
            armConfirm(v, "再点确认结束", () -> send("ww_force_end", null));
        });
        findViewById(R.id.btnSend).setOnClickListener(v -> {
            String text = edtChat.getText().toString().trim();
            if (TextUtils.isEmpty(text)) return;
            JSONObject o = new JSONObject();
            try { o.put("t", "ww_speak"); o.put("text", text); } catch (Exception ignored) { }
            Net.get().send(o);
            edtChat.setText("");
        });
        // 快捷发言 chips：点一下直接发言
        int[] quick = {R.id.quickSay1, R.id.quickSay2, R.id.quickSay3, R.id.quickSay4};
        String[] quickText = {"我是好人", "投 7 号", "狼坑在 3 号", "我过麦"};
        for (int qi = 0; qi < quick.length; qi++) {
            final String qt = quickText[qi];
            findViewById(quick[qi]).setOnClickListener(v -> {
                JSONObject o = new JSONObject();
                try { o.put("t", "ww_speak"); o.put("text", qt); } catch (Exception ignored) { }
                Net.get().send(o);
                toast("已发言：" + qt);
            });
        }
        findViewById(R.id.btnGift).setOnClickListener(v -> {
            giftPanel.setVisibility(giftPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
        });
        findViewById(R.id.btnSendGift).setOnClickListener(v -> {
            if (selectedGift < 0) { toast("请先选择一个礼物"); return; }
            java.util.List<GiftManager.Gift> gs = GiftManager.get().gifts();
            if (selectedGift >= gs.size()) { toast("礼物列表加载中，请稍候"); return; }
            // 独立礼物协议：服务端权威定价 + 幂等 + 独立广播，不再伪装成发言
            GiftManager.get().sendGift(gs.get(selectedGift), "", 1);
            giftPanel.setVisibility(View.GONE);
            selectedGift = -1;
        });
        // 礼物系统：目录/余额/特效由独立管理器处理
        GiftManager.get().setListener(new GiftManager.Listener() {
            @Override public void onCatalog(java.util.List<GiftManager.Gift> gifts, int diamonds,
                                            int sentGifts, int received) {
                ((android.widget.BaseAdapter) gridGifts.getAdapter()).notifyDataSetChanged();
            }
            @Override public void onGiftResult(boolean ok, String msg, int balance) {
                if (!ok) toast(msg);
            }
            @Override public void onGiftReceived(JSONObject b) {
                String line = "🎁 " + b.optString("fromName") + " 送出 "
                        + b.optString("emoji") + " " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                addChat(line);
                // 礼物全屏特效与语音房统一：大 emoji + 礼物名 + 送出者→接收者 + 礼物主题色
                String toName = b.optString("toName");
                String sub = b.optString("fromName", "玩家") + " → "
                        + (toName.isEmpty() ? "全场" : toName) + " 送出 " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                fxOverlayGlobal.showGift(b.optString("emoji"), b.optString("name"), sub,
                        b.optString("color"));
            }
        });
        GiftManager.get().requestCatalog();

        Net.get().addListener(this);
        initTts();
        // 内置法官语音优先；系统 TTS 只作为未内置文案的兜底
        WerewolfVoice.init(getApplicationContext());
        // 语音是本游戏的第一交互方式：进桌就准备好引擎，麦克风仍默认关闭
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.RECORD_AUDIO}, REQ_WOLF_MIC);
        } else voice.start(myId);
        speakingCb = (on, level, channel) -> {
            if (mySeat < 1 || mySeat > 9) return;
            // silent=夜晚静默，不是狼人私密频道，绝不能点亮任何光圈
            if (!"wolf".equals(channel) && !"room".equals(channel)) return;
            if ("wolf".equals(channel) && (!"werewolf".equals(myRole) || !"night".equals(phase))) return;
            if ("room".equals(channel) && "night".equals(phase)) return;
            runOnUiThread(() -> {
                int i = mySeat - 1;
                speaking[i] = on;
                SpeakRing.set(rings[i], on);
            });
        };
        voice.setSpeakingListener(speakingCb);
        // 请求当前座位快照（服务器若已在狼人杀房间会回 ww_seats）
        send("ww_state", null);
        handler.post(tick);
    }

    @Override public void onRequestPermissionsResult(int code, @NonNull String[] perms,
                                                     @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_WOLF_MIC && results.length > 0
                && results[0] == PackageManager.PERMISSION_GRANTED) voice.start(myId);
        else if (code == REQ_WOLF_MIC) {
            toast("没有麦克风权限，狼人夜间只能用文字密语");
            // 权限被拒后仍要同步一次身份/阶段，避免界面停在错误状态
            send("ww_state", null);
        }
    }

    private void sendWolfChat() {
        String text = wolfInput.getText().toString().trim();
        if (TextUtils.isEmpty(text)) return;
        send("ww_wolf_chat", put(new JSONObject(), "text", text));
        wolfInput.setText("");
    }

    /** 夜间语音开关：服务端只允许狼人、只允许夜晚；其它阶段自动断开 */
    private void toggleWolfVoice() {
        if (!"werewolf".equals(myRole)) { toast("只有狼人能开启夜间语音"); return; }
        if (!"night".equals(phase)) { toast("狼人语音只在夜晚开放"); return; }
        wolfVoiceOn = !wolfVoiceOn;
        if (!wolfVoiceOn) {
            voice.closeChannel("wolf");
            // 夜里关掉狼人语音后保持静默，不能退回公麦被别人听到
            voice.setSpeakingChannel("silent");
            clearSpeakingRings();
        } else {
            voice.setSpeakingChannel("wolf");
            connectWolfVoice();
        }
        wolfVoiceBtn.setText(wolfVoiceOn ? "🔇 关闭" : "🎙 语音");
        toast(wolfVoiceOn ? "夜间狼人语音已开启 · 公麦已断开，只有队友能听到"
                : "夜间狼人语音已关闭 · 保持静默到天亮");
    }

    private static JSONObject put(JSONObject o, String k, Object v) {
        try { o.put(k, v); } catch (Exception ignored) { }
        return o;
    }

    /** 座位号小的一方发起握手，避免双方同时 offer 造成碰撞 */
    private void connectWolfVoice() {
        if (!voice.isStarted() || wolfMates == null || !wolfVoiceOn) return;
        for (int i = 0; i < wolfMates.length(); i++) {
            JSONObject mate = wolfMates.optJSONObject(i);
            if (mate == null) continue;
            String id = mate.optString("id");
            if (id.equals(myId)) continue;
            int seat = mate.optInt("seat", 0);
            voice.peerJoined(id, mySeat > 0 && mySeat < seat, "wolf");
        }
    }

    /** 中文语音播报：只念公开的阶段/系统消息，不念身份和查验结果等私密信息 */
    private void initTts() {
        try {
            tts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS) {
                    int r = tts.setLanguage(Locale.CHINA);
                    ttsReady = r != TextToSpeech.LANG_MISSING_DATA
                            && r != TextToSpeech.LANG_NOT_SUPPORTED;
                    while (ttsReady && !ttsQueue.isEmpty()) {
                        doSpeak(ttsQueue.poll());
                    }
                }
            });
        } catch (Exception e) { ttsReady = false; }
    }
    private void speak(String text) {
        if (TextUtils.isEmpty(text)) return;
        // 只播报关键阶段；投票/放逐/发言/票数/查验等看告示牌即可，不语音刷屏
        if (!shouldVoiceAnnounce(text)) return;
        // 同一句话 3 秒内不重复念，避免消息重发造成刷屏朗读
        long now = System.currentTimeMillis();
        if (text.equals(lastSpoken) && now - lastSpokenAt < 3000) return;
        lastSpoken = text; lastSpokenAt = now;
        // 内置法官音频优先（无需手机安装中文 TTS 引擎）
        WerewolfVoice wv = WerewolfVoice.get();
        if (wv != null && wv.playForText(text)) return;
        // 有内置素材的文案才允许 TTS 兜底；没有对应素材的动态文案不念，避免机械音乱读
    }

    /** 只需语音提醒的关键阶段；其余交给屏幕告示牌 */
    private boolean shouldVoiceAnnounce(String t) {
        return t.contains("身份已随机分配") || t.contains("查看自己的身份")
                || t.contains("请闭眼") || t.contains("狼人请睁眼")
                || t.contains("预言家请睁眼") || t.contains("女巫请睁眼")
                || t.contains("平安夜") || t.contains("天亮了")
                || t.contains("获胜") || t.contains("遗言") || t.contains("开枪");
    }
    private void doSpeak(String text) {
        try {
            tts.speak(text, TextToSpeech.QUEUE_ADD, null, "ww");
        } catch (Exception ignored) { }
    }

    // ---------------------------------------------------------------- UI 构建
    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void buildSeats() {
        FrameLayout stage = findViewById(R.id.seatStage);
        int sw = dp(56), sh = dp(78);
        for (int i = 0; i < 9; i++) {
            View v = LayoutInflater.from(this).inflate(R.layout.ww_seat, null, false);
            // 先用居中占位，等舞台测量完成后按实际宽高摆椭圆（避免小屏座位跑出屏幕）
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(sw, sh);
            lp.gravity = Gravity.CENTER;
            v.setLayoutParams(lp);
            seats[i] = v;
            avatars[i] = v.findViewById(R.id.seatAvatar);
            names[i] = v.findViewById(R.id.seatName);
            statuses[i] = v.findViewById(R.id.seatStatus);
            badges[i] = v.findViewById(R.id.seatBadge);
            roleBadges[i] = v.findViewById(R.id.seatRole);
            crowns[i] = v.findViewById(R.id.seatCrown);
            mics[i] = v.findViewById(R.id.seatMic);
            rings[i] = v.findViewById(R.id.seatSpeakRing);
            badges[i].setText(String.valueOf(i + 1));
            resetSeat(i);
            final int pos = i;
            v.setOnClickListener(vw -> {
                // 行动中：点屏幕上的座位 = 选目标直接提交，不用读文字列表
                if (pendingAct != null) {
                    String tid = targetIdsBySeat[pos];
                    if (tid == null || tid.isEmpty()) { toast("这个位置不能选"); return; }
                    String act = pendingAct;
                    boolean poison = witchPoisonMode;
                    clearActionUI();
                    if (poison) {
                        JSONObject e = new JSONObject();
                        try {
                            e.put("t", "ww_action"); e.put("act", "witch"); e.put("poison", tid);
                        } catch (Exception ignored) { }
                        Net.get().send(e);
                        promptDeadline = 0;
                        txtCountdown.setText("");
                    } else {
                        sendAction(act, tid);
                    }
                    return;
                }
                if (!"lobby".equals(phase) && !"gameover".equals(phase)) {
                    toast("游戏中不能换座位");
                    return;
                }
                String holder = avatars[pos].getTag() instanceof String
                        ? (String) avatars[pos].getTag() : null;
                JSONObject o = new JSONObject();
                try {
                    if (holder != null && holder.equals(myId)) o.put("t", "room_leave_seat");
                    else { o.put("t", "room_take_seat"); o.put("seat", pos + 1); }
                } catch (Exception ignored) { }
                Net.get().send(o);
            });
            stage.addView(v);
        }
        // 测量完成后按容器真实宽高计算椭圆半径，保证 9 个座位完整落在屏幕内
        stage.post(() -> layoutSeats(stage, sw, sh));
    }

    /** 按舞台实际尺寸摆放 9 人椭圆：半径留足边距，任何屏幕都不裁切座位 */
    private void layoutSeats(FrameLayout stage, int sw, int sh) {
        int w = stage.getWidth(), h = stage.getHeight();
        if (w <= 0 || h <= 0) return;
        // 半径 = 半宽/半高 - 座位自身尺寸 - 安全边距，确保最外侧座位完整可见
        int rx = Math.max(dp(70), w / 2 - sw - dp(10));
        int ry = Math.max(dp(96), h / 2 - sh - dp(8));
        for (int i = 0; i < 9; i++) {
            if (seats[i] == null) continue;
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) seats[i].getLayoutParams();
            double a = Math.toRadians(-90 + i * 40);
            lp.leftMargin = (int) Math.round(Math.cos(a) * rx - sw / 2f);
            lp.topMargin = (int) Math.round(Math.sin(a) * ry - sh / 2f);
            seats[i].setLayoutParams(lp);
        }
    }

    /** 统一的座位头像渲染：真人全程用真实头像（含全局缓存），AI 用按座位固定的彩色角色头 */
    private void applySeatAvatar(int idx, String id, String name, String avatar) {
        Avatar.applySeat(avatars[idx], id, name, avatar, idx);
    }

    private void resetSeat(int i) {
        avatars[i].setText("⟳");
        avatars[i].setBackgroundResource(R.drawable.ww_seat_empty);
        avatars[i].setAlpha(0.85f);
        names[i].setText("");
        if (statuses[i] != null) statuses[i].setText("");
        avatars[i].setTag(null);
        crowns[i].setVisibility(View.GONE);
        mics[i].setVisibility(View.GONE);
        roleBadges[i].setVisibility(View.GONE);
        roleBadges[i].setText("");
        SpeakRing.set(rings[i], speaking[i]);
    }

    private void clearSpeakingRings() {
        for (int i = 0; i < 9; i++) {
            speaking[i] = false;
            SpeakRing.clear(rings[i]);
        }
    }

    private void buildGiftPanel() {
        // 目录从服务端拉取（价格权威），先用占位，gift_catalog 回来后刷新
        final ArrayList<String> labels = new ArrayList<>();
        for (int i = 0; i < GIFT_NAMES.length; i++) labels.add(GIFT_NAMES[i]);
        ArrayAdapter<String> adapter = new ArrayAdapter<String>(this,
                android.R.layout.simple_list_item_1, labels) {
            @NonNull @Override public View getView(int position, View cv, @NonNull android.view.ViewGroup parent) {
                View v = super.getView(position, cv, parent);
                TextView t = v.findViewById(android.R.id.text1);
                java.util.List<GiftManager.Gift> gs = GiftManager.get().gifts();
                String label = position < gs.size() ? gs.get(position).label() : labels.get(position);
                t.setText(label);
                t.setTextColor(position == selectedGift ? 0xFFFFD25E : 0xFF4A2C6D);
                t.setTextSize(13);
                t.setGravity(android.view.Gravity.CENTER);
                t.setBackgroundColor(position == selectedGift ? 0x55B06AB3 : 0x00000000);
                return v;
            }
        };
        gridGifts.setAdapter(adapter);
        gridGifts.setOnItemClickListener((p, v, pos, id) -> {
            selectedGift = pos;
            ((ArrayAdapter<?>) gridGifts.getAdapter()).notifyDataSetChanged();
        });
    }

    private void toggleReady() {
        ready = !ready;
        btnReady.setText(ready ? "已准备" : "准备");
        btnReady.setBackgroundResource(ready ? R.drawable.ww_ready_done : R.drawable.ww_ready_btn);
        send("ww_ready", null);
    }

    private void send(String type, JSONObject extra) {
        try {
            JSONObject o = extra != null ? extra : new JSONObject();
            o.put("t", type);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void addChat(String line) {
        txtChat.append(line);
        txtChat.append("\n");
        // 聊天区只保留最近 40 行，避免历史堆积把当前战报挤出可视区
        CharSequence all = txtChat.getText();
        if (all != null) {
            String s = all.toString();
            int nl = 0;
            for (int i = s.length() - 1; i >= 0; i--) {
                if (s.charAt(i) == '\n' && ++nl >= 40) { txtChat.setText(s.substring(i + 1)); break; }
            }
        }
        scrollChat.post(() -> scrollChat.fullScroll(View.FOCUS_DOWN));
    }

    /** AI 发言广播点亮座位光圈：按昵称匹配座位，1.6s 后自动熄灭 */
    private void pulseRingByName(String speaker) {
        if (TextUtils.isEmpty(speaker)) return;
        int target = -1;
        for (int i = 0; i < 9; i++) {
            TextView nm = names[i];
            if (nm != null && speaker.equals(nm.getText().toString())) { target = i; break; }
        }
        if (target < 0) return;
        final int idx = target;
        runOnUiThread(() -> {
            SpeakRing.set(rings[idx], true);
            handler.postDelayed(() -> SpeakRing.set(rings[idx], false), 1600);
        });
    }

    /** 按昵称查座位号（1~9），找不到返回 0 */
    private int seatNoOfName(String speaker) {
        if (TextUtils.isEmpty(speaker)) return 0;
        for (int i = 0; i < 9; i++) {
            TextView nm = names[i];
            if (nm != null && speaker.equals(nm.getText().toString())) return i + 1;
        }
        return 0;
    }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    // ---------------------------------------------------------------- 消息处理
    @Override
    public void onMessage(JSONObject m) {
        try {
            String mt = m.optString("t");
            // 礼物系统：目录/余额/特效交给独立管理器（不污染游戏消息）
            if ("gift_catalog".equals(mt) || "wallet".equals(mt)
                    || "gift_ok".equals(mt) || "gift_broadcast".equals(mt)) {
                GiftManager.get().handleMessage(m);
                return;
            }
            // err 也交给 GiftManager 释放 pending 订单号，再继续走 switch 弹提示
            if ("err".equals(mt)) GiftManager.get().handleMessage(m);
            switch (mt) {
                case "global_broadcast":
                    fxOverlayGlobal.showBarrage(m.optString("text", "全服飘屏：送出大额礼物"));
                    addChat("📢 " + m.optString("text"));
                    break;
                case "voice_state": {
                    String ch = m.optString("channel", "room");
                    boolean on = m.optBoolean("on");
                    String uid = m.optString("uid");
                    // 夜间只显示狼人私密频道光圈；天亮只显示公麦光圈
                    if ("wolf".equals(ch) && (!"night".equals(phase)
                            || !"werewolf".equals(myRole))) break;
                    if ("room".equals(ch) && "night".equals(phase)) break;
                    for (int i = 0; i < 9; i++) {
                        if (uid.equals(avatars[i].getTag())) {
                            speaking[i] = on;
                            SpeakRing.set(rings[i], on);
                            break;
                        }
                    }
                    break;
                }
                case "ww_state":
                case "ww_seats":
                    updateSeats(m.optJSONArray("players"), m.optJSONArray("seats"),
                            m.optString("phase", phase));
                    break;
                case "ww_ready": {
                    String id = m.optString("id");
                    if (id.equals(myId)) {
                        ready = m.optBoolean("ready");
                        btnReady.setText(ready ? "已准备" : "准备");
                        btnReady.setBackgroundResource(ready ? R.drawable.ww_ready_done : R.drawable.ww_ready_btn);
                    }
                    break;
                }
                case "ww_role": {
                    myRole = m.optString("role");
                    mySeat = m.optInt("seat", -1);
                    txtMyRole.setText(roleName(myRole));
                    // 设计稿身份卡：图标 + 身份 + 描述
                    if (myRoleCard != null) {
                        String ic;
                        switch (myRole) {
                            case "werewolf": ic = "🐺"; break;
                            case "seer": ic = "🔮"; break;
                            case "witch": ic = "🧪"; break;
                            case "hunter": ic = "🔫"; break;
                            default: ic = "👨‍🌾"; break;
                        }
                        txtRoleIcon.setText(ic);
                        String d = m.optString("desc");
                        txtRoleDesc.setText(TextUtils.isEmpty(d) ? "请守住你的身份秘密" : d);
                        myRoleCard.setVisibility(View.VISIBLE);
                    }
                    addChat("🎭 你的身份是【" + roleName(myRole) + "】，请守住秘密。");
                    showRoleCard(myRole, m.optString("desc"));
                    updateSeats(m.optJSONArray("players"), m.optJSONArray("seats"), phase);
                    break;
                }
                case "ww_mates": {
                    JSONArray mates = m.optJSONArray("mates");
                    wolfMates = mates;
                    wolfMateIds.clear();
                    if (mates != null) {
                        for (int i = 0; i < mates.length(); i++) {
                            JSONObject x = mates.optJSONObject(i);
                            if (x != null) wolfMateIds.add(x.optString("id"));
                        }
                    }
                    findViewById(R.id.btnWolf).setVisibility(View.VISIBLE);
                    StringBuilder sb = new StringBuilder("🐺 你的狼队友：");
                    if (mates != null) {
                        for (int i = 0; i < mates.length(); i++) {
                            JSONObject x = mates.optJSONObject(i);
                            if (x != null) sb.append(x.optString("name")).append("(")
                                    .append(x.optInt("seat")).append("号) ");
                        }
                    }
                    addChat(sb.toString());
                    if ("night".equals(phase)) connectWolfVoice();
                    break;
                }
                case "ww_wolf_chat": {
                    String line = "🐺【密语】" + m.optString("from") + "：" + m.optString("text");
                    wolfChat.append(line + "\n");
                    wolfScroll.post(() -> wolfScroll.fullScroll(View.FOCUS_DOWN));
                    // 绝不 TTS 朗读：旁边的人可能听见
                    break;
                }
                case "signal": {
                    String ch = m.optString("channel", "room");
                    voice.onSignal(m.optString("from"), m.optJSONObject("data"), ch);
                    break;
                }
                case "room_members":
                case "profile": {
                    // 头像变更即时反映到座位；全局缓存已由网络层登记
                    updateSeats(lastPlayers, lastSeats, phase);
                    break;
                }
                case "ww_phase":
                    handlePhase(m);
                    break;
                case "ww_prompt": {
                    // 绝不自动开麦：想说话的用户自己点底部麦克风按钮
                    String act = m.optString("act");
                    WerewolfVoice pv = WerewolfVoice.get();
                    if (pv != null) pv.playForAct(act);
                    if ("kill".equals(act)) playFx("狼人", "🐺");
                    else if ("check".equals(act)) playFx("预言家查验", "🔮");
                    else if ("hunt".equals(act)) playFx("猎人开枪", "🔫");
                    showPrompt(m);
                    break;
                }
                case "ww_check":
                    addChat("🔮 查验结果：" + m.optString("target") + " 是"
                            + (m.optBoolean("isWolf") ? "【狼人】" : "【好人】"));
                    toast("查验：" + m.optString("target") + (m.optBoolean("isWolf") ? " 是狼人!" : " 是好人"));
                    break;
                case "ww_speech": {
                    String kind = m.optString("kind");
                    String text = m.optString("text");
                    String prefix = "lastword".equals(kind) ? "💬 【遗言】" :
                            "system".equals(kind) ? "" : "🗣 ";
                    String from = m.optString("from");
                    addChat(prefix + from + "：" + text);
                    if ("system".equals(kind)) {
                        speak(text);
                        // 投票进度：设计稿「投票 4/9」，按服务端权威「XX 已投票」播报计数
                        if ("vote".equals(phase) && text.contains("已投票")) {
                            voteCount++;
                            refreshVoteCount();
                        }
                        // 服务端没有独立特效协议，用已有的权威播报驱动全屏表现
                        if (text.contains("开枪")) playFx("猎人开枪", "🔫");
                        else if (text.contains("中毒身亡")) playFx("使用毒药", "☠");
                    } else {
                        // AI 陪玩不产生 WebRTC voice_state：用发言广播点亮对应座位光圈，
                        // 保证「谁在说话」对玩家可见（真人仍走权威 voice_state）。
                        pulseRingByName(from);
                        // 设计稿「上一句发言」药丸：发言者 + 内容 + 座号
                        if (lastSpeechPill != null) {
                            txtLastSpeech.setText(from + "：" + text);
                            int seatNo = seatNoOfName(from);
                            txtLastSpeechNo.setText(seatNo > 0 ? seatNo + " 号" : "");
                            lastSpeechPill.setVisibility(View.VISIBLE);
                        }
                    }
                    break;
                }
                case "room_seats": {
                    JSONArray seatsArr = m.optJSONArray("seats");
                    if (seatsArr != null) updateSeats(null, seatsArr, phase);
                    break;
                }
                case "err":
                    toast(m.optString("msg"));
                    break;
                case "room_member_joined": {
                    // AI 陪玩不播进场：一个一个刷「XX 进来了」体验差，且不走语音通道
                    String joinId = m.optString("id");
                    boolean bot = joinId.startsWith("bot_");
                    if (!bot) addChat(m.optString("name") + " 进来了");
                    if (!bot && voice.isStarted()) voice.peerJoined(joinId, true, "room");
                    break;
                }
                case "room_member_left": {
                    String leftId = m.optString("id");
                    boolean bot = leftId.startsWith("bot_");
                    if (!bot) addChat(m.optString("name") + " 离开了");
                    voice.peerLeft(leftId, "room");
                    voice.peerLeft(leftId, "wolf");
                    break;
                }
                case "room_closed":
                    toast("房间已解散");
                    finish();
                    break;
                default: break;
            }
        } catch (Exception e) {
            android.util.Log.e("WolfMsg", "handle fail: " + m, e);
        }
    }

    /**
     * 设计稿圆盘三行：小字「第 N 天」/ 大字「8 人」/ 小字「存活」；
     * 同步顶栏存活标签与公告栏阶段图标（☀ 天亮 / 🌙 夜晚 / 🗳 投票 / 🎙 发言）
     */
    private void refreshTableAndAlive(int day) {
        boolean lobby = "lobby".equals(phase);
        int alive = lobby ? countSeated() : countAlive();
        if (txtTableInfo != null) {
            android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder();
            String head = lobby ? "等待开局" : "第 " + day + " " + stageLabel(phase);
            sb.append(head);
            sb.append("\n");
            int bigStart = sb.length();
            sb.append(String.valueOf(alive));
            sb.setSpan(new android.text.style.RelativeSizeSpan(2.8f), bigStart, sb.length(), 0);
            sb.setSpan(new android.text.style.ForegroundColorSpan(0xFF2DE2A8), bigStart, sb.length(), 0);
            sb.setSpan(new android.text.style.StyleSpan(android.graphics.Typeface.BOLD), bigStart, sb.length(), 0);
            sb.append(" 人");
            sb.setSpan(new android.text.style.RelativeSizeSpan(1.1f), bigStart + String.valueOf(alive).length(),
                    sb.length(), 0);
            sb.append("\n").append(lobby ? "坐满 9 人开局" : "存活");
            txtTableInfo.setText(sb);
        }
        if (txtAliveTag != null) txtAliveTag.setText(alive + " 人存活");
        if (txtPhaseIcon != null) {
            String icon;
            switch (phase) {
                case "night": icon = "🌙"; break;
                case "vote": icon = "🗳"; break;
                case "speech": icon = "🎙"; break;
                case "dawn": icon = "☀"; break;
                case "gameover": icon = "🏁"; break;
                default: icon = "☾"; break;
            }
            txtPhaseIcon.setText(icon);
        }
    }

    private String stageLabel(String ph) {
        if (ph == null) return "局";
        switch (ph) {
            case "night": return "夜";
            case "day": return "天";
            case "vote": return "投票";
            case "speech": return "发言";
            case "gameover": return "终局";
            case "lobby": return "局";
            default: return "局";
        }
    }

    private int countSeated() {
        int n = 0;
        for (int i = 0; i < 9; i++) if (avatars[i] != null && avatars[i].getTag() != null) n++;
        return n;
    }

    private int countAlive() {
        int n = 0;
        for (int i = 0; i < 9; i++) if (aliveFlags[i]) n++;
        return n;
    }

    private void handlePhase(JSONObject m) {
        phase = m.optString("phase");
        int day = m.optInt("day");
        lastPhaseDay = day;
        refreshTableAndAlive(day);
        dismissPrompt();
        findViewById(R.id.btnSuicide).setVisibility(View.GONE);
        if (!"night".equals(phase)) {
            if (wolfVoiceOn) {
                wolfVoiceOn = false;
                voice.closeChannel("wolf"); // 天亮立刻断掉狼人私密语音
                clearSpeakingRings();
                wolfVoiceBtn.setText("🎙 语音");
            }
            // 天亮恢复公麦：夜里被静音的发送/接收音轨重新启用
            voice.setSpeakingChannel("room");
        }
        switch (phase) {
            case "night":
                txtNotice.setText("第 " + day + " 夜 · 夜晚\n🌙 天黑请闭眼");
                txtCountdown.setText("");
                promptDeadline = 0;
                if ("werewolf".equals(myRole)) {
                    wolfVoiceOn = true;
                    // 公麦音轨在此被禁用，狼人声音只走 ww_wolf_signal 发给队友
                    voice.setSpeakingChannel("wolf");
                    wolfVoiceBtn.setText("🔇 关闭");
                    connectWolfVoice();
                    addChat("🐺 夜间狼人语音已接通 · 公麦已断开，只有队友听得到；想说话请自己点底部麦克风开麦。");
                } else {
                    // 好人夜里完全静默，天亮自动恢复公麦
                    voice.setSpeakingChannel("silent");
                }
                break;
            case "dawn": {
                txtNotice.setText("第 " + day + " 天 · 天亮\n☀ 天亮了，请睁眼");
                JSONArray dead = m.optJSONArray("dead");
                if (dead == null || dead.length() == 0) addChat("🌙 昨晚是平安夜。");
                else {
                    boolean wolfKill = false, poisoned = false;
                    for (int i = 0; i < dead.length(); i++) {
                        JSONObject d = dead.optJSONObject(i);
                        if (d == null) continue;
                        addChat("☠ " + d.optString("name") + " " + d.optString("how"));
                        String how = d.optString("how");
                        if (how.contains("狼人袭击")) wolfKill = true;
                        if (how.contains("中毒")) poisoned = true;
                    }
                    if (m.optBoolean("saved")) playFx("使用解药", "⚗");
                    if (wolfKill) playFx("狼刀淘汰", "🗡");
                    else if (poisoned) playFx("使用毒药", "☠");
                    else playFx("出局公告", "🏚");
                }
                if ((dead == null || dead.length() == 0) && m.optBoolean("saved"))
                    playFx("使用解药", "⚗");
                break;
            }
            case "speech": {
                JSONObject so = m.optJSONObject("speechOrder");
                String desc = so == null ? "依次发言" : so.optString("text", "依次发言");
                txtNotice.setText("第 " + day + " 天 · " + desc);
                if (isHost) btnStart.setText("开始");
                addChat("📢 " + desc + "；狼人可在投票前自爆。");
                if (!voice.isMicEnabled()) toast("发言阶段：需要说话请自己点麦克风开麦");
                showSuicideButtonIfWolf(day);
                break;
            }
            case "vote":
                txtNotice.setText("第 " + day + " 天 · 投票\n🗳 开始投票放逐");
                voteCount = 0;
                refreshVoteCount();
                if (isHost) btnStart.setText("开票");
                break;
            case "exiled": {
                JSONObject ex = m.optJSONObject("exiled");
                txtNotice.setText(ex == null ? "平票 · 无人出局" : "🗳 放逐结果");
                // 身份留到终局统一公布，这里只显示出局者（旁观者也在看）
                addChat(ex == null ? "平票或全员弃票，今天无人出局。"
                        : "🗳 " + ex.optString("name") + " 被放逐，身份暂不公布");
                playFx("白天出局的人", "⛓");
                showVoteCard(m.optJSONArray("detail"), ex);
                break;
            }
            case "gameover": {
                lastReveal = m.optJSONArray("reveal");
                String winner = m.optString("winner");
                txtNotice.setText("abort".equals(winner) ? "⏹ 对局提前结束 · 身份公布"
                        : ("wolf".equals(winner) ? "🐺 狼人获胜" : "🌙 好人获胜"));
                if (!m.optString("reason", "").isEmpty()) addChat("🏁 " + m.optString("reason"));
                showGameOver(m);
                break;
            }
            default: break;
        }
        updateControls();
        updateSeats(lastPlayers, lastSeats, phase);
        refreshWaitBar();
    }

    private void showSuicideButtonIfWolf(int day) {
        findViewById(R.id.btnSuicide).setVisibility(
                "werewolf".equals(myRole) && !isDead(myId) ? View.VISIBLE : View.GONE);
        if ("werewolf".equals(myRole)) txtNotice.setText("第 " + day + " 天 · 发言\n🎙 发言中（狼人可自爆）");
    }

    private void showPrompt(JSONObject m) {
        String act = m.optString("act");
        String hint = m.optString("hint");
        JSONArray targets = m.optJSONArray("targets");
        // 女巫专用：今晚被袭击者 id（JSON null 要显式处理，否则会变成空串）
        mVictimId = m.isNull("victim") ? null : m.optString("victim");
        if (mVictimId != null && mVictimId.isEmpty()) mVictimId = null;
        promptDeadline = m.optLong("deadline");
        dismissPrompt();
        giftPanel.setVisibility(View.GONE);
        wolfPanel.setVisibility(View.GONE);

        if ("lastword".equals(act)) {
            // 遗言：底部输入框本来就在屏幕上，行动条只做提示，不弹窗
            pendingAct = "lastword";
            pendingSkipMode = "lastword";
            actionBar.setVisibility(View.VISIBLE);
            witchBar.setVisibility(View.GONE);
            actionTitle.setText("发表遗言");
            actionIcon.setText("💬");
            actionHint.setText("在下方输入框写下遗言，点 ➤ 发送");
            actionSkip.setText("放弃");
            edtChat.requestFocus();
            refreshWaitBar();
            return;
        }
        if ("witch".equals(act)) { showWitchPrompt(hint, targets); return; }

        bindTargetsBySeat(targets);
        pendingAct = act;
        pendingSkipMode = "vote".equals(act) ? "vote" : "action";
        actionBar.setVisibility(View.VISIBLE);
        witchBar.setVisibility(View.GONE);
        actionTitle.setText(actionTitleOf(act));
        actionIcon.setText(actionIconOf(act));
        actionHint.setText("提示：点击玩家头像选择目标");
        actionSkip.setText("vote".equals(act) ? "弃票" : "放弃");
        highlightTargets();
        refreshWaitBar();
    }

    private String actionTitleOf(String act) {
        if ("check".equals(act)) return "选择查验目标（预言家）";
        if ("kill".equals(act)) return "选择淘汰目标（狼人）";
        if ("vote".equals(act)) return "选择放逐对象";
        if ("hunt".equals(act)) return "选择开枪目标（猎人）";
        return hintTitle(act);
    }

    private String hintTitle(String act) {
        return TextUtils.isEmpty(act) ? "选择目标" : act;
    }

    /** 可点目标按座位号入数组：点屏幕上的座位就能直接提交 */
    private void bindTargetsBySeat(JSONArray targets) {
        Arrays.fill(targetIdsBySeat, null);
        if (targets == null) return;
        for (int i = 0; i < targets.length(); i++) {
            JSONObject t = targets.optJSONObject(i);
            if (t == null) continue;
            int seat = t.optInt("seat", 0);
            if (seat >= 1 && seat <= 9) targetIdsBySeat[seat - 1] = t.optString("id");
        }
    }

    private void highlightTargets() {
        for (int i = 0; i < 9; i++) {
            if (seats[i] == null) continue;
            boolean pickable = targetIdsBySeat[i] != null && !targetIdsBySeat[i].isEmpty();
            seats[i].setBackgroundResource(pickable ? R.drawable.ww_seat_target : 0);
        }
    }

    private String actionIconOf(String act) {
        if ("check".equals(act)) return "🔍";
        if ("kill".equals(act)) return "🔪";
        if ("vote".equals(act)) return "🗳";
        if ("hunt".equals(act)) return "🔫";
        return "👉";
    }

    private void onActionSkip() {
        String mode = pendingSkipMode;
        clearActionUI();
        if ("vote".equals(mode)) {
            JSONObject e = new JSONObject();
            try { e.put("t", "ww_vote"); e.put("target", "skip"); }
            catch (Exception ignored) { }
            Net.get().send(e);
            promptDeadline = 0;
            txtCountdown.setText("");
        } else if ("witch".equals(mode)) {
            witchSkip();
        } else if ("lastword".equals(mode)) {
            // 不能只改本地文案：服务端和同局玩家都必须知道死者放弃发言。
            // 走 normal ww_speak 发一条公开标记，服务端广播 kind=lastword，
            // 12 秒 timer 仍照常推进阶段，不影响裁判时序。
            JSONObject e = new JSONObject();
            try { e.put("t", "ww_speak"); e.put("text", "（放弃遗言）"); }
            catch (Exception ignored) { }
            Net.get().send(e);
            txtNotice.setText("已放弃遗言");
        } else if (mode != null) {
            sendAction(mode, "skip");
        }
    }

    /** 女巫：屏幕三个大按钮，一点即执行；毒人时再点座位 */
    private void showWitchPrompt(String hint, JSONArray targets) {
        bindTargetsBySeat(targets);
        pendingAct = "witch";
        pendingSkipMode = "witch";
        witchPoisonMode = false;
        actionBar.setVisibility(View.GONE);
        witchBar.setVisibility(View.VISIBLE);
        btnWitchSave.setVisibility(mVictimId != null ? View.VISIBLE : View.GONE);
        for (int i = 0; i < 9; i++) if (seats[i] != null) seats[i].setBackgroundResource(0);
        txtNotice.setText("🧙 " + hint + " · 点一个按钮");
        refreshWaitBar();
    }

    private void witchSave() {
        JSONObject e = new JSONObject();
        try { e.put("t", "ww_action"); e.put("act", "witch"); e.put("save", true); }
        catch (Exception ignored) { }
        Net.get().send(e);
        clearActionUI();
        promptDeadline = 0;
        txtCountdown.setText("");
    }

    private void witchPoisonSelect() {
        witchPoisonMode = true;
        witchBar.setVisibility(View.GONE);
        actionBar.setVisibility(View.VISIBLE);
        actionTitle.setText("选择毒药目标（女巫）");
        actionIcon.setText("☠");
        actionHint.setText("提示：点击玩家头像选择目标");
        actionSkip.setText("不用药");
        pendingSkipMode = "witch";
        highlightTargets();
        refreshWaitBar();
    }

    private void witchSkip() {
        JSONObject e = new JSONObject();
        try { e.put("t", "ww_action"); e.put("act", "witch"); }
        catch (Exception ignored) { }
        Net.get().send(e);
        clearActionUI();
        promptDeadline = 0;
        txtCountdown.setText("");
    }
    private String mVictimId = null;

    private void sendAction(String act, String target) {
        JSONObject e = new JSONObject();
        try {
            if ("hunt".equals(act)) { e.put("t", "ww_hunt"); }
            else { e.put("t", "ww_action"); e.put("act", act); }
            e.put("target", target);
        } catch (Exception ignored) { }
        Net.get().send(e);
        promptDeadline = 0;
        txtCountdown.setText("");
    }

    private void disarmConfirm() {
        if (armedView instanceof TextView && armedOriginal != null)
            ((TextView) armedView).setText(armedOriginal);
        armedView = null;
        armedUntil = 0;
        armedOriginal = null;
    }

    /** 二连击确认：第一次点按钮变成"再点确认"，5 秒内再点才执行 */
    private boolean armConfirm(View v, String confirmText, Runnable action) {
        long now = System.currentTimeMillis();
        if (armedView == v && now <= armedUntil) {
            disarmConfirm();
            action.run();
            return true;
        }
        disarmConfirm();
        armedView = v;
        armedUntil = now + 5000;
        if (v instanceof TextView) {
            armedOriginal = ((TextView) v).getText().toString();
            ((TextView) v).setText(confirmText);
        }
        toast("再点一次确认");
        return false;
    }

    // ------------------------------------------------ 参考图版式：卡片 / 特效 / 票型
    private void popOkBind() {
        findViewById(R.id.popOk).setOnClickListener(v -> hidePopCard());
        popCard.setOnClickListener(v -> hidePopCard());
        voteCard.setOnClickListener(v -> voteCard.setVisibility(View.GONE));
        findViewById(R.id.voteClose).setOnClickListener(v -> voteCard.setVisibility(View.GONE));
        findViewById(R.id.voteDetail).setOnClickListener(v -> {
            voteDetailOn = !voteDetailOn;
            voteText.setText(voteDetailOn ? voteFull : voteBrief);
            ((Button) findViewById(R.id.voteDetail)).setText(voteDetailOn ? "收起详情" : "查看详情");
        });
        fxOverlay.setOnClickListener(v -> {
            fxSeq++;
            fxPlaying = false;
            fxOverlay.setVisibility(View.GONE);
            nextFx();
        });
    }

    /** 身份卡 / 提示卡：橙色标签 + 蓝色卡片 + 单个确定按钮 */
    private void showPopCard(String tab, String icon, String name, String text) {
        popTab.setText(tab);
        if (TextUtils.isEmpty(icon)) {
            popIcon.setVisibility(View.GONE);
        } else {
            popIcon.setVisibility(View.VISIBLE);
            popIcon.setText(icon);
        }
        if (TextUtils.isEmpty(name)) {
            popName.setVisibility(View.GONE);
        } else {
            popName.setVisibility(View.VISIBLE);
            popName.setText(name);
        }
        popText.setText(text);
        popCard.setVisibility(View.VISIBLE);
        actionBar.setVisibility(View.GONE);
        witchBar.setVisibility(View.GONE);
        ruleCard.setVisibility(View.GONE);
        voteCard.setVisibility(View.GONE);
        giftPanel.setVisibility(View.GONE);
        wolfPanel.setVisibility(View.GONE);
        waitBar.setVisibility(View.GONE);
    }

    private void hidePopCard() {
        popCard.setVisibility(View.GONE);
        if (pendingTipRole != null) {
            String role = pendingTipRole;
            pendingTipRole = null;
            showRoleTip(role);
        }
    }

    /** 开局提示卡：身份卡点确定后紧接着出现，触屏只需再点一次 */
    private void showRoleTip(String role) {
        String tip;
        switch (role == null ? "" : role) {
            case "werewolf":
                tip = "作为【狼人】，夜晚与队友统一意见选择袭击目标。你能在自己的界面与队友打字、开语音密聊；白天隐藏身份，别让【好人】阵营从发言里找出你。";
                break;
            case "seer":
                tip = "作为【预言家】，你会是【狼人】阵营最优先攻击的目标，所以你要把自己查验到的身份信息及时传递给【好人】阵营！";
                break;
            case "witch":
                tip = "作为【女巫】，需要在适当的时机使用自己的两瓶药，能有效的帮助【好人】阵营取得优势！";
                break;
            case "hunter":
                tip = "作为【猎人】，要谨慎判断其他玩家的身份。当你使用技能时，正确或错误的选择将产生差异巨大的影响！";
                break;
            default:
                tip = "作为【平民】，一定要大胆投票，积极发言，让其他【好人】阵营的玩家认可你的身份，这样才有助于你们找出【狼人】玩家哦！";
                break;
        }
        showPopCard("提示", "❕", "", tip);
    }

    /** 全屏技能特效：进队列依次播放，每个约 2 秒，点屏幕跳过当前一个 */
    private void playFx(String title, String icon) {
        synchronized (fxQueue) {
            if (fxPlaying && title.contentEquals(fxTitle.getText())) return;
            for (String[] q : fxQueue) if (title.equals(q[0])) return;
            fxQueue.add(new String[]{title, icon});
        }
        if (!fxPlaying) nextFx();
    }

    private void nextFx() {
        String[] item;
        synchronized (fxQueue) { item = fxQueue.poll(); }
        if (item == null) { fxPlaying = false; fxOverlay.setVisibility(View.GONE); return; }
        fxPlaying = true;
        final int seq = ++fxSeq;
        fxTitle.setText(item[0]);
        fxIcon.setText(item[1]);
        fxOverlay.setVisibility(View.VISIBLE);
        fxOverlay.clearAnimation();
        fxOverlay.startAnimation(AnimationUtils.loadAnimation(this, R.anim.ww_fx_show));
        handler.postDelayed(() -> {
            if (seq != fxSeq) return;
            fxOverlay.startAnimation(AnimationUtils.loadAnimation(this, R.anim.ww_fx_fade));
            handler.postDelayed(() -> {
                if (seq != fxSeq) return;
                fxOverlay.setVisibility(View.GONE);
                nextFx();
            }, 400);
        }, 2000);
    }

    private String actionActorLabel() {
        String act = pendingAct;
        if ("kill".equals(act)) return "狼人";
        if ("check".equals(act)) return "预言家";
        if ("hunt".equals(act)) return "猎人";
        if ("vote".equals(act)) return "放逐投票";
        if ("witch".equals(act)) return "女巫";
        return "行动";
    }

    /** 夜晚等待态：只有轮到别人时才显示“其他玩家行动中” */
    private void refreshWaitBar() {
        if (waitBar == null) return;
        boolean acting = actionBar.getVisibility() == View.VISIBLE
                || witchBar.getVisibility() == View.VISIBLE;
        boolean show = "night".equals(phase) && !acting && popCard.getVisibility() != View.VISIBLE;
        waitBar.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    /** 放逐结果：按目标聚合票型，参考图格式【目标】←【投票人】 */
    private void showVoteCard(JSONArray detail, JSONObject exiled) {
        Map<String, List<String>> groups = new LinkedHashMap<>();
        if (detail != null) {
            for (int i = 0; i < detail.length(); i++) {
                JSONObject d = detail.optJSONObject(i);
                if (d == null) continue;
                String target = d.optString("target", "弃票");
                String voter = d.optString("name", "?");
                List<String> list = groups.get(target);
                if (list == null) { list = new ArrayList<>(); groups.put(target, list); }
                list.add(voter);
            }
        }
        StringBuilder brief = new StringBuilder("放逐投票结果\n\n");
        StringBuilder full = new StringBuilder(brief);
        for (Map.Entry<String, List<String>> e : groups.entrySet()) {
            brief.append("【").append(e.getKey()).append("】 ← ");
            for (String voter : e.getValue()) brief.append("【").append(voter).append("】");
            brief.append("\n");
            for (String voter : e.getValue()) {
                full.append("  ").append(voter).append(" → ").append(e.getKey()).append("\n");
            }
        }
        String result = exiled == null ? "平票或全员弃票，今天无人出局。"
                : "投票结果：【" + exiled.optString("name")
                + "】号玩家被放逐，接下来请发表放逐遗言…";
        brief.append("\n").append(result);
        full.append("\n").append(result);
        voteBrief = brief.toString();
        voteFull = full.toString();
        voteDetailOn = false;
        voteText.setText(voteBrief);
        ((Button) findViewById(R.id.voteDetail)).setText("查看详情");
        voteCard.setVisibility(View.VISIBLE);
    }

    /** 屏幕内信息卡：身份/规则/终局都用它，点关闭即可 */
    private void showCard(String title, String text) {
        cardTitle.setText(title);
        cardText.setText(text);
        ruleCard.setVisibility(View.VISIBLE);
        popCard.setVisibility(View.GONE);
        voteCard.setVisibility(View.GONE);
        actionBar.setVisibility(View.GONE);
        witchBar.setVisibility(View.GONE);
        giftPanel.setVisibility(View.GONE);
        wolfPanel.setVisibility(View.GONE);
        waitBar.setVisibility(View.GONE);
    }

    /** 行动条/高亮一起收起，任何阶段切换都不会留下旧的可点状态 */
    private void clearActionUI() {
        pendingAct = null;
        pendingSkipMode = null;
        witchPoisonMode = false;
        Arrays.fill(targetIdsBySeat, null);
        if (actionBar != null) actionBar.setVisibility(View.GONE);
        if (witchBar != null) witchBar.setVisibility(View.GONE);
        for (int i = 0; i < 9; i++) if (seats[i] != null) seats[i].setBackgroundResource(0);
        refreshWaitBar();
    }

    private void dismissPrompt() {
        clearActionUI();
        promptDeadline = 0;
    }

    private boolean isDead(String id) {
        for (int i = 0; i < 9; i++) {
            if (avatars[i].getTag() instanceof String && avatars[i].getTag().equals(id))
                return names[i].getText().toString().contains("出局");
        }
        return false;
    }

    // ---------------------------------------------------------------- 座位渲染
    private void updateSeats(JSONArray ps, JSONArray seatArr, String ph) {
        if (ps == null && seatArr == null) return;
        // 座位快照刷新不熄灭正在说话的人
        String[] speakingIds = new String[9];
        boolean[] speakingFlags = new boolean[9];
        for (int i = 0; i < 9; i++) {
            speakingIds[i] = avatars[i].getTag() instanceof String ? (String) avatars[i].getTag() : null;
            speakingFlags[i] = speaking[i];
        }
        if (seatArr != null) lastSeats = seatArr;
        if (ps != null) lastPlayers = ps;
        if (!TextUtils.isEmpty(ph)) phase = ph;
        for (int i = 0; i < 9; i++) {
            // 换座后光圈按玩家 id 重新归属，绝不能留在旧座位上空亮
            speaking[i] = false;
            resetSeat(i);
            if ("lobby".equals(phase) || "gameover".equals(phase))
                names[i].setText("空位 · 点击上麦");
        }
        // 麦位占用：房间里的人数可能远多于 9，只有坐上麦位的人参与
        seatedCount = 0;
        isSeat1 = false;
        if (seatArr != null) {
            for (int i = 0; i < seatArr.length(); i++) {
                JSONObject s = seatArr.optJSONObject(i);
                if (s == null) continue;
                String id = s.optString("id");
                if (TextUtils.isEmpty(id)) continue;
                int seat = s.optInt("seat", i + 1);
                if (seat < 1 || seat > 9) continue;
                int idx = seat - 1;
                String name = s.optString("name");
                String av = s.optString("avatar", "");
                applySeatAvatar(idx, id, name, av);
                avatars[idx].setTag(id);
                for (int k = 0; k < 9; k++) {
                    if (speakingFlags[k] && id.equals(speakingIds[k])) { speaking[idx] = true; break; }
                }
                names[idx].setText(name + "（点击下麦）");
                badges[idx].setText(String.valueOf(seat));
                seatedCount++;
                if (seat == 1 && id.equals(myId)) isSeat1 = true;
                if (id.equals(hostId)) crowns[idx].setVisibility(View.VISIBLE);
            }
        }
        // 玩家状态覆盖：存活/准备/出局/结算公开身份
        if (ps != null) {
            for (int i = 0; i < ps.length(); i++) {
                JSONObject p = ps.optJSONObject(i);
                if (p == null) continue;
                int seat = p.optInt("seat", 0);
                int idx = seat >= 1 && seat <= 9 ? seat - 1 : -1;
                if (idx < 0) continue;
                String id = p.optString("id"), name = p.optString("name");
                boolean alive = p.optBoolean("alive", true);
                aliveFlags[idx] = alive;
                boolean isHostSeat = p.optBoolean("isHost") || id.equals(hostId);
                boolean isReady = p.optBoolean("ready");
                // 头像保持全局一致；真人用服务端头像，AI 用稳定彩色角色头像
                String av = p.optString("avatar", "");
                applySeatAvatar(idx, id, name, av);
                avatars[idx].setTag(id);
                names[idx].setText(name);
                names[idx].setAlpha(alive ? 1f : 0.5f);
                avatars[idx].setAlpha(alive ? 1f : 0.62f);
                // 出局灰度（设计稿 filter: grayscale(1) brightness(.62)）
                if (avatars[idx].getBackground() != null) {
                    if (alive) avatars[idx].getBackground().clearColorFilter();
                    else avatars[idx].getBackground().setColorFilter(new android.graphics.ColorMatrixColorFilter(
                            new float[]{0.30f, 0.59f, 0.11f, 0, 0, 0.30f, 0.59f, 0.11f, 0, 0,
                                    0.30f, 0.59f, 0.11f, 0, 0, 0, 0, 0, 1, 0}));
                }
                avatars[idx].setTextColor(alive ? 0xFFFFFFFF : 0x88FFFFFF);
                crowns[idx].setVisibility(isHostSeat ? View.VISIBLE : View.GONE);
                mics[idx].setVisibility(alive && isReady ? View.VISIBLE : View.GONE);
                if (statuses[idx] != null) {
                    String st;
                    int color;
                    if (!alive) { st = "已出局"; color = 0xFFFF7A9C; }
                    else if (id.equals(myId)) { st = "你 · " + seat + "号"; color = 0xFF38BDF8; }
                    else if (isHostSeat) { st = "房主"; color = 0xFFFFC978; }
                    else if (isReady) { st = "已准备"; color = 0xFF2DE2A8; }
                    else { st = "玩家"; color = 0xFF8A92B2; }
                    statuses[idx].setText(st);
                    statuses[idx].setTextColor(color);
                }
            }
        }
        // 座位角标：你 / 狼队友 / 出局 / 终局身份，按参考图贴在头像左下角
        for (int i = 0; i < 9; i++) {
            Object tag = avatars[i].getTag();
            if (!(tag instanceof String)) continue;
            String id = (String) tag;
            boolean alive = !names[i].getText().toString().contains("出局");
            String badge = null;
            int bg = R.drawable.ww_badge_you;
            // 出局：设计稿骷髅 + 灰度；我：设计稿蓝色星标
            if (!alive) { badge = "💀"; bg = R.drawable.ww_badge_out; }
            else if (id.equals(myId)) { badge = "★"; bg = R.drawable.ww_badge_you; }
            else if ("werewolf".equals(myRole) && wolfMateIds.contains(id)) {
                badge = "狼"; bg = R.drawable.ww_badge_wolf;
            } else if ("gameover".equals(phase) && lastReveal != null) {
                for (int k = 0; k < lastReveal.length(); k++) {
                    JSONObject r = lastReveal.optJSONObject(k);
                    if (r == null || r.optInt("seat", -1) != i + 1) continue;
                    String role = r.optString("role");
                    badge = "werewolf".equals(role) ? "狼"
                            : "seer".equals(role) ? "预" : "witch".equals(role) ? "巫"
                            : "hunter".equals(role) ? "猎" : "民";
                    bg = "werewolf".equals(role) ? R.drawable.ww_badge_wolf
                            : R.drawable.ww_badge_god;
                    break;
                }
            }
            if (badge != null) {
                roleBadges[i].setText(badge);
                roleBadges[i].setBackgroundResource(bg);
                roleBadges[i].setVisibility(View.VISIBLE);
            }
        }
        for (int i = 0; i < 9; i++) SpeakRing.set(rings[i], speaking[i]);
        updateControls();
        // 座位变化后同步圆盘存活数与顶栏存活标签
        if (!TextUtils.isEmpty(phase)) {
            int d = 0;
            try { d = lastPhaseDay; } catch (Exception ignored) { }
            refreshTableAndAlive(d);
        }
    }

    // 最近一次阶段的 day（座位刷新时同步圆盘用）
    private int lastPhaseDay = 0;
    // 投票进度（设计稿「投票 4/9」）
    private int voteCount = 0;

    private void refreshVoteCount() {
        TextView b = findViewById(R.id.btnVoteBar);
        if (b == null) return;
        b.setText("vote".equals(phase) ? "🗳 投票 " + voteCount + "/" + countAlive() : "🗳 投票");
    }

    /** 开局/结束按钮：权限与条件不满足时不显示，避免"随时能开、随时能关" */
    private void updateControls() {
        boolean canDecide = isHost || isSeat1;
        boolean playing = !"lobby".equals(phase) && !"gameover".equals(phase);
        btnStart.setVisibility(canDecide ? View.VISIBLE : View.GONE);
        btnEnd.setVisibility(canDecide && playing ? View.VISIBLE : View.GONE);
        if ("gameover".equals(phase)) btnStart.setText("再来一局");
        else if ("lobby".equals(phase)) btnStart.setText("开始");
        if ("lobby".equals(phase)) {
            txtNotice.setText(seatedCount >= 9 ? "已坐满 · 房主或1号麦位可开局"
                    : "等待上麦 · " + seatedCount + "/9 人，坐满才能开局");
        }
    }

    // ---------------------------------------------------------------- 弹窗
    private void showRoleCard(String role, String desc) {
        String server = TextUtils.isEmpty(desc) ? "" : desc + "\n\n";
        showPopCard("你的身份", roleIcon(role), roleName(role), server + roleDesc(role));
        pendingTipRole = role;
    }

    private void showGameOver(JSONObject m) {
        boolean wolfWin = "wolf".equals(m.optString("winner"));
        boolean abort = "abort".equals(m.optString("winner"));
        String title = abort ? "⏹ 对局提前结束 · 身份公布" : (wolfWin ? "🐺 狼人获胜" : "🌙 好人获胜");
        StringBuilder sb = new StringBuilder(abort ? "⏹ 对局提前结束，全部身份公布：\n\n"
                : (wolfWin ? "🐺 狼人获胜！\n\n" : "🌙 好人获胜！\n\n"));
        JSONArray reveal = m.optJSONArray("reveal");
        if (reveal != null) {
            for (int i = 0; i < reveal.length(); i++) {
                JSONObject r = reveal.optJSONObject(i);
                if (r != null) sb.append(r.optInt("seat")).append("号 ")
                        .append(r.optString("name")).append(" — ")
                        .append(roleName(r.optString("role")))
                        .append(r.optBoolean("alive") ? "（存活）" : "（出局）").append("\n");
            }
        }
        addChat(sb.toString());
        showCard(title, sb.toString());
        updateSeats(lastPlayers, lastSeats, phase);
        // 房主/1号位底部按钮直接变成"再来一局"，一点即开局
        if (isHost || isSeat1) {
            btnStart.setVisibility(View.VISIBLE);
            btnStart.setText("再来一局");
        }
    }

    private void showRules() {
        String rules =
                "【游戏人数】9 人\n" +
                "【角色配置】1 预言家 / 1 女巫 / 1 猎人 / 3 狼人 / 3 村民\n\n" +
                "【胜利条件】狼人杀死所有神职或所有村民即胜；好人放逐所有狼人即胜。\n\n" +
                "【角色简介】\n" +
                "🐺 狼人：夜晚可袭击一名玩家（可自刀）；白天隐藏身份、误导好人。\n" +
                "👤 村民：夜晚无技能；白天靠发言推理投票。\n" +
                "🔮 预言家：夜晚查验一人是「好人」还是「狼人」。\n" +
                "🧪 女巫：解药救活被袭者，毒药毒死任意玩家；各一次，同晚只能用一瓶，可自救。\n" +
                "🔫 猎人：被狼人杀害或被投票处决时可开枪带走一人；被毒死则不能开枪。\n\n" +
                "【狼人密语】狼人拥有专属密语面板：队友之间打字互相可见，其他人（含旁观者）看不到；夜晚自动接通狼人私密语音，天亮自动断开。麦克风始终由本人手动开启。\n\n" +
                "【流程】夜晚狼人→预言家→女巫；天亮公布死者、遗言、发言、投票，昼夜交替直到结束。狼人可在投票前自爆立刻入夜。\n\n" +
                "【常用语】金水=查验为好人的玩家；查杀=查验为狼人；银水=女巫救过的人；对跳=争夺同一神职；自刀=狼人刀自己；扛刀=充当被刀目标。";
        showCard("狼人杀规则", rules);
    }

    private String roleName(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "狼人";
            case "seer": return "预言家";
            case "witch": return "女巫";
            case "hunter": return "猎人";
            default: return "平民";
        }
    }
    private String roleIcon(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "🐺";
            case "seer": return "🧙";
            case "witch": return "🧙‍♀️";
            case "hunter": return "🤠";
            default: return "🧑‍🌾";
        }
    }
    private String roleDesc(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "狼人属于【狼人】阵营，夜晚与队友统一意见袭击一名玩家（可自刀）；白天隐藏身份，误导好人。";
            case "seer": return "预言家属于【好人】阵营，每晚可以查验一名玩家的身份。预言家的目标是找出全部狼人，并带领【好人】阵营的玩家把【狼人】全部投票放逐出局。";
            case "witch": return "女巫属于【好人】阵营，她拥有两瓶药水，每晚最多可以使用一瓶药水。使用解药可以拯救当晚被狼人淘汰的玩家，毒药可以淘汰一名玩家。";
            case "hunter": return "猎人属于【好人】阵营，猎人在被淘汰时，可以选择任意一名存活的玩家一起被淘汰。不过猎人被【女巫】毒药淘汰时，无法发动这个技能。";
            default: return "平民属于【好人】阵营，没有特殊技能。平民需要分辨出狼人，并把他们全部放逐出局来获胜。";
        }
    }

    @Override public void onOpen() {
        // 断线重连后服务端已不记得我的阶段/座位上下文，主动重拉一次，避免界面停在旧状态
        if (Net.get().didRehello()) { send("ww_state", null); send("room_seats", null); }
    }
    @Override public void onClosed(String reason) { toast("与服务器断开"); }
    @Override public void onError(String reason) { toast("网络错误: " + reason); }

    @Override protected void onResume() {
        super.onResume();
        voice.setSpeakingListener(speakingCb);
    }

    @Override protected void onPause() {
        super.onPause();
        voice.setSpeakingListener(null);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        Net.get().removeListener(this);
        // 一次性撤掉 tick、二次确认倒计时、特效队列等所有延迟任务；
        // 这些 Runnable 都持有 Activity/View，逐个漏掉任何一个都会泄漏已销毁页面。
        handler.removeCallbacksAndMessages(null);
        fxSeq++; // 让在飞的特效回调因 seq 失配直接返回
        if (fxOverlayGlobal != null) fxOverlayGlobal.destroy();
        GiftManager.get().setListener(null); // 避免礼物回执回调到已销毁页面
        voice.setSpeakingListener(null);
        voice.setSpeakingChannel("room");
        voice.closeChannel("wolf");
        dismissPrompt();
        if (tts != null) { tts.stop(); tts.shutdown(); }
        if (WerewolfVoice.get() != null) WerewolfVoice.get().shutdown();
    }
}
