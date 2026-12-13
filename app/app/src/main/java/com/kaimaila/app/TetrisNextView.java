package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/**
 * 下一个方块预览：居中绘制当前 nextType 的方块（rot 0）。
 */
public class TetrisNextView extends View {

    private int pieceType = -1;
    private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final RectF rect = new RectF();

    public TetrisNextView(Context c) { super(c); }
    public TetrisNextView(Context c, AttributeSet attrs) { super(c, attrs); }

    public void setPiece(int type) {
        pieceType = type;
        invalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        if (pieceType < 0 || pieceType >= 7) return;
        int[][] cells = TetrisActivity.SHAPES[pieceType][0];
        // 求包围盒居中
        int minX = 9, maxX = -1, minY = 9, maxY = -1;
        for (int[] c : cells) {
            minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
            minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
        }
        float cw = Math.min(getWidth() / 5f, getHeight() / 4f);
        float ox = (getWidth() - (maxX - minX + 1) * cw) / 2f - minX * cw;
        float oy = (getHeight() - (maxY - minY + 1) * cw) / 2f - minY * cw;
        p.setColor(Color.WHITE);
        for (int[] c : cells) {
            rect.set(ox + c[0] * cw + 1, oy + c[1] * cw + 1,
                    ox + (c[0] + 1) * cw - 1, oy + (c[1] + 1) * cw - 1);
            canvas.drawBitmap(ArenaCrystal.of(TetrisActivity.COLORS[pieceType]), null, rect, p);
        }
    }
}
