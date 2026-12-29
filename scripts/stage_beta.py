"""Materialize only reviewed project inputs in an isolated Windows build directory."""
from pathlib import Path
import json
import re
import shutil
import sys

from export_source import ROOT, members, MEDIA, public_data, read_file


def stage(target, version, rehearsal):
    if target.parent != ROOT / ".local" or not target.name.startswith("kb-") or any(target.iterdir()):
        raise ValueError("Expected an empty local staging directory")
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", version):
        raise ValueError("Invalid version")
    notes = f"docs/releases/{version}.txt"
    names = members()
    if notes not in names:
        names.append(notes)
    for name in names:
        dest = target / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        if rehearsal and name == "build/update-config.json":
            # The rehearsal generates a disposable key pair after this step.
            continue
        data = public_data(name) if name in MEDIA else read_file(name)
        if name in ("package.json", "package-lock.json"):
            meta = json.loads(data)
            meta["version"] = version
            if name == "package-lock.json":
                meta["packages"][""]["version"] = version
            data = (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode("utf8")
        if rehearsal and name == "build/feedback.json":
            data = b'{"endpoint":""}\n'
        dest.write_bytes(data)

    # Only copy the named inputs from the maintainer's local redistribution folder.
    lock = json.loads(read_file("build/ffmpeg-sources.json"))
    inputs = [".local/redistribution/" + f for f in [*lock["files"], "cli-bin/ffmpeg.exe"]]
    inputs += ["tools/ocr_subs/" + f for f in lock["ocrFiles"] if f.startswith("models/")]
    for name in inputs:
        src = ROOT / name
        if not re.fullmatch(r"(?:\.local/redistribution/(?:cli|cli-bin|opencv|electron)|tools/ocr_subs/models)/[a-zA-Z0-9_.+-]+", name):
            raise ValueError("Unexpected packaging input")
        if src.resolve() != src or not src.is_file():
            raise ValueError("Missing or linked build material: " + name)
        (target / name).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(src, target / name)


if __name__ == "__main__":
    stage(Path(sys.argv[1]).resolve(), sys.argv[2], sys.argv[3] == "rehearsal")
