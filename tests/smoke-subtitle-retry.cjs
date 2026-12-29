// npm.cmd run build 后执行 node tests/smoke-subtitle-retry.cjs。两次识别都运行本地 OCR。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const sample = '空画面.mp4'

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-subtitle-retry-/)
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, sample)] })
  await import('../out/main/index.js')

  async function until(check, description, timeout = 12000) {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    throw Error('等待超时，未出现' + description)
  }

  const win = await until(() => BrowserWindow.getAllWindows()[0], '主窗口')
  const js = code => win.webContents.executeJavaScript(code)
  const element = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const visible = selector => until(() => js(element(selector) + '?.offsetWidth'), selector)
  async function click(selector) {
    await visible(selector)
    await js(element(selector) + '.click()')
  }
  async function button(text) {
    const target = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' + JSON.stringify(text) + ')'
    await until(() => js('!!' + target), text)
    await js(target + '.click()')
  }
  async function reviewEmpty() {
    await button('首页')
    const state = await until(() => js('document.querySelector(".task:is([data-state=empty],[data-state=done],[data-state=failed])")?.dataset.state'),
      '字幕任务结果', 90000)
    assert.equal(state, 'empty', await js('document.querySelector(".task").innerText'))
    assert.doesNotMatch(await js('document.querySelector(".jobs").innerText'), /字幕就绪|已完成/)
    await click('.task[data-state=empty] .task-review')
    await visible('.subtitle-actions')
    assert.equal(await js('document.querySelector(".library-open").title'), sample)
  }

  await click('.home button.import')
  await click('.episode')
  await until(() => js('document.querySelector("video")?.readyState >= 2'), '视频首帧')
  await click('.player-bar .panel-toggle')
  await button('加载字幕')
  await button('加载查词字幕')
  await reviewEmpty()

  await button('调整识别区域')
  await visible('.mask.adjusting')
  assert.equal(await js('document.querySelector(".capsule [aria-selected=true]").textContent.trim()'), '遮挡原字幕')
  for (const [line, y] of [['中文行 上边', 0.62], ['日文行 上边', 0.76]]) {
    await js('(() => { const slider = Array.from(document.querySelectorAll(".panel .slider")).find(el => el.textContent.includes(' +
      JSON.stringify(line) + ')).querySelector("input"); slider.value = ' + y +
      '; slider.dispatchEvent(new Event("input", { bubbles: true })) })()')
  }
  await button('按当前区域识别')
  await reviewEmpty()

  // 核对 Python 实际写出的区域，排除直接复用了首次空结果的情况。
  const cache = path.join(root, 'subtitles')
  const folders = fs.readdirSync(cache, { withFileTypes: true }).filter(item => item.isDirectory())
  assert.equal(folders.length, 1)
  const layout = JSON.parse(fs.readFileSync(path.join(cache, folders[0].name, '空画面.layout.json'), 'utf8'))
  assert.equal(layout.zh.region[1], 0.62)
  assert.equal(layout.ja.region[1], 0.76)

  const text = '1\n00:00:00,000 --> 00:00:02,000\nこんにちは。\n'
  await js('(() => { const input = document.querySelector(".panel input[type=file][accept*=srt]");' +
    'const data = new DataTransfer(); data.items.add(new File([' + JSON.stringify(text) + '], "补录.ja.srt"));' +
    'input.files = data.files; input.dispatchEvent(new Event("change", { bubbles: true })) })()')
  await visible('.player-bar .cue-controls')
  await until(() => js('document.querySelector(".subtitle-actions")?.innerText.includes("手动")'), '手动导入来源')
  await button('首页')
  await until(() => js('!!document.querySelector(".task[data-state=done]")'), '字幕任务就绪')
  assert.equal(await js('document.querySelectorAll(".task").length'), 1)
  assert.match(await js('document.querySelector(".task").textContent'), /手动/)
  assert.equal(await js('!!document.querySelector(".task-review")'), false)
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-subtitle-retry-'))
  try {
    const python = process.env.SUBTRAINER_PYTHON || path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    const ffmpeg = execFileSync(python, ['-B', '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim()
    execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=12:d=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(root, sample)])
    const env = { ...process.env, SUBTRAINER_USER_DATA: root, SUBTRAINER_PYTHON: python }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 240000 })
    console.log('通过空字幕提示、首页返回、区域重试、手动导入及任务状态恢复')
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-subtitle-retry-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
