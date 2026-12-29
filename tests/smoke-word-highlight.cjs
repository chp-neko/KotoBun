// 构建后运行 node tests/smoke-word-highlight.cjs。只使用临时用户目录和样片。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const episodes = ['01', '02']
const lines = ['パンを食べる。', '昨日、パンを食べました。']

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-word-highlight-/)
  dialog.showOpenDialog = async () => ({
    canceled: false, filePaths: episodes.map(id => path.join(root, '视频', id + '.mp4')),
  })
  await import('../out/main/index.js')

  async function until(check, description) {
    const end = Date.now() + 30000
    while (Date.now() < end) {
      const result = await check()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    throw Error('等待超时，未出现' + description)
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0], '应用窗口')
  const js = code => win.webContents.executeJavaScript(code)
  const wait = (code, description) => until(() => js(code), description)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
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
  // 读音属于 ruby 注音，不能拿来匹配屏幕上出现的日文原词。
  const surface = '(node => { const copy = node.cloneNode(true); copy.querySelectorAll("rt").forEach(rt => rt.remove()); return copy.textContent })'
  const overlay = '.overlay .line.ja'
  const marked = overlay + ' .tok.saved-word'
  const highlights = 'Array.from(document.querySelectorAll(' + JSON.stringify(marked) + '), ' + surface + ')'
  const toggle = '.panel input.highlight-words'
  const saved = '.collection button.toggle-learned'
  async function checkHighlights(index, expected) {
    await wait(el(overlay) + '?.offsetWidth && ' + surface + '(' + el(overlay) + ') === ' + JSON.stringify(lines[index]), lines[index])
    await wait('JSON.stringify(' + highlights + ') === ' + JSON.stringify(JSON.stringify(expected)), '高亮词 ' + JSON.stringify(expected))
    assert.deepEqual(await js(highlights), expected)
  }
  async function loadEpisode(id) {
    await wait('document.querySelector(".library-open")?.title === ' + JSON.stringify(id + '.mp4') +
      ' && document.querySelector("video")?.readyState >= 2', id + ' 首帧')
    await js('document.querySelector("video").pause()')
    await click('.player-bar .panel-toggle')
    await button('加载字幕')
    await button('加载查词字幕')
    await wait('document.querySelector(".subtitle-source")?.textContent.includes("外挂字幕")', '同名外挂字幕')
    await wait('!!document.querySelector(".panel .status.ready")', '分词器')
    await click('.capsule .close')
    await js('document.querySelector("video").pause()')
  }
  // 打开右侧词典后，视频与字幕应同时缩小。等待实际绘制，避免依赖设备刷新速度。
  async function captionBounds() {
    await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))')
    const bounds = await js('(' + function measure() {
      const video = document.querySelector('video')
      const box = video.getBoundingClientRect()
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight)
      const width = video.videoWidth * scale, height = video.videoHeight * scale
      const x = box.left + (box.width - width) / 2, y = box.top + (box.height - height) / 2
      const range = document.createRange()
      range.selectNodeContents(document.querySelector('.overlay .ja'))
      const r = range.getBoundingClientRect()
      return { width, textWidth: r.width,
        inset: Math.min(r.left - x, r.top - y, x + width - r.right, y + height - r.bottom) }
    }.toString() + ')()')
    assert.ok(bounds.inset >= -1, '识别字幕越过视频边界 ' + JSON.stringify(bounds))
    assert.ok(bounds.textWidth > 0)
    return bounds
  }
  await click('.first-lookup .starter-install')
  await wait('!!document.querySelector(".first-lookup .token")', '入门词典')
  await click('.home button.import')
  await click('.episode[title="01.mp4"]')
  await loadEpisode('01')
  await checkHighlights(0, [])
  const token = 'Array.from(document.querySelectorAll(".overlay .ja .tok.clickable")).find(t => ' + surface + '(t) === "食べる")'
  await wait('!!' + token, '可点击的食べる')
  const before = await captionBounds()
  await js(token + '.click()')
  await wait('document.querySelector(".popup .word")?.textContent.includes("食べる")', '词条食べる')
  const docked = await captionBounds()
  if (docked.width < before.width - 1) assert.ok(docked.textWidth < before.textWidth)
  await button('加入生词库')
  await wait('!!document.querySelector(".collect button.primary:disabled")', '收藏成功')
  await click('.popup .close')
  await checkHighlights(0, ['食べる'])
  const restored = await captionBounds()
  assert.ok(Math.abs(restored.textWidth - before.textWidth) <= 1, '关闭词典后字幕应恢复原宽度')

  await click('.library-open')
  await click('.picker-video[title="02.mp4"]')
  await loadEpisode('02')
  await checkHighlights(1, ['食べ'])
  await click('.player-bar .panel-toggle')
  await button('加载字幕')
  assert.equal(await js(el(toggle) + '.checked'), true)
  await click(toggle)
  await checkHighlights(1, [])
  await click(toggle)
  await checkHighlights(1, ['食べ'])
  await click('.capsule .close')

  win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
  const cycleJapanese = () => js('document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }))')
  await cycleJapanese()
  await cycleJapanese()
  await wait('!!document.querySelector(".overlay .ja.concealed.hide:not(:hover)")', '日文隐藏模式')
  const noMarks = 'Array.from(document.querySelectorAll(".overlay .ja .tok")).every(t => {' +
    'const s = getComputedStyle(t); return s.backgroundColor === "rgba(0, 0, 0, 0)" && s.backgroundImage === "none" && ' +
    's.boxShadow === "none" && s.textDecorationLine === "none" && s.color === "rgba(0, 0, 0, 0)" })'
  await wait(noMarks, '隐藏模式下生词标记完全隐藏')
  await cycleJapanese()
  await wait('!!document.querySelector(".overlay .ja:not(.concealed)")', '日文显示模式')
  await checkHighlights(1, ['食べ'])

  for (const expected of [[], ['食べ']]) {
    await button('生词库')
    await wait('document.querySelector(".collection .dialogue")?.textContent.includes("食べる")', '第一集收藏的例句')
    await click(saved)
    await click('nav .study-link')
    await checkHighlights(1, expected)
  }
  console.log('通过字幕随侧栏缩放、跨集活用词高亮、提示开关、隐藏字幕、标记和取消已掌握')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-word-highlight-'))
  try {
    const folder = path.join(root, '视频')
    fs.mkdirSync(folder)
    for (const [i, id] of episodes.entries()) {
      fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), path.join(folder, id + '.mp4'))
      fs.writeFileSync(path.join(folder, id + '.ja.srt'), '1\n00:00:00,000 --> 00:00:02,500\n' + lines[i] + '\n')
    }
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 150000 })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-word-highlight-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
