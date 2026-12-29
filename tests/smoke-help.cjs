// npm run build, then node tests/smoke-help.cjs [preview-directory]
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { once } = require('node:events')

async function verify() {
  const { app, BrowserWindow, dialog, net } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  const previews = process.env.KOTOBUN_HELP_PREVIEWS
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  assert.match(path.basename(root), /^kotobun-help-/)
  app.getVersion = () => require('../package.json').version
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(root, '01.mp4')] })
  await import('../out/main/index.js')
  await app.whenReady()
  const win = BrowserWindow.getAllWindows()[0]
  const wc = win.webContents
  let uploads = 0
  const fetch = net.fetch.bind(net)
  net.fetch = (url, opts) => {
    if (opts?.method !== 'POST') return fetch(url, opts)
    uploads++
    throw Error('This test never sends feedback')
  }
  const js = code => wc.executeJavaScript(code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  async function wait(code) {
    for (let i = 0; i < 400; i++) {
      if (wc.getURL().startsWith('app://') && !wc.isLoadingMainFrame() && await js(code)) return
      await sleep(60)
    }
    throw Error('Timed out waiting for ' + code + ' — ' + await js('document.body.innerText.slice(-360)'))
  }
  const see = selector => wait(el(selector) + '?.offsetWidth')
  async function click(selector) {
    await wait(el(selector) + '?.offsetWidth && !' + el(selector) + '.disabled')
    await js(el(selector) + '.click()')
  }
  const search = text => js('(() => { const input = ' + el('.help-center input[aria-label=搜索教程]') +
    ';input.value = ' + JSON.stringify(text) + ';input.dispatchEvent(new Event("input", { bubbles:true })) })()')
  async function shot(name) {
    await sleep(300)
    const fits = await js('Array.from(document.querySelectorAll(".help-center[open], .help-center .scroller"), node => {' +
      'const b = node.getBoundingClientRect();return b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight + 1 && ' +
      'b.right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1 })')
    assert.ok(fits.length && fits.every(Boolean), name + ' overflow')
    if (previews) {
      fs.mkdirSync(previews, { recursive: true })
      // Windows 调整窗口尺寸时，合成器可能还没提交第一帧。
      const frame = await wc.capturePage().catch(async error => {
        if (!String(error).includes('UnknownVizError')) throw error
        await sleep(500)
        return wc.capturePage()
      })
      assert.ok(!frame.isEmpty())
      fs.writeFileSync(path.join(previews, name + '.png'), frame.toPNG())
    }
    console.log('OK', name)
  }
  async function key(key, windowsVirtualKeyCode) {
    wc.debugger.attach('1.3')
    try {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode })
      }
    } finally {
      wc.debugger.detach()
    }
  }
  const closed = () => wait('!document.querySelector(".help-center[open]")')
  async function open() {
    await click('.help-link')
    await see('.help-center[open] [data-topic=import]')
  }
  await see('.home')
  win.setContentSize(1300, 840)
  await sleep(400)
  assert.equal(await js('!!document.querySelector(".welcome[open], .coach, .help-center[open]")'), false)
  await open()
  await shot('catalog')
  await search('遮不全')
  await see('[data-topic=mask]')
  assert.equal(await js('!!document.querySelector("[data-topic=import]")'), false)
  await search('no-match-987654')
  await click('.help-center .empty button')
  await click('.help-center .filters button:nth-child(2)')
  assert.equal(await js('!!document.querySelector("[data-topic=mask]")'), false)
  await click('[data-topic=lookup]')
  await click('.help-center .steps li:nth-child(3) button')
  await see('.help-center .steps li:nth-child(3) button[aria-current=step]')
  await see('.help-center .controls .play[aria-label=继续演示]')
  await shot('lookup')
  await click('.help-center .controls .play')
  await see('.help-center .controls .play[aria-label=暂停演示]')
  await see('.help-center .steps li:first-child button[aria-current=step]')
  await click('.help-center .controls .play')
  await click('.help-center .mark')
  await wait(el('.help-center progress') + '.value === 1')
  await click('.help-center .back')
  await see('[data-topic=lookup] .learned')
  await click('[data-topic=import]')
  await click('.help-center .next')
  await wait(el('.help-center .detail h2') + '.textContent.includes("字幕")')
  await click('.help-center .tabs button:last-child')
  await click('.feedback .inspect')
  await see('.feedback .preview summary')
  await shot('feedback')
  await click('.feedback .preview summary')
  await see('.feedback pre')
  assert.match(await js(el('.feedback pre') + '.textContent'), /KotoBun/)
  await click('.help-center .tabs button:first-child')
  await see('.help-center .detail')
  await click('.help-center .tabs button:last-child')
  await see('.feedback pre')
  assert.equal(uploads, 0)
  await key('Escape', 27)
  await closed()
  await see('.home')
  const loaded = once(wc, 'did-finish-load')
  wc.reload()
  await loaded
  await see('.home')
  await closed()
  await click('.theme-switch')
  await wait('document.documentElement.dataset.theme === "dark"')
  win.setContentSize(900, 600)
  await open()
  await see('[data-topic=lookup] .learned')
  assert.equal(await js(el('.help-center progress') + '.value'), 1)
  await shot('compact')
  await click('[data-topic=mask]')
  await click('.help-center .steps li:nth-child(2) button')
  await shot('mask')
  await click('.help-center [aria-label=关闭帮助]')
  await closed()

  // Esc and Tab must reach the dialog without closing the player's subtitle panel.
  assert.equal(await js('window.api.library.add("files")'), true)
  await click('.nav-links button:nth-child(2)')
  await click('.episode[title="01.mp4"]')
  await wait('document.querySelector(".stage video")?.readyState >= 2')
  await click('.player-bar .panel-toggle')
  await see('.capsule [role=tab]')
  await js('Array.from(document.querySelectorAll(".capsule [role=tab]")).find(t => t.textContent.trim() === "加载字幕").click()')
  await see('.subtitle-actions button')
  await js('document.querySelector(".stage video").play()')
  await wait('!document.querySelector(".stage video").paused')
  await open()
  await wait('document.querySelector(".stage video").paused')
  const pausedAt = await js('document.querySelector(".stage video").currentTime')
  await click('[data-topic=import]')
  await key('Tab', 9)
  await see('.subtitle-actions button')
  await key('Escape', 27)
  await closed()
  await see('.subtitle-actions button')
  assert.equal(await js('document.querySelector(".stage video").paused'), true)
  assert.equal(await js('document.querySelector(".stage video").currentTime'), pausedAt)
  assert.equal(uploads, 0)
  console.log('OK tutorials, saved progress, local feedback, theme, player keyboard isolation')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-help-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA: root, KOTOBUN_HELP_PREVIEWS: process.argv[2] || '' }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const shared = path.join(__dirname, '../.local/public-media/sample-video.mp4')
    fs.copyFileSync(fs.existsSync(shared) ? shared : path.join(__dirname, '../samples/sample-video.mp4'), path.join(root, '01.mp4'))
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 120000, windowsHide: true })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-help-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 })
  }
}
