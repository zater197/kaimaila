#!/bin/bash
# 模拟器自动验收：装机 → 五页截图 → 狼人杀凑AI开局 → 准备态/游戏态截图
# 用法: bash auto_verify.sh <输出目录名>
set -u
ADB=/c/Users/sky/AppData/Local/Android/Sdk/platform-tools/adb.exe
APK="C:\\apkwork\\kaimaila\\app\\app\\build\\outputs\\apk\\debug\\app-debug.apk"
OUT=/c/apkwork/kaimaila/shots/${1:-emu}
mkdir -p "$OUT"
export MSYS_NO_PATHCONV=1

fg() { "$ADB" shell dumpsys activity activities 2>/dev/null | grep mResumedActivity | head -1; }
shot() { "$ADB" exec-out screencap -p > "$OUT/$1.png"; echo "  📸 $1 ($(stat -c%s "$OUT/$1.png") B)"; }
tap() { "$ADB" shell input tap "$1" "$2"; sleep "${3:-2}"; }
# 点击带 resource-id 的控件中心（uiautomator 实时取坐标）
tapid() {
  local id="$1"; shift
  for i in 1 2 3; do
    "$ADB" shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && break; sleep 1
  done
  local b=$("$ADB" shell cat /sdcard/ui.xml 2>/dev/null | tr '>' '\n' | grep "resource-id=\".*id/$id\"" | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -1)
  [ -z "$b" ] && { echo "  ✗ 找不到 $id"; return 1; }
  local x1 y1 x2 y2; read x1 y1 x2 y2 < <(echo "$b" | tr -dc '0-9\n' | tr '\n' ' ' | awk '{print $1,$2,$3,$4}')
  tap $(( (x1+x2)/2 )) $(( (y1+y2)/2 )) "${1:-2}"
}

echo "== 1. 装机 =="
"$ADB" install -r "$APK" 2>&1 | tail -1
"$ADB" shell wm size; "$ADB" shell wm density

echo "== 2. 启动 =="
"$ADB" shell am start -n com.kaimaila.app/.MainActivity >/dev/null 2>&1; sleep 5
echo "  前台: $(fg)"
shot 01_launch

echo "== 3. 四个 Tab =="
for t in navHome:02_home navRooms:03_rooms navMsgs:04_msgs navMe:05_me; do
  id=${t%%:*}; name=${t##*:}
  tapid "$id" 2 >/dev/null && shot "$name"
done

echo "== 4. 进狼人杀 =="
tapid navHome 2 >/dev/null
tapid gameWolf 5 >/dev/null || { echo "  ✗ 首页无 gameWolf"; exit 1; }
echo "  前台: $(fg)"
shot 06_room_after_match
tapid vrWolf 5 >/dev/null
echo "  前台: $(fg)"
shot 07_wolf_lobby_empty

echo "== 5. 凑 8 个 AI =="
for i in 1 2 3 4 5 6 7 8; do tapid btnFillAI 1 >/dev/null 2>&1 || tapid vrAiFill 1 >/dev/null 2>&1; done
sleep 3
shot 08_wolf_lobby_full

echo "== 6. 开局 =="
tapid btnStart 6 >/dev/null
shot 09_wolf_role_card
# 关闭身份卡（点确定）
tapid btnPopOk 3 >/dev/null 2>&1 || "$ADB" shell input keyevent 4; sleep 2
shot 10_wolf_game_night
sleep 12
shot 11_wolf_game_speech

echo "== 完成，截图目录: $OUT =="
ls "$OUT"
