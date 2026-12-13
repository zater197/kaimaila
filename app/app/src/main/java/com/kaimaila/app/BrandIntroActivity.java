package com.kaimaila.app;

import android.animation.TimeInterpolator;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Outline;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;

import androidx.appcompat.app.AppCompatActivity;

/** 首次启动展示一次品牌图标轻摆；后续启动直接进入大厅。 */
public final class BrandIntroActivity extends AppCompatActivity {
    private boolean handedOff;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().setStatusBarColor(0xFF0E1022);
        getWindow().setNavigationBarColor(0xFF0E1022);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0E1022);
        root.setClickable(true);
        setContentView(root);

        FrameLayout glow = new FrameLayout(this);
        GradientDrawable glowDrawable = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0x5543D9FF, 0x338A2BE2, 0x000E1022});
        glowDrawable.setShape(GradientDrawable.OVAL);
        glowDrawable.setGradientType(GradientDrawable.RADIAL_GRADIENT);
        glowDrawable.setGradientRadius(dp(190));
        glow.setBackground(glowDrawable);
        glow.setAlpha(0f);
        FrameLayout.LayoutParams glowParams = new FrameLayout.LayoutParams(dp(360), dp(360), Gravity.CENTER);
        root.addView(glow, glowParams);

        ImageView logo = new ImageView(this);
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher, bounds);
        int targetPx = dp(228);
        int sampleSize = 1;
        while (bounds.outWidth / (sampleSize * 2) >= targetPx
                && bounds.outHeight / (sampleSize * 2) >= targetPx) {
            sampleSize *= 2;
        }
        BitmapFactory.Options decode = new BitmapFactory.Options();
        decode.inSampleSize = sampleSize;
        Bitmap decodedLogo = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher, decode);
        int cropSide = Math.round(Math.min(decodedLogo.getWidth(), decodedLogo.getHeight()) * 0.76f);
        int cropOffsetX = (decodedLogo.getWidth() - cropSide) / 2;
        int cropOffsetY = (decodedLogo.getHeight() - cropSide) / 2;
        Bitmap croppedLogo = Bitmap.createBitmap(decodedLogo, cropOffsetX, cropOffsetY, cropSide, cropSide);
        if (croppedLogo != decodedLogo) decodedLogo.recycle();
        logo.setImageBitmap(croppedLogo);
        logo.setClipToOutline(true);
        logo.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(46));
            }
        });
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logo.setContentDescription("开麦啦");
        logo.setAlpha(0f);
        logo.setScaleX(0.82f);
        logo.setScaleY(0.82f);
        logo.setRotation(-8f);
        LinearLayout brandStack = new LinearLayout(this);
        brandStack.setGravity(Gravity.CENTER_HORIZONTAL);
        brandStack.setOrientation(LinearLayout.VERTICAL);
        brandStack.addView(logo, new LinearLayout.LayoutParams(dp(228), dp(228)));

        ImageView wordmark = new ImageView(this);
        wordmark.setImageResource(R.drawable.brand_wordmark_brush);
        wordmark.setScaleType(ImageView.ScaleType.FIT_CENTER);
        wordmark.setContentDescription("开麦啦");
        wordmark.setAlpha(0f);
        wordmark.setScaleX(0.92f);
        wordmark.setScaleY(0.92f);
        LinearLayout.LayoutParams wordmarkParams = new LinearLayout.LayoutParams(dp(270), dp(152));
        wordmarkParams.topMargin = dp(4);
        brandStack.addView(wordmark, wordmarkParams);

        FrameLayout.LayoutParams brandStackParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        root.addView(brandStack, brandStackParams);

        TimeInterpolator easeOut = new DecelerateInterpolator();
        TimeInterpolator ease = new AccelerateDecelerateInterpolator();
        wordmark.animate().alpha(1f).scaleX(1f).scaleY(1f)
                .setStartDelay(300).setDuration(520).setInterpolator(ease).start();

        logo.animate().alpha(1f).scaleX(1.04f).scaleY(1.04f).rotation(5f)
                .setDuration(400).setInterpolator(easeOut)
                .withEndAction(() -> logo.animate().rotation(-2.5f).scaleX(0.99f).scaleY(0.99f)
                        .setDuration(330).setInterpolator(ease)
                        .withEndAction(() -> logo.animate().rotation(0f).scaleX(1f).scaleY(1f)
                                .setDuration(240).setInterpolator(easeOut)
                                .withEndAction(this::continueToApp).start())
                        .start())
                .start();

        glow.animate().alpha(0.72f).scaleX(1.08f).scaleY(1.08f)
                .setDuration(470).setInterpolator(easeOut)
                .withEndAction(() -> glow.animate().alpha(0.42f).scaleX(1f).scaleY(1f)
                        .setDuration(520).setInterpolator(ease).start())
                .start();

        // 一次点击可跳过短动画，避免品牌引导阻塞用户进入应用。
        root.setOnClickListener(v -> continueToApp());
    }

    private void continueToApp() {
        if (handedOff) return;
        handedOff = true;
        startActivity(new android.content.Intent(this, MainActivity.class));
        finish();
        overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out);
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}