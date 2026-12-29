"""自动检测双语硬字幕的位置：画面下方有几行字幕、各在什么高度、哪一行是中文、哪一行是日文。

不同视频的字幕行位置差别很大（《蜡笔小新》日文在画面 94.5% 以下，《重启人生》在 93% 以下），
用固定的识别区域会把字顶切掉，导致乱码或漏句。这里先抽一批帧，找出字幕行的位置再决定区域。

纯逻辑部分（find_bands / build_regions / classify_bands）不依赖 OpenCV，有单元测试。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Protocol

import cv2

from hardsub import sample_times
from textfix import is_noise
from videoio import open_video
from vision import TextLine

# 只在画面下方这一部分里找字幕行
STRIP_TOP = 0.65
GAP = 0.025  # 文字行中心的高度差小于画面高度的 2.5%，算同一条字幕带
X_PAD = 0.04
_KANA = re.compile(r"[぀-ゟ゠-ヿ]")

Box = tuple[float, float, float, float]  # x0, y0, x1, y1，相对整个画面（0~1）


@dataclass
class Band:
    y0: float
    y1: float
    x0: float
    x1: float
    count: int


@dataclass
class Layout:
    ok: bool
    zh: Box | None = None  # 识别用的区域（带余量）
    ja: Box | None = None
    zh_text: Box | None = None  # 字幕文字本身所在的位置（紧贴文字，用来在播放器里对位）
    ja_text: Box | None = None
    bands: list[Band] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def _pct(values: list[float], q: float) -> float:
    s = sorted(values)
    return s[min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))]


def find_bands(boxes: list[Box], frames: int) -> list[Band]:
    """
    boxes：所有抽样帧里检测到的文字行（相对整个画面的坐标）。
    返回稳定出现的字幕带，从上到下排序。出现次数太少的（偶然的招牌、台标）会被丢掉。
    """
    if not boxes:
        return []
    boxes = sorted(boxes, key=lambda b: (b[1] + b[3]) / 2)
    clusters: list[list[Box]] = [[boxes[0]]]
    for b in boxes[1:]:
        prev = clusters[-1][-1]
        if (b[1] + b[3]) / 2 - (prev[1] + prev[3]) / 2 > GAP:
            clusters.append([])
        clusters[-1].append(b)

    biggest = max(len(c) for c in clusters)
    need = max(3, int(0.15 * biggest), int(0.08 * frames))
    bands: list[Band] = []
    for c in clusters:
        if len(c) < need:
            continue
        bands.append(
            Band(
                y0=_pct([b[1] for b in c], 0.1),
                y1=_pct([b[3] for b in c], 0.9),
                # 横向取最大范围：长句出现的概率虽然低，一旦被切掉两端就丢字，宁可多留一些
                x0=min(b[0] for b in c),
                x1=max(b[2] for b in c),
                count=len(c),
            )
        )
    return sorted(bands, key=lambda b: b.y0)


def classify_bands(upper_kana: int, lower_kana: int) -> str:
    """
    根据两条字幕带里读到的假名数量，判断哪一条是日文。
    返回 'zh-ja'（上中文下日文）、'ja-zh'（上日文下中文）或 'unknown'。
    """
    if upper_kana == lower_kana or max(upper_kana, lower_kana) < 3:
        return "unknown"
    return "ja-zh" if upper_kana > lower_kana else "zh-ja"


def build_regions(bands: list[Band], order: str) -> tuple[Box, Box] | None:
    """用两条字幕带算出识别区域。order 是 'zh-ja' 或 'ja-zh'（从上到下的语言顺序）。"""
    if len(bands) < 2:
        return None
    # 取出现次数最多的两条，再按位置排序
    top2 = sorted(sorted(bands, key=lambda b: b.count, reverse=True)[:2], key=lambda b: b.y0)
    upper, lower = top2
    x0 = max(0.0, min(upper.x0, lower.x0) - X_PAD)
    x1 = min(1.0, max(upper.x1, lower.x1) + X_PAD)
    split = (upper.y1 + lower.y0) / 2  # 两行之间的空隙正中
    top = max(0.0, upper.y0 - (0.01 + 0.3 * (upper.y1 - upper.y0)))
    bottom = min(1.0, lower.y1 + (0.005 + 0.3 * (lower.y1 - lower.y0)))
    upper_box: Box = (x0, top, x1, split)
    lower_box: Box = (x0, split, x1, bottom)
    return (upper_box, lower_box) if order == "zh-ja" else (lower_box, upper_box)


def build_text_boxes(bands: list[Band], order: str) -> tuple[Box, Box] | None:
    """两行字幕文字本身的位置（不含识别用的余量）。返回 (中文行, 日文行)。"""
    if len(bands) < 2:
        return None
    upper, lower = sorted(sorted(bands, key=lambda b: b.count, reverse=True)[:2], key=lambda b: b.y0)
    ub: Box = (upper.x0, upper.y0, upper.x1, upper.y1)
    lb: Box = (lower.x0, lower.y0, lower.x1, lower.y1)
    return (ub, lb) if order == "zh-ja" else (lb, ub)


class _Detector(Protocol):
    def detect(self, image_bgr) -> list[TextLine]: ...
    def read(self, crop_bgr) -> tuple[str, float]: ...


def calibrate(
    video: Path,
    zh_ocr: _Detector,
    ja_ocr: _Detector,
    samples: int = 30,
    progress: Callable[[int, int], None] | None = None,
) -> Layout:
    opened = open_video(video, cv2.VideoCapture)
    cap = opened.cap
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
        times = sample_times(total / fps if total else 0.0, samples)
        if not times:
            return Layout(False, notes=["读不到视频长度"])

        boxes: list[Box] = []
        frames_with_text = 0
        grabbed: list = []  # (frame, [Box]) 用于之后判断语言
        from worker_control import checkpoint
        for i, t in enumerate(times):
            checkpoint()
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            ok, frame = cap.read()
            if not ok:
                continue
            h, w = frame.shape[:2]
            top = int(h * STRIP_TOP)
            strip = frame[top:, :]
            sh = strip.shape[0]
            found: list[Box] = []
            for ln in zh_ocr.detect(strip):
                if ln.conf < 0.5 or is_noise(ln.text) or not ln.text.strip():
                    continue
                if (ln.y1 - ln.y0) / sh < 0.05:  # 太扁的框多半是线条
                    continue
                found.append(
                    (
                        max(0.0, ln.x0 / w),
                        STRIP_TOP + ln.y0 / sh * (1 - STRIP_TOP),
                        min(1.0, ln.x1 / w),
                        STRIP_TOP + ln.y1 / sh * (1 - STRIP_TOP),
                    )
                )
            if found:
                frames_with_text += 1
                boxes.extend(found)
                grabbed.append((frame, found))
            if progress:
                progress(i + 1, len(times))

        bands = find_bands(boxes, frames_with_text)
        layout = Layout(False, bands=bands)
        if len(bands) < 2:
            layout.notes.append(
                "只找到 1 条字幕带，可能是单语字幕，或者抽到的帧里字幕太少。" if bands else "没有找到字幕。"
            )
            return layout

        # 判断上下两条带各是什么语言：用日文模型读几个样本，数假名
        top2 = sorted(sorted(bands, key=lambda b: b.count, reverse=True)[:2], key=lambda b: b.y0)
        kana = [0, 0]
        for frame, found in grabbed[:12]:
            checkpoint()
            h, w = frame.shape[:2]
            for idx, band in enumerate(top2):
                hit = [b for b in found if band.y0 - 0.01 <= (b[1] + b[3]) / 2 <= band.y1 + 0.01]
                if not hit:
                    continue
                b = hit[0]
                crop = frame[int(max(0, b[1] - 0.005) * h) : int(min(1, b[3] + 0.005) * h), int(b[0] * w) : int(b[2] * w)]
                text, _ = ja_ocr.read(crop)
                kana[idx] += len(_KANA.findall(text))
        order = classify_bands(kana[0], kana[1])
        if order == "unknown":
            order = "zh-ja"
            layout.notes.append("无法确定哪一行是日文，按“上中文、下日文”处理。如果不对，请手动指定 --zh-region / --ja-region。")

        regions = build_regions(bands, order)
        if regions is None:
            return layout
        layout.zh, layout.ja = regions
        texts = build_text_boxes(bands, order)
        if texts:
            layout.zh_text, layout.ja_text = texts
        layout.ok = True
        layout.notes.append(f"上下顺序：{'上中文、下日文' if order == 'zh-ja' else '上日文、下中文'}")
        return layout
    finally:
        opened.close()
