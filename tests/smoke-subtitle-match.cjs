// npm.cmd run build 后运行 node tests/smoke-subtitle-match.cjs。只用项目样片与临时档案。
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
  assert.match(path.basename(root), /^kotobun-companions-/)
  const folder = path.join(root, '第一季')
  const first = process.env.KOTOBUN_COMPANIONS_PHASE === 'start'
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

  await button('视频库')
  if (first) await button('添加文件夹')
  const auto = '.episode[title="晴空01.mp4"]'
  const multi = '.episode[title="晴空02.mp4"]'
  await wait(el(multi) + '?.offsetWidth')
  const pending = el(multi + ' .subtitle-pending')
  const picker = el('.companion-picker')
  const loaded = el('.subtitle-source')
  const files = () => js('Array.from(document.querySelectorAll(".subtitle-files .fname"), n => n.textContent.trim()).sort()')
  if (first) {
    assert.ok(await js('!!' + pending))
    assert.ok(await js(el(auto) + '.textContent.includes("外挂字幕")'))
    await click(auto)
    await ready('晴空01.mp4')
    await tab('加载字幕')
    await button('只用遮罩')
    assert.ok(!await js(loaded + ' || ' + picker))
    await button('加载查词字幕')
    await wait(loaded + '?.textContent.includes("外挂字幕")')
    assert.deepEqual(await files(), ['Subs/EP01.zh.srt', '晴空 第01集_日文.srt'])
    assert.match(await js(loaded + '.innerText'), /6 句/)
    await button('视频库')
    await wait(el(multi) + '?.offsetWidth')
  } else assert.ok(!await js('!!' + pending))
  await click(multi)
  await ready('晴空02.mp4')
  await tab('加载字幕')
  if (first) {
    await button('加载查词字幕')
    await wait(picker + '?.offsetWidth')
    assert.ok(!await js(loaded + ' || document.querySelector(".subtitle-actions progress")'))
    assert.equal(await js(picker + '.querySelectorAll("input").length'), 2)
    await click('.companion-list input[value="晴空02.ja.srt"]')
    await click('.apply-companions')
    await wait(loaded + '?.offsetWidth')
    assert.deepEqual(await files(), ['晴空02.ja.srt'])
    await button('重选外挂字幕')
    await click('.companion-list input[value="晴空02.ja.srt"]')
    await click('.companion-list input[value="晴空02.jpn.srt"]')
    await click('.apply-companions')
  }
  await wait(el('.reselect-companions') + '?.offsetWidth && ' + loaded + '?.offsetWidth')
  assert.deepEqual(await files(), ['晴空02.jpn.srt'])
  assert.ok(!fs.existsSync(path.join(profile, 'subtitles')))
  console.log(first ? '通过双语匹配、遮罩模式、选择及重选' : '通过重启恢复分集选择')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-companions-'))
  try {
    const profile = path.join(root, 'profile')
    const folder = path.join(root, '第一季')
    fs.mkdirSync(profile)

    fs.mkdirSync(path.join(folder, 'Subs'), { recursive: true })
    const sample = (src, dest) => fs.copyFileSync(path.join(__dirname, '../samples', src), path.join(folder, dest))
    for (const video of ['晴空01.mp4', '晴空02.mp4']) sample('sample-video.mp4', video)
    for (const file of ['晴空 第01集_日文.srt', '晴空02.ja.srt', '晴空02.jpn.srt']) sample('sample-ja.srt', file)
    sample('sample-zh.srt', 'Subs/EP01.zh.srt')
    for (const phase of ['start', 'restart']) {
      const env = { ...process.env, SUBTRAINER_USER_DATA: profile, KOTOBUN_COMPANIONS_PHASE: phase }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      const run = spawnSync(require('electron'), [__filename], { env, windowsHide: true, timeout: 90000, encoding: 'utf8' })
      if (run.stdout) console.log(run.stdout.trim())
      if (run.stderr) console.error(run.stderr.trim())
      assert.equal(run.status, 0, phase + ' ' + String(run.error ?? run.signal ?? run.status))
    }
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-companions-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
