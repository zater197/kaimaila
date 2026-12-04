package com.kaimaila.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.WindowManager;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * 屏幕共享采集服务（前台服务）。
 *
 * 为什么是前台服务：用户点"共享屏幕"后会切到王者荣耀，我们的 App 退到后台，
 * 普通服务会被系统冻结导致采集中断。前台服务 + 常驻通知可保证后台持续采集上传。
 *
 * 采集链路：MediaProjection → VirtualDisplay → ImageReader(RGBA) → Bitmap
 *        → 等比缩放到 960 宽 → JPEG(质量62) → [0x01][jpeg] → Net.sendBinary
 * 服务端只做二进制中继，跨地区（各自不同 NAT）也能收到。
 */
public class ScreenShareService extends Service {
    private static final String TAG = "ScreenShare";
    public static final String CHANNEL_ID = "screen_share";
    public static final int NOTIF_ID = 9101;

    public static final String ACTION_START = "start";
    public static final String ACTION_STOP = "stop";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_DATA = "data";

    // 由 Activity 在拿到授权后填充；服务读一次即清空，避免二次启动复用过期投影
    private static MediaProjection pendingProjection;
    public static void setPendingProjection(MediaProjection p) { pendingProjection = p; }
    public static boolean isRunning = false;

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private volatile boolean capturing = false;
    private long lastSentAt = 0;
    private static final long FRAME_INTERVAL_MS = 100; // 10fps，兼顾流畅与带宽
    private static final int TARGET_WIDTH = 960;       // 共享分辨率宽度，控制上行带宽
    private static final int JPEG_QUALITY = 62;

    @Override public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_STOP : intent.getStringExtra("action");
        if (ACTION_STOP.equals(action)) { stopSelf(); return START_NOT_STICKY; }

        startForeground(NOTIF_ID, buildNotification());
        if (isRunning) return START_STICKY;

        MediaProjection p = pendingProjection;
        pendingProjection = null;
        if (p == null) {
            // 投影丢失（例如被系统回收），无法采集，直接退出并告知服务端停止
            publishStop();
            stopForeground(true); stopSelf();
            return START_NOT_STICKY;
        }
        this.projection = p;
        isRunning = true;
        startCapture();
        publishStart();
        return START_STICKY;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "屏幕共享",
                        NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("正在把手机屏幕共享给房间里的朋友");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, ScreenViewActivity.class);
        open.putExtra("role", "share");
        int flag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, flag);
        Intent stop = new Intent(this, ScreenShareService.class);
        stop.putExtra("action", ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 0, stop, flag);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("正在共享屏幕")
                .setContentText("房间里的朋友正看着你的画面 · 点此返回控制")
                .setContentIntent(pi)
                .setOngoing(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止共享", stopPi);
        return b.build();
    }

    private void startCapture() {
        DisplayMetrics dm = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        Display display = wm != null ? wm.getDefaultDisplay() : null;
        if (display != null) display.getRealMetrics(dm);
        int sw = dm.widthPixels > 0 ? dm.widthPixels : 1080;
        int sh = dm.heightPixels > 0 ? dm.heightPixels : 1920;
        int w = TARGET_WIDTH;
        int h = Math.max(160, Math.round((float) sh * w / sw));
        int dpi = dm.densityDpi > 0 ? dm.densityDpi : 320;

        captureThread = new HandlerThread("screen-capture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());

        imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        imageReader.setOnImageAvailableListener(reader -> {
            if (!capturing) return;
            long now = System.currentTimeMillis();
            if (now - lastSentAt < FRAME_INTERVAL_MS) return; // 节流，丢弃积压帧
            Image img = null;
            try {
                img = reader.acquireLatestImage();
                if (img == null) return;
                lastSentAt = now;
                byte[] jpeg = encodeJpeg(img);
                if (jpeg != null && jpeg.length > 2) sendFrame(jpeg);
            } catch (Throwable t) {
                Log.w(TAG, "capture frame failed: " + t.getMessage());
            } finally {
                if (img != null) { try { img.close(); } catch (Exception ignored) { } }
            }
        }, captureHandler);

        virtualDisplay = projection.createVirtualDisplay("kml-screen", w, h, dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(), null, captureHandler);
        capturing = true;
        Log.d(TAG, "capture started " + w + "x" + h);
    }

    /** ImageReader 的 RGBA 缓冲可能带行 padding，必须按 rowStride 逐行拷贝 */
    private byte[] encodeJpeg(Image img) {
        Image.Plane plane = img.getPlanes()[0];
        ByteBuffer buf = plane.getBuffer();
        int rowStride = plane.getRowStride();
        int pixelStride = plane.getPixelStride();
        int w = img.getWidth(), h = img.getHeight();
        Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        if (pixelStride == 4 && rowStride == w * 4) {
            bmp.copyPixelsFromBuffer(buf);
        } else {
            int[] row = new int[w];
            int[] all = new int[w * h];
            for (int y = 0; y < h; y++) {
                buf.position(y * rowStride);
                for (int x = 0; x < w; x++) {
                    row[x] = ((buf.get() & 0xFF) << 16) | ((buf.get() & 0xFF) << 8)
                            | (buf.get() & 0xFF) | 0xFF000000;
                    if (pixelStride > 3) buf.position(buf.position() + (pixelStride - 3));
                }
                System.arraycopy(row, 0, all, y * w, w);
            }
            bmp.setPixels(all, 0, w, 0, 0, w, h);
        }
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, baos);
        bmp.recycle();
        return baos.toByteArray();
    }

    /** 帧格式：[0x01][jpeg]，首字节 magic 与服务端 screen.js 约定一致 */
    private void sendFrame(byte[] jpeg) {
        byte[] frame = new byte[jpeg.length + 1];
        frame[0] = 0x01;
        System.arraycopy(jpeg, 0, frame, 1, jpeg.length);
        Net.get().sendBinary(frame);
    }

    private void publishStart() {
        JSONObject o = new JSONObject();
        try {
            o.put("t", "screen_publish");
            o.put("w", TARGET_WIDTH);
            o.put("h", 540);
        } catch (Exception ignored) { }
        Net.get().send(o);
    }

    private void publishStop() {
        try { Net.get().send(new JSONObject("{\"t\":\"screen_unpublish\"}")); }
        catch (Exception ignored) { }
    }

    private void stopCapture() {
        capturing = false;
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Exception ignored) { }
        try { if (imageReader != null) imageReader.close(); } catch (Exception ignored) { }
        try { if (projection != null) projection.stop(); } catch (Exception ignored) { }
        try { if (captureThread != null) captureThread.quitSafely(); } catch (Exception ignored) { }
        captureThread = null;
    }

    @Override public void onDestroy() {
        publishStop();
        stopCapture();
        isRunning = false;
        stopForeground(true);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
