// After npm run build, run node tests/smoke-update-notice.cjs.
// Optional KOTOBUN_NOTICE_IMAGE saves a screenshot of the first offer.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')

async function verify() {
  const { app, BrowserWindow, ipcMain } = require('electron')
  assert.ok(path.basename(process.env.SUBTRAINER_USER_DATA).startsWith('kb-notice-'))
  const first = {
    version: '0.2.11', bytes: 382835098, file: 'full.zip', sha256: '1'.repeat(64),
    notes: fs.readFileSync(path.join(__dirname, '../docs/releases/0.2.11.txt'), 'utf8'),
  }
  let release = first
  let checks = 0
  let finishDownload
  const downloads = []
  const installs = []
  // Replace only the update service at registration, before the renderer can check the feed.
  const mocks = {
    'update:startup': () => ({
      current: '0.2.10', automatic: true, feed: 'https://example.org/latest.json', portable: true,
    }),
    'update:check': (_event, local) => {
      assert.equal(local, false)
      checks++
      return release
    },
    'update:download': ({ sender }, full) => {
      downloads.push(full)
      if (release.delta && !full) throw Error('增量包校验失败')
      sender.send('update:progress', { stage: 'transfer', received: 37, total: 100 })
      return new Promise(resolve => { finishDownload = resolve })
    },
    'update:cancel': () => finishDownload('cancelled'),
    'update:install': (_event, data) => { installs.push(data) },
  }
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, mocks[channel] ?? listener)
  await import('../out/main/index.js')
  async function until(check, label) {
    for (let i = 0; i < 300; i++) {
      const result = await check()
      if (result) return result
      await pause(60)
    }
    throw Error('Timed out: ' + (label || check.toString()))
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const notice = 'dialog.update-notice[open]'
  const panel = '.updates[open] .update-panel'
  const inNotice = () => js('!!' + el(notice))
  const content = selector => js(el(selector) + '?.textContent')
  async function press(selector, label) {
    const button = 'Array.from(document.querySelectorAll(' + JSON.stringify(selector + ' button')
      + ')).find(b => !b.disabled && b.textContent.includes(' + JSON.stringify(label) + '))'
    await until(() => js('!!' + button), selector + ' ' + label)
    await js(button + '.click()')
  }
  async function reload() {
    const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload()
    await loaded
  }

  await until(inNotice)
  assert.match(await content(notice), /0\.2\.11/)
  const changes = first.notes.trim().split(/\r?\n/).filter(Boolean).slice(1)
  assert.ok(changes.length > 0)
  assert.deepEqual(await js('Array.from(document.querySelectorAll(".update-notice li"), el => el.textContent)'), changes)
  assert.equal((await content(notice)).split('KotoBun 0.2.11').length, 2, 'Only show the version heading once')
  assert.equal(checks, 1)
  assert.deepEqual(downloads, [])
  if (process.env.KOTOBUN_NOTICE_IMAGE) {
    await pause(400)
    fs.writeFileSync(process.env.KOTOBUN_NOTICE_IMAGE, (await win.webContents.capturePage()).toPNG())
  }
  await press(notice, '继续使用旧版本')
  await until(async () => !await inNotice())
  await reload()
  await until(() => checks === 2)
  await until(() => js('!!document.querySelector(".home")'))
  await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  assert.equal(await inNotice(), false, 'The same version was offered again')
  assert.deepEqual(downloads, [])

  await js('document.querySelector("nav button[title=设置]").click()')
  await press(panel, '检查更新')
  await until(() => checks === 3)
  await press(panel, '下载更新')
  await until(() => js(el(panel + ' progress') + '?.value === 37'))
  await press(panel, '取消下载')
  await until(async () => (await content(panel))?.includes('已取消下载'))
  await press(panel, '下载更新')
  await until(() => js(el(panel + ' progress') + '?.value === 37'))
  finishDownload()
  await until(async () => (await content(panel))?.includes('重启更新'))
  await press('nav', '首页')
  await until(() => js('!!document.querySelector(".home")'))
  assert.equal(await inNotice(), false, 'Manual downloads should stay in settings')
  assert.equal(installs.length, 0)

  release = {
    ...first, version: '0.2.12', notes: '修复字幕加载问题。\n\n支持查词历史。<b>示例</b>',
    delta: { from: '0.2.10', file: 'patch.zip', bytes: 1048576, sha256: '2'.repeat(64) },
  }
  await reload()
  await until(inNotice)
  assert.match(await content(notice), /0\.2\.12/)
  assert.match(await content(notice), /<b>示例<\/b>/)
  await press(notice, '立即更新')
  await until(async () => (await content(notice))?.includes('增量包校验失败'))
  assert.deepEqual(downloads, [false, false, false], 'Full download needs explicit consent')
  await press(notice, '完整包')
  await until(() => js(el(notice + ' progress') + '?.value === 37'))
  assert.deepEqual(downloads, [false, false, false, true])
  await press(notice, '后台下载')
  await until(async () => !await inNotice())
  await js('document.querySelector(".study-link").click()')
  finishDownload()
  await pause(160)
  assert.equal(await inNotice(), false, 'Do not interrupt study when a download completes')
  await press('nav', '首页')
  await until(async () => (await content(notice))?.includes('备份并重启'))
  assert.equal(installs.length, 0)
  await press(notice, '备份并重启')
  await until(() => installs.length === 1)
  assert.ok(installs[0]?.storage)
  console.log('OK: startup notes, skip one version, manual check/download/cancel, next offer, fallback, progress and restart')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-notice-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env, stdio: 'inherit', windowsHide: true, timeout: 90000,
    })
    assert.equal(result.status, 0, String(result.error ?? 'update notice failed'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
