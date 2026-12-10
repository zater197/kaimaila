package com.kaimaila.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.View;
import android.view.animation.AlphaAnimation;
import android.view.animation.Animation;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.Random;

/**
 * 多人俄罗斯方块对战（1v1 / 2v2 / 混战）。
 * 参考专业对战 App 布局：
 *  - 顶部：我方/敌方头像（名字+专属颜色标记）| VS 攻击条 | 倒计时
 *  - 中部：自己大盘 + 右侧对手实时小窗 + 下一个方块预览
 *  - 底部：五键 ← → ↓(软降按住连发) ↻(旋转) ⇓(硬降)
 *  - 危险：堆到高处时屏幕边缘红光闪烁
 * 规则：消1行不攻击、2→1、3→2、4→4；白色为对手攻来的垃圾行；队伍制只打敌方。
 */
public class TetrisActivity extends AppCompatActivity implements Net.Listener, Net.SessionListener {

    // ---------------- 盘面常量 ----------------
    static final int COLS = 10, ROWS = 20;          // 默认（1v1/混战）列数
    static final int COLS_2V2 = 20;                 // 2v2 共用地盘：格子翻倍
    private static final int[] ATTACK = {0, 0, 1, 2, 4};   // 消 n 行产生的垃圾行数
    private static final int[] SCORE_ADD = {0, 100, 300, 500, 800};
    private static final int MATCH_SECONDS = 300;          // 对战时长 5 分钟（显示用）

    /** 玩家专属色：蓝/红/黄/绿（左队蓝红，右队黄绿，与参考图一致） */
    static final int[] PLAYER_COLORS = {
            Color.rgb(33, 150, 243),    // 0 蓝
            Color.rgb(239, 83, 80),     // 1 红
            Color.rgb(255, 235, 59),    // 2 黄
            Color.rgb(102, 187, 106)    // 3 绿
    };

    // 7 种方块的 4 种旋转，预生成 cell 坐标。shapes[type][rot] = int[n][2] {x,y}
    static final int[][][][] SHAPES = buildShapes();
    static final int[] COLORS = {
            Color.rgb(0, 200, 255),   // I 青
            Color.rgb(255, 220, 0),   // O 黄
            Color.rgb(180, 0, 255),   // T 紫
            Color.rgb(0, 230, 118),   // S 绿
            Color.rgb(255, 61, 61),   // Z 红
            Color.rgb(33, 110, 253),  // J 蓝
            Color.rgb(255, 152, 0)    // L 橙
    };

    private static int[][][][] buildShapes() {
        int[][][] base = {
                {{0,1},{1,1},{2,1},{3,1}},          // I
                {{1,0},{2,0},{1,1},{2,1}},          // O
                {{1,0},{0,1},{1,1},{2,1}},          // T
                {{1,1},{2,1},{0,2},{1,2}},          // S（y 向下为正）
                {{0,1},{1,1},{1,2},{2,2}},          // Z
                {{1,0},{1,1},{0,2},{1,2}},          // J
                {{1,0},{1,1},{1,2},{2,2}}           // L
        };
        int[][][][] out = new int[7][4][][];
        for (int t = 0; t < 7; t++) {
            int[][] cur = base[t];
            for (int r = 0; r < 4; r++) {
                out[t][r] = cur;
                cur = rotate(cur);
            }
        }
        return out;
    }

    private static int[][] rotate(int[][] cells) {
        int max = 0;
        for (int[] c : cells) max = Math.max(max, Math.max(c[0], c[1]));
        int box = max + 1 == 4 ? 4 : 3;
        int[][] out = new int[cells.length][2];
        for (int i = 0; i < cells.length; i++) {
            out[i][0] = box - 1 - cells[i][1];
            out[i][1] = cells[i][0];
        }
        return out;
    }

    // ---------------- 游戏状态 ----------------
    /** 当前列数：1v1/ffa=10，2v2=20（两人共用地盘、格子翻倍）。board 按最大列分配 */
    int cols = COLS;
    final int[][] board = new int[ROWS][COLS_2V2];   // 0 空，1-7 色块，8 白色攻击行
    int curType = -1, curRot = 0, curX = 3, curY = 0;
    int myColorIdx = 0;                          // 我的专属色下标
    boolean running = false, dead = false;
    private int score = 0, totalLines = 0, level = 1;
    private int aliveCount = 1;
    private int attackLines = 0;                 // 我累计送出的攻击行数
    private int enemyAttack = 0;                 // 敌方累计攻击行数（VS 条右侧）
    private int nextType = -1;                   // 下一个方块
    private int secondsLeft = MATCH_SECONDS;
    private String mode = "ffa";
    private final Map<String, Integer> teamOf = new HashMap<>();
    private final Map<String, Integer> colorOf = new HashMap<>();
    private final Map<String, String> nameOf = new HashMap<>();
    private final Random rnd = new Random();
    private final Handler handler = new Handler(Looper.getMainLooper());

    private TetrisGameView gameView;
    private TetrisNextView nextView;
    private TextView txtScore, txtHint, txtAttack, txtAtkLeft, txtAtkRight, txtTimer;
    private View dangerOverlay;
    private LinearLayout llPeers, llMyTeam, llEnemy;
    private Runnable fallTask, boardTask, timerTask;
    private boolean dangerOn = false;

    /** 快降/左右按住连发 */
    private Runnable repeatTask;
    private final java.util.LinkedHashMap<String, TetrisPeerView> peerViews =
            new java.util.LinkedHashMap<>();

    // ---------------- 消行动画状态（TetrisGameView 直接读取） ----------------
    boolean animating = false;                                  // 正在播放满行闪烁
    boolean flashWhite = true;                                  // 闪烁相位：true=整行白光
    final java.util.ArrayList<Integer> clearingRows = new java.util.ArrayList<>();  // 待消除行
    private Runnable animTask;                                  // 闪烁序列任务

    // ---------------- 底部消息/礼物区 ----------------
    private EditText etInput;
    private ScrollView scrollChat;
    private TextView txtChat, txtGiftSel;
    private View giftPanel;
    private final StringBuilder chatBuf = new StringBuilder();
    private static final String[] GIFT_EMOJI = {"🐻", "🍵", "🌈", "🍔", "🌙", "👍"};
    private static final String[] GIFT_NAME = {"熊熊曲奇", "小花杯", "彩虹云朵", "汉堡", "月念星湫安", "赞"};
    private static final int[] GIFT_PRICE = {30, 20, 20, 20, 52000, 10};
    private int selGift = -1;

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_tetris);
        EdgeToEdgeHelper.apply(this);
        gameView = findViewById(R.id.gameView);
        nextView = findViewById(R.id.nextView);
        txtScore = findViewById(R.id.txtScore);
        txtHint = findViewById(R.id.txtHint);
        txtAtkLeft = findViewById(R.id.txtAtkLeft);
        txtAtkRight = findViewById(R.id.txtAtkRight);
        txtTimer = findViewById(R.id.txtTimer);
        dangerOverlay = findViewById(R.id.dangerOverlay);
        llPeers = findViewById(R.id.llPeers);
        llMyTeam = findViewById(R.id.llMyTeam);
        llEnemy = findViewById(R.id.llEnemy);

        mode = getIntent().getStringExtra("mode");
        if (mode == null) mode = "ffa";
        // 2v2：两人共用地盘，格子翻倍（10→20 列）
        cols = "2v2".equals(mode) ? COLS_2V2 : COLS;
        parseRoster(getIntent().getStringExtra("players"));
        buildHeader();

        bindHoldButton(findViewById(R.id.btnLeft), () -> move(-1));
        bindHoldButton(findViewById(R.id.btnRight), () -> move(1));
        // 软降：按住连发，比左右更快（DAS 60ms / ARR 35ms）
        bindHoldButton(findViewById(R.id.btnSoft), this::softDrop, 60, 35);
        findViewById(R.id.btnRot).setOnClickListener(v -> rotatePiece());
        findViewById(R.id.btnDrop).setOnClickListener(v -> hardDrop());

        gameView.setOwner(this);
        gameView.setGesture(new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }
            @Override public boolean onScroll(MotionEvent e1, MotionEvent e2, float dx, float dy) {
                float acc = dx, cell = gameView.cellW();
                while (acc > cell) { move(1); acc -= cell; }
                while (acc < -cell) { move(-1); acc += cell; }
                return true;
            }
            @Override public boolean onFling(MotionEvent e1, MotionEvent e2, float vx, float vy) {
                if (vy > 800) hardDrop();           // 快速下滑 = 硬降
                return true;
            }
            @Override public boolean onSingleTapConfirmed(MotionEvent e) { rotatePiece(); return true; }
        }));

        Net.get().addListener(this);
        Net.get().addSessionListener(this);
        aliveCount = Math.max(1, getIntent().getIntExtra("count", 1));

        // 底部消息区 + 礼物面板
        etInput = findViewById(R.id.etInput);
        scrollChat = findViewById(R.id.scrollChat);
        txtChat = findViewById(R.id.txtChat);
        giftPanel = findViewById(R.id.giftPanel);
        txtGiftSel = findViewById(R.id.txtGiftSel);
        appendChat("欢迎来到派对！文明发言，禁止打赏未成年人。");
        findViewById(R.id.btnSend).setOnClickListener(v -> sendChat());
        etInput.setOnEditorActionListener((v, actionId, event) -> { sendChat(); return true; });
        findViewById(R.id.btnGift).setOnClickListener(v -> {
            giftPanel.setVisibility(View.VISIBLE);
        });
        findViewById(R.id.btnGiftCancel).setOnClickListener(v -> giftPanel.setVisibility(View.GONE));
        findViewById(R.id.btnDoGift).setOnClickListener(v -> doGift());
        buildGiftPanel();

        startGame();
    }

    /** 解析服务器花名册：[{id,name,team,color}] */
    private void parseRoster(String json) {
        try {
            JSONArray arr = new JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject p = arr.optJSONObject(i);
                if (p == null) continue;
                String id = p.optString("publicId", p.optString("id"));
                teamOf.put(id, p.optInt("team", 0));
                colorOf.put(id, p.optInt("color", i % 4));
                nameOf.put(id, p.optString("name"));
            }
            String myId = TextUtils.isEmpty(Net.get().myPublicId) ? Net.get().myId : Net.get().myPublicId;
            Integer c = colorOf.get(myId);
            myColorIdx = c == null ? 0 : c;
        } catch (Exception ignored) { }
    }

    /** 构建顶部头像区：我方一列（或行），敌方一列；头像圆+名字+颜色标记 */
    private void buildHeader() {
        llMyTeam.removeAllViews();
        llEnemy.removeAllViews();
        String myId = TextUtils.isEmpty(Net.get().myPublicId) ? Net.get().myId : Net.get().myPublicId;
        int myTeam = teamOf.containsKey(myId) ? teamOf.get(myId) : 0;
        boolean teamMode = !"ffa".equals(mode);
        for (Map.Entry<String, String> e : nameOf.entrySet()) {
            String id = e.getKey();
            int color = colorOf.containsKey(id) ? colorOf.get(id) : 0;
            boolean mine = !teamMode || teamOf.containsKey(id) && teamOf.get(id) == myTeam;
            addAvatar(mine ? llMyTeam : llEnemy, e.getValue(), PLAYER_COLORS[color % 4]);
        }
        if (llMyTeam.getChildCount() == 0) addAvatar(llMyTeam, "我", PLAYER_COLORS[myColorIdx % 4]);
    }

    /** 一个头像单元：圆形首字头像 + 名字 + 颜色小方块 */
    private View addAvatar(LinearLayout parent, String name, int color) {
        android.content.Context ctx = this;
        LinearLayout cell = new LinearLayout(ctx);
        cell.setOrientation(LinearLayout.VERTICAL);
        cell.setGravity(Gravity.CENTER_HORIZONTAL);
        cell.setPadding(6, 0, 6, 0);

        TextView av = new TextView(ctx);
        av.setText(name == null || name.isEmpty() ? "?" : name.substring(0, 1));
        av.setTextColor(Color.WHITE);
        av.setTextSize(16);
        av.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(color);
        av.setBackground(bg);
        cell.addView(av, new LinearLayout.LayoutParams(dp(46), dp(46)));

        TextView nm = new TextView(ctx);
        nm.setText(name == null ? "" : name);
        nm.setTextColor(Color.WHITE);
        nm.setTextSize(11);
        nm.setMaxLines(1);
        cell.addView(nm);

        View chip = new View(ctx);
        GradientDrawable cg = new GradientDrawable();
        cg.setColor(color);
        chip.setBackground(cg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(10), dp(10));
        lp.topMargin = dp(2);
        cell.addView(chip, lp);

        parent.addView(cell);
        return cell;
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    // ------------------------------------------------------------ 消息区 / 礼物

    /** 追加一条消息到底部滚动区（聊天 + 系统/战报共用） */
    private void appendChat(String line) {
        chatBuf.append(line).append('\n');
        if (chatBuf.length() > 4000) chatBuf.delete(0, chatBuf.length() - 2000);
        txtChat.setText(chatBuf.toString());
        scrollChat.post(() -> scrollChat.fullScroll(ScrollView.FOCUS_DOWN));
    }

    /** 发送聊天：走房间通用 chat 协议，服务器广播给全场 */
    private void sendChat() {
        String text = etInput.getText().toString().trim();
        if (text.isEmpty()) return;
        etInput.setText("");
        try {
            JSONObject o = new JSONObject();
            o.put("t", "chat");
            o.put("text", text);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    /** 构建礼物面板横滑列表：emoji + 名字 + 钻数，选中高亮描边 */
    private void buildGiftPanel() {
        LinearLayout row = findViewById(R.id.llGifts);
        row.removeAllViews();
        for (int i = 0; i < GIFT_NAME.length; i++) {
            final int idx = i;
            LinearLayout cell = new LinearLayout(this);
            cell.setOrientation(LinearLayout.VERTICAL);
            cell.setGravity(Gravity.CENTER);
            cell.setPadding(dp(10), dp(8), dp(10), dp(8));

            TextView icon = new TextView(this);
            icon.setText(GIFT_EMOJI[i]);
            icon.setTextSize(30);
            icon.setGravity(Gravity.CENTER);
            cell.addView(icon, new LinearLayout.LayoutParams(dp(52), dp(52)));

            TextView nm = new TextView(this);
            nm.setText(GIFT_NAME[i]);
            nm.setTextColor(Color.WHITE);
            nm.setTextSize(11);
            cell.addView(nm);

            TextView pr = new TextView(this);
            pr.setText(GIFT_PRICE[i] + "钻");
            pr.setTextColor(Color.rgb(255, 213, 79));
            pr.setTextSize(11);
            cell.addView(pr);

            GradientDrawable border = new GradientDrawable();
            border.setColor(Color.argb(30, 255, 255, 255));
            border.setCornerRadius(dp(10));
            cell.setBackground(border);

            cell.setOnClickListener(v -> {
                selGift = idx;
                txtGiftSel.setText("已选：" + GIFT_NAME[idx] + " " + GIFT_PRICE[idx] + "钻");
                // 刷新所有格子的高亮描边
                for (int j = 0; j < row.getChildCount(); j++) {
                    GradientDrawable b = new GradientDrawable();
                    b.setColor(Color.argb(30, 255, 255, 255));
                    b.setCornerRadius(dp(10));
                    if (j == selGift) {
                        b.setStroke(dp(2), Color.rgb(224, 64, 251));
                    }
                    row.getChildAt(j).setBackground(b);
                }
            });
            row.addView(cell);
        }
    }

    /** 赠送礼物：走 chat 通道广播战报（后续可扩展真实扣钻） */
    private void doGift() {
        if (selGift < 0) { toast("先选一个礼物"); return; }
        giftPanel.setVisibility(View.GONE);
        appendChat("🎁 你送出了 " + GIFT_NAME[selGift]);
        try {
            JSONObject o = new JSONObject();
            o.put("t", "chat");
            o.put("text", "🎁 送出了 " + GIFT_NAME[selGift]);
            Net.get().send(o);
        } catch (Exception ignored) { }
    }

    /**
     * 按住连发按钮 —— DAS/ARR 算法移植自 chvin/react-tetris (8.7k★, MIT) 的
     * src/unit/event.js：按下立刻执行一次，等待 DAS 毫秒后进入 ARR 周期连续移动。
     * 原实现 250ms 才开始、每 110ms 一格，手感偏"黏"；这里改为左右 120ms/45ms、
     * 软降 60ms/35ms，按住即可流畅快速移动（玩家说的"按住快速移动"）。
     * 每个按钮各自持有独立的连发任务，避免多指同时按左右时互相取消。
     */
    private void bindHoldButton(View btn, Runnable action, long dasMs, long arrMs) {
        final android.util.ArrayMap<View, Runnable> repeatTasks = new android.util.ArrayMap<>();
        btn.setOnTouchListener((v, ev) -> {
            switch (ev.getAction()) {
                case MotionEvent.ACTION_DOWN:
                    action.run();                       // 第一次立即响应，零延迟
                    Runnable old = repeatTasks.get(btn);
                    if (old != null) handler.removeCallbacks(old);
                    final long[] das = {dasMs};         // 首段延迟用 DAS，之后切 ARR
                    Runnable rep = new Runnable() {
                        @Override public void run() {
                            action.run();
                            das[0] = arrMs;
                            handler.postDelayed(this, das[0]);
                        }
                    };
                    repeatTasks.put(btn, rep);
                    handler.postDelayed(rep, das[0]);
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    Runnable cur = repeatTasks.get(btn);
                    if (cur != null) { handler.removeCallbacks(cur); repeatTasks.remove(btn); }
                    return true;
            }
            return false;
        });
    }

    /** 兼容旧调用：左右移动用 DAS 标准参数 */
    private void bindHoldButton(View btn, Runnable action) {
        bindHoldButton(btn, action, 120, 45);
    }

    // ------------------------------------------------------------ 游戏核心

    private void startGame() {
        for (int[] row : board) java.util.Arrays.fill(row, 0);
        score = 0; totalLines = 0; level = 1; attackLines = 0; enemyAttack = 0;
        dead = false; running = true;
        txtHint.setText("");
        aliveCount = Math.max(1, aliveCount);
        nextType = rnd.nextInt(7);
        nextView.setPiece(nextType);
        updateHud();
        startTimer();
        spawn();
        scheduleFall();
        scheduleBoardSync();
    }

    private void startTimer() {
        secondsLeft = MATCH_SECONDS;
        if (timerTask != null) handler.removeCallbacks(timerTask);
        timerTask = new Runnable() {
            @Override public void run() {
                if (!running || dead) return;
                secondsLeft--;
                updateTimer();
                if (secondsLeft > 0) handler.postDelayed(this, 1000);
            }
        };
        handler.postDelayed(timerTask, 1000);
        updateTimer();
    }

    private void updateTimer() {
        int m = Math.max(0, secondsLeft) / 60, s = Math.max(0, secondsLeft) % 60;
        txtTimer.setText(String.format("%02d:%02d", m, s));
    }

    private long fallDelay() { return Math.max(150, 2000L - (level - 1) * 90); }

    private void scheduleFall() {
        if (fallTask != null) handler.removeCallbacks(fallTask);
        fallTask = () -> {
            if (!running || dead) return;
            if (animating) { scheduleFall(); return; }   // 消行动画期间暂停下落
            stepDown();
            scheduleFall();
        };
        handler.postDelayed(fallTask, fallDelay());
    }

    /** 盘面实时同步：500ms 一次，供对手小窗显示 */
    private void scheduleBoardSync() {
        if (boardTask != null) handler.removeCallbacks(boardTask);
        boardTask = () -> {
            if (running) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("t", "tr_board");
                    o.put("rows", serializeBoard());
                    Net.get().send(o);
                } catch (Exception ignored) { }
                scheduleBoardSync();
            }
        };
        handler.postDelayed(boardTask, 500);
    }

    /** 盘面 200 位数字串：'0'=空 '1'-'7'=色块 '8'=白色攻击行 */
    private String serializeBoard() {
        StringBuilder sb = new StringBuilder(ROWS * cols);
        for (int y = 0; y < ROWS; y++)
            for (int x = 0; x < cols; x++)
                sb.append((char) ('0' + board[y][x]));
        return sb.toString();
    }

    private void spawn() {
        curType = nextType >= 0 ? nextType : rnd.nextInt(7);
        nextType = rnd.nextInt(7);
        nextView.setPiece(nextType);
        curRot = 0; curX = (cols - 4) / 2; curY = 0;   // 新块在盘面水平居中
        if (collides(curType, curRot, curX, curY)) {
            // 顶部被堵死 → 顶死上报
            gameOverLocal();
        }
        gameView.invalidate();
    }

    boolean collides(int type, int rot, int x, int y) {
        for (int[] c : SHAPES[type][rot]) {
            int bx = x + c[0], by = y + c[1];
            if (bx < 0 || bx >= cols || by >= ROWS) return true;
            if (by >= 0 && board[by][bx] != 0) return true;
        }
        return false;
    }

    private void stepDown() {
        if (collides(curType, curRot, curX, curY + 1)) lockPiece();
        else { curY++; gameView.invalidate(); }
    }

    private void lockPiece() {
        for (int[] c : SHAPES[curType][curRot]) {
            int bx = curX + c[0], by = curY + c[1];
            if (by >= 0 && by < ROWS) board[by][bx] = curType + 1;
        }
        // 找满行（先不塌落，播闪烁动画）
        clearingRows.clear();
        for (int y = 0; y < ROWS; y++) {
            boolean full = true;
            for (int x = 0; x < cols; x++) if (board[y][x] == 0) { full = false; break; }
            if (full) clearingRows.add(y);
        }
        if (clearingRows.isEmpty()) {
            spawn();
            scheduleFall();
            updateDanger();
            return;
        }
        startClearAnim();
    }

    /** 满行闪烁动画：白光 ↔ 残影 交替 6 拍（约 540ms）后塌落并结算 */
    private void startClearAnim() {
        animating = true;
        flashWhite = true;
        gameView.invalidate();
        animTask = new Runnable() {
            int step = 0;
            @Override public void run() {
                if (!running || dead) { animating = false; animTask = null; return; }
                step++;
                if (step >= 6) { finishClear(); return; }
                flashWhite = !flashWhite;
                gameView.invalidate();
                handler.postDelayed(this, 90);
            }
        };
        handler.postDelayed(animTask, 90);
    }

    /** 动画结束：移除满行、结算分数/攻击、生成新块 */
    private void finishClear() {
        animating = false;
        animTask = null;
        int lines = clearingRows.size();
        // 重建盘面：跳过满行，上方整体下落
        int[][] nb = new int[ROWS][];
        int w = ROWS - 1;
        for (int y = ROWS - 1; y >= 0; y--) {
            if (clearingRows.contains(y)) continue;
            nb[w--] = board[y].clone();
        }
        for (; w >= 0; w--) nb[w] = new int[cols];
        for (int y = 0; y < ROWS; y++) board[y] = nb[y];
        clearingRows.clear();
        gameView.invalidate();

        score += SCORE_ADD[lines] * level;
        totalLines += lines;
        level = 1 + totalLines / 10;
        updateHud();
        appendChat("✨ 你消除了 " + lines + " 行！");
        // 攻击：消 1 行不攻击、2→1、3→2、4→4（队伍制自动打敌方，混战随机）
        if (ATTACK[lines] > 0) {
            attackLines += ATTACK[lines];
            updateHud();
            try {
                JSONObject o = new JSONObject();
                o.put("t", "tr_attack");
                o.put("target", JSONObject.NULL);
                o.put("lines", ATTACK[lines]);
                Net.get().send(o);
                txtHint.setText("你消了 " + lines + " 行，攻击了对手 " + ATTACK[lines] + " 行！");
            } catch (Exception ignored) { }
        }
        spawn();
        scheduleFall();  // 消行后按新等级调速
        updateDanger();
    }

    /** 收到垃圾行：底部插入 lines 行（每行一个随机洞），整盘上推 */
    private void addGarbage(int lines) {
        for (int i = 0; i < lines; i++) {
            int hole = rnd.nextInt(cols);
            for (int y = 0; y < ROWS - 1; y++) board[y] = board[y + 1].clone();
            int[] row = new int[cols];
            java.util.Arrays.fill(row, 8);
            row[hole] = 0;
            board[ROWS - 1] = row;
        }
        // 当前方块跟着上推，推不动就压缩 y，还不行则死
        while (collides(curType, curRot, curX, curY) && curY >= 0) curY--;
        if (collides(curType, curRot, curX, curY)) gameOverLocal();
        gameView.invalidate();
        updateDanger();
    }

    // ------------------------------------------------------------ 危险闪烁

    /** 堆叠高度进入顶部 6 行内 → 屏幕边缘红光闪烁；脱离危险自动停 */
    private void updateDanger() {
        boolean danger = false;
        for (int y = 0; y < 6 && !danger; y++)
            for (int x = 0; x < cols; x++)
                if (board[y][x] != 0) { danger = true; break; }
        if (danger == dangerOn) return;
        dangerOn = danger;
        if (danger) {
            dangerOverlay.setVisibility(View.VISIBLE);
            AlphaAnimation blink = new AlphaAnimation(0.15f, 0.9f);
            blink.setDuration(400);
            blink.setRepeatMode(Animation.REVERSE);
            blink.setRepeatCount(Animation.INFINITE);
            dangerOverlay.startAnimation(blink);
        } else {
            dangerOverlay.clearAnimation();
            dangerOverlay.setVisibility(View.GONE);
        }
    }

    // ------------------------------------------------------------ 操作

    private void move(int dx) {
        if (!running || dead || animating) return;
        if (!collides(curType, curRot, curX + dx, curY)) { curX += dx; gameView.invalidate(); }
    }

    private void rotatePiece() {
        if (!running || dead || animating) return;
        int nr = (curRot + 1) % 4;
        // 简单踢墙：原位 → 左1 → 右1 → 左2 → 右2 → 上1
        int[] kicks = {0, -1, 1, -2, 2};
        for (int k : kicks) {
            if (!collides(curType, nr, curX + k, curY)) { curRot = nr; curX += k; gameView.invalidate(); return; }
        }
        if (!collides(curType, nr, curX, curY - 1)) { curRot = nr; curY--; gameView.invalidate(); }
    }

    private void softDrop() {
        if (!running || dead || animating) return;
        stepDown();
    }

    private void hardDrop() {
        if (!running || dead || animating) return;
        while (!collides(curType, curRot, curX, curY + 1)) curY++;
        lockPiece();
    }

    private void updateHud() {
        txtScore.setText("分数 " + score + " · " + level + "级");
        txtAtkLeft.setText("攻击 " + attackLines);
        txtAtkRight.setText(enemyAttack + " 攻击");
    }

    private void gameOverLocal() {
        dead = true;
        running = false;
        if (fallTask != null) handler.removeCallbacks(fallTask);
        if (boardTask != null) handler.removeCallbacks(boardTask);
        if (timerTask != null) handler.removeCallbacks(timerTask);
        if (repeatTask != null) handler.removeCallbacks(repeatTask);
        if (animTask != null) handler.removeCallbacks(animTask);
        animating = false;
        // 出局后停止危险闪烁（观战不需要警报）
        dangerOn = false;
        dangerOverlay.clearAnimation();
        dangerOverlay.setVisibility(View.GONE);
        txtHint.setText("你出局了，观战中…");
        try { Net.get().send(new JSONObject("{\"t\":\"tr_die\"}")); } catch (Exception ignored) { }
        gameView.invalidate();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (running && !dead) {
            // 游戏中退出 = 认输
            try { Net.get().send(new JSONObject("{\"t\":\"tr_die\"}")); } catch (Exception ignored) { }
        }
        if (fallTask != null) handler.removeCallbacks(fallTask);
        if (boardTask != null) handler.removeCallbacks(boardTask);
        if (timerTask != null) handler.removeCallbacks(timerTask);
        if (repeatTask != null) handler.removeCallbacks(repeatTask);
        if (animTask != null) handler.removeCallbacks(animTask);
        Net.get().removeListener(this);
        Net.get().removeSessionListener(this);
    }

    // ------------------------------------------------------------ 服务器消息

    @Override
    public void onMessage(JSONObject m) {
        try {
            switch (m.optString("t")) {
                case "chat": {
                    appendChat(m.optString("from") + "：" + m.optString("text"));
                    break;
                }
                case "tr_garbage": {
                    int lines = m.optInt("lines", 0);
                    String from = m.optString("from");
                    if (lines > 0 && !dead) {
                        addGarbage(lines);
                        txtHint.setText(from + " 送来了 " + lines + " 行垃圾！");
                        appendChat("⚔️ " + from + " 送来了 " + lines + " 行垃圾！");
                    }
                    break;
                }
                case "tr_died":
                    aliveCount = m.optInt("aliveCount", aliveCount);
                    String publicId = m.optString("publicId", m.optString("id"));
                    String myPublicId = TextUtils.isEmpty(Net.get().myPublicId) ? Net.get().myId : Net.get().myPublicId;
                    if (!publicId.equals(myPublicId)) {
                        toast(m.optString("name") + " 出局了！还剩 " + aliveCount + " 人");
                        removePeer(publicId);
                    }
                    break;
                case "tr_peer": {
                    // 对手盘面实时小窗（按该玩家的专属色渲染）
                    String id = m.optString("publicId", m.optString("id"));
                    if (id.isEmpty()) break;
                    TetrisPeerView pv = peerViews.get(id);
                    if (pv == null) {
                        // 2v2 有 3 个对手，放开上限（小窗按 weight 均分高度）
                        if (peerViews.size() >= 3) break;
                        pv = new TetrisPeerView(this);
                        Integer ci = colorOf.get(id);
                        pv.setPlayerColor(PLAYER_COLORS[(ci == null ? 0 : ci) % 4]);
                        peerViews.put(id, pv);
                        llPeers.addView(pv,
                                new LinearLayout.LayoutParams(
                                        LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
                    }
                    pv.update(m.optString("name"), m.optString("rows"));
                    break;
                }
                case "tr_atak": {
                    // 攻击事件：敌方累计进 VS 条右侧，对手小窗更新各自计数
                    String id = m.optString("publicId", m.optString("id"));
                    TetrisPeerView pv = peerViews.get(id);
                    if (pv != null) pv.addAttack(m.optInt("lines", 0));
                    int myTeam = teamOf.containsKey(Net.get().myId) ? teamOf.get(Net.get().myId) : 0;
                    boolean enemy = !"ffa".equals(mode)
                            && teamOf.containsKey(id) && teamOf.get(id) != myTeam;
                    if (enemy || "ffa".equals(mode)) {
                        enemyAttack += m.optInt("lines", 0);
                        updateHud();
                    }
                    String currentPublicId = TextUtils.isEmpty(Net.get().myPublicId) ? Net.get().myId : Net.get().myPublicId;
                    if (!id.equals(currentPublicId)) {
                        txtHint.setText(m.optString("name") + " 发起了 " + m.optInt("lines", 0) + " 行攻击！");
                        appendChat("🔥 " + m.optString("name") + " 发起了 " + m.optInt("lines", 0) + " 行攻击！");
                    }
                    break;
                }
                case "tr_gameover": {
                    running = false;
                    if (fallTask != null) handler.removeCallbacks(fallTask);
                    if (boardTask != null) handler.removeCallbacks(boardTask);
                    if (timerTask != null) handler.removeCallbacks(timerTask);
                    if (repeatTask != null) handler.removeCallbacks(repeatTask);
                    if (animTask != null) handler.removeCallbacks(animTask);
                    animating = false;
                    JSONArray winners = m.optJSONArray("winners");
                    JSONArray rank = m.optJSONArray("rank");
                    int wt = m.optInt("winnerTeam", -1);
                    StringBuilder sb = new StringBuilder();
                    if (winners != null && winners.length() > 0) {
                        if (wt >= 0) sb.append(wt == (teamOf.containsKey(Net.get().myId) ? teamOf.get(Net.get().myId) : 0)
                                ? "🎉 你所在的队伍获胜！\n" : "💦 敌方队伍获胜\n");
                        sb.append("获胜方: ");
                        for (int i = 0; i < winners.length(); i++)
                            sb.append(winners.optString(i)).append(i < winners.length() - 1 ? "、" : "\n");
                    } else {
                        String winner = m.optString("winner");
                        sb.append(winner == null || winner.isEmpty() || "null".equals(winner)
                                ? "无人存活\n" : "🏆 冠军: " + winner + "\n");
                    }
                    if (rank != null) {
                        sb.append("出局顺序: ");
                        for (int i = 0; i < rank.length(); i++)
                            sb.append(rank.optString(i)).append(i < rank.length() - 1 ? " → " : "");
                    }
                    ((TextView) findViewById(R.id.resultText)).setText(sb.toString());
                    findViewById(R.id.resultCard).setVisibility(View.VISIBLE);
                    findViewById(R.id.btnBackRoom).setOnClickListener(v -> finish());
                    break;
                }
                default: break;
            }
        } catch (Exception ignored) { }
    }

    private void removePeer(String id) {
        TetrisPeerView pv = peerViews.remove(id);
        if (pv != null) llPeers.removeView(pv);
    }

    @Override public void onOpen() { }
    private void finishStaleRoomSession() {
        if (isFinishing()) return;
        if (hasWindowFocus()) toast("连接中断，对局已结束");
        finish();
    }
    @Override public void onSessionEnded(String reason) { finishStaleRoomSession(); }
    @Override public void onClosed(String reason) { finishStaleRoomSession(); }
    @Override public void onError(String reason) { finishStaleRoomSession(); }
}
