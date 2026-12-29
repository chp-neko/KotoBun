import unittest
from unittest.mock import patch

import numpy as np

from frame_lookup import recognize_crop, review_interval


class FrameLookupTest(unittest.TestCase):
    @patch("frame_lookup.open_video")
    @patch("frame_lookup.LineOCR")
    def test_only_agreeing_high_confidence_frames_repair_a_cache(self, model, open_video):
        video = open_video.return_value
        video.cap.get.return_value = 24.0
        video.cap.read.return_value = True, np.zeros((60, 350, 3), np.uint8)
        for second, expected in [(("いい天気", 0.98), "いい天気"), (("いい天気", 0.76), ""),
                                 (("違う台詞", 0.99), "")]:
            model.return_value.read.side_effect = [("いい天気", 0.96), second]
            self.assertEqual(review_interval("example.mp4", 1, 4, (0, 0, 1, 1)), expected)
            self.assertEqual([c.args[1] for c in video.cap.set.call_args_list[-2:]], [48, 72])
        self.assertEqual(video.close.call_count, 3)

    @patch("frame_lookup.LineOCR")
    def test_garbled_text_does_not_block_enlarged_retry(self, model):
        model.return_value.read.side_effect = [("9 4斗ス2 2C筆中11¥C ¥1ス二2C昆崇", 0.65), ("常習ってこと", 0.99)]
        crop = np.zeros((60, 350, 3), np.uint8)
        self.assertEqual(recognize_crop(crop, retry_small_text=True), "常習ってこと")

    @patch("frame_lookup.LineOCR")
    def test_online_small_text_can_be_retried_at_higher_scale(self, model):
        crop = np.zeros((60, 350, 3), np.uint8)
        read = model.return_value.read
        read.side_effect = [("", 0.0), ("今日はいい天気ですね", 0.95)]
        self.assertIn("天気", recognize_crop(crop, retry_small_text=True))
        self.assertEqual(read.call_args_list[1].args[0].shape, (180, 1050, 3))

    @patch("frame_lookup.LineOCR")
    def test_online_retry_rejects_line_art(self, model):
        model.return_value.read.side_effect = [("", 0.0), ("一一", 0.95)]
        crop = np.zeros((60, 350, 3), np.uint8)
        self.assertEqual(recognize_crop(crop, retry_small_text=True), "")

    @patch("frame_lookup.LineOCR")
    def test_local_video_keeps_original_recognition(self, model):
        read = model.return_value.read
        read.return_value = ("", 0.0)
        crop = np.zeros((60, 350, 3), np.uint8)
        self.assertEqual(recognize_crop(crop), "")
        read.assert_called_once()
