package com.kaimaila.app;

import android.graphics.*;
import android.util.SparseArray;

/** Cached cut-crystal tile shared by all three board renderers. No per-tile shader allocation. */
final class ArenaCrystal {
    private static final SparseArray<Bitmap> CACHE = new SparseArray<>();
    static int mix(int a,int b,float t) {
        return Color.rgb((int)(Color.red(a)+(Color.red(b)-Color.red(a))*t),
                (int)(Color.green(a)+(Color.green(b)-Color.green(a))*t),
                (int)(Color.blue(a)+(Color.blue(b)-Color.blue(a))*t));
    }
    static Bitmap of(int color) {
        Bitmap bitmap=CACHE.get(color);
        if(bitmap!=null) return bitmap;
        bitmap=Bitmap.createBitmap(84,84,Bitmap.Config.ARGB_8888);
        Canvas c=new Canvas(bitmap);
        Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
        Path path=new Path();
        int pale=mix(color,0xffeaffff,.68f), deep=mix(color,0xff04091d,.60f);
        // Outer ambient occlusion, polished perimeter, then refractive gel under the pane.
        p.setColor(0xa4070b21); c.drawRoundRect(2,4,82,83,13,13,p);
        p.setShader(new LinearGradient(6,3,72,81,new int[]{0xfff6ffff,pale,color,deep,pale},
                new float[]{0,.22f,.44f,.78f,1},Shader.TileMode.CLAMP));
        c.drawRoundRect(2,2,82,80,13,13,p);
        p.setShader(new LinearGradient(9,5,67,79,new int[]{pale,mix(color,Color.WHITE,.28f),
                mix(color,0xff182b65,.35f),deep,mix(color,0xfff4e7ff,.43f)},
                new float[]{0,.21f,.55f,.78f,1},Shader.TileMode.CLAMP));
        c.drawRoundRect(5,5,79,77,11,11,p);
        p.setShader(null);
        facet(c,p,path,0x64ffffff,9,9,72,8,64,20,20,18);
        facet(c,p,path,0x5b05091b,74,12,77,68,65,59,64,20);
        facet(c,p,path,0x58ffffff,11,16,20,18,19,59,8,68);
        facet(c,p,path,0x760a1833,10,70,19,59,65,59,75,69,69,75,15,75);
        p.setShader(new RadialGradient(51,57,38,new int[]{0x8cc6faff,0x50cffbff,0x000c2453},null,Shader.TileMode.CLAMP));
        c.drawRoundRect(18,15,66,64,8,8,p);
        p.setShader(new LinearGradient(0,11,0,42,new int[]{0x8affffff,0x12ffffff,0x00ffffff},null,Shader.TileMode.CLAMP));
        c.drawRoundRect(9,8,75,42,11,11,p);
        p.setShader(null);
        p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(1.35f);
        p.setColor(0x72ddf9ff);c.drawRoundRect(17,17,66,62,7,7,p);
        p.setColor(0xd9ffffff);
        c.drawArc(6,6,29,29,183,85,false,p); c.drawLine(18,6,62,6,p);
        p.setColor(0x9ce1faff);
        c.drawArc(54,53,78,77,0,86,false,p);c.drawLine(34,76,66,76,p);
        p.setStyle(Paint.Style.FILL);p.setColor(0xaaffffff);c.drawOval(13,11,38,15,p);
        CACHE.put(color,bitmap);
        return bitmap;
    }
    private static void facet(Canvas c,Paint p,Path path,int color,float... xy){
        path.reset();path.moveTo(xy[0],xy[1]);
        for(int i=2;i<xy.length;i+=2)path.lineTo(xy[i],xy[i+1]);
        path.close();p.setColor(color);c.drawPath(path,p);
    }
}
