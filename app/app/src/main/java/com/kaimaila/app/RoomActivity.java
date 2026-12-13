package com.kaimaila.app;

import android.text.TextUtils;
import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.net.Uri;
import android.util.Base64;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.graphics.drawable.RoundedBitmapDrawable;
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;

/**
 * 麦位语音房（替代原空白聊天页）。
 * 三大系统在页面层彻底分离：
 *  - 语音：VoiceManager（麦克风/扬声器/音量/质量，狼人私密频道独立）
 *  - 礼物：GiftManager（目录/余额/幂等送礼/特效广播）
 *  - 对话：ChatManager（房间公聊，游戏内发言走各自裁判通道）
 * 游戏入口（狼人杀/俄罗斯方块）作为房间内的可选玩法，不再占据空聊天区。
 */
public class RoomActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    private static final int REQ_MIC = 1;
    private static final int REQ_ROOM_AVATAR = 1004;

    private TextView txtTitle, txtRoomNo, txtRoomLevel, txtRoomOnline, txtMicCount, txtQuality, txtChatEmpty, txtDiamonds;
    private ListView listChat;
    private RoomChatAdapter roomChatAdapter;
    private TextView roomMoodTag, roomMoodTitle, roomMoodSub;
    private ImageView roomMoodCover;
    private View roomMoodCard;
    private GiftManager.Listener giftListener;
    private EditText edtMsg;
    private ImageButton btnMic;
    private Button btnSpeaker, btnSeatAction, btnQueueAction, btnMore, btnRoomManage, btnReportRoom, btnRoomStats;
    private ImageView roomProfileAvatarPreview;
    private String selectedRoomAvatar = "";
    private boolean roomAvatarSelected;
    private TextView txtMicLabel, txtRelationshipHint, roomRocketBanner, roomLikeChestBanner, waitingCount;
    private TextView roomActivityText;
    private LinearLayout waitingStrip, waitingAvatars;
    private View roomActivityPanel;
    private FrameLayout roomQuickLinks;
    private View roomQuickLinkCard, roomQuickLinkClose;
    private TextView roomQuickLinkBadge, roomQuickLinkTitle, roomQuickLinkSub, roomQuickLinkDots;
    private final ArrayList<JSONObject> roomPromotions = new ArrayList<>();
    private final HashSet<String> roomPromotionImpressions = new HashSet<>();
    private int currentRoomPromotion = 0;
    private boolean roomPromosDismissed = false;
    private boolean roomQuickLinksResumed = false;
    private Runnable roomPromotionRotationTask;
    private Runnable roomPromotionImpressionTask;
    private Button btnRoomLike;
    private GridView gridSeats, gridGifts;
    private RelationStageView relationStage;
    private LinearLayout giftPanel;
    private View roomActionBar;
    private View roomTable;
    private TextView giftHint, giftTarget, giftCost;
    private LinearLayout giftTargetStrip;
    private TextView[] giftTabs;
    private TextView[] giftCounts;
    private View tetrisBar, roomMorePanel;
    private View screenBar;
    private ScrollView dummyScroll;

    private static final int MAX_SEATS = 17;
    private final String[] seatNames = new String[MAX_SEATS];
    private final String[] seatIds = new String[MAX_SEATS];
    private final String[] seatPublicIds = new String[MAX_SEATS];
    private final String[] seatAvatars = new String[MAX_SEATS];
    private final String[] seatAssetMarkers = new String[MAX_SEATS];
    private final boolean[] seatHost = new boolean[MAX_SEATS];
    private final String[] seatMult = new String[MAX_SEATS];   // 送礼倍率气泡 1.0/1.1/1.2
    private final boolean[] seatNoble = new boolean[MAX_SEATS];
    private final boolean[] seatMic = new boolean[MAX_SEATS];
    private final boolean[] seatMuted = new boolean[MAX_SEATS];
    private final boolean[] mutedFlags = new boolean[MAX_SEATS];  // 房主禁麦（服务端权威）
    private final boolean[] seatSpeaking = new boolean[MAX_SEATS];
    private final View[] seatRings = new View[MAX_SEATS];
    private final String[] seatEmotions = new String[MAX_SEATS];
    private final long[] seatEmotionUntil = new long[MAX_SEATS];
    private int seatedCount = 0;
    private int seatLimit = 9;                 // 房型决定：陪伴2 / 聚会17 / 其他9
    private String roomKind = "chat";
    private boolean spectator = false;         // 满员旁观者：只能打字不能语音
    private boolean seatedAtStart = false;     // 进房瞬间是否已上座（决定 ZEGO 首帧是否推流）
    private GridView gridSeatsParty;           // 标准房/聚会房主位下方网格
    private View partySeatArea, roomCenter, roomCompanionHint;
    private TextView txtCompanionProgress;
    private android.view.ViewGroup mainSeatSlot;
    private View mainSeatView;                 // 标准房/聚会房顶部主位（1号座）

    private final ArrayList<JSONObject> roomChatRows = new ArrayList<>();
    private final ArrayList<String> roomActivityLines = new ArrayList<>();
    private final ArrayList<String> roomActivityIds = new ArrayList<>();
    private int selectedGift = -1;
    private int giftCount = 1;
    private int giftCategory = 0;
    private String giftTargetId = "";
    private String giftTargetPublicId = "";
    private String giftTargetName = "全场";
    private final ArrayList<Integer> giftIndexes = new ArrayList<>();
    private GiftCardAdapter giftCardAdapter;

    private VoiceManager voice;
    private FxOverlay fx;
    private VoiceManager.SpeakingListener speakingCb;
    private final Handler diagHandler = new Handler(Looper.getMainLooper());
    private String qualityLabel = "等待语音连接";
    private String myId, myPublicId, myName, roomId, roomName, roomAvatar = "";
    private boolean canCustomizeRoomName;
    private boolean isHost = false, micOn = false;
    private boolean isModerator = false;
    private boolean roomLocked = false;
    private int lastMemberCount = 0, lastSpectatorCount = 0;
    private JSONArray lastWaitingMembers = new JSONArray();
    private String pendingPacketId = "", pendingPacketRoomId = "";
    private boolean queued = false;
    private int queueCount = 0;
    private String roomAnnouncement = "";
    private final java.util.HashSet<String> adminIds = new java.util.HashSet<>();
    private final java.util.HashSet<String> vipIds = new java.util.HashSet<>();
    private String lastQualityState = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_voice_room);
        EdgeToEdgeHelper.apply(this);

        txtTitle = findViewById(R.id.vrTitle);
        txtRoomNo = findViewById(R.id.vrRoomNo);
        txtRoomLevel = findViewById(R.id.vrRoomLevel);
        txtQuality = findViewById(R.id.vrQuality);
        listChat = findViewById(R.id.vrChat);
        txtChatEmpty = findViewById(R.id.vrChatEmpty);
        roomChatAdapter = new RoomChatAdapter(this, roomChatRows,
                (publicId, name, avatar) -> showRoomChatUserMenu(publicId, name, avatar));
        listChat.setAdapter(roomChatAdapter);
        listChat.setTranscriptMode(ListView.TRANSCRIPT_MODE_ALWAYS_SCROLL);
        listChat.setStackFromBottom(true);
        txtRoomOnline = findViewById(R.id.roomOnline);
        txtMicCount = findViewById(R.id.micCount);
        txtRoomOnline.setOnClickListener(v -> showRoomRoster());
        txtDiamonds = findViewById(R.id.vrDiamonds);
        btnRoomLike = findViewById(R.id.roomLikeBtn);
        txtRelationshipHint = findViewById(R.id.roomRelationshipHint);
        roomRocketBanner = findViewById(R.id.roomRocketBanner);
        roomLikeChestBanner = findViewById(R.id.roomLikeChestBanner);
        roomActivityPanel = findViewById(R.id.roomActivityPanel);
        roomActivityText = findViewById(R.id.roomActivityText);
        roomQuickLinks = findViewById(R.id.roomQuickLinks);
        roomQuickLinkCard = findViewById(R.id.roomQuickLinkCard);
        roomQuickLinkClose = findViewById(R.id.roomQuickLinkClose);
        roomQuickLinkBadge = findViewById(R.id.roomQuickLinkBadge);
        roomQuickLinkTitle = findViewById(R.id.roomQuickLinkTitle);
        roomQuickLinkSub = findViewById(R.id.roomQuickLinkSub);
        roomQuickLinkDots = findViewById(R.id.roomQuickLinkDots);
        roomQuickLinkCard.setOnClickListener(v -> openCurrentRoomPromotion());
        roomQuickLinkClose.setOnClickListener(v -> dismissRoomPromotions());
        waitingStrip = findViewById(R.id.waitingStrip);
        waitingAvatars = findViewById(R.id.waitingAvatars);
        waitingCount = findViewById(R.id.waitingCount);
        roomMoodTag = findViewById(R.id.roomMoodTag);
        roomMoodTitle = findViewById(R.id.roomMoodTitle);
        roomMoodSub = findViewById(R.id.roomMoodSub);
        roomMoodCover = findViewById(R.id.roomMoodCover);
        roomMoodCard = findViewById(R.id.roomMoodCard);
        edtMsg = findViewById(R.id.vrInput);
        btnMic = findViewById(R.id.vrMic);
        txtMicLabel = findViewById(R.id.vrMicLabel);
        btnSpeaker = findViewById(R.id.vrSpeaker);
        btnSeatAction = findViewById(R.id.vrSeatAction);
        btnQueueAction = findViewById(R.id.vrQueueAction);
        btnMore = findViewById(R.id.vrMore);
        btnRoomManage = findViewById(R.id.vrRoomManage);
        btnRoomStats = findViewById(R.id.vrRoomStats);
        btnReportRoom = findViewById(R.id.vrReportRoom);
        roomMorePanel = findViewById(R.id.roomMorePanel);
        if (btnRoomLike != null) btnRoomLike.setOnClickListener(v -> send("room_like", null));
        if (btnRoomStats != null) btnRoomStats.setOnClickListener(v -> send("room_stats", null));
        if (roomRocketBanner != null) roomRocketBanner.setOnClickListener(v -> openPendingRocket());
        if (roomLikeChestBanner != null) roomLikeChestBanner.setOnClickListener(v -> onLikeChestClick());
        if (roomActivityPanel != null) roomActivityPanel.setOnClickListener(v -> showRoomActivity());
        gridSeats = findViewById(R.id.vrSeats);
        gridSeatsParty = findViewById(R.id.vrSeatsParty);
        roomTable = findViewById(R.id.roomTable);
        partySeatArea = findViewById(R.id.partySeatArea);
        roomCompanionHint = findViewById(R.id.roomCompanionHint);
        txtCompanionProgress = findViewById(R.id.companionProgress);
        mainSeatSlot = (android.view.ViewGroup) findViewById(R.id.mainSeatSlot);
        relationStage = findViewById(R.id.relationStage);
        if (relationStage != null) relationStage.bind(mainSeatSlot, gridSeats, gridSeatsParty);
        roomCenter = findViewById(R.id.roomCenter);
        gridGifts = findViewById(R.id.vrGiftGrid);
        giftPanel = findViewById(R.id.vrGiftPanel);
        roomActionBar = findViewById(R.id.actionBar);
        giftHint = findViewById(R.id.vrGiftHint);
        giftTarget = findViewById(R.id.vrGiftTarget);
        giftCost = findViewById(R.id.vrGiftCost);
        giftTargetStrip = findViewById(R.id.vrGiftTargetStrip);
        giftTabs = new TextView[] {
                findViewById(R.id.vrGiftTabCommon),
                findViewById(R.id.vrGiftTabHot),
                findViewById(R.id.vrGiftTabBig)
        };
        giftCounts = new TextView[] {
                findViewById(R.id.vrGiftCount1),
                findViewById(R.id.vrGiftCount5),
                findViewById(R.id.vrGiftCount10)
        };
        tetrisBar = findViewById(R.id.tetrisBar);
        screenBar = findViewById(R.id.screenBar);

        myName = getSharedPreferences("kaimaila", MODE_PRIVATE).getString("name", "");
        myPublicId = getSharedPreferences("kaimaila", MODE_PRIVATE).getString("publicId", "");
        myId = Net.get().myId;
        fx = new FxOverlay(this);
        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();

        JSONObject room = null;
        try {
            JSONObject msg = new JSONObject(getIntent().getStringExtra("room"));
            // 旁观者身份必须在 onCreate 就拿到：ZEGO 在 startVoice() 里会立即开推流，
            // 等到 room_joined 再静音已经晚了，音轨早 Publish 出去了。
            spectator = msg.optBoolean("spectator", false);
            JSONArray initSeats = msg.optJSONArray("seats");
            if (initSeats != null) {
                for (int i = 0; i < initSeats.length(); i++) {
                    JSONObject s = initSeats.optJSONObject(i);
                    if (s != null && isMyUserToken(wireUserToken(s))) {
                        seatedAtStart = true; break;
                    }
                }
            }
            room = msg.optJSONObject("room");
            if (room == null) room = msg;
        } catch (Exception ignored) { }
        roomName = room != null ? room.optString("name") : "语音房";
        roomId = room != null ? room.optString("id") : "";
        txtTitle.setText(roomName);
        txtRoomNo.setText("房间号 " + roomId);
        hostIdOfLast = room != null ? room.optString("hostPublicId", room.optString("hostId", "")) : null;
        isHost = isMyUserToken(hostIdOfLast);
        if (room != null) {
            roomKind = room.optString("kind", "chat");
            seatLimit = room.optInt("seatLimit", 9);
            if (seatLimit < 2 || seatLimit > MAX_SEATS) seatLimit = 9;
            applyRoomControlState(room);
            updateRoomLikes(room);
        }
        isModerator = isHost || adminIds.contains(myPublicId) || adminIds.contains(myId);
        applyRoomMood();
        applyRoomLayout();

        // 座位网格
        gridSeats.setAdapter(new SeatAdapter(0, seatLimit > 9));
        gridSeats.setOnItemClickListener((p, v, pos, id) -> {
            int seat = normalSeatNumberAt(pos);
            if (seat > 0) onSeatTouch(seat);
        });
        gridSeats.setOnItemLongClickListener((p, v, pos, id) -> {
            int seat = normalSeatNumberAt(pos);
            if (seat > 0) showSeatManage(seat);
            return true;
        });
        if (usesRaisedHostLayout()) {
            gridSeatsParty.setAdapter(new SeatAdapter(1, usesCompactNineSeatStage() || "party".equals(roomKind)));
            gridSeatsParty.setOnItemClickListener((p, v, pos, id) -> onSeatTouch(pos + 2));
            gridSeatsParty.setOnItemLongClickListener((p, v, pos, id) -> showSeatManage(pos + 2));
        }

        // 公屏由服务端消息驱动，头像缓存统一由 Net 在分发前更新。
        // 礼物面板
        buildGiftPanel();
        giftListener = new GiftManager.Listener() {
            @Override public void onCatalog(List<GiftManager.Gift> gifts, int diamonds,
                                            int sentGifts, int received) {
                txtDiamonds.setText("💎 " + diamonds + " · 赠礼券 " + GiftManager.get().freeGiftTickets());
                refreshGiftPanel();
                updateGiftSummary();
            }
            @Override public void onGiftResult(boolean ok, String msg, int balance) {
                Button send = findViewById(R.id.vrSendGift);
                if (send != null) { send.setEnabled(true); updateGiftSummary(); }
                if (!ok) toast(msg);
                else {
                    if (balance >= 0) txtDiamonds.setText("💎 " + balance + " · 赠礼券 " + GiftManager.get().freeGiftTickets());
                    // 送礼会改变 VIP/经验/称号/房间贡献；房间页也要立即以服务端资料刷新，
                    // 不等用户返回大厅，避免“钻石扣了但身份展示没变”的断链。
                    PlatformManager.get().refresh();
                }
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
                fx.showGiftDetail(b, sub);
            }
        };
        GiftManager.get().setListener(giftListener);
        GiftManager.get().requestCatalog();

        // 连接状态与本地音量分开呈现；ICE 连通不代表对方实际听感清晰。
        voice.setQualityListener((level, peerId) -> runOnUiThread(() -> {
            String[] labels = {"语音未连接", "语音连接中断", "语音正在连接", "语音链路已连接"};
            qualityLabel = level >= 0 && level < labels.length ? labels[level] : "等待语音连接";
        }));
        // ZEGO 音量直接驱动"我在说话"：用自己的采集电平，避开 AudioRecord 抢麦克风
        ZegoAudio.get(this).setLevelListener(level -> runOnUiThread(() -> {
            boolean zegoOn = ZegoAudio.get(RoomActivity.this).isStarted();
            if (zegoOn) {
                int lv = Math.round(ZegoAudio.getLastLevel());
                String state = lv > 12 ? " 说话中✓" : " 静音";
                // 音量回调远高于人眼需要，只在质量或说话/静音状态变化时更新文字；
                // 连续数值不进入 UI，避免无意义重绘、无障碍事件和面板卡顿。
                String qualityState = qualityLabel + " · 🎙ZEGO" + state;
                if (!qualityState.equals(lastQualityState)) {
                    txtQuality.setText(qualityState);
                    lastQualityState = qualityState;
                }
                // 已上麦时同步点亮自己的光圈
                if (myId != null) {
                    for (int i = 0; i < seatLimit; i++) {
                        if (isMyUserToken(seatIds[i])) {
                            boolean on = lv > 12;
                            if (seatSpeaking[i] != on) {
                                seatSpeaking[i] = on;
                                refreshSeatViews();
                            }
                            break;
                        }
                    }
                }
            }
        }));
        diagHandler.post(new Runnable() {
            @Override public void run() {
                if (!ZegoAudio.get(RoomActivity.this).isStarted()) {
                    String mic;
                    if (!micOn) mic = "🎙未开麦（点底部话筒）";
                    else if (!voice.isLevelRunning()) mic = "🎙检测失败";
                    else mic = "🎙" + voice.getLastRms() + (voice.isSpeaking() ? " 说话中✓" : " 静音");
                    txtQuality.setText(qualityLabel + " · " + mic);
                }
                diagHandler.postDelayed(this, 700);
            }
        });

        // 本地说话检测：我的光圈立即亮/灭，不必等服务器回传
        speakingCb = (on, level, channel) -> {
            if (!"room".equals(channel)) return;
            runOnUiThread(() -> {
                if (myId == null) myId = Net.get().myId; // 身份可能晚于本页到达，实时取一次
                if (myId == null) return;
                for (int i = 0; i < seatLimit; i++) {
                    if (isMyUserToken(seatIds[i])) {
                        seatSpeaking[i] = on;
                        // 统一走 adapter 渲染：GridView 会复用 View，直接改缓存引用可能点亮错位麦位
                        refreshSeatViews();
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
        updateSeatActionLabel();
        updatePermissionHint();
        btnSpeaker.setText(voice.isSpeakerOn() ? "🔊" : "🎧");

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        send("room_seats", null);   // 拉取当前麦位快照
        send("room_activity", null); // 拉取服务端统一房间动态
        requestRoomPromotions();

        // 从大厅「一起看电影 / 街机 / 屏幕共享」进来时，房间已建好，
        // 这里自动打开对应功能页；过去这些入口直接进空壳页，服务端拒绝所有操作。
        String overlay = getIntent().getStringExtra("overlay");
        if (!TextUtils.isEmpty(overlay)) {
            getIntent().removeExtra("overlay"); // 只跳一次，转屏/返回不重复
            final String which = overlay;
            findViewById(android.R.id.content).post(() -> {
                if ("watch".equals(which)) openOverlay(WatchActivity.class);
                else if ("arcade".equals(which)) openOverlay(ArcadeActivity.class);
                else if ("screen".equals(which)) openScreenShare(true);
            });
        }
        // 公屏只呈现真实用户消息和服务端事件；操作提示由控件本身承载。
    }

    /** 房型视觉与行为同源：同一间房的主题图、文案、座位规则保持一致。 */
    private void applyRoomMood() {
        int cover = R.drawable.au_cover_chat;
        String tag = "聊天房 · 随时进来聊几句";
        String title = "今天聊点什么？";
        String sub = "先坐下，朋友会慢慢来";
        if ("companion".equals(roomKind)) {
            cover = R.drawable.au_cover_companion;
            tag = "陪伴房 · 两个人安静开麦";
            title = "给彼此留一点时间";
            sub = "两个人的慢节奏，适合聊天、听歌和陪伴";
        } else if ("dating".equals(roomKind)) {
            tag = "语音交友 · 8 人同场";
            title = "心动派对 · 声音先认识";
            sub = "点麦位看资料 · 关系只展示真实确认结果";
        } else if ("party".equals(roomKind)) {
            cover = R.drawable.au_cover_chat;
            tag = "派对房 · 多人互动更热闹";
            title = "一起热闹起来";
            sub = "上麦、表情、礼物和小游戏，都在这一局里";
        } else if ("wedding".equals(roomKind)) {
            cover = R.drawable.au_cover_companion;
            tag = "婚礼仪式 · 受邀宾客专属";
            title = "把喜欢的人请到身边";
            sub = "新人、主持人和受邀角色已由服务端安排";
        } else if ("ww".equals(roomKind)) {
            cover = R.drawable.au_cover_wolf;
            tag = "狼人杀 · 6～12 人推理";
            title = "今晚谁在说谎？";
            sub = "进入游戏前先在房间集合，准备好就开局";
        } else if ("game".equals(roomKind) || "tr".equals(roomKind)) {
            cover = R.drawable.au_cover_arcade;
            tag = "方块对战 · 1v1 / 2v2";
            title = "来一局轻松对战";
            sub = "先上麦组队，准备好了再开始游戏";
        }
        if (roomMoodCover != null) roomMoodCover.setImageResource(cover);
        ImageView backdrop = findViewById(R.id.voiceBackdrop);
        if (backdrop != null) {
            backdrop.setImageResource("companion".equals(roomKind) ? R.drawable.au_cover_companion : cover);
            boolean showBackdrop = "dating".equals(roomKind) || "companion".equals(roomKind);
            backdrop.setVisibility(showBackdrop ? View.VISIBLE : View.GONE);
        }
        if (roomMoodTag != null) roomMoodTag.setText(tag);
        if (roomMoodTitle != null) roomMoodTitle.setText(title);
        if (roomMoodSub != null) roomMoodSub.setText(sub);
        boolean compactPartyRoom = "party".equals(roomKind);
        if (roomMoodTag != null) roomMoodTag.setVisibility(compactPartyRoom ? View.GONE : View.VISIBLE);
        if (roomMoodSub != null) roomMoodSub.setVisibility(compactPartyRoom || "dating".equals(roomKind) ? View.GONE : View.VISIBLE);
        boolean atmosphereRoom = "companion".equals(roomKind) || "dating".equals(roomKind) || compactPartyRoom
                || "wedding".equals(roomKind);
        if (roomMoodCard != null) {
            roomMoodCard.setVisibility(atmosphereRoom ? View.VISIBLE : View.GONE);
            ViewGroup.LayoutParams moodParams = roomMoodCard.getLayoutParams();
            if (moodParams != null) {
                moodParams.height = dp(compactPartyRoom ? 44 : "dating".equals(roomKind) ? 54 : 72);
                roomMoodCard.setLayoutParams(moodParams);
            }
        }
        View seatHeader = findViewById(R.id.seatSectionHeader);
        if (seatHeader != null) seatHeader.setVisibility(compactPartyRoom || "dating".equals(roomKind) ? View.GONE : View.VISIBLE);
        View root = findViewById(R.id.voiceRoot);
        if (root != null) root.setBackgroundResource("companion".equals(roomKind)
                ? R.drawable.bg_voice_companion : R.drawable.bg_voice_aurora);
    }

    /** 九座标准房主位居中，下方两排各四座；陪伴房保留双座网格。 */
    private boolean usesCompactNineSeatStage() {
        return seatLimit == 9 && !"companion".equals(roomKind) && !"party".equals(roomKind);
    }

    private boolean usesRaisedHostLayout() {
        return "party".equals(roomKind) || usesCompactNineSeatStage();
    }

    private boolean usesDatingRingLayout() { return "dating".equals(roomKind) && seatLimit == 8; }

    private boolean isSeatVoiceRoom() {
        return "companion".equals(roomKind) || "party".equals(roomKind) || "dating".equals(roomKind);
    }

    private int normalSeatNumberAt(int position) {
        if (position < 0) return 0;
        if (usesDatingRingLayout()) {
            if (position >= 9) return 0;
            return position < 4 ? position + 1 : position == 4 ? 0 : position;
        }
        return position < seatLimit ? position + 1 : 0;
    }

    private void applyRoomLayout() {
        if (usesRaisedHostLayout()) {
            if (mainSeatSlot != null) mainSeatSlot.setVisibility(View.VISIBLE);
            roomCenter.setVisibility(View.GONE);
            gridSeats.setVisibility(View.GONE);
            partySeatArea.setVisibility(View.VISIBLE);
            boolean compactNineSeatStage = usesCompactNineSeatStage();
            boolean compactSocialStage = compactNineSeatStage || "party".equals(roomKind);
            if (roomTable != null && roomTable.getLayoutParams() instanceof android.widget.LinearLayout.LayoutParams) {
                android.widget.LinearLayout.LayoutParams tableParams =
                        (android.widget.LinearLayout.LayoutParams) roomTable.getLayoutParams();
                tableParams.weight = "party".equals(roomKind) ? 2.2f : 1.05f;
                roomTable.setMinimumHeight(dp("party".equals(roomKind) ? 360 : 232));
                roomTable.setLayoutParams(tableParams);
            }
            View chatPanel = findViewById(R.id.vrChatPanel);
            if (chatPanel != null && chatPanel.getLayoutParams() instanceof android.widget.LinearLayout.LayoutParams) {
                android.widget.LinearLayout.LayoutParams chatParams =
                        (android.widget.LinearLayout.LayoutParams) chatPanel.getLayoutParams();
                chatParams.weight = "party".equals(roomKind) ? 1.05f : 1.35f;
                chatPanel.setMinimumHeight(dp("party".equals(roomKind) ? 132 : 144));
                chatPanel.setLayoutParams(chatParams);
            }
            if (mainSeatSlot != null) {
                ViewGroup.LayoutParams slotParams = mainSeatSlot.getLayoutParams();
                slotParams.width = compactSocialStage ? ViewGroup.LayoutParams.MATCH_PARENT : dp(72);
                slotParams.height = dp(compactSocialStage ? 52 : 100);
                mainSeatSlot.setLayoutParams(slotParams);
            }
            // 普通社交房与17人派对房共用紧凑主位，保证小屏首屏可见全部真实麦位。
            if (mainSeatSlot != null && mainSeatView == null) {
                int seatLayout = compactSocialStage
                        ? R.layout.item_voice_seat_host : R.layout.item_voice_seat;
                mainSeatView = getLayoutInflater().inflate(seatLayout, mainSeatSlot, false);
                mainSeatSlot.addView(mainSeatView);
                mainSeatSlot.setOnClickListener(v -> onSeatTouch(1));
                mainSeatSlot.setOnLongClickListener(v -> showSeatManage(1));
                TextView avatar = mainSeatView.findViewById(R.id.vsAvatar);
                avatar.setOnClickListener(v -> showSeatMenu(1));
            }
            // 九座房采用房主主位加两排四席；关系线只按服务端确认的关系绘制。
            if (gridSeatsParty != null) {
                gridSeatsParty.setNumColumns(4);
                gridSeatsParty.setHorizontalSpacing(dp(8));
                gridSeatsParty.setVerticalSpacing(dp(6));
            }
        } else {
            partySeatArea.setVisibility(View.GONE);
            if (mainSeatSlot != null) mainSeatSlot.setVisibility(View.GONE);
            // 标准语音房只展示麦位；中心圆盘属于旧验收/游戏房视觉，不再占据第 5 个位置。
            roomCenter.setVisibility(View.GONE);
            gridSeats.setVisibility(View.VISIBLE);
            boolean compactGrid = seatLimit > 9;
            if (gridSeats.getAdapter() instanceof SeatAdapter
                    && ((SeatAdapter) gridSeats.getAdapter()).compact != compactGrid) {
                gridSeats.setAdapter(new SeatAdapter(0, compactGrid));
            }
            gridSeats.setNumColumns(usesDatingRingLayout() ? 3
                    : "companion".equals(roomKind) ? 2 : compactGrid ? 4 : 3);
            gridSeats.setHorizontalSpacing(dp(usesDatingRingLayout() ? 4 : 6));
            gridSeats.setVerticalSpacing(dp(usesDatingRingLayout() ? 2 : 4));
            if (roomTable != null && roomTable.getLayoutParams() instanceof android.widget.LinearLayout.LayoutParams) {
                android.widget.LinearLayout.LayoutParams tableParams =
                        (android.widget.LinearLayout.LayoutParams) roomTable.getLayoutParams();
                boolean companionRoom = "companion".equals(roomKind);
                tableParams.weight = usesDatingRingLayout() ? 1.05f : companionRoom ? 0.85f : 1.1f;
                int columns = compactGrid ? 4 : usesDatingRingLayout() ? 3
                        : companionRoom ? 2 : 3;
                int rows = (seatLimit + columns - 1) / columns;
                int seatHeight = compactGrid ? 74 : 100;
                int rowGap = usesDatingRingLayout() ? 2 : 4;
                int minGridHeight = rows * seatHeight + Math.max(0, rows - 1) * rowGap + 12;
                int minTableHeight = usesDatingRingLayout() ? 240 : companionRoom ? 220
                        : Math.max(196, minGridHeight);
                roomTable.setMinimumHeight(dp(minTableHeight));
                roomTable.setLayoutParams(tableParams);
            }
            View chatPanel = findViewById(R.id.vrChatPanel);
            if (chatPanel != null && chatPanel.getLayoutParams() instanceof android.widget.LinearLayout.LayoutParams) {
                android.widget.LinearLayout.LayoutParams chatParams =
                        (android.widget.LinearLayout.LayoutParams) chatPanel.getLayoutParams();
                boolean companionRoom = "companion".equals(roomKind);
                chatParams.weight = usesDatingRingLayout() ? 1.35f : companionRoom ? 1.4f : 1.25f;
                chatPanel.setMinimumHeight(dp(compactGrid ? 104
                        : usesDatingRingLayout() ? 144 : companionRoom ? 160 : 144));
                chatPanel.setLayoutParams(chatParams);
            }
            if (relationStage != null) relationStage.setNormalSeatPositions(usesDatingRingLayout()
                    ? new int[]{1, 2, 3, 4, 0, 5, 6, 7, 8} : null);
            if (roomCompanionHint != null) {
                roomCompanionHint.setVisibility("companion".equals(roomKind) ? View.VISIBLE : View.GONE);
            }
        }
        // 陪伴房/聚会房是纯聊天房，隐藏游戏类入口
        if (isSeatVoiceRoom()) {
            if (tetrisBar != null) tetrisBar.setVisibility(View.GONE);
            if (screenBar != null) screenBar.setVisibility(View.GONE);
            // 方块入口也要隐藏：这类房是纯聊天房，服务端 tr_start 会拒绝，
            // 留着按钮点了没反应（且会把已隐藏的 tetrisBar 切出来造成空白）。
            int[] hide = {R.id.vrWolf, R.id.vrWatch, R.id.vrArcade, R.id.vrScreen,
                    R.id.vrAiFill, R.id.vrTetris};
            for (int id : hide) { View v = findViewById(id); if (v != null) v.setVisibility(View.GONE); }
        }
    }

    /** 刷新所有麦位视图（普通网格 / 标准房1+4+4 / 聚会房17座） */
    private void refreshSeatViews() {
        if (gridSeats.getAdapter() != null) ((BaseAdapter) gridSeats.getAdapter()).notifyDataSetChanged();
        if (gridSeatsParty != null && gridSeatsParty.getAdapter() != null)
            ((BaseAdapter) gridSeatsParty.getAdapter()).notifyDataSetChanged();
        renderMainSeat();
    }

    /** 我是否已上座 */
    private boolean amISeated() {
        if (myId == null) return false;
        for (int i = 0; i < seatLimit; i++) if (isMyUserToken(seatIds[i])) return true;
        return false;
    }

    /** 陪伴房/聚会房：未上座者麦克风置灰，明确"只能打字" */
    private void updateMicAvailability() {
        if (btnMic == null) return;
        boolean chatRoom = isSeatVoiceRoom();
        boolean canSpeak = !chatRoom || amISeated();
        btnMic.setEnabled(canSpeak);
        btnMic.setAlpha(canSpeak ? 1f : 0.4f);
        if (chatRoom && !canSpeak) {
            micOn = false;
            voice.setMicEnabled(false);
            try { ZegoAudio.get(this).setMicEnabled(false); } catch (Exception ignored) { }
        }
        updateMicIcon();
        updateSeatActionLabel();
    }

    /** 底部主操作：我已上麦时下麦，否则取第一个空位。 */
    private void toggleMySeat() {
        int current = mySeat();
        if (current > 0) {
            send("room_leave_seat", null);
            return;
        }
        if (spectator) {
            toast("当前麦位已满，只能打字聊天");
            return;
        }
        for (int i = 0; i < seatLimit; i++) {
            if (seatIds[i] == null || seatIds[i].isEmpty()) {
                JSONObject o = new JSONObject();
                try { o.put("seat", i + 1); } catch (Exception ignored) { }
                send("room_take_seat", o);
                return;
            }
        }
        toast("麦位已满，请排队等候");
    }

    private int mySeat() {
        if (myId == null) return 0;
        for (int i = 0; i < seatLimit; i++) if (isMyUserToken(seatIds[i])) return i + 1;
        return 0;
    }

    private void updateSeatActionLabel() {
        if (btnSeatAction == null) return;
        int current = mySeat();
        btnSeatAction.setText(current > 0 ? "下麦" : spectator ? "满员" : "上麦");
        btnSeatAction.setEnabled(current > 0 || !spectator);
        btnSeatAction.setAlpha(btnSeatAction.isEnabled() ? 1f : 0.45f);
    }

    private void updatePermissionHint() {
        // 房主/管理员能力从头像菜单和房间工具进入，标题区不再重复显示说明文字。
        if (btnRoomManage != null) btnRoomManage.setVisibility(isModerator ? View.VISIBLE : View.GONE);
    }

    private void applyRoomControlState(JSONObject rm) {
        if (rm == null) return;
        roomAnnouncement = rm.optString("announcement", "");
        if (rm.has("avatar")) roomAvatar = rm.optString("avatar", "");
        updateRoomProfilePermission(rm);
        roomLocked = rm.optBoolean("locked", false);
        lastMemberCount = rm.optInt("count", lastMemberCount);
        lastSpectatorCount = rm.optInt("spectatorCount", lastSpectatorCount);
        if (!TextUtils.isEmpty(rm.optString("name", ""))) {
            roomName = rm.optString("name");
            if (txtTitle != null) txtTitle.setText(roomName);
        }
        adminIds.clear();
        JSONArray aa = rm.optJSONArray("admins");
        if (aa != null) for (int i = 0; i < aa.length(); i++) {
            String id = aa.optString(i, "");
            if (!TextUtils.isEmpty(id)) adminIds.add(id);
        }
        vipIds.clear();
        JSONArray vv = rm.optJSONArray("vips");
        if (vv != null) for (int i = 0; i < vv.length(); i++) {
            String id = vv.optString(i, ""); if (!TextUtils.isEmpty(id)) vipIds.add(id);
        }
        isModerator = isHost || adminIds.contains(myPublicId) || adminIds.contains(myId);
        JSONArray qq = rm.optJSONArray("queue");
        queueCount = qq == null ? 0 : qq.length();
        updateWaiting(rm.optJSONArray("waiting"));
        updateMemberSummary();
        renderQueueButton();
        updatePermissionHint();
    }

    private void updateRoomProfilePermission(JSONObject source) {
        if (source == null) return;
        JSONObject level = source.optJSONObject("roomLevel");
        JSONObject benefits = level == null ? null : level.optJSONObject("benefits");
        if (benefits == null) benefits = source.optJSONObject("permissions");
        if (benefits != null && benefits.has("customProfile")) {
            canCustomizeRoomName = benefits.optBoolean("customProfile", false);
        }
    }

    private void updateRoomLikes(JSONObject data) {
        if (btnRoomLike == null || data == null) return;
        updateRoomLevelBadge(data);
        JSONObject likes = data.optJSONObject("likes");
        int count = likes == null ? data.optInt("likes", 0) : likes.optInt("likes", 0);
        btnRoomLike.setText("♥ " + count);
        JSONObject chest = data.optJSONObject("chest");
        if (chest == null && likes != null) chest = likes.optJSONObject("chest");
        renderLikeChest(chest, data);
    }

    private JSONObject lastLikeChest;
    private int lastRoomLevel = 0;

    /** 房间等级是房间身份的一部分，固定放在标题旁；经验和权益仍只由服务端返回。 */
    private void updateRoomLevelBadge(JSONObject source) {
        if (txtRoomLevel == null || source == null) return;
        JSONObject lv = source.optJSONObject("roomLevel");
        if (lv == null) lv = source.optJSONObject("room");
        int level;
        int exp;
        int next;
        if (lv != null) {
            level = lv.optInt("level", lastRoomLevel);
            exp = lv.optInt("exp", 0);
            next = lv.optInt("next", 0);
        } else if (source.has("level") || source.has("exp")) {
            level = source.optInt("level", lastRoomLevel);
            exp = source.optInt("exp", 0);
            next = source.optInt("next", 0);
        } else return;
        lastRoomLevel = Math.max(0, level);
        exp = Math.max(0, exp);
        next = Math.max(exp, next);
        txtRoomLevel.setText("Lv." + lastRoomLevel);
        txtRoomLevel.setContentDescription(next > exp
                ? "房间等级 " + lastRoomLevel + "，经验 " + exp + "，下一等级 " + next
                : "房间等级 " + lastRoomLevel + "，经验 " + exp);
    }

    private void renderLikeChest(JSONObject chest, JSONObject source) {
        lastLikeChest = chest;
        if (roomLikeChestBanner == null) return;
        JSONObject knownLevel = source == null ? null : source.optJSONObject("roomLevel");
        if (knownLevel == null && source != null) knownLevel = source.optJSONObject("room");
        if (knownLevel != null) lastRoomLevel = knownLevel.optInt("level", lastRoomLevel);
        if (chest == null || chest.length() == 0) {
            if (isModerator && lastRoomLevel >= 4) {
                roomLikeChestBanner.setText("🎁 发起点赞宝箱 · 邀请大家一起为房间加热");
                roomLikeChestBanner.setVisibility(View.VISIBLE);
            } else roomLikeChestBanner.setVisibility(View.GONE);
            return;
        }
        int progress = chest.optInt("progress", 0), target = chest.optInt("target", 0);
        if ("ready".equals(chest.optString("state"))) {
            roomLikeChestBanner.setText("🎁 点赞宝箱已集满 · 点击领取限时钻");
        } else {
            roomLikeChestBanner.setText("🎁 点赞宝箱 " + progress + "/" + target
                    + " · 还差 " + Math.max(0, target - progress) + " 个赞");
        }
        roomLikeChestBanner.setVisibility(View.VISIBLE);
    }

    private void onLikeChestClick() {
        try {
            if (lastLikeChest == null || lastLikeChest.length() == 0) {
                if (isModerator) send("room_like_chest_start", null);
                else toast("请等待房主或管理员发起点赞宝箱");
            } else if ("ready".equals(lastLikeChest.optString("state"))) {
                send("room_like_chest_claim", null);
            } else {
                toast("先为宝箱贡献一个房间赞，集满后即可领取");
            }
        } catch (Exception ignored) { }
    }

    private void updateMemberSummary() {
        int waiting = Math.max(0, lastSpectatorCount);
        int total = Math.max(Math.max(0, lastMemberCount), seatedCount + waiting);
        if (txtRoomOnline != null) {
            txtRoomOnline.setText(total + "人  ›");
            txtRoomOnline.setContentDescription("房间在线 " + total + " 人，点击查看麦上和麦下成员");
        }
        if (txtMicCount != null) {
            txtMicCount.setText("麦上 " + Math.max(0, seatedCount) + "/" + Math.max(0, seatLimit));
            txtMicCount.setContentDescription("麦上 " + Math.max(0, seatedCount)
                    + " 人，共 " + Math.max(0, seatLimit) + " 个麦位");
        }
    }

    private void showRoomRoster() {
        ArrayList<JSONObject> rows = new ArrayList<>();
        if (lastSeats != null) {
            for (int i = 0; i < lastSeats.length(); i++) {
                JSONObject person = lastSeats.optJSONObject(i);
                if (person == null) continue;
                addRoomRosterEntry(rows, person, person.optInt("seat", i + 1) + " 号麦");
            }
        }
        for (int i = 0; i < lastWaitingMembers.length(); i++) {
            JSONObject person = lastWaitingMembers.optJSONObject(i);
            if (person != null) addRoomRosterEntry(rows, person, "麦下");
        }
        if (rows.isEmpty()) {
            toast("房间成员信息正在同步");
            return;
        }

        RoomRosterAdapter adapter = new RoomRosterAdapter(this, rows);
        android.app.AlertDialog dialog = new android.app.AlertDialog.Builder(this)
                .setTitle("房间成员 · " + rows.size())
                .setAdapter(adapter, (d, which) -> {
                    JSONObject person = adapter.getItem(which);
                    String publicId = person.optString("publicId", "");
                    if (TextUtils.isEmpty(publicId)) {
                        toast("用户资料正在同步");
                        return;
                    }
                    showRoomChatUserMenu(publicId, person.optString("name", "玩家"),
                            person.optString("avatar", ""));
                })
                .setNegativeButton("关闭", null)
                .create();
        dialog.show();
        ThemeApplier.applyDialog(dialog);
    }

    private void addRoomRosterEntry(ArrayList<JSONObject> rows, JSONObject member, String place) {
        String publicId = member.optString("publicId", "");
        String name = member.optString("name", "玩家");
        if (TextUtils.isEmpty(name)) name = "玩家";
        String avatar = member.optString("avatar", "");
        if (TextUtils.isEmpty(avatar)) avatar = Avatar.of(publicId);
        String role = publicId.equals(hostIdOfLast) ? "房主"
                : adminIds.contains(publicId) ? "房管"
                : vipIds.contains(publicId) ? "贵宾" : "";
        JSONObject row = new JSONObject();
        try {
            row.put("publicId", publicId);
            row.put("name", name);
            row.put("avatar", avatar);
            row.put("place", place);
            row.put("role", role);
            rows.add(row);
        } catch (Exception ignored) { }
    }

    private void updateWaiting(JSONArray waiting) {
        lastWaitingMembers = waiting == null ? new JSONArray() : waiting;
        if (waitingStrip == null || waitingAvatars == null) return;
        waitingAvatars.removeAllViews();
        int count = waiting == null ? 0 : waiting.length();
        lastSpectatorCount = count;
        for (int i = 0; i < count && i < 24; i++) {
            JSONObject x = waiting.optJSONObject(i);
            if (x == null) continue;
            String publicId = x.optString("publicId", x.optString("id", ""));
            String name = x.optString("name", "玩家");
            String av = x.optString("avatar", "");
            if (TextUtils.isEmpty(av)) av = Avatar.of(publicId);
            TextView avatarView = new TextView(this);
            avatarView.setTextSize(20);
            avatarView.setGravity(android.view.Gravity.CENTER);
            Avatar.apply(avatarView, name, av);

            FrameLayout touchTarget = new FrameLayout(this);
            touchTarget.setContentDescription(TextUtils.isEmpty(publicId)
                    ? name + " · 麦下"
                    : name + " · 麦下 · 点击查看资料和互动");
            if (!TextUtils.isEmpty(publicId)) {
                final String targetId = publicId;
                final String targetName = name;
                final String targetAvatar = av;
                touchTarget.setClickable(true);
                touchTarget.setFocusable(true);
                touchTarget.setOnClickListener(view ->
                        showRoomChatUserMenu(targetId, targetName, targetAvatar));
                android.graphics.drawable.GradientDrawable mask = new android.graphics.drawable.GradientDrawable();
                mask.setShape(android.graphics.drawable.GradientDrawable.OVAL);
                mask.setColor(Color.WHITE);
                touchTarget.setForeground(new android.graphics.drawable.RippleDrawable(
                        android.content.res.ColorStateList.valueOf(0x55FFFFFF), null, mask));
            }
            FrameLayout.LayoutParams avatarLp = new FrameLayout.LayoutParams(
                    dp(34), dp(34), android.view.Gravity.CENTER);
            touchTarget.addView(avatarView, avatarLp);
            // 麦下头像保持 34dp 视觉尺寸，并给出 44dp 可触控区域。
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(44), dp(44));
            lp.setMargins(0, 0, dp(2), 0);
            waitingAvatars.addView(touchTarget, lp);
        }
        waitingStrip.setVisibility(count > 0 ? View.VISIBLE : View.GONE);
        if (giftPanel != null && giftPanel.getVisibility() == View.VISIBLE) renderGiftTargets();
        if (waitingCount != null) {
            waitingCount.setText(count > 0 ? count + "人" : "");
            waitingCount.setContentDescription(count + "人在麦下听房");
        }
        updateMemberSummary();
    }

    private void showRocket(JSONObject packet, String text) {
        if (roomRocketBanner == null || packet == null) return;
        pendingPacketId = packet.optString("id", "");
        pendingPacketRoomId = packet.optString("roomId", "");
        roomRocketBanner.setText(TextUtils.isEmpty(text)
                ? "🚀 火箭红包：" + packet.optInt("remaining", packet.optInt("total", 0)) + "钻 · 点击抢红包"
                : text + "  点击抢红包");
        roomRocketBanner.setVisibility(View.VISIBLE);
    }

    private void openPendingRocket() {
        if (TextUtils.isEmpty(pendingPacketId)) return;
        if (!TextUtils.isEmpty(pendingPacketRoomId) && !pendingPacketRoomId.equals(roomId)) {
            JSONObject o = new JSONObject();
            try { o.put("roomId", pendingPacketRoomId); } catch (Exception ignored) { }
            send("room_join", o);
            toast("正在进入红包房间…");
            return;
        }
        JSONObject o = new JSONObject();
        try { o.put("packetId", pendingPacketId); } catch (Exception ignored) { }
        send("red_packet_open", o);
    }

    private void showRoomStats(JSONObject m) {
        if (m == null) return;
        StringBuilder b = new StringBuilder();
        JSONObject lv = m.optJSONObject("roomLevel");
        b.append("房间等级：").append(lv == null ? 0 : lv.optInt("level", 0))
                .append(" · 经验 ").append(lv == null ? 0 : lv.optInt("exp", 0)).append("\n");
        b.append("累计点赞：").append(m.optInt("likes", 0))
                .append("  · 礼物贡献：").append(m.optInt("giftTotal", 0)).append("钻\n");
        b.append("房间贵宾：").append(m.optInt("vipCount", 0)).append("人\n\n");
        b.append("点赞榜\n");
        appendTop(b, m.optJSONArray("topLikers"), "点赞");
        b.append("\n贡献榜\n");
        appendTop(b, m.optJSONArray("topGifters"), "贡献");
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("房间数据")
                .setMessage(b.toString())
                .setPositiveButton("知道了", null).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private String roomActivityLine(JSONObject e) {
        if (e == null) return "";
        String text = e.optString("text", "").trim();
        if (!TextUtils.isEmpty(text)) return text;
        String actor = e.optString("actorName", "玩家");
        switch (e.optString("type", "")) {
            case "like": return actor + " 为房间点亮了赞";
            case "gift": return actor + " 送出了礼物";
            case "rocket": return actor + " 发射了火箭红包";
            default: return actor + " 有新的房间动态";
        }
    }

    private void renderRoomActivityEvent(JSONObject e) {
        if (e == null) return;
        String id = e.optString("eventId", "");
        if (!TextUtils.isEmpty(id) && roomActivityIds.contains(id)) return;
        String line = roomActivityLine(e);
        if (TextUtils.isEmpty(line)) return;
        if (!TextUtils.isEmpty(id)) roomActivityIds.add(0, id);
        roomActivityLines.add(0, line);
        while (roomActivityLines.size() > 30) roomActivityLines.remove(roomActivityLines.size() - 1);
        while (roomActivityIds.size() > 30) roomActivityIds.remove(roomActivityIds.size() - 1);
        updateRoomActivityPanel();
    }

    private void renderRoomActivity(JSONObject m) {
        roomActivityLines.clear();
        roomActivityIds.clear();
        JSONArray items = m == null ? null : m.optJSONArray("items");
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject e = items.optJSONObject(i);
                if (e == null) continue;
                String line = roomActivityLine(e);
                if (TextUtils.isEmpty(line)) continue;
                roomActivityLines.add(line);
                roomActivityIds.add(e.optString("eventId", ""));
            }
        }
        while (roomActivityLines.size() > 30) roomActivityLines.remove(roomActivityLines.size() - 1);
        while (roomActivityIds.size() > 30) roomActivityIds.remove(roomActivityIds.size() - 1);
        updateRoomActivityPanel();
    }

    private void updateRoomActivityPanel() {
        if (roomActivityPanel == null) return;
        boolean visible = !roomActivityLines.isEmpty();
        roomActivityPanel.setVisibility(visible ? View.VISIBLE : View.GONE);
        if (visible && roomActivityText != null) roomActivityText.setText(roomActivityLines.get(0));
    }

    private void showRoomActivity() {
        if (roomActivityLines.isEmpty()) { toast("房间暂时还没有动态"); return; }
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("房间动态")
                .setItems(roomActivityLines.toArray(new String[0]), null)
                .setPositiveButton("知道了", null).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void appendTop(StringBuilder b, JSONArray a, String label) {
        if (a == null || a.length() == 0) { b.append("暂无记录\n"); return; }
        for (int i = 0; i < a.length(); i++) {
            JSONObject x = a.optJSONObject(i);
            if (x != null) b.append(i + 1).append(". ").append(x.optString("name", "玩家"))
                    .append("  ").append(x.optLong("score", 0)).append(label).append("\n");
        }
    }

    private void updateRelationshipLinks(JSONArray links) {
        if (relationStage != null) relationStage.setLinks(links);
        if (txtRelationshipHint == null) return;
        if ("party".equals(roomKind) || links == null || links.length() == 0) {
            txtRelationshipHint.setText("");
            txtRelationshipHint.setVisibility(View.GONE);
            return;
        }
        txtRelationshipHint.setText("💍 已连接 " + links.length() + " 段关系 · 关系线来自已确认关系");
        txtRelationshipHint.setVisibility(View.VISIBLE);
    }

    private void renderQueueButton() {
        if (btnQueueAction == null) return;
        if (queued) btnQueueAction.setText("已排队" + (queueCount > 0 ? " " + queueCount : ""));
        else btnQueueAction.setText(queueCount > 0 ? "麦序 " + queueCount : "麦序");
    }

    private void bindClicks() {
        findViewById(R.id.vrLeave).setOnClickListener(v -> RoomSessionMiniPlayer.minimize(this));
        btnMic.setOnClickListener(v -> {
            // 陪伴房/聚会房：未上座（含满员旁观者）不能开麦，只能打字
            if (isSeatVoiceRoom() && !amISeated()) {
                toast("你还没上座：点一个空座位上麦后才能说话，现在只能打字");
                return;
            }
            // 房主禁麦：被禁麦者不能开麦
            for (int i = 0; i < seatLimit; i++) {
                if (isMyUserToken(seatIds[i]) && mutedFlags[i]) {
                    toast("你已被房主禁麦，无法开麦");
                    return;
                }
            }
            boolean zegoOn = ZegoAudio.get(this).isStarted();
            micOn = !micOn;
            if (zegoOn) {
                ZegoAudio.get(this).setMicEnabled(micOn);
            } else {
                voice.setMicEnabled(micOn);
            }
            updateMicIcon();
            toast(micOn ? "已开麦 · 说话时你的头像会亮绿色光圈"
                    : "已闭麦 · 光圈熄灭，点底部麦克风重新开麦");
        });
        btnSeatAction.setOnClickListener(v -> toggleMySeat());
        btnQueueAction.setOnClickListener(v -> showQueue());
        btnMore.setOnClickListener(v -> showRoomToolsSheet());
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
        findViewById(R.id.vrEmoji).setOnClickListener(v -> {
            if (amISeated()) showEmotionPicker();
            else showQuickRoomEmojiPicker();
        });
        findViewById(R.id.vrChatToggle).setOnClickListener(v -> {
            View panel = findViewById(R.id.vrChatPanel);
            boolean show = panel.getVisibility() != View.VISIBLE;
            panel.setVisibility(show ? View.VISIBLE : View.GONE);
            v.setContentDescription(show ? "收起公屏" : "展开公屏");
        });
        findViewById(R.id.vrGift).setOnClickListener(v -> {
            setGiftPanelVisible(giftPanel.getVisibility() != View.VISIBLE);
            tetrisBar.setVisibility(View.GONE);
            roomMorePanel.setVisibility(View.GONE);
            GiftManager.get().requestWallet();
        });
        findViewById(R.id.vrGiftTitle).setOnClickListener(v -> setGiftPanelVisible(false));
        // 送礼软引导：一点直接展开礼物面板
        findViewById(R.id.vrNudgeSend).setOnClickListener(v -> {
            setGiftPanelVisible(true);
            tetrisBar.setVisibility(View.GONE);
            screenBar.setVisibility(View.GONE);
            roomMorePanel.setVisibility(View.GONE);
            GiftManager.get().requestWallet();
        });
        findViewById(R.id.vrSendGift).setOnClickListener(v -> {
            if (GiftManager.get().isPending()) { toast("上一笔礼物正在核对余额，请稍候"); return; }
            if (selectedGift < 0) { toast("请先选择一个礼物"); return; }
            List<GiftManager.Gift> gs = GiftManager.get().gifts();
            if (selectedGift >= gs.size()) { toast("礼物列表加载中"); return; }
            GiftManager.Gift selected = gs.get(selectedGift);
            if (selected.free && GiftManager.get().freeGiftTickets() < giftCount) {
                toast("赠礼券不足，完成每日任务可领取");
                startActivity(new Intent(this, GrowthActivity.class));
                return;
            }
            if (!TextUtils.isEmpty(giftTargetPublicId)) {
                GiftManager.get().sendGiftPublicId(gs.get(selectedGift), giftTargetPublicId, giftCount);
            } else {
                GiftManager.get().sendGift(gs.get(selectedGift), giftTargetId, giftCount);
            }
            ((Button) findViewById(R.id.vrSendGift)).setEnabled(false);
            ((Button) findViewById(R.id.vrSendGift)).setText("核对余额…");
        });
        // 光圈自检：不依赖麦克风，直接点亮自己的头像光圈 2 秒
        // 用于一眼区分"渲染坏了"还是"麦克风没检测到声音"
        findViewById(R.id.vrTestRing).setOnClickListener(v -> {
            if (myId == null) myId = Net.get().myId;
            if (myId == null) { toast("还没连上服务器"); return; }
            boolean seated = false;
            for (int i = 0; i < seatLimit; i++) if (isMyUserToken(seatIds[i])) { seated = true; break; }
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
        // 本周贡献榜：接真实榜单页，不再是无响应的假入口
        findViewById(R.id.rankBtn).setOnClickListener(v ->
                startActivity(new android.content.Intent(this, RankActivity.class)));
        // 一起看电影：覆盖页接管语音握手与播放同步，进房前先摘掉本页监听
        findViewById(R.id.vrWatch).setOnClickListener(v -> openOverlay(WatchActivity.class));
        // 一起打街机：内置 H5 街机 + 权威比分榜
        findViewById(R.id.vrArcade).setOnClickListener(v -> openOverlay(ArcadeActivity.class));
        // 屏幕共享：展开两个触屏大按钮（共享我的 / 看朋友的）
        findViewById(R.id.vrScreen).setOnClickListener(v -> {
            setBottomPanelVisible(screenBar, screenBar.getVisibility() != View.VISIBLE);
            setBottomPanelVisible(tetrisBar, false);
            setGiftPanelVisible(false);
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
        // 点方块：进入独立的游戏化准备页（图2），不再展开语音房里的小按钮、也不直接开局
        findViewById(R.id.vrTetris).setOnClickListener(v -> openTetrisLobby());
        // 老的三个模式按钮保留但不再显示（tetrisBar 整体已隐藏），点也统一走准备页
        findViewById(R.id.tetris1v1).setOnClickListener(v -> openTetrisLobby());
        findViewById(R.id.tetris2v2).setOnClickListener(v -> openTetrisLobby());
        findViewById(R.id.tetrisFfa).setOnClickListener(v -> openTetrisLobby());
        btnRoomManage.setOnClickListener(v -> showRoomManage());
        btnReportRoom.setOnClickListener(v -> showRoomReport());
    }

    /** 麦序由服务端维护；客户端只提交加入/退出/抱麦请求并展示权威快照。 */
    private void showQueue() {
        final ArrayList<String> labels = new ArrayList<>();
        labels.add(queued ? "退出麦序" : "加入麦序");
        labels.add("查看当前麦序（" + queueCount + " 人）");
        if (isModerator) labels.add("抱第一位上麦");
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("麦序")
                .setItems(labels.toArray(new String[0]), (d, which) -> {
                    if (which == 0) send(queued ? "room_queue_leave" : "room_queue_join", null);
                    else if (which == 1) toast(queueCount == 0 ? "当前没有排队玩家" : "当前麦序共 " + queueCount + " 人");
                    else if (which == 2) send("room_queue_promote", null);
                })
                .setNegativeButton("关闭", null)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void showRoomManage() {
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("房间管理")
                .setItems(new String[]{"修改房间资料", "修改房间公告", "设置管理员", "设置房间贵宾", "房间封禁成员", "上锁/解锁", "关闭"},
                        (d, which) -> {
                            if (which == 0) showRoomProfileDialog();
                            else if (which == 1) showAnnouncementDialog();
                            else if (which == 2) showAdminPicker();
                            else if (which == 3) showVipPicker();
                            else if (which == 4) showBanPicker();
                            else if (which == 5) showRoomLockDialog();
                        })
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void showRoomProfileDialog() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(18), dp(4), dp(18), 0);
        EditText name = new EditText(this);
        name.setSingleLine(true); name.setHint("房间名称"); name.setText(roomName);
        name.setTextColor(0xFFF2F1FA); name.setHintTextColor(0xFF948EC0);
        name.setEnabled(canCustomizeRoomName);
        box.addView(name, new LinearLayout.LayoutParams(-1, dp(48)));
        if (!canCustomizeRoomName) {
            TextView nameHint = new TextView(this);
            nameHint.setText("房间图标可随时更换 · 房间名需 Lv.1 解锁");
            nameHint.setTextColor(0xFF9AA5C2);
            nameHint.setTextSize(12);
            nameHint.setGravity(Gravity.CENTER_VERTICAL);
            box.addView(nameHint, new LinearLayout.LayoutParams(-1, dp(30)));
        }

        LinearLayout avatarRow = new LinearLayout(this);
        avatarRow.setGravity(Gravity.CENTER_VERTICAL);
        roomProfileAvatarPreview = new ImageView(this);
        roomProfileAvatarPreview.setContentDescription("当前房间图标");
        renderRoomProfileAvatarPreview(roomAvatar);
        avatarRow.addView(roomProfileAvatarPreview,
                new LinearLayout.LayoutParams(dp(58), dp(58)));
        Button chooseAvatar = new Button(this);
        chooseAvatar.setText("选择房间图片");
        LinearLayout.LayoutParams chooseParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(48));
        chooseParams.leftMargin = dp(14);
        avatarRow.addView(chooseAvatar, chooseParams);
        box.addView(avatarRow);

        selectedRoomAvatar = "";
        roomAvatarSelected = false;
        chooseAvatar.setOnClickListener(v -> pickRoomAvatar());
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this).setTitle("房间资料")
                .setView(box).setNegativeButton("取消", null).setPositiveButton("保存", null).create();
        dlg.setOnShowListener(v -> dlg.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(x -> {
            String n = name.getText().toString().trim();
            if (n.length() < 1 || n.length() > 20) { toast("房间名称需为1~20个字符"); return; }
            JSONObject o = new JSONObject();
            try {
                o.put("name", n);
                if (roomAvatarSelected) o.put("avatar", selectedRoomAvatar);
            } catch (Exception ignored) { return; }
            send("room_profile_set", o);
            roomProfileAvatarPreview = null;
            dlg.dismiss();
        }));
        dlg.show(); ThemeApplier.applyDialog(dlg);
    }

    private void pickRoomAvatar() {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("image/*");
        startActivityForResult(picker, REQ_ROOM_AVATAR);
    }

    private void renderRoomProfileAvatarPreview(String value) {
        if (roomProfileAvatarPreview == null) return;
        Bitmap bitmap = Avatar.decode(value);
        if (bitmap != null) {
            RoundedBitmapDrawable image = RoundedBitmapDrawableFactory.create(getResources(), bitmap);
            image.setCircular(true);
            roomProfileAvatarPreview.setImageDrawable(image);
            roomProfileAvatarPreview.setBackground(null);
            roomProfileAvatarPreview.clearColorFilter();
            roomProfileAvatarPreview.setPadding(0, 0, 0, 0);
        } else {
            GradientDrawable fallback = new GradientDrawable();
            fallback.setShape(GradientDrawable.OVAL);
            fallback.setColor(0xFF26304A);
            fallback.setStroke(dp(1), 0xFF46D9E8);
            roomProfileAvatarPreview.setBackground(fallback);
            roomProfileAvatarPreview.setImageResource(R.drawable.ic_empty_voice_room);
            roomProfileAvatarPreview.setColorFilter(0xFFB9F8F1);
            int inset = dp(15);
            roomProfileAvatarPreview.setPadding(inset, inset, inset, inset);
        }
    }

    private String encodeRoomAvatar(Uri uri) {
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (InputStream input = getContentResolver().openInputStream(uri)) {
                if (input == null) return null;
                BitmapFactory.decodeStream(input, null, bounds);
            }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
            int sample = 1;
            while (Math.max(bounds.outWidth / sample, bounds.outHeight / sample) > 512) sample *= 2;
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            Bitmap decoded;
            try (InputStream input = getContentResolver().openInputStream(uri)) {
                if (input == null) return null;
                decoded = BitmapFactory.decodeStream(input, null, options);
            }
            if (decoded == null) return null;
            int side = Math.min(decoded.getWidth(), decoded.getHeight());
            Bitmap square = Bitmap.createBitmap(decoded,
                    (decoded.getWidth() - side) / 2, (decoded.getHeight() - side) / 2, side, side);
            Bitmap thumbnail = Bitmap.createScaledBitmap(square, 128, 128, true);
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            thumbnail.compress(Bitmap.CompressFormat.JPEG, 72, output);
            String encoded = "data:image/jpeg;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
            if (thumbnail != square && thumbnail != decoded) thumbnail.recycle();
            if (square != decoded) square.recycle();
            decoded.recycle();
            return encoded;
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_ROOM_AVATAR) return;
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        String encoded = encodeRoomAvatar(data.getData());
        if (encoded == null) { toast("图片处理失败，请换一张试试"); return; }
        selectedRoomAvatar = encoded;
        roomAvatarSelected = true;
        renderRoomProfileAvatarPreview(encoded);
        toast("已选择房间图片，保存资料后生效");
    }

    private void showRoomLockDialog() {
        if (!isHost) { toast("只有房主能设置房间密码"); return; }
        if (roomLocked) {
            new android.app.AlertDialog.Builder(this).setTitle("解除房间密码")
                    .setMessage("解除后所有人都可以直接进入房间")
                    .setNegativeButton("取消", null).setPositiveButton("解除", (d, w) -> {
                        JSONObject o = new JSONObject();
                        try { o.put("locked", false); } catch (Exception ignored) { }
                        send("room_lock_set", o);
                    })
                    .show();
            return;
        }
        EditText input = new EditText(this); input.setSingleLine(true); input.setHint("4~12位密码");
        input.setTextColor(0xFFF2F1FA); input.setHintTextColor(0xFF948EC0);
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this).setTitle("设置房间密码")
                .setView(input).setNegativeButton("取消", null).setPositiveButton("上锁", null).create();
        dlg.setOnShowListener(v -> dlg.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(x -> {
            JSONObject o = new JSONObject(); try { o.put("locked", true); o.put("password", input.getText().toString().trim()); } catch (Exception ignored) { return; }
            send("room_lock_set", o); dlg.dismiss();
        }));
        dlg.show(); ThemeApplier.applyDialog(dlg);
    }

    private void showAnnouncementDialog() {
        final EditText input = new EditText(this);
        input.setSingleLine(false);
        input.setHint("最多 120 字，介绍本房间的主题或规则");
        input.setText(roomAnnouncement);
        input.setTextColor(0xFFF2F1FA);
        input.setHintTextColor(0xFF948EC0);
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("房间公告")
                .setView(input)
                .setNegativeButton("取消", null)
                .setPositiveButton("发布", null)
                .create();
        dlg.setOnShowListener(v -> dlg.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(x -> {
            String text = input.getText().toString().trim();
            if (text.length() > 120) { toast("公告最多 120 字"); return; }
            JSONObject o = new JSONObject();
            try { o.put("text", text); } catch (Exception ignored) { return; }
            send("room_announcement_set", o);
            dlg.dismiss();
        }));
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private ArrayList<String> seatedMemberIds(boolean excludeSelf) {
        ArrayList<String> ids = new ArrayList<>();
        for (int i = 0; i < seatLimit; i++) {
            String id = seatIds[i];
            if (TextUtils.isEmpty(id) || (excludeSelf && isMyUserToken(id))) continue;
            ids.add(id);
        }
        return ids;
    }

    private String wireUserToken(JSONObject o) {
        if (o == null) return "";
        String publicId = o.optString("publicId", "");
        return TextUtils.isEmpty(publicId) ? o.optString("id", "") : publicId;
    }

    private boolean isMyUserToken(String token) {
        if (TextUtils.isEmpty(token)) return false;
        return token.equals(myPublicId) || (TextUtils.isEmpty(myPublicId) && token.equals(myId));
    }

    private String publicIdForSeat(String token) {
        if (TextUtils.isEmpty(token)) return "";
        if (token.equals(myId) && !TextUtils.isEmpty(myPublicId)) return myPublicId;
        for (int i = 0; i < seatLimit; i++) {
            if (token.equals(seatIds[i]) && !TextUtils.isEmpty(seatPublicIds[i])) return seatPublicIds[i];
        }
        // 新协议的座位 token 本身就是 publicId；旧快照没有映射时才返回空。
        // 开麦号是 1~12 位数字；新快照里座位 token 本身就是公开编号。
        return token.equals(myPublicId) || token.matches("[1-9]\\d{0,11}") ? token : "";
    }

    private void putRoomTarget(JSONObject o, String token) throws Exception {
        String publicId = publicIdForSeat(token);
        if (!TextUtils.isEmpty(publicId)) o.put("publicId", publicId);
        else o.put("id", token); // 旧快照没有开麦号时保留兼容回退
    }

    private void putSocialTarget(JSONObject o, String token) throws Exception {
        String publicId = publicIdForSeat(token);
        if (!TextUtils.isEmpty(publicId)) o.put("toPublicId", publicId);
        else o.put("to", token);
    }

    private void showAdminPicker() {
        if (!isHost) { toast("只有房主能设置管理员"); return; }
        final ArrayList<String> ids = seatedMemberIds(true);
        if (ids.isEmpty()) { toast("当前没有可设置的房间成员"); return; }
        String[] labels = new String[ids.size()];
        for (int i = 0; i < ids.size(); i++) {
            String id = ids.get(i);
            String publicId = publicIdForSeat(id);
            boolean admin = adminIds.contains(id) || (!TextUtils.isEmpty(publicId) && adminIds.contains(publicId));
            labels[i] = (admin ? "取消管理员 · " : "设置管理员 · ")
                    + seatNames[indexOfSeat(id)];
        }
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("设置管理员")
                .setItems(labels, (d, which) -> {
                    JSONObject o = new JSONObject();
                    try {
                        String id = ids.get(which), publicId = publicIdForSeat(id);
                        boolean admin = adminIds.contains(id) || (!TextUtils.isEmpty(publicId) && adminIds.contains(publicId));
                        putRoomTarget(o, id); o.put("admin", !admin);
                    }
                    catch (Exception ignored) { return; }
                    send("room_admin_set", o);
                }).setNegativeButton("关闭", null).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void showVipPicker() {
        final ArrayList<String> ids = seatedMemberIds(true);
        if (ids.isEmpty()) { toast("当前没有可设置的房间成员"); return; }
        String[] labels = new String[ids.size()];
        for (int i = 0; i < ids.size(); i++) {
            String id = ids.get(i);
            String publicId = publicIdForSeat(id);
            boolean vip = vipIds.contains(id) || (!TextUtils.isEmpty(publicId) && vipIds.contains(publicId));
            labels[i] = (vip ? "取消贵宾 · " : "设为贵宾 · ") + seatNames[indexOfSeat(id)];
        }
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this).setTitle("房间贵宾")
                .setItems(labels, (d, which) -> {
                    String id = ids.get(which); JSONObject o = new JSONObject();
                    try {
                        String publicId = publicIdForSeat(id);
                        boolean vip = vipIds.contains(id) || (!TextUtils.isEmpty(publicId) && vipIds.contains(publicId));
                        putRoomTarget(o, id); o.put("vip", !vip);
                    } catch (Exception ignored) { return; }
                    send("room_vip_set", o);
                }).setNegativeButton("关闭", null).create();
        dlg.show(); ThemeApplier.applyDialog(dlg);
    }

    private void showBanPicker() {
        final ArrayList<String> ids = seatedMemberIds(true);
        if (ids.isEmpty()) { toast("当前没有可封禁的房间成员"); return; }
        String[] labels = new String[ids.size()];
        for (int i = 0; i < ids.size(); i++) labels[i] = "⛔ 移出并封禁 · " + seatNames[indexOfSeat(ids.get(i))];
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("房间封禁成员")
                .setItems(labels, (d, which) -> {
                    JSONObject o = new JSONObject();
                    try { putRoomTarget(o, ids.get(which)); o.put("reason", "房间管理"); }
                    catch (Exception ignored) { return; }
                    send("room_ban_set", o);
                }).setNegativeButton("关闭", null).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private int indexOfSeat(String id) {
        for (int i = 0; i < seatLimit; i++) if (id.equals(seatIds[i])) return i;
        return 0;
    }

    private void showRoomReport() {
        final String[] reasons = {"涉黄/低俗", "诈骗/私下交易", "政治敏感", "骚扰辱骂", "其他"};
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("举报房间")
                .setSingleChoiceItems(reasons, -1, (d, which) -> {
                    JSONObject o = new JSONObject();
                    try { o.put("reason", reasons[which]); o.put("context", "房间 " + roomId + " · " + roomName);
                        o.put("requestId", "room_report_" + java.util.UUID.randomUUID().toString().replace("-", "")); }
                    catch (Exception ignored) { return; }
                    send("room_report", o);
                    d.dismiss();
                }).setNegativeButton("取消", null)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    /** 进入观影/街机覆盖页：摘掉房间监听，传递 room，避免语音信令双处理 */
    private void openOverlay(Class<?> cls) {
        Net.get().removeListener(this);
        android.content.Intent it = new android.content.Intent(this, cls);
        it.putExtra("room", getIntent().getStringExtra("room"));
        String arcadeGame = getIntent().getStringExtra("arcadeGame");
        if (arcadeGame != null) it.putExtra("arcadeGame", arcadeGame);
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

    /** 进方块准备页：所有人都能进（准备阶段人人可点准备），由 1 号位最终开局 */
    private void openTetrisLobby() {
        Net.get().removeListener(this);   // 与狼人/对战页一致，避免同屏双处理
        android.content.Intent it = new android.content.Intent(this, TetrisLobbyActivity.class);
        it.putExtra("room", getIntent().getStringExtra("room"));
        startActivity(it);
        setBottomPanelVisible(tetrisBar, false);
    }

    /** 保留：直接开局入口（仅内部兼容用，正常流程已走准备页） */
    private void startTetris(String mode) {
        JSONObject o = new JSONObject();
        try { o.put("t", "tr_start"); o.put("mode", mode); } catch (Exception ignored) { }
        Net.get().send(o);
        setBottomPanelVisible(tetrisBar, false);
    }

    /**
     * 根布局是纵向 LinearLayout，底部辅助面板若直接显示会被 actionBar 推出窗口。
     * 将面板在自身测量完成后向上浮动，仍由现有布局负责测量，避免重做房间结构；
     * 隐藏时恢复 translation，保证下一次展开位置稳定。
     */
    private void setBottomPanelVisible(View panel, boolean visible) {
        if (panel == null) return;
        if (!visible) {
            panel.setTranslationY(0f);
            panel.setVisibility(View.GONE);
            return;
        }
        if (panel == roomMorePanel) {
            // 纵向根布局在 actionBar 已占满剩余空间时会把 wrap_content
            // 压成一条缝；显式给管理面板保留 56dp，按钮才能完整可点。
            ViewGroup.LayoutParams lp = panel.getLayoutParams();
            if (lp != null) {
                lp.height = (int) (56f * getResources().getDisplayMetrics().density + 0.5f);
                panel.setLayoutParams(lp);
            }
        }
        panel.setVisibility(View.VISIBLE);
        panel.post(() -> {
            if (panel.getVisibility() != View.VISIBLE || panel.getHeight() <= 0) return;
            // 面板在 actionBar 后面参与纵向测量，单纯上移自身高度仍会留在窗口外；
            // 以底部操作栏的实际像素高度上移，正好覆盖操作栏区域。
            int lift = roomActionBar != null && roomActionBar.getHeight() > 0
                    ? roomActionBar.getHeight() : panel.getHeight();
            panel.setTranslationY(-lift);
            panel.bringToFront();
        });
    }

    /** 触屏对象操作：空位=上麦，有人=打开这个人的对象菜单。 */
    private void onSeatTouch(int seat) {
        if (seat < 1 || seat > seatLimit) return;
        String holder = seatIds[seat - 1];
        if (holder == null || holder.isEmpty()) toggleSeat(seat);
        else showSeatMenu(seat);
    }

    private void toggleSeat(int seat) {
        JSONObject o = new JSONObject();
        String holder = seatIds[seat - 1];
        try {
            if (holder != null && !holder.isEmpty()) {
                if (isMyUserToken(holder)) o.put("t", "room_leave_seat");
                else { toast("这个位置已经有人了"); return; }
            } else {
                o.put("t", "room_take_seat"); o.put("seat", seat);
            }
        } catch (Exception ignored) { return; }
        Net.get().send(o);
    }

    /** 房主长按座位：禁麦/解禁、请下座（设计参考 NEChatroom / sealmic 麦位管理） */
    private boolean showSeatManage(final int seat) {
        if (!isModerator) { toast("只有房主或管理员能管理麦位"); return true; }
        if (seat < 1 || seat > seatLimit) return true;
        final String holder = seatIds[seat - 1];
        if (holder == null || holder.isEmpty()) return true;
        if (isMyUserToken(holder)) { toast("这是你自己的座位"); return true; }
        final String name = seatNames[seat - 1] == null ? ("" + seat + " 号") : seatNames[seat - 1];
        final boolean isMuted = mutedFlags[seat - 1];
        String[] items = {isMuted ? "🔊 解除禁麦" : "🔇 禁麦（不能说话）", "👋 请下座位"};
        final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("管理 " + seat + " 号 · " + name)
                .setItems(items, (d, which) -> {
                    JSONObject o = new JSONObject();
                    try {
                        if (which == 0) {
                            o.put("t", "room_mute"); putRoomTarget(o, holder); o.put("mute", !isMuted);
                        } else {
                            o.put("t", "room_kick_seat"); putRoomTarget(o, holder);
                        }
                        Net.get().send(o);
                    } catch (Exception ignored) { }
                })
                .setNegativeButton("取消", null)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
        return true;
    }

    /** 点击头像菜单：普通用户只看到社交/资料动作，房主才看到麦位管理动作。 */
    private void showSeatMenu(final int seat) {
        if (seat < 1 || seat > seatLimit) return;
        final String holder = seatIds[seat - 1];
        if (holder == null || holder.isEmpty()) {
            toggleSeat(seat);
            return;
        }
        final String name = seatNames[seat - 1] == null ? (seat + " 号玩家") : seatNames[seat - 1];
        final boolean self = isMyUserToken(holder);
        ArrayList<RoomSheetAction> actions = new ArrayList<>();
        actions.add(new RoomSheetAction(R.drawable.ic_room_profile, "资料", () -> showProfilePreview(seat)));
        if (self) {
            actions.add(new RoomSheetAction(R.drawable.ic_room_emotion, "表情", this::showEmotionPicker));
            actions.add(new RoomSheetAction(micOn ? R.drawable.ic_room_mic_off : R.drawable.ic_room_seat, micOn ? "闭麦" : "开麦",
                    () -> btnMic.performClick()));
            actions.add(new RoomSheetAction(R.drawable.ic_room_leave, "下麦", () -> send("room_leave_seat", null)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_queue, "麦序", this::showQueue));
        } else {
            actions.add(new RoomSheetAction(R.drawable.ic_room_gift, "送礼", () -> openGiftForSeat(seat)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_follow, "关注", () -> sendFollow(holder)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_message, "私信", () -> showPrivateMessage(holder, name)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_block, "拉黑", () -> confirmBlock(holder, name), true));
            actions.add(new RoomSheetAction(R.drawable.ic_room_report, "举报", () -> showUserReport(holder, name), true));
            if (isModerator) {
                actions.add(new RoomSheetAction(mutedFlags[seat - 1] ? R.drawable.ic_room_seat : R.drawable.ic_room_mic_off,
                        mutedFlags[seat - 1] ? "解除禁麦" : "禁麦",
                        () -> sendSeatMute(holder, seat), true));
                actions.add(new RoomSheetAction(R.drawable.ic_room_leave, "请下麦", () -> sendSeatKick(holder, name), true));
            }
        }
        String publicId = seatPublicIds[seat - 1] == null ? "" : seatPublicIds[seat - 1];
        String subtitle = "" + seat + " 号麦" + (TextUtils.isEmpty(publicId) ? "" : " · ID " + publicId);
        showBottomActionSheet(name, subtitle, seatAvatars[seat - 1], actions);
    }

    private int findSeatByPublicId(String publicId) {
        if (TextUtils.isEmpty(publicId)) return -1;
        for (int i = 0; i < seatLimit; i++) {
            if (publicId.equals(seatPublicIds[i])) return i + 1;
        }
        return -1;
    }

    private JSONObject findWaitingMember(String publicId) {
        if (TextUtils.isEmpty(publicId) || lastWaitingMembers == null) return null;
        for (int i = 0; i < lastWaitingMembers.length(); i++) {
            JSONObject member = lastWaitingMembers.optJSONObject(i);
            if (member == null) continue;
            String memberPublicId = member.optString("publicId", member.optString("id", ""));
            if (publicId.equals(memberPublicId)) return member;
        }
        return null;
    }

    private void openGiftForRoomMember(String publicId, String name) {
        int seat = findSeatByPublicId(publicId);
        if (seat > 0) {
            openGiftForSeat(seat);
            return;
        }
        JSONObject member = findWaitingMember(publicId);
        if (member == null) {
            toast("对方已离开房间");
            return;
        }
        giftTargetId = publicId;
        giftTargetPublicId = publicId;
        giftTargetName = member.optString("name", name);
        giftTarget.setText("送给" + giftTargetName + " ▾");
        renderGiftTargets();
        setGiftPanelVisible(true);
        setBottomPanelVisible(tetrisBar, false);
        setBottomPanelVisible(screenBar, false);
        roomMorePanel.setVisibility(View.GONE);
        GiftManager.get().requestWallet();
    }

    private void showRoomChatUserMenu(String publicId, String name, String avatar) {
        if (TextUtils.isEmpty(publicId)) return;
        if (TextUtils.isEmpty(name)) name = "玩家";
        final String targetName = name;
        final int seat = findSeatByPublicId(publicId);
        final boolean self = publicId.equals(myPublicId) || isMyUserToken(publicId);
        ArrayList<RoomSheetAction> actions = new ArrayList<>();
        actions.add(new RoomSheetAction(R.drawable.ic_room_profile, "资料",
                () -> showRoomChatProfile(publicId, targetName, avatar)));
        if (!self) {
            actions.add(new RoomSheetAction(R.drawable.ic_room_gift, "送礼",
                    () -> openGiftForRoomMember(publicId, targetName)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_follow, "关注", () -> sendFollow(publicId)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_message, "私信", () -> showPrivateMessage(publicId, targetName)));
            actions.add(new RoomSheetAction(R.drawable.ic_room_block, "拉黑", () -> confirmBlock(publicId, targetName), true));
            actions.add(new RoomSheetAction(R.drawable.ic_room_report, "举报", () -> showUserReport(publicId, targetName), true));
        }
        String seatLabel = seat > 0 ? seat + " 号麦" : "麦下";
        String subtitle = "开麦号 " + publicId + " · " + seatLabel;
        showBottomActionSheet(targetName, subtitle, avatar, actions);
    }

    private void showRoomChatProfile(String publicId, String name, String avatar) {
        Intent intent = new Intent(this, UserProfileActivity.class);
        intent.putExtra("publicId", publicId);
        intent.putExtra("name", name);
        intent.putExtra("avatar", avatar == null ? "" : avatar);
        startActivity(intent);
    }

    /** 房间工具使用底部对象菜单收纳低频动作；麦位和头像仍是最快的直接入口。 */
    private void showRoomToolsSheet() {
        setGiftPanelVisible(false);
        setBottomPanelVisible(tetrisBar, false);
        setBottomPanelVisible(screenBar, false);
        ArrayList<RoomSheetAction> actions = new ArrayList<>();
        actions.add(new RoomSheetAction(amISeated() ? R.drawable.ic_room_leave : R.drawable.ic_room_seat, amISeated() ? "下麦" : "上麦",
                () -> btnSeatAction.performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_queue, "麦序", () -> btnQueueAction.performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_volume, voice.isSpeakerOn() ? "外放" : "听筒",
                () -> btnSpeaker.performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_chart, "房间数据", () -> btnRoomStats.performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_game, "狼人杀", () -> findViewById(R.id.vrWolf).performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_blocks, "方块对战", () -> findViewById(R.id.vrTetris).performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_screen, "屏幕共享", () -> findViewById(R.id.vrScreen).performClick()));
        actions.add(new RoomSheetAction(R.drawable.ic_room_report, "举报房间", () -> btnReportRoom.performClick(), true));
        if (isModerator) {
            actions.add(new RoomSheetAction(R.drawable.ic_room_settings, "房间管理", () -> btnRoomManage.performClick()));
        }
        showBottomActionSheet("房间工具", "", "", actions);
    }

    private static final class RoomSheetAction {
        final int iconRes;
        final String label;
        final Runnable callback;
        final boolean caution;

        RoomSheetAction(int iconRes, String label, Runnable callback) {
            this(iconRes, label, callback, false);
        }

        RoomSheetAction(int iconRes, String label, Runnable callback, boolean caution) {
            this.iconRes = iconRes;
            this.label = label;
            this.callback = callback;
            this.caution = caution;
        }
    }

    /** 轻量自有底部动作面板，保留对象上下文，不引入额外 UI SDK。 */
    private void showBottomActionSheet(String title, String subtitle, String avatar,
                                       ArrayList<RoomSheetAction> actions) {
        final android.app.Dialog dialog = new android.app.Dialog(this);
        LinearLayout sheet = new LinearLayout(this);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setPadding(dp(16), dp(8), dp(16), dp(14));
        android.graphics.drawable.GradientDrawable sheetBg = new android.graphics.drawable.GradientDrawable();
        sheetBg.setColor(0xF5111424);
        sheetBg.setCornerRadii(new float[]{dp(22), dp(22), dp(22), dp(22), dp(0), dp(0), dp(0), dp(0)});
        sheetBg.setStroke(dp(1), 0x334F5A7B);
        sheet.setBackground(sheetBg);

        View handle = new View(this);
        android.graphics.drawable.GradientDrawable handleBg = new android.graphics.drawable.GradientDrawable();
        handleBg.setColor(0xFF596078);
        handleBg.setCornerRadius(dp(3));
        handle.setBackground(handleBg);
        LinearLayout.LayoutParams handleLp = new LinearLayout.LayoutParams(dp(34), dp(4));
        handleLp.gravity = android.view.Gravity.CENTER_HORIZONTAL;
        handleLp.bottomMargin = dp(8);
        sheet.addView(handle, handleLp);

        if (!TextUtils.isEmpty(avatar)) {
            LinearLayout header = new LinearLayout(this);
            header.setGravity(android.view.Gravity.CENTER_VERTICAL);
            header.setOrientation(LinearLayout.HORIZONTAL);
            TextView avatarView = new TextView(this);
            avatarView.setGravity(android.view.Gravity.CENTER);
            Avatar.apply(avatarView, title, avatar);
            header.addView(avatarView, new LinearLayout.LayoutParams(dp(48), dp(48)));
            LinearLayout textColumn = new LinearLayout(this);
            textColumn.setOrientation(LinearLayout.VERTICAL);
            textColumn.setPadding(dp(12), 0, 0, 0);
            TextView nameView = sheetText(title, 16, 0xFFF4F5FB, true);
            TextView subView = sheetText(subtitle, 11, 0xFF9DA6C0, false);
            LinearLayout.LayoutParams nameLp = new LinearLayout.LayoutParams(-1, -2);
            nameLp.bottomMargin = dp(3);
            textColumn.addView(nameView, nameLp);
            textColumn.addView(subView, new LinearLayout.LayoutParams(-1, -2));
            header.addView(textColumn, new LinearLayout.LayoutParams(0, -2, 1f));
            LinearLayout.LayoutParams headerLp = new LinearLayout.LayoutParams(-1, dp(52));
            headerLp.bottomMargin = dp(9);
            sheet.addView(header, headerLp);
        } else {
            TextView titleView = sheetText(title, 17, 0xFFF4F5FB, true);
            sheet.addView(titleView, new LinearLayout.LayoutParams(-1, dp(28)));
            if (!TextUtils.isEmpty(subtitle)) {
                TextView subView = sheetText(subtitle, 11, 0xFF9DA6C0, false);
                LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(-1, dp(20));
                subLp.bottomMargin = dp(8);
                sheet.addView(subView, subLp);
            }
        }

        int columns = Math.min(5, Math.max(1, actions.size()));
        for (int start = 0; start < actions.size(); start += columns) {
            int rowCount = Math.min(columns, actions.size() - start);
            float sideSpacerWeight = (columns - rowCount) / 2f;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(-1, dp(60));
            rowLp.topMargin = dp(4);
            sheet.addView(row, rowLp);
            if (sideSpacerWeight > 0f) {
                row.addView(new View(this), new LinearLayout.LayoutParams(0, -1, sideSpacerWeight));
            }
            for (int col = 0; col < rowCount; col++) {
                int index = start + col;
                LinearLayout.LayoutParams tileLp = new LinearLayout.LayoutParams(0, -1, 1f);
                tileLp.setMargins(dp(1), 0, dp(1), 0);
                RoomSheetAction action = actions.get(index);
                LinearLayout tile = new LinearLayout(this);
                tile.setOrientation(LinearLayout.VERTICAL);
                tile.setGravity(android.view.Gravity.CENTER);
                tile.setPadding(dp(1), dp(1), dp(1), dp(1));
                tile.setClickable(true);
                tile.setFocusable(true);
                tile.setContentDescription(action.label);
                tile.setBackground(new android.graphics.drawable.RippleDrawable(
                        android.content.res.ColorStateList.valueOf(0x3347E2B0), null, null));
                FrameLayout iconChip = new FrameLayout(this);
                GradientDrawable iconBg = new GradientDrawable();
                iconBg.setShape(GradientDrawable.OVAL);
                iconBg.setColor(action.caution ? 0x33FF7187 : 0x332FE6A7);
                iconChip.setBackground(iconBg);
                ImageView iconView = new ImageView(this);
                iconView.setImageResource(action.iconRes);
                iconView.setScaleType(ImageView.ScaleType.FIT_CENTER);
                iconView.setColorFilter(action.caution ? 0xFFFFB5C0 : 0xFFE6F8F2);
                int iconInset = dp(8);
                FrameLayout.LayoutParams iconLp = new FrameLayout.LayoutParams(dp(22), dp(22), android.view.Gravity.CENTER);
                iconLp.leftMargin = iconInset;
                iconLp.rightMargin = iconInset;
                iconLp.topMargin = iconInset;
                iconLp.bottomMargin = iconInset;
                iconChip.addView(iconView, iconLp);
                tile.addView(iconChip, new LinearLayout.LayoutParams(dp(34), dp(34)));
                TextView labelView = sheetText(action.label, 11, action.caution ? 0xFFFFC0C9 : 0xFFCFD5E6, false);
                labelView.setGravity(android.view.Gravity.CENTER);
                labelView.setSingleLine(true);
                labelView.setEllipsize(TextUtils.TruncateAt.END);
                LinearLayout.LayoutParams labelLp = new LinearLayout.LayoutParams(-1, dp(16));
                labelLp.topMargin = dp(2);
                tile.addView(labelView, labelLp);
                tile.setOnClickListener(v -> {
                    dialog.dismiss();
                    action.callback.run();
                });
                row.addView(tile, tileLp);
            }
            if (sideSpacerWeight > 0f) {
                row.addView(new View(this), new LinearLayout.LayoutParams(0, -1, sideSpacerWeight));
            }
        }

        dialog.setContentView(sheet);
        dialog.setCanceledOnTouchOutside(true);
        dialog.show();
        android.view.Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.TRANSPARENT));
            window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            window.setDimAmount(0.34f);
            window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            window.setGravity(android.view.Gravity.BOTTOM);
        }
    }

    private TextView sheetText(String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        if (bold) view.setTypeface(null, android.graphics.Typeface.BOLD);
        return view;
    }

    private void openGiftForSeat(int seat) {
        if (seat < 1 || seat > seatLimit || TextUtils.isEmpty(seatIds[seat - 1])) return;
        giftTargetId = seatIds[seat - 1];
        giftTargetPublicId = seatPublicIds[seat - 1] == null ? "" : seatPublicIds[seat - 1];
        giftTargetName = TextUtils.isEmpty(seatNames[seat - 1]) ? "麦位" + seat : seatNames[seat - 1];
        giftTarget.setText("送给" + giftTargetName + " ▾");
        renderGiftTargets();
        setGiftPanelVisible(true);
        setBottomPanelVisible(tetrisBar, false);
        setBottomPanelVisible(screenBar, false);
        roomMorePanel.setVisibility(View.GONE);
        GiftManager.get().requestWallet();
    }

    private void showProfilePreview(int seat) {
        String id = seatIds[seat - 1];
        if (TextUtils.isEmpty(id)) { toast("这个麦位还没有用户"); return; }
        String name = seatNames[seat - 1] == null ? (seat + " 号玩家") : seatNames[seat - 1];
        String publicId = seatPublicIds[seat - 1];
        Intent it = new Intent(this, UserProfileActivity.class);
        it.putExtra("id", id);
        it.putExtra("publicId", publicId == null ? "" : publicId);
        it.putExtra("name", name);
        it.putExtra("avatar", seatAvatars[seat - 1] == null ? "" : seatAvatars[seat - 1]);
        startActivity(it);
    }

    private void sendSeatMute(String holder, int seat) {
        JSONObject o = new JSONObject();
        try {
            putRoomTarget(o, holder);
            o.put("mute", !mutedFlags[seat - 1]);
        } catch (Exception ignored) { return; }
        send("room_mute", o);
    }

    private void sendSeatKick(String holder, String name) {
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("请下麦位")
                .setMessage("确定请 " + name + " 下麦吗？服务器会校验房主权限和当前对局状态。")
                .setNegativeButton("取消", null)
                .setPositiveButton("确认", (d, which) -> {
                    JSONObject o = new JSONObject();
                    try { putRoomTarget(o, holder); } catch (Exception ignored) { return; }
                    send("room_kick_seat", o);
                }).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void sendFollow(String holder) {
        JSONObject o = new JSONObject();
        try { putSocialTarget(o, holder); } catch (Exception ignored) { return; }
        send("follow", o);
        toast("已发送关注请求，服务器会校验关系和拉黑状态");
    }

    private void showPrivateMessage(String holder, String name) {
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setHint("给 " + name + " 说点什么");
        input.setTextColor(0xFFF2F1FA);
        input.setHintTextColor(0xFF948EC0);
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("私信 " + name)
                .setView(input)
                .setNegativeButton("取消", null)
                .setPositiveButton("发送", null)
                .create();
        dlg.setOnShowListener(v -> dlg.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(x -> {
            String text = input.getText().toString().trim();
            if (text.isEmpty()) { toast("请输入内容"); return; }
            JSONObject o = new JSONObject();
            try { putSocialTarget(o, holder); o.put("text", text); } catch (Exception ignored) { return; }
            send("dm_send", o);
            toast("私信已提交，服务器会进行风控校验");
            dlg.dismiss();
        }));
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void confirmBlock(String holder, String name) {
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("拉黑 " + name)
                .setMessage("拉黑后将阻断私信、关注和部分推荐。")
                .setNegativeButton("取消", null)
                .setPositiveButton("确认拉黑", (d, which) -> {
                    JSONObject o = new JSONObject();
                    try { putSocialTarget(o, holder); } catch (Exception ignored) { return; }
                    send("block", o);
                    toast("已提交拉黑请求");
                }).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void showUserReport(String holder, String name) {
        final String[] reasons = {"涉黄/低俗", "诈骗/私下交易", "政治敏感", "骚扰辱骂", "其他"};
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("举报 " + name)
                .setSingleChoiceItems(reasons, -1, (d, which) -> {
                    JSONObject o = new JSONObject();
                    try {
                        putSocialTarget(o, holder);
                        o.put("reason", reasons[which]);
                        o.put("context", "房间 " + roomId + " · " + seatLabel(holder));
                        o.put("requestId", "report_room_user_" + java.util.UUID.randomUUID().toString().replace("-", ""));
                    } catch (Exception ignored) { return; }
                    send("report", o);
                    toast("举报已提交给审核队列");
                    d.dismiss();
                }).setNegativeButton("取消", null).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private String seatLabel(String holder) {
        for (int i = 0; i < seatLimit; i++) if (holder.equals(seatIds[i])) return (i + 1) + " 号麦";
        return "房间成员";
    }

    private void startVoice() {
        // 二选一：配置了 ZEGO 就只用 ZEGO 采集（避免与 WebRTC 抢麦克风导致没声音/没光圈）；
        // 没配置才用原来的 WebRTC。
        boolean zegoOn = ZegoAudio.get(this).start(roomId, myId, myName);
        if (!zegoOn) {
            voice.start(TextUtils.isEmpty(myPublicId) ? myId : myPublicId);
            voice.setMicEnabled(micOn);
        } else {
            // 陪伴房/聚会房未上座者（含满员旁观者）首帧就不能推流，
            // 否则 ZEGO 音轨独立于 WebSocket 信令，服务端闸口管不到。
            boolean seatOnly = isSeatVoiceRoom();
            micOn = !seatOnly || (seatedAtStart && !spectator);
            ZegoAudio.get(this).setMicEnabled(micOn);
        }
        VoiceService.start(this);
        updateMicIcon();
        // 进房时麦克风状态已由图标和无障碍标签表达，不再用 Toast 覆盖公屏/输入栏。
    }

    private void updateMicIcon() {
        btnMic.setImageResource(android.R.drawable.ic_btn_speak_now);
        btnMic.setColorFilter(getColor(micOn ? R.color.green : R.color.txt2));
        btnMic.setBackgroundResource(micOn ? R.drawable.bg_room_action_active : R.drawable.bg_room_action);
        if (txtMicLabel != null) txtMicLabel.setText(micOn ? "闭麦" : "开麦");
        btnMic.setContentDescription(micOn ? "闭麦" : "开麦");
    }

    @Override public void onRequestPermissionsResult(int code, @NonNull String[] perms,
                                                      @NonNull int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_MIC) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startVoice();
            else toast("没有麦克风权限，将只能打字聊天");
        }
    }

    private void requestRoomPromotions() {
        if (TextUtils.isEmpty(roomId)) return;
        try {
            send("promotion_home", new JSONObject().put("placement", "room_quicklinks"));
        } catch (Exception ignored) { }
    }

    private void renderRoomPromotions(JSONArray rows) {
        cancelRoomPromotionTimers();
        roomPromotions.clear();
        if (rows != null) {
            for (int i = 0; i < rows.length() && roomPromotions.size() < 3; i++) {
                JSONObject promotion = rows.optJSONObject(i);
                if (promotion == null || TextUtils.isEmpty(promotion.optString("id", ""))) continue;
                String action = promotion.optString("actionType", "");
                if (!"rooms".equals(action) && !"growth".equals(action) && !"room".equals(action)) continue;
                if ("room".equals(action) && TextUtils.isEmpty(promotion.optString("roomId", ""))) continue;
                roomPromotions.add(promotion);
            }
        }
        if (roomQuickLinks == null || roomPromosDismissed || roomPromotions.isEmpty()) {
            if (roomQuickLinks != null) roomQuickLinks.setVisibility(View.GONE);
            return;
        }
        currentRoomPromotion = Math.min(currentRoomPromotion, roomPromotions.size() - 1);
        roomQuickLinks.setVisibility(View.VISIBLE);
        showRoomPromotion(currentRoomPromotion);
    }

    private void showRoomPromotion(int index) {
        if (index < 0 || index >= roomPromotions.size()) return;
        currentRoomPromotion = index;
        JSONObject promotion = roomPromotions.get(index);
        String title = promotion.optString("title", "开麦精选");
        String subtitle = promotion.optString("subtitle", "");
        String badge = promotion.optString("badge", "精选");
        int accent = promotionAccent(promotion);
        if (roomQuickLinkTitle != null) roomQuickLinkTitle.setText(title);
        if (roomQuickLinkSub != null) roomQuickLinkSub.setText(subtitle);
        if (roomQuickLinkBadge != null) {
            roomQuickLinkBadge.setText(badge);
            roomQuickLinkBadge.setTextColor(accent);
        }
        if (roomQuickLinkCard != null) {
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xF51A2030);
            bg.setCornerRadius(dp(14));
            bg.setStroke(dp(1), accent);
            roomQuickLinkCard.setBackground(bg);
            roomQuickLinkCard.setContentDescription(title + "，" + subtitle + "，点击查看");
        }
        if (roomQuickLinkDots != null) {
            StringBuilder dots = new StringBuilder();
            for (int i = 0; i < roomPromotions.size(); i++) {
                dots.append(i == index ? "●" : "○");
                if (i + 1 < roomPromotions.size()) dots.append("  ");
            }
            roomQuickLinkDots.setText(dots.toString());
            roomQuickLinkDots.setTextColor(accent);
        }
        scheduleRoomPromotionImpression();
        scheduleRoomPromotionRotation();
    }

    private int promotionAccent(JSONObject promotion) {
        try {
            String value = promotion.optString("accent", "#2FE6A7");
            if (value.matches("#[0-9A-Fa-f]{6}")) return Color.parseColor(value);
        } catch (Exception ignored) { }
        return 0xFF2FE6A7;
    }

    private void trackRoomPromotion(JSONObject promotion, String event) {
        if (promotion == null) return;
        JSONObject packet = new JSONObject();
        try {
            packet.put("promotionId", promotion.optString("id", ""));
            packet.put("event", event);
            packet.put("placement", "room_quicklinks");
            packet.put("version", promotion.optInt("version", 0));
            send("promotion_event", packet);
        } catch (Exception ignored) { }
    }

    private void scheduleRoomPromotionImpression() {
        if (roomPromotionImpressionTask != null) diagHandler.removeCallbacks(roomPromotionImpressionTask);
        roomPromotionImpressionTask = null;
        if (!roomQuickLinksResumed || roomPromosDismissed || roomQuickLinks == null
                || roomQuickLinks.getVisibility() != View.VISIBLE || roomPromotions.isEmpty()) return;
        JSONObject promotion = roomPromotions.get(currentRoomPromotion);
        String key = promotion.optString("id", "") + ":" + promotion.optInt("version", 0);
        if (roomPromotionImpressions.contains(key)) return;
        roomPromotionImpressionTask = () -> {
            if (!roomQuickLinksResumed || roomPromosDismissed || roomQuickLinks == null
                    || roomQuickLinks.getVisibility() != View.VISIBLE
                    || currentRoomPromotion >= roomPromotions.size()) return;
            JSONObject shown = roomPromotions.get(currentRoomPromotion);
            String shownKey = shown.optString("id", "") + ":" + shown.optInt("version", 0);
            if (!key.equals(shownKey)) return;
            roomPromotionImpressions.add(key);
            trackRoomPromotion(shown, "impression");
        };
        diagHandler.postDelayed(roomPromotionImpressionTask, 1200);
    }

    private void scheduleRoomPromotionRotation() {
        if (roomPromotionRotationTask != null) diagHandler.removeCallbacks(roomPromotionRotationTask);
        roomPromotionRotationTask = null;
        if (!roomQuickLinksResumed || roomPromosDismissed || roomQuickLinks == null
                || roomQuickLinks.getVisibility() != View.VISIBLE || roomPromotions.size() < 2) return;
        roomPromotionRotationTask = () -> {
            if (!roomQuickLinksResumed || roomPromosDismissed || roomPromotions.size() < 2) return;
            showRoomPromotion((currentRoomPromotion + 1) % roomPromotions.size());
        };
        diagHandler.postDelayed(roomPromotionRotationTask, 6000);
    }

    private void cancelRoomPromotionTimers() {
        if (roomPromotionRotationTask != null) diagHandler.removeCallbacks(roomPromotionRotationTask);
        if (roomPromotionImpressionTask != null) diagHandler.removeCallbacks(roomPromotionImpressionTask);
        roomPromotionRotationTask = null;
        roomPromotionImpressionTask = null;
    }

    private void dismissRoomPromotions() {
        roomPromosDismissed = true;
        cancelRoomPromotionTimers();
        if (roomQuickLinks != null) roomQuickLinks.setVisibility(View.GONE);
    }

    private void openCurrentRoomPromotion() {
        if (currentRoomPromotion < 0 || currentRoomPromotion >= roomPromotions.size()) return;
        JSONObject promotion = roomPromotions.get(currentRoomPromotion);
        trackRoomPromotion(promotion, "click");
        String action = promotion.optString("actionType", "");
        if ("growth".equals(action)) {
            startActivity(new Intent(this, GrowthActivity.class));
        } else if ("rooms".equals(action)) {
            Intent intent = new Intent(this, MainActivity.class);
            intent.putExtra("tab", "rooms");
            intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(intent);
        } else if ("room".equals(action)) {
            JSONObject request = new JSONObject();
            try {
                request.put("roomId", promotion.optString("roomId", ""));
                send("room_join", request);
            } catch (Exception ignored) { }
        }
    }

    private void addChat(String line) {
        if (TextUtils.isEmpty(line)) return;
        JSONObject row = new JSONObject();
        try {
            row.put("kind", "system");
            row.put("text", line);
            appendRoomChatRow(row);
        } catch (Exception ignored) { }
    }

    private void addUserChat(JSONObject message) {
        if (message == null) return;
        String text = message.optString("text", "");
        if (TextUtils.isEmpty(text)) return;
        String publicId = message.optString("fromPublicId", "");
        // 服务端系统广播没有用户 publicId；保持系统消息的弱对比样式，
        // 避免公告、管理动作和房间状态被伪装成普通用户发言。
        if (TextUtils.isEmpty(publicId)) {
            addChat(text);
            return;
        }
        String name = message.optString("fromName", message.optString("from", "玩家"));
        JSONObject row = new JSONObject();
        try {
            row.put("kind", "user");
            row.put("publicId", publicId);
            row.put("name", name);
            row.put("role", message.optString("fromRole", ""));
            row.put("text", text);
            String avatar = message.optString("fromAvatar", "");
            if (TextUtils.isEmpty(avatar)) avatar = Avatar.of(publicId);
            row.put("avatar", avatar);
            appendRoomChatRow(row);
        } catch (Exception ignored) { }
    }

    private void appendRoomChatRow(JSONObject row) {
        roomChatRows.add(row);
        if (roomChatRows.size() > 100) roomChatRows.remove(0);
        if (roomChatAdapter != null) roomChatAdapter.notifyDataSetChanged();
        if (txtChatEmpty != null) txtChatEmpty.setVisibility(roomChatRows.isEmpty() ? View.VISIBLE : View.GONE);
        if (listChat != null) listChat.post(() -> {
            if (roomChatAdapter != null && roomChatAdapter.getCount() > 0)
                listChat.setSelection(roomChatAdapter.getCount() - 1);
        });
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
                case "room_joined": {
                    // 满员旁观者：只能打字，不能上座/语音
                    spectator = m.optBoolean("spectator", false);
                    JSONObject rm = m.optJSONObject("room");
                    if (rm != null) {
                        String joinedRoomId = rm.optString("id", roomId);
                        boolean roomChanged = !TextUtils.isEmpty(joinedRoomId) && !joinedRoomId.equals(roomId);
                        roomId = joinedRoomId;
                        roomName = rm.optString("name", roomName);
                        roomKind = rm.optString("kind", roomKind);
                        if (txtTitle != null) txtTitle.setText(roomName);
                        applyRoomMood();
                        int lim = rm.optInt("seatLimit", seatLimit);
                        if (lim >= 2 && lim <= MAX_SEATS && lim != seatLimit) {
                            seatLimit = lim;
                            applyRoomLayout();
                        }
                        applyRoomControlState(rm);
                        updateRoomLikes(rm);
                        if (roomChanged) {
                            roomPromosDismissed = false;
                            roomPromotionImpressions.clear();
                            roomPromotions.clear();
                            if (roomQuickLinks != null) roomQuickLinks.setVisibility(View.GONE);
                            requestRoomPromotions();
                        }
                        updateWaiting(rm.optJSONArray("waiting"));
                        JSONArray packets = rm.optJSONArray("activeRedPackets");
                        if (packets != null && packets.length() > 0) showRocket(packets.optJSONObject(0), "🚀 房间红包正在掉落");
                    }
                    JSONArray sa = m.optJSONArray("seats");
                    if (sa != null) applySeats(sa);
                    updateRelationshipLinks(m.optJSONArray("relationshipLinks"));
                    updateMicAvailability();
                    if (!TextUtils.isEmpty(pendingPacketId) && pendingPacketRoomId.equals(roomId)) {
                        JSONObject open = new JSONObject();
                        open.put("packetId", pendingPacketId);
                        send("red_packet_open", open);
                    }
                    break;
                }
                case "room_seats": {
                    int lim = m.optInt("seatLimit", seatLimit);
                    if (lim >= 2 && lim <= MAX_SEATS && lim != seatLimit) {
                        seatLimit = lim;
                        applyRoomLayout();
                    }
                    JSONArray sa = m.optJSONArray("seats");
                    if (sa != null) applySeats(sa);
                    updateRelationshipLinks(m.optJSONArray("relationshipLinks"));
                    lastMemberCount = m.optInt("memberCount", lastMemberCount);
                    updateWaiting(m.optJSONArray("waiting"));
                    updateRoomLikes(m);
                    break;
                }
                case "room_likes": {
                    updateRoomLikes(m);
                    break;
                }
                case "room_like_ok": {
                    updateRoomLikes(m);
                    break;
                }
                case "promotion_home":
                    if ("room_quicklinks".equals(m.optString("placement"))) {
                        renderRoomPromotions(m.optJSONArray("promotions"));
                    }
                    break;
                case "room_activity": {
                    renderRoomActivity(m);
                    break;
                }
                case "room_activity_event": {
                    renderRoomActivityEvent(m.optJSONObject("event"));
                    break;
                }
                case "room_like_chest": {
                    renderLikeChest(m.optJSONObject("chest"), m);
                    break;
                }
                case "room_like_chest_start_ok": {
                    renderLikeChest(m.optJSONObject("chest"), m);
                    addChat("🎁 点赞宝箱已发起，大家每5分钟可贡献一个赞");
                    break;
                }
                case "room_like_chest_claim_ok": {
                    renderLikeChest(m.optJSONObject("chest"), m);
                    toast("点赞宝箱奖励 +" + m.optInt("amount", 0) + " 限时钻");
                    break;
                }
                case "companion_reward": {
                    renderCompanionProgress(m);
                    JSONArray rewards = m.optJSONArray("rewards");
                    if (rewards != null && rewards.length() > 0) {
                        StringBuilder sb = new StringBuilder("陪伴奖励：");
                        for (int i = 0; i < rewards.length(); i++) {
                            JSONObject r = rewards.optJSONObject(i);
                            if (r != null) sb.append(r.optString("item", r.optString("name", "奖励"))).append("  ");
                        }
                        addChat("🌙 " + sb.toString());
                        toast(sb.toString());
                    }
                    break;
                }
                case "companion_status": {
                    renderCompanionProgress(m);
                    break;
                }
                case "room_level": {
                    updateRoomLevelBadge(m);
                    updateRoomProfilePermission(m);
                    addChat("🏠 房间等级 " + m.optInt("level", 0) + " · 经验 " + m.optInt("exp", 0));
                    break;
                }
                case "room_settings": {
                    JSONObject rm = m.optJSONObject("room");
                    if (rm != null) { applyRoomControlState(rm); updateRoomLikes(rm); }
                    break;
                }
                case "room_vips": {
                    vipIds.clear(); JSONArray vv = m.optJSONArray("vips");
                    if (vv != null) for (int i = 0; i < vv.length(); i++) vipIds.add(vv.optString(i, ""));
                    break;
                }
                case "room_rocket":
                case "rocket_broadcast": {
                    JSONObject p = m.optJSONObject("packet");
                    if (p != null) { showRocket(p, m.optString("text", "🚀 火箭红包已发射")); addChat(m.optString("text", "🚀 火箭红包已发射")); }
                    break;
                }
                case "room_red_packet": {
                    JSONObject p = m.optJSONObject("packet");
                    if (p != null && p.optInt("remaining", 0) <= 0 && roomRocketBanner != null) roomRocketBanner.setVisibility(View.GONE);
                    break;
                }
                case "red_packet_open_ok": {
                    toast("恭喜抢到 " + m.optInt("amount", 0) + " 钻限时红包");
                    if (roomRocketBanner != null) roomRocketBanner.setVisibility(View.GONE);
                    break;
                }
                case "room_stats": {
                    showRoomStats(m);
                    break;
                }
                case "voice_seat_off": {
                    // 下座即失去语音资格：停麦并提示
                    micOn = false;
                    voice.setMicEnabled(false);
                    try { ZegoAudio.get(RoomActivity.this).setMicEnabled(false); } catch (Exception ignored) { }
                    updateMicAvailability();
                    toast("已下座，语音关闭 · 想说话请重新点座位上麦");
                    break;
                }
                case "room_members": {
                    // 服务端资料变更后专门推的成员卡：直接改座位显示，
                    // 不能只存进缓存——用户会看到"改了头像但麦位还是旧的"。
                    JSONArray ma = m.optJSONArray("members");
                    if (ma != null) {
                        for (int i = 0; i < ma.length(); i++) {
                            JSONObject mm = ma.optJSONObject(i);
                            if (mm == null) continue;
                            String uid = wireUserToken(mm);
                            String nm = mm.optString("name", "");
                            String av = mm.optString("avatar", "");
                            Avatar.remember(uid, av);
                            patchSeatSnapshot(uid, nm, av);
                            if (isMyUserToken(uid) && !TextUtils.isEmpty(nm)) {
                                myName = nm;
                                Net.get().pendingHello = nm;
                            }
                        }
                        applySeats(lastSeats != null ? lastSeats : new JSONArray());
                    }
                    break;
                }
                case "global_broadcast":
                    // 全服飘屏：大额礼物让全场看见，字符串在 native 层由服务端权威生成
                    fx.showBarrage(m.optString("text", "全服飘屏：送出大额礼物"));
                    addChat("📢 " + m.optString("text"));
                    break;
                case "room_member_joined": {
                    String joinId = m.optString("publicId", m.optString("id"));
                    boolean bot = joinId.startsWith("bot_");
                    // AI 陪玩静默入场：不刷聊天、不弹特效，只更新人数；真人进场特效可叠加
                    lastMemberCount = Math.max(0, m.optInt("count", lastMemberCount));
                    updateMemberSummary();
                    if (!bot) {
                        addChat(m.optString("name") + " 进来了");
                        if (!isMyUserToken(joinId))
                            fx.showEnter(m.optString("name", "玩家"), m.optBoolean("noble", false));
                        JSONObject entryAssets = m.optJSONObject("assets");
                        String entryBanner = entryAssets == null ? "" : entryAssets.optString("banner", "");
                        if (!TextUtils.isEmpty(entryBanner))
                            fx.showBarrage("✨ " + m.optString("name", "玩家") + " · " + entryBanner);
                        if (voice.isStarted()) voice.peerJoined(joinId, true, "room");
                    }
                    break;
                }
                case "room_member_left": {
                    String leftId = m.optString("publicId", m.optString("id"));
                    boolean bot = leftId.startsWith("bot_");
                    lastMemberCount = Math.max(0, m.optInt("count", lastMemberCount));
                    updateMemberSummary();
                    if (!bot) addChat(m.optString("name") + " 离开了");
                    voice.peerLeft(leftId, "room");
                    break;
                }
                case "room_host_changed":
                    hostIdOfLast = m.optString("hostPublicId", m.optString("host", ""));
                    isHost = isMyUserToken(hostIdOfLast);
                    isModerator = isHost || adminIds.contains(myPublicId) || adminIds.contains(myId);
                    updatePermissionHint();
                    refreshSeatViews();
                    toast(m.optString("name") + " 接任房主");
                    break;
                case "room_admins": {
                    adminIds.clear();
                    JSONArray aa = m.optJSONArray("admins");
                    if (aa != null) for (int i = 0; i < aa.length(); i++) {
                        String id = aa.optString(i, "");
                        if (!TextUtils.isEmpty(id)) adminIds.add(id);
                    }
                    isModerator = isHost || adminIds.contains(myPublicId) || adminIds.contains(myId);
                    updatePermissionHint();
                    break;
                }
                case "room_announcement":
                    roomAnnouncement = m.optString("announcement", "");
                    if (!TextUtils.isEmpty(roomAnnouncement)) addChat("📌 房间公告：" + roomAnnouncement);
                    break;
                case "room_queue": {
                    queueCount = m.optInt("count", 0);
                    queued = m.optBoolean("queued", queued);
                    renderQueueButton();
                    break;
                }
                case "room_queue_promoted":
                    queued = false;
                    renderQueueButton();
                    toast("已被抱上 " + m.optInt("seat", 0) + " 号麦，点开麦即可说话");
                    break;
                case "room_report_ok":
                    toast(m.optString("msg", "举报已提交给审核队列"));
                    break;
                case "room_banned":
                    toast(m.optString("msg", "你已被房间移出"));
                    finish();
                    break;
                case "room_left":
                    finish();
                    break;
                case "voice_state": {
                    if (!"room".equals(m.optString("channel", "room"))) break;
                    String uid = m.optString("publicId", m.optString("uid"));
                    boolean on = m.optBoolean("on");
                    for (int i = 0; i < seatLimit; i++) {
                        if (uid.equals(seatIds[i])) {
                            seatSpeaking[i] = on;
                            refreshSeatViews();
                            android.util.Log.d("VoiceRing", "net voice_state on=" + on + " seat=" + (i + 1));
                            break;
                        }
                    }
                    break;
                }
                case "seat_emotion": {
                    int seat = m.optInt("seat", 0);
                    String uid = m.optString("publicId", m.optString("uid", ""));
                    String id = m.optString("id", "");
                    if (seat >= 1 && seat <= seatLimit && uid.equals(seatIds[seat - 1])
                            && !TextUtils.isEmpty(SeatEmotion.emoji(id))) {
                        int idx = seat - 1;
                        seatEmotions[idx] = id;
                        seatEmotionUntil[idx] = Math.max(System.currentTimeMillis() + 300,
                                m.optLong("until", System.currentTimeMillis() + 3200));
                        refreshSeatViews();
                        scheduleEmotionClear(idx, uid, seatEmotionUntil[idx]);
                    }
                    break;
                }
                case "chat":
                    addUserChat(m);
                    break;
                case "signal":
                    voice.onSignal(m.optString("from"), m.optJSONObject("data"),
                            m.optString("channel", "room"));
                    break;
                case "profile": {
                    String pid = m.optString("publicId", m.optString("id"));
                    patchSeatSnapshot(pid, m.optString("name", ""), m.optString("avatar", ""));
                    if (isMyUserToken(pid) && !TextUtils.isEmpty(m.optString("name", ""))) {
                        myName = m.optString("name");
                        Net.get().pendingHello = myName;
                        getSharedPreferences("kaimaila", MODE_PRIVATE).edit()
                                .putString("name", myName).apply();
                    }
                    applySeats(lastSeats != null ? lastSeats : new JSONArray());
                    if (roomChatAdapter != null) roomChatAdapter.notifyDataSetChanged();
                    break;
                }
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

    /** 陪伴进度只展示服务端投影；不根据本地计时器自行推算奖励。 */
    private void renderCompanionProgress(JSONObject m) {
        if (txtCompanionProgress == null || !"companion".equals(roomKind)) return;
        if (!m.optBoolean("eligible", false)) {
            txtCompanionProgress.setText("等待另一位真实玩家进入");
            return;
        }
        JSONObject next = m.optJSONObject("next");
        if (next == null) {
            txtCompanionProgress.setText("今日陪伴里程已完成");
            return;
        }
        int remain = Math.max(0, next.optInt("remainingSeconds", 0));
        int minutes = (remain + 59) / 60;
        String partner = m.optString("partner", "");
        String prefix = partner.length() > 0 ? "与 " + partner + " · " : "陪伴进行中 · ";
        txtCompanionProgress.setText(prefix + "下一档「" + next.optString("name", "奖励") + "」还需 " + minutes + " 分钟");
    }

    /** 用新资料修补座位快照，避免 profile 回放时把旧头像/旧昵称又刷回去 */
    private void patchSeatSnapshot(String uid, String name, String avatar) {
        if (TextUtils.isEmpty(uid) || lastSeats == null) return;
        try {
            for (int i = 0; i < lastSeats.length(); i++) {
                JSONObject s = lastSeats.optJSONObject(i);
                if (s == null || !uid.equals(wireUserToken(s))) continue;
                if (!TextUtils.isEmpty(name)) s.put("name", name);
                if (!TextUtils.isEmpty(avatar)) s.put("avatar", avatar);
            }
        } catch (Exception ignored) { }
    }

    private void scheduleEmotionClear(final int idx, final String uid, final long until) {
        long delay = Math.max(80L, until - System.currentTimeMillis() + 40L);
        diagHandler.postDelayed(() -> {
            if (idx < 0 || idx >= seatLimit) return;
            if (uid.equals(seatIds[idx]) && seatEmotionUntil[idx] == until
                    && System.currentTimeMillis() >= until) {
                seatEmotions[idx] = null;
                seatEmotionUntil[idx] = 0L;
                refreshSeatViews();
            }
        }, delay);
    }

    private void bindSeatEmotion(TextView view, int idx) {
        if (view == null) return;
        String id = idx >= 0 && idx < seatEmotions.length ? seatEmotions[idx] : null;
        if (id != null && seatEmotionUntil[idx] > System.currentTimeMillis()) {
            view.setText(SeatEmotion.emoji(id));
            view.setContentDescription(SeatEmotion.label(id));
            view.setVisibility(View.VISIBLE);
        } else {
            view.setText("");
            view.setVisibility(View.GONE);
        }
    }

    private JSONArray lastSeats;

    private void applySeats(JSONArray sa) {
        lastSeats = sa;
        // 快照刷新不熄灭正在说话的人的光圈
        String[] speakingIds = new String[MAX_SEATS];
        boolean[] speakingFlags = new boolean[MAX_SEATS];
        for (int i = 0; i < seatLimit; i++) {
            speakingIds[i] = seatIds[i]; speakingFlags[i] = seatSpeaking[i];
            seatNames[i] = null; seatIds[i] = null; seatPublicIds[i] = null; seatAvatars[i] = null;
            seatAssetMarkers[i] = "";
            seatHost[i] = false; seatMic[i] = false; seatMuted[i] = false;
            seatSpeaking[i] = false; seatMult[i] = null; seatNoble[i] = false;
            seatEmotions[i] = null; seatEmotionUntil[i] = 0L;
        }
        seatedCount = 0;
        for (int i = 0; i < sa.length(); i++) {
            JSONObject s = sa.optJSONObject(i);
            if (s == null) continue;
            String id = wireUserToken(s);
            if (id == null || id.isEmpty()) continue;
            int seat = s.optInt("seat", i + 1);
            if (seat < 1 || seat > seatLimit) continue;
            int idx = seat - 1;
            seatNames[idx] = s.optString("name");
            seatIds[idx] = id;
            seatPublicIds[idx] = s.optString("publicId", id);
            if (isMyUserToken(id) && !TextUtils.isEmpty(seatPublicIds[idx])) {
                myPublicId = seatPublicIds[idx];
                getSharedPreferences("kaimaila", MODE_PRIVATE).edit().putString("publicId", myPublicId).apply();
            }
            String av = s.optString("avatar", "");
            seatAvatars[idx] = av.isEmpty() ? Avatar.of(id) : av;
            Avatar.remember(id, seatAvatars[idx]);
            seatAssetMarkers[idx] = assetMarker(s.optJSONObject("assets"));
            seatHost[idx] = id.equals(hostIdOfLast);
            seatNoble[idx] = s.optBoolean("noble", false);
            seatMult[idx] = s.has("mult") ? String.valueOf(s.optDouble("mult", 1.0)) : null;
            JSONObject emotion = s.optJSONObject("emotion");
            if (emotion != null && emotion.optLong("until", 0L) > System.currentTimeMillis()) {
                String emotionId = emotion.optString("id", "");
                if (!TextUtils.isEmpty(SeatEmotion.emoji(emotionId))) {
                    seatEmotions[idx] = emotionId;
                    seatEmotionUntil[idx] = emotion.optLong("until");
                    scheduleEmotionClear(idx, id, seatEmotionUntil[idx]);
                }
            }
            seatMic[idx] = false;
            mutedFlags[idx] = s.optBoolean("muted", false); // 房主禁麦（服务端权威）
            seatMuted[idx] = mutedFlags[idx] || (isMyUserToken(id) && !micOn);
            for (int k = 0; k < seatLimit; k++) {
                if (speakingFlags[k] && id.equals(speakingIds[k])) { seatSpeaking[idx] = true; break; }
            }
            seatedCount++;
        }
        isModerator = isHost || adminIds.contains(myPublicId) || adminIds.contains(myId);
        updatePermissionHint();
        updateMemberSummary();
        refreshSeatViews();
        renderMainSeat();
        updateMicAvailability();
        updateSeatActionLabel();
        renderGiftTargets();
    }
    private String hostIdOfLast;

    /** 只把已穿戴的公开身份资产压缩成小标记，详情仍通过点击头像查看资料。 */
    private String assetMarker(JSONObject assets) {
        if (assets == null) return "";
        StringBuilder out = new StringBuilder();
        String frame = assets.optString("frame", "");
        String mount = assets.optString("mount", "");
        String aura = assets.optString("aura", "");
        String ring = assets.optString("ring", "");
        if (!TextUtils.isEmpty(frame) && !"基础星环".equals(frame)) out.append("✦");
        if (!TextUtils.isEmpty(mount)) out.append("  · 座驾");
        if (!TextUtils.isEmpty(aura)) out.append("  · 光环");
        if (!TextUtils.isEmpty(ring) && !"单身尾戒".equals(ring)) out.append("  · 关系");
        return out.toString();
    }

    /** 标准房/聚会房顶部主位：渲染 1 号座 */
    private void renderMainSeat() {
        if (mainSeatView == null) return;
        int idx = 0;
        TextView avatar = mainSeatView.findViewById(R.id.vsAvatar);
        TextView name = mainSeatView.findViewById(R.id.vsName);
        TextView crown = mainSeatView.findViewById(R.id.vsCrown);
        TextView mic = mainSeatView.findViewById(R.id.vsMic);
        TextView muted = mainSeatView.findViewById(R.id.vsMuted);
        TextView bubble = mainSeatView.findViewById(R.id.vsLevelBubble);
        TextView badge = mainSeatView.findViewById(R.id.vsBadge);
        TextView status = mainSeatView.findViewById(R.id.vsStatus);
        TextView asset = mainSeatView.findViewById(R.id.vsAsset);
        TextView emotion = mainSeatView.findViewById(R.id.vsEmotion);
        seatRings[idx] = mainSeatView.findViewById(R.id.vsSpeakRing);
        boolean speaking = seatNames[idx] != null && seatSpeaking[idx];
        SpeakRing.set(seatRings[idx], speaking);
        View hostWave = mainSeatView.findViewById(R.id.vsHostWave);
        if (hostWave != null) hostWave.setAlpha(speaking ? 1f : 0.58f);
        avatar.setContentDescription(seatNames[idx] == null ? "房主主位，点击上麦" : seatNames[idx] + "，点击查看资料和操作");
        if (seatNames[idx] == null) {
            avatar.setText("+"); avatar.setBackgroundResource(R.drawable.ww_seat_empty);
            name.setText("房主主位"); status.setText("点击上麦"); status.setTextColor(0xFF00DCE8);
            mainSeatView.setBackgroundResource(hostWave != null ? R.drawable.bg_room_host_banner : R.drawable.bg_seat_card_empty);
            crown.setVisibility(View.GONE); mic.setVisibility(View.GONE);
            muted.setVisibility(View.GONE); bubble.setVisibility(View.GONE); badge.setVisibility(View.GONE);
            asset.setVisibility(View.GONE);
            bindSeatEmotion(emotion, idx);
        } else {
            Avatar.applySeat(avatar, seatIds[idx], seatNames[idx], seatAvatars[idx], idx);
            name.setText(seatNames[idx]);
            if (hostWave != null) {
                mainSeatView.setBackgroundResource(R.drawable.bg_room_host_banner);
            } else {
                mainSeatView.setBackgroundResource(speaking ? R.drawable.bg_seat_card_speaking
                        : isMyUserToken(seatIds[idx]) ? R.drawable.bg_seat_card_me : R.drawable.bg_seat_card);
            }
            status.setText(seatHost[idx] ? "房主 / 主播" : "主麦位");
            status.setTextColor(seatHost[idx] ? 0xFFFFD25E : 0xFFB8C4DD);
            crown.setVisibility(seatHost[idx] ? View.VISIBLE : View.GONE);
            mic.setVisibility(seatMic[idx] ? View.VISIBLE : View.GONE);
            muted.setVisibility(seatMuted[idx] ? View.VISIBLE : View.GONE);
            bubble.setVisibility(seatMult[idx] != null ? View.VISIBLE : View.GONE);
            if (seatMult[idx] != null) bubble.setText(seatMult[idx] + "×");
            badge.setVisibility(seatNoble[idx] ? View.VISIBLE : View.GONE);
            asset.setText(seatAssetMarkers[idx]);
            asset.setVisibility(TextUtils.isEmpty(seatAssetMarkers[idx]) ? View.GONE : View.VISIBLE);
            bindSeatEmotion(emotion, idx);
        }
    }

    // ------------------------------------------------------------ 座位适配器
    private class SeatAdapter extends BaseAdapter {
        private final int offset;
        private final boolean compact;
        SeatAdapter(int offset, boolean compact) {
            this.offset = offset;
            this.compact = compact;
        }

        private int seatNumberAt(int position) {
            return offset == 0 ? normalSeatNumberAt(position) : position + offset + 1;
        }

        @Override public int getCount() {
            return Math.max(0, seatLimit - offset) + (usesDatingRingLayout() && offset == 0 ? 1 : 0);
        }
        @Override public Object getItem(int position) { return null; }
        @Override public long getItemId(int position) { return position; }
        @Override public int getViewTypeCount() { return 2; }
        @Override public int getItemViewType(int position) {
            return usesDatingRingLayout() && offset == 0 && position == 4 ? 1 : 0;
        }

        @Override public View getView(int position, View convertView, @NonNull ViewGroup parent) {
            if (usesDatingRingLayout() && offset == 0 && position == 4) {
                if (convertView == null) convertView = LayoutInflater.from(RoomActivity.this)
                        .inflate(R.layout.item_voice_seat_dating_center, parent, false);
                return convertView;
            }
            int seatNumber = seatNumberAt(position);
            View v = convertView;
            if (v == null) v = LayoutInflater.from(RoomActivity.this)
                    .inflate(compact ? R.layout.item_voice_seat_compact
                                    : usesDatingRingLayout() ? R.layout.item_voice_seat_dating : R.layout.item_voice_seat,
                            parent, false);
            if (seatNumber <= 0) {
                v.setVisibility(View.INVISIBLE);
                v.setClickable(false);
                v.setFocusable(false);
                TextView spacerAvatar = v.findViewById(R.id.vsAvatar);
                if (spacerAvatar != null) spacerAvatar.setClickable(false);
                return v;
            }

            v.setVisibility(View.VISIBLE);
            v.setBackgroundColor(0x00000000);
            int idx = seatNumber - 1;
            TextView avatar = v.findViewById(R.id.vsAvatar);
            TextView name = v.findViewById(R.id.vsName);
            TextView crown = v.findViewById(R.id.vsCrown);
            TextView mic = v.findViewById(R.id.vsMic);
            TextView muted = v.findViewById(R.id.vsMuted);
            TextView bubble = v.findViewById(R.id.vsLevelBubble);
            TextView badge = v.findViewById(R.id.vsBadge);
            TextView status = v.findViewById(R.id.vsStatus);
            TextView asset = v.findViewById(R.id.vsAsset);
            TextView emotion = v.findViewById(R.id.vsEmotion);
            seatRings[idx] = v.findViewById(R.id.vsSpeakRing);

            View.OnClickListener seatClick = view -> showSeatMenu(idx + 1);
            v.setOnClickListener(seatClick);
            v.setClickable(true);
            v.setFocusable(true);
            avatar.setClickable(true);
            avatar.setOnClickListener(seatClick);
            avatar.setContentDescription(seatNames[idx] == null
                    ? ("空位 " + (idx + 1) + "，点击上麦")
                    : (seatNames[idx] + "，点击查看资料和操作"));

            boolean speaking = seatNames[idx] != null && seatSpeaking[idx];
            boolean isMe = isMyUserToken(seatIds[idx]);
            SpeakRing.set(seatRings[idx], speaking);
            if (seatNames[idx] == null) {
                avatar.setText("+");
                avatar.setBackgroundResource(compact ? R.drawable.bg_room_empty_seat
                        : usesDatingRingLayout() ? R.drawable.bg_seat_dating_empty : R.drawable.voice_seat_empty);
                name.setText(compact || usesDatingRingLayout() ? (Integer.toString(idx + 1) + "麦") : Integer.toString(idx + 1));
                name.setTextColor(0xFF8A92B2);
                if (compact) {
                    status.setText("待上麦");
                    status.setTextColor(0xFF8A92B2);
                    status.setVisibility(View.VISIBLE);
                } else {
                    status.setVisibility(View.GONE);
                }
                crown.setVisibility(View.GONE);
                mic.setVisibility(View.GONE);
                muted.setVisibility(View.GONE);
                bubble.setVisibility(View.GONE);
                badge.setVisibility(View.GONE);
                asset.setVisibility(View.GONE);
                bindSeatEmotion(emotion, idx);
            } else {
                Avatar.applySeat(avatar, seatIds[idx], seatNames[idx], seatAvatars[idx], idx);
                name.setText(seatNames[idx]);
                name.setTextColor(0xFFEDE4FF);
                status.setVisibility(View.VISIBLE);
                if (speaking) {
                    status.setText("发言中");
                    status.setTextColor(0xFF2DE2A8);
                } else if (isMe) {
                    status.setText("你 · " + (idx + 1) + " 麦");
                    status.setTextColor(0xFF38BDF8);
                } else if (seatHost[idx]) {
                    status.setText("房主");
                    status.setTextColor(0xFFFFC978);
                } else if (seatMuted[idx]) {
                    status.setText("闭麦");
                    status.setTextColor(0xFF8A92B2);
                } else {
                    status.setText((idx + 1) + " 麦");
                    status.setTextColor(0xFF8A92B2);
                }
                crown.setVisibility(seatHost[idx] ? View.VISIBLE : View.GONE);
                mic.setVisibility(seatMic[idx] ? View.VISIBLE : View.GONE);
                muted.setVisibility(seatMuted[idx] ? View.VISIBLE : View.GONE);
                if (seatMult[idx] != null && !"1.0".equals(seatMult[idx])) {
                    bubble.setText(seatMult[idx]);
                    bubble.setVisibility(View.VISIBLE);
                } else bubble.setVisibility(View.GONE);
                badge.setVisibility(seatNoble[idx] ? View.VISIBLE : View.GONE);
                asset.setText(seatAssetMarkers[idx]);
                boolean hasSeatAssets = !TextUtils.isEmpty(seatAssetMarkers[idx]);
                asset.setVisibility(!compact && hasSeatAssets ? View.VISIBLE : View.GONE);
                if (compact && hasSeatAssets && status.getVisibility() == View.VISIBLE) {
                    status.setText(status.getText().toString() + " · 饰");
                }
                bindSeatEmotion(emotion, idx);
            }
            return v;
        }
    }


    /** 只允许已上座用户发座位情绪；广播后由所有客户端贴到同一麦位头像上。 */
    private void showEmotionPicker() {
        if (!amISeated()) {
            toast("请先上座，座位上的表情才会展示");
            return;
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(16), dp(14), dp(16), dp(8));
        box.setBackgroundResource(R.drawable.bg_emotion_dialog);

        TextView title = new TextView(this);
        title.setText("座位情绪");
        title.setTextColor(0xFFF6F7FB);
        title.setTextSize(18);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        box.addView(title, new LinearLayout.LayoutParams(-1, dp(28)));

        TextView hint = new TextView(this);
        hint.setText("只贴在你的麦位头像上，约 3 秒后自动收起");
        hint.setTextColor(0xFF8190AB);
        hint.setTextSize(11);
        box.addView(hint, new LinearLayout.LayoutParams(-1, dp(24)));

        GridView grid = new GridView(this);
        grid.setNumColumns(4);
        grid.setHorizontalSpacing(dp(6));
        grid.setVerticalSpacing(dp(6));
        grid.setPadding(0, dp(6), 0, dp(8));
        grid.setAdapter(new EmotionAdapter());
        box.addView(grid, new LinearLayout.LayoutParams(-1, dp(286)));

        final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setView(box).setNegativeButton("取消", null).create();
        grid.setOnItemClickListener((parent, view, position, id) -> {
            JSONObject o = new JSONObject();
            try { o.put("id", SeatEmotion.IDS[position]); } catch (Exception ignored) { }
            send("seat_emotion", o);
            dlg.dismiss();
        });
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    /** 未上麦时把表情放进公屏输入框；上麦用户使用服务端下发的头像情绪动画。 */
    private void showQuickRoomEmojiPicker() {
        final String[] reactions = {"😊 开心", "😂 大笑", "❤️ 爱心", "👏 鼓掌", "🎉 庆祝", "🌹 送花", "😮 惊讶", "✨ 闪亮"};
        final String[] emoji = {"😊", "😂", "❤️", "👏", "🎉", "🌹", "😮", "✨"};
        android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("表情")
                .setItems(reactions, (d, which) -> {
                    if (which < 0 || which >= emoji.length) return;
                    edtMsg.append(emoji[which]);
                    edtMsg.requestFocus();
                })
                .setNegativeButton("关闭", null)
                .create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private void buildGiftPanel() {
        giftCardAdapter = new GiftCardAdapter();
        gridGifts.setAdapter(giftCardAdapter);
        gridGifts.setOnItemClickListener((p, v, pos, id) -> {
            if (pos >= giftIndexes.size()) return;
            selectedGift = giftIndexes.get(pos);
            giftCardAdapter.notifyDataSetChanged();
            updateGiftSummary();
        });
        giftTarget.setOnClickListener(v -> showGiftTargetPicker());
        giftTabs[0].setOnClickListener(v -> selectGiftCategory(0));
        giftTabs[1].setOnClickListener(v -> selectGiftCategory(1));
        giftTabs[2].setOnClickListener(v -> selectGiftCategory(2));
        giftCounts[0].setOnClickListener(v -> selectGiftCount(1));
        giftCounts[1].setOnClickListener(v -> selectGiftCount(5));
        giftCounts[2].setOnClickListener(v -> selectGiftCount(10));
        refreshGiftPanel();
        renderGiftTargets();
    }

    /**
     * 礼物托盘与底部操作栏互斥显示：房间操作仍然可随时恢复，
     * 但不会和礼物列表争抢有限的竖向空间，避免送出按钮被系统裁切。
     */
    private void setGiftPanelVisible(boolean visible) {
        giftPanel.setVisibility(visible ? View.VISIBLE : View.GONE);
        if (roomActionBar != null) {
            roomActionBar.setVisibility(visible ? View.GONE : View.VISIBLE);
        }
        if (roomTable != null) {
            roomTable.setVisibility(visible ? View.GONE : View.VISIBLE);
        }
        if (visible) {
            TextView title = findViewById(R.id.vrGiftTitle);
            if (title != null) title.setContentDescription("关闭礼物面板");
        }
    }

    private void selectGiftCategory(int category) {
        giftCategory = category;
        selectedGift = -1;
        refreshGiftPanel();
    }

    private void selectGiftCount(int count) {
        giftCount = count;
        updateGiftCountStyle();
        updateGiftSummary();
    }

    /** 只做客户端展示分组；礼物 id、单价、扣款仍由服务端目录和订单协议决定。 */
    private void refreshGiftPanel() {
        if (giftCardAdapter == null) return;
        giftIndexes.clear();
        List<GiftManager.Gift> gs = GiftManager.get().gifts();
        for (int i = 0; i < gs.size(); i++) {
            int price = gs.get(i).price;
            boolean match = giftCategory == 0 ? price <= 131
                    : giftCategory == 1 ? price > 131 && price < 1000
                    : price >= 1000;
            if (match) giftIndexes.add(i);
        }
        if (selectedGift >= 0 && !giftIndexes.contains(selectedGift)) selectedGift = -1;
        updateGiftTabStyle();
        giftCardAdapter.notifyDataSetChanged();
        updateGiftSummary();
    }

    private void updateGiftTabStyle() {
        for (int i = 0; i < giftTabs.length; i++) {
            boolean active = i == giftCategory;
            giftTabs[i].setBackgroundResource(active ? R.drawable.bg_gift_chip_on : R.drawable.bg_gift_chip_off);
            giftTabs[i].setTextColor(active ? 0xFF080B17 : 0xFFB7C2D8);
            giftTabs[i].setTypeface(null, active ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
        }
        updateGiftCountStyle();
    }

    private void updateGiftCountStyle() {
        int[] counts = {1, 5, 10};
        for (int i = 0; i < giftCounts.length; i++) {
            boolean active = counts[i] == giftCount;
            giftCounts[i].setBackgroundResource(active ? R.drawable.bg_gift_chip_on : R.drawable.bg_gift_chip_off);
            giftCounts[i].setTextColor(active ? 0xFF080B17 : 0xFFB7C2D8);
            giftCounts[i].setTypeface(null, active ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
        }
    }

    private void updateGiftSummary() {
        List<GiftManager.Gift> gs = GiftManager.get().gifts();
        Button sendButton = findViewById(R.id.vrSendGift);
        boolean pending = GiftManager.get().isPending();
        if (selectedGift < 0 || selectedGift >= gs.size()) {
            giftHint.setText("选礼物");
            giftCost.setText("合计 0 钻");
            sendButton.setText("选择礼物后送出");
            sendButton.setEnabled(!pending);
            return;
        }
        GiftManager.Gift g = gs.get(selectedGift);
        if (g.free) {
            int tickets = GiftManager.get().freeGiftTickets();
            boolean enough = tickets >= giftCount;
            giftHint.setText(g.name + " · 赠礼券 ×" + giftCount);
            giftCost.setText(enough ? "可用券 " + tickets : "缺券 · 可用 " + tickets);
            sendButton.setText(enough ? "免费送出 " + g.name : "去任务领券");
            sendButton.setEnabled(!pending);
            return;
        }
        int cost = g.price * giftCount;
        giftHint.setText(g.name + " · " + g.price + "钻/个");
        giftCost.setText("合计 " + cost + " 钻");
        sendButton.setText("送出 " + g.name + " · " + cost + "钻");
        sendButton.setEnabled(!pending);
    }

    /** 礼物目标用小头像选择：不再让用户从长文字名单里找人。 */
    private void renderGiftTargets() {
        if (giftTargetStrip == null) return;
        giftTargetStrip.removeAllViews();
        addGiftTargetChip("", "", "全场", "", true);
        boolean selectedStillPresent = giftTargetId.isEmpty();
        for (int i = 0; i < seatLimit; i++) {
            if (seatIds[i] == null || seatIds[i].isEmpty() || isMyUserToken(seatIds[i])) continue;
            String id = seatIds[i];
            String publicId = seatPublicIds[i] == null ? "" : seatPublicIds[i];
            String name = TextUtils.isEmpty(seatNames[i]) ? (i + 1) + "号" : seatNames[i];
            addGiftTargetChip(id, publicId, name, seatAvatars[i], false);
            if (id.equals(giftTargetId)) selectedStillPresent = true;
        }
        for (int i = 0; i < lastWaitingMembers.length(); i++) {
            JSONObject member = lastWaitingMembers.optJSONObject(i);
            if (member == null) continue;
            String publicId = member.optString("publicId", member.optString("id", ""));
            if (TextUtils.isEmpty(publicId) || publicId.equals(myPublicId)
                    || findSeatByPublicId(publicId) > 0) continue;
            String name = member.optString("name", "玩家");
            String avatar = member.optString("avatar", "");
            if (TextUtils.isEmpty(avatar)) avatar = Avatar.of(publicId);
            addGiftTargetChip(publicId, publicId, name, avatar, false);
            if (publicId.equals(giftTargetId)) selectedStillPresent = true;
        }
        if (!selectedStillPresent) {
            giftTargetId = "";
            giftTargetPublicId = "";
            giftTargetName = "全场";
            giftTarget.setText("送给全场");
        }
    }

    private void addGiftTargetChip(final String id, final String publicId, final String name, final String avatar, boolean global) {
        LinearLayout chip = new LinearLayout(this);
        chip.setOrientation(LinearLayout.VERTICAL);
        chip.setGravity(android.view.Gravity.CENTER);
        chip.setPadding(dp(3), dp(2), dp(3), dp(2));
        chip.setContentDescription("礼物目标 " + name);
        chip.setBackgroundResource(id.equals(giftTargetId) ? R.drawable.bg_gift_item_selected : R.drawable.bg_gift_item);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(54), dp(48));
        cp.setMargins(dp(2), 0, dp(2), 0);
        chip.setLayoutParams(cp);

        TextView avatarView = new TextView(this);
        avatarView.setGravity(android.view.Gravity.CENTER);
        avatarView.setTextSize(16);
        avatarView.setContentDescription("选择 " + name);
        if (global) {
            avatarView.setText("🌐");
            avatarView.setBackgroundResource(R.drawable.bg_gift_chip_on);
        } else {
            Avatar.apply(avatarView, name, avatar);
        }
        chip.addView(avatarView, new LinearLayout.LayoutParams(dp(28), dp(28)));
        TextView label = new TextView(this);
        label.setText(name);
        label.setTextColor(0xFFF6F7FB);
        label.setTextSize(11);
        label.setGravity(android.view.Gravity.CENTER);
        label.setMaxLines(1);
        label.setEllipsize(android.text.TextUtils.TruncateAt.END);
        chip.addView(label, new LinearLayout.LayoutParams(-1, dp(15)));
        chip.setOnClickListener(v -> {
            giftTargetId = id;
            giftTargetPublicId = publicId == null ? "" : publicId;
            giftTargetName = name;
            giftTarget.setText("送给" + name);
            renderGiftTargets();
        });
        giftTargetStrip.addView(chip);
    }

    private void showGiftTargetPicker() {
        final ArrayList<String> names = new ArrayList<>();
        final ArrayList<String> ids = new ArrayList<>();
        final ArrayList<String> publicIds = new ArrayList<>();
        names.add("全场");
        ids.add("");
        publicIds.add("");
        for (int i = 0; i < seatNames.length; i++) {
            if (seatIds[i] == null || seatNames[i] == null || seatNames[i].trim().isEmpty()) continue;
            if (isMyUserToken(seatIds[i])) continue;
            names.add((i + 1) + "号麦 · " + seatNames[i]);
            ids.add(seatIds[i]);
            publicIds.add(seatPublicIds[i] == null ? "" : seatPublicIds[i]);
        }
        for (int i = 0; i < lastWaitingMembers.length(); i++) {
            JSONObject member = lastWaitingMembers.optJSONObject(i);
            if (member == null) continue;
            String publicId = member.optString("publicId", member.optString("id", ""));
            if (TextUtils.isEmpty(publicId) || publicId.equals(myPublicId)
                    || findSeatByPublicId(publicId) > 0) continue;
            names.add("麦下 · " + member.optString("name", "玩家"));
            ids.add(publicId);
            publicIds.add(publicId);
        }
        int checked = ids.indexOf(giftTargetId);
        if (checked < 0) checked = 0;
        final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(this)
                .setTitle("送给谁")
                .setSingleChoiceItems(names.toArray(new String[0]), checked, (d, which) -> {
                    giftTargetId = ids.get(which);
                    giftTargetPublicId = publicIds.get(which);
                    giftTargetName = names.get(which);
                    giftTarget.setText("送给" + giftTargetName + " ▾");
                    d.dismiss();
                }).create();
        dlg.show();
        ThemeApplier.applyDialog(dlg);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private final class EmotionAdapter extends BaseAdapter {
        @Override public int getCount() { return SeatEmotion.EMOJIS.length; }
        @Override public Object getItem(int position) { return SeatEmotion.IDS[position]; }
        @Override public long getItemId(int position) { return position; }

        @Override public View getView(int position, View convertView, ViewGroup parent) {
            LinearLayout card = new LinearLayout(RoomActivity.this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setGravity(android.view.Gravity.CENTER);
            card.setPadding(dp(2), dp(5), dp(2), dp(4));
            card.setBackgroundResource(R.drawable.bg_emotion_item);
            card.setContentDescription(SeatEmotion.LABELS[position]);
            card.setLayoutParams(new android.widget.AbsListView.LayoutParams(-1, dp(62)));

            TextView emoji = new TextView(RoomActivity.this);
            emoji.setText(SeatEmotion.EMOJIS[position]);
            emoji.setGravity(android.view.Gravity.CENTER);
            emoji.setTextSize(25);
            card.addView(emoji, new LinearLayout.LayoutParams(-1, dp(34)));

            TextView label = new TextView(RoomActivity.this);
            label.setText(SeatEmotion.LABELS[position]);
            label.setGravity(android.view.Gravity.CENTER);
            label.setTextColor(0xFFB7C2D8);
            label.setTextSize(11);
            card.addView(label, new LinearLayout.LayoutParams(-1, dp(19)));
            return card;
        }
    }

    private final class GiftCardAdapter extends BaseAdapter {
        @Override public int getCount() { return giftIndexes.isEmpty() ? 1 : giftIndexes.size(); }
        @Override public Object getItem(int position) {
            if (giftIndexes.isEmpty()) return null;
            return GiftManager.get().gifts().get(giftIndexes.get(position));
        }
        @Override public long getItemId(int position) { return position; }

        @Override public View getView(int position, View convertView, ViewGroup parent) {
            LinearLayout card = new LinearLayout(RoomActivity.this);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setGravity(android.view.Gravity.CENTER);
            card.setPadding(dp(1), dp(1), dp(1), dp(1));
            // 礼物名和价格必须可读；用卡片高度换取层级，不用 8sp 小字硬塞。
            card.setLayoutParams(new android.widget.AbsListView.LayoutParams(-1, dp(54)));
            if (giftIndexes.isEmpty()) {
                card.setBackgroundResource(R.drawable.bg_gift_item);
                TextView loading = new TextView(RoomActivity.this);
                loading.setText("礼物加载中…");
                loading.setTextColor(0xFF8190AB);
                loading.setTextSize(11);
                loading.setGravity(android.view.Gravity.CENTER);
                card.addView(loading, new LinearLayout.LayoutParams(-1, -1));
                return card;
            }
            int giftIndex = giftIndexes.get(position);
            GiftManager.Gift g = GiftManager.get().gifts().get(giftIndex);
            boolean selected = selectedGift == giftIndex;
            card.setBackgroundResource(selected ? R.drawable.bg_gift_item_selected : R.drawable.bg_gift_item);
            card.setSelected(selected);
            card.setContentDescription(g.label());

            int artwork = giftArtworkResource(g.id);
            if (artwork != 0) {
                ImageView icon = new ImageView(RoomActivity.this);
                icon.setImageResource(artwork);
                icon.setScaleType(ImageView.ScaleType.FIT_CENTER);
                card.addView(icon, new LinearLayout.LayoutParams(dp(26), dp(26)));
            } else {
                TextView icon = new TextView(RoomActivity.this);
                icon.setText(g.emoji);
                icon.setGravity(android.view.Gravity.CENTER);
                icon.setTextSize(22);
                card.addView(icon, new LinearLayout.LayoutParams(-1, dp(26)));
            }

            TextView name = new TextView(RoomActivity.this);
            name.setText(g.name);
            name.setGravity(android.view.Gravity.CENTER);
            name.setMaxLines(1);
            name.setEllipsize(android.text.TextUtils.TruncateAt.END);
            name.setTextColor(selected ? 0xFF080B17 : 0xFFF6F7FB);
            name.setTextSize(11);
            card.addView(name, new LinearLayout.LayoutParams(-1, dp(14)));

            TextView price = new TextView(RoomActivity.this);
            int freeTickets = GiftManager.get().freeGiftTickets();
            price.setText(g.free ? (freeTickets > 0 ? "券 " + freeTickets + "张" : "需做任务") : g.price + "钻");
            price.setGravity(android.view.Gravity.CENTER);
            price.setTextColor(selected ? 0xFF0E584E : g.free && freeTickets == 0 ? 0xFFB7C2D8 : 0xFFFFD166);
            price.setTextSize(11);
            card.addView(price, new LinearLayout.LayoutParams(-1, dp(12)));
            return card;
        }
    }

    private int giftArtworkResource(String giftId) {
        if (giftId == null) return 0;
        switch (giftId) {
            case "daily_rose": return R.drawable.gift_art_daily_flower;
            case "cookie": return R.drawable.gift_art_cookie;
            case "tea": return R.drawable.gift_art_tea;
            case "candy": return R.drawable.gift_art_candy;
            case "flower": return R.drawable.gift_art_rose;
            case "rainbow": return R.drawable.gift_art_rainbow;
            case "burger": return R.drawable.gift_art_burger;
            case "cake": return R.drawable.gift_art_cake;
            case "heart": return R.drawable.gift_art_heart;
            case "moon": return R.drawable.gift_art_moon;
            case "star": return R.drawable.gift_art_star;
            case "crown": return R.drawable.gift_art_crown;
            case "rocket": return R.drawable.gift_art_rocket;
            case "castle": return R.drawable.gift_art_castle;
            case "superman": return R.drawable.gift_art_hero;
            case "yacht": return R.drawable.gift_art_yacht;
            case "plane": return R.drawable.gift_art_plane;
            case "galaxy": return R.drawable.gift_art_galaxy;
            default: return 0;
        }
    }

    @Override public void onOpen() {
        // 断线重连后重拉麦位/成员，避免座位停在断线前的旧快照
        // room_members 只有服务端在资料变更时主动广播，没有对应的请求协议，
        // 之前发了也是石沉大海；重连只需 room_seats + ww_state 即可拉回权威快照。
        if (Net.get().didRehello()) {
            send("room_seats", null);
            requestRoomPromotions();
        }
    }
    private void finishStaleRoomSession() {
        if (isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，房间会话已结束");
        finish();
    }
    @Override public void onSessionEnded(String reason) { finishStaleRoomSession(); }
    @Override public void onClosed(String reason) { finishStaleRoomSession(); }
    @Override public void onError(String reason) { finishStaleRoomSession(); }

    @Override protected void onResume() {
        super.onResume();
        roomQuickLinksResumed = true;
        scheduleRoomPromotionImpression();
        scheduleRoomPromotionRotation();
        // 在大厅改过昵称/头像后回到房间，必须重读本机资料并同步给 ZEGO，
        // 否则 Activity 存活期间一直用 onCreate 时的旧名字。
        myName = getSharedPreferences("kaimaila", MODE_PRIVATE).getString("name", myName);
        // 从游戏页返回时恢复监听（Net.addListener 幂等，已存在则不会重复）
        Net.get().addListener(this);
        // 狼人页 onDestroy 会把 GiftManager listener 置空，返回房间必须重设，
        // 否则余额/送礼回执/礼物广播全部不再回调，礼物面板失效。
        if (giftListener != null) GiftManager.get().setListener(giftListener);
        if (giftPanel != null && giftPanel.getVisibility() == View.VISIBLE) GiftManager.get().requestWallet();
        voice.setSpeakingListener(speakingCb);
        voice.setSpeakingChannel("room");
    }

    @Override
    public void onBackPressed() {
        RoomSessionMiniPlayer.minimize(this);
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) return;
        String nextRoomId = "";
        try {
            JSONObject packet = new JSONObject(intent.getStringExtra("room"));
            JSONObject room = packet.optJSONObject("room");
            if (room != null) nextRoomId = room.optString("id", "");
        } catch (Exception ignored) { }
        if (!TextUtils.isEmpty(nextRoomId) && !nextRoomId.equals(roomId)) {
            roomId = nextRoomId;
            roomPromosDismissed = false;
            roomPromotionImpressions.clear();
            roomPromotions.clear();
            if (roomQuickLinks != null) roomQuickLinks.setVisibility(View.GONE);
            requestRoomPromotions();
        }
        setIntent(intent);
    }

    @Override protected void onPause() {
        roomQuickLinksResumed = false;
        cancelRoomPromotionTimers();
        super.onPause();
        voice.setSpeakingListener(null);
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
        if (fx != null) fx.destroy();
        diagHandler.removeCallbacksAndMessages(null);
        GiftManager.get().setListener(null);
        voice.setQualityListener(null);
        voice.setSpeakingListener(null);
        voice.stop();
        ZegoAudio.get(this).setLevelListener(null);
        ZegoAudio.get(this).stop();
        VoiceService.stop(this);
    }
}
