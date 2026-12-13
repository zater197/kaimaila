package com.kaimaila.app;

import android.app.Activity;
import android.app.Application;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.graphics.drawable.RoundedBitmapDrawable;
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

/**
 * App-local floating room control. The server is authoritative: it appears only after
 * room_joined and clears on authoritative room events or session invalidation.
 * No SYSTEM_ALERT_WINDOW permission and no room state is persisted on the device.
 */
public final class RoomSessionMiniPlayer implements Application.ActivityLifecycleCallbacks, Net.Listener, Net.SessionListener {
    private static final int SIZE_DP = 64;
    private static RoomSessionMiniPlayer instance;

    private final Application app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private WeakReference<Activity> hostRef = new WeakReference<>(null);
    private View bubble;
    private String roomId = "";
    private String roomName = "";
    private String roomKind = "";
    private String roomAvatar = "";
    private String roomPayload = "";
    private boolean active;
    private boolean exitPending;
    private boolean customBubblePosition;
    private int bubbleLeft, bubbleTop;
    private float touchDownX, touchDownY;
    private int touchStartLeft, touchStartTop;
    private boolean bubbleDragging;
    private Runnable exitTimeout;

    private RoomSessionMiniPlayer(Application app) {
        this.app = app;
        app.registerActivityLifecycleCallbacks(this);
        Net.get().addListener(this);
        Net.get().addSessionListener(this);
    }

    public static synchronized void install(Application app) {
        if (instance == null) instance = new RoomSessionMiniPlayer(app);
    }

    /** Back and the room header minimize the room Activity without leaving its server session. */
    public static void minimize(Activity roomActivity) {
        if (roomActivity == null) return;
        Intent intent = new Intent(roomActivity, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        roomActivity.startActivity(intent);
    }

    @Override public void onActivityCreated(Activity activity, android.os.Bundle state) { }
    @Override public void onActivityStarted(Activity activity) { }

    @Override public void onActivityResumed(Activity activity) {
        if (activity instanceof RoomActivity) {
            detachBubble();
            return;
        }
        if (active && app.getPackageName().equals(activity.getPackageName())) attachBubble(activity);
    }

    @Override public void onActivityPaused(Activity activity) {
        if (hostRef.get() == activity) detachBubble();
    }

    @Override public void onActivityStopped(Activity activity) { }

    @Override public void onActivitySaveInstanceState(Activity activity, android.os.Bundle state) { }

    @Override public void onActivityDestroyed(Activity activity) {
        if (hostRef.get() == activity) detachBubble();
    }

    private int dp(Activity activity, int value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    private void attachBubble(Activity activity) {
        if (!active || exitPending) return;
        ViewGroup root = activity.findViewById(android.R.id.content);
        if (root == null) return;
        if (hostRef.get() == activity && bubble != null && bubble.getParent() == root) return;
        detachBubble();

        FrameLayout frame = new FrameLayout(activity);
        frame.setContentDescription("拖动调整位置，点击返回房间 " + (roomName.isEmpty() ? "" : roomName));
        frame.setFocusable(true);
        frame.setClickable(true);
        frame.setElevation(dp(activity, 8));

        ImageView avatar = new ImageView(activity);
        avatar.setContentDescription(roomName + " 房间图标");
        avatar.setScaleType(ImageView.ScaleType.CENTER_CROP);
        Bitmap roomImage = Avatar.decode(roomAvatar);
        if (roomImage != null) {
            RoundedBitmapDrawable image = RoundedBitmapDrawableFactory.create(activity.getResources(), roomImage);
            image.setCircular(true);
            avatar.setImageDrawable(image);
        } else {
            avatar.setImageResource(R.drawable.ic_empty_voice_room);
            avatar.setColorFilter(0xFFB9F8F1);
            int inset = dp(activity, 15);
            avatar.setPadding(inset, inset, inset, inset);
            avatar.setBackground(circle(0xFF24364A, 0xFF2FE6A7, dp(activity, 1)));
        }
        FrameLayout.LayoutParams avatarLp = new FrameLayout.LayoutParams(
                dp(activity, 54), dp(activity, 54), Gravity.CENTER);
        frame.addView(avatar, avatarLp);

        View ring = new View(activity);
        ring.setBackground(circle(0x00000000, 0xB82FE6A7, dp(activity, 2)));
        ring.setClickable(false);
        frame.addView(ring, new FrameLayout.LayoutParams(
                dp(activity, 56), dp(activity, 56), Gravity.CENTER));

        TextView audio = new TextView(activity);
        audio.setText("▂▅▃");
        audio.setTextSize(8);
        audio.setTextColor(0xFF081B15);
        audio.setGravity(Gravity.CENTER);
        audio.setBackground(circle(0xFF2FE6A7, 0xFF10281F, dp(activity, 1)));
        FrameLayout.LayoutParams audioLp = new FrameLayout.LayoutParams(
                dp(activity, 23), dp(activity, 18), Gravity.BOTTOM | Gravity.END);
        audioLp.rightMargin = dp(activity, 1);
        audioLp.bottomMargin = dp(activity, 1);
        frame.addView(audio, audioLp);

        TextView close = new TextView(activity);
        close.setText("×");
        close.setTextSize(17);
        close.setTextColor(Color.WHITE);
        close.setGravity(Gravity.CENTER);
        close.setContentDescription("关闭并退出房间");
        close.setBackground(circle(0xFF24283A, 0xCCFFFFFF, dp(activity, 1)));
        close.setOnClickListener(v -> requestLeave(activity));
        FrameLayout.LayoutParams closeLp = new FrameLayout.LayoutParams(
                dp(activity, 22), dp(activity, 22), Gravity.TOP | Gravity.END);
        frame.addView(close, closeLp);

        frame.setOnClickListener(v -> returnToRoom(activity));
        int bubbleSize = dp(activity, SIZE_DP);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                bubbleSize, bubbleSize, Gravity.END | Gravity.BOTTOM);
        if (customBubblePosition) {
            lp.gravity = Gravity.TOP | Gravity.LEFT;
            bubbleLeft = Math.max(0, Math.min(bubbleLeft, Math.max(0, root.getWidth() - bubbleSize)));
            bubbleTop = Math.max(0, Math.min(bubbleTop, Math.max(0, root.getHeight() - bubbleSize)));
            lp.leftMargin = bubbleLeft;
            lp.topMargin = bubbleTop;
        } else {
            lp.rightMargin = dp(activity, 14);
            lp.bottomMargin = dp(activity, 112);
        }

        frame.setOnTouchListener((v, event) -> {
            switch (event.getActionMasked()) {
                case android.view.MotionEvent.ACTION_DOWN:
                    touchDownX = event.getRawX();
                    touchDownY = event.getRawY();
                    touchStartLeft = frame.getLeft();
                    touchStartTop = frame.getTop();
                    bubbleDragging = false;
                    return true;
                case android.view.MotionEvent.ACTION_MOVE: {
                    int dx = Math.round(event.getRawX() - touchDownX);
                    int dy = Math.round(event.getRawY() - touchDownY);
                    int touchSlop = dp(activity, 8);
                    if (!bubbleDragging && (Math.abs(dx) > touchSlop || Math.abs(dy) > touchSlop)) {
                        bubbleDragging = true;
                    }
                    if (bubbleDragging) {
                        bubbleLeft = Math.max(0, Math.min(root.getWidth() - frame.getWidth(), touchStartLeft + dx));
                        bubbleTop = Math.max(0, Math.min(root.getHeight() - frame.getHeight(), touchStartTop + dy));
                        FrameLayout.LayoutParams moved = (FrameLayout.LayoutParams) frame.getLayoutParams();
                        moved.gravity = Gravity.TOP | Gravity.LEFT;
                        moved.leftMargin = bubbleLeft;
                        moved.topMargin = bubbleTop;
                        moved.rightMargin = 0;
                        moved.bottomMargin = 0;
                        root.updateViewLayout(frame, moved);
                    }
                    return true;
                }
                case android.view.MotionEvent.ACTION_UP:
                    if (bubbleDragging) {
                        customBubblePosition = true;
                    } else {
                        returnToRoom(activity);
                    }
                    bubbleDragging = false;
                    return true;
                case android.view.MotionEvent.ACTION_CANCEL:
                    if (bubbleDragging) customBubblePosition = true;
                    bubbleDragging = false;
                    return true;
                default:
                    return true;
            }
        });
        root.addView(frame, lp);
        bubble = frame;
        hostRef = new WeakReference<>(activity);
    }

    private GradientDrawable circle(int fill, int stroke, int strokeWidth) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.OVAL);
        d.setColor(fill);
        if (strokeWidth > 0) d.setStroke(strokeWidth, stroke);
        return d;
    }

    private void detachBubble() {
        View old = bubble;
        bubble = null;
        hostRef.clear();
        if (old != null && old.getParent() instanceof ViewGroup) {
            ((ViewGroup) old.getParent()).removeView(old);
        }
    }

    private void returnToRoom(Activity from) {
        if (!active) return;
        Class<?> target = "ww".equals(roomKind) ? WerewolfActivity.class
                : "tr".equals(roomKind) ? TetrisLobbyActivity.class : RoomActivity.class;
        Intent intent = new Intent(from, target);
        intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        if (!roomPayload.isEmpty()) intent.putExtra("room", roomPayload);
        from.startActivity(intent);
    }

    private void requestLeave(Activity host) {
        if (!active || exitPending) return;
        if (!Net.get().isOpen()) {
            Toast.makeText(host, "连接中断，暂时无法退出房间", Toast.LENGTH_SHORT).show();
            return;
        }
        JSONObject msg = new JSONObject();
        try { msg.put("t", "room_leave"); } catch (Exception ignored) { }
        if (!Net.get().send(msg)) {
            Toast.makeText(host, "退出请求未送达，请稍后重试", Toast.LENGTH_SHORT).show();
            return;
        }
        exitPending = true;
        if (bubble != null) bubble.setContentDescription("正在向服务器确认退出房间");
        exitTimeout = () -> {
            if (!exitPending) return;
            exitPending = false;
            Activity current = hostRef.get();
            if (current != null) {
                Toast.makeText(current, "服务器暂未确认退出，请重试", Toast.LENGTH_SHORT).show();
                if (bubble != null) bubble.setContentDescription("返回房间 " + roomName);
            }
        };
        main.postDelayed(exitTimeout, 8000);
    }

    private void clearRoom() {
        active = false;
        exitPending = false;
        if (exitTimeout != null) main.removeCallbacks(exitTimeout);
        exitTimeout = null;
        roomId = "";
        roomName = "";
        roomKind = "";
        roomAvatar = "";
        roomPayload = "";
        detachBubble();
    }

    @Override public void onMessage(JSONObject message) {
        String type = message.optString("t", "");
        if ("room_joined".equals(type)) {
            JSONObject room = message.optJSONObject("room");
            String id = room == null ? "" : room.optString("id", "");
            if (id.isEmpty()) return;
            String nextName = room.optString("name", "语音房");
            String nextKind = room.optString("kind", "");
            String nextAvatar = room.optString("avatar", "");
            boolean displayChanged = !id.equals(roomId) || !nextName.equals(roomName)
                    || !nextKind.equals(roomKind) || !nextAvatar.equals(roomAvatar);
            active = true;
            exitPending = false;
            if (exitTimeout != null) main.removeCallbacks(exitTimeout);
            exitTimeout = null;
            roomId = id;
            roomName = nextName;
            roomKind = nextKind;
            roomAvatar = nextAvatar;
            roomPayload = message.toString();
            Activity host = hostRef.get();
            if (host != null && !(host instanceof RoomActivity)) {
                if (displayChanged) detachBubble();
                attachBubble(host);
            }
        } else if ("room_settings".equals(type)) {
            JSONObject room = message.optJSONObject("room");
            if (room == null || !roomId.equals(room.optString("id", ""))) return;
            String nextName = room.optString("name", roomName);
            String nextAvatar = room.optString("avatar", roomAvatar);
            boolean displayChanged = !nextName.equals(roomName) || !nextAvatar.equals(roomAvatar);
            roomName = nextName;
            roomAvatar = nextAvatar;
            try {
                JSONObject payload = new JSONObject(roomPayload);
                payload.put("room", room);
                roomPayload = payload.toString();
            } catch (Exception ignored) { }
            Activity host = hostRef.get();
            if (host != null && !(host instanceof RoomActivity)) {
                if (displayChanged) detachBubble();
                attachBubble(host);
            }
        } else if ("room_left".equals(type)) {
            clearRoom();
        } else if ("room_closed".equals(type) || "room_banned".equals(type)) {
            String eventRoom = message.optString("roomId", "");
            if (eventRoom.isEmpty() || eventRoom.equals(roomId)) clearRoom();
        }
    }

    @Override public void onOpen() { }
    @Override public void onClosed(String reason) { }

    @Override public void onSessionEnded(String reason) { clearRoom(); }
    @Override public void onError(String reason) { }
}
