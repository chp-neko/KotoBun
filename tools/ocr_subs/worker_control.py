"""Cooperative cancellation for desktop workers. Standalone CLI usage is unaffected."""

import os
import math
import sys


class WorkerStopped(Exception):
    pass


controlled = False
_pending = b""
_priority = None


def watch_parent():
    global controlled, _pending, _priority
    controlled = True
    _pending, _priority = b"", None


def take_priority() -> float | None:
    """保留最近一次跳转。FFmpeg 和自动定位期间收到的指令留给采样循环。"""
    global _priority
    seconds, _priority = _priority, None
    return seconds


def _read_commands(chunk: bytes):
    global _pending, _priority
    lines = (_pending + chunk).split(b"\n")
    _pending = lines.pop()
    if len(_pending) > 96:
        _pending = b"?"
    for line in lines:
        if not line.startswith(b"PRIORITY ") or len(line) > 96:
            continue
        try:
            seconds = float(line[9:])
        except ValueError:
            continue
        if math.isfinite(seconds) and seconds >= 0:
            _priority = seconds


def checkpoint():
    if not controlled:
        return
    fd = sys.stdin.fileno()
    # A blocking read in a helper thread can deadlock native DLL initialization
    # on Windows. Inspect the control pipe at the worker's existing checkpoints.
    while True:
        size = 4096
        if os.name == "nt":
            import _winapi
            import msvcrt

            try:
                available, _ = _winapi.PeekNamedPipe(msvcrt.get_osfhandle(fd), 0)
            except BrokenPipeError:
                raise WorkerStopped() from None
            if not available:
                return
            size = min(available, size)
        else:
            import select

            if not select.select([fd], [], [], 0)[0]:
                return
        chunk = os.read(fd, size)
        if not chunk:
            raise WorkerStopped()
        _read_commands(chunk)
