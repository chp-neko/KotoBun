"""打开视频文件。

OpenCV 在 Windows 上打开路径里含中文、日文等非 ASCII 字符的文件时，历来不太可靠（取决于版本）。
这里先直接打开；失败的话，在视频所在目录建一个纯英文名的硬链接再打开，用完删除。
硬链接不占额外空间，并且保证和原文件在同一个磁盘上。
"""

from __future__ import annotations

import os
import uuid
from pathlib import Path
from typing import Any, Callable


class OpenedVideo:
    def __init__(self, cap: Any, link: Path | None):
        self.cap = cap
        self._link = link

    def close(self) -> None:
        try:
            self.cap.release()
        finally:
            if self._link is not None:
                try:
                    self._link.unlink()
                except OSError:
                    pass
                self._link = None


def open_video(path: Path, opener: Callable[[str], Any]) -> OpenedVideo:
    """opener 一般是 cv2.VideoCapture。打不开会抛 OSError，并给出可操作的提示。"""
    cap = opener(str(path))
    if cap.isOpened():
        return OpenedVideo(cap, None)
    cap.release()

    if path.name.isascii() and str(path).isascii():
        raise OSError(f"无法打开视频：{path}（文件可能损坏，或编码不被 OpenCV 支持）")

    link = path.with_name(f".kotobun-{uuid.uuid4().hex[:8]}{path.suffix.lower() or '.mp4'}")
    try:
        os.link(path, link)
    except OSError as e:
        raise OSError(
            f"无法打开视频：路径里含有非英文字符，OpenCV 打不开，而且建临时链接也失败（{e}）。\n"
            "请把视频复制或重命名成纯英文文件名后再试。"
        ) from e

    cap = opener(str(link))
    if not cap.isOpened():
        cap.release()
        link.unlink(missing_ok=True)
        raise OSError(f"无法打开视频：{path}（文件可能损坏，或编码不被 OpenCV 支持）")
    return OpenedVideo(cap, link)
