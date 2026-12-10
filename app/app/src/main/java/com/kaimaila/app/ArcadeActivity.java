package com.kaimaila.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 一起打游戏（手机街机厅）。
 *  - 内置 6 款纯前端 H5 街机（贪吃蛇/打砖块/Flappy/2048/方块/记忆翻牌），无 ROM 版权风险。
 *  - 房主可切换游戏 / 填自定义游戏网址；玩家分数走服务端权威榜单（只认更高分）。
 *  - 语音复用房间 WebRTC 直连，边玩边聊；分数榜实时广播。
 *  - WebView 与语音完全解耦，JS 仅通过 KML.onScore 上报分数，不接触任何账号/资金。
 */
public class ArcadeActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    private static final int REQ_MIC = 22;

    private WebView web;
    private TextView txtTitle, txtMembers, txtBoard, txtSync;
    private EditText edtUrl;
    private Button btnOpen, btnMicToggle, btnSync, btnCustom;
    private ImageButton btnMic;
    private LinearLayout gameTabs, hostPanel;
    private HorizontalScrollView tabScroll;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (voice != null && voice.isStarted()) {
                txtSync.setText("语音 " + (voice.isMicEnabled() ? "已开" : "闭麦"));
            }
            ui.postDelayed(this, 1000);
        }
    };

    private VoiceManager voice;
    private VoiceManager.SpeakingListener speakingCb;
    private String myId, myPublicId, roomId, roomName;
    private boolean isHost = false, micOn = false;
    private String requestedGame = "";
    private boolean requestedGameSent = false;
    private JSONArray games = new JSONArray();
    private String currentGame = "", currentUrl = "";
    private int currentGameVersion = 0;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_arcade);
        EdgeToEdgeHelper.apply(this);

        web = findViewById(R.id.aWeb);
        txtTitle = findViewById(R.id.aTitle);
        txtMembers = findViewById(R.id.aMembers);
        txtBoard = findViewById(R.id.aBoard);
        txtSync = findViewById(R.id.aSync);
        edtUrl = findViewById(R.id.aUrl);
        btnOpen = findViewById(R.id.aOpen);
        btnCustom = findViewById(R.id.aCustom);
        btnMic = findViewById(R.id.aMic);
        btnMicToggle = findViewById(R.id.aMicToggle);
        btnSync = findViewById(R.id.aSyncNow);
        gameTabs = findViewById(R.id.aTabs);
        tabScroll = findViewById(R.id.aTabScroll);
        hostPanel = findViewById(R.id.aHostPanel);

        myId = Net.get().myId;
        myPublicId = Net.get().myPublicId;
        if (myPublicId == null || myPublicId.isEmpty()) myPublicId = myId;
        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();

        JSONObject room = null;
        try {
            String raw = getIntent().getStringExtra("room");
            JSONObject msg = new JSONObject(raw);
            room = msg.optJSONObject("room");
            if (room == null) room = msg;
        } catch (Exception ignored) { }
        if (room != null) {
            roomName = room.optString("name", "街机厅");
            roomId = room.optString("id", "");
            String host = room.optString("hostPublicId", room.optString("hostId", room.optString("host")));
            isHost = myPublicId != null && myPublicId.equals(host);
        }
        requestedGame = getIntent().getStringExtra("arcadeGame");
        if (requestedGame == null) requestedGame = "";
        txtTitle.setText("🕹 " + (roomName == null ? "街机厅" : roomName));
        txtMembers.setText("房间 " + (roomId == null ? "--" : roomId));
        hostPanel.setVisibility(isHost ? View.VISIBLE : View.GONE);

        setupWeb();
        setupVoice();
        setupClicks();

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } else startVoice();

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        send("arcade_sync", null);
        sendRequestedGame();
        ui.post(ticker);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWeb() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if ("drawguess".equals(currentGame)) send("drawguess_sync", null);
            }
        });
        // JS 桥：只暴露游戏输入入口，不暴露任何账号/资金/设备能力。
        web.addJavascriptInterface(new Object() {
            @SuppressWarnings("unused")
            @JavascriptInterface
            public void onScore(int score) {
                submitScore(score);
            }

            @SuppressWarnings("unused")
            @JavascriptInterface
            public void onDrawStart() {
                send("drawguess_start", null);
            }

            @SuppressWarnings("unused")
            @JavascriptInterface
            public void onDrawSync() {
                send("drawguess_sync", null);
            }

            @SuppressWarnings("unused")
            @JavascriptInterface
            public void onDrawGuess(String guess) {
                JSONObject o = new JSONObject();
                try { o.put("guess", guess == null ? "" : guess); }
                catch (Exception ignored) { }
                send("drawguess_guess", o);
            }

            @SuppressWarnings("unused")
            @JavascriptInterface
            public void onDrawStroke(String stroke) {
                try {
                    JSONObject o = new JSONObject(stroke == null ? "{}" : stroke);
                    send("drawguess_stroke", o);
                } catch (Exception ignored) { }
            }
        }, "KML");
    }

    private void setupVoice() {
        speakingCb = (on, level, channel) -> {
            if (!"room".equals(channel)) return;
            runOnUiThread(() -> btnMic.setImageResource(on
                    ? android.R.drawable.ic_btn_speak_now
                    : android.R.drawable.ic_lock_silent_mode_off));
        };
        voice.setSpeakingListener(speakingCb);
        updateMicIcon();
    }

    @SuppressLint("MissingPermission")
    private void startVoice() {
        voice.start(myPublicId == null || myPublicId.isEmpty() ? "me" : myPublicId);
        voice.setSpeakerOn(true);
        updateMicIcon();
        send("arcade_peers", null);
    }

    private void setupClicks() {
        btnOpen.setOnClickListener(v -> {
            String url = edtUrl.getText().toString().trim();
            if (url.isEmpty()) { toast("请粘贴游戏网址"); return; }
            openGame("custom", url);
        });
        btnCustom.setOnClickListener(v -> {
            edtUrl.setVisibility(edtUrl.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            btnOpen.setVisibility(edtUrl.getVisibility());
        });
        btnSync.setOnClickListener(v -> send("arcade_sync", null));
        btnMic.setOnClickListener(v -> toggleMic());
        btnMicToggle.setOnClickListener(v -> toggleMic());
    }

    private void toggleMic() {
        micOn = !micOn;
        voice.setMicEnabled(micOn);
        updateMicIcon();
        btnMicToggle.setText(micOn ? "🎤 说话中" : "🎙 点我开麦");
        toast(micOn ? "已开麦：边玩边聊" : "已闭麦");
    }

    private void updateMicIcon() {
        if (btnMic == null) return;
        btnMic.setImageResource(micOn
                ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_lock_silent_mode_off);
    }

    private void openGame(String game, String url) {
        JSONObject o = new JSONObject();
        try { o.put("game", game); o.put("url", url); }
        catch (Exception ignored) { }
        send("arcade_open", o);
    }

    private void submitScore(int score) {
        JSONObject o = new JSONObject();
        try { o.put("game", currentGame); o.put("score", score); o.put("ver", currentGameVersion); }
        catch (Exception ignored) { }
        send("arcade_score", o);
        runOnUiThread(() -> toast("本局 " + score + " 分已上榜"));
    }

    private void loadGame(String url) {
        if (url == null || url.isEmpty()) return;
        currentUrl = url;
        try { web.loadUrl(url); } catch (Exception e) { toast("游戏加载失败"); }
    }

    private void forwardDraw(JSONObject m) {
        if (web == null || m == null) return;
        String t = m.optString("t", "");
        String fn;
        if ("drawguess_state".equals(t)) fn = "receiveDrawState";
        else if ("drawguess_stroke".equals(t)) fn = "receiveDrawStroke";
        else if ("drawguess_guess".equals(t)) fn = "receiveDrawGuess";
        else if ("drawguess_round_end".equals(t)) fn = "receiveDrawRoundEnd";
        else return;
        try { web.evaluateJavascript("window." + fn + " && window." + fn + "(" + m.toString() + ")", null); }
        catch (Exception ignored) { }
    }

    private void renderTabs(JSONArray games) {
        this.games = games;
        gameTabs.removeAllViews();
        if (games == null) return;
        for (int i = 0; i < games.length(); i++) {
            JSONObject g = games.optJSONObject(i);
            if (g == null) continue;
            final String id = g.optString("id"), url = g.optString("url");
            String label = g.optString("emoji", "🎮") + " " + g.optString("name", id);
            TextView tab = new TextView(this);
            tab.setText(label);
            tab.setTextColor(Color.WHITE);
            tab.setTextSize(13);
            tab.setGravity(Gravity.CENTER);
            tab.setPadding(28, 18, 28, 18);
            tab.setBackgroundResource(R.drawable.dm_pill);
            tab.setOnClickListener(v -> {
                if (isHost) openGame(id, url);
                else toast("只有房主能切换游戏");
            });
            gameTabs.addView(tab);
        }
    }

    private void renderBoard(JSONArray board) {
        if (board == null || board.length() == 0) {
            txtBoard.setText("🏆 排行榜\n还没有人上榜，玩一局试试");
            return;
        }
        StringBuilder sb = new StringBuilder("🏆 本房排行榜\n");
        for (int i = 0; i < board.length(); i++) {
            JSONObject r = board.optJSONObject(i);
            if (r == null) continue;
            sb.append(i + 1).append(". ").append(r.optString("name", "玩家"))
              .append("  ").append(r.optInt("score")).append(" 分\n");
        }
        txtBoard.setText(sb.toString());
    }

    private void send(String t, JSONObject extra) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", t);
            if (extra != null) {
                java.util.Iterator<String> it = extra.keys();
                while (it.hasNext()) { String k = it.next(); o.put(k, extra.get(k)); }
            }
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    private void toast(String s) { try { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { } }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("arcade_state".equals(t)) {
            JSONArray gs = m.optJSONArray("games");
            if (gs != null && gs.length() > 0) runOnUiThread(() -> renderTabs(gs));
            currentGame = m.optString("game", currentGame);
            currentGameVersion = m.optInt("ver", currentGameVersion);
            String url = m.optString("url", "");
            if (!url.equals(currentUrl)) runOnUiThread(() -> loadGame(url));
        } else if ("drawguess_state".equals(t) || "drawguess_stroke".equals(t)
                || "drawguess_guess".equals(t) || "drawguess_round_end".equals(t)) {
            runOnUiThread(() -> forwardDraw(m));
        } else if ("arcade_board".equals(t)) {
            final JSONArray board = m.optJSONArray("board");
            runOnUiThread(() -> renderBoard(board));
        } else if ("arcade_peers".equals(t)) {
            JSONArray peers = m.optJSONArray("peers");
            if (peers != null && voice.isStarted()) {
                for (int i = 0; i < peers.length(); i++) {
                    String pid = peers.optString(i);
                    if (pid != null && !pid.equals(myPublicId)) voice.peerJoined(pid, true, "room");
                }
            }
        } else if ("room_member_joined".equals(t)) {
            if (voice.isStarted()) voice.peerJoined(m.optString("publicId", m.optString("id")), true, "room");
        } else if ("room_member_left".equals(t)) {
            voice.peerLeft(m.optString("publicId", m.optString("id")), "room");
        } else if ("signal".equals(t)) {
            voice.onSignal(m.optString("from"), m.optJSONObject("data"), m.optString("channel", "room"));
        }
    }
    private void sendRequestedGame() {
        // 由首页玩法卡指定首个游戏；服务端仍会校验房主身份和内置白名单。
        if (isHost && !requestedGame.isEmpty() && !requestedGameSent) {
            requestedGameSent = true;
            JSONObject o = new JSONObject();
            try { o.put("game", requestedGame); } catch (Exception ignored) { }
            send("arcade_open", o);
        }
    }

    @Override public void onOpen() {
        send("arcade_sync", null);
        sendRequestedGame();
    }
    @Override public void onSessionEnded(String reason) {
        if (roomId == null || roomId.isEmpty() || isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，房间会话已结束");
        finish();
    }
    @Override public void onClosed(String reason) { }
    @Override public void onError(String reason) { }

    @Override public void onRequestPermissionsResult(int req, @NonNull String[] perms, @NonNull int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req == REQ_MIC && res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) startVoice();
    }

    @Override protected void onDestroy() {
        ui.removeCallbacks(ticker);
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
        if (voice != null) voice.setSpeakingListener(null);
        try { web.destroy(); } catch (Exception ignored) { }
        super.onDestroy();
    }
}
