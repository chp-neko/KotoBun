"""Generate a text-track video and a burned-in bilingual video for the Windows smoke test."""
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageDraw, ImageFont


def generate(directory: Path) -> None:
    samples = Path(__file__).resolve().parents[1] / "samples"
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    subprocess.run([ffmpeg, "-loglevel", "error", "-i", str(samples / "sample-video.mp4"),
                    "-i", str(samples / "sample-ja.srt"), "-map", "0:v", "-map", "1:s",
                    "-c:v", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn",
                    str(directory / "02.mp4")], check=True)
    image = Image.new("RGB", (960, 720), (32, 36, 45))
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 35)
    for text, y in [("今天天气很好", 635), ("今日はいい天気ですね", 683)]:
        draw.text((480, y), text, font=font, fill="white", anchor="mm")
    subprocess.run([ffmpeg, "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                    "-s", "960x720", "-r", "1", "-i", "-", "-vf", "fps=12", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", str(directory / "03.mp4")],
                   input=image.tobytes() * 3, check=True)


if __name__ == "__main__":
    generate(Path(sys.argv[1]))
