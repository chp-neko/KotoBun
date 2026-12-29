"""把逐帧的 OCR 结果合并成带时间轴的字幕条目，并写成 srt。

纯逻辑，不依赖 OpenCV / OCR，方便单独测试，也方便以后移植到 JS。
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from difflib import SequenceMatcher


@dataclass
class Sample:
    """某个采样时刻、某一行字幕的识别结果。text 为 None 表示这一刻这一行没有字幕。"""

    t: float
    text: str | None
    conf: float = 0.0


@dataclass
class Segment:
    start: float
    end: float
    text: str


def normalize(s: str) -> str:
    """去掉空白和标点，只保留文字，用来比较两次识别是不是同一句。"""
    return re.sub(r"[\s\W_]+", "", s)


def similar(a: str, b: str, threshold: float) -> bool:
    if a == b:
        return True
    if not a or not b:
        return False
    return SequenceMatcher(None, a, b).ratio() >= threshold


@dataclass
class SegmentBuilder:
    """按时间顺序合并同一行的采样。只公开已结束的句子，避免后续投票或补帧改变文字和时间。"""

    dt: float
    min_conf: float = 0.6
    min_chars: int = 1
    min_samples: int = 2
    solo_conf: float = 0.9
    max_gap: float = 0.6
    sim: float = 0.8
    segments: list[Segment] = field(default_factory=list, init=False)
    _run: list[Sample] = field(default_factory=list, init=False)

    def add(self, sample: Sample) -> None:
        text = normalize(sample.text or "")
        valid = sample.text is not None and sample.conf >= self.min_conf and len(text) >= self.min_chars
        if self._run:
            last = self._run[-1]
            gap = sample.t - last.t - self.dt
            # 允许短暂漏识别。只有超过容许间隔或确认换句，上一句才不会再延长。
            if gap > self.max_gap or (valid and not similar(normalize(last.text or ""), text, self.sim)):
                self.finish()
        if valid:
            self._run.append(sample)

    def finish(self) -> None:
        if not self._run:
            return
        run, self._run = self._run, []
        best_conf = max(s.conf for s in run)
        if len(run) < self.min_samples and best_conf < self.solo_conf:
            return

        # 按规范化后的文本分组投票
        groups: dict[str, list[Sample]] = defaultdict(list)
        for s in run:
            groups[normalize(s.text or "")].append(s)
        winner = max(groups.values(), key=lambda g: (len(g), sum(x.conf for x in g)))
        text = max(winner, key=lambda x: x.conf).text or ""

        prev_end = self.segments[-1].end if self.segments else 0.0
        start = max(run[0].t - self.dt / 2, prev_end)
        end = run[-1].t + self.dt / 2
        if end > start:
            self.segments.append(Segment(start, end, text))


def build_segments(samples: list[Sample], dt: float, **options) -> list[Segment]:
    """批量处理时先按采样时间排序，合并规则与逐帧处理一致。"""
    builder = SegmentBuilder(dt, **options)
    for sample in sorted(samples, key=lambda x: x.t):
        builder.add(sample)
    builder.finish()
    return builder.segments


def usable_cache(records: list[dict], start_t: float, dt: float) -> list[dict]:
    """
    判断缓存能不能用来续跑。必须从本次要求的起点开始、中间没有空缺，否则丢弃。

    之前的试跑（比如 --start 300）留下的缓存是从 300 秒开始的；如果直接从它的末尾续跑，
    0~300 秒就会被整段漏掉。
    """
    if not records:
        return []
    # 采样点对齐视频帧，保存时取整到毫秒。按序号核对，避免续算跳过缺帧或重复一段。
    first = 0
    for i, row in enumerate(records):
        t = row.get("t") if isinstance(row, dict) else None
        if type(t) not in (int, float) or not 0 <= t <= max(start_t, 0) + (i + 1) * dt:
            return []
        if i == 0:
            first = round(t / dt)
            if first > round(start_t / dt):
                return []
        if abs(t - (first + i) * dt) > 0.000501:
            return []
    return records


def format_srt_time(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def to_srt(segments: list[Segment]) -> str:
    out = []
    for i, seg in enumerate(segments, 1):
        out.append(f"{i}\n{format_srt_time(seg.start)} --> {format_srt_time(seg.end)}\n{seg.text}\n")
    return "\n".join(out)
