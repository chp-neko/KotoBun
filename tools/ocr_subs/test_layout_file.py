"""位置文件的测试。运行：python -m unittest test_layout_file -v"""

import json
import tempfile
import unittest
from pathlib import Path

from layout_detect import Band, build_text_boxes
from layout_file import build_layout_dict, write_layout_file


class TestBuildTextBoxes(unittest.TestCase):
    BANDS = [Band(0.890, 0.947, 0.24, 0.84, 16), Band(0.950, 0.996, 0.26, 0.74, 13)]

    def test_zh_on_top(self):
        zh, ja = build_text_boxes(self.BANDS, "zh-ja")
        self.assertEqual(zh, (0.24, 0.890, 0.84, 0.947))
        self.assertEqual(ja, (0.26, 0.950, 0.74, 0.996))

    def test_ja_on_top(self):
        zh, ja = build_text_boxes(self.BANDS, "ja-zh")
        self.assertEqual(ja, (0.24, 0.890, 0.84, 0.947))
        self.assertEqual(zh, (0.26, 0.950, 0.74, 0.996))

    def test_ignores_stray_band(self):
        stray = Band(0.65, 0.79, 0.48, 0.93, 3)  # 画面里偶然出现的文字，次数少
        zh, ja = build_text_boxes([stray] + self.BANDS, "zh-ja")
        self.assertEqual(zh[1], 0.890)

    def test_needs_two_bands(self):
        self.assertIsNone(build_text_boxes(self.BANDS[:1], "zh-ja"))


class TestLayoutDict(unittest.TestCase):
    def test_exact_when_text_boxes_known(self):
        d = build_layout_dict((0.2, 0.863, 0.885, 0.949), (0.2, 0.949, 0.885, 1.0), (0.24, 0.89, 0.84, 0.947), (0.26, 0.95, 0.74, 0.996))
        self.assertEqual(d["order"], "zh-ja")
        self.assertTrue(d["exact"])
        self.assertEqual(d["zh"]["text"], [0.24, 0.89, 0.84, 0.947])
        self.assertEqual(d["zh"]["region"], [0.2, 0.863, 0.885, 0.949])

    def test_falls_back_to_region_when_manual(self):
        d = build_layout_dict((0.08, 0.86, 0.92, 0.945), (0.08, 0.945, 0.92, 1.0))
        self.assertFalse(d["exact"])
        self.assertEqual(d["zh"]["text"], d["zh"]["region"])

    def test_order_from_positions(self):
        d = build_layout_dict((0.1, 0.95, 0.9, 1.0), (0.1, 0.88, 0.9, 0.94))
        self.assertEqual(d["order"], "ja-zh")  # 日文区域在上

    def test_roundtrip_file(self):
        with tempfile.TemporaryDirectory() as dir_:
            p = Path(dir_) / "a.layout.json"
            write_layout_file(p, build_layout_dict((0.2, 0.86, 0.9, 0.95), (0.2, 0.95, 0.9, 1.0)))
            back = json.loads(p.read_text(encoding="utf-8"))
            self.assertEqual(back["version"], 1)
            self.assertIn("zh", back)


if __name__ == "__main__":
    unittest.main()
