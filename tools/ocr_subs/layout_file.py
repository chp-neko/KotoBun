"""把检测到的字幕位置写成 `<视频名>.layout.json`，KotoBun 导入后可以自动把识别出来的字幕
放回原字幕所在的位置，不用手动拖滑块。

坐标都是相对画面的比例（0~1），x0, y0, x1, y1。纯逻辑，不依赖 OpenCV，有单元测试。
"""

from __future__ import annotations

import json
from pathlib import Path

Box = tuple[float, float, float, float]

VERSION = 1


def build_layout_dict(zh_region: Box, ja_region: Box, zh_text: Box | None = None, ja_text: Box | None = None) -> dict:
    """
    zh_region / ja_region：识别区域（一定有）。
    zh_text / ja_text：紧贴文字的位置（自动检测才有）。没有时退回识别区域，位置会粗一些。
    """
    zt = zh_text or zh_region
    jt = ja_text or ja_region
    order = "zh-ja" if (zt[1] + zt[3]) <= (jt[1] + jt[3]) else "ja-zh"
    r = lambda b: [round(float(v), 4) for v in b]  # noqa: E731
    return {
        "version": VERSION,
        "order": order,
        "exact": zh_text is not None and ja_text is not None,
        "zh": {"text": r(zt), "region": r(zh_region)},
        "ja": {"text": r(jt), "region": r(ja_region)},
    }


def write_layout_file(path: Path, layout: dict) -> None:
    path.write_text(json.dumps(layout, ensure_ascii=False, indent=2), encoding="utf-8")
