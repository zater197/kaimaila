package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.util.AttributeSet;
import android.view.View;

/**
 * 狼人杀房间背景：严格复刻墨刀设计稿 werewolf.html。
 *  - .app-bg：178deg 四段渐变 + 三个径向光斑 + 暗角
 *  - .fog：右上紫色雾光（52%x30% at 78% 4%）
 *  - .stars：8 颗固定星点
 *  - .moon：右上 92px 小月亮，内部径向渐变 + 紫色光晕，整体 62% 不透明
 * 纯 Canvas 绘制，无图片资源，任何分辨率自适应。刻意不加狼影/枯枝：设计稿是克制的。
 */
public class WerewolfBgView extends View {
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    // 设计稿 .stars 位置与直径（px → 按 390 宽等比）
    private static final float[][] STARS = {
            {0.18f, 0.26f, 1.2f, 0.8f}, {0.32f, 0.12f, 1.0f, 0.55f}, {0.62f, 0.20f, 1.4f, 0.75f},
            {0.84f, 0.46f, 1.0f, 0.5f}, {0.09f, 0.62f, 1.0f, 0.55f}, {0.46f, 0.74f, 1.0f, 0.45f},
            {0.72f, 0.86f, 1.4f, 0.6f}, {0.92f, 0.14f, 1.0f, 0.5f},
    };

    public WerewolfBgView(Context c) { super(c); }
    public WerewolfBgView(Context c, AttributeSet a) { super(c, a); }

    @Override
    protected void onDraw(Canvas c) {
        super.onDraw(c);
        int w = getWidth(), h = getHeight();
        if (w == 0 || h == 0) return;

        // 1) .app-bg 线性渐变 178deg
        p.setStyle(Paint.Style.FILL);
        p.setShader(new LinearGradient(0, 0, w * 0.03f, h,
                new int[]{0xFF1B1546, 0xFF161038, 0xFF0D0E1C, 0xFF0A0B14},
                new float[]{0f, 0.38f, 0.76f, 1f}, Shader.TileMode.CLAMP));
        c.drawRect(0, 0, w, h, p);
        p.setShader(null);

        // 2) 三个径向光斑：左上紫 / 右上蓝 / 底部绿
        drawGlow(c, w * 0.08f, -h * 0.06f, Math.max(w * 1.2f, h * 0.78f), 0x578B5CF6);
        drawGlow(c, w * 1.00f, h * 0.06f, Math.max(w * 0.9f, h * 0.56f), 0x2938BDF8);
        drawGlow(c, w * 0.50f, h * 1.06f, Math.max(w * 1.2f, h * 0.60f), 0x1A2DE2A8);

        // 3) .fog 右上紫色雾光
        drawGlow(c, w * 0.78f, h * 0.04f, Math.max(w * 0.52f, h * 0.30f), 0x808B5CF6);

        // 4) 星点（整体 70% 不透明）
        for (float[] s : STARS) {
            p.setColor((int) (s[3] * 0.7f * 255) << 24 | 0xFFFFFF);
            c.drawCircle(s[0] * w, s[1] * h, s[2] * (w / 390f), p);
        }

        // 5) .moon：右上角，top -18 right -14，92px，opacity .62
        float unit = w / 390f;
        float mr = 46f * unit;
        float mx = w + 14f * unit - mr;
        float my = -18f * unit + mr;
        // 外光晕：0 0 70px 26px rgba(139,92,246,.32)
        p.setShader(new RadialGradient(mx, my, mr + 70f * unit,
                new int[]{0x338B5CF6, 0x1A8B5CF6, 0x008B5CF6},
                new float[]{0f, 0.45f, 1f}, Shader.TileMode.CLAMP));
        c.drawCircle(mx, my, mr + 70f * unit, p);
        // 月盘：radial(circle at 36% 30%, #fbf7ff, #d9c9ff 42%, rgba(139,92,246,.22) 68%, transparent 71%)
        p.setAlpha((int) (255 * 0.62f));
        p.setShader(new RadialGradient(mx - mr * 0.14f, my - mr * 0.20f, mr * 1.45f,
                new int[]{0xFFFBF7FF, 0xFFD9C9FF, 0x388B5CF6, 0x008B5CF6},
                new float[]{0f, 0.29f, 0.47f, 0.49f}, Shader.TileMode.CLAMP));
        c.drawCircle(mx, my, mr, p);
        p.setAlpha(255);
        p.setShader(null);

        // 6) 暗角 .app-bg::after：中心透明 38% → 边缘 rgba(4,5,10,.6)
        p.setShader(new RadialGradient(w * 0.5f, h * 0.42f, Math.max(w * 1.2f, h * 0.8f),
                new int[]{0x0004050A, 0x0004050A, 0x9904050A},
                new float[]{0f, 0.38f, 1f}, Shader.TileMode.CLAMP));
        c.drawRect(0, 0, w, h, p);
        p.setShader(null);
    }

    /** 以 (cx,cy) 为中心、r 为半径的径向柔光：中心 color，向外透明 */
    private void drawGlow(Canvas c, float cx, float cy, float r, int color) {
        p.setShader(new RadialGradient(cx, cy, r,
                new int[]{color, 0x00000000},
                new float[]{0f, 1f}, Shader.TileMode.CLAMP));
        c.drawCircle(cx, cy, r, p);
        p.setShader(null);
    }
}
