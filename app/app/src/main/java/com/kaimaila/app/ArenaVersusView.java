package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.os.SystemClock;
import android.util.AttributeSet;
import androidx.appcompat.widget.AppCompatTextView;

/** VS pulses on the same clock as the board, independent of system animation speed. */
public final class ArenaVersusView extends AppCompatTextView {
    private static final int REST=0xffffc055;
    private long at=-1;
    private int tint=REST;
    private boolean settled;
    public ArenaVersusView(Context context,AttributeSet attrs){super(context,attrs);}
    void signal(int color,boolean terminal){
        at=SystemClock.uptimeMillis();tint=color;settled=terminal;
        setTextColor(tint);
        setShadowLayer(getTextSize()*.24f,0,0,tint);
        postInvalidateOnAnimation();
    }
    void reset(){
        at=-1;settled=false;tint=REST;
        setTextColor(REST);setShadowLayer(4,0,0,0xffff8429);
        invalidate();
    }
    @Override protected void onDraw(Canvas canvas){
        if(at<0){super.onDraw(canvas);return;}
        float time=(SystemClock.uptimeMillis()-at)/510f;
        if(time>=1){
            at=-1;
            if(!settled)reset();
            super.onDraw(canvas);return;
        }
        float kick=Math.max(0,1-time*2.25f);
        canvas.save();
        canvas.scale(1+kick*.18f,1+kick*.16f,getWidth()*.5f,getHeight()*.5f);
        super.onDraw(canvas);canvas.restore();
        postInvalidateOnAnimation();
    }
}
