package com.kaimaila.app;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.util.AttributeSet;
import android.view.View;

import java.util.Random;

/**
 * 礼物绽放粒子特效（借鉴腾讯云 VAP 开源版「礼物素材绽放」的视觉思路，纯 Canvas 重写）。
 * 礼物到达时从中心向外喷射彩色粒子（星芒/圆点）+ 冲击波圆环，约 1.2s 后自动结束。
 * 不依赖第三方 SDK，主线程 ValueAnimator 驱动，结束后自动从父容器移除。
 */
public class GiftBurstView extends View {
    private static final class Particle {
        float x, y, vx, vy, size, rot, vrot;
        int color;
        boolean star;
        boolean heart;
    }
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Random rnd = new Random();
    private final Particle[] particles;
    private float progress = 0f;
    private ValueAnimator anim;
    private int ringColor = 0xFFFFC107;

    public GiftBurstView(Context c) { this(c, null); }
    public GiftBurstView(Context c, AttributeSet a) {
        super(c, a);
        particles = new Particle[28];
        for (int i = 0; i < particles.length; i++) {
            Particle p = new Particle();
            double ang = Math.PI * 2 * i / particles.length + rnd.nextDouble() * 0.3;
            float speed = 260 + rnd.nextFloat() * 340;
            p.vx = (float) Math.cos(ang) * speed;
            p.vy = (float) Math.sin(ang) * speed - 120;  // 略向上抛
            p.size = 6 + rnd.nextFloat() * 10;
            p.rot = rnd.nextFloat() * 360;
            p.vrot = (rnd.nextFloat() - 0.5f) * 720;
            p.star = i % 3 == 0;
            particles[i] = p;
        }
    }

    /** 兼容旧调用：默认星芒样式。 */
    public void burst(String color) { burst(color, "spark"); }

    /** 触发一次绽放；主题样式由服务端礼物目录下发。 */
    public void burst(String color, String style) {
        try { ringColor = android.graphics.Color.parseColor(color); } catch (Exception ignored) { }
        float cx = getWidth() / 2f, cy = getHeight() * 0.42f;
        String s = style == null ? "spark" : style;
        for (int i = 0; i < particles.length; i++) {
            Particle p = particles[i];
            p.x = cx; p.y = cy;
            p.heart = "heart".equals(s) && i % 2 == 0;
            p.star = !p.heart && ("star".equals(s) || "galaxy".equals(s)
                    || "hero".equals(s) || i % 3 == 0);
            if ("rocket".equals(s)) p.vy -= 180;
        }
        if (anim != null) anim.cancel();
        anim = ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(1200);
        anim.addUpdateListener(a -> {
            progress = (Float) a.getAnimatedValue();
            invalidate();
        });
        anim.addListener(new android.animation.Animator.AnimatorListener() {
            @Override public void onAnimationStart(android.animation.Animator a) { }
            @Override public void onAnimationEnd(android.animation.Animator a) { detach(); }
            @Override public void onAnimationCancel(android.animation.Animator a) { detach(); }
            @Override public void onAnimationRepeat(android.animation.Animator a) { }
        });
        anim.start();
    }

    private void detach() {
        android.view.ViewGroup par = getParent() instanceof android.view.ViewGroup
                ? (android.view.ViewGroup) getParent() : null;
        if (par != null) par.removeView(this);
    }

    @Override protected void onDraw(Canvas c) {
        super.onDraw(c);
        float cx = getWidth() / 2f, cy = getHeight() * 0.42f;
        float t = progress * 1.2f;

        // 冲击波圆环：快速扩散并淡出
        float ringR = 20 + progress * Math.max(getWidth(), getHeight()) * 0.42f;
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(6 * (1 - progress) + 1);
        paint.setColor(withAlpha(ringColor, (int) (200 * (1 - progress))));
        c.drawCircle(cx, cy, ringR, paint);

        // 彩色粒子：抛物线飞散 + 旋转 + 淡出
        paint.setStyle(Paint.Style.FILL);
        for (Particle p : particles) {
            float x = cx + p.vx * t;
            float y = cy + p.vy * t + 420 * t * t;   // 重力
            int alpha = (int) (255 * (1 - progress));
            paint.setColor(withAlpha(p.star ? 0xFFFFD54F : ringColor, alpha));
            c.save();
            c.translate(x, y);
            c.rotate(p.rot + p.vrot * t);
            if (p.heart) drawHeart(c, p.size * (1 - progress * 0.4f));
            else if (p.star) drawStar(c, p.size * (1 - progress * 0.4f));
            else c.drawCircle(0, 0, p.size * 0.6f * (1 - progress * 0.4f), paint);
            c.restore();
        }
    }

    private void drawStar(Canvas c, float r) {
        float[] pts = new float[10];
        for (int i = 0; i < 10; i++) {
            double a = Math.PI / 2 + i * Math.PI / 5;
            float rr = (i % 2 == 0) ? r : r * 0.45f;
            pts[i * 2] = (float) Math.cos(a) * rr;
            pts[i * 2 + 1] = (float) Math.sin(a) * rr;
        }
        android.graphics.Path path = new android.graphics.Path();
        path.moveTo(pts[0], pts[1]);
        for (int i = 1; i < 10; i++) path.lineTo(pts[i * 2], pts[i * 2 + 1]);
        path.close();
        c.drawPath(path, paint);
    }

    private void drawHeart(Canvas c, float r) {
        android.graphics.Path path = new android.graphics.Path();
        path.moveTo(0, r * 0.95f);
        path.cubicTo(-r * 1.35f, r * 0.05f, -r * 0.9f, -r * 0.95f, 0, -r * 0.35f);
        path.cubicTo(r * 0.9f, -r * 0.95f, r * 1.35f, r * 0.05f, 0, r * 0.95f);
        path.close();
        c.drawPath(path, paint);
    }

    private static int withAlpha(int color, int alpha) {
        return (alpha & 0xFF) << 24 | (color & 0xFFFFFF);
    }
}
