"""判断视频画面里有没有烧录的字幕（硬字幕）。

做法：在视频里均匀抽取一批帧，识别画面下方的文字。硬字幕的特点是文字稳定地出现在
固定的高度（同一条“字幕带”）；画面里偶然出现的招牌、文字则位置杂乱。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Protocol

import cv2

from segments import normalize
from textfix import has_script, is_noise
from videoio import open_video
from vision import TextLine

# 只看画面下方这一部分（0.70 表示从 70% 的高度到底部）。上方的字幕（比如标牌翻译）不检查。
STRIP_TOP = 0.70
MIN_CONF = 0.75
BAND_GAP = 0.025  # 相邻文字行的高度差小于画面高度的 2.5%，算同一条字幕带


class _Detector(Protocol):
    def detect(self, image_bgr) -> list[TextLine]: ...


@dataclass
class Band:
    y0: float  # 相对画面高度，0 在顶部，1 在底部
    y1: float
    count: int


@dataclass
class HardSubReport:
    verdict: str  # hard（很可能有）/ maybe（可能有）/ none（没发现）
    frames: int = 0
    hit_frames: int = 0
    bands: list[Band] = field(default_factory=list)
    examples: list[tuple[float, str]] = field(default_factory=list)


def cluster_bands(ys: list[float], gap: float = BAND_GAP) -> list[Band]:
    """把一堆文字行的高度位置聚成几条字幕带。"""
    if not ys:
        return []
    ys = sorted(ys)
    bands: list[Band] = []
    start = prev = ys[0]
    count = 1
    for y in ys[1:]:
        if y - prev > gap:
            bands.append(Band(start, prev, count))
            start, count = y, 0
        count += 1
        prev = y
    bands.append(Band(start, prev, count))
    return bands


def judge(per_frame_ys: list[list[float]]) -> tuple[str, list[Band]]:
    """
    per_frame_ys：每个抽样帧里识别到的文字行高度（空列表表示这一帧没有文字）。
    返回 (结论, 字幕带)。

    - hard：至少 25% 的帧有文字，并且文字集中在最多两条字幕带里（占 70% 以上）
    - maybe：至少 10% 的帧有文字，但位置不够集中
    - none：其余情况
    """
    frames = len(per_frame_ys)
    hits = sum(1 for ys in per_frame_ys if ys)
    all_ys = [y for ys in per_frame_ys for y in ys]
    if frames == 0 or not all_ys:
        return "none", []

    bands = cluster_bands(all_ys)
    ranked = sorted(bands, key=lambda b: b.count, reverse=True)
    top2 = sum(b.count for b in ranked[:2]) / len(all_ys)
    keep = max(2, int(len(all_ys) * 0.1))
    main_bands = sorted((b for b in bands if b.count >= keep), key=lambda b: b.y0)

    ratio = hits / frames
    if ratio >= 0.25 and hits >= 4 and top2 >= 0.7:
        return "hard", main_bands
    if ratio >= 0.10 and hits >= 2:
        return "maybe", main_bands
    return "none", []


def sample_times(duration: float, n: int) -> list[float]:
    """在视频的 8%~92% 之间均匀取 n 个时刻（避开片头黑屏和片尾字幕表）。"""
    if duration <= 0 or n <= 0:
        return []
    return [duration * (0.08 + 0.84 * (i + 0.5) / n) for i in range(n)]


def qualifies(line: TextLine) -> bool:
    text = line.text.strip()
    return (
        line.conf >= MIN_CONF
        and len(normalize(text)) >= 2
        and has_script(text)
        and not is_noise(text)
    )


def detect_hard_subs(
    video: Path,
    ocr: _Detector,
    samples: int = 24,
    progress: Callable[[int, int], None] | None = None,
) -> HardSubReport:
    opened = open_video(video, cv2.VideoCapture)
    cap = opened.cap
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        total = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
        duration = total / fps if total else 0.0
        times = sample_times(duration, samples)
        if not times:
            return HardSubReport("none")

        per_frame: list[list[float]] = []
        examples: list[tuple[float, str]] = []
        for i, t in enumerate(times):
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            ok, frame = cap.read()
            if not ok:
                per_frame.append([])
                continue
            h, w = frame.shape[:2]
            top = int(h * STRIP_TOP)
            strip = frame[top:, :]
            if w > 1280:  # 大分辨率缩小一点，文字行检测不需要那么精细
                s = 1280 / w
                strip = cv2.resize(strip, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
            sh = strip.shape[0]
            ys: list[float] = []
            for ln in ocr.detect(strip):
                if not qualifies(ln):
                    continue
                center = ((ln.y0 + ln.y1) / 2) / sh  # 在条带里的相对高度
                ys.append(STRIP_TOP + center * (1 - STRIP_TOP))
                if len(examples) < 6:
                    examples.append((t, ln.text.strip()))
            per_frame.append(ys)
            if progress:
                progress(i + 1, len(times))

        verdict, bands = judge(per_frame)
        return HardSubReport(
            verdict=verdict,
            frames=len(per_frame),
            hit_frames=sum(1 for ys in per_frame if ys),
            bands=bands,
            examples=examples if verdict != "none" else [],
        )
    finally:
        opened.close()
