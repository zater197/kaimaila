package com.kaimaila.app;

import android.content.Context;
import android.graphics.*;
import android.util.AttributeSet;
import androidx.appcompat.widget.AppCompatTextView;

/** Real touch target with a circular, shaded arcade keycap and vector icon. */
public final class ArenaKeyView extends AppCompatTextView {
    private final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path icon=new Path();
    private final RectF ring=new RectF();
    private Shader aura, cap, bevel, reflection, recess;
    private float x,y,r;
    private int accent;
    private android.graphics.drawable.Drawable referenceKey;
    private long tapAt=-1;
    private boolean animatedPulse;
    void tapPulse(boolean animated){
        tapAt=android.os.SystemClock.uptimeMillis();
        animatedPulse=animated;
        invalidate();
    }
    public ArenaKeyView(Context c, AttributeSet a){super(c,a);}
    @Override public CharSequence getAccessibilityClassName(){return "android.widget.Button";}
    @Override protected void drawableStateChanged(){super.drawableStateChanged();invalidate();}
    @Override protected void onSizeChanged(int w,int h,int oldw,int oldh){
        super.onSizeChanged(w,h,oldw,oldh);
        x=w*.5f;y=h*.5f;r=Math.max(1,Math.min(w,h)*.40f);
        boolean gold=getId()==R.id.btnDrop, purple=getId()==R.id.btnRot;
        int art = gold ? R.drawable.ref_harddrop : purple ? R.drawable.ref_rotate
                : getId()==R.id.btnSoft ? R.drawable.ref_softdrop
                : getId()==R.id.btnRight ? R.drawable.ref_right : R.drawable.ref_left;
        if(referenceKey==null) referenceKey=getContext().getDrawable(art);
        if(referenceKey!=null){
            int edge=Math.max(1,Math.round(Math.min(w,h)*.48f));
            referenceKey.setBounds(Math.round(x)-edge,Math.round(y)-edge,Math.round(x)+edge,Math.round(y)+edge);
        }
        accent=gold?0xffffb028:purple?0xffb883ff:0xff62dcff;
        aura=new RadialGradient(x,y,Math.max(1,Math.min(w,h)*.5f),new int[]{
                0x00000000, accent&0xffffff|0x18000000, accent&0xffffff|0x58000000, accent&0xffffff},
                new float[]{0,.59f,.79f,1},Shader.TileMode.CLAMP);
        cap=new RadialGradient(x-r*.24f,y-r*.39f,r*1.48f,new int[]{
                gold?0xff674020:purple?0xff383060:0xff1d4663,
                gold?0xff281b14:purple?0xff17122b:0xff0b1727,0xff080c16},
                new float[]{0,.56f,1},Shader.TileMode.CLAMP);
        reflection=new LinearGradient(x,y-r,x,y+r*.24f,new int[]{0x89ffffff,0x22ffffff,0x00ffffff},
                new float[]{0,.45f,1},Shader.TileMode.CLAMP);
        recess=new RadialGradient(x+r*.14f,y+r*.23f,r*.88f,new int[]{
                0x00030915,0x18030915,0xb0030915},new float[]{0,.64f,1},Shader.TileMode.CLAMP);
        bevel=new LinearGradient(x-r,y-r,x+r,y+r,new int[]{0xfff4fbff,accent,
                ArenaCrystal.mix(accent,Color.BLACK,.55f),accent,0xfff6ffff},
                new float[]{0,.24f,.48f,.76f,1},Shader.TileMode.CLAMP);
    }
    @Override protected void onDraw(Canvas c){
        if(cap==null)return;
        float elapsed=tapAt<0?1:(android.os.SystemClock.uptimeMillis()-tapAt)/175f;
        float kick=Math.max(0,1-elapsed);
        boolean down=isPressed();
        c.save();
        if(down || animatedPulse && kick>0){
            float scale=down?.91f:1-.085f*kick;
            c.scale(scale,scale,x,y);
        }
        p.setStyle(Paint.Style.FILL);p.setColor(Color.WHITE);p.setShader(aura);
        c.drawCircle(x,y,r*1.25f,p);
        if(referenceKey!=null){
            referenceKey.setAlpha(down ? 221 : 255);
            referenceKey.draw(c);
            if (down || kick>0) {
                p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(r*.060f); p.setShader(null);
                p.setColor((accent&0xffffff)|((int)((down?0.9f:kick*.65f)*255)<<24));
                c.drawCircle(x,y,r*.97f,p);
            }
            c.restore();
            if(kick>0){if(animatedPulse)postInvalidateOnAnimation();else postInvalidateDelayed(175);}
            return;
        }
        p.setShader(cap);c.drawCircle(x,y,r,p);
        if(kick>0){
            p.setShader(null);p.setColor((accent&0xffffff)|((int)(kick*104)<<24));
            c.drawCircle(x,y,r*.92f,p);
        }
        p.setShader(recess);c.drawCircle(x,y,r*.91f,p);
        p.setShader(reflection);
        c.drawOval(x-r*.76f,y-r*.83f,x+r*.76f,y+r*.10f,p);
        p.setStyle(Paint.Style.STROKE);p.setStrokeWidth(r*.068f);p.setShader(bevel);
        c.drawCircle(x,y,r,p); p.setShader(null);
        p.setStrokeWidth(r*.029f);p.setColor(accent&0xffffff|(down?0xc9000000:0x48000000));
        c.drawCircle(x,y,r*.87f,p);
        ring.set(x-r*.93f,y-r*.93f,x+r*.93f,y+r*.93f);
        p.setColor(0xaaffffff);c.drawArc(ring,215,77,false,p);
        p.setColor(accent);c.drawArc(ring,28,101,false,p);
        p.setStrokeWidth(r*.016f);p.setColor(0x9affffff);
        ring.inset(r*.11f,r*.11f);c.drawArc(ring,229,61,false,p);
        p.setColor(accent&0xffffff|0xbb000000);c.drawArc(ring,60,95,false,p);
        c.translate(x,y); c.scale(r,r);
        icon.reset();
        final int id=getId();
        p.setStrokeCap(Paint.Cap.ROUND);p.setStrokeJoin(Paint.Join.ROUND);
        if(id==R.id.btnDrop){
            icon.moveTo(.14f,-.59f);icon.lineTo(-.40f,.08f);icon.lineTo(-.05f,.08f);
            icon.lineTo(-.19f,.59f);icon.lineTo(.43f,-.13f);icon.lineTo(.08f,-.13f);icon.close();
            p.setStyle(Paint.Style.STROKE);p.setStrokeWidth(.14f);p.setColor(0x45ffbc23);c.drawPath(icon,p);
            p.setStyle(Paint.Style.FILL);p.setColor(0xffffe481);c.drawPath(icon,p);
        }else{
            if(id==R.id.btnRot){
                icon.addArc(-.43f,-.43f,.43f,.43f,-60,288);
                icon.moveTo(.35f,-.51f);icon.lineTo(.35f,-.17f);icon.lineTo(.02f,-.20f);
            }else if(id==R.id.btnSoft){
                icon.moveTo(-.32f,-.27f);icon.lineTo(0,.02f);icon.lineTo(.32f,-.27f);
                icon.moveTo(-.32f,.06f);icon.lineTo(0,.35f);icon.lineTo(.32f,.06f);
            }else{
                if(id==R.id.btnRight)c.scale(-1,1);
                icon.moveTo(.39f,0);icon.lineTo(-.38f,0);
                icon.moveTo(-.38f,0);icon.lineTo(-.08f,-.30f);
                icon.moveTo(-.38f,0);icon.lineTo(-.08f,.30f);
            }
            p.setStyle(Paint.Style.STROKE);p.setStrokeWidth(.25f);p.setColor(accent&0xffffff|0x55000000);c.drawPath(icon,p);
            p.setStrokeWidth(.143f);p.setColor(0xffedfdff);c.drawPath(icon,p);
        }
        c.restore();
        if(kick>0){if(animatedPulse)postInvalidateOnAnimation();else postInvalidateDelayed(175);}
    }
}
