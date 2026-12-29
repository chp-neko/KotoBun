"""把“字幕烧在画面里”的视频识别成带时间轴的字幕文件。

输出两个 srt（日文一个，中文一个），可以直接拖进 KotoBun：
    <视频名>.ja.srt
    <视频名>.zh.srt

默认参数针对“中文在上（黄色）、日文在下（白色）”的 4:3 视频。其他布局请先用 --probe 调整区域。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import cv2
from worker_control import checkpoint, take_priority

from segments import Sample, SegmentBuilder, to_srt, usable_cache
from textfix import fix_ja, fix_zh, usable_text
from videoio import open_video
from vision import LineOCR, crop_region, ink_ratio, signature, signature_diff, text_mask

DEFAULT_ZH_REGION = "0.08,0.86,0.92,0.945"
DEFAULT_JA_REGION = "0.08,0.945,0.92,1.0"

# 字幕像素占区域面积的比例低于它，认为这一行没有字幕
MIN_INK = 0.004
# 前后两次采样的字幕“形状”差异小于它，认为是同一句，不重复识别
SAME_SIGNATURE = 0.25
RECHECK_BELOW = 0.90
MAX_RECHECKS = 2


def parse_region(s: str) -> tuple[float, float, float, float]:
    try:
        x0, y0, x1, y1 = (float(v) for v in s.split(","))
    except ValueError:
        raise argparse.ArgumentTypeError("区域格式应为 x0,y0,x1,y1，例如 0.08,0.86,0.92,0.945") from None
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
        raise argparse.ArgumentTypeError("区域坐标必须在 0~1 之间，并且 x0<x1、y0<y1")
    return x0, y0, x1, y1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="识别烧在画面里的中日双语字幕，生成 srt")
    p.add_argument("video", type=Path, help="视频文件")
    p.add_argument("-o", "--out-dir", type=Path, help="输出目录（默认和视频放在一起）")
    p.add_argument("--fps", type=float, default=4.0, help="每秒检查几帧（默认 4，越大越精确也越慢）")
    # 不指定时自动检测字幕位置（不同视频的字幕行高度差别很大，固定区域会切掉字顶）。
    # 指定了其中一个就不再自动检测，另一个用默认值。
    p.add_argument("--zh-region", type=parse_region, default=None, help="中文行区域 x0,y0,x1,y1（相对画面 0~1）")
    p.add_argument("--ja-region", type=parse_region, default=None, help="日文行区域 x0,y0,x1,y1（相对画面 0~1）")
    # 判断“字幕有没有换句”的方式。字幕是黄字/白字，但画面里常有黄色、白色的背景，
    # 按颜色提取会被背景淹没、漏掉换句，所以默认都用边缘（any）。
    # 背景很杂乱、识别次数太多时，可以试 yellow / white 加快速度，但要抽查有没有漏句。
    p.add_argument("--zh-color", choices=["yellow", "white", "any"], default="any")
    p.add_argument("--ja-color", choices=["yellow", "white", "any"], default="any")
    p.add_argument("--start", type=float, default=0.0, help="从第几秒开始（默认 0）")
    p.add_argument("--end", type=float, default=0.0, help="到第几秒结束（默认到视频结尾）")
    p.add_argument("--min-conf", type=float, default=0.6, help="低于该置信度的识别结果会被丢弃")
    p.add_argument("--models-dir", type=Path, default=Path(__file__).parent / "models")
    p.add_argument("--no-fix", action="store_true", help="不做日文后处理（小假名修正）")
    p.add_argument("--fresh", action="store_true", help="忽略之前的进度，从头开始")
    p.add_argument(
        "--layout-only",
        action="store_true",
        help="只检测字幕位置并生成 <视频名>.layout.json，不识别文字（用来给已有的字幕补上位置文件）",
    )
    p.add_argument(
        "--probe",
        type=float,
        metavar="秒",
        help="只检查某一时刻：保存标出字幕区域的截图并打印识别结果，用来调整区域参数",
    )
    return p


# --------------------------------------------------------------------- 区域

def resolve_regions(args: argparse.Namespace, zh_ocr: LineOCR, ja_ocr: LineOCR) -> None:
    """确定两行的识别区域，写回 args。手动指定的优先；都没指定就自动检测，检测不到才用默认值。"""
    from layout_detect import calibrate

    args.zh_text = args.ja_text = None  # 紧贴文字的位置，只有自动检测才有
    if args.zh_region and args.ja_region:
        return
    if args.zh_region or args.ja_region:  # 只指定了一个：另一个用默认值，不自动检测
        args.zh_region = args.zh_region or parse_region(DEFAULT_ZH_REGION)
        args.ja_region = args.ja_region or parse_region(DEFAULT_JA_REGION)
        return

    print("正在自动检测字幕位置……", flush=True)
    try:
        layout = calibrate(args.video, zh_ocr, ja_ocr)
    except OSError as e:
        print(f"  自动检测失败：{e}")
        layout = None

    if layout is not None and layout.ok:
        args.zh_region, args.ja_region = layout.zh, layout.ja
        args.zh_text, args.ja_text = layout.zh_text, layout.ja_text
        fmt = lambda r: ",".join(f"{v:.3f}" for v in r)  # noqa: E731
        print(f"  中文行区域：{fmt(layout.zh)}")
        print(f"  日文行区域：{fmt(layout.ja)}")
        for note in layout.notes:
            print(f"  · {note}")
        print("  （位置不对的话，用 --zh-region / --ja-region 手动指定）")
        return

    args.zh_region = parse_region(DEFAULT_ZH_REGION)
    args.ja_region = parse_region(DEFAULT_JA_REGION)
    print("  没能自动确定位置，改用默认区域（针对《蜡笔小新》的布局）。")
    if layout is not None:
        for note in layout.notes:
            print(f"  · {note}")
    print("  建议先用 --probe 秒数 看看红框有没有盖住字幕，再用 --zh-region / --ja-region 调整。")


def save_layout(args: argparse.Namespace, out_dir: Path) -> Path:
    """把字幕位置写成 <视频名>.layout.json，KotoBun 导入它就能自动对位。"""
    from layout_file import build_layout_dict, write_layout_file

    path = out_dir / f"{args.video.stem}.layout.json"
    write_layout_file(path, build_layout_dict(args.zh_region, args.ja_region, args.zh_text, args.ja_text))
    return path


def layout_only(args: argparse.Namespace) -> int:
    """只检测字幕位置并写出 layout.json，不识别文字。几十秒就能完成。"""
    out_dir = args.out_dir or args.video.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    resolve_regions(args, LineOCR("zh", args.models_dir), LineOCR("ja", args.models_dir))
    print(f"位置文件：{save_layout(args, out_dir)}")
    return 0


# --------------------------------------------------------------------- 调试

def probe(args: argparse.Namespace) -> int:
    try:
        video = open_video(args.video, cv2.VideoCapture)
    except OSError as e:
        print(e)
        return 1
    try:
        video.cap.set(cv2.CAP_PROP_POS_MSEC, args.probe * 1000)
        ok, frame = video.cap.read()
    finally:
        video.close()
    if not ok:
        print("读取不到这一帧，请确认时间没有超过视频长度。")
        return 1

    zh_ocr = LineOCR("zh", args.models_dir)
    ja_ocr = LineOCR("ja", args.models_dir)
    resolve_regions(args, zh_ocr, ja_ocr)
    h, w = frame.shape[:2]
    shot = frame.copy()
    for name, region, color, ocr, fix in (
        ("中文行", args.zh_region, args.zh_color, zh_ocr, fix_zh),
        ("日文行", args.ja_region, args.ja_color, ja_ocr, fix_ja),
    ):
        x0, y0, x1, y1 = region
        cv2.rectangle(shot, (int(x0 * w), int(y0 * h)), (int(x1 * w), int(y1 * h)), (0, 0, 255), 2)
        crop = crop_region(frame, region)
        mask = text_mask(crop, color)
        text, conf = ocr.read(crop)
        print(f"{name}: 字幕像素占比 {ink_ratio(mask):.3f}（阈值 {MIN_INK}），识别：{fix(text)!r}，置信度 {conf:.2f}")

    out_dir = args.out_dir or args.video.parent
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{args.video.stem}.probe.png"
    # imwrite 在 Windows 上不支持含中文的路径，用 imencode 绕开
    ok, buf = cv2.imencode(".png", shot)
    if ok:
        buf.tofile(str(out))
        print(f"已保存：{out}（红框就是识别区域）")
    return 0


# --------------------------------------------------------------------- 主流程

@dataclass
class LineState:
    sig: object = None
    result: tuple[str, float] | None = None
    remaining: int = 0
    start: int = 0

    def sample(self, name: str, sig, read: Callable[[], tuple[str, float]], records: list[dict], rec: dict) -> int:
        """只在同一行仍可疑时多读几帧，较好的结果回填至该行首次出现的时间。"""
        if sig is None:
            self.sig, self.result, self.remaining = None, None, 0
            rec[name] = None
            return 0

        changed = self.sig is None or signature_diff(sig, self.sig) >= SAME_SIGNATURE
        if changed:
            # 固定参照帧，防止几次小变化累积成另一句时仍复用旧文字。
            self.sig = sig
            self.result = None
            self.start = len(records)
            self.remaining = MAX_RECHECKS + 1

        calls = 0
        if self.remaining:
            text, conf = read()
            calls = 1
            self.remaining -= 1
            if usable_text(text, name):
                if self.result is None or conf > self.result[1]:
                    self.result = text, conf
                    for prior in records[self.start:]:
                        prior[name] = [text, conf]
                if conf >= RECHECK_BELOW:
                    self.remaining = 0
            elif changed and not text:
                # 空背景不触发额外推理。
                self.remaining = 0
        rec[name] = list(self.result) if self.result else None
        return calls


def settled_count(records: list[dict], states: dict[str, LineState]) -> int:
    return min((s.start for s in states.values() if s.remaining), default=len(records))


def settled_records(records: list[dict], states: dict[str, LineState]) -> list[dict]:
    """暂停时保留已确认的采样。续跑从仍待复核的行开始，最多回退两个采样。"""
    count = settled_count(records, states)
    return records if count == len(records) else records[:count]


PartialCallback = Callable[[str, str, float, list[tuple[float, float]]], None]


class ScanBlock:
    """一个连续采样区间。相邻区间补齐后沿时间轴重新合并边界处的句子。"""

    def __init__(self, start: int, dt: float, min_conf: float, no_fix: bool):
        self.start = start
        self.records: list[dict] = []
        self.fixes = {"ja": (lambda s: s) if no_fix else fix_ja, "zh": fix_zh}
        self.lines = {name: SegmentBuilder(dt, min_conf) for name in self.fixes}
        self.cursor = 0

    @property
    def end(self):
        return self.start + len(self.records)

    def advance(self, count: int) -> None:
        for i in range(self.cursor, count):
            row = self.records[i]
            for name, line in self.lines.items():
                item = row.get(name)
                text = self.fixes[name](item[0]) if item else None
                # 丢掉明显读错了语言的结果，比如片头曲中位置相反的中日两行。
                if text is not None and not usable_text(text, name):
                    text = None
                line.add(Sample(row["t"], text, item[1] if item and text else 0.0))
        self.cursor = count

    def finish(self) -> None:
        self.advance(len(self.records))
        for line in self.lines.values():
            line.finish()


class ScanPlan:
    """用整数采样序号调度。当前窗口扫完后自动从最早的空缺补齐。"""

    def __init__(self, dt: float, limit: int | None, duration: float, args: argparse.Namespace,
                 on_partial: PartialCallback | None):
        self.dt, self.limit, self.duration = dt, limit, duration
        self.start = max(0, round(args.start / dt))
        self.min_conf, self.no_fix = args.min_conf, args.no_fix
        self.on_partial = on_partial
        self.blocks: list[ScanBlock] = []
        self.priority: float | None = None
        self.next_update = 0.0
        self.sent_count = 0
        self.sent_text = False

    def _missing(self, index: int) -> int:
        for block in self.blocks:
            if block.start > index:
                break
            index = max(index, block.end)
        return index

    def next_sample(self) -> int | None:
        if self.priority is not None and self.limit is not None:
            target = min(self.duration, self.priority)
            first = max(self.start, math.floor((target - 3) / self.dt))
            index = self._missing(first)
            if index < self.limit and index * self.dt < target + 150:
                return index
            self.priority = None
        index = self._missing(self.start)
        return index if self.limit is None or index < self.limit else None

    def block_at(self, index: int) -> ScanBlock:
        i = 0
        for block in self.blocks:
            if block.end == index:
                return block
            if block.start > index:
                break
            i += 1
        created = ScanBlock(index, self.dt, self.min_conf, self.no_fix)
        self.blocks.insert(i, created)
        return created

    def restore(self, records: list[dict]) -> None:
        for row in records:
            index = round(row["t"] / self.dt)
            if not self.blocks or self.blocks[-1].end != index:
                self.blocks.append(ScanBlock(index, self.dt, self.min_conf, self.no_fix))
            self.blocks[-1].records.append(row)
        for block in self.blocks:
            block.advance(len(block.records))
            if block.end == self.limit:
                block.finish()

    def confirmed(self) -> list[dict]:
        return [row for block in self.blocks for row in block.records[:block.cursor]]

    def leave(self, block: ScanBlock) -> None:
        # 跳转时保留已确认的采样，待复核的最后一两帧交给补缺阶段。
        del block.records[block.cursor:]
        if not block.records:
            self.blocks.remove(block)

    def update(self, block: ScanBlock, states: dict[str, LineState]) -> bool:
        """区间连接或到达片尾时重置识别状态，防止新帧回填覆盖旧区间。"""
        i = self.blocks.index(block) + 1
        joined = i < len(self.blocks) and block.end == self.blocks[i].start
        if joined:
            block.records.extend(self.blocks.pop(i).records)
            block.advance(len(block.records))
        if block.end == self.limit:
            block.finish()
            return True
        if not joined:
            block.advance(settled_count(block.records, states))
        return joined

    def preview(self) -> None:
        if self.on_partial is None:
            return
        count = sum(b.cursor for b in self.blocks)
        if count <= self.sent_count:
            return
        now = time.monotonic()
        if now < self.next_update and (self.sent_text or not any(
                line.segments for b in self.blocks for line in b.lines.values())):
            return
        ranges = []
        for b in self.blocks:
            if not b.cursor:
                continue
            end = (b.start + b.cursor) * self.dt
            ranges.append((round(b.start * self.dt, 3), round(min(end, self.duration or end), 3)))
        tracks = [[seg for b in self.blocks for seg in b.lines[name].segments] for name in ("ja", "zh")]
        through = max((track[-1].end for track in tracks if track), default=0.0)
        self.on_partial(to_srt(tracks[0]), to_srt(tracks[1]), through, ranges)
        self.sent_count = count
        self.sent_text = bool(through)
        self.next_update = now + 1


def params_key(args: argparse.Namespace) -> str:
    keys = [
        str(args.video.resolve()),
        str(args.video.stat().st_size),
        args.fps,
        args.zh_region,
        args.ja_region,
        args.zh_color,
        args.ja_color,
        # 补空格会改变识别结果：旧版本留下的缓存不能再用
        "spacing-v1",
    ]
    return hashlib.sha1(json.dumps(keys, default=str).encode()).hexdigest()


def load_cache(path: Path, key: str, plan: ScanPlan | None = None) -> list[dict]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return []
    if not isinstance(data, dict) or data.get("key") != key or not isinstance(data.get("records"), list):
        return []
    # 损坏的记录即使能解析为 JSON，也不能用于跳过采样或生成字幕。
    for row in data["records"]:
        if not isinstance(row, dict) or not {"ja", "zh"} <= row.keys():
            return []
        for lang in ("ja", "zh"):
            item = row[lang]
            if item is not None and not (
                isinstance(item, list) and len(item) == 2 and isinstance(item[0], str)
                and type(item[1]) in (float, int) and 0 <= item[1] <= 1
            ):
                return []
    records = data["records"]
    if plan is None:
        return records
    if "grid" not in data:
        contiguous = usable_cache(records, plan.start * plan.dt, plan.dt)
        if plan.limit is not None and contiguous and round(contiguous[-1]["t"] / plan.dt) >= plan.limit:
            return []
        return contiguous
    # 只有新断点可跨越空缺。按实际帧率核对采样网格，拒绝重复、越界和乱序。
    if data["grid"] != [plan.dt, plan.start, plan.limit] or plan.limit is None:
        return []
    previous = plan.start - 1
    for row in records:
        t = row.get("t")
        if type(t) not in (int, float) or not 0 <= t < plan.limit * plan.dt:
            return []
        index = round(t / plan.dt)
        if not previous < index < plan.limit or abs(t - index * plan.dt) > 0.000501:
            return []
        previous = index
    priority = data.get("priority")
    if type(priority) in (int, float) and 0 <= priority <= plan.duration:
        plan.priority = priority
    return records


def save_cache(path: Path, key: str, records: list[dict], plan: ScanPlan | None = None) -> None:
    tmp = path.with_suffix(".tmp")
    data = {"key": key, "records": records}
    if plan is not None and plan.limit is not None:
        data.update(grid=[plan.dt, plan.start, plan.limit], priority=plan.priority)
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def run(args: argparse.Namespace, *, on_partial: PartialCallback | None = None) -> int:
    if not args.video.exists():
        print(f"找不到视频：{args.video}")
        return 1

    out_dir = args.out_dir or args.video.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    zh_ocr = LineOCR("zh", args.models_dir)
    ja_ocr = LineOCR("ja", args.models_dir)
    resolve_regions(args, zh_ocr, ja_ocr)  # 先确定区域，缓存的有效性要和区域一起判断
    layout_path = save_layout(args, out_dir)

    cache_path = out_dir / f"{args.video.stem}.ocr-cache.json"
    key = params_key(args)

    try:
        video = open_video(args.video, cv2.VideoCapture)
    except OSError as e:
        print(e)
        return 1
    cap = video.cap
    video_fps = cap.get(cv2.CAP_PROP_FPS)
    if not math.isfinite(video_fps) or video_fps <= 0:
        video_fps = 25.0
    reported_frames = cap.get(cv2.CAP_PROP_FRAME_COUNT)
    total_frames = int(reported_frames) if math.isfinite(reported_frames) and reported_frames > 0 else 0
    duration = total_frames / video_fps if total_frames > 0 else 0.0
    step = max(1, round(video_fps / args.fps))
    dt = step / video_fps
    limit = (total_frames + step - 1) // step if total_frames > 0 else None
    if args.end > 0 and limit is not None:
        specified = math.floor(args.end / dt) + 1
        limit = min(specified, limit)
    plan = ScanPlan(dt, limit, duration, args, on_partial)
    records = [] if args.fresh else load_cache(cache_path, key, plan)
    if records:
        plan.restore(records)
        print(f"从上次的进度继续：{len(records) * dt:.1f} 秒（加 --fresh 可从头开始）")

    lines = {
        "zh": (args.zh_region, args.zh_color, zh_ocr),
        "ja": (args.ja_region, args.ja_color, ja_ocr),
    }
    block = None
    next_frame = 0
    seekable = True

    ocr_calls = 0
    started = time.time()
    processed = 0
    next_progress = 0.0
    interrupted = False
    progress = len(records)

    try:
        checkpoint()
        plan.preview()
        while True:
            checkpoint()
            priority = take_priority()
            if priority is not None and seekable and duration:
                plan.priority = priority
            index = plan.next_sample()
            if index is None or (limit is None and args.end > 0 and index * dt > args.end):
                break
            if block is not None and block.end != index:
                plan.leave(block)
                block = None
                continue
            frame_idx = index * step
            if frame_idx != next_frame:
                if seekable and cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx) and abs(
                        cap.get(cv2.CAP_PROP_POS_FRAMES) - frame_idx) < 0.5:
                    next_frame = frame_idx
                elif seekable or frame_idx < next_frame:
                    # 编码不支持可靠的随机定位。重新打开后顺序读帧，仅识别尚未缓存的采样。
                    video.close()
                    video = open_video(args.video, cv2.VideoCapture)
                    cap = video.cap
                    seekable, plan.priority, next_frame = False, None, 0
                    continue
                else:
                    while next_frame < frame_idx:
                        checkpoint()
                        if not cap.grab():
                            raise RuntimeError("无法读取视频画面，请检查视频是否完整")
                        next_frame += 1
            ok, frame = cap.read()
            if not ok:
                if plan.limit is not None:
                    if seekable:
                        video.close()
                        video = open_video(args.video, cv2.VideoCapture)
                        cap = video.cap
                        seekable, plan.priority, next_frame = False, None, 0
                        continue
                    raise RuntimeError("无法读取视频画面，请检查视频是否完整")
                break

            if block is None:
                block = plan.block_at(index)
                states = {k: LineState() for k in lines}
            rec: dict = {"t": round(frame_idx / video_fps, 3)}
            for name, (region, color, ocr) in lines.items():
                crop = crop_region(frame, region)
                mask = text_mask(crop, color)
                sig = signature(mask) if ink_ratio(mask) >= MIN_INK else None
                ocr_calls += states[name].sample(name, sig, lambda: ocr.read(crop), block.records, rec)
            block.records.append(rec)
            if plan.update(block, states):
                block = None
            plan.preview()
            processed += 1

            if time.monotonic() >= next_progress:
                next_progress = time.monotonic() + 1
                progress = max(progress, sum(len(b.records) for b in plan.blocks) - 1)
                t = progress * dt
                done = f"{t:.1f}/{duration:.1f} 秒" if duration else f"{t:.1f} 秒"
                print(f"进度 {done}，识别调用 {ocr_calls} 次，已用 {time.time() - started:.0f} 秒", flush=True)
            if processed % 80 == 0:
                save_cache(cache_path, key, plan.confirmed(), plan)

            # 跳过中间不需要的帧
            next_frame = frame_idx + 1
            for _ in range(step - 1):
                if not cap.grab():
                    break
                next_frame += 1
        if len(plan.blocks) > 1:
            raise RuntimeError("无法读取视频画面，仍有未扫描区间")
        if plan.blocks:
            plan.blocks[0].finish()
    except KeyboardInterrupt:
        interrupted = True
        print("\n已中断，进度已保存，下次运行会从这里继续。")
    finally:
        video.close()
        save_cache(cache_path, key, plan.confirmed(), plan)

    if interrupted:
        return 130

    subtitles = plan.blocks[0] if plan.blocks else ScanBlock(0, dt, args.min_conf, args.no_fix)
    for name, line in subtitles.lines.items():
        segs = line.segments
        out = out_dir / f"{args.video.stem}.{name}.srt"
        out.write_text(to_srt(segs), encoding="utf-8-sig")
        print(f"{name}: {len(segs)} 条字幕 → {out}")

    print(f"位置文件：{layout_path}（KotoBun 导入它，识别字幕会自动放回原字幕的位置）")
    print(f"完成，共识别 {ocr_calls} 次，用时 {time.time() - started:.0f} 秒。")
    print("提示：把两个 srt 和 layout.json 和视频一起拖进 KotoBun。识别结果可能有错字，建议抽查几句。")
    return 0


def main() -> int:
    args = build_parser().parse_args()
    if args.probe is not None:
        return probe(args)
    if args.layout_only:
        return layout_only(args)
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
