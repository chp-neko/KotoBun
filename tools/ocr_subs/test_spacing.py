"""补空格的测试（纯逻辑，不需要视频和 OCR 模型）。

运行：python -m unittest test_spacing -v
"""

import unittest

from spacing import Glyph, join_with_spaces


def line_of(text, widths=None, gaps=None, height=30):
    """造一行字：每个字宽 20，字间默认间隙 0~4px；gaps 里指定某位置后的间隙。"""
    gaps = gaps or {}
    x = 0.0
    out = []
    for i, ch in enumerate(text):
        out.append(Glyph(ch, x, x + 20, height))
        x += 20 + gaps.get(i, 3)
    return out


class TestJoinWithSpaces(unittest.TestCase):
    def test_inserts_space_at_wide_gap(self):
        # “随分息切らしてるんだね 子猫ちゃん”：ね 和 子 之间有 0.83 倍字高的空位
        text = "随分息切らしてるんだね子猫ちゃん"
        idx = text.index("子") - 1
        self.assertEqual(join_with_spaces(line_of(text, gaps={idx: 25})), "随分息切らしてるんだね 子猫ちゃん")

    def test_normal_spacing_has_no_space(self):
        self.assertEqual(join_with_spaces(line_of("ありがとうございます")), "ありがとうございます")

    def test_gap_just_below_threshold_is_not_a_space(self):
        # 阈值是 0.5 倍字高 = 15px；14px 不算
        self.assertEqual(join_with_spaces(line_of("ab", gaps={0: 14})), "ab")
        self.assertEqual(join_with_spaces(line_of("ab", gaps={0: 16})), "a b")

    def test_multiple_spaces(self):
        t = "うん開けて開けて"
        self.assertEqual(join_with_spaces(line_of(t, gaps={1: 22, 4: 22})), "うん 開けて 開けて")

    def test_existing_space_from_ocr_not_doubled(self):
        g = [Glyph("a", 0, 20, 30), Glyph(" ", 23, 40, 30), Glyph("b", 60, 80, 30)]
        self.assertEqual(join_with_spaces(g), "a b")

    def test_fullwidth_space_becomes_halfwidth(self):
        g = [Glyph("a", 0, 20, 30), Glyph("　", 23, 40, 30), Glyph("b", 43, 63, 30)]
        self.assertEqual(join_with_spaces(g), "a b")

    def test_small_text_scales_with_height(self):
        # 字小（高 14）时，同样 10px 的间隙就算空格；字大（高 40）时不算
        self.assertEqual(join_with_spaces(line_of("ab", gaps={0: 10}, height=14)), "a b")
        self.assertEqual(join_with_spaces(line_of("ab", gaps={0: 10}, height=40)), "ab")

    def test_empty_and_single(self):
        self.assertEqual(join_with_spaces([]), "")
        self.assertEqual(join_with_spaces([Glyph("あ", 0, 20, 30)]), "あ")

    def test_zero_height_does_not_crash(self):
        self.assertEqual(join_with_spaces([Glyph("a", 0, 20, 0), Glyph("b", 90, 110, 0)]), "ab")


if __name__ == "__main__":
    unittest.main()
