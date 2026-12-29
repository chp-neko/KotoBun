"""下载日文文字识别模型（约 21MB）到 models/ 目录，并校验 SHA-256。

使用 PP-OCRv6 small 识别模型。在这个视频上对比过：它比专门的日文 v4 模型、
以及 v5 模型更不容易把小假名（っ、ゃ）认成大假名。
中文和英文用的模型随 rapidocr-onnxruntime 安装包自带，不需要另外下载。
"""

import hashlib
import sys
import urllib.request
from pathlib import Path

BASE = "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/master/"

# (保存的文件名, 下载路径, 大小, sha256)
FILES = [
    (
        "ja_rec.onnx",
        "onnx/PP-OCRv6/rec/PP-OCRv6_rec_small.onnx",
        21234383,
        "6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884",
    ),
    (
        "ja_dict.txt",
        "paddle/PP-OCRv6/rec/PP-OCRv6_rec_small/ppocrv6_dict.txt",
        74947,
        "b5f2bfe2bdd9448429e3e82b51c789775d9b42f2403d082b00662eb77e401c5d",
    ),
]

MODELS_DIR = Path(__file__).parent / "models"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    MODELS_DIR.mkdir(exist_ok=True)
    for name, rel, size, digest in FILES:
        dest = MODELS_DIR / name
        if dest.exists() and dest.stat().st_size == size and sha256(dest) == digest:
            print(f"已存在，跳过：{name}")
            continue
        print(f"下载 {name} ...")
        tmp = dest.with_suffix(dest.suffix + ".part")
        try:
            urllib.request.urlretrieve(BASE + rel, tmp)
        except Exception as e:  # noqa: BLE001 - 给用户看的是友好错误
            tmp.unlink(missing_ok=True)
            print(f"下载失败：{e}\n可以手动下载 {BASE + rel}，改名为 {name} 后放到 {MODELS_DIR}")
            return 1
        if tmp.stat().st_size != size or sha256(tmp) != digest:
            tmp.unlink(missing_ok=True)
            print(f"校验失败：{name} 的大小或 SHA-256 与预期不符，已丢弃。")
            return 1
        tmp.replace(dest)
        print(f"完成：{name}")
    print("模型就绪。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
