"""Launch the actual unpacked Windows artifact with a clean, isolated data directory."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import zipfile
from ctypes import wintypes

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
archive = root / 'dist' / f'KotoBun-{version}-win-x64.zip'
with archive.open('rb') as f:
    actual = hashlib.file_digest(f, 'sha256').hexdigest()
assert actual == Path(str(archive) + '.sha256').read_text().split()[0]
user = ctypes.windll.user32
enum = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def find_window(pid):
    windows = []
    @enum
    def visit(hwnd, _):
        current = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(current))
        if current.value == pid and user.IsWindowVisible(hwnd):
            title = ctypes.create_unicode_buffer(512)
            user.GetWindowTextW(hwnd, title, len(title))
            if 'KotoBun' in title.value:
                windows.append(hwnd)
        return True
    user.EnumWindows(visit, 0)
    return windows


with tempfile.TemporaryDirectory(prefix='KotoBun-test-') as tmp:
    target = Path(tmp)
    profile = target / 'profile'
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        for module, statement in (
            ("isarray/README.md", b"Copyright (c) 2013 Julian Gruber"),
            ("@sglkc/kuromoji/NOTICE.md", b"mecab-ipadic"),
            ("ts-fsrs/LICENSE", b"Permission is hereby granted"),
        ):
            assert statement in z.read("KotoBun/licenses/node_modules/" + module), module
        assert 'KotoBun/locales/fr.pak' not in names, 'Choose a non-bundled language for the fallback smoke test'
        assert not any(name.endswith('/onnxruntime/capi/onnxruntime.dll') for name in names)
        assert not any('/PIL/_avif' in name and name.endswith('.pyd') for name in names)
        for name in z.namelist():
            assert not name.lower().endswith((
                '.db', '.kotobun', 'sentence-ai.json', '.mp4', '.mkv', '.ppt', '.pptx', '.docx', '.pdf',
                '.mdx', '.mdd', '.pem', '.pfx', '.key', '.part',
            )), name
            assert '/.local/' not in name and '/imageio_ffmpeg/' not in name, name
        sources = f'KotoBun-{version}-ffmpeg-sources.zip'
        with z.open('KotoBun/licenses/ffmpeg-sources.zip') as embedded:
            digest = hashlib.file_digest(embedded, 'sha256').hexdigest()
        with (archive.parent / sources).open('rb') as separate:
            assert hashlib.file_digest(separate, 'sha256').hexdigest() == digest
        assert json.loads(z.read('KotoBun/versions.json'))['ffmpeg']['sourceSHA256'] == digest
        with zipfile.ZipFile(archive.parent / sources) as bundle:
            lock = json.loads(bundle.read('ffmpeg-sources.json'))
            assert lock == json.loads((root / 'build/ffmpeg-sources.json').read_text(encoding='utf-8'))
            assert sorted(bundle.namelist()) == sorted(['README.txt', 'ffmpeg-sources.json', *lock['files']])
            for entry, expected in lock['files'].items():
                with bundle.open(entry) as f:
                    assert hashlib.file_digest(f, 'sha256').hexdigest() == expected, entry
        z.extractall(target)
    app = target / 'KotoBun'
    subprocess.run(['node', root / 'scripts/windows-icon.mjs', 'check', app / 'KotoBun.exe'],
                   cwd=root, check=True, timeout=90)
    for entry in ['main/index.js', 'preload/index.cjs', 'renderer/index.html']:
        assert (app / 'resources/app/out' / entry).read_bytes() == (root / 'out' / entry).read_bytes()
    env = dict(os.environ)
    for key in list(env):
        if key.startswith(('ELECTRON_', 'SUBTRAINER_', 'PYTHON', 'NODE_')):
            del env[key]
    env['SUBTRAINER_USER_DATA'] = str(profile)
    system = Path(os.environ['SystemRoot'])
    env['PATH'] = os.pathsep.join(map(str, [system, system / 'System32']))
    for args in ([], ['--lang=fr']):
        # Start with an empty profile even for a locale without its own resource pack.
        if args:
            profile = target / 'fallback-profile'
            env['SUBTRAINER_USER_DATA'] = str(profile)
        process = subprocess.Popen([app / 'KotoBun.exe', *args], cwd=app, env=env)
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and process.poll() is None:
                windows = find_window(process.pid)
                if windows and all((profile / f).is_file() for f in ('learning.db', 'dictionaries.db')):
                    break
                time.sleep(.25)
            else:
                raise RuntimeError('No ready KotoBun window, exit=' + str(process.poll()))
            user.PostMessageW(windows[0], 0x0010, 0, 0)
            assert process.wait(timeout=15) == 0
            print('Isolated startup, databases, window and normal exit OK', args or 'default locale')
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
    print('ZIP hash and contents OK', actual)
