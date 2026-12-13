package com.kaimaila.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.SoundPool;
import android.util.SparseBooleanArray;

/** Short arena cues use the user's media stream, never the microphone or system volume controls. */
final class ArenaSound {
    static final int START=0, ROTATE=1, DROP=2, CLEAR=3, COMBO=4, ATTACK=5, IMPACT=6, WIN=7, LOSS=8, SHIFT=9;
    static final int TOUCH=10, SOFT=11, LAUNCH=12, GUARD=13, ATTACK_DOUBLE=14, ATTACK_QUAD=15, RECV_HEAVY=16, LEVEL=17;
    private static final int COUNT=18;
    private final int[] ids = new int[COUNT];
    private final SparseBooleanArray ready = new SparseBooleanArray();
    private final SoundPool pool;
    private final android.content.SharedPreferences prefs;
    private final int[] lastVariation = new int[COUNT];
    private final java.util.Random shade = new java.util.Random();
    private boolean active=true, closed, pendingStart;

    ArenaSound(Context context) {
        prefs=context.getSharedPreferences("game_audio",Context.MODE_PRIVATE);
        pool=new SoundPool.Builder().setMaxStreams(6).setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build();
        pool.setOnLoadCompleteListener((p,id,status)->{
            if(closed || status!=0) return;
            ready.put(id,true);
            if (id==ids[START] && pendingStart) { pendingStart=false; play(START); }
        });
        int[] assets={R.raw.arena_start,R.raw.arena_rotate,R.raw.arena_drop,R.raw.arena_clear,R.raw.arena_combo,
                R.raw.arena_attack,R.raw.arena_impact,R.raw.arena_win,R.raw.arena_loss,R.raw.arena_shift,R.raw.arena_touch,R.raw.arena_soft,
                R.raw.arena_launch,R.raw.arena_guard,R.raw.arena_attack_double,R.raw.arena_attack_quad,
                R.raw.arena_recv_heavy,R.raw.arena_level};
        for(int i=0;i<assets.length;i++) ids[i]=pool.load(context,assets[i],1);
    }
    boolean enabled() { return prefs.getBoolean("arena",true); }
    void toggle() {
        prefs.edit().putBoolean("arena",!enabled()).apply();
        if (!enabled()) pool.autoPause(); else play(START);
    }
    void active(boolean value) { active=value; if (!active && !closed) pool.autoPause(); }
    void play(int cue) {
        if (!active || closed || !enabled()) return;
        if (!ready.get(ids[cue])) { if(cue==START) pendingStart=true; return; }
        int v=(lastVariation[cue]+1+shade.nextInt(8))%9;
        lastVariation[cue]=v;
        float rate=.942f+v*.0145f;
        float vol=(cue==SHIFT || cue==TOUCH ? .26f : cue==SOFT || cue==LAUNCH || cue==ROTATE ? .38f : cue==DROP ? .64f : .78f)
                *(.91f+shade.nextFloat()*.09f);
        int stream=pool.play(ids[cue],vol,vol,cue==SHIFT||cue==TOUCH||cue==SOFT?0:1,0,rate);
        if (stream!=0) android.util.Log.d("ArenaAudio", "cue="+cue+" started rate="+rate);
    }
    void release() { closed=true; pool.release(); }
}
