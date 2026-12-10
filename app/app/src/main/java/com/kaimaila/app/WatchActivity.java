package com.kaimaila.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 一起看电影（同步观影房）。
 *
 * 声音同步 & 无回声的关键设计（三管齐下）：
 *  1. 时间同步：服务端权威时间轴，房主放映，其他端按 serverAt 对齐，偏差>1.2s 才 seek。
 *  2. 声音分流：电影走 STREAM_MUSIC（媒体音量），人声走 STREAM_VOICE_CALL（通话音量），
 *     WebRTC 的 AEC（echoCancellation=true，VoiceManager 已开）只处理通话链路，
 *     外放时不会被电影声音带出啸叫/回声。
 *  3. Ducking + 耳机提示：检测到外放（非耳机）时提示戴耳机；本地说话时短暂压低电影音量，
 *     进一步避免麦克风把电影声传出去。
 *
 * 语音与画面彻底解耦：语音仍走房间 WebRTC 直连，退出本页不影响房间。
 */
public class WatchActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    private static final int REQ_MIC = 21;
    private static final double SYNC_THRESHOLD = 1.2; // 秒，超过才 seek

    private VideoView video;
    private View loading;
    private TextView txtTitle, txtStatus, txtMembers, txtSync;
    private EditText edtUrl;
    private Button btnOpen, btnPlay, btnPause, btnSeekBack, btnSeekFwd, btnSync;
    private ImageButton btnMic;
    private Button btnSpeaker, btnHeadsetTip;
    private SeekBar seekMovie, seekVoice;
    private LinearLayout hostPanel, audiencePanel;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            updateProgressBar();
            if (voice != null && voice.isStarted()) {
                txtSync.setText("同步偏差 " + Math.abs(localPos() - serverPos()) + "s · 语音"
                        + (voice.isMicEnabled() ? "已开" : "闭麦"));
            }
            ui.postDelayed(this, 500);
        }
    };

    private VoiceManager voice;
    private AudioManager am;
    private VoiceManager.SpeakingListener speakingCb;
    private String myId, myPublicId, roomId, roomName;
    private boolean isHost = false, micOn = false, ducking = false;

    // 服务端权威时间轴
    private String movieUrl = "", movieTitle = "", byName = "";
    private boolean playing = false, hasWatch = false;
    private double rate = 1.0, basePosition = 0, duration = 0;
    private long baseAt = 0, version = 0;
    private long lastCtlSent = 0;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_watch);
        EdgeToEdgeHelper.apply(this);

        video = findViewById(R.id.wVideo);
        loading = findViewById(R.id.wLoading);
        txtTitle = findViewById(R.id.wTitle);
        txtStatus = findViewById(R.id.wStatus);
        txtMembers = findViewById(R.id.wMembers);
        txtSync = findViewById(R.id.wSync);
        edtUrl = findViewById(R.id.wUrl);
        btnOpen = findViewById(R.id.wOpen);
        btnPlay = findViewById(R.id.wPlay);
        btnPause = findViewById(R.id.wPause);
        btnSeekBack = findViewById(R.id.wBack);
        btnSeekFwd = findViewById(R.id.wFwd);
        btnSync = findViewById(R.id.wSyncNow);
        btnMic = findViewById(R.id.wMic);
        btnSpeaker = findViewById(R.id.wSpeaker);
        btnHeadsetTip = findViewById(R.id.wHeadset);
        seekMovie = findViewById(R.id.wMovieVol);
        seekVoice = findViewById(R.id.wVoiceVol);
        hostPanel = findViewById(R.id.wHostPanel);
        audiencePanel = findViewById(R.id.wAudiencePanel);

        myId = Net.get().myId;
        myPublicId = Net.get().myPublicId;
        if (myPublicId == null || myPublicId.isEmpty()) myPublicId = myId;
        am = (AudioManager) getSystemService(AUDIO_SERVICE);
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
            roomName = room.optString("name", "一起看");
            roomId = room.optString("id", "");
            String host = room.optString("hostPublicId", room.optString("hostId", room.optString("host")));
            isHost = myPublicId != null && myPublicId.equals(host);
        }
        txtTitle.setText(roomName == null ? "一起看电影" : roomName);
        txtMembers.setText("房间 " + (roomId == null ? "--" : roomId));

        setupVideo();
        setupClicks();
        setupVoice();

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } else startVoice();

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        send("watch_sync", null);     // 拉取当前放映状态
        ui.post(ticker);
        hintHeadset();
    }

    private void setupVideo() {
        MediaController mc = new MediaController(this);
        mc.setAnchorView(video);
        video.setMediaController(mc);
        // 不让系统控制器抢占我们的同步逻辑：只用它的进度条显示，控制走我们的按钮
        video.setOnPreparedListener(mp -> {
            loading.setVisibility(View.GONE);
            int d = mp.getDuration();
            if (d > 0) duration = d / 1000.0;
            if (playing) {
                video.seekTo((int) (serverPos() * 1000));
                video.start();
            }
            mp.setVolume(1f, 1f); // 音量由 am 的媒体流统一控制
        });
        video.setOnCompletionListener(mp -> {
            if (isHost) ctl("end", 0);
        });
        video.setOnErrorListener((mp, what, extra) -> {
            loading.setVisibility(View.GONE);
            toast("视频加载失败，请检查网址或换一个源");
            return true;
        });
    }

    private void setupClicks() {
        hostPanel.setVisibility(isHost ? View.VISIBLE : View.GONE);
        audiencePanel.setVisibility(isHost ? View.GONE : View.VISIBLE);

        btnOpen.setOnClickListener(v -> {
            String url = edtUrl.getText().toString().trim();
            if (url.isEmpty()) { toast("请粘贴电影直链（http/https 的 mp4/m3u8）"); return; }
            JSONObject o = new JSONObject();
            try { o.put("url", url); o.put("title", "房主放映"); o.put("duration", 0); }
            catch (Exception ignored) { }
            send("watch_open", o);
        });
        btnPlay.setOnClickListener(v -> ctl("play", localPos()));
        btnPause.setOnClickListener(v -> ctl("pause", localPos()));
        btnSeekBack.setOnClickListener(v -> ctl("seek", Math.max(0, localPos() - 10)));
        btnSeekFwd.setOnClickListener(v -> ctl("seek", localPos() + 10));
        btnSync.setOnClickListener(v -> send("watch_sync", null));

        btnMic.setOnClickListener(v -> toggleMic());
        btnSpeaker.setOnClickListener(v -> {
            boolean on = !voice.isSpeakerOn();
            voice.setSpeakerOn(on);
            btnSpeaker.setText(on ? "🔊" : "🎧");
            hintHeadset();
        });
        btnHeadsetTip.setOnClickListener(v -> hintHeadset());

        // 电影音量（媒体流）——与通话音量物理分离
        int maxM = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        seekMovie.setMax(maxM);
        seekMovie.setProgress(am.getStreamVolume(AudioManager.STREAM_MUSIC));
        seekMovie.setOnSeekBarChangeListener(new SimpleSeek() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean b) {
                am.setStreamVolume(AudioManager.STREAM_MUSIC, p, 0);
            }
        });
        // 语音音量（通话流）
        seekVoice.setMax(100);
        seekVoice.setProgress(voice.isStarted() ? voice.getVolume() : 70);
        seekVoice.setOnSeekBarChangeListener(new SimpleSeek() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean b) {
                if (voice.isStarted()) voice.setVolume(p);
            }
        });
    }

    private static class SimpleSeek implements SeekBar.OnSeekBarChangeListener {
        @Override public void onProgressChanged(SeekBar s, int p, boolean b) { }
        @Override public void onStartTrackingTouch(SeekBar s) { }
        @Override public void onStopTrackingTouch(SeekBar s) { }
    }

    private void setupVoice() {
        voice.setQualityListener((level, peer) -> { });
        speakingCb = (on, level, channel) -> {
            if (!"room".equals(channel)) return;
            runOnUiThread(() -> {
                btnMic.setImageResource(on
                        ? android.R.drawable.ic_btn_speak_now
                        : android.R.drawable.ic_lock_silent_mode_off);
                // Ducking：本地说话时压低电影音量，避免麦克风把电影声传给对方
                duckMovie(on);
            });
        };
        voice.setSpeakingListener(speakingCb);
        updateMicIcon();
    }

    @SuppressLint("MissingPermission")
    private void startVoice() {
        voice.start(myPublicId == null || myPublicId.isEmpty() ? "me" : myPublicId);
        voice.setSpeakerOn(true);
        updateMicIcon();
        // 拉取房间成员快照：对已在房内的人由我方发起握手（initiator）
        send("watch_peers", null);
    }

    private void toggleMic() {
        micOn = !micOn;
        voice.setMicEnabled(micOn);
        if (!micOn) duckMovie(false);
        updateMicIcon();
        toast(micOn ? "已开麦：说话时头像有光圈，对方能听到" : "已闭麦");
    }

    private void updateMicIcon() {
        if (btnMic == null) return;
        btnMic.setImageResource(micOn
                ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_lock_silent_mode_off);
    }

    /** 外放检测：未插耳机时提醒戴耳机（根治回声的最有效手段） */
    private void hintHeadset() {
        boolean wired = am.isWiredHeadsetOn();
        boolean bt = am.isBluetoothA2dpOn() || am.isBluetoothScoOn();
        boolean external = wired || bt || (voice != null && voice.isSpeakerOn());
        if (external) {
            txtStatus.setText("建议戴耳机：电影声不进麦克风，语音更清晰无回声");
            btnHeadsetTip.setText("🎧 已外放 · 点此切听筒");
        } else {
            txtStatus.setText("耳机模式：音画同步 · 语音清晰");
            btnHeadsetTip.setText("🔊 当前听筒 · 点此切外放");
        }
    }

    /** Ducking：说话时把媒体音量降到 55%，停说恢复。避免电影声从麦克风回传。 */
    private void duckMovie(boolean on) {
        if (ducking == on) return;
        ducking = on;
        try {
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            int cur = on ? Math.round(max * 0.55f) : seekMovie.getProgress();
            am.setStreamVolume(AudioManager.STREAM_MUSIC, cur, 0);
        } catch (Exception ignored) { }
    }

    private void ctl(String action, double pos) {
        long now = System.currentTimeMillis();
        if (now - lastCtlSent < 250) return; // 控制节流，防抖
        lastCtlSent = now;
        JSONObject o = new JSONObject();
        try { o.put("action", action); o.put("position", pos); o.put("rate", rate); }
        catch (Exception ignored) { }
        send("watch_ctl", o);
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

    /** 服务端权威播放位置（秒） */
    private double serverPos() {
        if (!playing) return basePosition;
        return basePosition + Math.max(0, System.currentTimeMillis() - baseAt) / 1000.0 * rate;
    }
    private double localPos() {
        try { return video.getCurrentPosition() / 1000.0; } catch (Exception e) { return serverPos(); }
    }

    private void applyState(JSONObject m, boolean fromSync) {
        boolean urlChanged = !movieUrl.equals(m.optString("url", ""));
        movieUrl = m.optString("url", "");
        movieTitle = m.optString("title", movieTitle);
        byName = m.optString("by", byName);
        hasWatch = m.optBoolean("hasWatch", true);
        boolean newPlaying = m.optBoolean("playing", false);
        rate = m.optDouble("rate", 1.0);
        basePosition = m.optDouble("position", 0);
        baseAt = m.optLong("baseAt", System.currentTimeMillis());
        duration = m.optDouble("duration", duration);
        version = m.optLong("ver", version);

        txtTitle.setText(movieTitle.isEmpty() ? "一起看电影" : movieTitle);
        // 状态文本必须用本次 newPlaying，不能用上一帧的 playing（否则永远滞后一拍）
        txtStatus.setText(movieUrl.isEmpty() ? "还没有放映，房主粘贴电影地址即可开始"
                : (newPlaying ? "▶ 放映中 · 房主 " + byName : "⏸ 已暂停"));

        if (movieUrl.isEmpty()) { video.stopPlayback(); return; }
        if (urlChanged || fromSync) {
            loading.setVisibility(View.VISIBLE);
            video.setVideoURI(Uri.parse(movieUrl));
            video.start();
        }
        // 时间对齐：偏差超过阈值才 seek，避免频繁拖动
        double sp = serverPos(), lp = localPos();
        if (Math.abs(sp - lp) > SYNC_THRESHOLD) {
            try { video.seekTo((int) (sp * 1000)); } catch (Exception ignored) { }
        }
        if (newPlaying && !video.isPlaying()) { try { video.start(); } catch (Exception ignored) { } }
        if (!newPlaying && video.isPlaying()) { try { video.pause(); } catch (Exception ignored) { } }
        playing = newPlaying;
    }

    private void updateProgressBar() {
        if (movieUrl.isEmpty()) return;
        double d = duration > 0 ? duration : 0;
        // 进度显示复用状态栏，避免额外控件：只更新同步标注
    }

    private void toast(String s) { try { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { } }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("watch_state".equals(t)) {
            runOnUiThread(() -> applyState(m, false));
        } else if ("watch_peers".equals(t)) {
            // 服务端返回房间成员 id 列表：对已在线的人由我方发起语音握手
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
            voice.onSignal(m.optString("from"), m.optJSONObject("data"),
                    m.optString("channel", "room"));
        }
    }
    @Override public void onOpen() { send("watch_sync", null); }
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
        else toast("需要麦克风权限才能和一起看的人说话");
    }

    @Override protected void onDestroy() {
        ui.removeCallbacks(ticker);
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
        if (voice != null) voice.setSpeakingListener(null);
        try { video.stopPlayback(); } catch (Exception ignored) { }
        super.onDestroy();
    }
}
