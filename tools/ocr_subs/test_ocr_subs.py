"""纯逻辑部分的单元测试（不需要 OpenCV 和 OCR 模型）。

运行：python -m unittest test_ocr_subs -v
"""

import unittest

from segments import Sample, build_segments, format_srt_time, normalize, to_srt, usable_cache
from textfix import fix_ja, has_script, is_noise, looks_chinese, looks_garbled, looks_japanese
from videoio import open_video

DT = 0.25


def run(texts, start=0.0, conf=0.95):
    """把一串文本变成按 DT 间隔采样的 Sample，None 表示没有字幕。"""
    return [Sample(start + i * DT, t, conf if t else 0.0) for i, t in enumerate(texts)]


class TestFixJa(unittest.TestCase):
    def test_fixes_small_ya(self):
        self.assertEqual(fix_ja("父ちやんのより小さいけど"), "父ちゃんのより小さいけど")
        self.assertEqual(fix_ja("ボーちやん"), "ボーちゃん")
        self.assertEqual(fix_ja("それじやない"), "それじゃない")
        self.assertEqual(fix_ja("しやっくり"), "しゃっくり")
        self.assertEqual(fix_ja("なくちやね"), "なくちゃね")

    def test_fixes_known_small_yo(self):
        self.assertEqual(fix_ja("動けないでしよ？"), "動けないでしょ？")
        self.assertEqual(fix_ja("ちよつと待って"), "ちょっと待って")

    def test_leaves_real_words_alone(self):
        # “ちやほや”里的“や”是真的大假名
        self.assertEqual(fix_ja("ちやほやされる"), "ちやほやされる")
        # 这些词里的“や”本来就是大假名
        for word in ("やさしい", "ひやかし", "みやげ", "にやにや", "どこにいるの？出てきなさい"):
            self.assertEqual(fix_ja(word), word)


class TestScript(unittest.TestCase):
    def test_looks_chinese(self):
        self.assertTrue(looks_chinese("这个人是谁"))
        self.assertTrue(looks_chinese("我觉得这个很难"))
        # 有假名的不算；纯汉字但没有简体专用字的（日文里常见）也不算
        self.assertFalse(looks_chinese("この人誰？"))
        self.assertFalse(looks_chinese("病院"))
        self.assertFalse(looks_chinese("暴走族"))

    def test_looks_japanese(self):
        self.assertTrue(looks_japanese("どこどこどこ行くの？"))
        # 中文里夹一两个假名（人名）不算日文
        self.assertFalse(looks_japanese("我觉得这个叫ミク的角色很重要"))
        self.assertFalse(looks_japanese("你好"))

    def test_has_script(self):
        self.assertTrue(has_script("あ"))
        self.assertTrue(has_script("病院"))
        self.assertFalse(has_script("222"))
        self.assertFalse(has_script("…？"))


class TestNoise(unittest.TestCase):
    def test_mixed_ocr_garbage(self):
        for text in ("9 4斗ス2 2C筆中11¥C ¥1ス二2C昆崇", "24 卡53 42 7¥年37 5 年 9目 年-.5 674"):
            self.assertTrue(looks_garbled(text), text)

    def test_normal_mixed_dialogue(self):
        for text in ("10代は特に依存症になりやすい", "1か月", "25だけど", "被験者No.002 海崎新太",
                     "MDって何ですか", "ReLIFE 第17話", "定価¥12,345 税込￥13,580", "2026年12月15日 17:40",
                     "12月31日23時59分59秒", "新宿駅で1本100円、3本で250円だよ"):
            self.assertFalse(looks_garbled(text), text)

    def test_noise(self):
        self.assertTrue(is_noise("新浪微博@独腐学"))
        self.assertTrue(is_noise("三三三三"))
        self.assertTrue(is_noise("ー一"))

    def test_real_text_is_not_noise(self):
        # “三”“一”作为正常文字的一部分、或者整句只有一个字时要保留
        for text in ("三人で行こう", "一緒に", "哈哈哈哈", "啊", "ボー"):
            self.assertFalse(is_noise(text), text)


class _FakeCap:
    def __init__(self, ok):
        self._ok = ok
        self.released = False

    def isOpened(self):
        return self._ok

    def release(self):
        self.released = True


class TestOpenVideo(unittest.TestCase):
    def test_opens_directly_when_possible(self):
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "探病.mp4"
            p.write_bytes(b"x")
            ov = open_video(p, lambda s: _FakeCap(True))
            self.assertIsNone(ov._link)
            ov.close()

    def test_falls_back_to_ascii_link_for_non_ascii_path(self):
        import tempfile
        from pathlib import Path

        seen = []

        def opener(s):
            seen.append(s)
            # 模拟 OpenCV：含非 ASCII 字符的路径打不开
            return _FakeCap(s.isascii())

        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "探病.mp4"
            p.write_bytes(b"x")
            ov = open_video(p, opener)
            self.assertEqual(len(seen), 2)
            self.assertTrue(seen[1].isascii())
            link = ov._link
            self.assertTrue(link.exists())
            ov.close()
            self.assertFalse(link.exists())  # 用完删除
            self.assertTrue(p.exists())  # 原文件保留

    def test_ascii_path_failure_raises(self):
        from pathlib import Path

        with self.assertRaises(OSError):
            open_video(Path("/nonexistent/a.mp4"), lambda s: _FakeCap(False))


class TestNormalize(unittest.TestCase):
    def test_strips_space_and_punct(self):
        self.assertEqual(normalize("对 对不起，对不起！"), "对对不起对不起")
        self.assertEqual(normalize("す… すいません"), "すすいません")


class TestBuildSegments(unittest.TestCase):
    def test_merges_consecutive_same_text(self):
        segs = build_segments(run([None, "你好", "你好", "你好", None]), DT)
        self.assertEqual(len(segs), 1)
        self.assertEqual(segs[0].text, "你好")
        self.assertAlmostEqual(segs[0].start, 0.25 - DT / 2)
        self.assertAlmostEqual(segs[0].end, 0.75 + DT / 2)

    def test_splits_different_text(self):
        segs = build_segments(run(["你好", "你好", "再见", "再见"]), DT)
        self.assertEqual([s.text for s in segs], ["你好", "再见"])
        self.assertLessEqual(segs[0].end, segs[1].start)

    def test_small_ocr_noise_is_merged(self):
        # 同一句里偶发一个字识别错，仍当作同一条，取多数
        segs = build_segments(run(["对不起对不起", "对不起对不起", "对不起对不趣", "对不起对不起"]), DT)
        self.assertEqual(len(segs), 1)
        self.assertEqual(segs[0].text, "对不起对不起")

    def test_short_dropout_is_bridged(self):
        segs = build_segments(run(["你好呀", "你好呀", None, "你好呀", "你好呀"]), DT)
        self.assertEqual(len(segs), 1)

    def test_long_gap_splits_same_text(self):
        texts = ["好的", "好的"] + [None] * 6 + ["好的", "好的"]
        segs = build_segments(run(texts), DT)
        self.assertEqual(len(segs), 2)

    def test_single_low_conf_sample_is_dropped(self):
        samples = run([None, "乱码", None], conf=0.7)
        self.assertEqual(build_segments(samples, DT), [])

    def test_single_high_conf_sample_is_kept(self):
        samples = run([None, "阿呆", None], conf=0.97)
        self.assertEqual([s.text for s in build_segments(samples, DT)], ["阿呆"])

    def test_low_confidence_ignored(self):
        samples = run(["你好", "你好"], conf=0.3)
        self.assertEqual(build_segments(samples, DT), [])


class TestUsableCache(unittest.TestCase):
    @staticmethod
    def recs(a, b):
        n = int(round((b - a) / DT))
        return [{"t": a + i * DT} for i in range(n + 1)]

    def test_resume_from_same_start(self):
        r = self.recs(0, 100)
        self.assertEqual(usable_cache(r, 0.0, DT), r)

    def test_cache_from_partial_run_is_discarded_for_full_run(self):
        # 上次 --start 300 --end 360，这次从 0 开始：不能从 360 接着跑
        self.assertEqual(usable_cache(self.recs(300, 360), 0.0, DT), [])

    def test_cache_covering_requested_start_is_kept(self):
        r = self.recs(0, 360)
        self.assertEqual(usable_cache(r, 300.0, DT), r)

    def test_gap_inside_cache_is_discarded(self):
        r = self.recs(0, 10) + self.recs(50, 60)
        self.assertEqual(usable_cache(r, 0.0, DT), [])

    def test_missing_or_duplicate_sample_invalidates_resume(self):
        for times in [(DT, 2 * DT), (0, 2 * DT), (0, DT, DT), (0, DT, 0)]:
            with self.subTest(times=times):
                self.assertEqual(usable_cache([{"t": t} for t in times], 0.0, DT), [])

    def test_invalid_timestamp_is_ignored(self):
        for row in (None, {}, {"t": "0"}, {"t": -1}, {"t": float("nan")}, {"t": float("inf")}):
            with self.subTest(row=row):
                self.assertEqual(usable_cache([row], 0.0, DT), [])

    def test_rounded_fractional_frame_times_still_resume(self):
        dt = 6 / (24000 / 1001)
        rows = [{"t": round(i * dt, 3)} for i in range(1000)]
        self.assertEqual(usable_cache(rows, 0.0, dt), rows)

    def test_empty(self):
        self.assertEqual(usable_cache([], 0.0, DT), [])


class TestSrt(unittest.TestCase):
    def test_time_format(self):
        self.assertEqual(format_srt_time(3725.5), "01:02:05,500")
        self.assertEqual(format_srt_time(0.0), "00:00:00,000")

    def test_to_srt(self):
        segs = build_segments(run(["你好", "你好"]), DT)
        out = to_srt(segs)
        self.assertTrue(out.startswith("1\n00:00:00,000 --> "))
        self.assertIn("\n你好\n", out)


if __name__ == "__main__":
    unittest.main()
