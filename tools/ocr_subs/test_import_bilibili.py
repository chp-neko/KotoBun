import functools
import subprocess
import tempfile
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import imageio_ffmpeg
from yt_dlp import YoutubeDL

from import_bilibili import download


class DownloadTest(unittest.TestCase):
    def test_mux_and_sidecar_for_selected_part(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            work = root / "百分比%样片"
            work.mkdir()
            ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
            for name, source, codec in [
                ("clip.mp4", "color=black:s=96x64", "libx264"),
                ("audio.m4a", "sine=frequency=440", "aac"),
            ]:
                subprocess.run([ffmpeg, "-loglevel", "error", "-f", "lavfi", "-i", source,
                                "-t", "1", "-c", codec, str(root / name)], check=True)
            server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(SimpleHTTPRequestHandler, directory=tmp))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{server.server_port}/"
            caption = "1\n00:00:00,000 --> 00:00:01,000\n今日はいい天気\n"
            def fixture_info(downloader, url, download):
                self.assertTrue(url.endswith("?p=2"))
                return downloader.process_ie_result({
                    "id": "fixture_p2", "title": "日文:练习", "extractor": "bilibili", "extractor_key": "BiliBili",
                    "formats": [
                        {"format_id": "v", "url": base + "clip.mp4", "vcodec": "avc1", "acodec": "none"},
                        {"format_id": "a", "url": base + "audio.m4a", "vcodec": "none", "acodec": "mp4a"},
                    ],
                    "subtitles": {"ja": [{"ext": "srt", "data": caption}]},
                }, download=download)
            try:
                with patch.object(YoutubeDL, "extract_info", fixture_info):
                    download("https://www.bilibili.com/video/BV11x411K7CN?p=2", work)
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
            stem = "日文_练习 [BV11x411K7CN-P2]"
            media = work / "media"
            self.assertEqual({p.name for p in media.iterdir()}, {stem + ".mp4", stem + ".ja.srt"})
            self.assertEqual((media / (stem + ".ja.srt")).read_text(encoding="utf-8"), caption)
            subprocess.run([ffmpeg, "-loglevel", "error", "-i", str(media / (stem + ".mp4")),
                            "-map", "0:v", "-map", "0:a", "-f", "null", "-"], check=True)
