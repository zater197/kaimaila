package com.kaimaila.app;

import android.app.Activity;
import android.graphics.Rect;
import android.os.Build;
import android.view.DisplayCutout;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

/**
 * 统一处理 EdgeToEdge / 刘海屏 / 键盘安全区。
 *
 * systemBars 与 displayCutout 取并集作为 padding，避免挖孔或圆角遮住内容；
 * IME 只加底部，且不会重复叠加到 systemBars 的 bottom 上。
 * 每个 Activity 只应用一次：用 View tag 记录原始 padding，后续 insets 回调不会越加越大。
 */
public final class EdgeToEdgeHelper {
    private static final class State {
        final Rect initial = new Rect();
    }

    private EdgeToEdgeHelper() { }

    public static void apply(Activity activity) {
        View root = activity.findViewById(android.R.id.content);
        if (root == null) return;
        if (root.getTag(R.id.edge_to_edge_applied) != null) return;

        Window window = activity.getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);

        State state = new State();
        state.initial.set(root.getPaddingLeft(), root.getPaddingTop(),
                root.getPaddingRight(), root.getPaddingBottom());
        root.setTag(R.id.edge_to_edge_applied, state);

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            Insets cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());

            int left = Math.max(bars.left, cutout.left);
            int top = Math.max(bars.top, cutout.top);
            int right = Math.max(bars.right, cutout.right);
            int bottom = Math.max(bars.bottom, cutout.bottom);
            // IME 只补底部，且不重复计算已经包含在 systemBars 里的部分
            int imeBottom = ime.bottom > bottom ? ime.bottom - bottom : 0;

            v.setPadding(state.initial.left + left,
                    state.initial.top + top,
                    state.initial.right + right,
                    state.initial.bottom + bottom + imeBottom);
            return insets;
        });
        ViewCompat.requestApplyInsets(root);
    }

    /** 刘海/挖孔顶部安全距离；没有刘海或低版本返回 0 */
    public static int getCutoutTop(Activity activity) {
        View root = activity.findViewById(android.R.id.content);
        if (root == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return 0;
        WindowInsets insets = root.getRootWindowInsets();
        if (insets == null) return 0;
        DisplayCutout cutout = insets.getDisplayCutout();
        return cutout == null ? 0 : cutout.getSafeInsetTop();
    }
}
