"""自动检测字幕位置的纯逻辑测试。运行：python -m unittest test_layout_detect -v"""

import unittest

from layout_detect import Band, build_regions, classify_bands, find_bands


def line(y0, y1, x0=0.2, x1=0.8):
    return (x0, y0, x1, y1)


# 两种真实的布局（数值取自对两个视频实测）
SHINCHAN = {"zh": (0.88, 0.935), "ja": (0.95, 0.99)}   # 日文在 94.5% 以下
RESTART = {"zh": (0.86, 0.925), "ja": (0.94, 0.99)}    # 日文字顶在 93% ~ 94%


def frames_of(layout, n=12):
    boxes = []
    for _ in range(n):
        boxes.append(line(*layout["zh"]))
        boxes.append(line(*layout["ja"]))
    return boxes


class TestFindBands(unittest.TestCase):
    def test_two_stable_bands(self):
        bands = find_bands(frames_of(RESTART), frames=12)
        self.assertEqual(len(bands), 2)
        self.assertLess(bands[0].y1, bands[1].y0)  # 从上到下

    def test_stray_text_is_dropped(self):
        boxes = frames_of(SHINCHAN) + [line(0.70, 0.75), line(0.72, 0.77)]  # 画面里偶然出现的招牌
        bands = find_bands(boxes, frames=12)
        self.assertEqual(len(bands), 2)

    def test_single_language_gives_one_band(self):
        boxes = [line(0.88, 0.935)] * 10
        self.assertEqual(len(find_bands(boxes, frames=10)), 1)

    def test_empty(self):
        self.assertEqual(find_bands([], frames=0), [])


class TestBuildRegions(unittest.TestCase):
    def regions(self, layout, order="zh-ja"):
        return build_regions(find_bands(frames_of(layout), frames=12), order)

    def test_regions_cover_each_line_with_margin(self):
        for layout in (SHINCHAN, RESTART):
            zh, ja = self.regions(layout)
            # 中文区域：包住中文行，并且不吃到日文行
            self.assertLessEqual(zh[1], layout["zh"][0])
            self.assertGreaterEqual(zh[3], layout["zh"][1])
            self.assertLessEqual(zh[3], layout["ja"][0])
            # 日文区域：包住整行日文（这正是固定区域 0.945 切掉《重启人生》字顶的地方）
            self.assertLessEqual(ja[1], layout["ja"][0])
            self.assertGreaterEqual(ja[3], layout["ja"][1])
            self.assertGreaterEqual(ja[1], layout["zh"][1])

    def test_regions_differ_between_videos(self):
        _, ja_a = self.regions(SHINCHAN)
        _, ja_b = self.regions(RESTART)
        self.assertLess(ja_b[1], ja_a[1])  # 《重启人生》的日文区域起点更靠上

    def test_swapped_order(self):
        zh, ja = self.regions(SHINCHAN, order="ja-zh")
        self.assertLess(ja[1], zh[1])  # 日文在上

    def test_needs_two_bands(self):
        self.assertIsNone(build_regions([Band(0.88, 0.93, 0.2, 0.8, 10)], "zh-ja"))

    def test_x_range_has_margin_and_is_clamped(self):
        bands = [Band(0.88, 0.93, 0.01, 0.99, 10), Band(0.95, 0.99, 0.2, 0.8, 10)]
        zh, ja = build_regions(bands, "zh-ja")
        self.assertEqual(zh[0], 0.0)
        self.assertEqual(zh[2], 1.0)
        self.assertLessEqual(ja[3], 1.0)


class TestClassify(unittest.TestCase):
    def test_lower_has_kana(self):
        self.assertEqual(classify_bands(0, 12), "zh-ja")

    def test_upper_has_kana(self):
        self.assertEqual(classify_bands(15, 1), "ja-zh")

    def test_unknown(self):
        self.assertEqual(classify_bands(0, 0), "unknown")
        self.assertEqual(classify_bands(2, 2), "unknown")


if __name__ == "__main__":
    unittest.main()
