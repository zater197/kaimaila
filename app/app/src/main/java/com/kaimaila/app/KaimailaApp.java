package com.kaimaila.app;

import android.app.Application;

public class KaimailaApp extends Application {
    private static KaimailaApp inst;

    @Override public void onCreate() {
        super.onCreate();
        inst = this;
        ThemeApplier.init(this);
        RoomSessionMiniPlayer.install(this);
    }

    public static KaimailaApp instance() {
        return inst;
    }
}
