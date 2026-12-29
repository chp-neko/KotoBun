"""读取 srt 里的文字，并判断一条字幕轨实际是什么语言。

语言标签经常不可信（标成 chi 的轨道里其实是中日双语），所以按内容判断。
"""

from __future__ import annotations

import re
from pathlib import Path

_KANA = re.compile(r"[぀-ゟ゠-ヿ]")
_HAN = re.compile(r"[㐀-䶿一-鿿]")
_LATIN = re.compile(r"[A-Za-z]{2,}")
_TAGS = re.compile(r"<[^>]*>|\{\\[^}]*\}")


def read_srt_texts(path: Path) -> list[str]:
    """返回每条字幕的文字（多行用换行连接）。"""
    raw = path.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n")
    out: list[str] = []
    for block in re.split(r"\n{2,}", raw):
        lines = block.split("\n")
        idx = next((i for i, ln in enumerate(lines) if "-->" in ln), -1)
        if idx < 0:
            continue
        text = "\n".join(_TAGS.sub("", ln).strip() for ln in lines[idx + 1 :]).strip()
        if text:
            out.append(text)
    return out


def classify_language(cues: list[str]) -> tuple[str, dict[str, int]]:
    """
    返回 (类别, 统计)。类别：
      ja     日文（大部分行有假名；少数只有汉字的短句不影响）
      zh     中文（几乎没有带假名的行）
      mixed  中日双语（同一条字幕里既有日文行又有中文行），或者无法归为单一语言
      en     以英文为主
      empty  没有文字
      unknown 文字太少，判断不了
    """
    ja = zh = en = paired = 0
    for cue in cues:
        cue_ja = cue_zh = False
        for line in cue.split("\n"):
            if _KANA.search(line):
                ja += 1
                cue_ja = True
            elif _HAN.search(line):
                zh += 1
                cue_zh = True
            elif _LATIN.search(line):
                en += 1
        if cue_ja and cue_zh:
            paired += 1
    stats = {"cues": len(cues), "ja_lines": ja, "zh_lines": zh, "en_lines": en, "paired_cues": paired}
    total = ja + zh + en
    if total == 0:
        return "empty", stats
    if en / total >= 0.8:
        return "en", stats
    cjk = ja + zh
    if cjk < 3:
        return "unknown", stats

    # 双语轨道的特征：同一条字幕里既有带假名的行，又有只有汉字的行。
    # 纯日文轨道里也会有“病院”这种只有汉字的短句，但它们单独成条，不会和日文行配对。
    if paired / len(cues) >= 0.3:
        return "mixed", stats
    ratio = ja / cjk
    if ratio >= 0.7:
        return "ja", stats
    if ratio <= 0.08:
        return "zh", stats
    return "mixed", stats
