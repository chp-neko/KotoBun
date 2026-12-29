const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const child = require('node:child_process')
const os = require('node:os')

async function smoke() {
  const { app, BrowserWindow, dialog, shell } = require('electron')
  const { promisify } = require('node:util')
  const exec = promisify(child.execFile)
  const original = child.execFile
  let downloads = 0
  child.execFile = (...args) => original(...args)
  child.execFile[promisify.custom] = (file, args, options) => {
    if (!args[0].endsWith('import_bilibili.py')) return exec(file, args, options)
    downloads++
    return Promise.reject(Object.assign(new Error('Refused'), { stderr: 'ERROR: HTTP Error 412: Precondition Failed' }))
  }
  require('node:module').syncBuiltinESMExports()
  let selections = 0
  const selected = path.join(process.env.SUBTRAINER_USER_DATA, '03.mp4')
  dialog.showOpenDialog = async () => ++selections === 1
    ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [selected] }
  let browserUrl
  shell.openExternal = async url => { browserUrl = url }
  await import('../out/main/index.js')
  async function wait(check) {
    const deadline = Date.now() + 80000
    while (Date.now() < deadline) {
      const result = await check()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Timed out: ' + check)
  }
  const win = await wait(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code)
  const click = label => wait(() => js('Array.from(document.querySelectorAll("button")).some(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' + JSON.stringify(label) + ' && (b.click(), true))'))
  await wait(() => js('!!document.querySelector(".nav-links")'))
  const live = process.env.SUBTRAINER_LIVE_PLAYER === '1'
  const onlineSource = live ? 'BV1tF41197pa-P1' : 'BV11x411K7CN-P2'
  const onlineUrl = live ? 'https://www.bilibili.com/video/BV1tF41197pa?p=1' : 'https://www.bilibili.com/video/BV11x411K7CN?p=2'
  // Simulate a library saved before the link import controls were removed.
  await js('localStorage.setItem("subtrainer.online-library.v1", ' + JSON.stringify(JSON.stringify([onlineUrl])) + ')')
  await click('视频库')
  await wait(() => js('!!document.querySelector(".online-open")'))
  assert.equal(await js('!!document.querySelector("#link-import, #bili-url, [aria-controls=link-import]")'), false)
  assert.equal(await js('document.querySelector("main header").textContent.includes("导入 B 站链接")'), false)
  const blocked = 'https://www.bilibili.com/video/BV11x411K7CN?p=3'
  const request = method => js('window.api.library.' + method + '(' + JSON.stringify(blocked) + ')')
  assert.match((await request('importLink')).message, /412/)
  assert.ok(!await request('bindLink'))
  assert.equal(await request('bindLink'), selected)
  assert.equal(await request('importLink'), selected)
  assert.equal(downloads, 1)
  if (!live) await win.webContents.session.protocol.handle('https', req => {
    if (new URL(req.url).hostname !== 'player.bilibili.com') return new Response(null, {status: 404})
    return new Response('<body style="margin:0;background:#222;color:white;font:36px Meiryo"><div style="position:absolute;top:50%;width:100%;text-align:center">今日はいい天気ですね</div></body>', { headers: {'Content-Type':'text/html;charset=utf-8'} })
  })
  await click(onlineSource)
  const bounds = await wait(() => js('document.querySelector(".online-study iframe")?.getBoundingClientRect().toJSON()'))
  if (live) {
    let played = false
    win.webContents.on('media-started-playing', () => { played = true })
    await new Promise(resolve => setTimeout(resolve, 4500))
    const point = {x:Math.round(bounds.x + bounds.width / 2), y:Math.round(bounds.y + bounds.height / 2)}
    for (const type of ['mouseDown','mouseUp']) win.webContents.sendInputEvent({type, ...point, button:'left', clickCount:1})
    await new Promise(resolve => setTimeout(resolve, 7000))
    const player = win.webContents.mainFrame.frames.find(f => f.url.startsWith('https://player.bilibili.com/'))
    console.log('公开样片播放事件:', played, '画面尺寸:', await player.executeJavaScript('Array.from(document.querySelectorAll("video"), v => [v.videoWidth,v.videoHeight])'))
    await click('原站画质学习')
    const official = await wait(async () => {
      if (await js('document.querySelector(".online-study [role=status]")?.textContent.includes("412")')) return 'blocked'
      return BrowserWindow.getAllWindows().find(w => w !== win && w.webContents.getURL().startsWith('https://www.bilibili.com/video/'))
    })
    await new Promise(resolve => setTimeout(resolve, 5000))
    if (official === 'blocked' || official.isDestroyed()) {
      console.log('原站状态:', await js('document.querySelector(".online-study [role=status]")?.textContent'))
    } else {
      console.log('原站页面:', await official.webContents.executeJavaScript('({title:document.title, video:Array.from(document.querySelectorAll("video"), v => [v.readyState, v.videoWidth, v.videoHeight]),status:performance.getEntriesByType("navigation")[0]?.responseStatus})'))
      official.close()
    }
    app.quit()
    return
  }
  const embedded = await wait(() => win.webContents.mainFrame.frames.find(f => f.url.startsWith('https://player.bilibili.com/player.html')))
  // Wait for the fixture text to be painted before freezing the frame for OCR.
  await embedded.executeJavaScript('document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))')
  await click('框选日文查词')
  await wait(() => js('document.querySelector(".online-study .frozen")?.naturalWidth > 0'))
  const start = {x: Math.ceil(bounds.left + 5), y: Math.ceil(bounds.top + bounds.height / 2 - 5)}
  const end = {x: Math.floor(bounds.right - 5), y: start.y + 85}
  win.webContents.sendInputEvent({type:'mouseDown', ...start, button:'left', clickCount:1})
  win.webContents.sendInputEvent({type:'mouseMove', ...end, modifiers:['leftButtonDown']})
  win.webContents.sendInputEvent({type:'mouseUp', ...end, button:'left', clickCount:1})
  await wait(() => js('document.querySelector(".online-study .line")?.textContent.includes("天気")'))
  await wait(() => js('!!document.querySelector(".online-study .tok.clickable")'))
  await js('document.querySelector(".online-study .tok.clickable").click()')
  await wait(() => js('!!document.querySelector(".online-study .popup")'))
  const partition = require('electron').session.fromPartition('persist:bilibili-study')
  const sample = fs.readFileSync(selected)
  let refuseOriginal = true
  await partition.protocol.handle('https', req => {
    if (new URL(req.url).pathname === '/sample.mp4') return new Response(sample, { headers: { 'Content-Type': 'video/mp4' } })
    if (refuseOriginal) return new Response('<title>出错啦! - bilibili.com</title><h1>错误号: 412</h1>', { status: 412, headers: { 'Content-Type': 'text/html;charset=utf-8' } })
    return new Response('<body style="margin:0"><video muted autoplay loop src="/sample.mp4" style="width:100vw;height:90vh;object-fit:fill"></video></body>', { headers: { 'Content-Type': 'text/html' } })
  })
  await click('原站画质学习')
  await wait(() => js('document.querySelector(".online-study [role=status]")?.textContent.includes("412")'))
  const restoredEmbed = await wait(() => js('document.querySelector(".online-study iframe")?.src'))
  assert.equal(new URL(restoredEmbed).searchParams.get('p'), '2')
  assert.equal(new URL(restoredEmbed).searchParams.get('bvid'), 'BV11x411K7CN')
  assert.equal(BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w !== win).length, 0)
  await click('用浏览器打开')
  await wait(() => browserUrl === onlineUrl)
  const { clipboard, ClipboardItem } = require('electron')
  const previousRead = clipboard.read
  try {
    const png = await js(`(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 650
      canvas.height = 80
      const ctx = canvas.getContext('2d')
      ctx.fillRect(0, 0, 650, 80)
      ctx.fillStyle = 'white'
      ctx.font = '40px Meiryo'
      ctx.fillText('今日はいい天気ですね', 16, 55)
      return canvas.toDataURL().split(',')[1]
    })()`)
    clipboard.read = async () => [new ClipboardItem({ 'image/png': new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) })]
    win.focus()
    await wait(() => win.isFocused())
    await click('识别剪贴板截图')
    await wait(() => js('document.querySelector(".online-study .line")?.textContent.includes("天気") && !document.querySelector(".tools [role=status]").textContent'))
  } finally { clipboard.read = previousRead }
  refuseOriginal = false
  await click('原站画质学习')
  const originalWin = await wait(() => BrowserWindow.getAllWindows().find(w => w !== win && w.webContents.getURL().startsWith('https://www.bilibili.com/video/')))
  await wait(() => originalWin.webContents.executeJavaScript('document.querySelector("video")?.readyState >= 2'))
  originalWin.focus()
  originalWin.webContents.focus()
  await wait(() => originalWin.webContents.executeJavaScript('document.hasFocus() && document.querySelector("video").videoWidth > 0'))
  await originalWin.webContents.executeJavaScript('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
  originalWin.webContents.sendInputEvent({ type:'keyDown', keyCode:'F2' })
  originalWin.webContents.sendInputEvent({ type:'keyUp', keyCode:'F2' })
  await wait(() => js('document.querySelector(".online-study .frozen")?.naturalWidth > 0'))
  assert.equal(originalWin.isVisible(), false)
  assert.equal(await originalWin.webContents.executeJavaScript('document.querySelector("video").paused'), true)
  for (const [type,x,y] of [['mouseDown',0.08,0.92],['mouseMove',0.92,0.99],['mouseUp',0.92,0.99]]) {
    win.webContents.sendInputEvent({type, x:Math.round(bounds.left+bounds.width*x), y:Math.round(bounds.top+bounds.height*y), button:'left', clickCount:1})
  }
  await wait(() => js('document.querySelector(".online-study .line")?.textContent.includes("天気")'))
  await click('回到原站视频')
  await wait(() => originalWin.isVisible())
  originalWin.close()
  await click('首页')
  await click('视频库')
  await wait(() => js('document.querySelector(".online-videos .online-open")?.textContent.includes("BV11x411K7CN-P2")'))
  await click('移除')
  await wait(() => js('!document.querySelector(".online-videos")'))
  await js('window.api.library.importLink(' + JSON.stringify(onlineUrl) + ')')
  await js('document.querySelector("button[aria-label=刷新视频库]").click()')
  await wait(() => js('Array.from(document.querySelectorAll(".episode")).some(b => b.textContent.includes("双语样片") && (b.click(), true))'))
  await wait(() => js('document.querySelector("video").readyState >= 2'))
  await js('document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab", bubbles:true, cancelable:true}))')
  await click('加载字幕')
  await click('只用遮罩')
  await wait(() => js('document.querySelector(".subtitle-status")?.textContent.includes("只用遮罩")'))
  await click('识别当前帧日文')
  await wait(() => js('document.querySelector(".overlay")?.textContent.includes("天気")'))
  const word = await wait(() => js('document.querySelector(".overlay .tok.clickable")?.textContent'))
  assert.ok(word)
  await js('document.querySelector(".overlay .tok.clickable").click()')
  await wait(() => js('!!document.querySelector(".popup")'))
  await js('document.querySelector("video").currentTime = 1')
  await wait(() => js('!document.querySelector(".overlay")'))
  assert.equal(fs.existsSync(path.join(process.env.SUBTRAINER_USER_DATA, 'subtitles')), false)
  app.quit()
}

if (process.versions.electron) {
  smoke().catch(e => { console.error(e); require('electron').app.exit(1) })
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subtrainer-link-'))
  try {
    const folder = path.join(dir, 'B站视频', 'BV11x411K7CN-P2')
    fs.mkdirSync(folder, { recursive: true })
    const python = process.env.SUBTRAINER_PYTHON || path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    child.execFileSync(python, [path.join(__dirname, 'subtitle_fixtures.py'), dir])
    fs.copyFileSync(path.join(dir, '03.mp4'), path.join(folder, '双语样片.mp4'))
    fs.writeFileSync(path.join(folder, '双语样片.layout.json'), JSON.stringify({
      version: 1, zh: { text: [0.08, 0.85, 0.92, 0.91] }, ja: { text: [0.08, 0.92, 0.92, 0.99] }
    }))
    const env = { ...process.env, SUBTRAINER_USER_DATA: dir }
    delete env.ELECTRON_RUN_AS_NODE
    child.execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 120000 })
    if (env.SUBTRAINER_LIVE_PLAYER !== '1') console.log('通过：已取消链接导入入口、已有视频播放、内嵌框选、原站 F2、返回观看和本地画面查词')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
