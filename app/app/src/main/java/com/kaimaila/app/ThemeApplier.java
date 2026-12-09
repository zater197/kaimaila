package com.kaimaila.app;

import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.TextView;

import androidx.core.view.WindowInsetsControllerCompat;

import java.lang.ref.WeakReference;
import java.util.WeakHashMap;

/**
 * 全 App 双配色引擎（夜间 / 白天）。
 *
 * 设计取舍：项目原有 200+ 处颜色写死在布局和 drawable 里，逐条改成主题属性
 * 风险高且易漏。这里改为在 View 层统一转换：夜间模式 100% 保留原始样式，
 * 白天模式按"暗底变亮、亮字变深、强调色加深"的规则转换，并缓存原始值，
 * 所以来回切换任意次都不会累积失真，也不需要 recreate Activity（不会掉线）。
 */
public final class ThemeApplier {
    private static final String TAG = "ThemeApplier";
    private static final String PREF = "kaimaila";
    private static final String KEY_LIGHT = "theme_light";
    private static final String KEY_EXPLICIT = "theme_explicit";

    private static boolean light = false;
    private static Activity current;

    // 保存每个 View 的原始颜色，切回夜间时原样恢复
    private static final WeakHashMap<View, Drawable> ORIG_BG = new WeakHashMap<>();
    private static final WeakHashMap<View, android.content.res.ColorStateList> ORIG_TEXT = new WeakHashMap<>();

    private ThemeApplier() { }

    /** 在 Application.onCreate 调用一次 */
    public static void init(Application app) {
        SharedPreferences sp = app.getSharedPreferences(PREF, Context.MODE_PRIVATE);
        // 默认夜间 = 现有配色，不改变老用户观感；只有用户主动选过白天才启用
        light = sp.getBoolean(KEY_EXPLICIT, false) && sp.getBoolean(KEY_LIGHT, false);
        app.registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            @Override public void onActivityCreated(Activity a, Bundle s) { }
            @Override public void onActivityStarted(Activity a) { }
            @Override public void onActivityResumed(Activity a) {
                current = a;
                apply(a);
            }
            @Override public void onActivityPaused(Activity a) {
                if (current == a) current = null;
            }
            @Override public void onActivityStopped(Activity a) { }
            @Override public void onActivitySaveInstanceState(Activity a, Bundle b) { }
            @Override public void onActivityDestroyed(Activity a) {
                if (current == a) current = null;
            }
        });
    }

    public static boolean isLight() { return light; }

    /** 在"我的"页切换；立即作用于当前页，无需重建 */
    public static void setLightMode(boolean on, Activity act) {
        light = on;
        SharedPreferences sp = act.getSharedPreferences(PREF, Context.MODE_PRIVATE);
        sp.edit().putBoolean(KEY_LIGHT, on).putBoolean(KEY_EXPLICIT, true).apply();
        current = act;
        apply(act);
    }

    /** 对当前Activity整棵View树应用；新的子View加入时也会自动应用 */
    public static void apply(Activity act) {
        if (act == null) return;
        applySystemBars(act);
        View content = act.findViewById(android.R.id.content);
        if (content == null) return;
        applyTree(content);
        watch(content);
    }

    /** 弹窗有独立 Window，不挂在主 View 树上，显示后要单独应用 */
    public static void applyDialog(android.app.Dialog dlg) {
        if (dlg == null) return;
        View v = dlg.getWindow() == null ? null : dlg.getWindow().getDecorView();
        if (v != null) applyTree(v);
    }

    /** 供adapter在getView里对新生成的item调用 */
    public static void applyView(View v) {
        if (v == null) return;
        applySingle(v);
        watch(v);
    }

    private static void applySystemBars(Activity act) {
        try {
            Window w = act.getWindow();
            int bar = light ? 0xFFF7F8FC : 0xFF0A0B14;
            w.setStatusBarColor(bar);
            w.setNavigationBarColor(bar);
            View content = act.findViewById(android.R.id.content);
            if (content != null) {
                WindowInsetsControllerCompat c = new WindowInsetsControllerCompat(w, content);
                c.setAppearanceLightStatusBars(light);
                c.setAppearanceLightNavigationBars(light);
            }
        } catch (Throwable e) {
            Log.w(TAG, "system bars: " + e.getMessage());
        }
    }

    /** 监听后续动态加入的View（GridView/ListView item、弹窗内容） */
    private static void watch(View v) {
        if (!(v instanceof ViewGroup)) return;
        final ViewGroup g = (ViewGroup) v;
        if (g.getTag(R.id.kaimaila_theme_watched) == Boolean.TRUE) return;
        g.setTag(R.id.kaimaila_theme_watched, Boolean.TRUE);
        g.setOnHierarchyChangeListener(new ViewGroup.OnHierarchyChangeListener() {
            @Override public void onChildViewAdded(View parent, View child) {
                applyView(child);
            }
            @Override public void onChildViewRemoved(View parent, View child) { }
        });
    }

    private static void applyTree(View v) {
        applySingle(v);
        if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) applyTree(g.getChildAt(i));
        }
    }

    private static void applySingle(View v) {
        // 主题切换按钮自身由 MainActivity 管理选中态，不能参与自动转换
        if ("theme_skip".equals(v.getTag())) return;
        // 自定义狼人杀背景：内部渐变是绘制出来的，交给它自己切换
        if (v instanceof WerewolfBgView) ((WerewolfBgView) v).setLightMode(light);

        // 背景
        Drawable bg = v.getBackground();
        if (bg != null) {
            Drawable orig = ORIG_BG.get(v);
            if (orig == null) {
                orig = bg.getConstantState() != null ? bg.getConstantState().newDrawable() : bg;
                ORIG_BG.put(v, orig);
            }
            Drawable target = light ? convertDrawable(orig) : orig;
            if (target != bg) {
                try { v.setBackground(target); } catch (Throwable ignored) { }
            }
        }

        // 文字颜色（ColorStateList 多状态要逐个转换）
        if (v instanceof TextView) {
            TextView tv = (TextView) v;
            android.content.res.ColorStateList orig = ORIG_TEXT.get(tv);
            if (orig == null) {
                orig = tv.getTextColors();
                ORIG_TEXT.put(tv, orig);
            }
            android.content.res.ColorStateList target = light ? convertColors(orig) : orig;
            if (target != null && target != tv.getTextColors()) {
                try { tv.setTextColor(target); } catch (Throwable ignored) { }
            }
        }
    }

    private static android.content.res.ColorStateList convertColors(
            android.content.res.ColorStateList src) {
        if (src == null) return null;
        // getColors()/getStates() 在部分 compileSdk 下不可直接访问，
        // 用公开稳定的 getColorForState 覆盖常见状态即可。
        int[][] states = new int[][]{
                {android.R.attr.state_pressed},
                {-android.R.attr.state_pressed},
                {}
        };
        int[] colors = new int[states.length];
        for (int i = 0; i < states.length; i++) {
            int c = src.getColorForState(states[i], src.getDefaultColor());
            colors[i] = convertColor(c, true);
        }
        return new android.content.res.ColorStateList(states, colors);
    }

    private static Drawable convertDrawable(Drawable d) {
        if (d == null) return null;
        try {
            if (d instanceof ColorDrawable) {
                return new ColorDrawable(convertColor(((ColorDrawable) d).getColor(), false));
            }
            if (d instanceof GradientDrawable) {
                GradientDrawable src = (GradientDrawable) d;
                GradientDrawable gd = (GradientDrawable) src.getConstantState().newDrawable().mutate();
                int[] colors = src.getColors();
                if (colors != null) {
                    int[] converted = new int[colors.length];
                    for (int i = 0; i < colors.length; i++) converted[i] = convertColor(colors[i], false);
                    try { gd.setColors(converted); } catch (Throwable ignored) { }
                } else {
                    try {
                        Object c = GradientDrawable.class.getMethod("getColor").invoke(src);
                        if (c instanceof android.content.res.ColorStateList) {
                            gd.setColor(convertColors((android.content.res.ColorStateList) c));
                        }
                    } catch (Throwable ignored) { }
                }
                // getStrokeWidth/Color 是较新 API，反射兼容低 compileSdk
                try {
                    java.lang.reflect.Method mw = GradientDrawable.class.getMethod("getStrokeWidth");
                    java.lang.reflect.Method mc = GradientDrawable.class.getMethod("getStrokeColor");
                    int sw = ((Number) mw.invoke(src)).intValue();
                    Object sc = mc.invoke(src);
                    if (sc instanceof android.content.res.ColorStateList) {
                        gd.setStroke(sw, convertColors((android.content.res.ColorStateList) sc));
                    } else if (sc instanceof Integer) {
                        gd.setStroke(sw, convertColor((Integer) sc, false));
                    }
                } catch (Throwable ignored) { }
                return gd;
            }
            if (d instanceof LayerDrawable) {
                LayerDrawable src = (LayerDrawable) d;
                LayerDrawable ld = (LayerDrawable) src.getConstantState().newDrawable().mutate();
                for (int i = 0; i < ld.getNumberOfLayers(); i++) {
                    Drawable layer = convertDrawable(ld.getDrawable(i));
                    if (layer != null) ld.setDrawableByLayerId(ld.getId(i), layer);
                }
                return ld;
            }
        } catch (Throwable e) {
            Log.w(TAG, "convert drawable: " + e.getMessage());
        }
        return d;
    }

    /**
     * 唯一的颜色转换规则。isText=true 时使用文字规则。
     * 反复切换不会累积：输入永远来自 ORIG_BG/ORIG_TEXT 里的原始值。
     */
    private static int convertColor(int argb, boolean isText) {
        if (!light) return argb;
        int a = Color.alpha(argb);
        if (a == 0) return argb;
        int r = Color.red(argb), g = Color.green(argb), b = Color.blue(argb);
        float lum = (0.299f * r + 0.587f * g + 0.114f * b) / 255f;
        float mx = Math.max(r, Math.max(g, b)) / 255f;
        float mn = Math.min(r, Math.min(g, b)) / 255f;
        float sat = mx <= 0f ? 0f : (mx - mn) / mx;

        // 半透明白描边：白天改成半透明深色，否则白底上完全看不见
        if (r > 235 && g > 235 && b > 235 && a < 110) {
            return Color.argb(a, 26, 26, 46);
        }
        // 高饱和**且足够亮**才是品牌强调色（绿/金/粉/紫/蓝）。
        // 必须加 lum 门槛：#0C0A24 这类深紫背景饱和度高但很暗，
        // 若误判成强调色会在白天变成更深的黑紫，白底上直接翻车。
        if (sat > 0.34f && lum > 0.35f && a >= 60) {
            float k = isText ? 0.78f : 0.86f;
            return Color.argb(a, (int) (r * k), (int) (g * k), (int) (b * k));
        }
        if (isText) {
            if (lum > 0.74f) return Color.argb(a, 26, 26, 46);      // 亮字→深字
            if (lum > 0.40f) return Color.argb(a, 74, 72, 96);      // 次要文字→深灰（提高对比）
            return Color.argb(a, 255, 255, 255);                    // 深色按钮上的字→白
        }
        if (a < 45) return argb;                                    // 极淡描边不动
        // 暗背景按原亮度分档，保留卡片层次
        if (lum < 0.10f) return Color.argb(a, 246, 247, 251);       // 页面底
        if (lum < 0.20f) return Color.argb(a, 255, 255, 255);       // 卡片
        if (lum < 0.36f) return Color.argb(a, 232, 236, 245);       // 次级卡片
        if (lum < 0.62f) return Color.argb(a, 214, 220, 234);       // 深色块→浅灰
        return Color.argb(a, 255, 255, 255);
    }
}
