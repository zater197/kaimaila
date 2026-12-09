#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Verify local mini-game files against the checked-in provenance notice."""
from hashlib import sha256
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / "app" / "src" / "main" / "assets" / "games"
NOTICE = ROOT / "licenses" / "MOBILE-GAME-INTERNAL-SOURCE-NOTICE.txt"


def main() -> int:
    text = NOTICE.read_text(encoding="utf-8")
    expected = dict(re.findall(r"^([a-z0-9]+\.html)\s+([A-F0-9]{64})$", text, re.M))
    if len(expected) != 7:
        print(f"provenance notice has {len(expected)}/7 hashes", file=sys.stderr)
        return 2
    passed = 0
    for name, want in sorted(expected.items()):
        path = ASSETS / name
        if not path.is_file():
            print(f"MISSING {name}", file=sys.stderr)
            continue
        got = sha256(path.read_bytes()).hexdigest().upper()
        if got != want:
            print(f"MISMATCH {name}: {got} != {want}", file=sys.stderr)
            continue
        passed += 1
        print(f"OK {name}")
    print(f"结果: {passed}/{len(expected)}")
    return 0 if passed == len(expected) else 1


if __name__ == "__main__":
    raise SystemExit(main())
