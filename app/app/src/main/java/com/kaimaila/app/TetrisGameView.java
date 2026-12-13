package com.kaimaila.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.util.SparseArray;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;

/** Native playfield: VFX are time-based and never change the board or the input loop. */
public class TetrisGameView extends View {
    private static final int ICE = 0xff41dbff, GOLD = 0xffffbe46;
    private static final long DROP_MS = 290;
    static final long CLEAR_MS = 272;
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint ghost = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path bracket = new Path();
    private final RectF box = new RectF(), tile = new RectF();
    private final SparseArray<Bitmap> glows = new SparseArray<>();
    private float hitColumn = 5f, hitRow = 18f;
    private final Path shards = new Path();
    private final int[] trailsX = new int[4], trailsY = new int[4];
    private int trailDistance, trailColor;
    private long dropAt = -1, clearAt = -1, eventAt = -1;
    private int eventColor, clearCount, reactionColor, moveType=-1, moveRot, moveX, moveY;
    private float clearColumn, clearRow;
    private long countAt=-1, moveAt=-1, contactAt=-1, reactionAt=-1;
    private String reward="", rewardDetail="";
    private int reactionKind;
    void reward(String label,String detail,int color,int kind){
        reward=label;rewardDetail=detail;reactionColor=color;reactionKind=kind;
        reactionAt=SystemClock.uptimeMillis();invalidate();
    }
    private Shader field;
    private float fieldX=-1, fieldY=-1, fieldRight=-1, fieldBottom=-1;
    private android.graphics.Typeface numeral=android.graphics.Typeface.create("sans-serif-condensed",android.graphics.Typeface.BOLD_ITALIC);
    private final Paint type = new Paint(Paint.ANTI_ALIAS_FLAG);

    void showEvent(int color) {
        eventColor=color;
        eventAt=SystemClock.uptimeMillis(); invalidate();
    }
    void launchPoint(float[] xy) {
        float w=cellW();
        int cols=owner==null ? TetrisActivity.COLS : owner.cols;
        xy[0]=(getWidth()-w*cols)/2+hitColumn*w;
        xy[1]=(getHeight()-w*TetrisActivity.ROWS)/2+hitRow*w;
    }

    private void glow(Canvas canvas,float cx,float cy,float rx,float ry,int color,float opacity) {
        if (opacity<=0) return;
        Bitmap b=glows.get(color);
        if (b==null) {
            b=Bitmap.createBitmap(80,80,Bitmap.Config.ARGB_8888);
            Paint brush=new Paint(Paint.ANTI_ALIAS_FLAG);
            brush.setShader(new RadialGradient(40,40,40,new int[]{
                    alpha(color,.95f),alpha(color,.48f),alpha(color,.13f),alpha(color,0)},
                    new float[]{0,.20f,.52f,1},Shader.TileMode.CLAMP));
            new Canvas(b).drawCircle(40,40,40,brush);
            glows.put(color,b);
        }
        tile.set(cx-rx,cy-ry,cx+rx,cy+ry);
        p.setColor(Color.WHITE); p.setAlpha((int)(Math.min(1,opacity)*255));
        canvas.drawBitmap(b,null,tile,p);
        p.setAlpha(255);
    }
    private float dashCell = -1;
    private GestureDetector gesture;
    private TetrisActivity owner;

    public TetrisGameView(Context c) { super(c); }
    public TetrisGameView(Context c, AttributeSet attrs) { super(c, attrs); }
    public void setGesture(GestureDetector g) { gesture = g; }
    public void setOwner(TetrisActivity o) { owner = o; }

    public float cellW() {
        int cols = owner == null ? TetrisActivity.COLS : owner.cols;
        return Math.max(0f, Math.min((getWidth() - 15f) / cols,
                (getHeight() - 15f) / TetrisActivity.ROWS));
    }

    void showDrop(int type, int rot, int x, int y, int distance) {
        if (distance < 1 || type < 0 || (owner == null || !owner.motionEnabled())) return;
        int[][] shape = TetrisActivity.SHAPES[type][rot];
        for (int i = 0; i < 4; i++) {
            trailsX[i] = x + shape[i][0];
            trailsY[i] = y + shape[i][1];
        }
        trailColor = TetrisActivity.COLORS[type];
        trailDistance = Math.min(9, distance);
        hitColumn = (trailsX[0]+trailsX[1]+trailsX[2]+trailsX[3])*.25f+.5f;
        hitRow = Math.max(Math.max(trailsY[0],trailsY[1]),Math.max(trailsY[2],trailsY[3]))+.55f;
        dropAt = SystemClock.uptimeMillis();
        postInvalidateOnAnimation();
    }

    private boolean broken;
    void shatterInto(TetrisAttackFxView fx) {
        if (owner==null) return;
        float w=cellW(),x=(getWidth()-w*owner.cols)*.5f,y=(getHeight()-w*TetrisActivity.ROWS)*.5f;
        if(w<1)return;
        for(int r=0;r<TetrisActivity.ROWS;r++) for(int col=0;col<owner.cols;col++){
            int v=owner.board[r][col];
            if(v<1 || v>8)continue;
            int color=v==8?0xffdce6f2:owner.cols==TetrisActivity.COLS_2V2
                    ?TetrisActivity.PLAYER_COLORS[owner.myColorIdx%TetrisActivity.PLAYER_COLORS.length]
                    :TetrisActivity.COLORS[v-1];
            fx.fragment(this,x+(col+.5f)*w,y+(r+.5f)*w,w,color,r);
        }
        broken=true;invalidate();
    }

    void moveTrail(int type,int rot,int x,int y) {
        if (owner==null || !owner.motionEnabled() || type<0) return;
        moveType=type;moveRot=rot;moveX=x;moveY=y;
        moveAt=SystemClock.uptimeMillis();
    }

    void contact(int type,int rot,int x,int y) {
        moveAt=-1;
        int[][] cells=TetrisActivity.SHAPES[type][rot];
        hitColumn=x+.5f+(cells[0][0]+cells[1][0]+cells[2][0]+cells[3][0])*.25f;
        hitRow=y+.55f+Math.max(Math.max(cells[0][1],cells[1][1]),Math.max(cells[2][1],cells[3][1]));
        trailColor=TetrisActivity.COLORS[type];
        contactAt=SystemClock.uptimeMillis();
    }

    void showClear() {
        clearAt=SystemClock.uptimeMillis();
        countAt=clearAt;
        clearCount=owner.clearingRows.size();
        clearColumn=hitColumn;
        int row=owner.clearingRows.get(0);
        for (int r:owner.clearingRows) if(Math.abs(r+.5f-hitRow)<Math.abs(row+.5f-hitRow)) row=r;
        clearRow=hitRow=row+.5f;
        invalidate();
    }

    private void drawTile(Canvas c, float x, float y, float w, int color) {
        float gap = Math.max(.6f, w * .045f);
        tile.set(x + gap, y + gap, x + w - gap, y + w - gap);
        p.setColor(Color.WHITE);
        c.drawBitmap(ArenaCrystal.of(color), null, tile, p);
    }

    private static int alpha(int color, float strength) {
        return (color & 0x00ffffff) | ((int)(255 * Math.max(0, Math.min(1, strength))) << 24);
    }

    @Override protected void onDraw(Canvas c) {
        TetrisActivity g = owner;
        float w = cellW();
        if (g == null || w < 1f) return;
        float x = (getWidth() - w * g.cols) / 2f, y = (getHeight() - w * TetrisActivity.ROWS) / 2f;
        float right = x + w * g.cols, bottom = y + w * TetrisActivity.ROWS;
        long now = SystemClock.uptimeMillis();
        boolean motion=g.motionEnabled();
        float beat=eventAt<0?1:Math.min(1,(now-eventAt)/500f);
        float reaction=reactionAt<0?1:(now-reactionAt)/750f;
        float sweep=clearAt<0?1:Math.min(1,(now-clearAt)/(float)CLEAR_MS);
        float pulse=motion?Math.max(Math.max(1-beat,(1-sweep)*.95f),reaction<.68f?(1-reaction/.68f)*.64f:0):0;
        int rim=beat<1?eventColor:reaction<.68f?reactionColor:GOLD;
        int frameTint=ArenaCrystal.mix(ICE,rim,pulse*.93f);
        c.save();
        if (pulse>0) c.translate((float)Math.sin((1-Math.min(beat,sweep))*18)*w*.135f*pulse,
                (float)Math.sin((1-Math.min(beat,sweep))*11)*w*.082f*pulse);
        box.set(x - 2, y - 2, right + 2, bottom + 2);
        p.setColor(0xff101d39);
        c.drawRoundRect(box, 8, 8, p);
        if (x!=fieldX || y!=fieldY || right!=fieldRight || bottom!=fieldBottom) {
            fieldX=x;fieldY=y;fieldRight=right;fieldBottom=bottom;
            field=new LinearGradient(x,y,right,bottom,new int[]{0xff153449,0xff070f22,0xff16102e},
                    new float[]{0,.47f,1},Shader.TileMode.CLAMP);
        }
        p.setShader(field);
        c.drawRect(x,y,right,bottom,p);
        p.setShader(null);
        p.setColor(0x3846d3ff);
        c.drawRect(x,y,x+w*.16f,bottom,p);
        p.setColor(0x5fba55fb);
        c.drawRect(right-w*.16f,y,right,bottom,p);
        p.setColor(0x73456691);
        p.setStrokeWidth(1f);
        for (int i = 1; i < g.cols; i++) c.drawLine(x + i*w, y, x + i*w, bottom, p);
        for (int i = 1; i < TetrisActivity.ROWS; i++) c.drawLine(x, y + i*w, right, y + i*w, p);

        c.save();
        c.clipRect(x, y, right, bottom);
        // Keep 2v2 squad colors on the shared field; use true piece colors in other rooms.
        for (int row = 0; row < TetrisActivity.ROWS; row++) for (int col = 0; col < g.cols; col++) {
            int v = broken ? 0 : g.board[row][col];
            if (v < 1 || v > 8) continue;
            int color = v == 8 ? 0xffdce6f2 : g.cols == TetrisActivity.COLS_2V2
                    ? TetrisActivity.PLAYER_COLORS[g.myColorIdx % TetrisActivity.PLAYER_COLORS.length]
                    : TetrisActivity.COLORS[v - 1];
            drawTile(c, x + col*w, y + row*w, w, color);
        }

        float drop = dropAt < 0 ? 1f : (now - dropAt)/(float) DROP_MS;
        if (drop < 1 && g.running && !g.dead && g.motionEnabled()) {
            float lifetime=(1-drop);
            float dx=x+hitColumn*w, dy=y+hitRow*w;
            glow(c,dx,dy-w*trailDistance*.42f,w*1.75f,w*(2+trailDistance*.56f),trailColor,lifetime*.95f);
            glow(c,dx,dy,w*1.55f,w*1.42f,ICE,lifetime*.73f);
            for (int i=0;i<4;i++) for (int j=trailDistance;j>=1;j--) {
                float tx=x+(trailsX[i]+.5f)*w, ty=y+(trailsY[i]-j+.5f)*w;
                float opacity=lifetime*(1f-j/(trailDistance+1f));
                p.setColor(Color.WHITE); p.setAlpha((int)(155*opacity));
                tile.set(tx-w*.43f,ty-w*.46f,tx+w*.43f,ty+w*.46f);
                c.drawBitmap(ArenaCrystal.of(trailColor),null,tile,p);
                p.setColor(alpha(trailColor,.32f*opacity));
                c.drawRoundRect(tx-w*.43f,ty-w*.49f,tx+w*.43f,ty+w*.49f,w*.10f,w*.10f,p);
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(Math.max(1,w*.043f));
                p.setColor(alpha(0xffcbfbff,.83f*opacity));
                c.drawRoundRect(tx-w*.39f,ty-w*.46f,tx+w*.39f,ty+w*.46f,w*.10f,w*.10f,p);
                p.setStyle(Paint.Style.FILL);
            }
        }

        float drag=moveAt<0?1:(now-moveAt)/130f;
        if (drag<1 && motion && g.running && !g.dead && !g.animating && moveType==g.curType) {
            int tint=TetrisActivity.COLORS[moveType];
            for(int[] cell:TetrisActivity.SHAPES[moveType][moveRot]) {
                float mx=x+(moveX+cell[0])*w, my=y+(moveY+cell[1])*w;
                glow(c,mx+w*.5f,my+w*.5f,w*.75f,w*.78f,tint,(1-drag)*.25f);
                for(int k=0;k<2;k++) {
                    float v=k*.30f;
                    float xx=mx+(g.curX-moveX)*w*v, yy=my+(g.curY-moveY)*w*v;
                    tile.set(xx+w*.075f,yy+w*.075f,xx+w*.925f,yy+w*.925f);
                    p.setColor(Color.WHITE);p.setAlpha((int)((k==0?109:61)*(1-drag)));
                    c.drawBitmap(ArenaCrystal.of(tint),null,tile,p);
                }
            }
            p.setAlpha(255);
        }

        if (g.curType >= 0 && g.running && !g.dead && !g.animating) {
            int gy = g.curY;
            while (!g.collides(g.curType, g.curRot, g.curX, gy + 1)) gy++;
            int[][] cells = TetrisActivity.SHAPES[g.curType][g.curRot];
            if (dashCell != w) {
                ghost.setStyle(Paint.Style.STROKE);
                ghost.setStrokeWidth(Math.max(1.1f, w*.07f));
                ghost.setPathEffect(new DashPathEffect(new float[]{w*.22f, w*.12f}, 0));
                dashCell = w;
            }
            ghost.setColor(0xaad7f5ff);
            if (gy != g.curY) for (int[] cell : cells) {
                float gx = x + (g.curX + cell[0])*w, yy = y + (gy + cell[1])*w;
                c.drawRoundRect(gx + w*.08f, yy + w*.08f, gx + w*.92f, yy + w*.92f,
                        w*.15f, w*.15f, ghost);
            }
            for (int[] cell : cells)
                drawTile(c, x+(g.curX+cell[0])*w, y+(g.curY+cell[1])*w, w, TetrisActivity.COLORS[g.curType]);
        }

        if (g.animating && g.running && !g.dead && sweep < 1 && motion) {
            float fx=x+clearColumn*w, fy=y+clearRow*w;
            float a=1-sweep;
            float blast=(float)Math.pow(a,.68);
            float extent=(right-x)*Math.min(1,.22f+sweep*2.75f);
            for (int row:g.clearingRows) {
                float cy=y+(row+.5f)*w;
                float l=Math.max(x,fx-extent), r=Math.min(right,fx+extent);
                for(int j=0;j<5;j++) glow(c,l+(r-l)*j*.25f,cy,w*2.1f,w*.84f,0xffff8c1a,blast*.34f);
                p.setStrokeCap(Paint.Cap.ROUND);
                p.setStrokeWidth(w*.32f); p.setColor(alpha(0xffff910f,.43f*blast));
                c.drawLine(l,cy,r,cy,p);
                p.setStrokeWidth(w*.095f); p.setColor(alpha(0xffffd17b,.78f*blast));
                c.drawLine(l,cy,r,cy,p);
                p.setStrokeWidth(Math.max(1.4f,w*.040f)); p.setColor(alpha(0xffffedb5,blast*.67f));
                c.drawLine(l,cy,r,cy,p);
            }
            glow(c,fx,fy,w*(2.95f+sweep*.85f),w*(2.4f+sweep*.95f),0xffff912b,blast*.95f);
            glow(c,fx,fy,w*.95f,w*.88f,0xffffefba,blast);
            for(int i=0;i<(clearCount>=4?56:38);i++) {
                double angle=i*2.3999632297;
                float vx=(float)Math.cos(angle), vy=(float)Math.sin(angle);
                float dist=w*(.25f+(i%6)*.14f+sweep*(1.6f+i%7*.93f));
                float px=fx+vx*dist, py=fy+vy*dist;
                p.setColor(alpha(i%4==0?0xffffffe8:0xffffae45,blast*(.57f+i%3*.2f)));
                p.setStrokeWidth(Math.max(1.0f,w*(.026f+(i%4)*.010f)));
                c.drawLine(px,py,px-vx*w*(.20f+i%6*.17f),py-vy*w*(.20f+i%6*.17f),p);
                if(i%4==0) {
                    shards.reset();
                    shards.moveTo(px,py); shards.lineTo(px+w*.25f,py-w*.12f);
                    shards.lineTo(px+w*.14f,py+w*.19f); shards.close();
                    c.drawPath(shards,p);
                }
            }
            p.setStrokeCap(Paint.Cap.BUTT);
        }
        // Single localized star at the contact point, not a full-screen strobe.
        float contact=contactAt<0?1:(now-contactAt)/142f;
        if (motion && (sweep < 1 || contact < 1) && g.running && !g.dead) {
            float fx=x+hitColumn*w, fy=y+hitRow*w;
            float hot=Math.max(sweep<1?(float)Math.pow(1-sweep,.54):0,(1-contact)*.72f);
            int tint=sweep<1 ? 0xffffbd59 : trailColor;
            glow(c,fx,fy,w*2.1f,w*1.64f,tint,hot);
            for (int i=0;i<8;i++) {
                double th=i*Math.PI/4-.14;
                float vx=(float)Math.cos(th),vy=(float)Math.sin(th), length=w*(i%2==0?2.14f:1.12f);
                shards.reset();shards.moveTo(fx+vx*length,fy+vy*length);
                shards.lineTo(fx-vy*w*.13f,fy+vx*w*.13f);
                shards.lineTo(fx-vx*w*.13f,fy-vy*w*.13f);
                shards.lineTo(fx+vy*w*.13f,fy-vx*w*.13f);shards.close();
                p.setColor(alpha(i%2==0?0xfffff1c9:tint,hot));c.drawPath(shards,p);
            }
            glow(c,fx,fy,w*.86f,w*.77f,0xfffff6d9,hot);
            p.setColor(alpha(0xfffffff1,hot));c.drawCircle(fx,fy,w*.14f,p);
            p.setColor(alpha(0xfffffff1,hot*.90f));c.drawOval(fx-w*.43f,fy-w*.055f,fx+w*.43f,fy+w*.055f,p);
        }
        c.restore();

        float countAge=countAt<0?1:(now-countAt)/665f;
        if(countAge<1 && g.running && !g.dead) {
            float px=Math.max(x+w*1.4f,Math.min(right-w*1.4f,x+clearColumn*w));
            float py=Math.max(y+w*2.1f,y+clearRow*w-w*(1.30f+(motion?countAge*1.6f:0)));
            float scale=motion?1+Math.max(0,.22f-countAge)*1.55f:1;
            float strength=motion?Math.min(1,(1-countAge)*3.5f):1;
            drawCallout(c,"+"+clearCount,px,py,w*1.52f*scale,0xffffc470,strength);
        }

        if(reaction<1 && g.running && !g.dead){
            float amount=motion?Math.min(1,(1-reaction)*3):1;
            float px=(x+right)*.5f, py=y+w*(reactionKind==2?6.5f:4.0f);
            if(motion){
                glow(c,px,py-w*.3f,w*3.38f,w*1.90f,reactionColor,amount*.70f);
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(Math.max(1,w*.05f));
                p.setColor(alpha(reactionColor,amount*(1-reaction)*.8f));
                float rr=w*(.60f+reaction*2.26f);
                c.drawOval(px-rr*1.62f,py-w*.40f-rr*.44f,px+rr*1.62f,py-w*.40f+rr*.44f,p);
                p.setStyle(Paint.Style.FILL);
                for(int i=0;i<10;i++){
                    double t=i*2.39996323;
                    float dx=(float)Math.cos(t),dy=(float)Math.sin(t);
                    float sp=w*(.72f+reaction*3.02f+i%3*.23f);
                    float cx=px+dx*sp,cy=py-w*.4f+dy*sp*.52f;
                    p.setStrokeWidth(w*.045f);
                    p.setColor(alpha(i%3==0?0xfffbfdff:reactionColor,amount*.9f));
                    c.drawLine(cx,cy,cx-dx*w*.36f,cy-dy*w*.20f,p);
                }
            }
            drawCallout(c,reward,px,py,w*(reactionKind==2?.76f:.95f),reactionColor,amount);
            if(!rewardDetail.isEmpty()) drawCallout(c,rewardDetail,px,py+w*.77f,w*.53f,reactionColor,amount);
        }
        p.setStyle(Paint.Style.STROKE);
        float radius=Math.max(6,w*.22f);
        p.setColor(alpha(frameTint,.15f+pulse*.21f));p.setStrokeWidth(Math.min(12,w*.33f));
        c.drawRoundRect(box,radius,radius,p);
        p.setColor(alpha(frameTint,.67f+pulse*.28f));p.setStrokeWidth(Math.max(1.5f,w*.062f));
        c.drawRoundRect(box,radius,radius,p);
        box.inset(3,3);
        p.setColor(alpha(0xffe8ffff,.38f+pulse*.40f));p.setStrokeWidth(1);
        c.drawRoundRect(box,radius,radius,p);
        p.setStyle(Paint.Style.FILL);
        for (int side = 0; side < 4; side++) {
            float ax = side % 2 == 0 ? x : right, ay = side < 2 ? y : bottom;
            float xx = side % 2 == 0 ? 1 : -1, yy = side < 2 ? 1 : -1;
            float len = Math.max(10, w*.80f);
            bracket.reset();
            bracket.moveTo(ax-xx*5, ay+yy*len);
            bracket.lineTo(ax-xx*5, ay+yy*4);
            bracket.lineTo(ax+xx*4, ay-yy*5);
            bracket.lineTo(ax+xx*len, ay-yy*5);
            bracket.lineTo(ax+xx*len, ay+yy*2);
            bracket.lineTo(ax+xx*4, ay+yy*2);
            bracket.lineTo(ax+xx*2, ay+yy*4);
            bracket.lineTo(ax+xx*2, ay+yy*len);
            bracket.close();
            p.setColor(ArenaCrystal.mix(frameTint,0xfff6faff,.34f));
            c.drawPath(bracket, p);
        }
        p.setStrokeWidth(2.5f);
        p.setColor(frameTint);
        c.drawLine(x+5, y-2, x+w*2.2f, y-2, p);
        c.drawLine(right-w*2.2f, bottom+2, right-5, bottom+2, p);
        c.restore();
        if (motion && (beat<1 || g.running && !g.dead && (countAge<1 || reaction<1 || drag<1 || contact<1 || drop<1 || sweep<1))) {
            postInvalidateOnAnimation();
        } else if (!motion && g.running && !g.dead) {
            long left=Math.min(countAge<1?665-(now-countAt):Long.MAX_VALUE,reaction<1?750-(now-reactionAt):Long.MAX_VALUE);
            if(left<Long.MAX_VALUE)postInvalidateDelayed(Math.max(1,left));
        }
    }

    private void drawCallout(Canvas c,String text,float x,float y,float size,int color,float a) {
        glow(c,x,y-size*.39f,size*1.25f,size*.89f,color,a*.66f);
        type.setTypeface(numeral);
        type.setTextAlign(Paint.Align.CENTER);
        type.setTextSize(size);
        type.setStyle(Paint.Style.STROKE);
        type.setStrokeJoin(Paint.Join.ROUND);
        type.setStrokeWidth(size*.17f);
        type.setColor(alpha(ArenaCrystal.mix(color,0xff140b2a,.72f),a));
        c.drawText(text,x,y,type);
        type.setStrokeWidth(size*.058f);
        type.setColor(alpha(color,a));
        c.drawText(text,x,y,type);
        type.setStyle(Paint.Style.FILL);
        type.setColor(alpha(ArenaCrystal.mix(color,0xffffffef,.77f),a));
        c.drawText(text,x,y,type);
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        return gesture != null && gesture.onTouchEvent(e);
    }
}
