// node tests/smoke-ocr-review.cjs <本地视频> <旧字幕缓存目录> <预期修复数>
// 使用原视频和临时档案验证缓存复核，第二次启动时不允许调用 OCR。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')

async function checkPlayer() {
  const { app, BrowserWindow, dialog } = require('electron')
  const video = process.env.OCR_VIDEO
  const first = process.env.OCR_PHASE === '1'
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [video] })
  await import('../out/main/index.js')
  async function until(check) {
    const deadline = Date.now() + 60000
    do {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 150))
    } while (Date.now() < deadline)
    throw new Error('等待超时 ' + check.toString())
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code)
  await until(() => js('!!document.querySelector("nav button")'))
  if (first) await js('document.querySelector(".home button.import").click()')
  else await js('Array.from(document.querySelectorAll("nav button")).find(b => b.textContent.trim() === "视频库").click()')
  await until(() => js('!!document.querySelector(".episode")'))
  await js('document.querySelector(".episode").click()')
  await until(() => js('!!document.querySelector("button[title=展开句子列表]")'))
  await js('document.querySelector("button[title=展开句子列表]").click()')
  const stateKey = JSON.stringify('subtrainer.episode.v1:' + video.toLowerCase())
  const expected = Number(process.env.OCR_COUNT)
  const fixes = await until(async () => {
    const lines = await js('Object.values(JSON.parse(localStorage.getItem(' + stateKey + '))?.ocrFixes || {})')
    return lines.length === expected && lines
  })
  await until(() => js(JSON.stringify(fixes) + '.every(line => document.querySelector(".list")?.textContent.includes(line))'))
  console.log(first ? '首次打开' : '重启恢复', fixes)
  win.close()
  app.quit()
}

if (process.versions.electron) {
  checkPlayer().catch(error => {
    console.error(error)
    require('electron').app.exit(1)
  })
} else {
  const video = path.resolve(process.argv[2])
  const cache = path.resolve(process.argv[3])
  const count = Number(process.argv[4])
  assert.ok(Number.isInteger(count) && count > 0)
  const { size, mtimeMs } = fs.statSync(video)
  const key = createHash('sha256').update(JSON.stringify([1, video, size, mtimeMs])).digest('hex')
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'subtrainer-ocr-review-'))
  try {
    const dir = path.join(profile, 'subtitles', key)
    fs.mkdirSync(dir, { recursive: true })
    const { files } = JSON.parse(fs.readFileSync(path.join(cache, 'result.json'), 'utf8'))
    const names = ['result.json', ...files]
    for (const name of names) {
      assert.equal(path.basename(name), name)
      assert.ok(name === 'result.json' || /\.(srt|layout\.json)$/i.test(name))
      fs.copyFileSync(path.join(cache, name), path.join(dir, name))
    }
    for (const phase of ['1', '2']) {
      const env = { ...process.env, SUBTRAINER_USER_DATA: profile, OCR_VIDEO: video, OCR_PHASE: phase, OCR_COUNT: String(count) }
      delete env.ELECTRON_RUN_AS_NODE
      if (phase === '2') env.SUBTRAINER_PYTHON = path.join(profile, 'disabled.exe')
      const run = spawnSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 95000, windowsHide: true })
      assert.equal(run.status, 0, String(run.error ?? run.status))
      for (const name of names) assert.deepEqual(fs.readFileSync(path.join(dir, name)), fs.readFileSync(path.join(cache, name)))
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
