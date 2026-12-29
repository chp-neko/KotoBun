"""桌面应用入口。stdout 是进度日志，成功后在缓存目录原子发布 result.json。"""

import argparse
import json
import sys
from pathlib import Path

from extract_subs import extract_all
from ffmpeg_tools import IMAGE_CODECS, find_ffmpeg, list_streams, plan_tracks
from srt_text import read_srt_texts
import worker_control


def emit_partial(ja: str, zh: str, through: float, ranges: list[tuple[float, float]]) -> None:
    """只向桌面进程推送已确认的字幕，result.json 仍只表示整集完成。"""
    data = {"ja": ja, "zh": zh, "through": through, "ranges": ranges}
    print("KOTOBUN_PARTIAL " + json.dumps(data, ensure_ascii=False, separators=(",", ":")), flush=True)


def prepare(video: Path, directory: Path, *, ja_region: str | None = None, zh_region: str | None = None) -> None:
    if (ja_region is None) != (zh_region is None):
        raise ValueError("请同时指定日文和中文的识别区域")
    worker_control.checkpoint()
    directory.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("找不到 ffmpeg，请安装 tools/ocr_subs/requirements.txt 中的依赖")
    streams = list_streams(ffmpeg, video)
    tracks, skipped = plan_tracks(streams.subtitles)
    files = [] if ja_region is not None else [p for p, _ in extract_all(ffmpeg, video, tracks, directory)]
    worker_control.checkpoint()
    message = "内封字幕已加载"
    if not files:
        print("正在识别画面字幕", flush=True)
        from ocr_subs import build_parser, run

        options = [str(video), "-o", str(directory)]
        if ja_region is not None:
            options.extend(["--ja-region", ja_region, "--zh-region", zh_region])
        args = build_parser().parse_args(options)
        # 空结果的完整采样不能当成断点。仅在首次重试时丢弃，暂停后仍能续算。
        manifest = directory / "result.json"
        if manifest.is_file():
            try:
                previous = json.loads(manifest.read_text(encoding="utf-8"))
            except (ValueError, RecursionError):
                previous = None
            if isinstance(previous, dict) and previous.get("files") == []:
                (directory / f"{video.stem}.ocr-cache.json").unlink(missing_ok=True)
                manifest.unlink(missing_ok=True)
        if run(args, on_partial=emit_partial if worker_control.controlled else None) != 0:
            raise RuntimeError("无法读取视频画面进行字幕识别")
        for lang in ("ja", "zh"):
            path = directory / f"{video.stem}.{lang}.srt"
            if read_srt_texts(path):
                files.append(path)
        if files:
            files.append(directory / f"{video.stem}.layout.json")
            message = "画面字幕已识别并加载"
        elif any(s.codec in IMAGE_CODECS for s, _ in skipped):
            message = "检测到内封位图字幕，暂不支持提取；画面中未识别到字幕"
        elif tracks and ja_region is None:
            message = "内封轨未提取到文字，画面中也未识别到字幕"
        else:
            message = "画面中未识别到可用字幕"
    payload = {"files": [f.name for f in files], "message": message}
    tmp = directory / "result.tmp"
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(directory / "result.json")


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser()
        parser.add_argument("video", type=Path)
        parser.add_argument("directory", type=Path)
        parser.add_argument("--controlled", action="store_true")
        parser.add_argument("--ja-region")
        parser.add_argument("--zh-region")
        options = parser.parse_args()
        if options.controlled:
            worker_control.watch_parent()
        prepare(options.video, options.directory, ja_region=options.ja_region, zh_region=options.zh_region)
    except worker_control.WorkerStopped:
        sys.exit(130)
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
