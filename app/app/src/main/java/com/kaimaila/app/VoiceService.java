package com.kaimaila.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;

/**
 * 语音房麦克风前台服务。
 *
 * 目的：App 退到后台或锁屏后，系统仍允许持续采集/传输语音。
 * 类型固定为 microphone；屏幕共享仍由 ScreenShareService 使用 mediaProjection，两者互不干扰。
 */
public final class VoiceService extends Service {
    private static final String TAG = "VoiceService";
    private static final String CHANNEL_ID = "voice_keepalive";
    private static final int NOTIF_ID = 9102;
    private static final String ACTION_START = "start";
    private static final String ACTION_STOP = "stop";
    private static final Object LOCK = new Object();
    private static volatile boolean running = false;

    /** 幂等启动：已经启动就不再重复拉起服务 */
    public static void start(Context ctx) {
        Context app = ctx.getApplicationContext();
        synchronized (LOCK) {
            if (running) return;
            running = true;
        }
        Intent i = new Intent(app, VoiceService.class).setAction(ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) app.startForegroundService(i);
            else app.startService(i);
        } catch (Exception e) {
            synchronized (LOCK) { running = false; }
            Log.w(TAG, "start failed", e);
        }
    }

    /** 幂等停止：没启动或已停止时直接返回 */
    public static void stop(Context ctx) {
        Context app = ctx.getApplicationContext();
        synchronized (LOCK) {
            if (!running) return;
            running = false;
        }
        Intent i = new Intent(app, VoiceService.class).setAction(ACTION_STOP);
        try {
            app.startService(i);
        } catch (Exception e) {
            Log.w(TAG, "stop failed", e);
        }
    }

    public static boolean isRunning() { return running; }

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            running = false;
            stopForegroundCompat();
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        running = true;
        startForegroundCompat();
        // 被系统回收后自动重建；重建时重新进入这里补前台通知
        return START_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        stopForegroundCompat();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private void startForegroundCompat() {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            // Android 14+ 必须显式声明 microphone 类型，否则会抛 MissingForegroundServiceTypeException
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    @SuppressWarnings("deprecation")
    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "语音房保活",
                        NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("开麦啦语音正在后台运行，点击可回到房间");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, piFlags);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("开麦啦语音")
                .setContentText("语音房正在后台运行")
                .setContentIntent(pi)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }
}
