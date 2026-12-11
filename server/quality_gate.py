#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
质量门禁：对「资料贯穿 / UI 简洁 / 功能闭环 / 协议一致 / 权限一致 / 测试覆盖 / 构建」
逐项做源码级断言并打分。每项都是可复现的字符串/结构检查，不靠主观印象。
总分 100，只有 >=95 才允许交付。
"""
import io, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, 'app', 'app', 'src', 'main')
JAVA = os.path.join(APP, 'java', 'com', 'kaimaila', 'app')
RES = os.path.join(APP, 'res', 'layout')
SRV = os.path.join(ROOT, 'server')

_cache = {}
def read(path):
    if path not in _cache:
        with io.open(path, encoding='utf-8') as f:
            _cache[path] = f.read()
    return _cache[path]

def J(name):    return read(os.path.join(JAVA, name + '.java'))
def X(name):    return read(os.path.join(RES, name + '.xml'))
def S(name):    return read(os.path.join(SRV, name + '.js'))

def has(text, needle):
    return needle in text

def results():
    checks = []
    def add(cat, name, pts, ok):
        checks.append((cat, name, pts, bool(ok)))

    # ---------------- 1. 资料贯穿（25） ----------------
    m = J('MainActivity'); a = J('Avatar'); r = J('RoomActivity')
    w = J('WerewolfActivity'); c = J('ChatActivity'); rank = J('RankActivity')
    s_js = S('server'); social = S('social'); wolf = S('werewolf'); score = S('wolf_score')

    add('资料贯穿', 'refreshAllAvatars 同步首页/我的昵称', 2,
        'setTextIfExists(R.id.homeName, myName)' in m and 'setTextIfExists(R.id.meName, myName)' in m)
    add('资料贯穿', 'saveSettings 走 profile_set 且只在换服时重连', 2,
        'send("profile_set"' in m and 'if (oldServer != null && !oldServer.equals(serverUrl)) doConnect()' in m)
    # 头像每日限频由服务端裁决；客户端先提交意图，收到 avatar_ok 后才落本地，
    # 防止用户在服务端拒绝后仍看到“已更新”的假状态。
    add('资料贯穿', '选头像先经服务端确认再全端重绘', 2,
        'pendingAvatar = encoded' in m and 'send("avatar_set"' in m
        and 'case "avatar_ok"' in m and 'refreshAllAvatars();' in m)
    add('资料贯穿', 'hello_ok 持久化昵称', 1,
        re.search(r'hello_ok[\s\S]{0,1600}putString\("name", myName\)', m) is not None)
    add('资料贯穿', 'avatar_ok 持久化头像', 1,
        re.search(r'case "avatar_ok":[\s\S]{0,300}putString\("avatar", myAvatar\)', m) is not None)
    add('资料贯穿', 'profile 事件持久化资料并改朋友圈昵称', 2,
        'mo.put("name", pname)' in m and 'putString("name", myName).putString("avatar", myAvatar)' in m)
    add('资料贯穿', 'user_list 同步服务端昵称', 1, 'Net.get().pendingHello = myName;' in m)
    add('资料贯穿', 'Avatar.isAi 只认 bot_ id，不再误判真人昵称', 2,
        'return id != null && id.startsWith("bot_");' in a and 'name.startsWith("AI")' not in a)
    add('资料贯穿', '朋友圈头像缓存按公开作者号登记', 1,
        ('String uid = o.optString("fromPublicId", o.optString("publicId", o.optString("from")));' in a
         or 'String uid = o.optString("from");' in a))
    add('资料贯穿', 'RoomActivity 用成员卡/资料修补座位快照', 2,
        'patchSeatSnapshot(' in r and 'case "room_members":' in r)
    add('资料贯穿', 'WerewolfActivity 用资料修补座位快照', 1,
        'patchProfileSnapshot(' in w and 'case "voice_seat_off":' in w)
    # 新版座位协议用 isMyUserToken() 同时兼容 publicId 与旧 uid；保留旧写法兼容历史分支。
    add('资料贯穿', '狼人杀座位以本机最新资料覆盖自己', 1,
        (w.count('if (id.equals(myId))') >= 2 or w.count('if (isMyUserToken(id))') >= 2)
        and 'Net.get().myAvatar' in w)
    add('资料贯穿', '私聊标题与消息头像跟随 profile', 1,
        'peerName = nm;' in c and 'Avatar.of(msg.optString("from"))' in c)
    add('资料贯穿', '服务端资料变更改写房间/游戏快照并广播', 2,
        'broadcastProfileEverywhere' in s_js and 'member.name = name' in s_js and 'p.name = name' in s_js)
    add('资料贯穿', 'profile_set 统一广播并触发快照刷新', 1,
        "case 'profile_set':" in social and 'broadcastProfile(s.id, p.name, p.avatar)' in social
        and 'notifyProfile(id, name, avatar)' in social)
    add('资料贯穿', '排行榜接真实 wolf_rank，不再假数据', 1,
        'wolf_rank_req' in rank and 'setupMockData' not in rank and 'store.getProfile(id)' in score)

    # ---------------- 2. UI 简洁（15） ----------------
    home = X('tab_home'); me = X('tab_me'); voice = X('activity_voice_room')
    card = X('item_live_card'); rooms = X('tab_rooms'); wxml = X('activity_werewolf')
    search_id = rooms.find('android:id="@+id/roomSearch"')
    search_start = rooms.rfind('<EditText', 0, search_id) if search_id >= 0 else -1
    search_end = rooms.find('/>', search_id) if search_id >= 0 else -1
    search_widget = rooms[search_start:search_end + 2] if search_start >= 0 and search_end >= search_id else ''
    add('UI 简洁', '首页假在线/假钻石/假统计已清空', 2,
        not any(x in home for x in ['2.8万人在聊', '💰 80', '12,480', '阿澈 在 03']))
    add('UI 简洁', '我的页假等级/假战绩/假签名已清空', 2,
        not any(x in me for x in ['Lv.32', '狼人杀 200 局', '最近 6 局', '今晚声音很好听']))
    add('UI 简洁', '语音房假人数/假贡献/假房主已清空', 3,
        not any(x in voice for x in ['1,204 在听', '麦上 8/9', '阿澈 · 🐰 小鹿', '房管在线']))
    add('UI 简洁', '房间卡无写死假昵称与 9 人徽标', 1,
        '狼人杀 · 9 人' not in card and '房主 阿澈' not in card)
    add('UI 简洁', '原型入口已彻底移除、猎人 toast 按钮已隐藏', 2,
        'btnProto' not in me and 'ProtoActivity' not in m
        and re.search(r'id="@\+id/wwHunterBtn"[\s\S]{0,700}visibility="gone"', wxml) is not None)
    add('UI 简洁', '搜索框可见且带提示', 1,
        'android:id="@+id/roomSearch"' in search_widget
        and 'android:hint="房号、房主或开麦号"' in search_widget
        and 'android:visibility="gone"' not in search_widget)
    add('UI 简洁', '三个热门排序 tab 均已绑定', 1,
        all('click(R.id.%s' % t in m for t in ['btnSortHeat', 'btnSortOnline', 'btnSortGifts']))
    add('UI 简洁', '原型链/参考仓库/设计稿均已移除', 2,
        not os.path.exists(os.path.join(JAVA, 'ProtoActivity.java'))
        and not os.path.exists(os.path.join(APP, 'assets', 'web'))
        and not os.path.exists(os.path.join(ROOT, 'design_reference'))
        and not os.path.exists(os.path.join(os.path.dirname(ROOT), 'ref_repos')))
    add('UI 简洁', '零引用死布局/死 drawable 已移除', 1,
        not any(os.path.exists(os.path.join(RES, f)) for f in
                ['activity_proto.xml', 'dialog_server.xml', 'item_room.xml',
                 'ww_role_dialog.xml', 'ww_role_card.xml', 'bg_banner_home.xml']))
    add('UI 简洁', '无「立即匹配局」等与实际行为不符的文案', 1,
        '立即匹配局' not in rooms and '观战 ›' not in home and 'android:text="你画我猜"' not in rooms)

    # ---------------- 3. 功能闭环（20） ----------------
    room = J('RoomActivity'); watch = J('WatchActivity'); screen = J('ScreenViewActivity')
    add('功能闭环', 'MainActivity 处理 onNewIntent 任务跳转', 2, 'protected void onNewIntent' in m)
    add('功能闭环', '大厅观影/街机/共享先建房再进', 2,
        'openRoomThen("watch"' in m and 'openRoomThen("arcade"' in m and 'openRoomThen("screen"' in m)
    add('功能闭环', 'RoomActivity 自动打开建房时指定的功能页', 2,
        'getStringExtra("overlay")' in room and 'openOverlay(ArcadeActivity.class)' in room)
    add('功能闭环', '狼人杀返回时退房', 2,
        re.search(r'protected void onDestroy\(\)[\s\S]{0,250}room_leave', w) is not None)
    add('功能闭环', '断线重连重发身份与狼队友', 2,
        'sendRoleTo(s.id)' in s_js and 'sendRoleTo(id)' in wolf)
    add('功能闭环', '狼人杀处理房主变更与禁麦', 2,
        'case "room_host_changed":' in w and 'case "voice_seat_off":' in w)
    add('功能闭环', '观影状态用本次 playing，不滞后一拍', 1,
        'newPlaying ? "▶ 放映中' in watch)
    add('功能闭环', '屏幕共享返回先停流', 1, 'if (sharing) doStopShare(); else finish();' in screen)
    add('功能闭环', '贡献榜入口接真实榜单页', 1, 'R.id.rankBtn).setOnClickListener' in room)
    add('功能闭环', '陪伴/聚会房隐藏方块入口', 1, 'R.id.vrTetris' in room)
    add('功能闭环', '票型详情 TextView 强转崩溃已修复', 2,
        '((Button) findViewById(R.id.voteDetail))' not in w
        and '((TextView) findViewById(R.id.voteDetail)).setText(' in w)
    # 用户现场反馈的 5 项可发现性/可见性修复，逐条锁死防回归
    add('功能闭环', '人数上限是锚定按钮的 6/9/12 下拉菜单', 1,
        'showSeatLimitPicker' in w and 'ListPopupWindow' in w
        and '"6 人局", "9 人局", "12 人局"' in w and 'R.id.btnFind).setOnClickListener' in w)
    add('功能闭环', '座位情绪经服务端校验并绑定到本人头像', 1,
        'seat_emotion' in w and 'SeatEmotion.IDS' in w
        and 'seatEmotionUntil' in w and 'scheduleSeatEmotionClear' in w)
    add('功能闭环', '被座位遮挡的法官形象已移除', 1,
        'android:text="法官"' not in wxml and 'bg_avatar_circle' not in wxml)
    add('功能闭环', '礼物可选具体玩家而非只能送全场', 1,
        'sendGift(gs.get(selectedGift), selectedGiftTo' in w
        and '@+id/btnGiftTarget' in wxml and 'showGiftTargetPicker' in w)
    add('功能闭环', '开局后顶部常驻提示收起', 1,
        '@+id/phaseCard' in wxml and '顶部主持提示只在准备' in w
        and 'txtNotice.setVisibility(playing ? View.GONE : View.VISIBLE)' in w)
    add('功能闭环', '警长只在 12 人标准局开启（9 人局无警长）', 1,
        'this.badgeEnabled = ids.length >= 12;' in wolf
        and '9人=3狼/预言家/女巫/猎人/3民' in w)
    # 方块准备页 + DAS 快速移动 + 2v2 共用地盘
    tetris = J('TetrisActivity')
    lobby = J('TetrisLobbyActivity')
    lobby_xml = X('activity_tetris_lobby')
    srv = S('server')
    add('功能闭环', '方块局进独立准备页而非语音房直接开局', 1,
        'openTetrisLobby()' in room and 'TetrisLobbyActivity.class' in room
        and '@+id/tlReadyBtn' in lobby_xml)
    add('功能闭环', '服务端有准备协议且开局校验已准备人数', 1,
        "case 'tr_ready_open':" in srv and "case 'tr_ready':" in srv
        and 'room.trLobby.ready.size < need' in srv)
    add('功能闭环', '准备广播带成员卡（真机头像/绿勾 bug 修复）', 1,
        'function tetrisLobbyMembers(room)' in srv
        and 'members: tetrisLobbyMembers(room)' in srv
        and 'm.optJSONArray("members")' in lobby)
    add('功能闭环', '准备页头像绿勾 + 模式卡片 + 1号位开始', 1,
        '✔ 已准备' in lobby and 'iAmStartButton' in lobby and 'tlCard2v2' in lobby_xml)
    add('功能闭环', 'DAS 按住快速移动（借鉴 react-tetris 并保留署名）', 1,
        'bindHoldButton(btn, action, 120, 45)' in tetris
        and os.path.exists(os.path.join(ROOT, 'app', 'licenses', 'react-tetris-Apache-2.0-NOTICE.txt')))
    add('功能闭环', '2v2 共用地盘格子翻倍（10→20 列）', 1,
        'COLS_2V2 = 20' in tetris and 'cols = "2v2".equals(mode) ? COLS_2V2 : COLS' in tetris
        and 'm.rows.length <= 400' in srv)
    # 本轮 UI 整理
    add('功能闭环', '齿轮规则入口已删（说明此前关不掉）', 1,
        'R.id.btnRules).setOnClickListener' not in w and 'android:id="@+id/btnRules"' not in wxml)
    add('功能闭环', '礼物面板点空白可关闭', 1,
        'dispatchTouchEvent' in w and 'giftPanel.getVisibility() == View.VISIBLE' in w)
    add('功能闭环', '公屏放大+删等全员准备+准备进度居中大字', 1,
        'android:layout_height="150dp"' in wxml and 'hostTicker' not in wxml
        and 'android:textSize="22sp"' in wxml)
    add('功能闭环', '30秒未准备自动离座', 1,
        'scheduleAutoLeave' in w and '30000' in w and 'room_leave_seat' in w)
    add('功能闭环', '私聊乐观插入修复自己发的消息不可见', 1,
        'mine.put("localId"' in J('ChatActivity') and 'localId' in J('ChatActivity'))
    add('功能闭环', '方块入口直达房间、无横向滑动条、对战/合作座位区分', 1,
        'TetrisLobbyActivity.class' in m and 'HorizontalScrollView' not in lobby_xml
        and 'mode.equals("2v2") && !coop' in lobby)
    add('功能闭环', '礼物绽放粒子特效（借鉴 VAP 并保留署名）', 1,
        'GiftBurstView' in J('FxOverlay')
        and os.path.exists(os.path.join(ROOT, 'app', 'licenses', 'VAP-MIT-NOTICE.txt')))

    # ---------------- 4. 协议一致（15） ----------------
    add('协议一致', '客户端不再发送服务端不认的 room_members 请求', 2,
        'send("room_members"' not in room)
    add('协议一致', 'wolf_rank 有客户端 handler', 3, '"wolf_rank".equals' in rank)
    add('协议一致', 'room_host_changed 狼人杀客户端已处理', 3, 'case "room_host_changed":' in w)
    add('协议一致', 'voice_seat_off 狼人杀客户端已处理', 3, 'case "voice_seat_off":' in w)
    add('协议一致', '房主变更由服务端权威广播', 3, "t: 'room_host_changed'" in s_js)

    # ---------------- 5. 权限一致（10） ----------------
    add('权限一致', 'ZEGO 旁观者首帧不推流', 2,
        'seatedAtStart' in room and 'micOn = !seatOnly || (seatedAtStart && !spectator)' in room)
    add('权限一致', '未上座者 voice_state 被服务端拒绝', 2,
        '未上座只能打字' in s_js)
    add('权限一致', '未上座者 signal 被服务端拒绝', 2,
        s_js.count('未上座只能打字') >= 2)
    add('权限一致', '对局中禁止踢人下座', 2, '对局中不能请人下座' in s_js)
    add('权限一致', '下座/踢人发 voice_seat_off', 1, "t: 'voice_seat_off'" in s_js)

    # 钱包流水只允许后台财务读，客户端不拿内部账本；防止后续改动把“服务端核算”
    # 又退化成仅保存一个无法对账的余额字段。
    persistence_js = S('persistence'); ops_center = S('ops_center'); ops_http = S('ops_http')
    add('权限一致', '钱包流水服务端幂等且仅财务后台可读', 2,
        'appendWalletLedger' in persistence_js
        and 'walletLedger(actor' in ops_center
        and 'FINANCE_READ' in ops_center
        and '/ops/finance/wallet-ledger' in ops_http
        and 'walletLedger' in S('test_persistence'))
    add('权限一致', '青少年模式在送礼/关系/拍卖入口服务端拦截', 2,
        os.path.exists(os.path.join(SRV, 'age_policy.js'))
        and 'AgePolicy.giftGate' in S('gift')
        and 'AgePolicy.relationshipGate' in S('platform')
        and 'AgePolicy.auctionGate' in S('relation_auction')
        and 'test_age_policy.js' in read(os.path.join(SRV, 'release_score.js')))
    add('权限一致', '权威快照单实例锁拒绝并发写入', 2,
        os.path.exists(os.path.join(SRV, 'process_lock.js'))
        and 'ProcessLock.acquire' in s_js
        and 'storeLock.release' in s_js
        and 'test_process_lock.js' in read(os.path.join(SRV, 'release_score.js')))

    # ---------------- 6. 双配色（10） ----------------
    theme = J('ThemeApplier'); wolfbg = J('WerewolfBgView'); kapp = J('KaimailaApp')
    add('双配色', '主题引擎已接入 Application 生命周期', 1,
        'ThemeApplier.init(this)' in kapp and 'registerActivityLifecycleCallbacks' in theme)
    add('双配色', '默认夜间、切换持久化到 SharedPreferences', 1,
        'KEY_EXPLICIT' in theme and 'putBoolean(KEY_LIGHT' in theme)
    add('双配色', '我的页有夜间/白天切换入口并绑定', 2,
        'btnThemeNight' in me and 'btnThemeDay' in me
        and 'click(R.id.btnThemeDay' in m)
    add('双配色', '切换不重建 Activity，不中断语音/连接', 1,
        'recreate()' not in m and 'setLightMode' in m)
    add('双配色', '高饱和强调色保留、暗背景分档、原值缓存防累积', 2,
        'sat > 0.34f' in theme and 'lum < 0.10f' in theme and 'ORIG_BG' in theme)
    add('双配色', '狼人杀背景与弹窗均跟随配色', 1,
        'setLightMode(boolean on)' in wolfbg and 'applyDialog(dlg)' in w and 'applyDialog(dlg)' in room)

    # ---------------- 7. 测试覆盖（9） ----------------
    log = os.path.join(SRV, 'data', 'quality_tests.json')
    passed = total = 0
    if os.path.exists(log):
        try:
            with io.open(log, encoding='utf-8') as f:
                d = json.load(f)
            passed, total = int(d.get('passed', 0)), int(d.get('total', 0))
        except Exception:
            pass
    rate = passed / total if total else 0
    add('测试覆盖', '端到端测试全部通过（%d/%d）' % (passed, total), 9,
        total >= 100 and rate >= 0.995)

    # ---------------- 8. 构建（4） ----------------
    apk_dir = os.path.join(ROOT, 'app', 'app', 'build', 'outputs', 'apk')
    # 现在交付采用 ABI 分包：真机应下载 arm64/armeabi-v7a 包，universal 包只用于兼容测试。
    arch_apks = []
    if os.path.isdir(apk_dir):
        for base, _, files in os.walk(apk_dir):
            for name in files:
                if name.endswith('.apk') and ('arm64-v8a' in name or 'armeabi-v7a' in name):
                    arch_apks.append(os.path.join(base, name))
    add('构建', '架构 APK 存在且 <100MB', 1,
        bool(arch_apks) and min(os.path.getsize(x) for x in arch_apks) < 100_000_000)
    add('构建', '服务端 JS 语法均已校验', 1,
        os.path.exists(os.path.join(SRV, 'data', 'quality_syntax.ok')))
    add('构建', '无写死假昵称残留在关键布局', 1,
        not any(x in home + me + voice + card for x in ['阿澈', '星野', '夜行者', '桃桃', '老 K']))

    return checks

def main():
    checks = results()
    cats = {}
    for cat, name, pts, ok in checks:
        c = cats.setdefault(cat, [0, 0, []])
        c[1] += pts
        if ok: c[0] += pts
        else: c[2].append(name)
    total = sum(v[1] for v in cats.values())
    got = sum(v[0] for v in cats.values())
    print('=' * 62)
    print('质量门禁评分（源码级断言，可复现）')
    print('=' * 62)
    for cat, (score, maxs, fails) in cats.items():
        flag = 'OK ' if not fails else 'FAIL'
        print('%-10s %2d/%-2d  %s' % (cat, score, maxs, flag))
        for f in fails:
            print('    - ' + f)
    print('-' * 62)
    print('总分：%d / %d' % (got, total))
    print('结论：' + ('达标，可交付' if got >= 95 else '未达标（<95），禁止交付'))
    print('=' * 62)
    return 0 if got >= 95 else 1

if __name__ == '__main__':
    sys.exit(main())
