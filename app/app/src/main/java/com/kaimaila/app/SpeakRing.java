package com.kaimaila.app;

import android.view.View;
import android.view.animation.Animation;
import android.view.animation.AnimationUtils;

/**
 * 说话光圈的统一渲染：有声音 → 显示并呼吸；没声音 → 立刻熄灭。
 * 与麦位布局无关，语音房和狼人座位共用，保证全端表现一致。
 */
public final class SpeakRing {
    private SpeakRing() { }

    public static void set(View ring, boolean on) {
        if (ring == null) return;
        boolean cur = Boolean.TRUE.equals(ring.getTag());
        if (cur == on) {
            // GridView 复用兜底：状态没变也要保证可见性落在正确的 View 上
            ring.setVisibility(on ? View.VISIBLE : View.GONE);
            return;
        }
        ring.setTag(on);
        if (on) {
            ring.setVisibility(View.VISIBLE);
            Animation a = AnimationUtils.loadAnimation(ring.getContext(), R.anim.voice_ring_pulse);
            ring.startAnimation(a);
        } else {
            ring.clearAnimation();
            ring.setVisibility(View.GONE);
        }
    }

    public static void clear(View ring) {
        if (ring == null) return;
        ring.setTag(false);
        ring.clearAnimation();
        ring.setVisibility(View.GONE);
    }
}
