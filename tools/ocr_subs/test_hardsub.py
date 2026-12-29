"""烧录字幕判断逻辑的测试（不需要 OpenCV 和 OCR）。

运行：python -m unittest test_hardsub -v
"""

import unittest

from hardsub import cluster_bands, judge, qualifies, sample_times
from vision import TextLine


def line(text, conf=0.95):
    return TextLine(text, conf, 0, 0, 10, 10)


class TestBands(unittest.TestCase):
    def test_two_subtitle_lines_become_two_bands(self):
        ys = [0.89, 0.891, 0.888, 0.97, 0.972, 0.969]
        bands = cluster_bands(ys)
        self.assertEqual(len(bands), 2)
        self.assertEqual([b.count for b in bands], [3, 3])
        self.assertLess(bands[0].y1, bands[1].y0)

    def test_empty(self):
        self.assertEqual(cluster_bands([]), [])


class TestJudge(unittest.TestCase):
    def test_stable_two_lines_in_many_frames_is_hard(self):
        # 24 帧里 10 帧有字幕，固定在 0.89 和 0.97 两个高度
        frames = [[0.89, 0.97] if i % 2 == 0 else [] for i in range(20)]
        verdict, bands = judge(frames)
        self.assertEqual(verdict, "hard")
        self.assertEqual(len(bands), 2)

    def test_scattered_text_is_not_hard(self):
        # 文字位置各不相同（画面里的招牌）：不应判为硬字幕
        ys = [0.72, 0.78, 0.85, 0.93, 0.99, 0.75, 0.81, 0.88]
        verdict, _ = judge([[y] for y in ys] + [[]] * 4)
        self.assertNotEqual(verdict, "hard")

    def test_rare_text_is_none(self):
        verdict, bands = judge([[0.9]] + [[]] * 23)
        self.assertEqual((verdict, bands), ("none", []))

    def test_no_text_is_none(self):
        self.assertEqual(judge([[]] * 24), ("none", []))
        self.assertEqual(judge([]), ("none", []))

    def test_moderate_but_scattered_is_maybe(self):
        frames = [[0.9], [0.75], [0.95]] + [[]] * 17
        self.assertEqual(judge(frames)[0], "maybe")


class TestHelpers(unittest.TestCase):
    def test_sample_times_stay_inside_video(self):
        ts = sample_times(1000, 10)
        self.assertEqual(len(ts), 10)
        self.assertGreater(ts[0], 80)
        self.assertLess(ts[-1], 920)
        self.assertEqual(ts, sorted(ts))
        self.assertEqual(sample_times(0, 10), [])

    def test_qualifies(self):
        self.assertTrue(qualifies(line("对不起")))
        self.assertTrue(qualifies(line("すみません")))
        self.assertFalse(qualifies(line("对不起", conf=0.5)))  # 置信度低
        self.assertFalse(qualifies(line("好")))  # 太短
        self.assertFalse(qualifies(line("12345")))  # 没有中日文
        self.assertFalse(qualifies(line("新浪微博@独播")))  # 水印


if __name__ == "__main__":
    unittest.main()
