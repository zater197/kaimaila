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
    private final Paint pFrame = new Paint();
    private final Paint pText = new Paint();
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
        pFrame.setColor(Color.argb(200, 96, 72, 150));
        pFrame.setStyle(Paint.Style.STROKE);
        pFrame.setStrokeWidth(3);
        pText.setColor(Color.WHITE);
        pText.setTextSize(26);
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

    @Override protected void onDraw(Canvas canvas) {
        float w = getWidth(), h = getHeight();
        float boardH = h - 40;                       // 顶部留名字行
        float cw = Math.min(w / 10f, boardH / 20f);
        float ox = (w - cw * 10) / 2f, oy = 40;

        // 名字 + 攻击数
        pText.setColor(Color.WHITE);
        canvas.drawText(peerName + " ⚔" + attack, 8, 28, pText);

        // 外框
        canvas.drawRect(ox, oy, ox + cw * 10, oy + cw * 20, pFrame);

        // 盘面（统一用该玩家的专属颜色渲染，攻击行白色）
        int cols = 10, rws = 20;
        for (int y = 0; y < rws; y++) {
            for (int x = 0; x < cols; x++) {
                int i = y * cols + x;
                if (i >= rows.length()) break;
                char ch = rows.charAt(i);
                int v = ch >= '1' && ch <= '9' ? ch - '0' : 0;
                if (v == 0) continue;
                pCell.setColor(v == 9 ? Color.WHITE : peerColor);
                rect.set(ox + x * cw + 1, oy + y * cw + 1, ox + (x + 1) * cw - 1, oy + (y + 1) * cw - 1);
                canvas.drawRect(rect, pCell);
            }
        }
    }
}
