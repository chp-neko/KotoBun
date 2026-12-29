"""Real OCR recovery. Run from the project root with tools/ocr_subs/.venv/Scripts/python.exe -B tests/smoke-ocr-resume.py."""

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep

import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont

WORKER = Path(__file__).resolve().parents[1] / "tools" / "ocr_subs" / "prepare_video.py"
LINES = [
    ("今天天气很好", "今日はいい天気ですね"),
    ("明天见", "また明日ね"),
    ("我们一起去吧", "一緒に行きましょう"),
    ("谢谢你", "ありがとうございます"),
]
DURATION = 64
SAMPLES = DURATION * 4


def make_clip(video: Path):
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 35)
    frames = []
    for zh, ja in LINES:
        image = Image.new("RGB", (960, 720), (32, 36, 45))
        draw = ImageDraw.Draw(image)
        for text, y in [(zh, 635), (ja, 683)]:
            draw.text((480, y), text, font=font, fill="white", anchor="mm")
        frames.append(image.tobytes())
    subprocess.run(
        [imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "rawvideo",
         "-pix_fmt", "rgb24", "-s", "960x720", "-r", "1", "-i", "-",
         "-vf", f"loop=loop=-1:size={len(frames)},fps=12", "-t", str(DURATION),
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video)],
        input=b"".join(frames), check=True, timeout=90,
    )


def run(video: Path, directory: Path, phase: str):
    cache = directory / f"{video.stem}.ocr-cache.json"
    result = directory / "result.json"
    previous = json.loads(cache.read_text("utf-8"))["records"] if cache.exists() else []
    previous_size = cache.stat().st_size if previous else 0
    started = monotonic()
    with (directory.parent / f"{phase}.log").open("wb") as log:
        process = subprocess.Popen(
            [sys.executable, "-B", "-u", "-X", "utf8", str(WORKER), str(video), str(directory), "--controlled"],
            stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT,
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
        )
        try:
            if phase in ("pause", "crash"):
                # Wait for the first atomic commit of *this* run before signalling the worker.
                while process.poll() is None and monotonic() - started < 120:
                    if cache.exists() and cache.stat().st_size > previous_size:
                        if phase == "pause":
                            process.stdin.close()
                        else:
                            process.kill()
                        break
                    sleep(0.04)
            process.wait(timeout=120)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            process.stdin.close()
    output = Path(log.name).read_text("utf-8", errors="replace")
    if phase == "pause":
        assert process.returncode == 130, output
    elif phase == "crash":
        assert process.returncode != 0, output
    else:
        assert process.returncode == 0, output
    rows = json.loads(cache.read_text("utf-8"))["records"]
    assert rows[:len(previous)] == previous and len(rows) > len(previous)
    assert [row["t"] for row in rows] == [i / 4 for i in range(len(rows))]
    first = re.search(r"^进度 ([\d.]+)/", output, re.MULTILINE)
    assert first and abs(float(first[1]) - len(previous) / 4) < 0.1, output
    if phase in ("pause", "crash"):
        assert not result.exists() and len(rows) < SAMPLES
    else:
        assert len(rows) == SAMPLES
        files = json.loads(result.read_text("utf-8"))["files"]
        assert all(f"{video.stem}.{lang}.srt" in files for lang in ("ja", "zh"))
    print(f"{phase}: {first[1]}s to {rows[-1]['t']}s, {len(rows)} samples, {monotonic() - started:.2f}s", flush=True)


def main():
    with TemporaryDirectory(prefix="kotobun-ocr-resume-") as tmp:
        video = Path(tmp) / "双语.mp4"
        make_clip(video)
        resumed, fresh = Path(tmp) / "resumed", Path(tmp) / "fresh"
        for phase in ("pause", "crash", "resume"):
            run(video, resumed, phase)
        run(video, fresh, "fresh")
        for lang in ("ja", "zh"):
            filename = f"{video.stem}.{lang}.srt"
            expected = (fresh / filename).read_bytes()
            assert expected == (resumed / filename).read_bytes(), f"{lang} subtitle mismatch"
            count = expected.count(b" --> ")
            assert count >= DURATION // 2, f"Too few {lang} subtitles: {count}"
            print(f"{lang}: {count} identical cues")


if __name__ == "__main__":
    main()
