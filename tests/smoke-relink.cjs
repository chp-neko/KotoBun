// npm.cmd run build 后运行 node tests/smoke-relink.cjs。三个进程共用独立测试档案。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const episode = path.join('第一季', '第 01 集.mp4')
const original = '原剧集'
const moved = '迁移后'
const position = 2.25

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const profile = process.env.SUBTRAINER_USER_DATA
  const root = path.dirname(profile)
  assert.equal(path.basename(profile), 'profile')
  assert.match(path.basename(root), /^kotobun-relink-/)
  const phase = process.env.KOTOBUN_RELINK
  const first = phase === 'prepare'
  const single = phase === 'single' || phase === 'reopen'
  const folder = path.join(root, first ? original : moved)
  const video = single ? path.join(root, '单集', '改名后.mp4') : path.join(folder, episode)
  let selections = 0
  dialog.showOpenDialog = async (...args) => {
    assert.ok(args.at(-1).properties.includes(single ? 'openFile' : 'openDirectory'))
    selections++
    return { canceled: false, filePaths: [single ? video : folder] }
  }
  await import('../out/main/index.js')
  async function until(check, description) {
    for (let n = 0; n < 400; n++) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    const active = BrowserWindow.getAllWindows()[0]
    const error = await active?.webContents.executeJavaScript('document.querySelector("[role=alert]")?.innerText')
    throw Error(phase + ' 阶段未出现' + description + (error ? '，' + error : ''))
  }
  await until(() => BrowserWindow.getAllWindows()[0], '主窗口')
  const win = BrowserWindow.getAllWindows()[0]
  const js = code => win.webContents.executeJavaScript(code)
  const wait = (code, label) => until(() => js(code), label)
  async function click(selector) {
    const target = 'document.querySelector(' + JSON.stringify(selector) + ')'
    await wait(target + '?.offsetWidth && !' + target + '.disabled', selector)
    await js(target + '.click()')
  }
  async function button(label) {
    const target = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' + JSON.stringify(label) + ')'
    await wait('!!' + target, label)
    await js(target + '.click()')
  }
  async function checkProgress() {
    await wait('document.querySelector(".episode .progress")?.textContent.startsWith("00:02 / ")', '原有播放进度')
    await wait('document.querySelector(".episode img")?.naturalWidth', '原有缩略图')
    const activity = await js('JSON.parse(localStorage.getItem("subtrainer.activity.v1")).recents.map(v => v.path)')
    assert.deepEqual(activity, [video])
    const state = await js('JSON.parse(localStorage.getItem(' + JSON.stringify('subtrainer.episode.v1:' + video.toLowerCase()) + '))')
    assert.ok(Math.abs(state.position - position) < 0.1)
    assert.equal(state.offset, 0.5)
    assert.equal(state.subtitleChoice, 'load')
  }
  await button('视频库')
  if (first) await button('添加文件夹')
  if (phase === 'move') {
    await click('.relink-folder')
    assert.deepEqual((await js('window.api.library.list()')).folders, [path.join(root, original)])
    await click('.relink-confirm')
  }
  if (phase === 'single') {
    await click('.relink-file')
    await click('.relink-preview .action:not(.primary)')
    assert.equal((await js('window.api.library.list()')).videos.length, 0)
    assert.equal(await js('JSON.parse(localStorage.getItem("subtrainer.activity.v1")).recents[0].path'), path.join(folder, episode))
    await click('.relink-file')
    await click('.relink-confirm')
  }
  await wait('document.querySelector(".episode")?.offsetWidth', '视频卡片')
  assert.equal(selections, phase === 'single' ? 2 : first || phase === 'move' ? 1 : 0)
  const listing = await js('window.api.library.list()')
  assert.deepEqual(listing.folders, [folder])
  assert.deepEqual(listing.unavailable, [])
  assert.deepEqual(listing.videos.map(row => row.path), [video])
  if (!first) {
    await wait('JSON.parse(localStorage.getItem("subtrainer.activity.v1"))?.recents[0]?.path === ' + JSON.stringify(video), '保存后的新路径')
    await checkProgress()
  }
  await click('.episode')
  await wait('document.querySelector("video")?.readyState >= 2', '视频画面')
  await click('.player-bar .panel-toggle')
  await button('加载字幕')
  if (first) {
    await button('加载查词字幕')
    await wait('document.querySelector(".subtitle-status")?.textContent.includes("内封字幕已加载")', '内封字幕')
    await button('+0.5')
    await js('document.querySelector("video").currentTime = ' + position)
  } else {
    await wait('document.querySelector(".subtitle-status")?.textContent.includes("缓存")', '恢复的字幕缓存')
    assert.equal(await js('document.querySelector(".offset b").textContent'), '+0.5s')
  }
  await wait('document.querySelector(".subtitle-source")?.textContent.includes("内封字幕")', '字幕来源')
  await button('剧集')
  if (first) {
    await click('.save-folder-layout')
    await click('input.auto-next')
  } else {
    assert.equal(await js('document.querySelector("input.auto-next").checked'), !single, '整季移动应保留连播，单集移出后按新文件夹设置')
    if (!single) assert.match(await js('document.querySelector(".series-options").textContent'), /跟随文件夹/)
  }
  await wait('!document.querySelector("video").seeking && Math.abs(document.querySelector("video").currentTime - ' + position + ') < 0.1', '续播位置')
  await click('.capsule .close')
  await wait('(() => {const line = document.querySelector(".overlay .ja")?.cloneNode(true);' +
    'line?.querySelectorAll("rt").forEach(rt => rt.remove()); return line?.textContent.includes("今日はいい天気")})()', '原句字幕')
  if (first) {
    await click('.overlay .ja .tok.clickable')
    await button('加入生词库')
    await wait('document.querySelector(".collect button.primary:disabled") !== null', '已收藏的原句')
    await click('.popup .close')
  } else {
    await button('生词库')
    await wait('document.querySelector(".collection .dialogue")?.textContent.includes("天気")', '迁移后的生词例句')
    const linked = await js('document.querySelector(".video-filter select").value')
    assert.equal(linked.replaceAll('\\', '/').toLowerCase(), video.replaceAll('\\', '/').toLowerCase())
    await click('.collection .clip-play')
    await wait('document.querySelector(".clip-play").getAttribute("aria-label").startsWith("停止原声")', '原声播放')
    await wait('document.querySelector(".clip-play").getAttribute("aria-label").startsWith("播放原声")', '原声播放完毕')
    assert.equal(await js('document.querySelector(".collection [role=alert]")?.textContent'), undefined)
  }
  await button('首页')
  await wait('document.querySelector(".hero img")?.naturalWidth && document.querySelector(".hero progress")?.value > 2', '首页继续观看')
  if (first) {
    await wait('JSON.parse(localStorage.getItem("subtrainer.activity.v1"))?.recents[0]?.position > 2', '进度落盘')
    await button('视频库')
    await checkProgress()
  }
  console.log('通过', phase, '阶段')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-relink-'))
  try {
    const profile = path.join(root, 'profile')
    const video = path.join(root, original, episode)
    const copy = path.join(root, moved, episode)
    fs.mkdirSync(profile)
    fs.mkdirSync(path.dirname(video), { recursive: true })
    const python = process.env.SUBTRAINER_PYTHON || path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    const ffmpeg = execFileSync(python, ['-B', '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'], { encoding: 'utf8' }).trim()
    execFileSync(ffmpeg, ['-loglevel', 'error', '-i', path.join(__dirname, '../samples/sample-video.mp4'),
      '-i', path.join(__dirname, '../samples/sample-ja.srt'), '-map', '0:v', '-map', '0:a?', '-map', '1:s',
      '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=jpn', video])
    const expected = fs.readFileSync(video)
    const singleFile = path.join(root, '单集', '改名后.mp4')
    for (const phase of ['prepare', 'move', 'restart', 'single', 'reopen']) {
      if (phase === 'move') {
        fs.mkdirSync(path.dirname(copy), { recursive: true })
        fs.copyFileSync(video, copy)
        const stamp = new Date(fs.statSync(video).mtimeMs - 120000)
        fs.utimesSync(copy, stamp, stamp)
        assert.notEqual(fs.statSync(copy).mtimeMs, fs.statSync(video).mtimeMs)
        fs.renameSync(path.join(root, original), path.join(root, '留存源文件'))
        assert.equal(fs.existsSync(video), false)
      }
      if (phase === 'single') {
        fs.mkdirSync(path.dirname(singleFile))
        fs.renameSync(copy, singleFile)
      }
      const env = { ...process.env, SUBTRAINER_USER_DATA: profile, KOTOBUN_RELINK: phase, SUBTRAINER_PYTHON: python }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      console.log('开始', phase)
      const run = require('node:child_process').spawnSync(require('electron'), [__filename], { env, encoding:'utf8', windowsHide: true, timeout: 110000 })
      console.log(phase, run.status, run.stdout, run.stderr)
      assert.equal(run.status, 0, phase + ' ' + (run.error ?? run.signal ?? run.status))
      assert.ok(fs.readFileSync(phase === 'prepare' ? video : fs.existsSync(copy) ? copy : singleFile).equals(expected), '源视频被改写')
    }
    console.log('通过文件夹重新关联、原声收藏、进度、缓存和重启恢复')
  } catch (error) {
    console.error(error.stack)
    process.exitCode = 1
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-relink-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
