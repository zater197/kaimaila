package com.kaimaila.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.speech.tts.TextToSpeech;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.LayoutInflater;
import android.view.View;
import android.view.animation.AnimationUtils;
import android.widget.FrameLayout;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.GridView;
import android.widget.ImageButton;
import android.widget.ImageView;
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
 * 狼人杀房间（6~12 人动态局，含守卫与警长竞选）
 * 视觉：紫色夜空 + 狼影圆月 + 环形座位 + 中心大圆显示板
 * 规则：服务器权威裁判；客户端只负责展示身份、操作面板、聊天与投票。
 */
public class WerewolfActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    private static final String[] GIFT_NAMES = {
            "🐻 熊熊曲奇", "🍵 小花杯", "🌈 彩虹云朵", "🍔 汉堡", "🌙 月念星湫安", "👍 赞"
    };
    private static final String[] GIFT_EMOJI = {"🐻", "🍵", "🌈", "🍔", "🌙", "👍"};
    private static final int MAX_SEATS = 12;

    private TextView txtRoomName, txtNotice, txtMyRole, txtCountdown, txtChat, txtTableInfo;
    private View centerBoard;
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

    private final View[] seats = new View[MAX_SEATS];
    private final TextView[] avatars = new TextView[MAX_SEATS];
    private final TextView[] names = new TextView[MAX_SEATS];
    private final TextView[] statuses = new TextView[MAX_SEATS];
    private final TextView[] badges = new TextView[MAX_SEATS];
    private final TextView[] crowns = new TextView[MAX_SEATS];
    private final TextView[] mics = new TextView[MAX_SEATS];
    private final TextView[] emotions = new TextView[MAX_SEATS];
    private final ImageView[] deathMarkViews = new ImageView[MAX_SEATS];
    private final View[] rings = new View[MAX_SEATS];
    private final boolean[] speaking = new boolean[MAX_SEATS];
    private final String[] seatEmotionIds = new String[MAX_SEATS];
    private final long[] seatEmotionUntil = new long[MAX_SEATS];
    private final boolean[] aliveFlags = new boolean[MAX_SEATS];
    private final boolean[] badgeFlags = new boolean[MAX_SEATS];
    private final String[] deathMarks = new String[MAX_SEATS];

    /** 本地说话 → 我的座位光圈立即亮/灭；夜间狼人走私密频道 */
    private VoiceManager.SpeakingListener speakingCb;

    private String myId, myPublicId, myName, myRole, roomId, roomName, hostId;
    private int mySeat = -1;
    private int seatLimit = 9;
    private boolean isHost = false, ready = false, micOn = false;
    private boolean isSeat1 = false;
    private int seatedCount = 0;
    private VoiceManager voice;
    private String phase = "lobby";
    private int selectedGift = -1;
    /** 礼物接收者 uid；空串代表送全场。定向送礼选人后写入这里 */
    private String selectedGiftTo = "";
    /** 房间全体成员（含未上座的旁观者），定向送礼选人用；与座位快照分开维护 */
    private JSONArray lastRoomMembers;
    private long promptDeadline = 0;

    // 触屏优先：行动时点屏幕上的座位/大按钮即可，不再弹文字列表
    private View actionBar, witchBar, ruleCard;
    private TextView cardTitle, cardText;
    private TextView actionTitle, actionIcon, actionHint, actionSkip, actionTimer;
    private TextView witchTimer, waitBar;
    private Button btnWitchSave, btnWitchPoison, btnWitchSkip;

    // 参考图版式：身份卡 / 提示卡 / 投票结果卡 / 全屏技能特效
    private View popCard, voteCard, fxOverlay, gameResultOverlay;
    private TextView popTab, popIcon, popName, popText;
    private ImageView popRoleArt, gameResultArt, fxArt;
    private TextView gameResultTitle, gameResultRoster;
    private TextView voteText, fxIcon, fxTitle;
    private String voteBrief, voteFull;
    private boolean voteDetailOn = false;
    private final Queue<String[]> fxQueue = new LinkedList<>();
    private boolean fxPlaying = false;
    private int fxSeq = 0;
    private FxOverlay fxOverlayGlobal; // 礼物全屏特效 + 全服飘屏（与语音房统一表现）
    private int waitDot = 0;
    private final TextView[] roleBadges = new TextView[MAX_SEATS];
    private final Set<String> wolfMateIds = new HashSet<>();
    private JSONArray lastReveal = null;
    private String pendingAct = null;       // 等待点座位的行动
    private String pendingSkipMode = null;  // 跳过按钮该走哪条协议
    private boolean witchPoisonMode = false;
    private int badgeSignupDay = 0;

    // ---- 信息中心：让看得见的玩家知道「谁上警/警下、轮到谁、谁投了谁、票型历史」 ----
    private String speechOrderText = "";        // 发言顺序，如 3号➔5号➔1号
    private int currentSpeakerSeat = -1;        // 当前正在发言的座位（收到 ww_speech 时更新）
    private String liveVoteLine = "";           // 实时放逐票型：3→5 4→5 6→弃
    private String liveVoteTally = "";          // 实时票数：5号2票 3号1票
    private int liveVoteCount = 0, liveVoteTotal = 0;
    private String badgeVoteLine = "";          // 警徽票型
    private int badgeVoteCount = 0;
    private final boolean[] badgeOnSeat = new boolean[MAX_SEATS];   // 上警座位
    private final boolean[] badgeOffSeat = new boolean[MAX_SEATS];  // 警下座位
    private boolean badgeSignupKnown = false;
    private final StringBuilder voteHistoryText = new StringBuilder(); // 票型历史（回看）

    private final String[] targetIdsBySeat = new String[MAX_SEATS];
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
                if ("speech".equals(phase)) {
                    txtCountdown.setText(left > 0 ? left + "s 发言" : "发言结束");
                } else {
                    txtCountdown.setText(left > 0 ? left + " 秒内操作" : "操作时间到");
                }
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
        EdgeToEdgeHelper.apply(this);

        txtRoomName = findViewById(R.id.txtRoomName);
        txtNotice = findViewById(R.id.txtNotice);
        txtTableInfo = findViewById(R.id.txtTableInfo);
        centerBoard = findViewById(R.id.centerBoard);
        // 标准房不使用 AI 凑人数；AI 只应存在于明确标注的测试/陪玩模式，不能出现在正常验收房。
        View fillAi = findViewById(R.id.btnFillAI);
        if (fillAi != null) fillAi.setVisibility(View.GONE);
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
        popRoleArt = findViewById(R.id.popRoleArt);
        gameResultOverlay = findViewById(R.id.gameResultOverlay);
        gameResultArt = findViewById(R.id.gameResultArt);
        gameResultTitle = findViewById(R.id.gameResultTitle);
        gameResultRoster = findViewById(R.id.gameResultRoster);
        voteCard = findViewById(R.id.voteCard);
        voteText = findViewById(R.id.voteText);
        fxOverlay = findViewById(R.id.fxOverlay);
        fxIcon = findViewById(R.id.fxIcon);
        fxTitle = findViewById(R.id.fxTitle);
        fxArt = findViewById(R.id.fxArt);
        fxOverlayGlobal = new FxOverlay(this);
        popOkBind();
        witchBar = findViewById(R.id.witchBar);
        btnWitchSave = findViewById(R.id.btnWitchSave);
        btnWitchPoison = findViewById(R.id.btnWitchPoison);
        btnWitchSkip = findViewById(R.id.btnWitchSkip);
        setWitchButtonArt(btnWitchSave, R.drawable.ww_action_witch_save);
        setWitchButtonArt(btnWitchPoison, R.drawable.ww_action_witch_poison);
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
        myPublicId = getSharedPreferences("kaimaila", MODE_PRIVATE)
                .getString("publicId", TextUtils.isEmpty(Net.get().myPublicId) ? "" : Net.get().myPublicId);
        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();
        btnMic.setImageResource(micOn ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_delete);
        try {
            JSONObject room = new JSONObject(getIntent().getStringExtra("room"));
            room = room.optJSONObject("room") != null ? room.optJSONObject("room") : room;
            roomName = room.optString("name", "狼人杀房间");
            roomId = room.optString("id", "");
            hostId = room.optString("hostPublicId", room.optString("hostId", room.optString("host")));
            seatLimit = Math.max(6, Math.min(MAX_SEATS, room.optInt("seatLimit", 9)));
        } catch (Exception ignored) { }
        isHost = isMyUserToken(hostId);
        txtRoomName.setText(roomName);
        updateSeatLimitButton();
        btnStart.setVisibility(isHost ? View.VISIBLE : View.GONE);

        buildSeats();
        buildGiftPanel();

        findViewById(R.id.btnBack).setOnClickListener(v -> finish());
        // 正常房不显示凑人数入口。服务端仍保留测试协议，供内部联调专用，不进入用户路径。
        findViewById(R.id.btnVoteLog).setOnClickListener(v -> showVoteHistory());
        // 人数上限：点按钮弹出 6/9/12 人选择，不再靠循环点击猜
        findViewById(R.id.btnFind).setOnClickListener(v -> showSeatLimitPicker());
        findViewById(R.id.btnShare).setOnClickListener(v -> toast("房间号：" + roomId));
        // 表情：点选后作为一条发言发到公屏（不占麦克风，安静表达态度）
        findViewById(R.id.btnEmoji).setOnClickListener(v -> showEmojiPicker());
        btnMic.setOnClickListener(v -> {
            // 只由用户点击控制，任何阶段/轮次都不会自动开麦；
            // ZEGO 模式下必须同时同步 WebRTC 与 ZEGO 的静音状态，否则按钮说闭麦但 SDK 仍在采集。
            micOn = !micOn;
            voice.setMicEnabled(micOn);
            ZegoAudio.get(this).setMicEnabled(micOn);
            updateMicButton();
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
            if (seatedCount < seatLimit) { toast("需要 " + seatLimit + " 人上麦；房主可手动邀请 AI 陪玩"); return; }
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
            try {
                // 未开局：房间公聊；开局后：游戏内发言（服务端按阶段校验身份/死者）
                o.put("t", "lobby".equals(phase) ? "chat" : "ww_speak");
                o.put("text", text);
            } catch (Exception ignored) { }
            Net.get().send(o);
            edtChat.setText("");
        });
        findViewById(R.id.btnGift).setOnClickListener(v -> {
            giftPanel.setVisibility(giftPanel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
        });
        findViewById(R.id.btnGiftTarget).setOnClickListener(v -> showGiftTargetPicker());
        bindPerspectiveAndActions();
        findViewById(R.id.btnSendGift).setOnClickListener(v -> {
            if (selectedGift < 0) { toast("请先选择一个礼物"); return; }
            java.util.List<GiftManager.Gift> gs = GiftManager.get().gifts();
            if (selectedGift >= gs.size()) { toast("礼物列表加载中，请稍候"); return; }
            // 独立礼物协议：服务端权威定价 + 幂等 + 独立广播；to 为空即送全场
            GiftManager.get().sendGift(gs.get(selectedGift), selectedGiftTo, 1);
            toast(TextUtils.isEmpty(selectedGiftTo) ? "已送给全场" : "已定向送出");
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
                String toName = b.optString("toName");
                String line = "🎁 " + b.optString("fromName") + " 送给 "
                        + (TextUtils.isEmpty(toName) ? "全场" : toName) + " "
                        + b.optString("emoji") + " " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                addChat(line);
                // 礼物全屏特效与语音房统一：大 emoji + 礼物名 + 送出者→接收者 + 礼物主题色
                String sub = b.optString("fromName", "玩家") + " → "
                        + (toName.isEmpty() ? "全场" : toName) + " 送出 " + b.optString("name")
                        + (b.optInt("count", 1) > 1 ? " ×" + b.optInt("count") : "");
                fxOverlayGlobal.showGiftDetail(b, sub);
            }
        });
        GiftManager.get().requestCatalog();

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        initTts();
        // 内置法官语音优先；系统 TTS 只作为未内置文案的兜底
        WerewolfVoice.init(getApplicationContext());
        // 语音是本游戏的第一交互方式：进桌就准备好引擎，麦克风仍默认关闭
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.RECORD_AUDIO}, REQ_WOLF_MIC);
        } else {
            voice.start(TextUtils.isEmpty(myPublicId) ? myId : myPublicId);
            VoiceService.start(this);
            boolean zegoOn = ZegoAudio.get(this).start(roomId, myId, myName);
            if (zegoOn) {
                voice.stopLevelMonitorForExternal();
                // 进房只启动音频引擎，麦克风必须保持关闭，直到用户点击麦克风按钮。
                micOn = false;
                voice.setMicEnabled(false);
                ZegoAudio.get(this).setMicEnabled(false);
                updateMicButton();
            }
        }
        speakingCb = (on, level, channel) -> {
            if (mySeat < 1 || mySeat > MAX_SEATS) return;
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
        // ZEGO 启用时用自己的采集电平驱动同一套说话状态机：本地光圈 + voice_state 广播
        // 都走 voice 的 speakingCb，夜晚 wolf/silent 频道隔离也不会被绕过。
        ZegoAudio.get(this).setLevelListener(level -> {
            if (!ZegoAudio.get(WerewolfActivity.this).isStarted()) return;
            runOnUiThread(() -> voice.reportExternalSpeaking(level > 12, Math.round(level)));
        });
        // 请求当前座位快照（服务器若已在狼人杀房间会回 ww_seats）
        send("ww_state", null);
        handler.post(tick);
    }

    @Override public void onRequestPermissionsResult(int code, @NonNull String[] perms,
                                                     @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_WOLF_MIC && results.length > 0
                && results[0] == PackageManager.PERMISSION_GRANTED) {
            voice.start(TextUtils.isEmpty(myPublicId) ? myId : myPublicId);
            VoiceService.start(this);
            boolean zegoOn = ZegoAudio.get(this).start(roomId, myId, myName);
            if (zegoOn) {
                voice.stopLevelMonitorForExternal();
                // 获取权限后仍保持闭麦；采集/推流必须由用户主动点击控制。
                micOn = false;
                voice.setMicEnabled(false);
                ZegoAudio.get(this).setMicEnabled(false);
                updateMicButton();
            }
        }
        else if (code == REQ_WOLF_MIC) {
            toast("没有麦克风权限，狼人夜间只能用文字密语");
            // 权限被拒后仍要同步一次身份/阶段，避免界面停在错误状态
            send("ww_state", null);
        }
    }

    /**
     * 身份相关区块的统一显隐：未发身份一律不显示；发身份后只显示本人身份的那一个面板。
     * 彻底移除“视角切换”演示能力——真实对局中玩家只该看到自己的身份与功能。
     */
    private void applyIdentityVisibility() {
        boolean hasRole = !TextUtils.isEmpty(myRole);
        int[][] rolePanels = {
            {R.id.seerPanel}, {R.id.wolfPanel}, {R.id.witchPanel},
            {R.id.hunterPanel}, {R.id.civPanel}
        };
        String[] panelRoles = {"seer", "werewolf", "witch", "hunter", "villager"};
        for (int i = 0; i < panelRoles.length; i++) {
            View p = findViewById(rolePanels[i][0]);
            if (p != null) p.setVisibility(hasRole && panelRoles[i].equals(myRole) ? View.VISIBLE : View.GONE);
        }
        if (myRoleCard != null) myRoleCard.setVisibility(hasRole ? View.VISIBLE : View.GONE);
        View perspRow = findViewById(R.id.perspRow);
        if (perspRow != null) perspRow.setVisibility(View.GONE); // 视角切换器：真实对局永不显示
        View privateNotice = findViewById(R.id.privateNoticeTx);
        if (privateNotice != null && !hasRole) privateNotice.setVisibility(View.GONE);
    }

    private void bindPerspectiveAndActions() {
        // 身份面板不再由“视角切换按钮”驱动；这些按钮已隐藏，仅保留空实现避免空指针
        View seerPanel = findViewById(R.id.seerPanel);
        View wPanel = findViewById(R.id.wolfPanel);
        View witchP = findViewById(R.id.witchPanel);
        View hunterP = findViewById(R.id.hunterPanel);
        View civP = findViewById(R.id.civPanel);

        View pSeer = findViewById(R.id.perspSeer);
        View pWolf = findViewById(R.id.perspWolf);
        View pWitch = findViewById(R.id.perspWitch);
        View pHunter = findViewById(R.id.perspHunter);
        View pCiv = findViewById(R.id.perspCiv);

        View[] pBtns = {pSeer, pWolf, pWitch, pHunter, pCiv};
        View[] pPanels = {seerPanel, wPanel, witchP, hunterP, civP};

        for (int i = 0; i < pBtns.length; i++) {
            final int idx = i;
            if (pBtns[i] != null) {
                pBtns[i].setOnClickListener(v -> {
                    for (int j = 0; j < pPanels.length; j++) {
                        if (pPanels[j] != null) pPanels[j].setVisibility(j == idx ? View.VISIBLE : View.GONE);
                        if (pBtns[j] != null) {
                            if (j == idx) {
                                pBtns[j].setBackgroundResource(R.drawable.bg_cat_on);
                                ((TextView) pBtns[j]).setTextColor(0xFF04231A);
                            } else {
                                pBtns[j].setBackgroundResource(R.drawable.bg_cat_off);
                                ((TextView) pBtns[j]).setTextColor(getResources().getColor(R.color.txt));
                            }
                        }
                    }
                });
            }
        }

        View flowBtn = findViewById(R.id.wwFlowBtn);
        if (flowBtn != null) {
            flowBtn.setOnClickListener(v -> {
                if ("ready".equals(phase) || "waiting".equals(phase)) {
                    if (isHost || isSeat1) send("ww_start", null);
                    else toast("点上方【准备】参与开局");
                } else if ("speech".equals(phase)) {
                    send("ww_begin_vote", null);
                } else {
                    toast("阶段自动推进中");
                }
            });
        }
        View explodeBtn = findViewById(R.id.wwExplodeBtn);
        if (explodeBtn != null) {
            explodeBtn.setOnClickListener(v -> {
                if ("werewolf".equals(myRole)) armConfirm(v, "再点确认自爆", () -> send("ww_suicide", null));
                else toast("只有狼人能自爆");
            });
        }
        View hunterBtn = findViewById(R.id.wwHunterBtn);
        if (hunterBtn != null) {
            hunterBtn.setOnClickListener(v -> {
                if ("hunter".equals(myRole)) toast("出局时会自动触发开枪动作");
                else toast("只有猎人出局时可开枪");
            });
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
            String id = publicToken(mate);
            if (isMyUserToken(id)) continue;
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

    private void updateSeatLimitButton() {
        View b = findViewById(R.id.btnFind);
        TextView roomSub = findViewById(R.id.txtRoomSub);
        if (b instanceof TextView) ((TextView) b).setText(seatLimit + "人局 ▾");
        if (roomSub != null) roomSub.setText(seatLimit + " 人局 · 积分场");
    }

    /**
     * 礼物面板点外部关闭：面板可见时，触摸落在面板矩形之外就收起。
     * 不用全屏遮罩，避免挡住公屏和座位；面板内的 grid/按钮正常响应。
     */
    @Override public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev.getAction() == MotionEvent.ACTION_DOWN && giftPanel != null
                && giftPanel.getVisibility() == View.VISIBLE) {
            int[] loc = new int[2];
            giftPanel.getLocationOnScreen(loc);
            float x = ev.getRawX(), y = ev.getRawY();
            if (x < loc[0] || x > loc[0] + giftPanel.getWidth()
                    || y < loc[1] || y > loc[1] + giftPanel.getHeight()) {
                giftPanel.setVisibility(View.GONE);
                selectedGift = -1;
                selectedGiftTo = "";
                updateGiftTargetButton();
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    private int indexOfLimit(int n) { return n <= 6 ? 0 : (n <= 9 ? 1 : 2); }

    /** 人数上限选择器：明确列出 6/9/12 人局，房主在准备阶段可随时切换 */
    private void showSeatLimitPicker() {
        if (!isHost) { toast("只有房主能切换人数上限"); return; }
        if (!"lobby".equals(phase) && !"gameover".equals(phase)) {
            toast("对局中不能切换人数上限，结束本局后再改"); return;
        }
        final int[] limits = {6, 9, 12};
        String[] labels = {"6 人局", "9 人局", "12 人局"};
        // 锚定在人数按钮下方的真·下拉菜单（不是居中对话框），点空白自动收起
        View anchor = findViewById(R.id.btnFind);
        android.widget.ListPopupWindow popup = new android.widget.ListPopupWindow(this);
        popup.setAnchorView(anchor);
        popup.setWidth(Math.max(dp(120), anchor.getWidth()));
        popup.setAdapter(new android.widget.ArrayAdapter<String>(this,
                android.R.layout.simple_list_item_1, labels) {
            @NonNull @Override public android.view.View getView(int pos, android.view.View cv,
                                                                 @NonNull android.view.ViewGroup parent) {
                TextView t = (TextView) super.getView(pos, cv, parent);
                t.setTextSize(14);
                t.setGravity(Gravity.CENTER);
                t.setPadding(0, dp(10), 0, dp(10));
                t.setTextColor(pos == indexOfLimit(seatLimit) ? 0xFF2FE6A7 : 0xFFE8E4F5);
                return t;
            }
        });
        popup.setModal(true);   // 点击空白自动收起
        popup.setOnItemClickListener((parent, view, which, id) -> {
            int next = limits[which];
            JSONObject o = new JSONObject();
            try { o.put("t", "room_set_limit"); o.put("limit", next); }
            catch (Exception ignored) { }
            Net.get().send(o);
            toast("已申请切换为 " + next + " 人局，请稍候");
            popup.dismiss();
        });
        popup.show();
    }

    private void updateMicButton() {
        if (btnMic == null) return;
        btnMic.setImageResource(micOn ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_delete);
    }

    private void rebuildSeats() {
        FrameLayout stage = findViewById(R.id.seatStage);
        for (int i = 0; i < MAX_SEATS; i++) if (seats[i] != null) stage.removeView(seats[i]);
        buildSeats();
    }

    private void buildSeats() {
        FrameLayout stage = findViewById(R.id.seatStage);
        int sw = seatLimit >= 11 ? dp(54) : dp(66);
        int sh = seatLimit >= 11 ? dp(70) : dp(82);
        for (int i = 0; i < MAX_SEATS; i++) {
            View v = LayoutInflater.from(this).inflate(R.layout.ww_seat, null, false);
            v.setVisibility(i < seatLimit ? View.VISIBLE : View.GONE);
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
            emotions[i] = v.findViewById(R.id.seatEmotion);
            deathMarkViews[i] = v.findViewById(R.id.seatDeathMark);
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
                    } else if ("badge_vote".equals(act) || "badge_transfer".equals(act)) {
                        JSONObject e = new JSONObject();
                        try {
                            e.put("t", "ww_badge_action");
                            e.put("act", "badge_vote".equals(act) ? "vote" : "transfer");
                            e.put("target", tid);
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
                    if (holder != null && isMyUserToken(holder)) o.put("t", "room_leave_seat");
                    else { o.put("t", "room_take_seat"); o.put("seat", pos + 1); }
                } catch (Exception ignored) { }
                Net.get().send(o);
            });
            stage.addView(v);
        }
        // 测量完成后按容器真实宽高计算椭圆半径，保证座位完整落在屏幕内
        stage.post(() -> layoutSeats(stage, sw, sh));
    }

    /** 6~12 名玩家均匀环绕中心显示板：座位完整可见、名字不截断、不压中心圆 */
    private void layoutSeats(FrameLayout stage, int sw, int sh) {
        int w = stage.getWidth(), h = stage.getHeight();
        if (w <= 0 || h <= 0) return;
        // 半径按舞台实际尺寸算，尽量外扩让座位贴近桌沿、离开中心圆盘，同时不出屏。
        // gravity=CENTER 时 leftMargin/topMargin 是相对中心的偏移，不能再减 sw/2。
        int rx = Math.max(dp(80), w / 2 - sw / 2 - dp(2));
        int ry = Math.max(dp(70), h / 2 - sh / 2 - dp(2));
        int r = Math.min(rx, ry); // 强制正圆：横竖半径相同
        // 显示板 3 倍放大，但不能压住座位：按座位内沿收敛到最大可用直径。
        int boardSize = Math.min(dp(288), Math.max(dp(160), 2 * (r - sh / 2 - dp(2))));
        if (centerBoard != null) {
            centerBoard.setLayoutParams(new FrameLayout.LayoutParams(boardSize, boardSize, Gravity.CENTER));
        }
        if (txtTableInfo != null) {
            txtTableInfo.setLayoutParams(new FrameLayout.LayoutParams(boardSize, boardSize, Gravity.CENTER));
        }
        // 正圆桌视觉：顶部留空作主持位，n 名玩家以 360/n 度间隔均匀围坐。
        double step = 360.0 / Math.max(1, seatLimit);
        for (int i = 0; i < MAX_SEATS; i++) {
            if (seats[i] == null || i >= seatLimit) continue;
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) seats[i].getLayoutParams();
            lp.gravity = Gravity.CENTER;
            double a = Math.toRadians(-90 + (i + 1) * step);
            lp.leftMargin = (int) Math.round(Math.cos(a) * r);
            lp.topMargin = (int) Math.round(Math.sin(a) * r);
            seats[i].setLayoutParams(lp);
        }
    }

    /** 统一的座位头像渲染：真人全程用真实头像（含全局缓存），AI 用按座位固定的彩色角色头 */
    private void applySeatAvatar(int idx, String id, String name, String avatar) {
        Avatar.applySeat(avatars[idx], id, name, avatar, idx);
    }

    private void resetSeat(int i) {
        avatars[i].setText("＋");
        avatars[i].setBackgroundResource(R.drawable.ww_seat_empty);
        avatars[i].setAlpha(0.85f);
        names[i].setText("");
        if (statuses[i] != null) statuses[i].setText("");
        if (seats[i] != null) seats[i].setContentDescription((i + 1) + "号空位，点击上麦");
        avatars[i].setTag(null);
        crowns[i].setVisibility(View.GONE);
        mics[i].setVisibility(View.GONE);
        emotions[i].setVisibility(View.GONE);
        emotions[i].setText("");
        seatEmotionIds[i] = null;
        seatEmotionUntil[i] = 0L;
        roleBadges[i].setVisibility(View.GONE);
        roleBadges[i].setText("");
        if (deathMarkViews[i] != null) {
            deathMarkViews[i].setImageDrawable(null);
            deathMarkViews[i].setVisibility(View.GONE);
        }
        deathMarks[i] = "";
        badgeFlags[i] = false;
        aliveFlags[i] = false;
        SpeakRing.set(rings[i], speaking[i]);
    }

    private void bindSeatEmotion(int i) {
        if (emotions[i] == null) return;
        String id = seatEmotionIds[i];
        if (!TextUtils.isEmpty(id) && seatEmotionUntil[i] > System.currentTimeMillis()) {
            emotions[i].setText(SeatEmotion.emoji(id));
            emotions[i].setContentDescription(SeatEmotion.label(id));
            emotions[i].setVisibility(View.VISIBLE);
        } else {
            emotions[i].setText("");
            emotions[i].setVisibility(View.GONE);
        }
    }

    private void scheduleSeatEmotionClear(final int idx, final String uid, final long until) {
        long delay = Math.max(80L, until - System.currentTimeMillis() + 40L);
        handler.postDelayed(() -> {
            if (idx < 0 || idx >= seatLimit) return;
            Object tag = avatars[idx].getTag();
            if (uid.equals(tag instanceof String ? (String) tag : "")
                    && seatEmotionUntil[idx] == until && System.currentTimeMillis() >= until) {
                seatEmotionIds[idx] = null;
                seatEmotionUntil[idx] = 0L;
                bindSeatEmotion(idx);
            }
        }, delay);
    }

    private void clearSpeakingRings() {
        for (int i = 0; i < seatLimit; i++) {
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
        updateGiftTargetButton();
    }

    /** 礼物面板顶部的“送给谁”按钮：空=全场，否则显示目标昵称 */
    private void updateGiftTargetButton() {
        View b = findViewById(R.id.btnGiftTarget);
        if (!(b instanceof TextView)) return;
        String label = "全场";
        if (!TextUtils.isEmpty(selectedGiftTo)) {
            String nm = nameOfId(selectedGiftTo);
            int seat = seatOfId(selectedGiftTo);
            label = (seat > 0 ? seat + "号 " : "") + (TextUtils.isEmpty(nm) ? "玩家" : nm);
        }
        ((TextView) b).setText("送给：" + label + " ▾");
    }

    private String nameOfId(String id) {
        JSONArray[] arrs = {lastPlayers, lastSeats, lastRoomMembers};
        for (JSONArray arr : arrs) {
            if (arr == null) continue;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && id.equals(publicToken(o))) return o.optString("name", "");
            }
        }
        return "";
    }

    /** 选送礼对象：优先房间全体成员（含未上座者），退回座位快照 */
    private void showGiftTargetPicker() {
        final ArrayList<String> names = new ArrayList<>();
        final ArrayList<String> ids = new ArrayList<>();
        names.add("全场（房间所有人）");
        ids.add("");
        JSONArray source = (lastRoomMembers != null && lastRoomMembers.length() > 0)
                ? lastRoomMembers : lastPlayers;
        if (source != null) {
            for (int i = 0; i < source.length(); i++) {
                JSONObject p = source.optJSONObject(i);
                if (p == null) continue;
                String id = publicToken(p);
                if (TextUtils.isEmpty(id) || isMyUserToken(id)) continue;
                int seat = seatOfId(id);
                String nm = p.optString("name", "玩家");
                names.add((seat > 0 ? seat + "号 " : "") + nm);
                ids.add(id);
            }
        }
        if (names.size() == 1) { toast("房间里暂时没有其他人，先邀请几位玩家吧"); return; }
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("这份礼物送给谁")
                .setItems(names.toArray(new String[0]), (d, which) -> {
                    selectedGiftTo = ids.get(which);
                    updateGiftTargetButton();
                })
                .setNegativeButton("取消", null)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    /** 上座后 30 秒未准备自动离座（准备阶段） */
    private Runnable autoLeaveTask;
    private void cancelAutoLeave() {
        if (autoLeaveTask != null) { handler.removeCallbacks(autoLeaveTask); autoLeaveTask = null; }
    }
    private void scheduleAutoLeave() {
        cancelAutoLeave();
        if (!"lobby".equals(phase) || ready || mySeat <= 0) return;
        autoLeaveTask = () -> {
            if ("lobby".equals(phase) && !ready && mySeat > 0) {
                send("room_leave_seat", null);
                toast("30 秒未准备，已自动离开座位");
                mySeat = -1;
            }
            autoLeaveTask = null;
        };
        handler.postDelayed(autoLeaveTask, 30000);
    }

    private void toggleReady() {
        ready = !ready;
        btnReady.setText(ready ? "已准备" : "准备");
        btnReady.setBackgroundResource(ready ? R.drawable.ww_ready_done : R.drawable.ww_ready_btn);
        // 必须带 ready 布尔值，否则服务端 m.ready!==false 永远视为准备，无法取消
        JSONObject o = new JSONObject();
        try { o.put("ready", ready); } catch (Exception ignored) { }
        send("ww_ready", o);
        if (ready) cancelAutoLeave(); else scheduleAutoLeave();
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
        for (int i = 0; i < seatLimit; i++) {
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

    /** 按昵称查座位号（1~seatLimit），找不到返回 0 */
    private int seatNoOfName(String speaker) {
        if (TextUtils.isEmpty(speaker)) return 0;
        for (int i = 0; i < seatLimit; i++) {
            TextView nm = names[i];
            if (nm != null && speaker.equals(nm.getText().toString())) return i + 1;
        }
        return 0;
    }

    /** 按玩家 id 查座位号（1~seatLimit），找不到返回 0 */
    private int seatOfId(String pid) {
        if (TextUtils.isEmpty(pid) || lastPlayers == null) return 0;
        for (int i = 0; i < lastPlayers.length(); i++) {
            JSONObject p = lastPlayers.optJSONObject(i);
            if (p != null && pid.equals(publicToken(p))) return p.optInt("seat", 0);
        }
        return 0;
    }

    /** 把一轮票型聚合入历史文本（含警徽票/放逐票），供「票型记录」回看 */
    private void appendVoteHistory(String kind, JSONArray detail, String result) {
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
        voteHistoryText.append("【第 ").append(lastPhaseDay).append(" 天 · ")
                .append(kind).append("】\n");
        for (Map.Entry<String, List<String>> e : groups.entrySet()) {
            voteHistoryText.append("  ").append(e.getKey()).append(" ← ")
                    .append(TextUtils.join("、", e.getValue())).append("\n");
        }
        if (!TextUtils.isEmpty(result)) voteHistoryText.append("  结果：").append(result).append("\n");
        voteHistoryText.append("\n");
    }

    /** 用服务端权威 history 重建票型回看（含警徽票与放逐票） */
    private void rebuildVoteHistory(JSONArray history) {
        voteHistoryText.setLength(0);
        if (history == null) return;
        for (int i = 0; i < history.length(); i++) {
            JSONObject h = history.optJSONObject(i);
            if (h == null) continue;
            int day = h.optInt("day");
            String kind = "badge".equals(h.optString("kind")) ? "警徽票" : "放逐票";
            appendVoteHistoryAt(day, kind, h.optJSONArray("detail"), h.optString("result"));
        }
    }

    private void appendVoteHistoryAt(int day, String kind, JSONArray detail, String result) {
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
        voteHistoryText.append("【第 ").append(day).append(" 天 · ").append(kind).append("】\n");
        for (Map.Entry<String, List<String>> e : groups.entrySet()) {
            voteHistoryText.append("  ").append(e.getKey()).append(" ← ")
                    .append(TextUtils.join("、", e.getValue())).append("\n");
        }
        if (!TextUtils.isEmpty(result)) voteHistoryText.append("  结果：").append(result).append("\n");
        voteHistoryText.append("\n");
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
                case "ww_badge": {
                    String step = m.optString("step");
                    String holder = m.optString("holderName");
                    // 警上/警下名单：signups 是 {id: true/false}，映射成座位显示在中间显示板
                    JSONObject signups = m.optJSONObject("signups");
                    if (signups != null) {
                        Arrays.fill(badgeOnSeat, false);
                        Arrays.fill(badgeOffSeat, false);
                        badgeSignupKnown = true;
                        java.util.Iterator<String> it = signups.keys();
                        while (it.hasNext()) {
                            String pid = it.next();
                            int seat = seatOfId(pid);
                            if (seat < 1 || seat > seatLimit) continue;
                            if (signups.optBoolean(pid)) badgeOnSeat[seat - 1] = true;
                            else badgeOffSeat[seat - 1] = true;
                        }
                        refreshTableAndAlive(lastPhaseDay);
                        updateSeats(lastPlayers, lastSeats, phase);
                    }
                    // 警徽票实时票型
                    if ("vote_progress".equals(step)) {
                        badgeVoteCount = m.optInt("count");
                        JSONObject ballot = m.optJSONObject("ballot");
                        if (ballot != null) badgeVoteLine = ballot.optString("line", "");
                        refreshTableAndAlive(lastPhaseDay);
                    }
                    if ("done".equals(step)) {
                        addChat(TextUtils.isEmpty(holder) ? "🛡 本局无警长"
                                : "🛡 " + holder + " 当选警长");
                        playFx("警长", "🛡");
                        // 警徽票型进历史（若本轮有投票）
                        JSONArray bdetail = m.optJSONArray("detail");
                        if (bdetail != null && bdetail.length() > 0) {
                            appendVoteHistory("警徽票", bdetail, holder);
                        }
                        badgeVoteLine = "";
                    }
                    break;
                }
                case "chat":
                    // 开局前的房间闲聊走统一 chat 协议；游戏内发言才走 ww_speak。
                    addChat("💬 " + m.optString("from", "玩家") + "：" + m.optString("text"));
                    break;
                case "voice_state": {
                    String ch = m.optString("channel", "room");
                    boolean on = m.optBoolean("on");
                    String uid = m.optString("publicId", m.optString("uid"));
                    // 夜间只显示狼人私密频道光圈；天亮只显示公麦光圈
                    if ("wolf".equals(ch) && (!"night".equals(phase)
                            || !"werewolf".equals(myRole))) break;
                    if ("room".equals(ch) && "night".equals(phase)) break;
                    for (int i = 0; i < seatLimit; i++) {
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
                    String wireHost = m.optString("hostPublicId", m.optString("host"));
                    if (!TextUtils.isEmpty(wireHost)) {
                        hostId = wireHost;
                        isHost = isMyUserToken(wireHost);
                    }
                    updateSeats(m.optJSONArray("players"), m.optJSONArray("seats"),
                            m.optString("phase", phase));
                    break;
                case "ww_ready": {
                    String id = m.optString("publicId", m.optString("id"));
                    if (isMyUserToken(id)) {
                        ready = m.optBoolean("ready");
                        btnReady.setText(ready ? "已准备" : "准备");
                        btnReady.setBackgroundResource(ready ? R.drawable.ww_ready_done : R.drawable.ww_ready_btn);
                    }
                    break;
                }
                case "ww_role": {
                    // 新一局发身份：清空上一局的信息中心，避免残留上局的上警/票型
                    voteHistoryText.setLength(0);
                    speechOrderText = ""; currentSpeakerSeat = -1;
                    liveVoteLine = ""; liveVoteTally = ""; liveVoteCount = 0; liveVoteTotal = 0;
                    badgeVoteLine = ""; badgeVoteCount = 0;
                    badgeSignupKnown = false;
                    Arrays.fill(badgeOnSeat, false); Arrays.fill(badgeOffSeat, false);
                    badgeSignupDay = 0;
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
                    // 只显示与本人身份匹配的功能面板，其余身份区块永不露出
                    applyIdentityVisibility();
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
                    TextView matesView = findViewById(R.id.wolfMates);
                    if (matesView != null) matesView.setText(sb.toString());
                    if ("night".equals(phase)) connectWolfVoice();
                    break;
                }
                case "ww_wolf_chat": {
                    String line = "🐺 " + m.optString("from") + "：" + m.optString("text");
                    TextView log = findViewById(R.id.wolfChatLog);
                    if (log != null) log.append(line + "\n");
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
                case "seat_emotion": {
                    int seat = m.optInt("seat", 0);
                    String uid = m.optString("publicId", m.optString("uid", ""));
                    String id = m.optString("id", "");
                    if (seat >= 1 && seat <= seatLimit && uid.equals(avatars[seat - 1].getTag())
                            && !TextUtils.isEmpty(SeatEmotion.emoji(id))) {
                        int idx = seat - 1;
                        seatEmotionIds[idx] = id;
                        seatEmotionUntil[idx] = Math.max(System.currentTimeMillis() + 300,
                                m.optLong("until", System.currentTimeMillis() + 3200));
                        bindSeatEmotion(idx);
                        scheduleSeatEmotionClear(idx, uid, seatEmotionUntil[idx]);
                    }
                    break;
                }
                case "room_members": {
                    // 服务端在资料变更时主动推成员卡：必须用它修补快照，
                    // 不能拿旧的 lastSeats 原样回放，否则座位还是旧头像/旧昵称。
                    JSONArray mm = m.optJSONArray("members");
                    if (mm != null) {
                        lastRoomMembers = mm;
                        for (int i = 0; i < mm.length(); i++) patchProfileSnapshot(mm.optJSONObject(i));
                        updateSeats(lastPlayers, lastSeats, phase);
                        updateGiftTargetButton();
                    }
                    break;
                }
                case "profile": {
                    patchProfileSnapshot(m);
                    updateSeats(lastPlayers, lastSeats, phase);
                    break;
                }
                case "voice_seat_off": {
                    // 房主禁麦 / 踢下座：立刻停推流，别让"禁麦"只写在座位上
                    micOn = false;
                    ZegoAudio.get(WerewolfActivity.this).setMicEnabled(false);
                    updateMicButton();
                    toast("你已被房主禁麦");
                    break;
                }
                case "room_host_changed": {
                    String newHost = m.optString("hostPublicId", m.optString("host"));
                    if (!TextUtils.isEmpty(newHost)) {
                        hostId = newHost;
                        isHost = isMyUserToken(newHost);
                        updateControls();
                        updateSeats(lastPlayers, lastSeats, phase);
                    }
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
                            "badge".equals(kind) ? "🛡 【警上】" :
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
                        int seatNo = m.optInt("seat", seatNoOfName(from));
                        if (lastSpeechPill != null) {
                            txtLastSpeech.setText(from + "：" + text);
                            txtLastSpeechNo.setText(seatNo > 0 ? seatNo + " 号" : "");
                            lastSpeechPill.setVisibility(View.VISIBLE);
                        }
                        // 信息中心：谁正在发言（发言阶段/竞选发言阶段）
                        if (("speech".equals(phase) || "badge_speech".equals(phase))
                                && seatNo > 0) {
                            currentSpeakerSeat = seatNo;
                            refreshTableAndAlive(lastPhaseDay);
                        }
                    }
                    break;
                }
                case "ww_vote_progress": {
                    // 放逐票型实时上屏：谁投了谁 + 票数统计
                    liveVoteCount = m.optInt("count");
                    liveVoteTotal = m.optInt("total");
                    JSONObject ballot = m.optJSONObject("ballot");
                    if (ballot != null) {
                        liveVoteLine = ballot.optString("line", "");
                        liveVoteTally = ballot.optString("tally", "");
                    }
                    voteCount = liveVoteCount;
                    refreshTableAndAlive(lastPhaseDay);
                    break;
                }
                case "room_seats": {
                    int newLimit = m.optInt("seatLimit", seatLimit);
                    if (newLimit != seatLimit && newLimit >= 6 && newLimit <= MAX_SEATS) {
                        seatLimit = newLimit;
                        updateSeatLimitButton();
                        rebuildSeats();
                        updateSeats(lastPlayers, m.optJSONArray("seats"), phase);
                        break;
                    }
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
     * 中间显示板 = 信息中心：把底层裁判状态翻译成玩家看得见的指示。
     * 分阶段展示：上警/警下名单、轮到谁发言、实时票型、放逐结果。
     */
    private CharSequence buildBoardText(boolean lobby, int alive, int day) {
        android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder();
        String head, big, tail = "", detail = "";

        if (lobby) {
            head = "🎙 等待开局"; big = String.valueOf(alive); tail = seatLimit + " 人局 · 点开始补 AI";
        } else if ("badge".equals(phase)) {
            // 警上报名：列出谁上警、谁警下（玩家最关心的第一手信息）
            String on = seatsLine(badgeOnSeat), off = seatsLine(badgeOffSeat);
            int onN = countBool(badgeOnSeat), offN = countBool(badgeOffSeat);
            head = "🛡 警长竞选 · 上警报名";
            big = onN + " 人上警";
            detail = "警上：" + (TextUtils.isEmpty(on) ? "—" : on)
                    + "\n警下：" + (TextUtils.isEmpty(off) ? "—" : off)
                    + "\n" + (badgeSignupKnown ? "已报名 " + (onN + offN) + "/" + alive : "等待报名…");
            tail = "警长末位发言 · 1.5 票";
        } else if ("badge_speech".equals(phase)) {
            head = "🗣 竞选发言";
            big = currentSpeakerSeat > 0 ? currentSpeakerSeat + " 号发言中" : "候选人发言";
            detail = "候选人：" + (TextUtils.isEmpty(seatsLine(badgeOnSeat)) ? "—" : seatsLine(badgeOnSeat))
                    + "\n按顺序竞选，其他人听";
            tail = "结束后投警徽票";
        } else if ("badge_vote".equals(phase)) {
            head = "🛡 警徽投票";
            big = badgeVoteCount + "/" + countAlive();
            detail = TextUtils.isEmpty(badgeVoteLine) ? "候选人不能投票 · 点座位投票"
                    : "票型：" + badgeVoteLine;
            tail = "已投 · 警长 1.5 票";
        } else if ("badge_transfer".equals(phase)) {
            head = "🛡 警徽移交"; big = "移交"; detail = "现任警长选择继承人或撕徽"; tail = "等待警长操作";
        } else if ("vote".equals(phase)) {
            head = "🗳 放逐投票 · 第" + day + "天";
            big = liveVoteCount + "/" + Math.max(1, liveVoteTotal);
            detail = TextUtils.isEmpty(liveVoteLine) ? "点座位投票 · 可弃票"
                    : "票型：" + liveVoteLine + (TextUtils.isEmpty(liveVoteTally) ? "" : "\n" + liveVoteTally);
            tail = "已投票 · 票型实时公开";
        } else if ("exiled".equals(phase)) {
            head = "🗳 放逐结果 · 第" + day + "天";
            big = TextUtils.isEmpty(liveVoteTally) ? "已开票" : liveVoteTally;
            detail = TextUtils.isEmpty(liveVoteLine) ? "本轮投票已结算" : "票型：" + liveVoteLine;
            tail = "点下方 📋 看历史票型";
        } else if ("speech".equals(phase)) {
            head = "🎙 发言 · 第" + day + "天";
            big = currentSpeakerSeat > 0 ? currentSpeakerSeat + " 号发言中" : "自由发言";
            detail = TextUtils.isEmpty(speechOrderText) ? "依次发言 · 点输入框发言"
                    : "顺序：" + speechOrderText;
            tail = alive + " 人存活 · 狼人可自爆";
        } else if ("night".equals(phase)) {
            head = "🌙 第" + day + "夜"; big = "天黑"; detail = "请闭眼 · 身份行动中"; tail = alive + " 人存活";
        } else if ("dawn".equals(phase)) {
            head = "☀ 第" + day + "天天亮"; big = String.valueOf(alive); detail = "请睁眼 · 昨晚结果见公告"; tail = "人存活";
        } else if ("gameover".equals(phase)) {
            head = "🏁 终局"; big = String.valueOf(alive); detail = "身份已揭晓 · 点 📋 看全部票型"; tail = "人存活";
        } else {
            head = stageLabel(phase); big = String.valueOf(alive); detail = ""; tail = "人存活";
        }

        sb.append(head).append("\n");
        int bigStart = sb.length();
        sb.append(big);
        sb.setSpan(new android.text.style.RelativeSizeSpan(2.1f), bigStart, sb.length(), 0);
        sb.setSpan(new android.text.style.ForegroundColorSpan(0xFF2DE2A8), bigStart, sb.length(), 0);
        sb.setSpan(new android.text.style.StyleSpan(android.graphics.Typeface.BOLD), bigStart, sb.length(), 0);
        if (!TextUtils.isEmpty(detail)) sb.append("\n").append(detail);
        if (!TextUtils.isEmpty(tail)) sb.append("\n").append(tail);
        return sb;
    }

    /** 把布尔座位数组拼成「3、5、7 号」 */
    private String seatsLine(boolean[] flags) {
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < seatLimit; i++) {
            if (!flags[i]) continue;
            if (s.length() > 0) s.append("、");
            s.append(i + 1);
        }
        return s.length() > 0 ? s.append(" 号").toString() : "";
    }

    private int countBool(boolean[] flags) {
        int n = 0;
        for (int i = 0; i < seatLimit; i++) if (flags[i]) n++;
        return n;
    }

    /**
     * 设计稿圆盘三行：同步顶栏存活标签与阶段图标（☀ 天亮 / 🌙 夜晚 / 🗳 投票 / 🎙 发言）
     */
    private void refreshTableAndAlive(int day) {
        boolean lobby = "lobby".equals(phase);
        int alive = lobby ? countSeated() : countAlive();
        // 等待玩家入房时不显示空心大圆盘，避免把标准房做成“凑人数验收房”。
        // 真正开局后才显示阶段/发言/投票信息板，中心区域服务于游戏而不是装饰。
        if (centerBoard != null) centerBoard.setVisibility(lobby ? View.GONE : View.VISIBLE);
        if (txtTableInfo != null) {
            txtTableInfo.setText(buildBoardText(lobby, alive, day));
        }
        if (txtAliveTag != null) txtAliveTag.setText(lobby ? alive + " 人就位" : alive + " 人存活");
        if (txtPhaseIcon != null) {
            String icon;
            switch (phase) {
                case "night": icon = "🌙"; break;
                case "vote":
            case "badge_vote": icon = "🗳"; break;
            case "badge":
            case "badge_speech":
            case "badge_transfer": icon = "🛡"; break;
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
            case "badge": case "badge_speech": case "badge_vote": case "badge_transfer": return "警长";
            case "speech": return "发言";
            case "gameover": return "终局";
            case "lobby": return "局";
            default: return "局";
        }
    }

    private int countSeated() {
        int n = 0;
        for (int i = 0; i < seatLimit; i++) if (avatars[i] != null && avatars[i].getTag() != null) n++;
        return n;
    }

    private int countAlive() {
        int n = 0;
        for (int i = 0; i < seatLimit; i++) if (aliveFlags[i]) n++;
        return n;
    }

    /** 从 ww_badge 的候选人 id 列表生成可按座位点击的目标数组 */
    private JSONArray badgeTargets(JSONObject m) {
        JSONArray out = new JSONArray();
        JSONObject badge = m.optJSONObject("badge");
        JSONArray ids = badge == null ? null : badge.optJSONArray("candidates");
        if (ids == null || lastPlayers == null) return out;
        for (int i = 0; i < ids.length(); i++) {
            String id = ids.optString(i);
            for (int k = 0; k < lastPlayers.length(); k++) {
                JSONObject p = lastPlayers.optJSONObject(k);
                if (p != null && id.equals(publicToken(p))) { out.put(p); break; }
            }
        }
        return out;
    }

    private void showBadgeSignupDialog(int day) {
        if (!"lobby".equals(phase) && !"gameover".equals(phase) && badgeSignupDay == day) return;
        badgeSignupDay = day;
        final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("警长竞选")
                .setMessage("是否上警？警长末位发言、投票按 1.5 票计，死后可移交警徽。")
                .setPositiveButton("上警", (d, w) -> {
                    JSONObject e = new JSONObject();
                    try { e.put("t", "ww_badge_action"); e.put("act", "signup"); e.put("signup", true); }
                    catch (Exception ignored) { }
                    Net.get().send(e);
                })
                .setNegativeButton("不上警", (d, w) -> {
                    JSONObject e = new JSONObject();
                    try { e.put("t", "ww_badge_action"); e.put("act", "signup"); e.put("signup", false); }
                    catch (Exception ignored) { }
                    Net.get().send(e);
                })
                .setCancelable(false)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void handlePhase(JSONObject m) {
        phase = m.optString("phase");
        int day = m.optInt("day");
        lastPhaseDay = day;
        // 阶段切换先清掉上一段倒计时；发言阶段下面会按服务端 duration 重设。
        promptDeadline = 0;
        txtCountdown.setText("");
        refreshTableAndAlive(day);
        dismissPrompt();
        if (findViewById(R.id.btnSuicide) != null) findViewById(R.id.btnSuicide).setVisibility(View.GONE);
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
                currentSpeakerSeat = -1; // 新一轮发言，等待第一个人开口
                speechOrderText = "";
                liveVoteLine = ""; liveVoteTally = "";
                txtNotice.setText("第 " + day + " 天 · " + desc);
                long speechMs = m.optLong("duration", 90000L);
                promptDeadline = System.currentTimeMillis() + speechMs;
                txtCountdown.setText((speechMs / 1000) + "s 发言");
                // 发言顺序只在游戏开始后按服务端随机顺序展示，lobby 不提前泄露
                View orderStrip = findViewById(R.id.orderStrip);
                TextView orderText = findViewById(R.id.orderText);
                if (so != null && so.has("order")) {
                    org.json.JSONArray ord = so.optJSONArray("order");
                    if (ord != null && ord.length() > 0) {
                        StringBuilder sb2 = new StringBuilder();
                        for (int k = 0; k < ord.length(); k++) {
                            if (k > 0) sb2.append(" ➔ ");
                            sb2.append(ord.optInt(k)).append(" 号");
                        }
                        if (orderText != null) orderText.setText(sb2.toString());
                        if (orderStrip != null) orderStrip.setVisibility(View.VISIBLE);
                        speechOrderText = sb2.toString();
                    }
                }
                if (isHost) btnStart.setText("开始");
                addChat("📢 " + desc + "；狼人可在投票前自爆。");
                if (!voice.isMicEnabled()) toast("发言阶段：需要说话请自己点麦克风开麦");
                showSuicideButtonIfWolf(day);
                break;
            }
            case "vote":
                txtNotice.setText("第 " + day + " 天 · 投票\n🗳 开始投票放逐");
                voteCount = 0;
                liveVoteCount = 0; liveVoteTotal = countAlive();
                liveVoteLine = ""; liveVoteTally = "";
                refreshVoteCount();
                if (isHost) btnStart.setText("开票");
                break;
            case "exiled": {
                JSONObject ex = m.optJSONObject("exiled");
                // 放逐票型写入历史 + 中间显示板定格本轮结果
                JSONArray exDetail = m.optJSONArray("detail");
                String exName = ex == null ? "平票·无人出局" : ex.optString("name", "无人");
                // 服务端推来完整历史时以其为准重建（含中途加入/断线重连），否则本地追加
                JSONArray hist = m.optJSONArray("history");
                if (hist != null && hist.length() > 0) rebuildVoteHistory(hist);
                else appendVoteHistory("放逐票", exDetail, exName);
                txtNotice.setText(ex == null ? "平票 · 无人出局" : "🗳 放逐结果");
                // 身份留到终局统一公布，这里只显示出局者（旁观者也在看）
                addChat(ex == null ? "平票或全员弃票，今天无人出局。"
                        : "🗳 " + ex.optString("name") + " 被放逐，身份暂不公布");
                playFx("白天出局的人", "⛓");
                showVoteCard(m.optJSONArray("detail"), ex);
                break;
            }
            case "badge":
                txtNotice.setText("第 " + day + " 天 · 警上报名");
                addChat("🛡 警长竞选开始，请选择是否上警。");
                showBadgeSignupDialog(day);
                break;
            case "badge_speech":
                txtNotice.setText("第 " + day + " 天 · 竞选发言");
                addChat("🗣 候选人开始竞选发言，请在输入框发言。");
                break;
            case "badge_vote": {
                txtNotice.setText("第 " + day + " 天 · 警徽投票");
                JSONArray cands = badgeTargets(m);
                bindTargetsBySeat(cands);
                pendingAct = "badge_vote";
                pendingSkipMode = "badge_vote";
                actionBar.setVisibility(View.VISIBLE);
                witchBar.setVisibility(View.GONE);
                actionTitle.setText("投警徽票");
                actionIcon.setText("🛡");
                actionHint.setText("点击候选人座位投票，候选人本人不能投票");
                actionSkip.setText("弃票");
                highlightTargets();
                break;
            }
            case "badge_transfer": {
                JSONObject badge = m.optJSONObject("badge");
                boolean isHolder = badge != null && isMyUserToken(badge.optString("holder"));
                txtNotice.setText("第 " + day + " 天 · 警徽移交");
                if (isHolder) {
                    JSONArray alive = new JSONArray();
                    if (lastPlayers != null) for (int i = 0; i < lastPlayers.length(); i++) {
                        JSONObject p = lastPlayers.optJSONObject(i);
                        if (p != null && p.optBoolean("alive") && !isMyUserToken(publicToken(p))) alive.put(p);
                    }
                    bindTargetsBySeat(alive);
                    pendingAct = "badge_transfer";
                    pendingSkipMode = "badge_transfer";
                    actionBar.setVisibility(View.VISIBLE);
                    witchBar.setVisibility(View.GONE);
                    actionTitle.setText("移交警徽");
                    actionIcon.setText("🛡");
                    actionHint.setText("点击存活玩家继承警徽，或撕毁警徽");
                    actionSkip.setText("撕毁");
                    highlightTargets();
                } else {
                    addChat("🛡 警长正在移交警徽，请稍候。");
                }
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
        // 自爆按钮只在底部 phaseActions 保留一处（wwExplodeBtn），圆盘里的 btnSuicide 已移除显示
        View suicide = findViewById(R.id.btnSuicide);
        if (suicide != null) suicide.setVisibility(View.GONE);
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
        if ("guard".equals(act)) return "选择守护目标（守卫）";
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
            if (seat >= 1 && seat <= seatLimit) targetIdsBySeat[seat - 1] = publicToken(t);
        }
    }

    private void highlightTargets() {
        for (int i = 0; i < seatLimit; i++) {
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
        if ("guard".equals(act)) return "🛡";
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
        } else if ("badge_vote".equals(mode)) {
            JSONObject e = new JSONObject();
            try { e.put("t", "ww_badge_action"); e.put("act", "vote"); e.put("target", "skip"); }
            catch (Exception ignored) { }
            Net.get().send(e);
        } else if ("badge_transfer".equals(mode)) {
            JSONObject e = new JSONObject();
            try { e.put("t", "ww_badge_action"); e.put("act", "transfer"); e.put("destroy", true); }
            catch (Exception ignored) { }
            Net.get().send(e);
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
        for (int i = 0; i < seatLimit; i++) if (seats[i] != null) seats[i].setBackgroundResource(0);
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
        findViewById(R.id.btnGameResultClose).setOnClickListener(v ->
                gameResultOverlay.setVisibility(View.GONE));
        popCard.setOnClickListener(v -> hidePopCard());
        voteCard.setOnClickListener(v -> voteCard.setVisibility(View.GONE));
        findViewById(R.id.voteDetail).setOnClickListener(v -> {
            voteDetailOn = !voteDetailOn;
            voteText.setText(voteDetailOn ? voteFull : voteBrief);
            ((TextView) findViewById(R.id.voteDetail)).setText(voteDetailOn ? "收起详情" : "查看详情");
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
        popRoleArt.setVisibility(View.GONE);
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
        int art = fxArtResource(item[0]);
        if (art != 0) {
            fxArt.setImageResource(art);
            fxArt.setContentDescription(item[0]);
            fxArt.setVisibility(View.VISIBLE);
        } else {
            fxArt.setImageDrawable(null);
            fxArt.setVisibility(View.GONE);
        }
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

    private int fxArtResource(String title) {
        if ("狼人".equals(title) || "狼刀淘汰".equals(title)) return R.drawable.ww_action_wolf;
        if ("猎人开枪".equals(title)) return R.drawable.ww_action_hunter;
        if ("使用解药".equals(title)) return R.drawable.ww_action_witch_save;
        if ("使用毒药".equals(title)) return R.drawable.ww_action_witch_poison;
        return 0;
    }

    private int deathMarkResource(String mark) {
        if ("vote".equals(mark)) return R.drawable.ww_dead_vote;
        if ("wolf".equals(mark)) return R.drawable.ww_dead_wolf;
        if ("poison".equals(mark)) return R.drawable.ww_dead_poison;
        if ("hunter".equals(mark)) return R.drawable.ww_dead_hunter;
        return 0;
    }

    private String deathMarkLabel(String mark) {
        if ("vote".equals(mark)) return "被投票放逐";
        if ("wolf".equals(mark)) return "被狼人袭击";
        if ("poison".equals(mark)) return "被女巫毒药淘汰";
        if ("hunter".equals(mark)) return "被猎人射杀";
        return "已出局";
    }

    private void setWitchButtonArt(Button button, int resource) {
        android.graphics.drawable.Drawable art = getResources().getDrawable(resource);
        art.setBounds(0, 0, dp(50), dp(38));
        button.setCompoundDrawablesRelative(art, null, null, null);
        button.setCompoundDrawablePadding(dp(10));
        button.setGravity(Gravity.CENTER);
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
        ((TextView) findViewById(R.id.voteDetail)).setText("查看详情");
        voteCard.setVisibility(View.VISIBLE);
    }

    /** 票型记录回看：把服务端权威历史以信息卡展示，点关闭回到游戏 */
    private void showVoteHistory() {
        String text = voteHistoryText.length() > 0
                ? voteHistoryText.toString() : "本局还没有产生投票记录。\n\n投票开始后，每一轮「谁投了谁」都会记录在这里，随时可回看。";
        showCard("📋 票型记录", text);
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
        for (int i = 0; i < seatLimit; i++) if (seats[i] != null) seats[i].setBackgroundResource(0);
        refreshWaitBar();
    }

    private void dismissPrompt() {
        clearActionUI();
        promptDeadline = 0;
    }

    private String publicToken(JSONObject o) {
        if (o == null) return "";
        String publicId = o.optString("publicId", "");
        return TextUtils.isEmpty(publicId) ? o.optString("id", "") : publicId;
    }

    private boolean isMyUserToken(String token) {
        if (TextUtils.isEmpty(token)) return false;
        return token.equals(myPublicId) || (TextUtils.isEmpty(myPublicId) && token.equals(myId));
    }

    private boolean sameUserToken(String a, String b) {
        if (TextUtils.isEmpty(a) || TextUtils.isEmpty(b)) return false;
        return a.equals(b) || (a.equals(myId) && b.equals(myPublicId))
                || (a.equals(myPublicId) && b.equals(myId));
    }

    private boolean isDead(String id) {
        for (int i = 0; i < seatLimit; i++) {
            if (avatars[i].getTag() instanceof String && sameUserToken((String) avatars[i].getTag(), id))
                return names[i].getText().toString().contains("出局");
        }
        return false;
    }

    // ---------------------------------------------------------------- 座位渲染
    /** 用 profile/room_members 的新资料修补本地快照，避免回放旧头像/旧昵称 */
    private void patchProfileSnapshot(JSONObject patch) {
        if (patch == null) return;
        String id = publicToken(patch);
        if (TextUtils.isEmpty(id)) return;
        String name = patch.optString("name", "");
        String avatar = patch.optString("avatar", "");
        JSONArray[] snaps = { lastSeats, lastPlayers };
        try {
            for (JSONArray snap : snaps) {
                if (snap == null) continue;
                for (int i = 0; i < snap.length(); i++) {
                    JSONObject o = snap.optJSONObject(i);
                    if (o == null || !id.equals(publicToken(o))) continue;
                    if (!TextUtils.isEmpty(name)) o.put("name", name);
                    if (!TextUtils.isEmpty(avatar)) o.put("avatar", avatar);
                }
            }
        } catch (Exception ignored) { }
        if (isMyUserToken(id)) {
            if (!TextUtils.isEmpty(name)) {
                myName = name;
                Net.get().pendingHello = name;
                getSharedPreferences("kaimaila", MODE_PRIVATE).edit().putString("name", name).apply();
            }
            if (!TextUtils.isEmpty(avatar)) {
                Net.get().myAvatar = avatar;
                Avatar.remember(id, avatar);
            }
        } else {
            if (!TextUtils.isEmpty(avatar)) Avatar.remember(id, avatar);
        }
    }

    private void updateSeats(JSONArray ps, JSONArray seatArr, String ph) {
        if (ps == null && seatArr == null) return;
        // 座位快照刷新不熄灭正在说话的人
        String[] speakingIds = new String[MAX_SEATS];
        boolean[] speakingFlags = new boolean[MAX_SEATS];
        for (int i = 0; i < seatLimit; i++) {
            speakingIds[i] = avatars[i].getTag() instanceof String ? (String) avatars[i].getTag() : null;
            speakingFlags[i] = speaking[i];
        }
        if (seatArr != null) lastSeats = seatArr;
        if (ps != null) lastPlayers = ps;
        if (!TextUtils.isEmpty(ph)) phase = ph;
        for (int i = 0; i < seatLimit; i++) {
            // 换座后光圈按玩家 id 重新归属，绝不能留在旧座位上空亮
            speaking[i] = false;
            resetSeat(i);
        }
        // 麦位占用：房间里的人数可能远多于 9，只有坐上麦位的人参与
        seatedCount = 0;
        isSeat1 = false;
        if (seatArr != null) {
            for (int i = 0; i < seatArr.length(); i++) {
                JSONObject s = seatArr.optJSONObject(i);
                if (s == null) continue;
                String id = publicToken(s);
                if (TextUtils.isEmpty(id)) continue;
                int seat = s.optInt("seat", i + 1);
                if (seat < 1 || seat > seatLimit) continue;
                int idx = seat - 1;
                String name = s.optString("name");
                String av = s.optString("avatar", "");
                if (isMyUserToken(id)) {
                    // 自己的资料以本机为准：快照可能是改头像/改名前的旧值
                    if (!TextUtils.isEmpty(Net.get().myAvatar)) av = Net.get().myAvatar;
                    if (!TextUtils.isEmpty(myName)) name = myName;
                }
                applySeatAvatar(idx, id, name, av);
                avatars[idx].setTag(id);
                aliveFlags[idx] = true;
                JSONObject emotion = s.optJSONObject("emotion");
                if (emotion != null && emotion.optLong("until", 0L) > System.currentTimeMillis()) {
                    String emotionId = emotion.optString("id", "");
                    if (!TextUtils.isEmpty(SeatEmotion.emoji(emotionId))) {
                        seatEmotionIds[idx] = emotionId;
                        seatEmotionUntil[idx] = emotion.optLong("until");
                        bindSeatEmotion(idx);
                        scheduleSeatEmotionClear(idx, id, seatEmotionUntil[idx]);
                    }
                }
                for (int k = 0; k < seatLimit; k++) {
                    if (speakingFlags[k] && id.equals(speakingIds[k])) { speaking[idx] = true; break; }
                }
                names[idx].setText(name + "（点击下麦）");
                badges[idx].setText(String.valueOf(seat));
                seatedCount++;
                if (seat == 1 && isMyUserToken(id)) isSeat1 = true;
                if (sameUserToken(id, hostId)) crowns[idx].setVisibility(View.VISIBLE);
            }
        }
        // 玩家状态覆盖：存活/准备/出局/结算公开身份
        if (ps != null) {
            for (int i = 0; i < ps.length(); i++) {
                JSONObject p = ps.optJSONObject(i);
                if (p == null) continue;
                int seat = p.optInt("seat", 0);
                int idx = seat >= 1 && seat <= seatLimit ? seat - 1 : -1;
                if (idx < 0) continue;
                String id = publicToken(p), name = p.optString("name");
                boolean alive = p.optBoolean("alive", true);
                aliveFlags[idx] = alive;
                deathMarks[idx] = alive ? "" : p.optString("deathMark", "");
                badgeFlags[idx] = p.optBoolean("isBadge");
                boolean isHostSeat = p.optBoolean("isHost") || sameUserToken(id, hostId);
                boolean isReady = p.optBoolean("ready");
                // 头像保持全局一致；真人用服务端头像，AI 用稳定彩色角色头像
                String av = p.optString("avatar", "");
                if (isMyUserToken(id)) {
                    if (!TextUtils.isEmpty(Net.get().myAvatar)) av = Net.get().myAvatar;
                    if (!TextUtils.isEmpty(myName)) name = myName;
                }
                applySeatAvatar(idx, id, name, av);
                avatars[idx].setTag(id);
                names[idx].setText(name);
                seats[idx].setContentDescription(name + "，" + seat + "号麦位" + (alive ? "" : "，已出局"));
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
                    else if (isMyUserToken(id)) { st = "你 · " + seat + "号"; color = 0xFF38BDF8; }
                    else if (isHostSeat) { st = "房主"; color = 0xFFFFC978; }
                    else if (isReady) { st = "已准备"; color = 0xFF2DE2A8; }
                    else { st = "玩家"; color = 0xFF8A92B2; }
                    statuses[idx].setText(st);
                    statuses[idx].setTextColor(color);
                }
            }
        }
        // 座位角标：你 / 狼队友 / 出局 / 终局身份，按参考图贴在头像左下角
        for (int i = 0; i < seatLimit; i++) {
            Object tag = avatars[i].getTag();
            if (!(tag instanceof String)) continue;
            String id = (String) tag;
            boolean alive = aliveFlags[i];
            int deathArt = alive ? 0 : deathMarkResource(deathMarks[i]);
            if (deathArt != 0) {
                roleBadges[i].setVisibility(View.GONE);
                deathMarkViews[i].setImageResource(deathArt);
                deathMarkViews[i].setContentDescription(deathMarkLabel(deathMarks[i]));
                deathMarkViews[i].setVisibility(View.VISIBLE);
                continue;
            }
            deathMarkViews[i].setVisibility(View.GONE);
            String badge = null;
            int bg = R.drawable.ww_badge_you;
            // 出局：设计稿骷髅 + 灰度；我：设计稿蓝色星标
            if (!alive) { badge = "💀"; bg = R.drawable.ww_badge_out; }
            else if (badgeFlags[i]) { badge = "警"; bg = R.drawable.ww_badge_god; }
            else if ("badge".equals(phase) && badgeSignupKnown) {
                // 警上报名阶段：每个座位明确标出「上/下」，玩家一眼看清谁在警上
                if (badgeOnSeat[i]) { badge = "上"; bg = R.drawable.ww_badge_god; }
                else if (badgeOffSeat[i]) { badge = "下"; bg = R.drawable.ww_badge_out; }
            } else if (isMyUserToken(id)) { badge = "★"; bg = R.drawable.ww_badge_you; }
            else if ("werewolf".equals(myRole) && wolfMateIds.contains(id)) {
                badge = "狼"; bg = R.drawable.ww_badge_wolf;
            } else if ("gameover".equals(phase) && lastReveal != null) {
                for (int k = 0; k < lastReveal.length(); k++) {
                    JSONObject r = lastReveal.optJSONObject(k);
                    if (r == null || r.optInt("seat", -1) != i + 1) continue;
                    String role = r.optString("role");
                    badge = "werewolf".equals(role) ? "狼"
                            : "seer".equals(role) ? "预" : "witch".equals(role) ? "巫"
                            : "hunter".equals(role) ? "猎" : "guard".equals(role) ? "卫" : "民";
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
        for (int i = 0; i < seatLimit; i++) {
            SpeakRing.set(rings[i], speaking[i]);
            bindSeatEmotion(i);
        }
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
        // 投票进度写回中心圆桌的“秩序/投票公布区”
        refreshTableAndAlive(lastPhaseDay);
    }

    /** 表情面板：点选后发一条纯表情发言到公屏，无需开麦 */
    /**
     * 座位上发表情：占满头像显示 1.5s 后恢复原头像。
     * 保存原文字/字号/背景 Drawable，避免破坏头像与说话光圈状态。
     */
    private void showEmojiOnAvatar(final TextView av, String emoji) {
        if (av.getTag(R.id.btnEmoji) instanceof Runnable) {
            handler.removeCallbacks((Runnable) av.getTag(R.id.btnEmoji));
        }
        final CharSequence oldText = av.getText();
        final float oldSize = av.getTextSize();
        final android.graphics.drawable.Drawable oldBg = av.getBackground();
        av.setText(emoji);
        av.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 34);
        av.setBackgroundColor(0x00000000);
        av.invalidate();
        Runnable restore = new Runnable() {
            @Override public void run() {
                av.setText(oldText);
                av.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, oldSize);
                av.setBackground(oldBg);
                av.invalidate();
                av.setTag(R.id.btnEmoji, null);
            }
        };
        av.setTag(R.id.btnEmoji, restore);
        handler.postDelayed(restore, 1500);
    }

    private void showEmojiPicker() {
        final String[] emojis = SeatEmotion.EMOJIS;
        GridView grid = new GridView(this);
        grid.setNumColumns(4);
        grid.setAdapter(new ArrayAdapter<String>(this,
                android.R.layout.simple_list_item_1, emojis) {
            @Override public android.view.View getView(int pos, android.view.View cv, android.view.ViewGroup parent) {
                TextView t = (TextView) super.getView(pos, cv, parent);
                t.setText(SeatEmotion.EMOJIS[pos] + "\n" + SeatEmotion.LABELS[pos]);
                t.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 20);
                t.setGravity(Gravity.CENTER);
                t.setPadding(2, 8, 2, 8);
                return t;
            }
        });
        final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("座位情绪").setMessage("表情会贴在你的头像上，约 3 秒后自动收起")
                .setView(grid).setNegativeButton("取消", null).create();
        grid.setOnItemClickListener((parent, view, pos, id) -> {
            if (mySeat <= 0 || mySeat > seatLimit) {
                toast("请先上座，座位上的表情才会展示");
                dlg.dismiss();
                return;
            }
            JSONObject o = new JSONObject();
            try { o.put("t", "seat_emotion"); o.put("id", SeatEmotion.IDS[pos]); }
            catch (Exception ignored) { }
            Net.get().send(o);
            toast("表情已发送到你的头像");
            dlg.dismiss();
        });
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    /** 开局/结束按钮：权限与条件不满足时不显示，避免"随时能开、随时能关" */
    private void updateControls() {
        boolean canDecide = isHost || isSeat1;
        boolean playing = !"lobby".equals(phase) && !"gameover".equals(phase);
        // 顶部主持提示只在准备/结算阶段出现；开局后收起，只留倒计时数字，
        // 不再让“准备中……”这种过期文案一直挂在屏幕最上方。
        View phaseCard = findViewById(R.id.phaseCard);
        if (txtNotice != null) txtNotice.setVisibility(playing ? View.GONE : View.VISIBLE);
        if (txtPhaseIcon != null) txtPhaseIcon.setVisibility(playing ? View.GONE : View.VISIBLE);
        if (phaseCard != null) {
            phaseCard.setBackgroundResource(playing ? 0 : R.drawable.bg_wolf_notice);
            phaseCard.setPadding(playing ? 0 : dp(12), playing ? 0 : dp(8),
                    playing ? 0 : dp(12), playing ? 0 : dp(8));
        }
        btnStart.setVisibility(canDecide ? View.VISIBLE : View.GONE);
        btnEnd.setVisibility(canDecide && playing ? View.VISIBLE : View.GONE);
        if ("gameover".equals(phase)) btnStart.setText("重开");
        else if ("lobby".equals(phase)) btnStart.setText("开始");
        if ("lobby".equals(phase)) {
            txtNotice.setText(seatedCount >= seatLimit ? "已满足开局人数 · " + seatedCount + "/" + seatLimit
                    : "等待玩家加入 · " + seatedCount + "/" + seatLimit + " · 房主可开始");
            // 30s 未准备自动离座：仅在已上座且未准备时计时
            if (mySeat > 0 && !ready) scheduleAutoLeave(); else cancelAutoLeave();
            View orderStrip = findViewById(R.id.orderStrip);
            if (orderStrip != null) orderStrip.setVisibility(View.GONE);
        } else {
            cancelAutoLeave();   // 开局/结算阶段不再计时
        }

        // 底部功能键严格按阶段+身份显示：未开局/结算不出现，其余只显示当前可用的
        View phaseActions = findViewById(R.id.phaseActions);
        View flowBtn = findViewById(R.id.wwFlowBtn);
        View explodeBtn = findViewById(R.id.wwExplodeBtn);
        View hunterBtn = findViewById(R.id.wwHunterBtn);
        if (phaseActions != null) phaseActions.setVisibility(playing ? View.VISIBLE : View.GONE);
        boolean notDead = !isDead(myId);
        boolean canFlow = playing && canDecide
                && ("speech".equals(phase) || "lobby".equals(phase));
        boolean canExplode = playing && notDead && "werewolf".equals(myRole)
                && "speech".equals(phase);
        boolean canHunter = playing && notDead && "hunter".equals(myRole)
                && "speech".equals(phase);
        if (flowBtn != null) flowBtn.setVisibility(canFlow ? View.VISIBLE : View.GONE);
        if (explodeBtn != null) explodeBtn.setVisibility(canExplode ? View.VISIBLE : View.GONE);
        if (hunterBtn != null) hunterBtn.setVisibility(canHunter ? View.VISIBLE : View.GONE);
    }

    // ---------------------------------------------------------------- 弹窗
    private void showRoleCard(String role, String desc) {
        String description = TextUtils.isEmpty(desc) ? roleDesc(role) : desc;
        showPopCard("你的身份", roleIcon(role), roleName(role), description);
        int artwork = roleArtResource(role);
        if (artwork != 0) {
            popRoleArt.setImageResource(artwork);
            popRoleArt.setVisibility(View.VISIBLE);
            popIcon.setVisibility(View.GONE);
        }
        actionSkip.setVisibility(View.GONE);
    }

    private void showGameOver(JSONObject m) {
        boolean wolfWin = "wolf".equals(m.optString("winner"));
        boolean abort = "abort".equals(m.optString("winner"));
        String title = abort ? "⏹ 对局提前结束 · 身份公布" : (wolfWin ? "🐺 狼人获胜" : "🌙 好人获胜");
        StringBuilder sb = new StringBuilder(abort ? "⏹ 对局提前结束，全部身份公布：\n\n"
                : (wolfWin ? "🐺 狼人获胜！\n\n" : "🌙 好人获胜！\n\n"));
        StringBuilder roster = new StringBuilder();
        JSONArray reveal = m.optJSONArray("reveal");
        if (reveal != null) {
            for (int i = 0; i < reveal.length(); i++) {
                JSONObject r = reveal.optJSONObject(i);
                if (r != null) {
                    String line = r.optInt("seat") + "号  " + r.optString("name") + " — "
                            + roleName(r.optString("role"))
                            + (r.optBoolean("alive") ? " · 存活" : " · 出局");
                    sb.append(line).append("\n");
                    roster.append(line).append("\n");
                }
            }
        }
        addChat(sb.toString());
        if (abort) showCard(title, sb.toString());
        else showVictoryCard(wolfWin, title, roster.toString());
        updateSeats(lastPlayers, lastSeats, phase);
        // 房主/1号位底部按钮直接变成"再来一局"，一点即开局
        if (isHost || isSeat1) {
            btnStart.setVisibility(View.VISIBLE);
            btnStart.setText("重开");
        }
    }

    private void showVictoryCard(boolean wolfWin, String title, String roster) {
        gameResultTitle.setText(title);
        gameResultArt.setImageResource(wolfWin ? R.drawable.ww_win_wolf : R.drawable.ww_win_good);
        gameResultArt.setContentDescription(wolfWin ? "狼人阵营胜利插画" : "好人阵营胜利插画");
        gameResultRoster.setText(TextUtils.isEmpty(roster) ? "本局身份已公开" : roster.trim());
        popCard.setVisibility(View.GONE);
        ruleCard.setVisibility(View.GONE);
        voteCard.setVisibility(View.GONE);
        actionBar.setVisibility(View.GONE);
        witchBar.setVisibility(View.GONE);
        giftPanel.setVisibility(View.GONE);
        wolfPanel.setVisibility(View.GONE);
        waitBar.setVisibility(View.GONE);
        gameResultOverlay.setVisibility(View.VISIBLE);
    }

    private void showRules() {
        boolean hasGuard = seatLimit >= 10;
        boolean hasBadge = seatLimit >= 12;
        String rules =
                "【游戏人数】6~12 人，少人需房主手动邀请 AI；本房上限 " + seatLimit + " 人\n" +
                "【角色配置】6人=2狼/预言家/女巫/2民；9人=3狼/预言家/女巫/猎人/3民；12人=4狼/预言家/女巫/猎人/守卫/4民\n" +
                "【警长】仅 12 人标准局设警长；6/9 人局均无警长竞选。\n\n" +
                "【胜利条件】狼人杀死所有神职或所有村民即胜；好人放逐所有狼人即胜。\n\n" +
                "【角色简介】\n" +
                "🐺 狼人：夜晚可袭击一名玩家（可自刀）；白天隐藏身份、误导好人。\n" +
                "👤 村民：夜晚无技能；白天靠发言推理投票。\n" +
                "🔮 预言家：夜晚查验一人是「好人」还是「狼人」。\n" +
                "🧪 女巫：解药救活被袭者，毒药毒死任意玩家；各一次，同晚只能用一瓶，可自救。\n" +
                "🔫 猎人：被狼人杀害或被投票处决时可开枪带走一人；被毒死则不能开枪。\n" +
                (hasGuard ? "🛡 守卫：每晚守护一人（可守自己），不能连续两晚守同一人；与女巫同时救同一人=同守同救，该玩家仍出局。\n" : "") +
                (hasBadge ? "🛡 警长：首日竞选产生，末位发言、投票按 1.5 票计，死后移交警徽或撕毁。\n" : "") + "\n" +
                "【狼人密语】狼人拥有专属密语面板：队友之间打字互相可见，其他人（含旁观者）看不到；夜晚自动接通狼人私密语音，天亮自动断开。麦克风始终由本人手动开启。\n\n" +
                "【流程】夜晚" + (hasGuard ? "守卫→" : "") + "狼人→预言家→女巫；天亮公布死者、遗言；" +
                (hasBadge ? "首日多一步警上报名/竞选发言/警徽投票；" : "本局无警长竞选，直接进入发言投票；") +
                "昼夜交替直到结束。狼人可在投票前自爆立刻入夜。\n\n" +
                "【常用语】金水=查验为好人的玩家；查杀=查验为狼人；银水=女巫救过的人；对跳=争夺同一神职；自刀=狼人刀自己；扛刀=充当被刀目标。";
        showCard("狼人杀规则", rules);
    }

    private String roleName(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "狼人";
            case "seer": return "预言家";
            case "witch": return "女巫";
            case "hunter": return "猎人";
            case "guard": return "守卫";
            default: return "村民";
        }
    }
    private int roleArtResource(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return R.drawable.ww_role_werewolf;
            case "seer": return R.drawable.ww_role_seer;
            case "witch": return R.drawable.ww_role_witch;
            case "hunter": return R.drawable.ww_role_hunter;
            case "guard": return R.drawable.ww_role_guard;
            case "villager": return R.drawable.ww_role_villager;
            default: return 0;
        }
    }

    private String roleIcon(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "🐺";
            case "seer": return "🧙";
            case "witch": return "🧙‍♀️";
            case "hunter": return "🤠";
            case "guard": return "🛡️";
            default: return "🧑‍🌾";
        }
    }
    private String roleDesc(String r) {
        switch (r == null ? "" : r) {
            case "werewolf": return "狼人属于【狼人】阵营，夜晚与存活狼队友商量并选择一名玩家作为袭击目标（可自刀）；白天隐藏身份，争取狼人阵营胜利。";
            case "seer": return "预言家属于【好人】阵营，每晚查验一名玩家的阵营，结果为【好人】或【狼人】。";
            case "witch": return "女巫属于【好人】阵营，拥有解药和毒药各一瓶，每晚最多使用一瓶。解药可救当晚被袭击的玩家（含自己），毒药可淘汰一名存活玩家。";
            case "hunter": return "猎人属于【好人】阵营，被狼人袭击或被投票处决时可开枪带走一名存活玩家；被女巫毒死时不能发动技能。";
            case "guard": return "守卫属于【好人】阵营，每晚可守护一名玩家（可守自己），不能连续两晚守同一人；若与女巫同守同救，该玩家仍会出局。";
            default: return "村民属于【好人】阵营，没有夜间技能；白天通过发言、推理和投票放逐狼人。";
        }
    }

    @Override public void onOpen() {
        // 断线重连后服务端已不记得我的阶段/座位上下文，主动重拉一次，避免界面停在旧状态
        if (Net.get().didRehello()) { send("ww_state", null); send("room_seats", null); }
    }
    private void finishStaleRoomSession() {
        if (isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，游戏房间会话已结束");
        finish();
    }
    @Override public void onSessionEnded(String reason) { finishStaleRoomSession(); }
    @Override public void onClosed(String reason) { finishStaleRoomSession(); }
    @Override public void onError(String reason) { finishStaleRoomSession(); }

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
        // 返回大厅必须退房：否则服务端会话/麦位/旁观状态残留，人数显示虚高
        try {
            Net.get().send(new JSONObject("{\"t\":\"room_leave\"}"));
        } catch (Exception ignored) { }
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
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
        ZegoAudio.get(this).setLevelListener(null);
        ZegoAudio.get(this).stop();
        VoiceService.stop(this);
    }
}
