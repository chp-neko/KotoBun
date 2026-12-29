// npm.cmd run build 后运行 node tests/smoke-series.cjs。只用项目样片与临时档案。
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const profile = process.env.SUBTRAINER_USER_DATA
  const root = path.dirname(profile)
  assert.equal(path.basename(profile), 'profile')
  assert.match(path.basename(root), /^kotobun-series-/)
  const folder = path.join(root, '第一季')
  const first = process.env.KOTOBUN_SERIES_PHASE === 'start'
  dialog.showOpenDialog = async (...args) => {
    assert.ok(first && args.at(-1).properties.includes('openDirectory'))
    return { canceled: false, filePaths: [folder] }
  }
  await import('../out/main/index.js')
  let win
  const js = code => win.webContents.executeJavaScript(code, true)
  async function until(check, description) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const result = await check()
      if (result) return result
      await delay(60)
    }
    const state = win && await js('document.body.innerText.slice(0, 700)')
    throw Error('等待超时 ' + description + '\n' + (state || ''))
  }
  win = await until(() => BrowserWindow.getAllWindows()[0], '主窗口')
  const wait = code => until(() => js(code), code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const video = el('.stage video')
  const title = el('.library-open') + '?.title'
  async function click(selector) {
    const target = el(selector)
    await wait(target + '?.offsetWidth && !' + target + '.disabled')
    await js(target + '.click()')
  }
  async function button(label) {
    const target = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' + JSON.stringify(label) + ')'
    await wait('!!' + target)
    await js(target + '.click()')
  }
  async function tab(label) {
    if (!await js('!!document.querySelector(".capsule")?.offsetWidth')) {
      await js('document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab", bubbles:true, cancelable:true}))')
    }
    await button(label)
  }
  async function ready(name) {
    await wait(title + ' === ' + JSON.stringify(name) + ' && ' + video + '?.readyState >= 2 && ' + video + '.currentSrc === ' + video + '.src')
  }
  async function select(name) {
    if (await js('!!document.querySelector(".capsule")?.offsetWidth')) await click('.capsule .close')
    await click('.library-open')
    const selector = '.picker-video[title="' + name + '"]'
    await wait('!!' + el(selector))
    await js('document.querySelectorAll(".player-library details.folder").forEach(group => group.open = true)')
    await click(selector)
    await ready(name)
    await wait('!document.querySelector(".player-library")')
  }
  const slider = el('.panel .slider input')
  async function layout(value) {
    await tab('遮挡原字幕')
    await wait('!!' + slider)
    if (value !== undefined) {
      await js(slider + '.value = ' + value + ';' + slider + '.dispatchEvent(new Event("input", { bubbles:true }))')
    }
    return js(slider + '.valueAsNumber')
  }
  async function finish() {
    if (await js('!!document.querySelector(".capsule")?.offsetWidth')) await click('.capsule .close')
    await js('(() => { const v = ' + video + '; v.muted = true; v.currentTime = v.duration - 0.45; return v.play() })()')
    await wait(video + '.ended')
  }
  async function next(name) {
    await ready(name)
    await wait('!' + video + '.paused && ' + video + '.currentTime > 0')
    await js(video + '.pause()')
    await tab('加载字幕')
    await wait('document.querySelector(".subtitle-actions")?.innerText.includes("加载查词字幕")')
    assert.equal(await js('!!document.querySelector(".subtitle-actions progress,.subtitle-source")'), false)
    assert.equal(fs.existsSync(path.join(profile, 'subtitle-queue.json')) &&
      JSON.parse(fs.readFileSync(path.join(profile, 'subtitle-queue.json'), 'utf8')).tasks.length > 0, false)
  }

  await button('视频库')
  if (first) await button('添加文件夹')
  await wait('document.querySelectorAll(".episode").length === 4')
  if (first) {
    await click('.episode[title="01.mp4"]')
    await ready('01.mp4')
    assert.equal(await layout(0.64), 0.64)
    await tab('剧集')
    await click('.save-folder-layout')
    if (!await js(el('input.auto-next') + '.checked')) await click('input.auto-next')
    await finish()
    await wait('!!document.querySelector(".next-episode .cancel-next")?.offsetWidth')
    const start = Date.now()
    await next('02.mp4')
    assert.ok(Date.now() - start >= 3500, '自动切集未留出倒计时')
    assert.equal(await layout(), 0.64)
    assert.equal(await layout(0.72), 0.72)
    await finish()
    await wait('!!document.querySelector(".next-episode")?.offsetWidth')
    await button('首页')
    await delay(5300)
    assert.equal(await js(title), '02.mp4', '切到首页后不应继续连播')
    assert.ok(await js(video + '.paused && !document.querySelector(".next-episode")'))
    await click('nav .study-link')
    await finish()
    await click('.next-episode .cancel-next')
    await delay(5500)
    assert.equal(await js(title), '02.mp4')
    assert.ok(await js(video + '.paused && !document.querySelector(".next-episode")?.offsetWidth'))
    await finish()
    await click('.next-episode .play-next')
    await next('10.mp4')
    assert.equal(await layout(), 0.64)
    await finish()
    await delay(5500)
    assert.equal(await js(title), '10.mp4')
    assert.ok(await js(video + '.ended && !document.querySelector(".next-episode")?.offsetWidth'))
    await select('03.mp4')
    assert.notEqual(await layout(), 0.64, '子文件夹不应继承父级布局')
    await tab('剧集')
    assert.equal(await js(el('input.auto-next') + '.checked'), false)
    console.log('通过倒计时自动连播、取消、立即播放、末集停止、子目录隔离和字幕加载选择')
  } else {
    await click('.episode[title="02.mp4"]')
    await ready('02.mp4')
    assert.equal(await layout(), 0.72)
    await tab('剧集')
    assert.ok(await js(el('input.auto-next') + '.checked'), '重启后丢失连播选择')
    await click('.use-folder-layout')
    assert.equal(await layout(), 0.64)
    await select('01.mp4')
    assert.equal(await layout(0.68), 0.68)
    await tab('剧集')
    await click('.save-folder-layout')
    await select('02.mp4')
    assert.equal(await layout(), 0.68, '恢复跟随后应使用更新过的文件夹布局')
    console.log('通过重启恢复、保留单集自定义、恢复跟随和更新文件夹布局')
  }
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-series-'))
  try {
    const profile = path.join(root, 'profile')
    const folder = path.join(root, '第一季')
    fs.mkdirSync(profile)
    fs.mkdirSync(path.join(folder, '花絮'), { recursive: true })
    for (const name of ['01.mp4', '02.mp4', '10.mp4', path.join('花絮', '03.mp4')]) {
      fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), path.join(folder, name))
    }
    for (const phase of ['start', 'restart']) {
      const env = { ...process.env, SUBTRAINER_USER_DATA: profile, KOTOBUN_SERIES_PHASE: phase }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      const run = spawnSync(require('electron'), [__filename], { env, windowsHide: true, timeout: 90000, encoding: 'utf8' })
      if (run.stdout) console.log(run.stdout.trim())
      if (run.stderr) console.error(run.stderr.trim())
      assert.equal(run.status, 0, phase + ' ' + String(run.error ?? run.signal ?? run.status))
    }
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-series-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
