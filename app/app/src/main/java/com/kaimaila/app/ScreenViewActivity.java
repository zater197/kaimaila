package com.kaimaila.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

/**
 * 屏幕共享页：一个页面同时承担两种角色
 *  - role=share：申请系统截屏授权 → 启动前台采集服务 → 显示"正在共享"控制条
 *  - role=watch：订阅房间共享 → 接收二进制 JPEG 帧 → 实时显示对方画面
 *
 * 语音复用房间 VoiceManager：看画面的同时能和对方说话（覆盖页接管 signal）。
 * 所有操作触屏完成，不弹文字列表。
 */
public class ScreenViewActivity extends AppCompatActivity
        implements Net.Listener, Net.BinaryListener, Net.SessionListener {

    private static final int REQ_CAPTURE = 61;
    private static final int REQ_MIC = 62;

    private ImageView screenImage;
    private TextView txtTitle, txtStatus, txtSharer, txtFps;
    private ImageButton btnMic;
    private View btnStopShare, btnBack;
    private LinearLayout sharePanel, watchPanel;

    private VoiceManager voice;
    private VoiceManager.SpeakingListener speakingCb;
    private String myId, myPublicId, sharer = "", sharerName = "", roomJson;
    private boolean isShareRole = false, sharing = false, micOn = false, watchSent = false;
    private long frameCount = 0, fpsWindowStart = 0;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_screen_view);
        EdgeToEdgeHelper.apply(this);

        screenImage = findViewById(R.id.svImage);
        txtTitle = findViewById(R.id.svTitle);
        txtStatus = findViewById(R.id.svStatus);
        txtSharer = findViewById(R.id.svSharer);
        txtFps = findViewById(R.id.svFps);
        btnMic = findViewById(R.id.svMic);
        btnStopShare = findViewById(R.id.svStopShare);
        btnBack = findViewById(R.id.svBack);
        sharePanel = findViewById(R.id.svSharePanel);
        watchPanel = findViewById(R.id.svWatchPanel);

        roomJson = getIntent().getStringExtra("room");
        isShareRole = "share".equals(getIntent().getStringExtra("role"));
        myId = Net.get().myId;
        myPublicId = Net.get().myPublicId;
        if (myPublicId == null || myPublicId.isEmpty()) myPublicId = myId;

        voice = VoiceManager.get(this);
        micOn = voice.isMicEnabled();

        // 先注册监听再发订阅，否则服务端瞬间回包会被错过，页面永久停在"等待画面"
        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        Net.get().addBinaryListener(this);
        if (isShareRole) {
            txtTitle.setText("📤 共享我的屏幕");
            sharePanel.setVisibility(View.VISIBLE);
            watchPanel.setVisibility(View.GONE);
            btnStopShare.setOnClickListener(v -> doStopShare());
        } else {
            txtTitle.setText("👀 正在看对方的屏幕");
            sharePanel.setVisibility(View.GONE);
            watchPanel.setVisibility(View.VISIBLE);
            txtStatus.setText("等待对方画面…");
            // 未连通时不能标记已订阅，否则 onOpen 不会补发，页面永久卡住
            if (Net.get().isOpen()) {
                Net.get().send(wrapWatch());
                watchSent = true;
            }
        }
        // 共享者直接返回会留下前台截屏服务在后台继续跑，必须先停流再退出
        btnBack.setOnClickListener(v -> {
            if (sharing) doStopShare(); else finish();
        });
        btnMic.setOnClickListener(v -> toggleMic());
        setupVoice();
        requestMicIfNeeded();
    }

    private JSONObject wrapWatch() {
        JSONObject o = new JSONObject();
        try { o.put("t", "screen_watch"); } catch (Exception ignored) { }
        return o;
    }

    private void doStopShare() {
        Intent it = new Intent(this, ScreenShareService.class);
        it.putExtra("action", ScreenShareService.ACTION_STOP);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(it);
        else startService(it);
        sharing = false;
        toast("已停止共享");
        finish();
    }

    /** 共享角色：点击后拉起系统截屏授权，授权结果在 onActivityResult 处理 */
    public void requestCapture(View v) {
        MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm == null) { toast("此设备不支持屏幕共享"); return; }
        Intent intent = mpm.createScreenCaptureIntent();
        try { startActivityForResult(intent, REQ_CAPTURE); }
        catch (Exception e) { toast("无法发起截屏授权: " + e.getMessage()); }
    }

    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_CAPTURE) {
            if (res != RESULT_OK || data == null) {
                toast("你取消了截屏授权，未开始共享");
                return;
            }
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            MediaProjection mp = mpm.getMediaProjection(res, data);
            ScreenShareService.setPendingProjection(mp);
            Intent it = new Intent(this, ScreenShareService.class);
            it.putExtra("action", ScreenShareService.ACTION_START);
            it.putExtra(ScreenShareService.EXTRA_RESULT_CODE, res);
            it.putExtra(ScreenShareService.EXTRA_DATA, data);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(it);
            else startService(it);
            sharing = true;
            txtStatus.setText("正在共享 · 切到王者荣耀后仍会持续");
            toast("共享已开始，现在可以切到游戏了");
        }
    }

    private void setupVoice() {
        voice.setQualityListener((level, peer) -> { });
        speakingCb = (on, level, channel) -> {
            if (!"room".equals(channel)) return;
            runOnUiThread(() -> btnMic.setImageResource(on
                    ? android.R.drawable.ic_btn_speak_now
                    : android.R.drawable.ic_lock_silent_mode_off));
        };
        voice.setSpeakingListener(speakingCb);
        updateMicIcon();
    }

    private void updateMicIcon() {
        btnMic.setImageResource(micOn
                ? android.R.drawable.ic_btn_speak_now
                : android.R.drawable.ic_lock_silent_mode_off);
    }

    private void toggleMic() {
        micOn = !micOn;
        voice.setMicEnabled(micOn);
        updateMicIcon();
        toast(micOn ? "已开麦" : "已闭麦");
    }

    private void requestMicIfNeeded() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } else startVoice();
    }

    @SuppressLint("MissingPermission")
    private void startVoice() {
        voice.start(myPublicId == null || myPublicId.isEmpty() ? "me" : myPublicId);
        voice.setSpeakerOn(true);
        updateMicIcon();
        // 拉取房间成员发起语音握手（覆盖页接管）
        JSONObject o = new JSONObject();
        try { o.put("t", "screen_sync"); } catch (Exception ignored) { }
        Net.get().send(o);
    }

    @Override public void onRequestPermissionsResult(int req, @NonNull String[] perms, @NonNull int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req == REQ_MIC && res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) startVoice();
    }

    @Override public void onMessage(JSONObject m) {
        String t = m.optString("t");
        if ("err".equals(t) && !isShareRole) {
            final String msg = m.optString("msg", "订阅失败");
            // 订阅失败必须清标记，否则后续 onOpen 不会重试，永远收不到帧
            watchSent = false;
            runOnUiThread(() -> txtStatus.setText("订阅失败：" + msg));
            return;
        }
        if ("screen_state".equals(t)) {
            boolean on = m.optBoolean("on");
            // 收到"有人在共享"但自己没订阅成功时补发一次，避免黑屏显示"同步中"
            if (on && !isShareRole && !watchSent && Net.get().isOpen()) {
                Net.get().send(wrapWatch());
                watchSent = true;
            }
            final String sName = m.optString("sharerName", "");
            runOnUiThread(() -> {
                if (!isShareRole) {
                    if (on) {
                        sharer = m.optString("sharer", "");
                        sharerName = sName;
                        txtSharer.setText("共享者：" + (sName.isEmpty() ? sharer : sName));
                        txtStatus.setText("画面实时同步中");
                    } else {
                        txtStatus.setText("对方已停止共享");
                        sharer = "";
                    }
                }
            });
        } else if ("room_member_joined".equals(t)) {
            if (voice.isStarted()) voice.peerJoined(m.optString("publicId", m.optString("id")), true, "room");
        } else if ("room_member_left".equals(t)) {
            voice.peerLeft(m.optString("publicId", m.optString("id")), "room");
        } else if ("signal".equals(t)) {
            voice.onSignal(m.optString("from"), m.optJSONObject("data"), m.optString("channel", "room"));
        }
    }

    @Override public void onBinary(byte[] data) {
        if (isShareRole) return; // 共享者不看自己
        if (data == null || data.length < 3 || data[0] != 0x01) return;
        try {
            byte[] jpeg = new byte[data.length - 1];
            System.arraycopy(data, 1, jpeg, 0, jpeg.length);
            Bitmap bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
            if (bmp == null) return;
            final Bitmap b = bmp;
            runOnUiThread(() -> {
                screenImage.setImageBitmap(b);
                frameCount++;
                long now = System.currentTimeMillis();
                if (fpsWindowStart == 0) fpsWindowStart = now;
                if (now - fpsWindowStart >= 1000) {
                    txtFps.setText("实时 · " + frameCount + " 帧/秒");
                    frameCount = 0; fpsWindowStart = now;
                }
            });
        } catch (Exception ignored) { }
    }

    @Override public void onOpen() {
        // 断线重连后服务端订阅状态全丢，必须重新订阅，否则一直"等待画面"
        if (!isShareRole && !watchSent) {
            Net.get().send(wrapWatch());
            watchSent = true;
            runOnUiThread(() -> txtStatus.setText("已重连，正在重新订阅画面…"));
        }
        if (voice != null && voice.isStarted()) {
            try { Net.get().send(new JSONObject("{\"t\":\"screen_sync\"}")); } catch (Exception ignored) { }
        }
    }
    @Override public void onClosed(String reason) { watchSent = false; }
    @Override public void onSessionEnded(String reason) {
        if (isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，共享房间会话已结束");
        finish();
    }
    @Override public void onError(String reason) {
        runOnUiThread(() -> txtStatus.setText("连接异常：" + reason));
    }

    private void toast(String s) { try { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); } catch (Exception ignored) { } }

    @Override protected void onDestroy() {
        if (!isShareRole) {
            try { Net.get().send(new JSONObject("{\"t\":\"screen_unwatch\"}")); } catch (Exception ignored) { }
        }
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
        Net.get().removeBinaryListener(this);
        if (voice != null) voice.setSpeakingListener(null);
        super.onDestroy();
    }
}
