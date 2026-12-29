import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

import numpy as np

from ocr_subs import LineState, load_cache, save_cache, settled_records
from segments import Sample, build_segments


BAD = "9 4斗ス2 2C筆中11¥C ¥1ス二2C昆崇"
GOOD = "常習ってことはつまり中毒ってことだから"
A = np.array([True, True, False, False])
B = ~A


class TestCheckpoint(unittest.TestCase):
    def test_corrupted_checkpoint_falls_back_to_fresh_run(self):
        with TemporaryDirectory() as root:
            path = Path(root) / "clip.ocr-cache.json"
            for value in (b"\xff", b"{", b"[]", b'{"key":"v1"}'):
                path.write_bytes(value)
                self.assertEqual(load_cache(path, "v1"), [])
            for bad in ([], ["text"], ["text", "0.95"], ["text", float("nan")], [1, 0.9]):
                save_cache(path, "v1", [{"t": 0.0, "ja": bad, "zh": None}])
                self.assertEqual(load_cache(path, "v1"), [])
            rows = [{"t": 0.0, "ja": [GOOD, 0.95], "zh": None}]
            save_cache(path, "v1", rows)
            self.assertEqual(load_cache(path, "v2"), [])
            self.assertEqual(load_cache(path, "v1"), rows)


class TestLineState(unittest.TestCase):
    def setUp(self):
        self.records = []
        self.state = LineState()
        self.read = Mock()

    def sample(self, sig=A, name="ja"):
        rec = {"t": 1 + len(self.records) * 0.25}
        calls = self.state.sample(name, sig, self.read, self.records, rec)
        self.records.append(rec)
        return calls

    def test_recovery_preserves_timing_and_stops_at_good_frame(self):
        self.read.side_effect = [(BAD, 0.96), ("常習", 0.68), (GOOD, 0.99)]
        self.assertEqual([self.sample() for _ in range(12)], [1, 1, 1] + [0] * 9)
        samples = [Sample(r["t"], *r["ja"]) for r in self.records]
        segment, = build_segments(samples, 0.25)
        self.assertEqual((segment.text, segment.start, segment.end), (GOOD, 0.875, 3.875))

    def test_ordinary_and_empty_frames_do_not_trigger_retries(self):
        self.read.side_effect = [(GOOD, 0.99), ("", 0)]
        for sig in (A, A, A, None, B, B, B):
            self.sample(sig)
        self.assertEqual(self.read.call_count, 2)
        self.assertEqual([r["ja"] for r in self.records[3:]], [None] * 4)

    def test_rechecks_are_bounded_and_keep_best_plausible_text(self):
        self.read.side_effect = [("你说", 0.63), ("你说什么", 0.84), ("你好", 0.68)]
        for _ in range(12):
            self.sample(name="zh")
        self.assertEqual(self.read.call_count, 3)
        self.assertTrue(all(r["zh"] == ["你说什么", 0.84] for r in self.records))

    def test_drops_persistent_garbage(self):
        self.read.return_value = (BAD, 0.65)
        for _ in range(12):
            self.sample()
        self.assertEqual(self.read.call_count, 3)
        self.assertTrue(all(r["ja"] is None for r in self.records))

    def test_change_or_blank_prevents_backfill(self):
        self.read.side_effect = [("前の行", 0.7), ("次の行", 0.85), (GOOD, 0.99)]
        for sig in (A, B, None, B):
            self.sample(sig)
        self.assertEqual([r["ja"] and r["ja"][0] for r in self.records], ["前の行", "次の行", None, GOOD])

    def test_pause_restarts_only_unconfirmed_frames(self):
        self.read.side_effect = [(GOOD, 0.99), (BAD, 0.65), ("", 0), ("おはよう", 0.96)]
        states = {"ja": self.state, "zh": LineState()}
        for sig in (A, A, B, B):
            self.sample(sig)
        self.assertEqual(settled_records(self.records, states), self.records[:2])
        self.sample(B)
        self.assertEqual(settled_records(self.records, states), self.records)
        self.assertEqual(self.records[2]["ja"], ["おはよう", 0.96])
