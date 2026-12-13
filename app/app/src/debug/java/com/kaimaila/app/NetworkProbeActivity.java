package com.kaimaila.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import java.util.List;

/** Debug-only screen for observing client -> server -> peer delivery stages. */
public final class NetworkProbeActivity extends AppCompatActivity {
    private static final int BG = Color.rgb(14, 16, 34);
    private static final int CARD = Color.rgb(27, 30, 54);
    private static final int CYAN = Color.rgb(0, 220, 235);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView status, rtcStatus, events;
    private ScrollView scroll;
    private Runnable refresh;
    private String lastRendered = "";

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        getWindow().getDecorView().setSystemUiVisibility(0);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(18), dp(12), dp(18), dp(10));
        root.setBackgroundColor(BG);
        setContentView(root);

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = text("‹", 34, Color.WHITE, false);
        back.setGravity(Gravity.CENTER);
        header.addView(back, new LinearLayout.LayoutParams(dp(44), dp(48)));
        back.setOnClickListener(v -> finish());
        TextView title = text("网络联调探针", 21, Color.WHITE, true);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        root.addView(header);

        LinearLayout statusCard = card();
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setPadding(dp(14), dp(12), dp(14), dp(12));
        status = text(NetworkProbe.status(), 15, CYAN, true);
        statusCard.addView(status);
        TextView note = text("只记录脱敏状态与传输指标；不录音、不记录聊天正文、账号或令牌。", 12, 0xffaeb4cf, false);
        note.setPadding(0, dp(6), 0, 0);
        statusCard.addView(note);
        rtcStatus = text("RTC 语音链路 · 等待探针开启", 12, 0xffd8d9ef, false);
        rtcStatus.setMaxLines(3);
        rtcStatus.setEllipsize(TextUtils.TruncateAt.END);
        rtcStatus.setPadding(0, dp(8), 0, 0);
        statusCard.addView(rtcStatus);
        root.addView(statusCard, margin(0, 8, 0, 10));

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        Button toggle = button("开启 / 关闭", CYAN);
        Button ping = button("往返检测", 0xff9c72ff);
        Button clear = button("清空", 0xff454a68);
        Button copy = button("复制", 0xff454a68);
        controls.addView(toggle, new LinearLayout.LayoutParams(0, dp(44), 1));
        controls.addView(ping, spacedButton());
        controls.addView(clear, spacedButton());
        controls.addView(copy, spacedButton());
        root.addView(controls, margin(0, 0, 0, 10));
        toggle.setOnClickListener(v -> {
            if (NetworkProbe.isActive()) NetworkProbe.stop(); else NetworkProbe.start();
            update();
        });
        ping.setOnClickListener(v -> NetworkProbe.ping());
        clear.setOnClickListener(v -> { NetworkProbe.clear(); lastRendered = ""; update(); });
        copy.setOnClickListener(v -> copySnapshot());

        LinearLayout legend = card();
        legend.setOrientation(LinearLayout.VERTICAL);
        legend.setPadding(dp(12), dp(10), dp(12), dp(10));
        legend.addView(text("读取顺序", 13, Color.WHITE, true));
        legend.addView(text("本机入队 → 服务端解析 → 业务处理 → 对端页面分发", 12, 0xffb8bfd9, false));
        legend.addView(text("对端分发只统计同样开启探针的调试客户端。", 11, 0xff8f96b2, false));
        root.addView(legend, margin(0, 0, 0, 10));

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout eventCard = card();
        eventCard.setOrientation(LinearLayout.VERTICAL);
        eventCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        eventCard.addView(text("最近事件 · 最多 240 条", 13, Color.WHITE, true));
        events = text("尚无记录", 12, 0xffc8cee2, false);
        events.setTypeface(Typeface.MONOSPACE);
        events.setPadding(0, dp(8), 0, 0);
        events.setTextIsSelectable(true);
        eventCard.addView(events);
        scroll.addView(eventCard);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        update();
    }

    @Override protected void onResume() {
        super.onResume();
        refresh = new Runnable() {
            @Override public void run() { update(); handler.postDelayed(this, 500); }
        };
        handler.post(refresh);
    }

    @Override protected void onPause() {
        if (refresh != null) handler.removeCallbacks(refresh);
        super.onPause();
    }

    private void update() {
        if (status == null || events == null) return;
        status.setText(NetworkProbe.status());
        List<String> snapshot = NetworkProbe.snapshot();
        StringBuilder out = new StringBuilder();
        for (String line : snapshot) out.append(line).append('\n');
        List<String> rtc = VoiceProbe.snapshot();
        StringBuilder rtcOut = new StringBuilder();
        for (String line : rtc) rtcOut.append(line).append('\n');
        if (rtcStatus != null) rtcStatus.setText(VoiceProbe.summary());
        out.append('\n').append(rtcOut);
        String rendered = out.length() == 0 ? "尚无记录" : out.toString();
        if (!rendered.equals(lastRendered)) {
            lastRendered = rendered;
            events.setText(rendered);
            if (scroll != null) scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
        }
    }

    private void copySnapshot() {
        StringBuilder out = new StringBuilder(NetworkProbe.status()).append('\n');
        for (String line : NetworkProbe.snapshot()) out.append(line).append('\n');
        for (String line : VoiceProbe.snapshot()) out.append(line).append('\n');
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText("开麦啦联调记录", out));
        Toast.makeText(this, "已复制脱敏诊断记录", Toast.LENGTH_SHORT).show();
    }

    private LinearLayout card() {
        LinearLayout view = new LinearLayout(this);
        view.setBackground(round(CARD, 0xff343956, 1, 16));
        return view;
    }

    private Button button(String label, int accent) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextColor(Color.WHITE);
        b.setTextSize(11);
        b.setAllCaps(false);
        b.setMinWidth(0);
        b.setPadding(dp(3), 0, dp(3), 0);
        b.setBackground(round(accent == CYAN ? 0xff155665 : CARD, accent, 1, 12));
        return b;
    }

    private TextView text(String value, int size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return t;
    }

    private GradientDrawable round(int color, int stroke, int width, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        d.setStroke(dp(width), stroke);
        return d;
    }

    private LinearLayout.LayoutParams spacedButton() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(44), 1);
        p.leftMargin = dp(5);
        return p;
    }

    private LinearLayout.LayoutParams margin(int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.setMargins(dp(left), dp(top), dp(right), dp(bottom));
        return p;
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
