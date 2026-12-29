"""Recognize the Japanese subtitle region at a paused playback position."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

from ocr_subs import RECHECK_BELOW, parse_region
from textfix import fix_ja, has_script, is_noise, looks_garbled, usable_text
from videoio import open_video
from vision import LineOCR, crop_region


def review_interval(path, start, end, region):
    """复核旧字幕时只接受两个不同画面都稳定读出的日文。"""
    video = open_video(path, cv2.VideoCapture)
    try:
        fps = video.cap.get(cv2.CAP_PROP_FPS)
        indices = [round((start + (end - start) * fraction) * fps) for fraction in (1 / 3, 2 / 3)]
        if indices[0] >= indices[1]:
            return ""
        ocr = LineOCR("ja", Path(__file__).parent / "models")
        answers = []
        for index in indices:
            if not video.cap.set(cv2.CAP_PROP_POS_FRAMES, index):
                return ""
            ok, frame = video.cap.read()
            if not ok:
                return ""
            text, confidence = ocr.read(crop_region(frame, region))
            if confidence < RECHECK_BELOW or not usable_text(text, "ja"):
                return ""
            answers.append(fix_ja(text))
        return answers[0] if answers[0] == answers[1] else ""
    finally:
        video.close()


def recognize(path, seconds, region):
    video = open_video(path, cv2.VideoCapture)
    try:
        video.cap.set(cv2.CAP_PROP_POS_MSEC, seconds * 1000)
        ok, frame = video.cap.read()
    finally:
        video.close()
    if not ok:
        raise ValueError("无法读取当前画面")
    return recognize_crop(crop_region(frame, region))


def recognize_crop(crop, retry_small_text=False):
    if not crop.size:
        return ""
    ocr = LineOCR("ja", Path(__file__).parent / "models")
    text, confidence = ocr.read(crop)
    if confidence >= 0.6 and has_script(text) and not looks_garbled(text):
        return fix_ja(text)
    if not retry_small_text:
        return ""

    # Keep the enlarged image under the detector's limit, including LineOCR's padding.
    height, width = crop.shape[:2]
    scale = min(3.0, 1860 / max(width, height))
    if scale < 1.5:
        return ""
    enlarged = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    text, confidence = ocr.read(enlarged)
    if confidence >= 0.8 and not is_noise(text) and not looks_garbled(text) and sum(has_script(ch) for ch in text) >= 2:
        return fix_ja(text)
    return ""


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--image-stdin"]:
            limit = 8 * 1024 * 1024
            data = sys.stdin.buffer.read(limit + 1)
            if not data or len(data) > limit:
                raise ValueError("字幕截图无效")
            crop = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
            if crop is None:
                raise ValueError("无法读取字幕截图")
            text = recognize_crop(crop, retry_small_text=True)
        elif len(sys.argv) == 5:
            text = review_interval(Path(sys.argv[1]), float(sys.argv[2]), float(sys.argv[4]), parse_region(sys.argv[3]))
        else:
            text = recognize(Path(sys.argv[1]), float(sys.argv[2]), parse_region(sys.argv[3]))
        print(json.dumps(text))
    except (ValueError, OSError, ImportError) as exc:
        sys.exit(str(exc))
