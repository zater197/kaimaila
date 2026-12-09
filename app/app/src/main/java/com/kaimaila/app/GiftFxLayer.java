package com.kaimaila.app;

import android.animation.Animator;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.graphics.Path;
import android.graphics.PathMeasure;
import android.view.Gravity;
import android.view.View;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedList;
import java.util.List;
import java.util.Queue;

/**
 * 礼物表现层增强：左侧「连击栏」+ 全屏「飘心」。
 *
 * 设计思路参考（均为宽松授权，代码为本项目重写、未直接复制）：
 *  - wy1112/RewardLayout (Apache-2.0)：槽位排队、同人同礼合并连击、停留后淡出。
 *  - jenly1314/GiftSurfaceView (MIT)：礼物图标沿线成批飘动。
 *
 * 全部动画走主线程 ValueAnimator/Handler，不引入第三方 SDK，不新开绘制线程。
 * 生命周期由宿主持有者（FxOverlay）调用 clear() 统一清理。
 */
final class GiftFxLayer {
    private final Context ctx;
    private final FrameLayout host;          // 覆盖全屏的容器
    private final LinearLayout comboColumn;  // 左侧连击栏（纵向叠 3 行）
    private static final int MAX_ROWS = 3;
    private static final long STAY_MS = 2600;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final List<ComboRow> rows = new ArrayList<>();
    private final List<ValueAnimator> floats = new ArrayList<>();
    private final Queue<Runnable> pendingFloats = new LinkedList<>();
    private static final int MAX_FLOATS = 36;

    GiftFxLayer(Context ctx, FrameLayout host) {
        this.ctx = ctx;
        this.host = host;
        comboColumn = new LinearLayout(ctx);
        comboColumn.setOrientation(LinearLayout.VERTICAL);
        comboColumn.setGravity(Gravity.CENTER_VERTICAL);
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT);
        lp.gravity = Gravity.START | Gravity.CENTER_VERTICAL;
        lp.setMargins(8 * dp, 0, 0, 0);
        host.addView(comboColumn, lp);
    }

    /** 一行连击：from 送出 name ×count */
    private static final class ComboRow {
        View view;
        TextView label;
        TextView num;
        String key;
        int count;
        long lastAt;
        boolean leaving;
        Runnable expire;
    }

    /** 收到礼物：合并同人同礼连击，否则占一个空槽；槽满挤掉最旧的一行 */
    void showCombo(String from, String to, String emoji, String name, String color, int count) {
        String key = from + "|" + emoji + "|" + name;
        long now = System.currentTimeMillis();
        for (ComboRow r : rows) {
            if (!r.leaving && r.key.equals(key)) {
                r.count += Math.max(1, count);
                r.lastAt = now;
                r.num.setText("×" + r.count);
                bump(r.num);
                return;
            }
        }
        ComboRow slot = null;
        for (ComboRow r : rows) if (!r.leaving && r.view.getParent() == null) slot = r;
        if (slot == null) {
            ComboRow oldest = null;
            for (ComboRow r : rows) if (!r.leaving && (oldest == null || r.lastAt < oldest.lastAt)) oldest = r;
            if (oldest != null) { removeRow(oldest); slot = oldest; }
        }
        if (rows.size() < MAX_ROWS && slot == null) {
            slot = new ComboRow();
            slot.view = buildRowView();
            slot.label = slot.view.findViewById(R.id.gfxLabel);
            slot.num = slot.view.findViewById(R.id.gfxNum);
            rows.add(slot);
        }
        if (slot == null) return;
        slot.key = key;
        slot.count = Math.max(1, count);
        slot.lastAt = now;
        slot.leaving = false;
        slot.label.setText(from + " → " + (to == null || to.isEmpty() ? "全场" : to)
                + "\n" + emoji + " " + name);
        slot.num.setText("×" + slot.count);
        try { slot.label.setTextColor(android.graphics.Color.parseColor(color)); } catch (Exception ignored) { }
        if (slot.view.getParent() == null) comboColumn.addView(slot.view);
        slideIn(slot.view);
        scheduleExpire(slot);
    }

    private View buildRowView() {
        View v = View.inflate(ctx, R.layout.view_gift_combo_row, null);
        return v;
    }

    private void slideIn(View v) {
        v.setTranslationX(-v.getWidth() - 200);
        v.animate().translationX(0).setDuration(420)
                .setInterpolator(new DecelerateInterpolator()).start();
    }

    private void bump(View v) {
        AnimatorSet set = new AnimatorSet();
        set.playTogether(ObjectAnimator.ofFloat(v, "scaleX", 1f, 1.5f, 1f),
                ObjectAnimator.ofFloat(v, "scaleY", 1f, 1.5f, 1f));
        set.setDuration(360).start();
    }

    private void scheduleExpire(final ComboRow r) {
        if (r.expire != null) h.removeCallbacks(r.expire);
        r.expire = () -> {
            if (r.leaving) return;
            r.leaving = true;
            r.view.animate().translationY(-40).alpha(0f).setDuration(420)
                    .withEndAction(() -> removeRow(r)).start();
        };
        h.postDelayed(r.expire, STAY_MS);
    }

    private void removeRow(ComboRow r) {
        if (r.expire != null) { h.removeCallbacks(r.expire); r.expire = null; }
        r.view.clearAnimation();
        if (r.view.getParent() != null) comboColumn.removeView(r.view);
        r.leaving = false;
        r.count = 0;
    }

    /** 礼物图标沿抛物线成批飘动（等效 GiftSurfaceView 的沿线飘动，改用 PathMeasure） */
    void showFloat(final String emoji, int count, String color) {
        if (floats.size() >= MAX_FLOATS) return;
        int n = Math.min(Math.max(1, count), 10);
        int w = host.getWidth() > 0 ? host.getWidth()
                : ctx.getResources().getDisplayMetrics().widthPixels;
        int h = host.getHeight() > 0 ? host.getHeight()
                : ctx.getResources().getDisplayMetrics().heightPixels;
        for (int idx = 0; idx < n; idx++) {
            final int i = idx;
            final TextView tv = new TextView(ctx);
            tv.setText(emoji);
            tv.setTextSize(22 + (i % 3) * 6);
            int x0 = (int) (w * (0.15f + 0.7f * ((i * 37) % 100) / 100f));
            Path p = new Path();
            p.moveTo(x0, h + 40);
            p.quadTo(x0 + ((i % 2 == 0) ? 120 : -120), h * 0.45f, x0 + ((i % 3) - 1) * 60, h * 0.18f);
            final PathMeasure pm = new PathMeasure(p, false);
            final float[] pos = new float[2];
            final float[] tan = new float[2];
            ValueAnimator va = ValueAnimator.ofFloat(0f, 1f);
            va.setDuration(2200 + (i % 4) * 260);
            va.setStartDelay(i * 70L);
            va.setInterpolator(new AccelerateDecelerateInterpolator());
            va.addUpdateListener(a -> {
                pm.getPosTan((Float) a.getAnimatedValue(), pos, tan);
                tv.setX(pos[0]);
                tv.setY(pos[1]);
                tv.setAlpha(1f - (Float) a.getAnimatedValue() * 0.35f);
                tv.setRotation((Float) a.getAnimatedValue() * ((i % 2 == 0) ? 30 : -30));
            });
            final ValueAnimator anim = va;
            va.addListener(new Animator.AnimatorListener() {
                @Override public void onAnimationStart(Animator a) {
                    if (tv.getParent() == null) host.addView(tv);
                }
                @Override public void onAnimationEnd(Animator a) {
                    if (tv.getParent() != null) host.removeView(tv);
                    floats.remove(anim);
                }
                @Override public void onAnimationCancel(Animator a) { onAnimationEnd(a); }
                @Override public void onAnimationRepeat(Animator a) { }
            });
            floats.add(va);
            va.start();
        }
    }

    /** 清空全部动画与槽位，页面销毁时调用 */
    void clear() {
        h.removeCallbacksAndMessages(null);
        for (ValueAnimator va : new ArrayList<>(floats)) va.cancel();
        floats.clear();
        pendingFloats.clear();
        for (ComboRow r : rows) removeRow(r);
        rows.clear();
        comboColumn.removeAllViews();
    }
}
