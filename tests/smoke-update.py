"""Run the updater in a temporary copy of a previous release, or simulate one.
Only the old test copy has a dialog driver. The signed ZIP and the new version are unmodified.
KOTOBUN_TEST_ONLINE=1 exercises startup discovery and HTTP downloads using local response streams.
The default exercises the offline file chooser. Both use a fresh profile and the real signed ZIP.
For incremental downloads set KOTOBUN_TEST_DELTA=1, KOTOBUN_TEST_ONLINE=1,
KOTOBUN_TEST_BASE_VERSION and KOTOBUN_TEST_PREVIOUS_ZIP (with its .sha256 file).
KOTOBUN_TEST_CORRUPT_DELTA=1 additionally verifies the explicit full download fallback.
"""
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = Path(os.environ.get("KOTOBUN_TEST_MANIFEST", ROOT / "dist/latest.json")).resolve()
RELEASE = json.loads(json.loads(MANIFEST.read_text(encoding="utf-8"))["payload"])
expect_delta = os.environ.get("KOTOBUN_TEST_DELTA") == "1"
online = os.environ.get("KOTOBUN_TEST_ONLINE") == "1"
corrupt_delta = os.environ.get("KOTOBUN_TEST_CORRUPT_DELTA") == "1"
if corrupt_delta and not expect_delta:
    raise SystemExit("The fallback test requires KOTOBUN_TEST_DELTA=1")
if expect_delta and not online:
    raise SystemExit("The delta download test requires KOTOBUN_TEST_ONLINE=1")
DELTA = None
if expect_delta:
    if not os.environ.get("KOTOBUN_TEST_PREVIOUS_ZIP"):
        raise SystemExit("Set KOTOBUN_TEST_PREVIOUS_ZIP to the matching installed base archive")
    base_version = os.environ.get("KOTOBUN_TEST_BASE_VERSION")
    DELTA = next((item for item in RELEASE.get("deltas", []) if item.get("from") == base_version), None)
    if not DELTA or DELTA.get("bytes", RELEASE["bytes"]) >= RELEASE["bytes"]:
        raise SystemExit("The manifest must provide a smaller delta for KOTOBUN_TEST_BASE_VERSION")
    DELTA_ARCHIVE = MANIFEST.with_name(DELTA["file"])
    with DELTA_ARCHIVE.open("rb") as source:
        assert DELTA_ARCHIVE.stat().st_size == DELTA["bytes"]
        assert hashlib.file_digest(source, "sha256").hexdigest() == DELTA["sha256"]
else:
    DELTA_ARCHIVE = None
ARCHIVE = MANIFEST.with_name(RELEASE["file"])
with ARCHIVE.open("rb") as source:
    assert hashlib.file_digest(source, "sha256").hexdigest() == RELEASE["sha256"]
previous = os.environ.get("KOTOBUN_TEST_PREVIOUS_ZIP")
baseline = Path(previous).resolve() if previous else ARCHIVE
if previous:
    with baseline.open("rb") as source:
        assert hashlib.file_digest(source, "sha256").hexdigest() == Path(str(baseline) + ".sha256").read_text().split()[0]

DRIVER = r"""
import { app, BrowserWindow, dialog, net } from 'electron'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as pause } from 'node:timers/promises'
const dir = process.env.SUBTRAINER_USER_DATA
const manifest = process.env.KOTOBUN_TEST_MANIFEST
const feed = process.env.KOTOBUN_TEST_FEED
const release = JSON.parse(JSON.parse(readFileSync(manifest, 'utf8')).payload)
const expectDelta = process.env.KOTOBUN_TEST_DELTA === '1'
const corruptDelta = process.env.KOTOBUN_TEST_CORRUPT_DELTA === '1'
const baseVersion = app.getVersion()
const delta = (release.deltas || []).find(item => item.from === baseVersion)
if (expectDelta && (!delta || delta.bytes >= release.bytes)) throw Error('Expected a smaller delta from ' + baseVersion)
const requests = []
let fallbackApproved = false
if (feed) {
  const asset = expectDelta ? delta : release
  const respond = async (input, options) => {
    const url = String(input)
    const allowed = [feed, new URL(asset.file, feed).href]
    if (fallbackApproved) allowed.push(new URL(release.file, feed).href)
    const expected = allowed[requests.length]
    requests.push(url)
    if (url !== expected || options.redirect !== 'error' || options.credentials !== 'omit') {
      throw Error('Unexpected update request: ' + url + ' expected ' + expected)
    }
    if (requests.length === 2 && corruptDelta) {
      // Alter only the in-memory HTTP response. The signed artifacts stay intact.
      return new Response(new Uint8Array([0]))
    }
    const path = url === feed ? manifest : join(dirname(manifest), fallbackApproved ? release.file : asset.file)
    const stream = createReadStream(path, { signal: options.signal })
    return new Response(Readable.toWeb(stream))
  }
  globalThis.fetch = respond
  net.fetch = respond
}
dialog.showOpenDialog = async () => {
  if (feed) throw Error('Online update opened a local file dialog')
  return { canceled: false, filePaths: [manifest] }
}
dialog.showMessageBox = async (_win, opts) => {
  if (!opts.buttons.includes('备份并重启')) throw Error(opts.message)
  return { response: 1 }
}
async function run() {
  await import('./out/main/index.js')
  await app.whenReady()
  const win = BrowserWindow.getAllWindows()[0]
  // Wait for the app document. The initial about:blank frame is replaced during navigation.
  for (let i = 0; i < 300; i++) {
    if (win.webContents.getURL().startsWith('app://') && !win.webContents.isLoadingMainFrame()) break
    if (i === 299) throw Error('The previous version did not finish loading its main page')
    await pause(100)
  }
  const js = code => win.webContents.executeJavaScript(code)
  const until = async code => {
    for (let i = 0; i < 900; i++) {
      if (await js(code)) return
      const err = await js('document.querySelector(".update-panel [role=alert]")?.textContent')
      if (err) throw Error(err)
      await pause(100)
    }
    throw Error('Time out: ' + code)
  }
  await until('!!document.querySelector("nav button[title=设置]")')
  if (feed) {
    await until('document.querySelector(".update-notice")?.textContent.includes(' + JSON.stringify(release.version) + ')')
    if (requests.length !== 1) throw Error('Startup must only request the release manifest')
    if (await js('!!document.querySelector("dialog.update-notice")')) {
      // Exercise the manual path after deferral. Older builds linked directly to settings.
      await until('!!document.querySelector("dialog.update-notice[open]")')
      await js('Array.from(document.querySelectorAll(".update-notice button")).find(b => b.textContent.includes("继续使用旧版本")).click()')
      await until('!document.querySelector("dialog.update-notice[open]")')
      await js('document.querySelector("nav button[title=设置]").click()')
    } else {
      await js('Array.from(document.querySelectorAll(".update-notice button")).find(b => b.textContent.includes("查看更新")).click()')
    }
  } else {
    await js('document.querySelector("nav button[title=设置]").click()')
  }
  await until('!!document.querySelector(".update-panel")')
  const item = {path:'D:/练习/01.mp4',start:2.5,end:6,cueStart:2.5,ja:'今日は晴れ',zh:'今天晴天',word:'晴れ',
    kind:'单词',reading:'はれ',surface:'晴れ',meaning:'晴天',learned:false}
  await js('window.api.learning.save("[]", ' + JSON.stringify(JSON.stringify([item])) + ')')
  await js('localStorage.setItem("subtrainer.episode.v1:d:/练习/01.mp4",JSON.stringify({position:7}))')
  await js('document.querySelector(".update-panel").closest("details").open=true')
  if (feed) {
    await until('document.querySelector(".update-panel button.primary")?.textContent.includes("下载更新")')
  } else {
    const local = 'Array.from(document.querySelectorAll(".update-panel button")).find(x=>x.textContent.includes("选择本地更新"))'
    await until(local + '?.disabled === false')
    await js(local + '.click()')
  }
  await until('!!document.querySelector(".update-panel button.primary")')
  if (expectDelta && !await js('document.querySelector(".update-panel").textContent.includes("增量更新")')) {
    throw Error('Missing incremental download notice')
  }
  await js('document.querySelector(".update-panel button.primary").click()')
  if (corruptDelta) {
    await until('!!document.querySelector(".update-panel .full-fallback")')
    await pause(500)
    if (requests.length !== 2 || !await js('!!document.querySelector(".update-panel [role=alert]")')) {
      throw Error('Corrupt patch must show an error and await consent before the full download')
    }
    fallbackApproved = true
    await js('document.querySelector(".update-panel .full-fallback").click()')
  }
  await until('document.querySelector(".update-panel button.primary")?.textContent.includes("重启更新")')
  if (feed && requests.length !== (corruptDelta ? 3 : 2)) throw Error('Unexpected requests: ' + requests)
  writeFileSync(join(dir, 'smoke-requests.json'), JSON.stringify(requests))
  // The UI disappears by design. The parent process checks commit, ready, backup and restart.
  const quitting = new Promise(resolve => app.once('before-quit', resolve))
  await js('document.querySelector(".update-panel button.primary").click()')
  await Promise.race([quitting, pause(90000).then(() => { throw Error('Update did not quit') })])
}
run().catch(e=>{writeFileSync(join(dir,'smoke-error.txt'),String(e.stack || e));app.exit(1)})
"""

user = ctypes.windll.user32
kernel = ctypes.windll.kernel32
kernel.OpenProcess.restype = wintypes.HANDLE
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def close_test_window(exe):
    matched = []

    @callback
    def visit(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not user.IsWindowVisible(hwnd):
            return True
        handle = kernel.OpenProcess(0x101000, False, pid.value)
        if handle:
            size, buf = wintypes.DWORD(32768), ctypes.create_unicode_buffer(32768)
            if kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) and Path(buf.value) == exe:
                matched.append(handle)
                user.PostMessageW(hwnd, 0x10, 0, 0)
            else:
                kernel.CloseHandle(handle)
        return True

    user.EnumWindows(visit, 0)
    for handle in matched:
        try:
            assert kernel.WaitForSingleObject(handle, 15000) == 0
        finally:
            kernel.CloseHandle(handle)
    return bool(matched)


with tempfile.TemporaryDirectory(prefix="kbtest-") as work:
    base = Path(work).resolve()
    checked_archives = {ARCHIVE, baseline}
    if DELTA_ARCHIVE:
        checked_archives.add(DELTA_ARCHIVE)
    for archive in checked_archives:
        with zipfile.ZipFile(archive) as z:
            assert not any(".local/" in name or name.endswith("update-signing.pem") for name in z.namelist())
    with zipfile.ZipFile(baseline) as z:
        z.extractall(base)
    app_root = base / "KotoBun"
    exe = app_root / "KotoBun.exe"
    app_dir = app_root / "resources/app"
    meta = app_dir / "package.json"
    package = json.loads(meta.read_text(encoding="utf-8"))
    if not previous and not expect_delta:
        package["version"] = "0.0.1"
    if previous and os.environ.get("KOTOBUN_TEST_BASE_VERSION"):
        assert package["version"] == os.environ["KOTOBUN_TEST_BASE_VERSION"]
    if os.environ.get("KOTOBUN_TEST_REHEARSAL") == "1":
        # Exercise the previous client's actual update code with the disposable
        # rehearsal publisher. Only the extracted test copy is changed.
        assert previous and online and not expect_delta
        config_path = app_dir / "update-config.json"
        config = json.loads(config_path.read_bytes())
        temporary = json.loads((ROOT / "build/update-config.json").read_bytes())
        assert not temporary["feed"] and config["publicKey"] != temporary["publicKey"]
        main = app_dir / "out/main/index.js"
        code = main.read_bytes()
        old_key = json.dumps(config["publicKey"]).encode()
        assert old_key in code, "Could not locate the previous test client's embedded public key"
        config["publicKey"] = temporary["publicKey"]
        main.write_bytes(code.replace(old_key, json.dumps(config["publicKey"]).encode()))
        config_path.write_text(json.dumps(config), encoding="utf-8")
    if expect_delta:
        expected_base = os.environ.get("KOTOBUN_TEST_BASE_VERSION")
        assert expected_base and package["version"] == expected_base, (
            "The test archive must be the signed exact delta base")
        assert any(item["from"] == package["version"] for item in RELEASE.get("deltas", [])), (
            "No delta is available for this exact base version")
    print("Testing upgrade", package["version"], "->", RELEASE["version"],
          "delta" if expect_delta else "full package",
          "mock HTTPS" if online else "offline", flush=True)
    package["main"] = "drive-test.mjs"
    meta.write_text(json.dumps(package), encoding="utf-8")
    (app_dir / "drive-test.mjs").write_text(DRIVER, encoding="utf-8")
    profile = base / "profile"
    profile.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("SUBTRAINER_", "ELECTRON_", "NODE_", "KOTOBUN_"))}
    env.update(SUBTRAINER_USER_DATA=str(profile), KOTOBUN_TEST_MANIFEST=str(MANIFEST),
               KOTOBUN_TEST_DELTA="1" if expect_delta else "0",
               KOTOBUN_TEST_CORRUPT_DELTA="1" if corrupt_delta else "0")
    settings = {"feed": "", "automatic": online}
    if online:
        # Seed only the isolated test profile, including for older builds shipped without a default URL.
        feed = json.loads((ROOT / "build/update-config.json").read_text(encoding="utf-8"))["feed"]
        settings["feed"] = env["KOTOBUN_TEST_FEED"] = feed or "https://updates.example.org/windows/latest.json"
    (profile / "updates.json").write_text(json.dumps(settings), encoding="utf-8")
    process = subprocess.Popen([exe], env=env, cwd=app_root)
    try:
        status = process.wait(timeout=240)
        error = profile / "smoke-error.txt"
        if error.exists():
            raise RuntimeError(error.read_text(encoding="utf-8"))
        assert status == 0, status
        print("Requests:", json.loads((profile / "smoke-requests.json").read_text(encoding="utf-8")), flush=True)
        stage, = base.glob(".kotobun-update-*")
        for _ in range(450):
            if (stage / "result").is_file():
                break
            time.sleep(.2)
        print("Stages", [f.name for f in stage.iterdir()])
        assert (stage / "result").read_text() == "updated"
        assert (stage / "ready").exists()
        assert (stage / "previous/resources/app/drive-test.mjs").exists()
        assert json.loads(meta.read_text(encoding="utf-8"))["version"] == RELEASE["version"]
        assert not (app_dir / "drive-test.mjs").exists()
        if expect_delta:
            with zipfile.ZipFile(ARCHIVE) as target:
                for name in target.namelist():
                    if name.startswith("KotoBun/resources/app/out/") and not name.endswith("/"):
                        assert (base / name).read_bytes() == target.read(name), name
        backup, = (profile / "learning-backups").glob("update-*.kotobun")
        data = json.loads(backup.read_text(encoding="utf-8"))["payload"]
        assert json.loads(data["clips"])[0]["meaning"] == "晴天"
        assert json.loads(data["browser"]["storage"]["subtrainer.episode.v1:d:/练习/01.mp4"])["position"] == 7
        with sqlite3.connect(profile / "learning.db") as db:
            assert db.execute("SELECT meaning FROM study_clip").fetchall() == [("晴天",)]
        db.close()
        assert close_test_window(exe)
        print("OK: signed package, automatic backup, independent restart, new renderer ready, retained SQLite clip")
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=15)
        close_test_window(exe)
        time.sleep(.5)
