package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;

/**
 * 俄罗斯方块盘面绘制：自适应格子大小，画网格/已锁块/当前块/落点预览。
 * 直接读取 TetrisActivity 的游戏状态（同包，字段为包级可见）。
 */
public class TetrisGameView extends View {

    private final Paint pCell = new Paint();
    private final Paint pGrid = new Paint();
    private final Paint pGhost = new Paint();
    private final RectF rect = new RectF();
    private GestureDetector gesture;
    private TetrisActivity owner;

    public TetrisGameView(Context c) { super(c); }
    public TetrisGameView(Context c, AttributeSet attrs) { super(c, attrs); }

    public void setGesture(GestureDetector g) { gesture = g; }
    public void setOwner(TetrisActivity o) { owner = o; }

    public float cellW() { return Math.min(getWidth() / (float) TetrisActivity.COLS, getHeight() / (float) TetrisActivity.ROWS); }

    @Override protected void onDraw(Canvas canvas) {
        if (owner == null) return;
        TetrisActivity g = owner;
        float cw = cellW();
        float ox = (getWidth() - cw * TetrisActivity.COLS) / 2f, oy = (getHeight() - cw * TetrisActivity.ROWS) / 2f;

        // 背景与网格
        pGrid.setColor(Color.rgb(28, 32, 38));
        canvas.drawRect(ox, oy, ox + cw * TetrisActivity.COLS, oy + cw * TetrisActivity.ROWS, pGrid);
        pGrid.setColor(Color.rgb(45, 50, 60));
        pGrid.setStrokeWidth(1);
        pGrid.setStyle(Paint.Style.STROKE);
        for (int x = 0; x <= TetrisActivity.COLS; x++) canvas.drawLine(ox + x * cw, oy, ox + x * cw, oy + cw * TetrisActivity.ROWS, pGrid);
        for (int y = 0; y <= TetrisActivity.ROWS; y++) canvas.drawLine(ox, oy + y * cw, ox + cw * TetrisActivity.COLS, oy + y * cw, pGrid);
        pGrid.setStyle(Paint.Style.FILL);

            // 已锁定块（8 = 对面攻击垫进来的行，白色；普通块用我的专属队伍色）
            // animating 时满行闪烁：flashWhite=true 画白色高亮，否则画半透明暗块（闪烁节奏由 Activity 控制）
            for (int y = 0; y < TetrisActivity.ROWS; y++) {
                boolean clearing = g.animating && g.clearingRows.contains(y);
                if (clearing && g.flashWhite) {
                    // 整行白色光板
                    pCell.setColor(Color.WHITE);
                    rect.set(ox, oy + y * cw + 1, ox + cw * TetrisActivity.COLS - 1, oy + (y + 1) * cw - 1);
                    canvas.drawRoundRect(rect, 4, 4, pCell);
                    continue;
                }
                for (int x = 0; x < TetrisActivity.COLS; x++) {
                    int v = g.board[y][x];
                    if (v == 0) continue;
                    if (clearing) {
                        pCell.setColor(Color.argb(70, 255, 255, 255));   // 闪烁暗态：残影
                    } else {
                        pCell.setColor(v == 8 ? Color.WHITE
                                : TetrisActivity.PLAYER_COLORS[g.myColorIdx % TetrisActivity.PLAYER_COLORS.length]);
                    }
                    rect.set(ox + x * cw + 1, oy + y * cw + 1, ox + (x + 1) * cw - 1, oy + (y + 1) * cw - 1);
                    canvas.drawRoundRect(rect, 4, 4, pCell);
                }
            }

        // 当前方块 + 落点预览（消行动画期间不画，避免残影叠在闪烁行上）
        if (g.curType >= 0 && g.running && !g.dead && !g.animating) {
            int gy = g.curY;
            while (!g.collides(g.curType, g.curRot, g.curX, gy + 1)) gy++;
            for (int[] c : TetrisActivity.SHAPES[g.curType][g.curRot]) {
                int gx = g.curX + c[0], gyy = gy + c[1];
                if (gyy >= 0) {
                    pGhost.setColor(Color.argb(60, 255, 255, 255));
                    rect.set(ox + gx * cw + 1, oy + gyy * cw + 1, ox + (gx + 1) * cw - 1, oy + (gyy + 1) * cw - 1);
                    canvas.drawRoundRect(rect, 4, 4, pGhost);
                }
                int bx = g.curX + c[0], by = g.curY + c[1];
                if (by >= 0) {
                    pCell.setColor(TetrisActivity.COLORS[g.curType]);
                    rect.set(ox + bx * cw + 1, oy + by * cw + 1, ox + (bx + 1) * cw - 1, oy + (by + 1) * cw - 1);
                    canvas.drawRoundRect(rect, 4, 4, pCell);
                }
            }
        }
    }

    @Override public boolean onTouchEvent(MotionEvent e) {
        return gesture != null && gesture.onTouchEvent(e);
    }
}
