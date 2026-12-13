package com.kaimaila.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.view.View;

/** Read-only attack transport. The renderer lights up only after a server attack notification. */
public final class TetrisAttackFxView extends View {
    private static final long FLIGHT=296, DECAY=174;
    private final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
    private final Path ribbon=new Path(), arc=new Path();
    private final RectF glowRect=new RectF();
    private final int[] origin=new int[2], src=new int[2], dst=new int[2];
    private final float[] launch=new float[2];
    private final Bitmap[] lights=new Bitmap[3];
    private int profile;
    private int beam, white;
    private final float dp;
    private float sx,sy,ex,ey,cx,cy,dx,dy;
    private int intensity;
    private long start=-1;

    public TetrisAttackFxView(Context c,AttributeSet a) {
        super(c,a);
        dp=getResources().getDisplayMetrics().density;
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);
        int[] tint={0xff54d8ff,0xffb55dff,0xfffc6dce};
        for(int i=0;i<tint.length;i++){
            lights[i]=Bitmap.createBitmap(80,80,Bitmap.Config.ARGB_8888);
            Paint brush=new Paint(Paint.ANTI_ALIAS_FLAG);
            brush.setShader(new RadialGradient(40,40,40,new int[]{
                    ArenaCrystal.mix(tint[i],0xffffffff,.8f),(tint[i]&0xffffff)|0xbd000000,
                    (tint[i]&0xffffff)|0x4b000000,tint[i]&0xffffff},
                    new float[]{0,.22f,.53f,1},Shader.TileMode.CLAMP));
            new Canvas(lights[i]).drawCircle(40,40,40,brush);
        }
        setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void show(View board,View target,int lines) {
        if(lines<=0 || board==null || target==null || getWidth()==0) return;
        getLocationInWindow(origin);
        board.getLocationInWindow(src);
        target.getLocationInWindow(dst);
        if(board instanceof TetrisGameView) ((TetrisGameView)board).launchPoint(launch);
        else {launch[0]=board.getWidth()*.76f; launch[1]=board.getHeight()*.72f;}
        sx=src[0]-origin[0]+launch[0];
        sy=src[1]-origin[1]+launch[1];
        ex=dst[0]-origin[0]+target.getWidth()*.64f;
        ey=dst[1]-origin[1]+Math.min(target.getHeight()*.80f,target.getWidth()*1.88f);
        cx=sx+(ex-sx)*.62f; cy=sy+12*dp;
        dx=ex-(ex-sx)*.12f; dy=ey-(sy-ey)*.02f;
        intensity=Math.min(4,lines);
        profile=lines>=4?2:lines>=2?1:0;
        beam=profile==2?0xfff75cdb:profile==1?0xffa76aff:0xff69ddff;
        white=ArenaCrystal.mix(beam,0xffffffff,.79f);
        if(target instanceof TetrisPeerView)((TetrisPeerView)target).energize(beam,FLIGHT);
        start=SystemClock.uptimeMillis();
        postInvalidateOnAnimation();
    }

    private static final int SHARD_LIMIT=640;
    private final float[] sxF=new float[SHARD_LIMIT],syF=new float[SHARD_LIMIT],vxF=new float[SHARD_LIMIT],
            vyF=new float[SHARD_LIMIT],sizeF=new float[SHARD_LIMIT],lagF=new float[SHARD_LIMIT];
    private final int[] colorF=new int[SHARD_LIMIT];
    private int fragments;
    private long finale=-1;
    private View lastFragmentBoard;
    void beginFinale() {
        start=-1;fragments=0;lastFragmentBoard=null;profile=2;
        getLocationInWindow(origin);
        finale=SystemClock.uptimeMillis();
        postInvalidateOnAnimation();
    }
    void fragment(View from,float x,float y,float size,int color,int row) {
        if(fragments>=SHARD_LIMIT)return;
        if(lastFragmentBoard!=from){from.getLocationInWindow(src);lastFragmentBoard=from;}
        int n=fragments++;
        sxF[n]=src[0]-origin[0]+x;syF[n]=src[1]-origin[1]+y;sizeF[n]=size;
        // A diagonal burst wave, then gravity carries the shards outside the grid.
        lagF[n]=Math.min(.32f,(19-row)*.012f+n%5*.016f);
        double angle=n*2.39996323;
        float spread=90f+(n%9)*20;
        vxF[n]=(float)Math.cos(angle)*spread*dp;
        vyF[n]=(-70-(n%7)*22)*dp;
        colorF[n]=color;
    }
    void stopEffect() { start=-1;finale=-1;fragments=0;lastFragmentBoard=null;invalidate(); }

    private void drawFinale(Canvas c,float seconds){
        paint.setStyle(Paint.Style.FILL);
        for(int i=0;i<fragments;i++){
            float age=seconds-lagF[i];
            if(age>=.52f)continue;
            float mixed=Math.max(0,age), k=1-mixed/.52f;
            float x=sxF[i]+vxF[i]*mixed, y=syF[i]+vyF[i]*mixed+420*dp*mixed*mixed;
            float r=sizeF[i]*.45f*(.55f+.45f*k);
            if(age>=0 && age<.085f && i%4==0)glow(c,x,y,sizeF[i]*1.45f,1-age/.085f);
            c.save();c.rotate(mixed*(i%2==0?310:-280),x,y);
            glowRect.set(x-r,y-r,x+r,y+r);
            ink(0xffffff,k);
            c.drawBitmap(ArenaCrystal.of(colorF[i]),null,glowRect,paint);
            if(age>=0 && age<.18f && i%3==0){
                ink(0xfffaf3ff,k*.8f);c.drawOval(x-r*.6f,y-r*1.5f,x+r*.6f,y-r*.65f,paint);
            }
            c.restore();
        }
    }

    private float ax(float t){float u=1-t;return u*u*u*sx+3*t*u*u*cx+3*t*t*u*dx+t*t*t*ex;}
    private float ay(float t){float u=1-t;return u*u*u*sy+3*t*u*u*cy+3*t*t*u*dy+t*t*t*ey;}
    private void ink(int rgb,float opacity) {
        paint.setColor((rgb&0xffffff)|((int)(255*Math.max(0,Math.min(1,opacity)))<<24));
    }
    private void glow(Canvas c,float x,float y,float radius,float alpha) {
        glowRect.set(x-radius,y-radius,x+radius,y+radius);
        ink(0xffffff,alpha); c.drawBitmap(lights[profile],null,glowRect,paint);
    }
    @Override protected void onDraw(Canvas c) {
        if(finale>=0){
            float seconds=(SystemClock.uptimeMillis()-finale)/1000f;
            if(seconds<.86f){drawFinale(c,seconds);postInvalidateOnAnimation();}
            else {finale=-1;fragments=0;lastFragmentBoard=null;}
            return;
        }
        if(start<0)return;
        long elapsed=SystemClock.uptimeMillis()-start;
        if(elapsed>=FLIGHT+DECAY){start=-1;return;}
        float f=Math.min(1,elapsed/(float)FLIGHT);
        float hit=Math.max(0,(elapsed-FLIGHT)/(float)DECAY);
        float head=(float)Math.pow(f,.78);
        float tail=Math.max(0,head-.51f*(1-hit));
        float alpha=1-hit;
        paint.setStyle(Paint.Style.STROKE);
        int wings=profile==0?0:profile==1?1:2;
        for(int k=-wings;k<=wings;k++) {
            Path path=k==0?ribbon:arc;
            path.reset();
            for(int i=0;i<=23;i++) {
                float q=i/23f,t=tail+(head-tail)*q;
                float twist=k*dp*(profile==2?11:7)*(float)Math.sin(Math.PI*q)*(float)Math.sin(7*t+f*3);
                float x=ax(t)+twist,y=ay(t)-twist*.49f;
                if(i==0)path.moveTo(x,y);else path.lineTo(x,y);
            }
            if(k==0) {
                paint.setStrokeWidth((13+intensity*3)*dp);ink(beam,alpha*.15f);c.drawPath(path,paint);
                paint.setStrokeWidth((5+intensity*1.28f)*dp);ink(beam,alpha*.52f);c.drawPath(path,paint);
                paint.setStrokeWidth((2+intensity*.40f)*dp);ink(white,alpha*.94f);c.drawPath(path,paint);
            } else {
                paint.setStrokeWidth(1.6f*dp);ink(k%2==0 && profile==2?0xffffca78:beam,alpha*.72f);c.drawPath(path,paint);
            }
        }
        paint.setStyle(Paint.Style.FILL);
        glow(c,ax(head),ay(head),(20+intensity*2)*dp,alpha*.86f);
        glow(c,sx,sy,19*dp,(1-f)*.57f);
        if(f>=1) {
            glow(c,ex,ey,(31+profile*11+hit*9)*dp,alpha*.96f);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(1.6f*dp);
            for(int j=0;j<=profile;j++){
                ink(j==2?0xffffc66e:white,alpha*(.92f-j*.23f));
                c.drawCircle(ex,ey,(8+hit*(25+profile*8)+j*7)*dp,paint);
            }
            paint.setStyle(Paint.Style.FILL);
        }
        for(int i=0;i<(profile==2?20:14);i++) {
            float t=head-i*.035f;
            if(t<tail)break;
            float drift=(i%2==0?1:-1)*(i%5)*dp*3;
            float x=ax(t)+drift*(1+hit),y=ay(t)+drift*.42f;
            paint.setStrokeWidth((i%3+1)*.62f*dp);
            ink(i%3==0?white:beam,alpha*(.93f-i*.037f));
            c.drawLine(x,y,x-dp*(3+i%4),y+dp*(4+i%3),paint);
        }
        postInvalidateOnAnimation();
    }
}
