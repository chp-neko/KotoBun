"""用 ffmpeg 查看视频里有哪些流、提取字幕轨。

只依赖一个 ffmpeg 可执行文件（不需要 ffprobe）：
  1. 环境变量 SUBTRAINER_FFMPEG 指定的路径
  2. Windows 便携版随附的 bin/ffmpeg.exe
  3. 系统 PATH 里的 ffmpeg
  4. 开发环境的 imageio-ffmpeg
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import worker_control
from dataclasses import dataclass, field
from pathlib import Path

# ffmpeg 能无损转成 srt 的文本字幕格式
TEXT_CODECS = {
    "subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text",
    "subviewer", "subviewer1", "microdvd", "mpl2", "sami", "realtext", "jacosub", "vplayer", "stl",
}
# 位图字幕：播放器里看着像字幕，实际是一张张小图片，没有文字，只能 OCR
IMAGE_CODECS = {"hdmv_pgs_subtitle", "pgssub", "dvd_subtitle", "dvdsub", "dvb_subtitle", "dvbsub", "xsub"}

JA_TAGS = {"jpn", "ja", "jp", "jap"}
ZH_TAGS = {"chi", "zho", "zh", "chs", "cht", "cmn", "yue", "zh-cn", "zh-tw", "zh-hans", "zh-hant", "zhs", "zht"}
UND_TAGS = {"", "und", "unk", "mis", "mul", "zxx"}


@dataclass
class Stream:
    index: int
    kind: str  # Video / Audio / Subtitle / Data / Attachment
    codec: str
    lang: str = ""
    title: str = ""
    default: bool = False
    forced: bool = False


@dataclass
class VideoInfo:
    duration: float = 0.0
    streams: list[Stream] = field(default_factory=list)

    @property
    def subtitles(self) -> list[Stream]:
        return [s for s in self.streams if s.kind == "Subtitle"]


_STREAM_RE = re.compile(
    r"^\s*Stream #(?P<file>\d+):(?P<index>\d+)(?:\[0x[0-9a-fA-F]+\])?(?:\((?P<lang>[^)]*)\))?"
    r"[^:]*:\s*(?P<kind>Video|Audio|Subtitle|Data|Attachment)\s*:\s*(?P<rest>.*)$"
)
_TITLE_RE = re.compile(r"^\s{4,}title\s*:\s*(?P<v>.+?)\s*$")
_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def parse_stream_listing(text: str) -> VideoInfo:
    """解析 `ffmpeg -i 文件` 打印的信息（输出在 stderr 里）。"""
    info = VideoInfo()
    current: Stream | None = None
    for line in text.splitlines():
        if re.match(r"^\s*Chapter #", line):
            current = None
            continue
        m = _STREAM_RE.match(line)
        if m:
            rest = m.group("rest")
            codec_m = re.match(r"[A-Za-z0-9_]+", rest)
            current = Stream(
                index=int(m.group("index")),
                kind=m.group("kind"),
                codec=(codec_m.group(0) if codec_m else "").lower(),
                lang=(m.group("lang") or "").lower(),
                default="(default)" in rest,
                forced="(forced)" in rest,
            )
            info.streams.append(current)
            continue
        if current is not None and not current.title:
            t = _TITLE_RE.match(line)
            if t:
                current.title = t.group("v")
                continue
        d = _DURATION_RE.search(line)
        if d and info.duration == 0.0:
            info.duration = int(d.group(1)) * 3600 + int(d.group(2)) * 60 + float(d.group(3))
    return info


def lang_family(tag: str) -> str:
    """把语言标签归类：ja / zh / und（没标或不确定）/ 其他原样返回"""
    t = tag.lower()
    if t in JA_TAGS:
        return "ja"
    if t in ZH_TAGS:
        return "zh"
    if t in UND_TAGS:
        return "und"
    return t


def plan_tracks(
    subtitles: list[Stream], take_all: bool = False, only: set[int] | None = None
) -> tuple[list[Stream], list[tuple[Stream, str]]]:
    """决定提取哪些字幕轨。返回 (要提取的, [(跳过的, 原因)])。"""
    extract: list[Stream] = []
    skipped: list[tuple[Stream, str]] = []
    for s in subtitles:
        if only is not None and s.index not in only:
            skipped.append((s, "没有被选中"))
        elif s.codec in IMAGE_CODECS:
            skipped.append((s, "位图字幕（图片，不是文字），需要 OCR，暂不支持"))
        elif s.codec not in TEXT_CODECS:
            skipped.append((s, f"不支持的字幕格式：{s.codec or '未知'}"))
        elif only is None and not take_all and lang_family(s.lang) not in {"ja", "zh", "und"}:
            skipped.append((s, f"语言标签是 {s.lang}，不是中日文，已跳过（加 --all 可以提取）"))
        else:
            extract.append(s)
    return extract, skipped


# ------------------------------------------------------------------ 调用 ffmpeg

def find_ffmpeg() -> str | None:
    env = os.environ.get("SUBTRAINER_FFMPEG")
    if env and Path(env).is_file():
        return env
    bundled = Path(__file__).resolve().parent / "bin" / "ffmpeg.exe"
    if os.name == "nt" and bundled.is_file():
        return str(bundled)
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg  # type: ignore[import-not-found]

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:  # noqa: BLE001 - 没装或没有可执行文件都当作找不到
        return None


def _run(cmd: list[str]) -> subprocess.CompletedProcess:
    if not worker_control.controlled:
        return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    worker_control.checkpoint()
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True, encoding="utf-8", errors="replace") as child:
        try:
            while True:
                worker_control.checkpoint()
                try:
                    stdout, stderr = child.communicate(timeout=0.2)
                    return subprocess.CompletedProcess(cmd, child.returncode, stdout, stderr)
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if child.poll() is None:
                child.kill()
                child.communicate()


def list_streams(ffmpeg: str, video: Path) -> VideoInfo:
    # 只给输入、不给输出：ffmpeg 打印完流信息后会以“需要输出文件”报错退出，这是预期的
    proc = _run([ffmpeg, "-hide_banner", "-i", str(video)])
    out = proc.stderr
    if "Input #0" not in out:
        tail = "\n".join(out.strip().splitlines()[-3:])
        raise OSError(f"ffmpeg 打不开这个文件：{tail or '（没有输出）'}")
    return parse_stream_listing(out)


def extract_track(ffmpeg: str, video: Path, index: int, out_path: Path) -> str | None:
    """把第 index 路流转成 srt 写到 out_path。成功返回 None，失败返回错误信息。"""
    tmp = out_path.with_name(out_path.name + ".part")
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(video),
           "-map", f"0:{index}", "-c:s", "srt", "-f", "srt", str(tmp)]
    proc = _run(cmd)
    if proc.returncode != 0 or not tmp.exists():
        tmp.unlink(missing_ok=True)
        return (proc.stderr.strip().splitlines() or ["未知错误"])[-1]
    tmp.replace(out_path)
    return None
