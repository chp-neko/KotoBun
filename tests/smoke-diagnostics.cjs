// Run after npm run build. Uses a temporary profile and native dialog stubs.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

async function testPanel() {
  const { app, BrowserWindow, dialog, net } = require('electron')
  // Electron launched with this test script otherwise reports the Electron binary version.
  app.getVersion = () => require('../package.json').version
  let uploads = 0
  let originalId
  const realFetch = net.fetch.bind(net)
  const interceptedFetch = async (url, opts) => {
    if (opts?.method !== 'POST') return realFetch(url, opts)
    uploads++
    assert.equal(url, require('../build/feedback.json').endpoint)
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'error')
    const submitted = JSON.parse(opts.body)
    assert.match(submitted.report, /^KotoBun /)
    assert.equal(submitted.message, '')
    assert.doesNotMatch(submitted.report, /confidential|kb-diag-|Users|token=/i)
    if (uploads === 1) {
      originalId = submitted.id
      throw Error('Test connection lost')
    }
    assert.ok(originalId && originalId === submitted.id)
    return Response.json({received: true}, {status: 201})
  }
  const root = process.env.SUBTRAINER_USER_DATA
  assert.ok(root && path.basename(root).startsWith('kb-diag-'))
  const file = path.join(root, 'report.txt')
  let calls = 0
  dialog.showSaveDialog = async () => (++calls === 1 ? { canceled: true } : { canceled: false, filePath: file })
  await import('../out/main/index.js')
  async function until(check) {
    for (let i = 0; i < 450; i++) {
      const x = await check()
      if (x) return x
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw Error('Timed out waiting for ' + check.toString())
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  net.fetch = interceptedFetch
  assert.equal(net.fetch, interceptedFetch)
  const nodeFetch = globalThis.fetch
  globalThis.fetch = async (url, opts) => {
    assert.notEqual(opts?.method, 'POST', 'Feedback should use the system network settings')
    return nodeFetch(url, opts)
  }
  const js = code => win.webContents.executeJavaScript(code)
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  await until(() => js('!!document.querySelector("nav button[title=设置]")'))
  await click('nav button[title=设置]')
  await until(() => js('!!document.querySelector(".diagnostics")'))
  await until(() => js('!!document.querySelector(".update-panel .current-release")'))
  await js('document.querySelector(".update-panel").closest("details").open = true')
  await click('.update-panel .current-release > summary')
  const announcement = fs.readFileSync(path.join(__dirname, '..', 'docs', 'releases', app.getVersion() + '.txt'), 'utf8')
  assert.ok(announcement.trim())
  assert.equal((await js('document.querySelector(".current-release .notes").textContent')).trim(), announcement.trim().replace(/\r\n/g, '\n'))
  await js('document.querySelector(".update-panel").closest("details").open = false')
  await click('.subtitle-fonts > summary')
  const size = () => js('getComputedStyle(document.querySelector(".subtitle-fonts .sample [lang=ja]")).fontSize')
  const original = await size()
  await js('(() => {const slider=document.querySelector(".subtitle-fonts input[aria-label=日文字号]");slider.value="5.8";slider.dispatchEvent(new Event("input",{bubbles:true}))})()')
  await until(async () => await size() !== original)
  assert.ok(await js('!!document.querySelector(".subtitle-fonts[open]") && !!document.querySelector(".diagnostics")'))
  await click('.subtitle-fonts > summary')
  await js('document.querySelector(".diagnostics").closest("details").open = true')
  const privatePath = path.join(root, 'confidential-subtitle.mp4')
  const missing = await js('window.api.video.register(' + JSON.stringify(privatePath) + ').then(()=>false,()=>true)')
  assert.ok(missing)
  await click('.diagnostics .inspect')
  const preview = await until(() => js('document.querySelector(".diagnostics pre")?.textContent'))
  assert.match(preview, /FFmpeg 正常/)
  assert.match(preview, /日文识别模型 正常/)
  assert.match(preview, /中文识别模型 正常/)
  assert.match(preview, /视频与字幕/)
  assert.equal(uploads, 0)
  assert.equal(await js('window.api.app.submitFeedback("edited", "")'), 'unavailable')
  assert.equal(uploads, 0)
  const enabled = Boolean(require('../build/feedback.json').endpoint)
  assert.equal(await js('!!document.querySelector(".diagnostics .upload")'), enabled)
  assert.equal(await js('!!document.querySelector(".diagnostics .offline")'), !enabled)
  assert.doesNotMatch(preview, /confidential|kb-diag-|Users|https?:|[A-Za-z]:[\\/]|token=|\.mp4/i)
  assert.ok(await js('window.api.app.saveDiagnostics("altered").then(()=>false,()=>true)'))
  assert.equal(calls, 0)
  await click('.diagnostics .save')
  await until(() => js('document.querySelector(".diagnostics [role=status]")?.textContent.includes("取消")'))
  assert.equal(fs.existsSync(file), false)
  await click('.diagnostics .save')
  await until(() => js('document.querySelector(".diagnostics [role=status]")?.textContent.includes("已保存")'))
  assert.equal(fs.readFileSync(file, 'utf8'), preview)
  fs.writeFileSync(file, 'keep-existing')
  await click('.diagnostics .save')
  await until(() => js('!!document.querySelector(".diagnostics [role=alert]")'))
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep-existing')
  if (enabled) {
    assert.ok(!await js('document.querySelector(".diagnostics .upload").disabled'))
    await click('.diagnostics .upload')
    await until(() => js('document.querySelector(".diagnostics [role=alert]")?.textContent.includes("确认")'))
    assert.equal(uploads, 1)
    assert.ok(originalId, 'request was intercepted but validation failed')
    assert.equal(await js('document.querySelector(".diagnostics pre").textContent'), preview)
    await click('.diagnostics .upload')
    await until(() => js('!!document.querySelector(".diagnostics .received")'))
    assert.equal(uploads, 2)
    console.log('OK: upload failed safely and retry reused the same submission id')
  }
  const reload = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await reload
  await until(() => js('!!document.querySelector("nav button[title=设置]")'))
  await click('nav button[title=设置]')
  await until(() => js('!!document.querySelector(".subtitle-fonts")'))
  await click('.subtitle-fonts > summary')
  assert.equal(await js('document.querySelector(".subtitle-fonts input[aria-label=日文字号]").value'), '5.8')
  console.log('OK: inline font adjustment and reload, feedback opt-in, sanitised preview, cancel and save')
  win.close()
  app.quit()
}
if (process.versions.electron) {
  testPanel().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-diag-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'SUBTRAINER_PYTHON', 'SUBTRAINER_FFMPEG']) delete env[key]
    const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env, stdio: 'inherit', windowsHide: true, timeout: 95000,
    })
    assert.equal(result.status, 0, String(result.error ?? 'diagnostics failed'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
