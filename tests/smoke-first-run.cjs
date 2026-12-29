// After npm run build, run node tests/smoke-first-run.cjs in a Windows desktop session.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  const videos = ['暂停.mp4', '继续.mp4', '等待.mp4'].map(name => path.join(root, '视频', name))
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: videos })
  await import('../out/main/index.js')
  async function until(check) {
    for (let i = 0; i < 450; i++) {
      const value = await check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    throw Error('Timeout ' + check.toString())
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const click = selector => js(el(selector) + '.click()')
  await until(() => js('!!document.querySelector(".home")'))
  if (process.env.KOTOBUN_RUN === 'first') {
    await until(() => js('!!document.querySelector(".first-lookup .starter-install")'))
    assert.deepEqual(await js('window.api.dictionary.list()'), [])
    await click('.first-lookup .mask')
    assert.match(await js(el('.first-lookup .mask') + '.textContent'), /电影/)
    await click('.first-lookup .starter-install')
    await until(() => js('document.querySelectorAll(".first-lookup .token").length === 5'))
    await click('.first-lookup .token:nth-of-type(4)')
    await until(() => js('document.querySelector(".first-lookup .result").textContent.includes("見る")'))
    assert.match(await js(el('.first-lookup .result') + '.textContent'), /看/)
    assert.ok(await js('document.querySelector(".content").scrollWidth <= innerWidth'))
    if (process.env.KOTOBUN_GUIDE_IMAGE) {
      await new Promise(resolve => setTimeout(resolve, 350))
      fs.writeFileSync(process.env.KOTOBUN_GUIDE_IMAGE, (await win.webContents.capturePage()).resize({ width: 940 }).toPNG())
    }
    await click('.first-lookup header button')
    assert.equal(await js('!!document.querySelector(".first-lookup")'), false)
    assert.equal(await js('window.api.library.add("files")'), true)
    const handles = await js('Promise.all(' + JSON.stringify(videos) + '.map(p => window.api.video.register(p)))')
    for (const { url } of handles) {
      await js('void window.api.video.prepare(' + JSON.stringify(url) + ').catch(() => {})')
    }
    await js('window.api.video.controlSubtitles(' + JSON.stringify(handles[0].url) + ', "pause")')
    const tasks = JSON.parse(fs.readFileSync(path.join(root, 'subtitle-queue.json'), 'utf8')).tasks
    assert.deepEqual(tasks.map(t => t.paused), [true, false, false])
  } else {
    assert.equal(await js('!!document.querySelector(".first-lookup")'), false)
    assert.equal((await js('window.api.dictionary.list()')).length, 1)
    await until(() => js('document.querySelectorAll(".task").length === 3'))
    assert.equal(await js(el('.task[data-state="paused"] strong') + '.title'), '暂停.mp4')
    await until(() => js('document.querySelectorAll(".task:is([data-state=done],[data-state=empty],[data-state=failed])").length === 2'))
    const completed = await js('Array.from(document.querySelectorAll(".task:not([data-state=paused])"), row => [row.dataset.state, row.querySelector(".task-status").textContent])')
    assert.deepEqual(completed.map(([state]) => state), ['done', 'done'], JSON.stringify(completed))
    assert.ok(completed.every(([, message]) => message.includes("内封字幕")))
    await click('.task[data-state=paused] .task-delete')
    await until(() => js('document.querySelectorAll(".task").length === 2'))
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'subtitle-queue.json'), 'utf8')).tasks, [])
    await click('.recent .empty button')
    await until(() => js('!!document.querySelector(".first-lookup .token")'))
    await click('.first-lookup .next')
    await until(() => js('document.querySelectorAll(".episode").length === 3'))
  }
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-onboarding-'))
  try {
    fs.mkdirSync(path.join(root, '视频'))
    // 让两个应当就绪的任务带有确定的文本轨，避免把空白画面识别成字幕才算通过。
    const child = require('node:child_process')
    const python = path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    const ffmpeg = child.execFileSync(python, ['-B', '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim()
    const sample = path.join(__dirname, '../samples/sample-video.mp4')
    fs.copyFileSync(sample, path.join(root, '视频', '暂停.mp4'))
    const embedded = path.join(root, '视频', '继续.mp4')
    child.execFileSync(ffmpeg, ['-loglevel', 'error', '-i', sample, '-i', path.join(__dirname, '../samples/sample-ja.srt'),
      '-map', '0:v', '-map', '1:s', '-c:v', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=jpn', embedded])
    fs.copyFileSync(embedded, path.join(root, '视频', '等待.mp4'))
    for (const phase of ['first', 'restart']) {
      const env = { ...process.env, SUBTRAINER_USER_DATA: root, KOTOBUN_RUN: phase }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      delete env.SUBTRAINER_PYTHON
      const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
        env, stdio: 'inherit', windowsHide: true, timeout: 100000,
      })
      assert.equal(result.status, 0, String(result.error ?? phase))
    }
    console.log('通过首次离线查词、跳过引导、重启自动继续、保持暂停、删除及视频库跳转')
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}
