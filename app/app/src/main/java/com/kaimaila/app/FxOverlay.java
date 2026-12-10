package com.kaimaila.app;

import android.app.Activity;
import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.animation.AlphaAnimation;
import android.view.animation.Animation;
import android.view.animation.TranslateAnimation;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.LinkedList;
import java.util.Queue;
import java.util.HashMap;
import java.util.Map;

/**
 * 通用"钱被看见"表现层：全屏礼物特效 + 顶部全服飘屏 + 进场特效。
 * 挂到 DecorView 根 FrameLayout（最顶层），与业务页面解耦，
 * Room / Werewolf / Main 均可复用。所有全屏特效入队串行播放，点屏幕可跳过。
 */
public final class FxOverlay {
    private final Activity act;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final Queue<String[]> fxQueue = new LinkedList<>();
    private static final int MAX_FX_QUEUE = 6;
    private boolean playing = false;
    private volatile boolean fxPending = false; // 已 post nextFx 但尚未执行，防止重复 post
    private int seq = 0;
    // 飘屏队列：密集大额礼物时排队播放，避免旧定时器提前隐藏新飘屏
    private final Queue<String> barrageQueue = new LinkedList<>();
    private final Map<String, Runnable> barrageClicks = new HashMap<>();
    private boolean barragePlaying = false;
    private int barrageSeq = 0;
    private String lastBarrage = "";

    private View fxRoot;
    private TextView fxIcon, fxTitle, fxSub;
    private FrameLayout barrageRoot;
    private TextView barrageText;
    private GiftFxLayer giftFx;   // 礼物连击栏 + 飘心（参考 RewardLayout/GiftSurfaceView 重写）

    public FxOverlay(Activity act) { this.act = act; }

    private void ensure() {
        if (fxRoot != null) return;
        // ---- 全屏特效层 ----
        fxRoot = new FrameLayout(act);
        fxRoot.setBackgroundColor(0xD9000000);
        fxRoot.setClickable(true);
        LinearLayout box = new LinearLayout(act);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));

        fxIcon = new TextView(act);
        fxIcon.setTextSize(96);
        fxIcon.setGravity(Gravity.CENTER);
        box.addView(fxIcon);

        fxTitle = new TextView(act);
        fxTitle.setTextSize(30);
        fxTitle.setTextColor(Color.WHITE);
        fxTitle.setGravity(Gravity.CENTER);
        fxTitle.setPadding(24, 18, 24, 18);
        box.addView(fxTitle);

        fxSub = new TextView(act);
        fxSub.setTextSize(15);
        fxSub.setTextColor(0xFFFFD97A);
        fxSub.setGravity(Gravity.CENTER);
        fxSub.setPadding(0, 12, 0, 0);
        box.addView(fxSub);

        ((FrameLayout) fxRoot).addView(box, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER));
        // 挂到 DecorView 根 FrameLayout（比 addContentView 更顶层），确保盖过业务布局
        android.view.ViewGroup decor = (android.view.ViewGroup) act.getWindow().getDecorView();
        // 用 DecorView 实测像素尺寸，避免 match_parent 在 addView 当帧尚未 layout（w=h=0）
        int dw = decor.getWidth() > 0 ? decor.getWidth() : act.getResources().getDisplayMetrics().widthPixels;
        int dh = decor.getHeight() > 0 ? decor.getHeight() : act.getResources().getDisplayMetrics().heightPixels;
        decor.addView(fxRoot, new FrameLayout.LayoutParams(dw, dh));
        fxRoot.setVisibility(View.INVISIBLE); // INVISIBLE 仍参与 layout，保证宽高有效
        fxRoot.setOnClickListener(v -> {
            seq++; playing = false;
            fxRoot.clearAnimation();
            fxRoot.setClickable(false);
            fxRoot.setVisibility(View.INVISIBLE);
            nextFx();
        });
        fxRoot.setClickable(false);

        // ---- 全服飘屏条（顶部，横向滚动） ----
        barrageRoot = new FrameLayout(act);
        barrageText = new TextView(act);
        barrageText.setTextColor(Color.WHITE);
        barrageText.setTextSize(15);
        barrageText.setGravity(Gravity.CENTER_VERTICAL);
        barrageText.setPadding(20, 8, 20, 8);
        barrageRoot.setBackgroundColor(0xE6222A44);
        barrageRoot.addView(barrageText, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER_VERTICAL));
        decor.addView(barrageRoot, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        barrageRoot.setVisibility(View.GONE);
        barrageRoot.setOnClickListener(v -> {
            Runnable click = barrageClicks.remove(lastBarrage);
            if (click != null) click.run();
            barrageSeq++;
            barragePlaying = false;
            barrageRoot.setVisibility(View.GONE);
            barrageRoot.clearAnimation();
            nextBarrage();
        });

        // ---- 礼物连击栏 + 飘心层（挂在同一 DecorView 顶层，不拦截触摸） ----
        FrameLayout giftLayer = new FrameLayout(act);
        giftLayer.setLayoutParams(new FrameLayout.LayoutParams(dw, dh));
        giftLayer.setClickable(false);
        decor.addView(giftLayer);
        giftFx = new GiftFxLayer(act, giftLayer);
    }

    /**
     * 礼物完整表现：居中大字 + 左侧连击栏 + 图标飘心。
     * 由房间/狼人杀页的 onGiftReceived 调用，传入服务端权威广播。
     */
    public void showGiftDetail(org.json.JSONObject b, String sub) {
        if (act == null || act.isFinishing() || b == null) return;
        h.post(() -> {
            ensure();
            String emoji = b.optString("emoji", "🎁");
            String name = b.optString("name", "礼物");
            String color = b.optString("color", "#FFC107");
            String effect = b.optString("effect", "float");
            String fxStyle = b.optString("fxStyle", "spark");
            String from = b.optString("fromName", "玩家");
            String to = b.optString("toName", "");
            int count = Math.max(1, b.optInt("count", 1));
            if (giftFx != null) {
                giftFx.showCombo(from, to, emoji, name, color, count); // 连击栏
                giftFx.showFloat(emoji, Math.min(count, "float".equals(effect) ? 4 : 8), color);
            }
            // 礼物分层：普通礼物不遮挡游戏画面；横幅礼物走顶部飘屏；
            // 只有服务端标记 fullscreen 的礼物才打开全屏层。
            if ("float".equals(effect)) return;
            if ("banner".equals(effect)) {
                showBarrage("🎁 " + sub);
                return;
            }
            showGift(emoji, name, sub, color, effect, fxStyle);
            // 礼物绽放粒子（借鉴 VAP 视觉思路，纯 Canvas）：大额礼物更华丽
            if (fxRoot != null) {
                GiftBurstView burst = new GiftBurstView(act);
                burst.setLayoutParams(new android.widget.FrameLayout.LayoutParams(
                        android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                        android.widget.FrameLayout.LayoutParams.MATCH_PARENT));
                ((android.view.ViewGroup) fxRoot).addView(burst);
                burst.post(() -> burst.burst(color, fxStyle));
            }
        });
    }

    /** 全屏礼物特效：emoji + 礼物名 + 送出者→接收者，按 color 着色 */
    public void showGift(String emoji, String title, String subtitle, String color) {
        showGift(emoji, title, subtitle, color, "fullscreen", "spark");
    }

    private void showGift(String emoji, String title, String subtitle, String color,
                          String effect, String fxStyle) {
        if (act == null || act.isFinishing()) return;
        h.post(() -> {
            ensure();
            String[] item = {emoji == null ? "🎁" : emoji,
                    title == null ? "礼物" : title,
                    subtitle == null ? "" : subtitle,
                    color == null ? "#FFC107" : color,
                    effect == null ? "fullscreen" : effect,
                    fxStyle == null ? "spark" : fxStyle};
            synchronized (fxQueue) {
                for (String[] q : fxQueue) if (q[1].equals(item[1]) && q[2].equals(item[2])) return;
                if (fxQueue.size() >= MAX_FX_QUEUE) fxQueue.poll();
                fxQueue.add(item);
            }
            if (!playing && !fxPending) {
                fxPending = true;
                // 等 fxRoot 完成首次 layout 再显示，否则 addView 当帧宽高为 0，特效不可见
                fxRoot.post(() -> { fxPending = false; nextFx(); });
            }
        });
    }

    /** 进场特效：贵族/高等级玩家进房时全屏展示 */
    public void showEnter(String name, boolean noble) {
        showGift(noble ? "👑" : "👋", name + " 进场",
                noble ? "贵族驾到 · 全场欢迎" : "欢迎来到房间",
                noble ? "#FFC978" : "#38BDF8");
    }

    /** 全服飘屏：入队串行播放，从右向左滚动一次；短窗口内相同文案去重 */
    public void showBarrage(String text) {
        showBarrage(text, null);
    }

    /** 带点击动作的飘屏：例如大额礼物点击进入发生房间。 */
    public void showBarrage(String text, Runnable click) {
        if (act == null || act.isFinishing() || text == null || text.isEmpty()) return;
        h.post(() -> {
            ensure();
            if (click != null) barrageClicks.put(text, click);
            synchronized (barrageQueue) {
                if (text.equals(lastBarrage) && barragePlaying) return; // 同内容正在播，不重复
                if (barrageQueue.size() >= 6) return;                    // 高峰期限长，避免堆积
                barrageQueue.add(text);
            }
            if (!barragePlaying) barrageRoot.post(this::nextBarrage);
        });
    }

    private void nextBarrage() {
        String text;
        synchronized (barrageQueue) { text = barrageQueue.poll(); }
        if (text == null || act.isFinishing()) {
            barragePlaying = false;
            if (barrageRoot != null) barrageRoot.setVisibility(View.GONE);
            return;
        }
        barragePlaying = true;
        lastBarrage = text;
        final int mySeq = ++barrageSeq;
        barrageText.setText(text);
        barrageRoot.setVisibility(View.VISIBLE);
        barrageRoot.clearAnimation();
        Animation slide = new TranslateAnimation(
                Animation.RELATIVE_TO_PARENT, 1.1f,
                Animation.RELATIVE_TO_PARENT, -1.1f,
                0, 0, 0, 0);
        slide.setDuration(4500);
        slide.setFillAfter(true);
        barrageRoot.startAnimation(slide);
        h.postDelayed(() -> {
            if (mySeq != barrageSeq) return; // 已被新一条接管，不误隐藏
            barrageRoot.setVisibility(View.GONE);
            barrageRoot.clearAnimation();
            barrageClicks.remove(lastBarrage);
            nextBarrage();
        }, 4600);
    }

    private void nextFx() {
        String[] item;
        synchronized (fxQueue) { item = fxQueue.poll(); }
        if (item == null || act.isFinishing()) {
            playing = false;
            if (fxRoot != null) {
                fxRoot.clearAnimation();
                fxRoot.setClickable(false);
                fxRoot.setVisibility(View.INVISIBLE);
            }
            return;
        }
        playing = true;
        final int mySeq = ++seq;
        fxIcon.setText(item[0]);
        fxTitle.setText(item[1]);
        try { fxTitle.setBackgroundColor(Color.parseColor(item[3])); }
        catch (Exception e) { fxTitle.setBackgroundColor(0xFFB8860B); }
        fxSub.setText(item[2]);
        fxRoot.clearAnimation();
        fxRoot.setClickable(true);
        fxRoot.setVisibility(View.VISIBLE);
        fxRoot.bringToFront();

        AlphaAnimation show = new AlphaAnimation(0f, 1f);
        show.setDuration(220);
        fxRoot.startAnimation(show);
        h.postDelayed(() -> {
            if (mySeq != seq) return;
            AlphaAnimation fade = new AlphaAnimation(1f, 0f);
            fade.setDuration(420);
            fade.setFillAfter(true);
            fxRoot.startAnimation(fade);
            h.postDelayed(() -> {
                if (mySeq != seq) return;
                fxRoot.clearAnimation();
                fxRoot.setClickable(false);
                fxRoot.setVisibility(View.INVISIBLE);
                nextFx();
            }, 430);
        }, 2200);
    }

    /** 页面销毁时清空队列，避免回调投递到已结束的 Activity */
    public void destroy() {
        seq++;
        barrageSeq++;
        playing = false;
        barragePlaying = false;
        synchronized (fxQueue) { fxQueue.clear(); }
        synchronized (barrageQueue) { barrageQueue.clear(); }
        h.removeCallbacksAndMessages(null);
        if (giftFx != null) { giftFx.clear(); giftFx = null; }
    }
}
