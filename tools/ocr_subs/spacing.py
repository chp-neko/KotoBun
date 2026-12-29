"""根据 OCR 给出的逐字位置，在字幕里原本有空格的地方补回空格。

OCR 模型输出的文字没有空格，会把“ね 子猫ちゃん”读成“ね子猫ちゃん”。但画面里两个词之间是有
明显空位的（实测：正常相邻字的间隙是字高的 0~0.2 倍，词之间的空位是 0.8 倍），可以由此还原。

纯逻辑，不依赖 OpenCV 和 OCR，有单元测试。
"""

from __future__ import annotations

from dataclasses import dataclass

# 间隙超过字高的这个倍数，就认为中间有空格。
# 实测：字距 0~0.2 倍字高，词间空位 ≥ 0.8 倍。取中间值 0.5，对字体的小差异留有余量。
GAP_RATIO = 0.5


@dataclass
class Glyph:
    ch: str
    x0: float
    x1: float
    height: float


def join_with_spaces(glyphs: list[Glyph], gap_ratio: float = GAP_RATIO) -> str:
    """
    把一行里按从左到右排好的字拼成文字，间隙大的地方补一个空格。
    OCR 自己已经输出了空格字符的，保留它，不重复补。
    """
    if not glyphs:
        return ""
    heights = sorted(g.height for g in glyphs if g.height > 0)
    if not heights:
        return "".join(g.ch for g in glyphs)
    unit = heights[len(heights) // 2]  # 字高中位数，作为“一个字有多大”的参照

    out: list[str] = [glyphs[0].ch]
    for prev, cur in zip(glyphs, glyphs[1:]):
        gap = cur.x0 - prev.x1
        spaced = prev.ch.isspace() or cur.ch.isspace()
        if gap > unit * gap_ratio and not spaced:
            out.append(" ")
        out.append(cur.ch)
    # 全角空格统一成半角，避免 KotoBun 里出现很宽的缺口
    return "".join(out).replace("　", " ").strip()


