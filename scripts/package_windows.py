"""Build KotoBun's self-contained Windows x64 ZIP from fresh electron-vite output."""
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools/ocr_subs"
DIST = ROOT / "dist"
ELECTRON = ROOT / "node_modules/electron/dist"
# Chromium falls back to en-US for locales without a bundled .pak.
LOCALE_PACKS = ("en-US.pak", "en-GB.pak", "ja.pak", "zh-CN.pak", "zh-TW.pak")
WORKERS = """
diagnose extract_subs ffmpeg_tools frame_lookup hardsub import_bilibili layout_detect layout_file
ocr_subs prepare_video segments spacing srt_text textfix videoio vision worker_control
""".split()
# Ship only the dependencies used by the CLI workers, even if the venv also contains other tools.
PY_DEPS = """
colorama flatbuffers numpy onnxruntime opencv-python packaging pillow
protobuf pyclipper pyyaml rapidocr-onnxruntime shapely six tqdm yt-dlp
""".split()
NODE_DEPS = ["js-mdict", "@babel/runtime", "parse5", "postcss", "tar-stream", "yauzl"]


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def copy(src, dest):
    if src.is_symlink() or not src.is_file():
        raise ValueError(f"Missing or linked package input: {src}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dest)


def copy_tree(src, dest, include):
    for path in src.rglob("*"):
        rel = path.relative_to(src)
        if path.is_file() and include(rel):
            copy(path, dest / rel)


def copy_python(tools):
    for worker in WORKERS:
        copy(TOOLS / f"{worker}.py", tools / f"{worker}.py")
    for name, _, size, expected in runpy.run_path(str(TOOLS / "download_models.py"))["FILES"]:
        src = TOOLS / "models" / name
        if src.stat().st_size != size or sha256(src) != expected:
            raise ValueError(f"Model verification failed: {name}")
        copy(src, tools / "models" / name)

    # Keep the path that the existing Electron launcher expects, but use a complete
    # interpreter. A copied pyvenv.cfg would depend on the developer's PC.
    runtime = tools / ".venv/Scripts"
    base = Path(sys.base_prefix)
    py = f"python{sys.version_info.major}{sys.version_info.minor}"
    for name in ("python.exe", "python3.dll", f"{py}.dll", "LICENSE.txt", "vcruntime140.dll", "vcruntime140_1.dll"):
        copy(base / name, runtime / name)
    for dll in (base / "DLLs").iterdir():
        if dll.suffix in {".dll", ".pyd"} and not dll.name.startswith(("_test", "_ctypes_test", "tk", "tcl", "_tkinter")):
            copy(dll, runtime / "DLLs" / dll.name)
    exclude = {"site-packages", "__pycache__", "test", "tests", "idlelib", "ensurepip", "tkinter", "turtledemo", "venv"}
    copy_tree(base / "Lib", runtime / "Lib",
              lambda p: not exclude.intersection(p.parts) and p.suffix == ".py" and
              p.name not in {"sitecustomize.py", "usercustomize.py"})
    (runtime / f"{py}._pth").write_text(".\nDLLs\nLib\nLib\\site-packages\n..\\..\n", encoding="ascii")
    pkg_dir = Path(sys.prefix) / "Lib/site-packages"
    versions = {}
    for name in PY_DEPS:
        dist = importlib.metadata.distribution(name)
        versions[name] = dist.version
        if not dist.files:
            raise ValueError(f"Missing wheel RECORD for {name}")
        for entry in dist.files:
            # Skip console launchers, bytecode, user-specific direct_url.json and editable installs.
            if {"..", "__pycache__", "tests", "test", "datasets", "examples"}.intersection(entry.parts):
                continue
            if entry.suffix in {".pyc", ".pyo", ".pth", ".pdb", ".pyi", ".h", ".lib"}:
                continue
            if entry.name in {"direct_url.json", "RECORD", "INSTALLER", "REQUESTED"}:
                continue
            # The Windows CPU wheel embeds inference in its Python extension.
            # The standalone C API and Pillow's AVIF codec aren't used for video frames.
            if name == "onnxruntime" and entry.as_posix() == "onnxruntime/capi/onnxruntime.dll":
                continue
            if name == "pillow" and entry.match("PIL/_avif*.pyd"):
                continue
            source = Path(dist.locate_file(entry))
            if not source.resolve().is_relative_to(pkg_dir.resolve()):
                raise ValueError(f"Unexpected package source: {entry}")
            copy(source, runtime / "Lib/site-packages" / source.relative_to(pkg_dir))
    return versions


def copy_node(app, notices):
    # Resolve direct and transitive dependencies from npm's installed lock layout.
    # Retain nested versions (notably parse5's entities) at their original paths.
    packages = read_json(ROOT / "package-lock.json")["packages"]
    selected = set()

    def collect(name, parent):
        for ancestor in [parent, *parent.parents]:
            path = ancestor / "node_modules" / name
            key = path.as_posix()
            if key in packages:
                break
        else:
            raise ValueError(f"Missing dependency: {name} in {parent}")
        if key in selected:
            return
        selected.add(key)
        for child in packages[key].get("dependencies", {}):
            collect(child, path)

    for name in NODE_DEPS:
        collect(name, Path("."))
    versions = {}
    for key, info in packages.items():
        if not key or info.get("dev") or not (ROOT / key).is_dir():
            continue
        if read_json(ROOT / key / "package.json")["version"] != info["version"]:
            raise ValueError(f"Run npm ci to restore the locked version of {key}")
        versions[key] = info["version"]
        statements = [p for p in (ROOT / key).iterdir()
                      if p.name.lower().startswith(("license", "licence", "copyright", "notice")) and p.is_file()]
        # isarray ships the complete MIT grant at the end of README.md.
        if not statements and key == "node_modules/isarray":
            readme = ROOT / key / "README.md"
            license_text = readme.read_text(encoding="utf-8").partition("## License")[2]
            if not all(part in license_text for part in (
                "Copyright (c) 2013 Julian Gruber", "Permission is hereby granted", "THE SOFTWARE IS PROVIDED",
            )):
                raise ValueError("Review the installed isarray license before packaging")
            statements.append(readme)
        if not statements:
            raise ValueError(f"Missing distribution notice for {key}")
        for path in statements:
            copy(path, notices / key / path.name)
    for key in selected:
        if key not in versions:
            raise ValueError(f"Missing installed runtime dependency: {key}")
        copy_tree(ROOT / key, app / key,
                  lambda p: p.suffix in {".js", ".mjs", ".cjs", ".json"} and
                  not {"node_modules", "test", "tests", "fixtures", "examples", "benchmark", "bench"}.intersection(p.parts))
    return versions


SOURCE_ROOT = ROOT / ".local/redistribution"
WORKER_PATH = "resources/app/tools/ocr_subs"
SITE = WORKER_PATH + "/.venv/Scripts/Lib/site-packages"
COMPONENTS = {
    "cli": WORKER_PATH + "/bin/ffmpeg.exe",
    "electron": "ffmpeg.dll",
    "opencv": SITE + "/cv2/opencv_videoio_ffmpeg510_64.dll",
}


def bundle_ffmpeg(target):
    """Pair each executable with reviewed sources. Never walk the maintainer's .local directory."""
    lock_path = ROOT / "build/ffmpeg-sources.json"
    lock = read_json(lock_path)
    notices = target / "licenses"
    # Keep the embedded archive identical when only the application version changes.
    archive = notices / "ffmpeg-sources.zip"
    ffmpeg = target / COMPONENTS["cli"]
    copy(SOURCE_ROOT / "cli-bin/ffmpeg.exe", ffmpeg)
    binaries = {key: sha256(target / path) for key, path in COMPONENTS.items()}
    if binaries != lock["binaries"]:
        raise ValueError(f"FFmpeg binaries changed. Review sources and update {lock_path.name}: {binaries}")
    if {p for p in target.rglob("*ffmpeg*") if p.suffix.lower() in {".exe", ".dll"}} != {
        target / path for path in COMPONENTS.values()
    }:
        raise ValueError("Unexpected FFmpeg binary in Windows package")
    models = target / SITE / "rapidocr_onnxruntime/models"
    bundled_models = {f.relative_to(target / WORKER_PATH).as_posix()
                      for folder in (models, target / WORKER_PATH / "models")
                      for f in folder.iterdir() if f.suffix.lower() in {".onnx", ".txt"}}
    if bundled_models != set(lock["ocrFiles"]):
        raise ValueError("OCR files changed. Review their licenses and refresh the source manifest")
    for name, digest in lock["ocrFiles"].items():
        if sha256(target / WORKER_PATH / name) != digest:
            raise ValueError(f"Check the OCR model or character table and its license: {name}")
    info = subprocess.check_output([str(ffmpeg), "-version"], text=True, timeout=20)
    license_info = subprocess.check_output([str(ffmpeg), "-hide_banner", "-L"], text=True, timeout=20)
    if (not info.startswith("ffmpeg version 9.0.2 ") or "Lesser General Public License" not in " ".join(license_info.split())
            or any(flag in info for flag in ("--enable-gpl", "--enable-nonfree", "--enable-version3"))):
        raise ValueError("Unexpected FFmpeg build or license")
    notes = (
        "KotoBun · FFmpeg 源码和构建说明\n\n"
        "KotoBun 使用 FFmpeg 处理本地字幕、视频播放和画面读取。FFmpeg 由其开发者享有版权，"
        "相关库适用 GNU LGPL 2.1 或更高版本。第三方依赖各自的许可证和版权声明随源码保留。\n"
        "源码与构建材料已随 Windows 版提供，无需联网获取此压缩包。正常使用无需解压源码。\n"
        f"文件位于 KotoBun/licenses/{archive.name}。解压后查看三个目录中的说明，"
        "ffmpeg-sources.json 列出随附文件和程序的 SHA-256。\n\n"
        "cli 为本地字幕工具，含上游源码、签名和 build.sh。electron 和 opencv 为上游发布的动态库，"
        "附对应版本源码、补丁或构建配置。重建动态库可能需另行准备上游工具链和构建环境。\n"
        "可按许可修改和替换组件，也可为调试这些修改进行逆向工程。请退出应用并备份原文件后，"
        "将兼容的 x64 构建放回以下相对路径。重新安装或升级可能覆盖替换的文件。\n\n"
        + "".join(f"{key}/  ->  {path}\nSHA-256  {binaries[key]}\n\n" for key, path in COMPONENTS.items())
    )
    files = lock["files"]
    if not all(any(k.startswith(component + "/") and ".tar." in k for k in files) for component in COMPONENTS):
        raise ValueError("Missing FFmpeg source archive")
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(ZipInfo("README.txt"), notes.encode("utf-8-sig"))
        bundle.writestr(ZipInfo(lock_path.name), lock_path.read_bytes())
        for name, expected in sorted(files.items()):
            path = SOURCE_ROOT / name
            if (not re.fullmatch(r"(cli|electron|opencv)/[A-Za-z0-9][A-Za-z0-9._+-]*", name)
                    or path.resolve() != path or not path.is_file() or path.suffix in {".exe", ".dll", ".part"}
                    or sha256(path) != expected):
                raise ValueError(f"Missing or unreviewed FFmpeg source material: {name}")
            with path.open("rb") as src, bundle.open(ZipInfo(name), "w") as out:
                shutil.copyfileobj(src, out, 1024 * 1024)
    with ZipFile(archive) as bundle:
        for name, expected in files.items():
            with bundle.open(name) as src:
                if hashlib.file_digest(src, "sha256").hexdigest() != expected:
                    raise ValueError(f"FFmpeg source checksum mismatch: {name}")
    copy(SOURCE_ROOT / "cli/COPYING.LGPLv2.1", notices / "LGPL-2.1.txt")
    copy(SOURCE_ROOT / "cli/FFmpeg-build.txt", notices / "FFmpeg-build.txt")
    digest = sha256(archive)
    (notices / "FFmpeg-SOURCES.txt").write_text(
        notes + f"{archive.name}\nSHA-256  {digest}\n", encoding="utf-8-sig")
    return {"binaries": binaries, "sourceArchive": archive.name, "sourceSHA256": digest}


def assemble(target, package):
    target.mkdir(parents=True, exist_ok=True)
    subprocess.run(["node", str(ROOT / "scripts/windows-icon.mjs"), "build", str(target / "KotoBun.exe")],
                   cwd=ROOT, check=True, timeout=90)
    for path in ELECTRON.iterdir():
        if path.is_file() and (path.suffix in {".bin", ".dll", ".pak"} or path.name in {
            "icudtl.dat", "vk_swiftshader_icd.json", "LICENSE", "LICENSES.chromium.html", "version"
        }):
            copy(path, target / path.name)
    for pack in LOCALE_PACKS:
        copy(ELECTRON / "locales" / pack, target / "locales" / pack)
    app = target / "resources/app"
    app.mkdir(parents=True)
    copy(ROOT / "scripts/update_worker.py", app / "update_worker.py")
    copy(ROOT / "build/update-config.json", app / "update-config.json")
    manifest = {k: package[k] for k in ("name", "productName", "version", "description", "type", "main")}
    (app / "package.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    for entry in ("main/index.js", "preload/index.cjs", "renderer/index.html"):
        copy(ROOT / "out" / entry, app / "out" / entry)
    for folder in ("main/chunks", "preload/chunks", "renderer/assets"):
        copy_tree(ROOT / "out" / folder, app / "out" / folder,
                  lambda p: p.suffix in {".js", ".cjs", ".css", ".jpg", ".svg", ".png", ".woff2"})
    for src in (ROOT / "node_modules/@sglkc/kuromoji/dict").glob("*.dat.gz"):
        copy(ROOT / "out/renderer/dict" / src.name, app / "out/renderer/dict" / src.name)

    covers = list((app / "out/renderer/assets").glob("japan-cover-*.jpg"))
    if len(covers) != 1 or sha256(covers[0]) != "a60fd02222b8be26f50b130f2bc0f33cf4898b2d0eec19a1bac0beaed4f1215c":
        raise ValueError("Build the renderer with the reviewed public cover before packaging")
    notices = target / "licenses"
    copy(ROOT / "LICENSE", notices / "KotoBun-LICENSE.txt")
    copy(ROOT / "THIRD_PARTY.md", notices / "THIRD_PARTY.md")
    copy(ROOT / "build/licenses/Apache-2.0.txt", notices / "Apache-2.0.txt")
    copy(ROOT / "src/lib/jlptVocabulary.LICENSE.txt", notices / "jlptVocabulary.LICENSE.txt")
    modules = copy_node(app, notices)
    python_packages = copy_python(app / "tools/ocr_subs")
    ffmpeg_info = bundle_ffmpeg(target)
    versions = {"version": package["version"], "electron": (target / "version").read_text().strip(),
                "python": sys.version.split()[0], "pythonPackages": python_packages, "npm": modules,
                "ffmpeg": ffmpeg_info}
    (target / "versions.json").write_text(json.dumps(versions, indent=2, sort_keys=True), encoding="utf-8")


def verify(target):
    app = target / "resources/app"
    tools = app / "tools/ocr_subs"
    for path in (target / "KotoBun.exe", app / "out/renderer/dict/base.dat.gz",
                 *(target / "locales" / name for name in LOCALE_PACKS)):
        if path.stat().st_size == 0:
            raise ValueError(f"Empty package input: {path}")
    # Remove the developer's PATH and Python/FFmpeg overrides. Test both models and
    # decode a real video frame. The test video lives outside the archive.
    system = Path(os.environ["SystemRoot"])
    env = {k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ}
    env["PATH"] = os.pathsep.join(map(str, [system / "System32", system]))
    check = """
import sys, subprocess
from pathlib import Path
print('Checking standalone imports', sys.path, flush=True)
import cv2, frame_lookup, prepare_video, yt_dlp, ocr_subs
from ffmpeg_tools import find_ffmpeg
from vision import LineOCR
root = Path(sys.executable).resolve().parents[2]
assert all(Path(p).resolve().is_relative_to(root) for p in sys.path)
ffmpeg = Path(find_ffmpeg()).resolve()
assert ffmpeg == root / "bin/ffmpeg.exe"
subprocess.run([str(ffmpeg), '-version'], stdout=subprocess.DEVNULL, check=True)
# Exercise the public subtitle workflow entirely with the packaged runtime.
import json, tempfile
from srt_text import read_srt_texts
samples = Path(sys.argv[1]).parent
langs = [samples / ('sample-' + lang + '.srt') for lang in ('ja', 'zh')]
expected = [read_srt_texts(p) for p in langs]
assert all(expected)
with tempfile.TemporaryDirectory() as work:
    for codec, ext in [('mov_text', 'mp4'), ('srt', 'mkv'), ('ass', 'mkv'), ('webvtt', 'mkv')]:
        clip = Path(work) / ('test ' + codec + '.' + ext)
        subprocess.run([str(ffmpeg), '-loglevel', 'error', '-nostdin', '-i', sys.argv[1],
                        '-i', str(langs[0]), '-i', str(langs[1]), '-map', '0:v:0', '-map', '1:s:0',
                        '-map', '2:s:0', '-c:v', 'copy', '-c:s', codec, '-metadata:s:s:0', 'language=jpn',
                        '-metadata:s:s:1', 'language=zho', str(clip)], check=True, timeout=15)
        output = Path(work) / codec
        prepare_video.prepare(clip, output)
        manifest = json.loads((output / 'result.json').read_text(encoding='utf-8'))
        assert [read_srt_texts(output / name) for name in manifest['files']] == expected, codec
        print('Embedded Japanese and Chinese tracks OK:', codec, flush=True)
cap = cv2.VideoCapture(sys.argv[1])
ok, image = cap.read()
cap.release()
assert ok
for lang in ('ja', 'zh'):
    engine = LineOCR(lang, root / 'models')
    engine.read(image[-80:, :])
# A globally installed native runtime must not mask a missing dependency.
import ctypes
kernel = ctypes.WinDLL('kernel32', use_last_error=True)
kernel.GetModuleHandleW.restype = ctypes.c_void_p
kernel.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
assert not kernel.GetModuleHandleW('onnxruntime.dll'), 'OCR loaded an external ONNX runtime DLL'
print("Packaged Python, FFmpeg, OpenCV and both OCR models OK")
"""
    subprocess.run([str(tools / ".venv/Scripts/python.exe"), "-B", "-X", "utf8", "-c", check, str(ROOT / "samples/sample-video.mp4")],
                   env=env, cwd=target, check=True, timeout=120)
    js = """
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
for (const name of ['parse5', 'postcss', 'tar-stream', 'yauzl', 'js-mdict']) {
    if (!fileURLToPath(import.meta.resolve(name)).startsWith(process.cwd())) throw Error('Unbundled: ' + name)
    if (name === 'js-mdict') require(name)
    else await import(name)
}
console.log('Main process modules OK')
"""
    subprocess.run(["node", "--input-type=module", "-e", js], cwd=app, check=True, timeout=30)


def publish_file(source, dest):
    # A Windows rename from TemporaryDirectory can retain its private ACL.
    # Create a new file directly under dist so it inherits the output directory's ACL.
    staging = dest.with_name(f".{dest.name}.{uuid4().hex}.tmp")
    try:
        with source.open("rb") as src, staging.open("xb") as out:
            shutil.copyfileobj(src, out, 1024 * 1024)
            out.flush()
            os.fsync(out.fileno())
        staging.replace(dest)
    finally:
        staging.unlink(missing_ok=True)


def main():
    if sys.platform != "win32" or sys.maxsize < 2**32 or sys.version_info < (3, 11):
        sys.exit("Use x64 Python 3.11 or 3.12 on Windows.")
    if Path(sys.prefix).resolve() != (TOOLS / ".venv").resolve():
        sys.exit(r"Run tools\ocr_subs\.venv\Scripts\python.exe -I -B scripts/package_windows.py")
    package = read_json(ROOT / "package.json")
    version = package["version"]
    if not re.fullmatch(r"[0-9][a-zA-Z0-9.+-]*", version):
        raise ValueError("Unexpected version")
    DIST.mkdir(exist_ok=True)
    dest = DIST / f"KotoBun-{version}-win-x64.zip"
    with tempfile.TemporaryDirectory(dir=DIST) as work:
        target = Path(work) / "KotoBun"
        print("Collecting Electron, application and local Python runtime...", flush=True)
        assemble(target, package)
        verify(target)
        sources = target / "licenses" / "ffmpeg-sources.zip"
        source_name = f"KotoBun-{version}-ffmpeg-sources.zip"
        print("Writing ZIP...", flush=True)
        archive = Path(work) / dest.name
        with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as zip_out:
            for path in sorted(target.rglob("*")):
                if path.is_file():
                    method = ZIP_STORED if path == sources else ZIP_DEFLATED
                    zip_out.write(path, path.relative_to(work), compress_type=method)
        with ZipFile(archive) as zip_in:
            entries = zip_in.infolist()
            print(f"Portable ZIP: {len(entries)} files, {sum(item.file_size for item in entries)} unpacked bytes")
            for component, prefix in (("OCR", "resources/app/tools/"), ("Locales", "locales/"),
                                      ("Electron EXE", "KotoBun.exe"), ("FFmpeg source", "licenses/ffmpeg-sources.zip")):
                size = sum(item.compress_size for item in entries if item.filename.startswith("KotoBun/" + prefix))
                print(f"{component}: {size / 2**20:.2f} MiB compressed")
            damaged = zip_in.testzip()
            if damaged:
                raise ValueError(f"ZIP CRC failure: {damaged}")
        digest = sha256(archive)
        checksum = Path(work) / f"{dest.name}.sha256"
        checksum.write_text(f"{digest}  {dest.name}\n", encoding="ascii")
        source_checksum = Path(work) / f"{source_name}.sha256"
        source_checksum.write_text(f"{sha256(sources)}  {source_name}\n", encoding="ascii")
        publish_file(sources, DIST / source_name)
        publish_file(source_checksum, DIST / source_checksum.name)
        publish_file(archive, dest)
        publish_file(checksum, DIST / checksum.name)
        print(f"{dest} ({dest.stat().st_size / 2**20:.1f} MiB)\nSHA-256: {digest}")


if __name__ == "__main__":
    main()
