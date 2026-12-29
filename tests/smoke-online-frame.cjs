const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const playerUrl = 'https://player.bilibili.com/player.html?bvid=BV11x411K7CN&p=2'
const rendererUrl = 'http://127.0.0.1:5179'
const html = content => new Response(content, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })

async function smoke() {
  const { app, BrowserWindow, protocol } = require('electron')
  app.whenReady().then(() => protocol.handle('http', request => {
    if (request.url !== rendererUrl + '/') return new Response(null, { status: 404 })
    return html('<body style="margin:0"><iframe src="' + playerUrl +
      '" style="position:absolute;left:40px;top:60px;width:720px;height:360px;border:0"></iframe></body>')
  }))
  app.whenReady().then(() => protocol.handle('https', request => {
    if (request.url !== playerUrl) return new Response(null, { status: 404 })
    return html('<body style="margin:0;background:#303641;color:white;font:36px Meiryo">' +
      '<p style="position:absolute;top:100px;margin:0;width:100%;text-align:center">今日はいい天気ですね</p></body>')
  }))
  await import('../out/main/index.js')
  const until = async check => {
    for (let tick = 0; tick < 500; tick++) {
      const result = check()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('等待在线播放器样片超时')
  }
  const win = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible() &&
    window.webContents.mainFrame.frames.some(frame => frame.url === playerUrl)))
  const js = source => win.webContents.executeJavaScript(source)
  const freeze = () => js('window.api.video.captureOnlineFrame()')
  const frameText = (id, region) => js('window.api.video.onlineFrameText(' + JSON.stringify(id) + ',' + JSON.stringify(region) + ')')
  const region = { x: 0.01, y: 0.26, width: 0.98, height: 0.19 }
  await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const first = await freeze()
  assert.match(first.preview, /^data:image\/png;base64,/)
  await assert.rejects(frameText(first.id, { ...region, x: 2 }), /定格画面内/)
  assert.match(await frameText(first.id, region), /天気/)
  win.webContents.setZoomFactor(1.25)
  await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const second = await freeze()
  await assert.rejects(frameText(first.id, region), /画面已更新/)
  await js('document.querySelector("iframe").remove()')
  assert.match(await frameText(second.id, region), /天気/)
  await assert.rejects(freeze(), /等待 B 站播放器加载/)
  app.quit()
}

if (process.versions.electron) {
  smoke().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const dir = mkdtempSync(join(tmpdir(), 'subtrainer-online-frame-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA: dir, ELECTRON_RENDERER_URL: rendererUrl }
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 90000 })
    console.log('通过：跨域播放器截图 OCR、缩放坐标、无效区域校验')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
