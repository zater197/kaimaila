package com.kaimaila.app;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.util.AttributeSet;
import android.view.View;
import android.view.ViewGroup;
import android.widget.GridView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 房间关系舞台：把“相邻麦位 + 已确认关系”画成同一空间里的轻连接。
 * 连接只来自服务端 relationshipLinks，不根据客户端猜测关系，不改变座位点击区域。
 */
public final class RelationStageView extends View {
    private static final class Link {
        int from;
        int to;
        String type;
        Link(int from, int to, String type) { this.from = from; this.to = to; this.type = type; }
    }

    private final List<Link> links = new ArrayList<>();
    private GridView normalGrid;
    private GridView partyGrid;
    private int[] normalSeatPositions;
    private ViewGroup mainSeatSlot;
    private final Paint glow = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final int density;

    public RelationStageView(Context context, AttributeSet attrs) {
        super(context, attrs);
        density = Math.max(1, Math.round(getResources().getDisplayMetrics().density));
        setWillNotDraw(false);
        setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        glow.setStyle(Paint.Style.STROKE);
        line.setStyle(Paint.Style.STROKE);
        setAlpha(0.98f);
    }

    public void bind(ViewGroup mainSeatSlot, GridView normalGrid, GridView partyGrid) {
        this.mainSeatSlot = mainSeatSlot;
        this.normalGrid = normalGrid;
        this.partyGrid = partyGrid;
        postInvalidateDelayed(80);
    }

    public void setNormalSeatPositions(int[] positions) {
        normalSeatPositions = positions;
        invalidate();
        postInvalidateDelayed(120);
    }

    public void setLinks(JSONArray array) {
        links.clear();
        if (array != null) {
            for (int i = 0; i < array.length(); i++) {
                JSONObject x = array.optJSONObject(i);
                if (x == null) continue;
                int from = x.optInt("fromSeat", 0), to = x.optInt("toSeat", 0);
                if (from > 0 && to > 0) links.add(new Link(from, to, x.optString("type", "")));
            }
        }
        invalidate();
        postInvalidateDelayed(120);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (links.isEmpty()) return;
        int[] base = new int[2];
        getLocationOnScreen(base);
        for (Link link : links) {
            View a = seatView(link.from), b = seatView(link.to);
            if (a == null || b == null || a.getWidth() <= 0 || b.getWidth() <= 0) continue;
            float[] p1 = centerOnStage(a, base), p2 = centerOnStage(b, base);
            float dx = Math.abs(p2[0] - p1[0]);
            float bend = Math.max(dp(12), Math.min(dp(42), dx * .18f));
            path.reset();
            path.moveTo(p1[0], p1[1]);
            path.cubicTo(p1[0] + bend, p1[1], p2[0] - bend, p2[1], p2[0], p2[1]);
            int color = "cp".equals(link.type) ? Color.rgb(255, 206, 102)
                    : "brother".equals(link.type) ? Color.rgb(99, 196, 255)
                    : Color.rgb(184, 128, 255);
            glow.setColor(color);
            glow.setStrokeWidth(dp(8));
            glow.setAlpha(38);
            glow.setShadowLayer(dp(10), 0, 0, color);
            canvas.drawPath(path, glow);
            line.setColor(color);
            line.setStrokeWidth(dp(2));
            line.setAlpha(190);
            line.setShadowLayer(dp(3), 0, 0, color);
            canvas.drawPath(path, line);
            float mx = (p1[0] + p2[0]) / 2f, my = (p1[1] + p2[1]) / 2f;
            glow.setStyle(Paint.Style.FILL);
            glow.setAlpha(220);
            glow.clearShadowLayer();
            canvas.drawCircle(mx, my, dp(3), glow);
            glow.setStyle(Paint.Style.STROKE);
        }
    }

    private View seatView(int seat) {
        if (seat < 1) return null;
        if (mainSeatSlot != null && mainSeatSlot.getVisibility() == View.VISIBLE && seat == 1) {
            return mainSeatSlot.getChildCount() > 0 ? mainSeatSlot.getChildAt(0) : mainSeatSlot;
        }
        boolean party = mainSeatSlot != null && mainSeatSlot.getVisibility() == View.VISIBLE;
        GridView grid = party ? partyGrid : normalGrid;
        if (grid == null) return null;
        if (party) {
            int index = seat - 2;
            return index >= 0 && index < grid.getChildCount() ? grid.getChildAt(index) : null;
        }
        if (normalSeatPositions != null) {
            for (int i = 0; i < normalSeatPositions.length && i < grid.getChildCount(); i++) {
                if (normalSeatPositions[i] == seat) return grid.getChildAt(i);
            }
            return null;
        }
        int index = seat - 1;
        return index >= 0 && index < grid.getChildCount() ? grid.getChildAt(index) : null;
    }

    private float[] centerOnStage(View view, int[] base) {
        int[] at = new int[2]; view.getLocationOnScreen(at);
        return new float[]{at[0] - base[0] + view.getWidth() / 2f, at[1] - base[1] + view.getHeight() / 2f};
    }

    private float dp(float v) { return v * density; }
}
