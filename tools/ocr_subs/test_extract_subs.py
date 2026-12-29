"""字幕提取与烧录字幕判断的纯逻辑测试（不需要 ffmpeg、OpenCV、OCR 模型）。

运行：python -m unittest test_extract_subs -v
"""

import tempfile
import unittest
from pathlib import Path

from ffmpeg_tools import Stream, lang_family, parse_stream_listing, plan_tracks
from srt_text import classify_language, read_srt_texts

# 下面两段是真实 ffmpeg 的输出（mkv 和 mp4 各一段，节选）
MKV_LISTING = """\
Input #0, matroska,webm, from 'soft.mkv':
  Metadata:
    ENCODER         : Lavf58.76.100
  Duration: 00:00:26.02, start: 0.000000, bitrate: 504 kb/s
  Stream #0:0: Video: h264 (High), yuv420p(progressive), 854x480 [SAR 1:1 DAR 427:240], 25 fps, 25 tbr, 1k tbn, 50 tbc (default)
    Metadata:
      HANDLER_NAME    : VideoHandler
  Stream #0:1: Audio: aac (LC), 44100 Hz, mono, fltp (default)
  Stream #0:2(jpn): Subtitle: ass (default)
    Metadata:
      title           : 日本語
  Stream #0:3(chi): Subtitle: subrip
    Metadata:
      title           : 简体中文
  Stream #0:4(chi): Subtitle: subrip (forced)
    Metadata:
      title           : Bilingual
  Stream #0:5(eng): Subtitle: subrip
  Stream #0:6(jpn): Subtitle: hdmv_pgs_subtitle (pgssub), 1920x1080
  Stream #0:7(und): Subtitle: eia_608 (c608)
At least one output file must be specified
"""

MP4_LISTING = """\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'soft.mp4':
  Duration: 00:00:26.02, start: 0.000000, bitrate: 506 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 854x480, 25 fps (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp (default)
  Stream #0:2[0x3](und): Subtitle: mov_text (tx3g / 0x67337874), 0 kb/s (default)
"""


class TestParseListing(unittest.TestCase):
    def test_mkv(self):
        info = parse_stream_listing(MKV_LISTING)
        self.assertAlmostEqual(info.duration, 26.02)
        self.assertEqual([s.kind for s in info.streams], ["Video", "Audio"] + ["Subtitle"] * 6)
        ja, zh, bi, en, pgs, cc = info.subtitles
        self.assertEqual((ja.index, ja.codec, ja.lang, ja.title, ja.default), (2, "ass", "jpn", "日本語", True))
        self.assertEqual((zh.codec, zh.lang, zh.title), ("subrip", "chi", "简体中文"))
        self.assertTrue(bi.forced)
        self.assertEqual(pgs.codec, "hdmv_pgs_subtitle")

    def test_mp4_with_hex_id_and_no_language(self):
        info = parse_stream_listing(MP4_LISTING)
        (sub,) = info.subtitles
        self.assertEqual((sub.index, sub.codec, sub.lang), (2, "mov_text", "und"))

    def test_video_without_subtitles(self):
        info = parse_stream_listing(MP4_LISTING.rsplit("  Stream #0:2", 1)[0])
        self.assertEqual(info.subtitles, [])

    def test_file_level_title_is_not_assigned_to_a_stream(self):
        text = "Input #0, x:\n  Metadata:\n    title           : 整个文件的标题\n  Stream #0:0(jpn): Subtitle: ass\n"
        (s,) = parse_stream_listing(text).subtitles
        self.assertEqual(s.title, "")


class TestPlanTracks(unittest.TestCase):
    def setUp(self):
        self.subs = parse_stream_listing(MKV_LISTING).subtitles

    def test_default_takes_cjk_and_text_only(self):
        extract, skipped = plan_tracks(self.subs)
        self.assertEqual([s.index for s in extract], [2, 3, 4])
        reasons = {s.index: why for s, why in skipped}
        self.assertIn("eng", reasons[5])
        self.assertIn("位图", reasons[6])  # PGS 是图片，不能直接提取
        self.assertIn("eia_608", reasons[7])

    def test_all_includes_other_languages(self):
        extract, _ = plan_tracks(self.subs, take_all=True)
        self.assertEqual([s.index for s in extract], [2, 3, 4, 5])

    def test_only_selected_tracks(self):
        extract, _ = plan_tracks(self.subs, only={3})
        self.assertEqual([s.index for s in extract], [3])

    def test_untagged_track_is_kept(self):
        (s,) = parse_stream_listing(MP4_LISTING).subtitles
        extract, _ = plan_tracks([s])
        self.assertEqual(len(extract), 1)

    def test_lang_family(self):
        self.assertEqual(lang_family("jpn"), "ja")
        self.assertEqual(lang_family("chs"), "zh")
        self.assertEqual(lang_family("und"), "und")
        self.assertEqual(lang_family(""), "und")
        self.assertEqual(lang_family("eng"), "eng")


class TestClassify(unittest.TestCase):
    def test_ja(self):
        cues = ["今日はいい天気ですね。", "お願いします", "病院", "昨日、友達と映画を見に行きました。"]
        self.assertEqual(classify_language(cues)[0], "ja")

    def test_ja_track_with_many_kanji_only_lines_is_still_ja(self):
        # 纯日文轨道里 20% 是“病院”这类只有汉字的单行短句：它们不和日文行配对，所以仍是日文
        cues = ["今日はいい天気ですね。", "病院", "行ってきます", "ただいま", "本当に？", "危ない", "ありがとう", "学校", "お願いします", "どうしたの"]
        self.assertEqual(classify_language(cues)[0], "ja")

    def test_bilingual_with_kanji_only_japanese_lines_is_mixed(self):
        # 日文行本身也只有汉字，但整条字幕里仍有中日两行：必须判为双语
        cues = ["病院\n医院", "学校\n学校", "大丈夫\n没关系", "ありがとう\n谢谢"]
        self.assertEqual(classify_language(cues)[0], "mixed")

    def test_zh(self):
        self.assertEqual(classify_language(["今天天气真好啊。", "拜托了，请尝尝这个。", "医院", "谢谢你"])[0], "zh")

    def test_mixed_bilingual_in_one_track(self):
        cues = ["今日はいい天気ですね。\n今天天气真好啊。", "お願いします\n拜托了", "ありがとう\n谢谢你"]
        self.assertEqual(classify_language(cues)[0], "mixed")

    def test_zh_track_with_a_few_kana_lines_is_still_zh(self):
        cues = ["你好"] * 20 + ["ミク来了"]
        self.assertEqual(classify_language(cues)[0], "zh")

    def test_en_empty_unknown(self):
        self.assertEqual(classify_language(["The weather is nice.", "Please try this."])[0], "en")
        self.assertEqual(classify_language([])[0], "empty")
        self.assertEqual(classify_language(["♪", "你好"])[0], "unknown")


class TestReadSrt(unittest.TestCase):
    def test_strips_tags_and_joins_lines(self):
        srt = "1\n00:00:01,000 --> 00:00:02,000\n<i>こんにちは</i>\n你好\n\n2\n00:00:03,000 --> 00:00:04,000\n{\\an8}さようなら\n"
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.srt"
            p.write_text(srt, encoding="utf-8")
            self.assertEqual(read_srt_texts(p), ["こんにちは\n你好", "さようなら"])


if __name__ == "__main__":
    unittest.main()
