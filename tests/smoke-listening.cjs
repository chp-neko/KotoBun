// 构建后运行 node tests/smoke-listening.cjs，使用隔离档案、临时样片和同名字幕。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-listening-/)
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, '精听.mp4')] })
  await import('../out/main/index.js')

  async function until(check, label) {
    const end = Date.now() + 20000
    while (Date.now() < end) {
      const result = await check()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    throw Error('等待超时，未出现' + label)
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0], '应用窗口')
  const js = code => win.webContents.executeJavaScript(code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const wait = (code, label) => until(() => js(code), label)
  async function click(selector) {
    await wait(el(selector) + '?.offsetWidth && !' + el(selector) + '.disabled', selector)
    await js(el(selector) + '.click()')
  }
  async function button(label) {
    const target = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' +
      JSON.stringify(label) + ')'
    await wait('!!' + target, label)
    await js(target + '.click()')
  }
  async function setOption(selector, initial, value) {
    await wait('!!' + el(selector), selector)
    assert.equal(await js(el(selector) + '.value'), String(initial))
    await js('(() => { const select = ' + el(selector) + '; select.value = ' + value +
      '; select.dispatchEvent(new Event("change", { bubbles: true })) })()')
    assert.equal(await js(el(selector) + '.value'), String(value))
  }

  await click('.home button.import')
  await click('.episode[title="精听.mp4"]')
  await wait('document.querySelector("video")?.readyState >= 2', '首帧')
  await click('.player-bar .panel-toggle')
  await button('加载字幕')
  await button('加载查词字幕')
  await wait('document.querySelector(".subtitle-source")?.textContent.includes("外挂字幕")', '外挂字幕')
  await setOption('select.practice-count', 3, 2)
  await setOption('select.practice-gap', 2, 1)
  await click('.capsule .close')
  await click('.side-open')
  await wait('document.querySelectorAll(".side .item .practice-cue").length === 3', '三句精听入口')

  // 记录真实视频事件和媒体时间，确保重复的是指定台词，停顿按现实时间计算。
  await js('(() => { const video = document.querySelector("video"); window.listeningEvents = [];' +
    'for (const type of ["play", "pause"]) video.addEventListener(type, () => {' +
    'window.listeningEvents.push({type, time:video.currentTime, at:performance.now()})' +
    '}) })()')
  const active = '!!document.querySelector(".practice-toggle[aria-pressed=true]")'
  const gap = '!!document.querySelector(".practice-status[data-phase=gap]")'
  const paused = 'document.querySelector("video").paused'
  const clock = 'document.querySelector("video").currentTime'
  await click('.side .item[data-idx="1"] .practice-cue')
  await wait(active, '从列表启动精听')
  await wait(gap + ' && ' + paused, '第一遍结束的跟读间隔')
  await wait('!(' + active + ') && ' + paused + ' && window.listeningEvents.length >= 4', '精听结束并暂停')
  const events = await js('window.listeningEvents')
  assert.deepEqual(events.map(e => e.type), ['play', 'pause', 'play', 'pause'])
  for (const event of events) {
    const target = event.type === 'play' ? 1 : 2
    assert.ok(Math.abs(event.time - target) < 0.18, '偏离目标句时间 ' + JSON.stringify(events))
  }
  const gapMs = events[2].at - events[1].at
  assert.ok(gapMs >= 850 && gapMs < 1800, '跟读间隔应约为 1 秒，实际为 ' + gapMs + ' 毫秒')
  console.log('通过默认设置、指定台词、重复两遍、跟读间隔和最后暂停')

  // 通过播放栏精听第一句。在跟读倒计时内跳转，等待原计时器过期后核对媒体位置。
  const seek = seconds => js('(() => { const input = document.querySelector(".player-bar input.seek");' +
    'input.value = ' + seconds + '; input.dispatchEvent(new Event("input", { bubbles:true })) })()')
  await seek(0.3)
  await wait('Math.abs(' + clock + ' - 0.3) < 0.05 && !document.querySelector("video").seeking', '定位第一句')
  await click('.player-bar .practice-toggle')
  await wait(active + ' && ' + gap + ' && ' + paused, '播放栏启动后的跟读间隔')
  await seek(2.5)
  await wait('!(' + active + ') && Math.abs(' + clock + ' - 2.5) < 0.05', '拖动后退出精听')
  await new Promise(resolve => setTimeout(resolve, 1400))
  assert.equal(await js(paused), true)
  assert.ok(Math.abs(await js(clock) - 2.5) < 0.05)
  assert.equal(await js('window.listeningEvents.filter(e => e.type === "play").length'), 3)
  console.log('通过播放栏精听和跟读时拖动进度取消自动重播')
  await seek(1.2)
  const key = k => js('document.body.dispatchEvent(new KeyboardEvent("keydown", { key:' +
    JSON.stringify(k) + ', bubbles:true, cancelable:true }))')
  await key('l')
  await wait(gap, '快捷键启动后的跟读间隔')
  await click('.overlay .ja .tok.clickable')
  await wait('!!document.querySelector(".popup .word") && !(' + active + ')', '查词退出精听')
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.equal(await js(paused), true)
  assert.ok(await js('!!document.querySelector(".popup .word")'))
  await click('.popup .close')
  await click('.player-bar .panel-toggle')
  await button('加载字幕')
  await setOption('select.practice-gap', 1, 0)
  await click('.capsule .close')
  await js('window.listeningEvents.length = 0')
  await key('l')
  await wait(active, '无间隔重播')
  await wait('!(' + active + ') && ' + paused + ' && window.listeningEvents.length >= 4', '无间隔播放两遍后暂停')
  const immediate = await js('window.listeningEvents')
  assert.deepEqual(immediate.map(e => e.type), ['play', 'pause', 'play', 'pause'])
  assert.ok(immediate[2].at - immediate[1].at < 500)
  await key('l')
  await wait(active, '快捷键再次精听')
  await key('Escape')
  await wait('!(' + active + ') && ' + paused, 'Esc 退出精听')
  console.log('通过跟读查词取消、无间隔连播和快捷键停止')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-listening-'))
  try {
    fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), path.join(root, '精听.mp4'))
    fs.writeFileSync(path.join(root, '精听.ja.srt'), [
      '1\n00:00:00,000 --> 00:00:00,800\nおはよう。',
      '2\n00:00:01,000 --> 00:00:02,000\nいい天気ですね。',
      '3\n00:00:02,300 --> 00:00:02,900\nまた明日。',
    ].join('\n\n'))
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 120000 })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-listening-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
