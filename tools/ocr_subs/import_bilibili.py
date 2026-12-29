"""Cache one public Bilibili part and its available Japanese/Chinese subtitle tracks."""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from ffmpeg_tools import find_ffmpeg


def download(url: str, work: Path):
    from yt_dlp import YoutubeDL

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("找不到 ffmpeg，请安装项目的 Python 依赖")
    binary = Path(ffmpeg).resolve()
    # yt-dlp expects the executable to be named ffmpeg; imageio uses a versioned name.
    local = work / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    try:
        os.link(binary, local)
    except OSError:
        shutil.copy2(binary, local)
    media = work / "media"
    media.mkdir()
    options = {
        "noplaylist": True, "quiet": True, "noprogress": True, "cachedir": False,
        "socket_timeout": 20, "retries": 2, "fragment_retries": 2, "skip_unavailable_fragments": False,
        "format": "bv[vcodec^=avc][ext=mp4]+ba[ext=m4a]/b[ext=mp4]",
        "ffmpeg_location": str(local), "merge_output_format": "mp4",
        "paths": {"home": str(media)}, "outtmpl": "source.%(ext)s",
        "writesubtitles": True, "subtitleslangs": ["(?:ai-)?(?:ja|jp|zh)(?:-.*)?"], "subtitlesformat": "srt",
    }
    with YoutubeDL(options) as downloader:
        info = downloader.extract_info(url, download=True)
    source = media / "source.mp4"
    if info.get("_type") in ("multi_video", "playlist"):
        raise RuntimeError("暂不支持这个分 P 的多段视频格式")
    if not source.is_file() or source.stat().st_size == 0:
        raise RuntimeError("这个分 P 没有可导入的 MP4 视频")
    title = re.sub(r'[\\/:*?"<>|\x00-\x1f%]', "_", str(info.get("title") or "视频"))[:75].strip(" .")
    key = re.fullmatch(r"https://www\.bilibili\.com/video/([A-Za-z0-9]+)\?p=(\d+)", url)
    if not key:
        raise ValueError("无效的视频链接")
    stem = f"{title or '视频'} [{key[1]}-P{key[2]}]"
    if Path(stem + ".mp4").is_reserved():
        stem = "_" + stem
    for file in media.glob("source.*"):
        if file == source or file.suffix.lower() == ".srt":
            file.rename(media / (stem + file.name[len("source"):]))


if __name__ == "__main__":
    try:
        download(sys.argv[1], Path(sys.argv[2]))
    except (ImportError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
