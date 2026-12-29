import io
import json
import os
import tempfile
import unittest
from argparse import Namespace
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

import worker_control
import cv2
import numpy as np
from ocr_subs import LineState, ScanPlan, build_parser, load_cache, run, save_cache
from prepare_video import emit_partial
from segments import to_srt


def row(index, ja=None, zh=None):
    return {"t": index * 0.25, "ja": [ja, 0.95] if ja else None, "zh": [zh, 0.95] if zh else None}


def plan(emit=None, seconds=400):
    return ScanPlan(0.25, seconds * 4, seconds, Namespace(start=0, min_conf=0.6, no_fix=False), emit)


class TestSubtitleStream(unittest.TestCase):
    def test_waits_for_vote_and_rechecks_then_sends_final_prefix(self):
        emit = Mock()
        stream = plan(emit)
        block = stream.block_at(0)
        records = block.records
        records.extend([row(0, "今日はいい天気ですね"), row(1), row(2, "今日はいい天気ですか")])
        stream.update(block, {})
        stream.preview()
        emit.assert_called_once_with("", "", 0, [(0, 0.75)])
        records.extend([row(3, "仮の文字"), row(4, "仮の文字")])
        stream.update(block, {"ja": LineState(start=3, remaining=1)})
        stream.preview()
        emit.assert_called_once()
        records[3:] = [row(3, "今日はいい天気ですか"), row(4, "また明日ね")]
        stream.update(block, {})
        stream.preview()
        emit.assert_called_with("1\n00:00:00,000 --> 00:00:00,875\n今日はいい天気ですか\n", "", 0.875, [(0, 1.25)])
        block.finish()
        final = to_srt(block.lines["ja"].segments)
        self.assertTrue(final.startswith(emit.call_args.args[0]))
        self.assertIn("また明日ね", final)

    @patch("ocr_subs.time.monotonic")
    def test_replay_cache_then_limit_updates_without_duplicates(self, clock):
        clock.return_value = 0
        emit = Mock()
        stream = plan(emit)
        records = [row(0, "でしよ", "是吧"), row(1, "また明日ね", "明天见")]
        stream.restore(records)
        stream.preview()
        block = stream.blocks[0]
        self.assertIn("でしょ", emit.call_args.args[0])
        self.assertIn("是吧", emit.call_args.args[1])
        block.records.extend(row(i) for i in range(2, 6))
        stream.update(block, {})
        stream.preview()
        emit.assert_called_once()
        clock.return_value = 1.05
        stream.preview()
        clock.return_value = 3
        stream.preview()
        self.assertEqual(emit.call_count, 2)
        ja, zh, through, ranges = emit.call_args.args
        self.assertEqual(ranges, [(0, 1.5)])
        self.assertIn("また明日ね", ja)
        self.assertIn("明天见", zh)
        self.assertEqual(through, 0.375)
        standalone = plan().block_at(0)
        standalone.records.extend(block.records)
        standalone.finish()
        self.assertEqual([ja, zh], [to_srt(line.segments) for line in standalone.lines.values()])

    def test_partial_is_one_utf8_json_line(self):
        out = io.StringIO()
        with redirect_stdout(out):
            emit_partial("1\n日本語\n", "1\n中文\n", 1.25, [(0, 2)])
        line, = out.getvalue().splitlines()
        self.assertTrue(line.startswith("KOTOBUN_PARTIAL "))
        self.assertEqual(json.loads(line.split(" ", 1)[1]),
                         {"ja": "1\n日本語\n", "zh": "1\n中文\n", "through": 1.25, "ranges": [[0, 2]]})

    def test_priority_multiple_jumps_resume_and_fill_all_holes(self):
        emit = Mock()
        stream = plan(emit)
        stream.restore([row(i) for i in range(8)])
        stream.priority = 200
        self.assertEqual(stream.next_sample(), 197 * 4)
        middle = stream.block_at(197 * 4)
        middle.records.extend(row(i, "今日はいい天気ですね" if i % 8 < 4 else "また明日ね")
                              for i in range(197 * 4, 205 * 4))
        stream.update(middle, {})
        stream.preview()
        self.assertEqual(emit.call_args.args[3], [(0, 2), (197, 205)])
        self.assertIn("00:03:16,875", emit.call_args.args[0])
        stream.priority = 90
        self.assertEqual(stream.next_sample(), 87 * 4)
        stream.priority = 0
        self.assertEqual(stream.next_sample(), 8)
        stream.priority = 200
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cache.json"
            save_cache(path, "v1", stream.confirmed(), stream)
            resumed = plan()
            resumed.restore(load_cache(path, "v1", resumed))
            self.assertEqual(resumed.next_sample(), 205 * 4)
            self.assertEqual(resumed.confirmed(), stream.confirmed())
        visited = []
        while (index := resumed.next_sample()) is not None:
            visited.append(index)
            block = resumed.block_at(index)
            block.records.append(row(index))
            resumed.update(block, {})
        self.assertEqual(visited, [*range(205 * 4, 350 * 4), *range(8, 197 * 4), *range(350 * 4, 400 * 4)])
        self.assertEqual([r["t"] for r in resumed.confirmed()], [i / 4 for i in range(1600)])
        self.assertEqual(len(resumed.blocks), 1)
        self.assertEqual(len(resumed.blocks[0].lines["ja"].segments), 8)

    def test_legacy_requires_prefix_and_new_checkpoints_cannot_skip_invalid_indices(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "cache.json"
            legacy = [row(0), row(1)]
            save_cache(path, "v1", legacy)
            self.assertEqual(load_cache(path, "v1", plan()), legacy)
            save_cache(path, "v1", [row(0), row(2)])
            self.assertEqual(load_cache(path, "v1", plan()), [])
            for ids in ([0, 0], [5, 4], [1, 1600], [1, -1], [1, 2.5]):
                save_cache(path, "v1", [row(i) for i in ids], plan())
                self.assertEqual(load_cache(path, "v1", plan()), [])
            save_cache(path, "v1", legacy, plan())
            self.assertEqual(load_cache(path, "v1", plan(seconds=401)), [])

    def test_pipe_accepts_split_commands_and_eof_still_stops_worker(self):
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, "rb") as reader, patch("sys.stdin", reader), \
                patch.object(worker_control, "controlled", True), patch.object(worker_control, "_pending", b""), \
                patch.object(worker_control, "_priority", None):
            with os.fdopen(write_fd, "wb", buffering=0) as writer:
                writer.write(b"PRIORITY 31.")
                worker_control.checkpoint()
                self.assertIsNone(worker_control.take_priority())
                writer.write(b"75\nPRIORITY -1\nPRIORITY inf\nPRIORITY nan\n")
                worker_control.checkpoint()
                self.assertEqual(worker_control.take_priority(), 31.75)
                writer.write(b"PRIORITY 120\nPRIORITY 0\n")
                worker_control.checkpoint()
                self.assertEqual(worker_control.take_priority(), 0)
            with self.assertRaises(worker_control.WorkerStopped):
                worker_control.checkpoint()

    @patch("ocr_subs.take_priority", side_effect=[5] + [None] * 40)
    @patch("ocr_subs.LineOCR")
    @patch("ocr_subs.open_video")
    def test_nonseekable_input_reopens_once_and_scans_sequentially(self, opened, _ocr, _priority):
        with tempfile.TemporaryDirectory() as directory, redirect_stdout(io.StringIO()):
            path = Path(directory) / "nonseekable.mp4"
            path.touch()
            cap = opened.return_value.cap
            cap.get.side_effect = {cv2.CAP_PROP_FPS: 4, cv2.CAP_PROP_FRAME_COUNT: 32}.__getitem__
            cap.set.return_value = False
            cap.read.return_value = (True, np.zeros((120, 240, 3), np.uint8))
            args = build_parser().parse_args([str(path), "--ja-region", "0,0,1,0.5"])
            self.assertEqual(run(args), 0)
            self.assertEqual(opened.call_count, 2)
            self.assertEqual(cap.read.call_count, 32)
            cache = json.loads(path.with_suffix(".ocr-cache.json").read_text(encoding="utf-8"))
            self.assertEqual(cache["records"], [row(i) for i in range(32)])
