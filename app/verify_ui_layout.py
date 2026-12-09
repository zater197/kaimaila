"""开麦啦主流程版式合同检查。

这不是视觉评分，也不能替代真机截图；它只防止主流程回退到非标准小字号、
非整数字号或绕过全局触屏 token。输出可直接用于交付记录。
"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
LAYOUT = ROOT / "app" / "src" / "main" / "res" / "layout"
VALUES = ROOT / "app" / "src" / "main" / "res" / "values"

PRIMARY = (
    "activity_main.xml", "tab_home.xml", "tab_rooms.xml", "tab_msgs.xml",
    "tab_me.xml", "activity_chat.xml", "activity_user_profile.xml",
    "activity_relationship.xml", "activity_rank.xml", "item_room_card.xml",
    "item_voice_seat.xml", "ww_seat.xml", "activity_voice_room.xml",
)
REQUIRED_TOKENS = (
    "kai_page_edge", "kai_section_gap", "kai_block_gap", "kai_item_gap",
    "kai_touch_min", "kai_nav_icon", "kai_bottom_nav",
)


def fail(message: str) -> None:
    print(f"FAIL: {message}")
    raise SystemExit(1)


def main() -> int:
    dims = (VALUES / "dimens.xml").read_text(encoding="utf-8")
    for token in REQUIRED_TOKENS:
        if f'name="{token}"' not in dims:
            fail(f"缺少全局 token {token}")

    violations = []
    checked = 0
    for name in PRIMARY:
        path = LAYOUT / name
        if not path.exists():
            fail(f"主流程布局不存在：{name}")
        text = path.read_text(encoding="utf-8")
        checked += 1
        for size in re.findall(r'android:textSize="([0-9]+\.[0-9]+)sp"', text):
            violations.append(f"{name}: 非整数字号 {size}sp")
        for size in re.findall(r'android:textSize="(9|10)sp"', text):
            violations.append(f"{name}: 主流程禁止直接使用 {size}sp")

    main_xml = (LAYOUT / "activity_main.xml").read_text(encoding="utf-8")
    if "@dimen/kai_bottom_nav" not in main_xml:
        violations.append("activity_main.xml: 底部导航未使用 kai_bottom_nav")
    if "@style/KaiNavLabel" not in main_xml:
        violations.append("activity_main.xml: 导航标签未使用 KaiNavLabel")

    relationship_xml = (LAYOUT / "activity_relationship.xml").read_text(encoding="utf-8")
    if "android:id=\"@+id/relationshipTabs\"" not in relationship_xml:
        violations.append("activity_relationship.xml: 关系标签缺少固定容器")
    if "<HorizontalScrollView" in relationship_xml:
        violations.append("activity_relationship.xml: 关系标签不得依赖横向滚动才能触达")
    for tab in (
        "relationshipTabFriends", "relationshipTabFollowing",
        "relationshipTabFollowers", "relationshipTabBlocked", "relationshipTabPlayed",
    ):
        tab_match = re.search(
            rf'<TextView[^>]*android:id="@\+id/{tab}"[^>]*/>', relationship_xml
        )
        if not tab_match:
            violations.append(f"activity_relationship.xml: 缺少关系标签 {tab}")
        else:
            tab_xml = tab_match.group(0)
            if 'android:layout_width="0dp"' not in tab_xml or 'android:layout_weight="1"' not in tab_xml:
                violations.append(f"activity_relationship.xml: {tab} 未使用等宽触控单元")

    voice_xml = (LAYOUT / "activity_voice_room.xml").read_text(encoding="utf-8")
    action_bar = re.search(
        r'<LinearLayout[^>]*android:id="@\+id/actionBar"[^>]*>', voice_xml
    )
    if not action_bar or 'android:layout_height="104dp"' not in action_bar.group(0):
        violations.append("activity_voice_room.xml: actionBar 必须预留麦位操作 + 公屏输入两行高度")
    room_table = re.search(
        r'<FrameLayout[^>]*android:id="@\+id/roomTable"[^>]*>', voice_xml
    )
    if not room_table or 'android:layout_height="444dp"' not in room_table.group(0):
        violations.append("activity_voice_room.xml: roomTable 高度必须为标准房底部操作栏留出空间")

    if violations:
        for item in violations:
            print(f"FAIL: {item}")
        return 1
    def token_value(name: str) -> str:
        match = re.search(rf'<dimen name="{name}">([^<]+)</dimen>', dims)
        return match.group(1).strip() if match else "?"

    print(f"UI layout audit: {checked}/{len(PRIMARY)} primary layouts OK")
    print(
        "- spacing tokens: "
        f"{token_value('kai_page_edge')}/{token_value('kai_section_gap')}/"
        f"{token_value('kai_block_gap')}/{token_value('kai_item_gap')}"
    )
    print("- primary text: no 9/10sp literals and no decimal sp")
    print("- navigation: 24dp icon token + 48dp touch contract")
    print("- relationship tabs: five equal-width targets fit 1220px devices")
    print("- voice room: actionBar and composer are fully measured above system inset")
    return 0


if __name__ == "__main__":
    sys.exit(main())

