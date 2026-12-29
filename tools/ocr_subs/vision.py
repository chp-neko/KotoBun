"""画面处理和 OCR：判断字幕行有没有变化、识别字幕行的文字。"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from spacing import Glyph, join_with_spaces

# OpenCV 的 HSV：H 0~179，S/V 0~255
COLOR_RANGES = {
    # 黄色填充的字幕（独播字幕组的中文）
    "yellow": ((22, 110, 160), (40, 255, 255)),
    # 白色填充的字幕
    "white": ((0, 0, 205), (179, 60, 255)),
}


def text_mask(bgr: np.ndarray, color: str) -> np.ndarray:
    """提取字幕像素。color='any' 时不看颜色，改用边缘（对颜色不确定的视频更宽容，但背景变化也会触发）。"""
    if color == "any":
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        return cv2.Canny(gray, 80, 160)
    lo, hi = COLOR_RANGES[color]
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    return cv2.inRange(hsv, np.array(lo), np.array(hi))


def subtitle_strip(crop: np.ndarray) -> np.ndarray:
    """在明亮的纸张、招牌上定位有深色描边的横排字幕。证据不足时保留原图。"""
    h, w = crop.shape[:2]
    if h < 18 or w < 5 * h:
        return crop
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    if cv2.countNonZero(cv2.inRange(gray, 185, 255)) < 0.55 * h * w:
        return crop

    # 字幕亮笔画两侧紧贴暗色描边。分别检测横、竖方向，避免把白纸也当成字芯。
    radius = max(2, round(h * 0.08))
    dark = cv2.inRange(gray, 0, 135)
    kernel = np.ones((1, radius + 1), np.uint8)
    across = cv2.dilate(dark, kernel, anchor=(0, 0)) & cv2.dilate(dark, kernel, anchor=(radius, 0))
    down = cv2.dilate(dark, kernel.T, anchor=(0, 0)) & cv2.dilate(dark, kernel.T, anchor=(0, radius))
    strokes = (across | down) & cv2.inRange(gray, 185, 255)
    # 逐列汇总，按约半个字高平滑。高密度区可跨过单个字内的空白。
    columns = cv2.reduce(strokes, 0, cv2.REDUCE_AVG, dtype=cv2.CV_32F)
    density = cv2.blur(columns, (h // 2, 1), borderType=cv2.BORDER_REPLICATE)[0]
    # 密度相对高峰取阈值，避免边角的小字也扩大取景范围。
    hits = np.flatnonzero(density >= max(0.075 * 255, 0.38 * density.max()))
    if hits.size < 1.5 * h:
        return crop
    left, right = int(hits[0]), int(hits[-1]) + 1
    # 保留整段高密度区间，包括句内的空格。偏离中心或分布稀疏时不缩窄。
    if abs(left + right - w) > 0.15 * w or hits.size < (right - left) * 0.6:
        return crop
    pad = round(0.32 * h)
    return crop[:, max(0, left - pad):min(w, right + pad)]


def ink_ratio(mask: np.ndarray) -> float:
    return float((mask > 0).mean())


def signature(mask: np.ndarray) -> np.ndarray:
    """把字幕像素缩成一张很小的二值图，用来比较前后两帧的字幕是不是同一句。"""
    small = cv2.resize(mask, (96, 12), interpolation=cv2.INTER_AREA)
    return small > 40


def signature_diff(a: np.ndarray, b: np.ndarray) -> float:
    union = int(np.logical_or(a, b).sum())
    if union == 0:
        return 0.0
    return int(np.logical_xor(a, b).sum()) / union


def crop_region(frame: np.ndarray, region: tuple[float, float, float, float]) -> np.ndarray:
    """region = (x0, y0, x1, y1)，都是相对画面的比例。"""
    h, w = frame.shape[:2]
    x0, y0, x1, y1 = region
    return frame[int(y0 * h) : max(int(y1 * h), int(y0 * h) + 1), int(x0 * w) : int(x1 * w)]


@dataclass
class TextLine:
    """识别到的一行文字，坐标是相对传入图像的像素位置。"""

    text: str
    conf: float
    x0: float
    y0: float
    x1: float
    y1: float


class LineOCR:
    """识别单行字幕。kind='zh' 用默认的中英文模型；kind='ja' 用日文识别模型。"""

    def __init__(self, kind: str, models_dir: Path):
        from rapidocr_onnxruntime import RapidOCR

        # 检测器默认会把图像短边放大到 736 像素。字幕条只有几十像素高，放大倍数会随裁剪宽度
        # 剧烈变化（还会被最大边长截断），导致同一句字幕换个裁剪宽度就识别不出来。
        # 改成“只在过大时缩小”，不再强行放大。
        det = {"det_limit_type": "max", "det_limit_side_len": 1920}

        if kind == "ja":
            rec = models_dir / "ja_rec.onnx"
            keys = models_dir / "ja_dict.txt"
            if not rec.exists() or not keys.exists():
                raise FileNotFoundError(
                    f"缺少日文识别模型：{rec}\n请先运行：python download_models.py"
                )
            self._ocr = RapidOCR(rec_model_path=str(rec), rec_keys_path=str(keys), **det)
        else:
            self._ocr = RapidOCR(**det)

    def detect(self, image_bgr: np.ndarray) -> list[TextLine]:
        """找出图像里所有文字行，并给出位置。用来判断画面里有没有烧录的字幕。"""
        pad = 30
        padded = cv2.copyMakeBorder(image_bgr, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
        # 横排字幕始终正放。方向分类器偶尔会把正常的假名行翻转 180°，定位和读字都禁用它。
        result, _ = self._ocr(padded, use_cls=False)
        lines: list[TextLine] = []
        for box, text, conf in result or []:
            xs = [p[0] - pad for p in box]
            ys = [p[1] - pad for p in box]
            lines.append(TextLine(str(text), float(conf), min(xs), min(ys), max(xs), max(ys)))
        return lines

    def read(self, crop_bgr: np.ndarray) -> tuple[str, float]:
        """返回 (文字, 置信度)。没有识别到文字时返回 ('', 0)。词与词之间的空位会补成空格。"""
        # 在检测前排除两侧的背景文字，否则模型可能把背景与对白合在同一个框里。
        crop_bgr = subtitle_strip(crop_bgr)
        # 四周补边：检测器对贴着图像边缘的文字很不友好（日文行紧贴画面底边）
        padded = cv2.copyMakeBorder(crop_bgr, 30, 30, 30, 30, cv2.BORDER_REPLICATE)
        result, _ = self._ocr(padded, use_cls=False, return_word_box=True)
        if not result:
            return "", 0.0
        result = sorted(result, key=lambda r: r[0][0][0])  # 按横坐标从左到右

        # 一次检测可能把一行切成几段（长空格处）。把所有字拼起来，再按位置补空格
        glyphs: list[Glyph] = []
        for r in result:
            boxes, chars = (r[3], r[4]) if len(r) >= 5 else ([], [])
            if boxes and len(boxes) == len(chars):
                for box, ch in zip(boxes, chars):
                    glyphs.append(Glyph(ch, float(box[0][0]), float(box[1][0]), float(box[3][1] - box[0][1])))
            else:  # 拿不到逐字位置时，整段当作一个字符，不补空格
                x0, x1 = float(r[0][0][0]), float(r[0][1][0])
                glyphs.append(Glyph(str(r[1]), x0, x1, float(r[0][3][1] - r[0][0][1]) * max(len(str(r[1])), 1)))
        text = join_with_spaces(glyphs)
        conf = sum(float(r[2]) for r in result) / len(result)
        return text, conf
