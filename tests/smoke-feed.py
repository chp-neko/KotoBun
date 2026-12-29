"""Check the real, bundled HTTPS feed using an isolated Windows app copy. Never install or upload."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text("utf-8"))["version"]
ZIP = ROOT / "dist" / f"KotoBun-{VERSION}-win-x64.zip"
CONFIG = json.loads((ROOT / "build/update-config.json").read_text("utf-8"))
if not CONFIG["feed"]:
    raise SystemExit("Configure an HTTPS feed and rebuild before this online test")
with ZIP.open("rb") as f:
    assert hashlib.file_digest(f, "sha256").hexdigest() == Path(str(ZIP) + ".sha256").read_text().split()[0]

DRIVER = r"""
import { app, BrowserWindow, net } from 'electron'
import { setTimeout as pause } from 'node:timers/promises'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
const result = join(process.env.SUBTRAINER_USER_DATA, 'result.txt')
const feed = process.env.KOTOBUN_TEST_FEED
const calls = []
const actual = net.fetch.bind(net)
net.fetch = async (url, opts) => {
  if (String(url) !== feed || opts?.credentials !== 'omit' || opts?.redirect !== 'error') {
    throw Error('Unexpected request during startup')
  }
  const res = await actual(url, opts)
  calls.push(res.status)
  return res
}
async function run() {
  await import('./out/main/index.js')
  await app.whenReady()
  const win = BrowserWindow.getAllWindows()[0]
  const js = code => win.webContents.executeJavaScript(code)
  async function until(check) {
    for(let i=0;i<400;i++) {
      const value = await check()
      if (value) return value
      await pause(100)
    }
    throw Error('Timed out: ' + check.toString())
  }
  await until(() => win.webContents.getURL().startsWith('app://') && !win.webContents.isLoadingMainFrame())
  await until(() => js('document.querySelector("nav button[title=设置]") !== null'))
  await js(`(() => {
    const modal = document.querySelector('dialog.update-notice[open]')
    if (modal) Array.from(modal.querySelectorAll('button')).find(b => b.textContent.includes('继续使用旧版本')).click()
    document.querySelector('nav button[title=设置]').click()
  })()`)
  await until(() => js('!!document.querySelector(".update-panel")'))
  await js('document.querySelector(".update-panel").closest("details").open = true')
  const status = () => until(async () => {
    const err = await js('document.querySelector(".update-panel [role=alert]")?.textContent')
    if (err) throw Error(err)
    return js('document.querySelector(".update-panel [role=status], .update-panel .release strong")?.textContent')
  })
  const first = await status()
  if (calls.length !== 1 || !await js('document.querySelector(".update-panel input[type=checkbox]").checked')) {
    throw Error('Expected one automatic check on a fresh profile')
  }
  await js('Array.from(document.querySelectorAll(".update-panel button")).find(x=>x.textContent.trim()==="检查更新").click()')
  await until(() => calls.length === 2)
  const second = await status()
  if (!calls.every(x => x === 204 || x === 200)) throw Error('HTTP ' + calls)
  writeFileSync(result, JSON.stringify({feed, calls, first, second}))
}
run().then(()=>app.exit(0)).catch(err=>{writeFileSync(result,String(err.stack||err));app.exit(1)})
"""

with tempfile.TemporaryDirectory(prefix="kbfeed-") as tmp:
    base = Path(tmp)
    with ZipFile(ZIP) as z:
        z.extractall(base)
    root = base / "KotoBun"
    application = root / "resources/app"
    assert json.loads((application / "update-config.json").read_text("utf-8")) == CONFIG
    pkg = application / "package.json"
    data = json.loads(pkg.read_text("utf-8"))
    assert data["version"] == VERSION
    data["main"] = "check-feed.mjs"
    pkg.write_text(json.dumps(data), encoding="utf-8")
    (application / data["main"]).write_text(DRIVER, encoding="utf-8")
    profile = base / "profile"
    profile.mkdir()
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("SUBTRAINER_", "KOTOBUN_", "ELECTRON_", "NODE_"))}
    env.update(SUBTRAINER_USER_DATA=str(profile), KOTOBUN_TEST_FEED=CONFIG["feed"])
    run = subprocess.run([root / "KotoBun.exe"], cwd=root, env=env, timeout=100)
    print((profile / "result.txt").read_text("utf-8"))
    run.check_returncode()
