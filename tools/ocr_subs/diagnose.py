"""On-demand local checks. Never print file names, raw exceptions or subprocess output."""
from pathlib import Path
import json
import subprocess
import sys


def check_ffmpeg():
    from ffmpeg_tools import find_ffmpeg
    exe = find_ffmpeg()
    if not exe:
        return False
    result = subprocess.run([exe, "-version"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=5)
    return result.returncode == 0


def check_model(language):
    import numpy as np
    from vision import LineOCR
    engine = LineOCR(language, Path(__file__).parent / "models")
    engine.read(np.zeros((48, 240, 3), dtype=np.uint8))
    return True


def check(test, *args):
    try:
        return bool(test(*args))
    except Exception:
        return False


if __name__ == "__main__":
    print(json.dumps({
        "python": ".".join(map(str, sys.version_info[:3])),
        "ffmpeg": check(check_ffmpeg),
        "ja": check(check_model, "ja"),
        "zh": check(check_model, "zh"),
    }))
