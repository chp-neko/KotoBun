"""检查一个视频里的字幕是怎么存的，能提取的直接提取。

    python extract_subs.py 视频文件

做三件事：
  1. 看视频旁边有没有现成的外挂字幕文件；
  2. 看视频内部有没有字幕轨（内封字幕），文本格式的提取成 srt；
  3. 抽几帧画面，看有没有烧在画面里的字幕（硬字幕），有的话告诉你用 ocr_subs.py 识别。

提取出来的 srt 拖进 KotoBun 即可。
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from ffmpeg_tools import extract_track, find_ffmpeg, lang_family, list_streams, plan_tracks
from srt_text import classify_language, read_srt_texts

SUB_EXTS = {".srt", ".ass", ".ssa", ".vtt"}
_KANA_RE = re.compile(r"[぀-ゟ゠-ヿ]")

CLASS_LABEL = {
    "ja": "日文",
    "zh": "中文",
    "mixed": "中日双语（同一条轨道里）",
    "en": "英文",
    "unknown": "文字太少，判断不了",
    "empty": "空的",
}


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="检查视频字幕是内封、外挂还是烧在画面里，并提取内封字幕")
    p.add_argument("video", type=Path)
    p.add_argument("-o", "--out-dir", type=Path, help="输出目录（默认和视频放在一起）")
    p.add_argument("--list", action="store_true", help="只列出字幕轨，不提取，也不检查画面")
    p.add_argument("--all", action="store_true", help="连英文等其他语言的字幕轨也提取")
    p.add_argument("--tracks", help="只提取指定的轨道，用编号，逗号分隔，例如 2,3（编号见列表里的 #）")
    p.add_argument("--no-hard-check", action="store_true", help="不检查画面里有没有烧录字幕")
    p.add_argument("--samples", type=int, default=24, help="检查烧录字幕时抽几帧（默认 24）")
    return p


def find_external_subs(video: Path) -> list[Path]:
    """视频同一个文件夹里、文件名以视频名开头的字幕文件。"""
    out = []
    for f in sorted(video.parent.iterdir()):
        if f.suffix.lower() in SUB_EXTS and f.name.startswith(video.stem):
            out.append(f)
    return out


def describe(s) -> str:
    lang = s.lang or "未标注"
    title = f"，标题“{s.title}”" if s.title else ""
    return f"#{s.index} {s.codec}，语言 {lang}{title}"


def extract_all(ffmpeg: str, video: Path, tracks, out_dir: Path) -> list[tuple[Path, str]]:
    """提取并按内容命名。返回 [(文件, 类别)]。"""
    done: list[tuple[Path, str]] = []
    for s in tracks:
        base = out_dir / f"{video.stem}.track{s.index}.srt"
        err = extract_track(ffmpeg, video, s.index, base)
        if err:
            print(f"  ✗ {describe(s)}：提取失败（{err}）")
            continue
        label, stats = classify_language(read_srt_texts(base))
        if label == "empty":
            base.unlink(missing_ok=True)
            print(f"  - {describe(s)}：没有文字内容，已丢弃")
            continue
        final = base
        # 只有内容确认是纯日文/纯中文才加语言后缀；中日混排的不加，让 KotoBun 逐行判断
        if label in ("ja", "zh"):
            final = base.with_name(f"{video.stem}.track{s.index}.{label}.srt")
            final.unlink(missing_ok=True)
            base.replace(final)
        done.append((final, label))
        print(f"  ✓ {describe(s)} → {final.name}")
        print(f"      内容判断：{CLASS_LABEL[label]}（{stats['cues']} 条）")
        tagged = lang_family(s.lang)
        if tagged in ("ja", "zh") and label in ("ja", "zh", "mixed") and tagged != label:
            print(f"      ⚠ 语言标签写的是 {s.lang}，但内容看起来是{CLASS_LABEL[label]}，以内容为准")
    return done


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    video: Path = args.video
    if not video.exists():
        print(f"找不到视频：{video}")
        return 1

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("找不到 ffmpeg。请先运行：python -m pip install -r requirements.txt（里面包含自带 ffmpeg 的 imageio-ffmpeg）")
        return 1
    try:
        info = list_streams(ffmpeg, video)
    except OSError as e:
        print(e)
        return 1

    print(f"视频：{video.name}")
    mins = info.duration / 60
    print(f"时长约 {mins:.1f} 分钟，共 {len(info.streams)} 路流，其中字幕轨 {len(info.subtitles)} 条\n")

    # 1. 外挂字幕
    externals = find_external_subs(video)
    print("【外挂字幕文件】")
    if externals:
        for f in externals:
            print(f"  · {f.name}")
        print("  → 视频旁边已有字幕文件，直接拖进 KotoBun 就行。")
    else:
        print("  没有找到。")

    # 2. 内封字幕
    print("\n【内封字幕轨】")
    out_dir = args.out_dir or video.parent
    extracted: list[tuple[Path, str]] = []
    if not info.subtitles:
        print("  视频里没有字幕轨。")
    else:
        only = {int(x) for x in args.tracks.split(",") if x.strip().isdigit()} if args.tracks else None
        to_extract, skipped = plan_tracks(info.subtitles, take_all=args.all, only=only)
        for s in info.subtitles:
            print(f"  {describe(s)}")
        for s, why in skipped:
            print(f"  跳过 #{s.index}：{why}")
        if args.list:
            return 0
        if to_extract:
            out_dir.mkdir(parents=True, exist_ok=True)
            print("\n  正在提取……")
            extracted = extract_all(ffmpeg, video, to_extract, out_dir)
    if args.list:
        print("\n（--list 模式：不提取，也不检查画面）")
        return 0

    # 3. 烧录字幕
    hard = None
    if not args.no_hard_check:
        print("\n【画面里的烧录字幕】")
        try:
            from hardsub import detect_hard_subs
            from vision import LineOCR

            ocr = LineOCR("zh", Path(__file__).parent / "models")
            print(f"  正在抽 {args.samples} 帧检查画面下方有没有文字，请稍等……", flush=True)
            hard = detect_hard_subs(video, ocr, samples=args.samples)
        except ImportError as e:
            print(f"  跳过：缺少依赖（{e}）。请运行 python -m pip install -r requirements.txt")
        except OSError as e:
            print(f"  跳过：{e}")
        if hard is not None:
            print_hard(hard, video)

    # 总结
    print("\n==================== 结论 ====================")
    if extracted:
        print(f"已提取 {len(extracted)} 个字幕文件，放在：{out_dir}")
        print("把它们和视频一起拖进 KotoBun。")
        for path, label in extracted:
            if label == "mixed":
                print(f"  · {path.name}：中日双语，KotoBun 会自动拆成两行")
    if externals:
        print(f"视频旁边已有 {len(externals)} 个字幕文件，直接拖进 KotoBun 即可。")
    if hard is not None and hard.verdict in ("hard", "maybe"):
        word = "很可能" if hard.verdict == "hard" else "可能"
        if extracted or externals:
            # 已经有可用的字幕文本了，画面里的烧录字幕只是视觉上多一份，不需要再识别
            print(f"画面里{word}还有一份烧录字幕。已经有字幕文件了，不需要再 OCR；")
            print("想在 KotoBun 里隐藏画面上的那份，可以用“硬字幕遮罩”。")
        else:
            print(f"画面里{word}有烧录字幕：要点词查词，请运行：")
            print(f'  python ocr_subs.py "{video}"')
            print("  不想识别，只想盖住字幕练习，可以用 KotoBun 里的“硬字幕遮罩”。")
    if not extracted and not externals and (hard is None or hard.verdict == "none"):
        print("没有找到可用的字幕：没有外挂文件、没有可提取的字幕轨，画面里也没发现烧录字幕。")
        if info.subtitles:
            print("（有字幕轨但没能提取，原因见上面“跳过”的说明。）")
    return 0


def print_hard(r, video: Path) -> None:
    pct = f"{r.hit_frames}/{r.frames}"
    if r.verdict == "none":
        print(f"  没发现。抽了 {r.frames} 帧，只有 {pct} 帧下方有文字。")
        print("  （只检查了画面下方 30%，并且只识别中日文；画面上方或英文字幕不在检查范围内。）")
        return
    word = "很可能有" if r.verdict == "hard" else "可能有"
    print(f"  {word}烧录字幕：{pct} 帧在画面下方发现文字。")
    for b in r.bands:
        lo, hi = b.y0 * 100, b.y1 * 100
        where = f"约 {(lo + hi) / 2:.0f}%" if hi - lo < 1 else f"{lo:.0f}%~{hi:.0f}%"
        print(f"  · 文字集中在画面高度 {where} 处（{b.count} 处，0% 是画面顶部，100% 是底部）")
    # 这里用的是中文识别模型，读日文假名会出乱码，所以示例优先挑不含假名的行
    nice = [(t, x) for t, x in r.examples if not _KANA_RE.search(x)] or r.examples
    for t, text in nice[:3]:
        print(f"    例：{int(t // 60):02d}:{t % 60:02.0f}  {text}")
    if r.verdict == "maybe":
        print("  位置不够集中，也可能是画面里的招牌、文字。请自己看一眼视频确认。")


if __name__ == "__main__":
    sys.exit(main())
