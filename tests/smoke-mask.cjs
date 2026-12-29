// node tests/smoke-mask.cjs [video] [seconds] [preview directory]
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.MASK_VIDEO] })
  await import('../out/main/index.js')
  async function until(check) {
    for (let i = 0; i < 250; i++) {
      const value = await check()
      if (value) return value
      await wait(80)
    }
    throw Error('Timeout ' + check)
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code)
  const key = (key, action = 'keydown') => js('document.body.dispatchEvent(new KeyboardEvent(' +
    JSON.stringify(action) + ', {key:' + JSON.stringify(key) + ', bubbles:true, cancelable:true}))')
  await until(() => js('!!document.querySelector(".home button.import")'))
  await js('localStorage.setItem("subtrainer.settings.v3", JSON.stringify({coverEnabled:true, origReveal:true, origJaMode:"show"}))')
  const ready = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await ready
  await until(() => js('!!document.querySelector(".home button.import")'))
  await js('document.querySelector(".home button.import").click()')
  await until(() => js('!!document.querySelector(".episode")'))
  await js('document.querySelector(".episode").click()')
  await until(() => js('document.querySelector("video")?.readyState >= 2'))
  await js('document.querySelector("video").pause()')
  await js('document.querySelector("video").currentTime=' + Number(process.env.MASK_TIME))
  await until(() => js('!document.querySelector("video").seeking'))
  const shot = async name => {
    await wait(250)
    const image = await win.webContents.capturePage()
    if (process.env.MASK_PREVIEW) {
      fs.mkdirSync(process.env.MASK_PREVIEW, { recursive: true })
      fs.writeFileSync(path.join(process.env.MASK_PREVIEW, name + '.png'), image.toPNG())
    }
    return image
  }
  for (const [width, height] of [[1400, 900], [940, 620]]) {
    win.setContentSize(width, height)
    await wait(300)
    const rect = await js('document.querySelector(".mask.blur").getBoundingClientRect().toJSON()')
    const hit = { x: Math.ceil(rect.left + 2), y: Math.round(rect.top + rect.height / 2) }
    assert.ok(await js('document.elementFromPoint(' + hit.x + ',' + hit.y + ').matches(".shield")'))
    assert.equal(await js('getComputedStyle(document.querySelector(".mask.blur")).backgroundColor'), 'rgba(0, 0, 0, 0)')
    const masked = await shot('blur-' + width)
    await key('Shift')
    assert.ok(await js('!!document.querySelector(".shield.open")'))
    const revealed = await shot('original-' + width)
    const scale = masked.getSize().width / await js('innerWidth')
    const strip = (image, y, h) => image.crop({
      x: Math.ceil((rect.left + rect.width * 0.2) * scale),
      y: Math.ceil(y * scale), width: Math.floor(rect.width * 0.6 * scale), height: Math.floor(h * scale)
    }).toBitmap()
    const same = (y, h) => strip(masked, y, h).equals(strip(revealed, y, h))
    assert.ok(!same(rect.top + rect.height * 0.25, rect.height / 2), 'missing blur')
    assert.ok(same(rect.bottom + 2, rect.height / 2), 'blur affected the line below')
    await key('Shift', 'keyup')
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...hit, button: 'left', clickCount: 1 })
    await wait(180)
    assert.ok(await js('document.querySelector("video").paused'))
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 20, y: 100 })
    await key('j')
    await until(() => js('document.querySelectorAll(".mask-root .mask.blur").length === 2'))
    await shot('both-' + width)
    await key('j')
    await key('j')
    await until(() => js('document.querySelectorAll(".mask-root .mask.blur").length === 1'))
    console.log('Mask passed', width, rect)
  }
  await key('Tab')
  await until(() => js('!!document.querySelector(".mask.adjusting .tag")'))
  const guides = () => js('Array.from(document.querySelectorAll(".mask.adjusting"), n => n.getBoundingClientRect().toJSON())')
  const before = await guides()
  await js('document.querySelector(".widen-mask").click()')
  const after = await guides()
  assert.ok(after[0].width > before[0].width)
  for (const [i, line] of after.entries()) {
    assert.equal(line.top, before[i].top)
    assert.equal(line.height, before[i].height)
  }
  await key('Tab')
  await until(() => js('!!document.querySelector(".mask.blur:not(.adjusting)")'))
  assert.equal(await js('getComputedStyle(document.querySelector(".mask.blur")).getPropertyValue("--fade-left")'), '0px')
  await key('c')
  assert.ok(await js('!!document.querySelector(".mask.hide.shield")'))
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'subtrainer-mask-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA: profile, MASK_TIME: process.argv[3] || '1' }
    env.MASK_VIDEO = path.resolve(process.argv[2] || path.join(__dirname, '../samples/sample-video.mp4'))
    if (process.argv[4]) env.MASK_PREVIEW = path.resolve(process.argv[4])
    delete env.ELECTRON_RUN_AS_NODE
    const run = require('node:child_process').spawnSync(require('electron'), [__filename],
      { env, stdio: 'inherit', timeout: 60000, windowsHide: true })
    assert.equal(run.status, 0, String(run.error ?? run.status))
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
