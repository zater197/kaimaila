package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/**
 * 对手盘面实时小窗：画对方的 10x20 盘面摘要（每格一位数字 0-9）。
 * 白色 = 对手被攻击后垫进来的行。
 */
public class TetrisPeerView extends View {

    private final Paint pCell = new Paint();
    private final Paint crystal = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Paint pFrame = new Paint();
    private final android.text.TextPaint pText = new android.text.TextPaint();
    private final RectF rect = new RectF();

    private String peerName = "";
    private String rows = "";           // 200 位数字串，'0'=空，'1'-'7'=色块，'8'=普通锁定，'9'=白色攻击行
    private int attack = 0;             // 该对手累计送出的攻击行数
    private int peerColor = Color.GREEN;   // 该玩家的专属颜色（队伍配色）

    private static final int[] PALETTE = {
            0,                          // 占位
            Color.rgb(0, 188, 212),     // I 青
            Color.rgb(255, 214, 0),     // O 黄
            Color.rgb(156, 39, 176),    // T 紫
            Color.rgb(76, 175, 80),     // S 绿
            Color.rgb(229, 57, 53),     // Z 红
            Color.rgb(30, 100, 220),    // J 蓝
            Color.rgb(255, 145, 0),     // L 橙
            Color.rgb(150, 150, 158),   // 普通
            Color.rgb(255, 255, 255)    // 攻击行（白）
    };

    public TetrisPeerView(Context c) { super(c); init(); }
    public TetrisPeerView(Context c, AttributeSet attrs) { super(c, attrs); init(); }

    private void init() {
        pFrame.setColor(0xffbf63ff);
        pFrame.setStyle(Paint.Style.STROKE);
        pFrame.setStrokeWidth(3);
        pText.setColor(Color.WHITE);
        pText.setTextSize(10 * getResources().getDisplayMetrics().scaledDensity);
        pText.setAntiAlias(true);
    }

    public void update(String name, String boardRows) {
        this.peerName = name == null ? "" : name;
        this.rows = boardRows == null ? "" : boardRows;
        invalidate();
    }

    /** 设置该玩家的专属颜色（其所有方块用此色渲染，攻击行仍为白色） */
    public void setPlayerColor(int color) {
        this.peerColor = color;
        invalidate();
    }

    public void addAttack(int lines) {
        this.attack += lines;
        invalidate();
    }

    private boolean broken;
    private long hitAt=-1;
    private int hitColor;
    void energize(int color,long delay){
        hitColor=color;
        hitAt=android.os.SystemClock.uptimeMillis()+delay;
        postInvalidateDelayed(delay);
    }
    void stopEnergy(){hitAt=-1;invalidate();}
    void shatterInto(TetrisAttackFxView fx) {
        float label=18*getResources().getDisplayMetrics().density;
        int cols=rows.length()>300?20:10;
        float cw=Math.min((getWidth()-6f)/cols,(getHeight()-label-3)/20);
        if(cw<1)return;
        float ox=(getWidth()-cw*cols)*.5f;
        for(int i=0;i<rows.length() && i<cols*20;i++){
            int v=rows.charAt(i)-'0';
            if(v<1 || v>9)continue;
            int color=v==8?0xffdbeafa:cols==20||v>7?peerColor:TetrisActivity.COLORS[v-1];
            fx.fragment(this,ox+(i%cols+.5f)*cw,label+(i/cols+.5f)*cw,cw,color,i/cols);
        }
        broken=true;invalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        float w = getWidth(), h = getHeight();
        float labelHeight = 18 * getResources().getDisplayMetrics().density;
        float boardH = h - labelHeight - 3;                       // 顶部留名字行
        // 按收到的盘面串长度自动推断列数：200=10 列(1v1)，400=20 列(2v2 共用地盘)
        int cols = rows.length() > 300 ? 20 : 10;
        int rws = 20;
        float cw = Math.min((w-6f) / cols, boardH / rws);
        if (cw < 1f) return;
        float ox = (w - cw * cols) / 2f, oy = labelHeight;

        // 名字 + 攻击数
        pText.setColor(Color.WHITE);
        String title = android.text.TextUtils.ellipsize(peerName + " · " + attack,
                pText, Math.max(1f, w - 8), android.text.TextUtils.TruncateAt.END).toString();
        canvas.drawText(title, 4, labelHeight - 4, pText);

        // 外框
        float hBoard=oy+cw*rws,wBoard=ox+cw*cols,rad=cw*.55f;
        pCell.setColor(0xff110e29);
        canvas.drawRoundRect(ox,oy,wBoard,hBoard,rad,rad,pCell);
        pCell.setColor(0xff33234e);
        pCell.setStrokeWidth(.75f);
        for (int i = 1; i < cols; i++) canvas.drawLine(ox+i*cw, oy, ox+i*cw, oy+rws*cw, pCell);
        for (int i = 1; i < rws; i++) canvas.drawLine(ox, oy+i*cw, ox+cols*cw, oy+i*cw, pCell);
        long t=android.os.SystemClock.uptimeMillis()-hitAt;
        float live=hitAt>0 && t>=0 && t<285 ? 1-t/285f : 0;
        if(live>0)postInvalidateOnAnimation();
        int tint=ArenaCrystal.mix(0xffba81ed,hitColor,live);
        pFrame.setAntiAlias(true);pFrame.setStrokeWidth(Math.max(3,cw*.28f));
        pFrame.setColor((tint&0xffffff)|((int)(38+112*live)<<24));
        canvas.drawRoundRect(ox,oy,wBoard,hBoard,rad,rad,pFrame);
        pFrame.setStrokeWidth(Math.max(1.5f,cw*.075f));pFrame.setColor(tint);
        canvas.drawRoundRect(ox,oy,wBoard,hBoard,rad,rad,pFrame);
        pFrame.setStrokeWidth(1);pFrame.setColor(0x88eaffff);
        canvas.drawRoundRect(ox+2,oy+2,wBoard-2,hBoard-2,rad,rad,pFrame);

        if(broken)return;
        // 盘面（统一用该玩家的专属颜色渲染，攻击行白色）
        for (int y = 0; y < rws; y++) {
            for (int x = 0; x < cols; x++) {
                int i = y * cols + x;
                if (i >= rows.length()) break;
                char ch = rows.charAt(i);
                int v = ch >= '1' && ch <= '9' ? ch - '0' : 0;
                if (v == 0) continue;
                // 客户端序列化时攻击行编码为 8（TetrisActivity.serializeBoard），此处对齐
                int color = v == 8 ? 0xffdbeafa : cols == 20 || v > 7 ? peerColor : TetrisActivity.COLORS[v - 1];
                rect.set(ox + x * cw + cw*.08f, oy + y * cw + cw*.08f, ox + (x + 1) * cw - cw*.08f, oy + (y + 1) * cw - cw*.08f);
                canvas.drawBitmap(ArenaCrystal.of(color), null, rect, crystal);
            }
        }
    }
}
