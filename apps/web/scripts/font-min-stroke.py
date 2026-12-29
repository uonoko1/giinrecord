"""BIZ UDPGothic の横線 1 本だけの字が、画素に合わせる命令（ヒント）で高さ 0 に潰れないようにする。

上流の命令は線の両端を別々に丸める（MDAP, MDAP）ので、10・11・13・16px などで重なって消える。
2 つ目を「1 つ目からの太さを 1 画素以上で丸める」（MDRP[min, round]）に替える。輪郭と幅は変えない。
使い方は docs/ops/fonts.md の手順 A-2。何度流しても結果は同じ（変える字が無いファイルは書かない）。
"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

CHARS = "_\u00af\u0304\u2013\u2014\u2015\u2212"
SVTCA_Y, MDAP_ROUND, MDRP_MIN_ROUND = 0x00, 0x2F, 0xCC
OLD = bytes([SVTCA_Y, MDAP_ROUND, MDAP_ROUND])
NEW = bytes([SVTCA_Y, MDAP_ROUND, MDRP_MIN_ROUND])

for path in sorted(Path(sys.argv[1]).glob("biz-udpgothic-*.woff2")):
    font = TTFont(path, recalcBBoxes=False, recalcTimestamp=False)
    cmap = font.getBestCmap()
    changed = 0
    for name in {cmap[ord(c)] for c in CHARS if ord(c) in cmap}:
        program = font["glyf"][name].program
        code = program.getBytecode()
        if OLD in code:
            program.fromBytecode(code.replace(OLD, NEW))
            changed += 1
    if changed:
        before = path.stat().st_size
        font.save(path)
        print(f"{path.name}: {changed} 字, {before} -> {path.stat().st_size} bytes")
