"""Stage a verified KotoBun portable archive, then swap two sibling directories on Windows."""
import ctypes
import hashlib
import json
import os
import re
import tempfile
from pathlib import Path, PurePosixPath, PureWindowsPath
import shutil
import stat
import subprocess
import sys
import time
import zipfile


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def marker(root, version):
    app = root / "resources/app"
    package = load(app / "package.json")
    if (package.get("name") != "kotobun" or package.get("version") != version
            or not all((root / f).is_file() for f in REQUIRED)):
        raise ValueError("Missing KotoBun application or version mismatch")


MAX_FILES = 60_000
MAX_BYTES = 5 * 1024**3
MAX_MANIFEST = 32 * 1024**2
MIN_CHUNK = 16 * 1024
MAX_CHUNK = 128 * 1024
TEXT_MARKERS = {".js": b";", ".cjs": b";", ".mjs": b";", ".css": b"}"}
ROOT_PREFIX = "KotoBun/"
CONFIG = "resources/app/update-config.json"
PACKAGE = "resources/app/package.json"
REQUIRED = {"KotoBun.exe", "versions.json", "resources/app/out/main/index.js",
            "resources/app/out/preload/index.cjs", "resources/app/out/renderer/index.html"}


def checked_name(name):
    # Use the same Windows path rules for source archives and delta references.
    if not isinstance(name, str) or not name or len(name) > 4096:
        raise ValueError("Invalid relative path")
    for part in name.split("/"):
        if (not part or part.endswith((".", " ")) or PureWindowsPath(part).is_reserved()
                or re.search(r'[\\:*?"<>|\x00-\x1f]', part)):
            raise ValueError("Invalid Windows path")
    return name


def validate_entry(item):
    if (item.orig_filename != item.filename or stat.S_ISLNK(item.external_attr >> 16)
            or item.flag_bits & 1 or item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
        raise ValueError("Invalid archive entry")


def members(z):
    names = set()
    files = {}
    total = 0
    for item in z.infolist():
        validate_entry(item)
        name = item.filename
        key = name.casefold()
        if not name.startswith(ROOT_PREFIX) or key in names:
            raise ValueError("Untrusted archive member")
        names.add(key)
        files[checked_name(name[len(ROOT_PREFIX):])] = item
        total += item.file_size
        if len(names) > MAX_FILES or total > MAX_BYTES:
            raise ValueError("Expanded archive too large")
    return files, total


def check_space(stage, total):
    if shutil.disk_usage(stage).free < total + 100 * 1024**2:
        raise OSError("Not enough disk space")


def unpack(archive, stage):
    with zipfile.ZipFile(archive) as z:
        files, total = members(z)
        check_space(stage, total)
        for item in files.values():
            dest = stage.joinpath(*PurePosixPath(item.filename).parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(item) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out, 1024 * 1024)


def check_versions(old, new):
    def parts(version):
        if not isinstance(version, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", version):
            raise ValueError("Invalid delta version")
        return tuple(map(int, version.split(".")))
    if parts(old) >= parts(new):
        raise ValueError("Expected an upgrade")


def archive_key(z, files, version):
    if not (REQUIRED | {PACKAGE, CONFIG}).issubset(files):
        raise ValueError("Incomplete Windows archive")
    if max(files[k].file_size for k in [PACKAGE, CONFIG]) > 1024**2:
        raise ValueError("Oversized package metadata")
    meta = json.loads(z.read(files[PACKAGE]))
    key = json.loads(z.read(files[CONFIG]))["publicKey"]
    if (meta.get("name") != "kotobun" or meta.get("version") != version
            or not isinstance(key, str) or not key.strip()):
        raise ValueError("Unexpected Windows package")
    return key


def zip_digest(z, entry):
    with z.open(entry) as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def chunks(src, marker):
    # Split after a content marker rather than at fixed offsets. This re-aligns
    # quickly after an insertion. A hard cap also bounds chunks in sparse files.
    # Use statement or rule boundaries for UTF-8 bundles. A binary delimiter
    # might never occur in these files, so insertions could shift every chunk.
    limit = 2 * MIN_CHUNK if marker else MAX_CHUNK
    marker = marker or b"\xd6\x79"
    buf = b""
    while True:
        buf += src.read(limit - len(buf))
        if not buf:
            return
        pos = buf.find(marker, MIN_CHUNK - len(marker))
        end = pos + len(marker) if pos >= 0 else len(buf)
        yield buf[:end]
        buf = buf[end:]


def chunk_plan(base, original, target, updated, marker):
    """Return ordered [base offset, length] spans. -1 reads from the delta."""
    available = {}
    with base.open(original) as src:
        offset = 0
        for chunk in chunks(src, marker):
            available.setdefault(hashlib.sha256(chunk).digest(), offset)
            offset += len(chunk)
    spans = []
    reused = 0
    with target.open(updated) as src:
        for chunk in chunks(src, marker):
            offset = available.get(hashlib.sha256(chunk).digest(), -1)
            if offset >= 0:
                reused += len(chunk)
            if spans:
                last, size = spans[-1]
                if (last == offset == -1) or (last >= 0 and offset == last + size):
                    spans[-1][1] += len(chunk)
                    continue
            spans.append([offset, len(chunk)])
    return spans if reused >= MIN_CHUNK else None


def stream_bytes(src, size):
    while size:
        chunk = src.read(min(size, 1024 * 1024))
        if not chunk:
            raise ValueError("Truncated update input")
        size -= len(chunk)
        yield chunk


def save_changed(delta, row, base, old_files, target, item):
    name = row["path"]
    spans = None
    marker = TEXT_MARKERS.get(PurePosixPath(name).suffix)
    threshold = 4 * MIN_CHUNK if marker else 1024 * 1024
    if item.file_size >= threshold:
        original = old_files.get(name)
        if original is None:
            # Generated assets can change names between builds. Only consider
            # the closest size in the same directory, keeping build cost bounded.
            path = PurePosixPath(name)
            candidates = [other for other in old_files if PurePosixPath(other).parent == path.parent
                          and PurePosixPath(other).suffix == path.suffix]
            if candidates:
                name = min(candidates, key=lambda key: abs(old_files[key].file_size - item.file_size))
                original = old_files[name]
        if original is not None and original.file_size >= threshold:
            spans = chunk_plan(base, original, target, item, marker)
            if spans:
                row.update(source=name, sourceSize=original.file_size, spans=spans)
    # Write literal bytes sequentially so extraction needs only one ZIP stream.
    entry = zipfile.ZipInfo(item.filename)
    entry.compress_type = zipfile.ZIP_DEFLATED
    with target.open(item) as src, delta.open(entry, "w", force_zip64=item.file_size >= 2**31 - 1) as dst:
        for offset, size in spans or [(-1, item.file_size)]:
            for chunk in stream_bytes(src, size):
                if offset == -1:
                    dst.write(chunk)


def build_delta(before, after, output, old, new):
    """Build only from the two packaged trees. Never copy the working directory."""
    check_versions(old, new)
    with zipfile.ZipFile(before) as base, zipfile.ZipFile(after) as target:
        old_files, _ = members(base)
        new_files, _ = members(target)
        if archive_key(base, old_files, old) != archive_key(target, new_files, new):
            raise ValueError("Update channel key mismatch")
        origins = {}
        for name, item in old_files.items():
            origins.setdefault((item.file_size, zip_digest(base, item)), set()).add(name)
        files = []
        # Replace the output only after it is complete.
        with tempfile.TemporaryDirectory(dir=output.parent) as work:
            temporary = Path(work) / "delta.zip"
            with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as delta:
                for name, item in new_files.items():
                    digest = zip_digest(target, item)
                    row = {"path": name, "size": item.file_size, "sha256": digest}
                    same = origins.get((item.file_size, digest))
                    if same:
                        row["source"] = name if name in same else min(same)
                    else:
                        save_changed(delta, row, base, old_files, target, item)
                    files.append(row)
                manifest = json.dumps({"schema": 1, "from": old, "version": new, "files": files},
                                      ensure_ascii=False, separators=(",", ":")).encode("utf8")
                if len(manifest) > MAX_MANIFEST:
                    raise ValueError("Oversized file list")
                delta.writestr(zipfile.ZipInfo("delta.json"), manifest, compress_type=zipfile.ZIP_DEFLATED)
            if temporary.stat().st_size > 2**31:
                raise ValueError("Oversized delta")
            temporary.replace(output)


def payload_size(row):
    size = row["size"]
    if "source" in row:
        checked_name(row["source"])
    if "spans" not in row:
        if "sourceSize" in row:
            raise ValueError("Unexpected source metadata")
        return None if "source" in row else size
    spans = row["spans"]
    base_size = row.get("sourceSize")
    if ("source" not in row or type(base_size) is not int or not 0 < base_size <= MAX_BYTES
            or not isinstance(spans, list) or not 0 < len(spans) <= size // MIN_CHUNK + 1):
        raise ValueError("Invalid block list")
    total = literal = 0
    for span in spans:
        if not isinstance(span, list) or len(span) != 2 or any(type(n) is not int for n in span):
            raise ValueError("Invalid block record")
        offset, length = span
        if length <= 0 or offset < -1 or (offset >= 0 and offset + length > base_size):
            raise ValueError("Block outside base file")
        total += length
        if offset == -1:
            literal += length
    if total != size or literal == total:
        raise ValueError("Invalid block lengths")
    return literal


def read_delta(z, old, new):
    check_versions(old, new)
    items = z.infolist()
    if not 1 <= len(items) <= MAX_FILES + 1:
        raise ValueError("Unexpected delta member count")
    for item in items:
        validate_entry(item)
    payload = {item.filename: item for item in items}
    if len(payload) != len(items) or "delta.json" not in payload:
        raise ValueError("Invalid delta directory")
    index = payload.pop("delta.json")
    if index.file_size > MAX_MANIFEST:
        raise ValueError("Oversized file list")
    manifest = json.loads(z.read(index))
    if (not isinstance(manifest, dict) or type(manifest.get("schema")) is not int or manifest["schema"] != 1
            or manifest.get("from") != old or manifest.get("version") != new):
        raise ValueError("Delta version mismatch")
    files = manifest.get("files")
    if not isinstance(files, list) or not 0 < len(files) <= MAX_FILES:
        raise ValueError("Bad file count")
    paths = set()
    total = 0
    for row in files:
        if not isinstance(row, dict):
            raise ValueError("Bad file entry")
        name = checked_name(row.get("path"))
        size = row.get("size")
        if (name.casefold() in paths or type(size) is not int or size < 0
                or not isinstance(row.get("sha256"), str) or not re.fullmatch("[0-9a-f]{64}", row["sha256"])):
            raise ValueError("Invalid file record")
        paths.add(name.casefold())
        total += size
        if total > MAX_BYTES:
            raise ValueError("Expanded delta too large")
        expected = payload_size(row)
        if expected is not None:
            entry = payload.pop(ROOT_PREFIX + name, None)
            if entry is None or entry.file_size != expected:
                raise ValueError("Missing or truncated delta content")
    if payload or not all(name.casefold() in paths for name in REQUIRED | {CONFIG, PACKAGE}):
        raise ValueError("Incomplete or unexpected delta content")
    return files, total


def open_original(root, name, size):
    source = root / name
    # A reparse point or symlink in the installed tree may lead outside the package.
    info = source.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_size != size or source.resolve(strict=True) != source:
        raise ValueError("Unavailable base file")
    return source.open("rb")


def reconstruct(z, root, row):
    if "spans" in row:
        with open_original(root, row["source"], row["sourceSize"]) as base, z.open(ROOT_PREFIX + row["path"]) as payload:
            for offset, size in row["spans"]:
                if offset == -1:
                    yield from stream_bytes(payload, size)
                else:
                    base.seek(offset)
                    yield from stream_bytes(base, size)
    else:
        source = (open_original(root, row["source"], row["size"])
                  if "source" in row else z.open(ROOT_PREFIX + row["path"]))
        with source as src:
            yield from stream_bytes(src, row["size"])


def apply_delta(archive, root, stage, old, new):
    """Materialize an independent target. Omitted files, caches and personal additions stay in previous."""
    with zipfile.ZipFile(archive) as z:
        files, total = read_delta(z, old, new)
        check_space(stage, total)
        target = stage / "KotoBun"
        target.mkdir()
        parents = set()
        for row in files:
            dest = target / row["path"]
            # Resolve each newly staged directory once. Exclusive creation of
            # each file below also rejects a pre-existing link at the leaf.
            if dest.parent not in parents:
                dest.parent.mkdir(parents=True, exist_ok=True)
                if dest.parent.resolve(strict=True) != dest.parent:
                    raise ValueError("Unexpected staging path")
                parents.add(dest.parent)
            digest = hashlib.sha256()
            with dest.open("xb") as out:
                for chunk in reconstruct(z, root, row):
                    digest.update(chunk)
                    out.write(chunk)
            if digest.hexdigest() != row["sha256"]:
                raise ValueError("Delta file mismatch")


def prepare(root, stage, archive, expected, old, new, *, delta=False):
    marker(root, old)
    if stage.parent != root.parent or stage == root or set(stage.iterdir()) != {archive}:
        raise ValueError("Invalid staging directory")
    with archive.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != expected:
            raise ValueError("Digest mismatch")
        f.seek(0)
        if delta:
            apply_delta(f, root, stage, old, new)
        else:
            unpack(f, stage)
    target = stage / "KotoBun"
    marker(target, new)
    if load(target / CONFIG)["publicKey"] != load(root / CONFIG)["publicKey"]:
        raise ValueError("Update channel key mismatch")
    # Use an independent interpreter so neither installation is locked during the swap.
    runtime = Path(sys.executable).resolve().parent
    helper = stage / "helper"
    for subdir in ("Lib", "DLLs"):
        shutil.copytree(runtime / subdir, helper / subdir,
                        ignore=shutil.ignore_patterns("site-packages", "__pycache__"))
    for p in runtime.iterdir():
        if p.is_file() and p.suffix.lower() in (".exe", ".dll"):
            shutil.copyfile(p, helper / p.name)
    (helper / f"python{sys.version_info.major}{sys.version_info.minor}._pth").write_text(
        ".\nDLLs\nLib\n", encoding="ascii")
    shutil.copyfile(__file__, helper / "swap.py")


def rename(source, destination):
    for i in range(80):
        try:
            source.rename(destination)
            return
        except PermissionError:
            if i == 79:
                raise
            time.sleep(.25)


def install(root, stage, old, new, wait_for_exit, start, healthy):
    target = stage / "KotoBun"
    previous = stage / "previous"
    marker(root, old)
    marker(target, new)
    if stage.parent != root.parent or stage == root or previous.exists():
        raise ValueError("Invalid update directories")
    if not wait_for_exit():
        return "cancelled"
    try:
        rename(root, previous)
        rename(target, root)
        process = start(root, True)
        if healthy(process):
            return "updated"
        if process.poll() is None:
            # Never kill a running application while it could be migrating local data.
            process.wait()
            if (stage / "ready").is_file():
                return "updated"
    except Exception:
        if not previous.exists() and not root.exists():
            raise
    if previous.exists():
        if root.exists():
            rename(root, stage / "failed")
        rename(previous, root)
    marker(root, old)
    start(root, False)
    return "reverted"


def swap(root, stage, old, new, pid):
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    parent = kernel.OpenProcess(0x00100000, False, int(pid))
    if not parent:
        raise OSError("Could not wait for application")
    ready = stage / "ready"
    def wait_for_exit():
        (stage / "waiting").touch(exist_ok=False)
        try:
            return kernel.WaitForSingleObject(parent, 90000) == 0 and (stage / "commit").is_file()
        finally:
            kernel.CloseHandle(parent)

    def start(path, upgraded):
        env = dict(os.environ)
        env.pop("ELECTRON_RUN_AS_NODE", None)
        env["KOTOBUN_UPDATE_RESULT"] = "upgraded" if upgraded else "reverted"
        env["KOTOBUN_UPDATE_STAGE"] = str(stage)
        return subprocess.Popen([path / "KotoBun.exe"], cwd=path, env=env)

    def healthy(process):
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            if ready.is_file():
                return True
            if process.poll() is not None:
                return False
            time.sleep(.25)
        return False

    result = install(root, stage, old, new, wait_for_exit, start, healthy)
    (stage / "result").write_text(result, encoding="ascii")


def refresh_icons():
    # An item-only notification can leave old images in open Explorer views and on the desktop.
    notify = ctypes.WinDLL("shell32").SHChangeNotify
    notify.argtypes = [ctypes.c_long, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]
    notify.restype = None
    notify(0x08000000, 0x1000, None, None)  # SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH


if __name__ == "__main__":
    if sys.argv[1:] == ["refresh-icons"]:
        refresh_icons()
        sys.exit(0)
    if sys.argv[1] == "build-delta":
        _, before, after, output, old, new = sys.argv[1:]
        if Path(output).resolve() in (Path(before).resolve(), Path(after).resolve()):
            raise ValueError("Delta cannot replace a full package")
        build_delta(Path(before), Path(after), Path(output), old, new)
        sys.exit(0)
    action, install_dir, directory, *args = sys.argv[1:]
    root, stage = Path(install_dir).resolve(), Path(directory).resolve()
    if action in ("prepare", "prepare-delta"):
        prepare(root, stage, Path(args[0]), *args[1:], delta=action == "prepare-delta")
    elif action == "swap":
        swap(root, stage, *args)
    else:
        raise ValueError("Unknown command")
