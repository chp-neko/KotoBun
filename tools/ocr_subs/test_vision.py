import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import cv2
import numpy as np

from vision import LineOCR, subtitle_strip


class SubtitleStripTest(unittest.TestCase):
    @staticmethod
    def outlined(crop, start, end):
        # 笔画两侧为暗边，字与字之间留白。
        for x in range(start, end, 24):
            crop[8:40, x:x + 19] = 35
            for offset in (2, 8, 14):
                crop[10:38, x + offset:x + offset + 3] = 245

    def test_read_excludes_dark_print_on_paper_before_detection(self):
        crop = np.full((48, 720, 3), 248, np.uint8)
        for x in (54, 592):
            cv2.putText(crop, 'ABC', (x, 32), 0, 0.8, (72, 72, 72), 2)
        self.outlined(crop, 240, 480)
        ocr = LineOCR.__new__(LineOCR)
        with patch.object(ocr, '_ocr', create=True, return_value=([], None)) as engine:
            ocr.read(crop)
        image = engine.call_args.args[0][30:-30, 30:-30]
        self.assertFalse(np.any(image == 72))
        # 背景字的抗锯齿像素也可能等于 245，只比较实际的字幕区。
        start = np.flatnonzero((image == 35).any(axis=(0, 2)))[0]
        np.testing.assert_array_equal(image[:, start:start + 240], crop[:, 240:480])

    def test_preserves_long_and_separated_dialogue(self):
        for spans in ([(0, 720)], [(72, 216), (504, 648)]):
            crop = np.full((48, 720, 3), 248, np.uint8)
            for start, end in spans:
                self.outlined(crop, start, end)
            np.testing.assert_array_equal(subtitle_strip(crop), crop)

    def test_uncertain_style_or_position_preserves_full_strip(self):
        for bg in (36, 248):
            crop = np.full((48, 720, 3), bg, np.uint8)
            cv2.putText(crop, 'TITLE', (305, 32), 0, 0.8, (100, 100, 100), 2)
            np.testing.assert_array_equal(subtitle_strip(crop), crop)
            self.outlined(crop, 24, 240)
            np.testing.assert_array_equal(subtitle_strip(crop), crop)


class HorizontalSubtitleTest(unittest.TestCase):
    @patch("rapidocr_onnxruntime.RapidOCR")
    def test_detect_and_read_keep_horizontal_subtitles_upright(self, factory):
        crop = np.zeros((44, 880, 3), np.uint8)
        box = [[40, 32], [600, 32], [600, 70], [40, 70]]
        engine = factory.return_value
        with TemporaryDirectory() as folder:
            models = Path(folder)
            (models / "ja_rec.onnx").touch()
            (models / "ja_dict.txt").touch()
            for lang, text in (("ja", "常習ってことはつまり中毒ってことだから"), ("zh", "抽烟成了习惯后就相当于中毒")):
                with self.subTest(lang=lang):
                    engine.return_value = ([[box, text, 0.99]], None)
                    ocr = LineOCR(lang, models)
                    line, = ocr.detect(crop)
                    self.assertIs(engine.call_args.kwargs["use_cls"], False)
                    self.assertEqual((line.text, line.x0, line.y0), (text, 10, 2))
                    self.assertEqual(ocr.read(crop), (text, 0.99))
                    self.assertIs(engine.call_args.kwargs["use_cls"], False)
                    self.assertIs(engine.call_args.kwargs["return_word_box"], True)
