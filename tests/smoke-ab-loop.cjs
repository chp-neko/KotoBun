// 构建后运行 node tests/smoke-ab-loop.cjs，使用临时档案和无字幕样片。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-ab-loop-/)
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, '片段.mp4')] })
  await import('../out/main/index.js')

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(check, label) {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const result = await check()
      if (result) return result
      await sleep(40)
    }
    throw Error('等待超时，未出现' + label)
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0], '应用窗口')
  const js = code => win.webContents.executeJavaScript(code)
  const wait = (code, label) => until(() => js(code), label)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  async function click(selector) {
    await wait(el(selector) + '?.offsetWidth && !' + el(selector) + '.disabled', selector)
    await js(el(selector) + '.click()')
  }
  const key = k => js('document.body.dispatchEvent(new KeyboardEvent("keydown", { key:' +
    JSON.stringify(k) + ', bubbles:true, cancelable:true }))')
  const video = el('video')
  const paused = video + '.paused'
  const time = video + '.currentTime'
  async function seek(seconds) {
    await js('(() => { const input = document.querySelector(".player-bar input.seek");' +
      'input.value = ' + seconds + '; input.dispatchEvent(new Event("input", { bubbles:true })) })()')
    await wait('Math.abs(' + time + ' - ' + seconds + ') < 0.06 && !' + video + '.seeking', '定位到 ' + seconds + ' 秒')
  }
  const mark = '.player-bar .ab-toggle'
  const pressed = el(mark) + '?.getAttribute("aria-pressed") === "true"'
  const range = el('.ab-range') + '?.offsetWidth'
  const looping = '(' + pressed + ') && ' + range
  const cleared = '!(' + pressed + ') && !' + range

  await click('.home button.import')
  await click('.episode[title="片段.mp4"]')
  await wait(video + '?.readyState >= 2', '视频首帧')
  assert.equal(await js('!!document.querySelector(".player-bar .cue-controls")'), false)
  if (!await js(paused)) await click('.player-bar .play')
  await seek(0.4)
  await click(mark)
  await seek(1.5)
  // 在标记 B 之前开始计数，区分开启循环时的首次回跳和播放到 B 后的自动回跳。
  await js('(() => { const v = document.querySelector("video"); window.abJumps = [];' +
    'v.addEventListener("seeking", () => window.abJumps.push({ at:performance.now(), t:v.currentTime })) })()')
  await click(mark)
  await wait(looping + ' && !' + paused, '循环开启并自动播放')
  await wait('window.abJumps.length >= 3', '至少两次自动回跳')
  const jumps = await js('window.abJumps.slice(0, 3)')
  for (const [i, jump] of jumps.entries()) {
    assert.ok(Math.abs(jump.t - 0.4) < 0.15, '回到 A 点 ' + JSON.stringify(jumps))
    if (i) assert.ok(Math.abs(jump.at - jumps[i - 1].at - 1100) < 500, '回跳间隔符合片段时长 ' + JSON.stringify(jumps))
  }
  await click('.player-bar .play')
  await wait(paused + ' && ' + looping, '暂停时保留循环')
  const held = await js(time)
  await sleep(1200)
  assert.ok(Math.abs(await js(time) - held) < 0.05)
  assert.ok(await js(looping))
  await click('.player-bar .play')
  await wait('!' + paused + ' && ' + looping, '恢复循环')
  await click(mark)
  await wait(cleared, '第三次点击取消循环')
  if (!await js(paused)) await click('.player-bar .play')
  console.log('通过无字幕标记、连续回跳、暂停保留、恢复与按钮清除')

  for (const action of ['Escape', 'seek']) {
    await seek(0.5)
    await key('[')
    await seek(1.7)
    await key(']')
    await wait(looping + ' && !' + paused, '快捷键设置区间')
    if (action === 'Escape') {
      await key('Escape')
      await wait(cleared, 'Esc 退出循环')
      if (!await js(paused)) await click('.player-bar .play')
    } else {
      await click('.player-bar .play')
      await wait(paused, '手动暂停')
      await seek(2.5)
      await wait(cleared, '拖出区间退出循环')
      assert.ok(Math.abs(await js(time) - 2.5) < 0.06)
    }
  }
  console.log('通过快捷键标记、Esc 清除和区间外拖动取消')
  const duration = await js('document.querySelector("video").duration')
  const lastStart = Math.floor(duration * 10) / 10 - 1
  if (!await js(paused)) await click('.player-bar .play')
  await seek(lastStart)
  await click(mark)
  await seek(lastStart + 0.1)
  await click(mark)
  await wait('document.querySelector(".ab-status")?.textContent.includes("0.3")', '过短区间提示')
  if (await js(paused)) await click('.player-bar .play')
  await wait('document.querySelector("video").ended', '等待在片尾标记 B')
  await click(mark)
  await wait('!!document.querySelector(".ab-range") && !document.querySelector("video").paused', '以片尾为终点开始循环')
  await wait('document.querySelector("video").currentTime > ' + (duration - 0.35), '播放到片尾附近')
  await wait('document.querySelector("video").currentTime < ' + (lastStart + 0.4) + ' && !document.querySelector("video").paused', '片尾回到 A')
  await click(mark)
  console.log('通过过短区间提示和片尾循环')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-ab-loop-'))
  try {
    fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), path.join(root, '片段.mp4'))
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 120000 })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-ab-loop-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
