// npm.cmd run build 后运行 node tests/smoke-progressive.cjs。仅使用临时样片、临时档案和入门词典。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const videos = ['01.mp4', '02.mp4']

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-progressive-/)
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: videos.map(name => path.join(root, name)) })
  await import('../out/main/index.js')

  async function until(fn, label, timeout = 15000) {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const result = await fn()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    throw Error('等待超时，未出现' + label)
  }

  const win = await until(() => BrowserWindow.getAllWindows()[0], '主窗口')
  const js = code => win.webContents.executeJavaScript(code)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const wait = (code, label, timeout) => until(() => js(code), label, timeout)
  const visible = selector => wait(el(selector) + '?.offsetWidth', selector)
  async function click(selector) {
    await visible(selector)
    await js(el(selector) + '.click()')
  }
  async function button(label) {
    const target = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && !b.disabled && b.textContent.trim() === ' + JSON.stringify(label) + ')'
    await wait('!!' + target, label)
    await js(target + '.click()')
  }
  const cache = path.join(root, 'subtitles')
  const completed = () => fs.readdirSync(cache, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(cache, d.name, 'result.json'))).length
  const count = 'document.querySelectorAll(".side .list .item .ja").length'
  const intervals = 'Array.from(document.querySelectorAll(".subtitle-buffer .buffer-range"), el => [Number(el.dataset.start), Number(el.dataset.end)])'
  async function seek(seconds) {
    await js('(() => {const bar = document.querySelector(".player-bar input.seek"); bar.value = ' + seconds +
      '; bar.dispatchEvent(new Event("input", {bubbles:true}))})()')
    await wait('Math.abs(document.querySelector("video").currentTime - ' + seconds + ') < 0.1', '播放定位')
  }
  async function openPanel() {
    if (!await js('!!document.querySelector(".panel")')) await click('.player-bar .panel-toggle')
    await button('加载字幕')
    await visible('.subtitle-actions')
  }
  async function switchTo(name) {
    await click('.library-open')
    await click('.picker-video[title="' + name + '"]')
    await wait('document.querySelector(".library-open").title === ' + JSON.stringify(name) +
      ' && document.querySelector("video").readyState >= 2', name)
    await openPanel()
  }
  async function waitForStatus(selector, expected) {
    await until(async () => {
      const status = await js('document.querySelector(".subtitle-actions")?.innerText')
      assert.doesNotMatch(status || '', /失败|已中断|画面中未识别到/)
      const value = await js(el(selector) + '?.textContent.trim()')
      return expected ? value === expected : value
    }, expected ?? selector, 240000)
  }
  async function start(position) {
    await button('加载查词字幕')
    await visible('.subtitle-actions progress')
    await waitForStatus('.subtitle-partial')
    if (position === undefined) {
      await wait('!!document.querySelector(".player-bar .cue-controls")', '首句字幕', 30000)
    } else {
      // 补扫后区间会从 0 开始。首批结果出现时同时检查面板和时间轴。
      const active = 'document.querySelector(".subtitle-actions progress")?.offsetWidth'
      const status = 'document.querySelector(".subtitle-partial")?.textContent.includes("已扫描")'
      await wait(active + ' && ' + status + ' && ' + intervals +
        '.some(([a,b]) => a > 15 && a <= ' + position + ' && b > ' + position + ')',
        '从播放位置开始识别', 20000)
    }
    console.log('首批字幕', await js(el('.subtitle-actions') + '.innerText'), '已完成集数', completed())
  }

  await click('.first-lookup .starter-install')
  await visible('.first-lookup .token')
  await click('.home button.import')
  await click('.episode[title="01.mp4"]')
  await wait('document.querySelector("video")?.readyState >= 2', '首帧')
  await openPanel()
  await visible('.panel .status.ready')
  await start()
  await click('.capsule .close') // 关闭位置调整示例，确认查到的词来自真实视频。
  await click('.side-open')
  const row = 'Array.from(document.querySelectorAll(".side .list .item")).find(c => c.querySelector(".ja")?.textContent.includes("天気"))'
  await wait('!!' + row, '首批日语字幕')
  console.log('定位「天気」时的句数', await js(count), '已完成集数', completed())
  await js(row + '.querySelector(".seek").click()')
  const token = 'Array.from(document.querySelectorAll(".overlay .ja .tok.clickable")).find(t => {' +
    'const copy = t.cloneNode(true); copy.querySelectorAll("rt").forEach(rt => rt.remove()); return copy.textContent.trim() === "天気" })'
  await wait('!!' + token, '天気分词')
  await js(token + '.click()')
  const word = 'document.querySelector(".popup .word")?.textContent.trim()'
  await wait(word + '?.includes("天気") && document.querySelector(".popup .results .dict")?.textContent.includes("天气")', '入门词典释义')
  assert.equal(completed(), 0, '整集完成前就应能查到中文释义')
  const firstBatch = await js(count)
  assert.ok(firstBatch > 0)
  await wait(count + ' > ' + firstBatch, '查词时新识别的句子', 30000)
  assert.match(await js(word), /天気/)
  assert.equal(await js('document.querySelector("video").paused'), true)
  assert.equal(completed(), 0)
  console.log('已在整集识别前查到「天気」的释义，查词时句子数从', firstBatch, '增加到', await js(count))

  await click('.popup .close')
  await seek(164.3)
  await wait(intervals + '.some(([a,b]) => a > 150 && a <= 164.3 && b > 164.3) && !!' + token,
    '跳转位置优先出现「天気」', 45000)
  const slices = await js(intervals)
  assert.ok(slices.some(([a,b]) => a === 0 && b > 0), '跳转后保留开头')
  assert.ok(!slices.some(([a,b]) => a <= 128 && b > 128), '不能把空隙涂成已扫描')
  assert.equal(completed(), 0)
  console.log('定位 164.3 秒后已可查词，保留之前的进度', slices)
  await button('首页')
  await click('.task[data-state=running] .task-toggle:enabled')
  await visible('.task[data-state=paused] .task-toggle:enabled')
  await click('nav .study-link')
  const pausedBatch = await js(count)
  assert.ok(pausedBatch > firstBatch)
  await switchTo(videos[1])
  await button('只用遮罩')
  assert.equal(await js(count), 0)
  assert.equal(await js('!!document.querySelector(".subtitle-partial, .subtitle-actions progress")'), false)
  await switchTo(videos[0])
  await visible('.subtitle-partial')
  await wait('document.querySelector(".subtitle-status")?.textContent.includes("已暂停")', '暂停状态')
  assert.equal(await js(count), pausedBatch, '暂停后切回本集应恢复已有字幕')
  assert.ok(await js(intervals + '.length >= 2'), '恢复分段进度')
  assert.equal(completed(), 0)
  await button('首页')
  await click('.task[data-state=paused] .task-toggle:enabled')
  await click('nav .study-link')
  await openPanel()
  await waitForStatus('.subtitle-status', '画面字幕已识别并加载')
  assert.equal(completed(), 1)
  assert.equal(await js('!!document.querySelector(".subtitle-partial, .subtitle-actions progress")'), false)
  assert.match(await js(el('.subtitle-source') + '.textContent'), /画面识别 OCR/)
  assert.ok(await js(count) > pausedBatch)
  assert.equal(await js(intervals + '.length'), 0)
  await seek(128.3)
  await click('.capsule .close')
  await wait('!!' + token, '补扫后中段可查词')
  console.log('暂停时保留字幕，切集隔离，继续任务后完整字幕已加载')

  await switchTo(videos[1])
  await seek(24.3)
  await start(24.3)
  assert.equal(completed(), 1)
  const manual = '手動で入力しました。'
  const srt = '1\n00:00:00,000 --> 00:00:03,000\n' + manual + '\n'
  await js('(() => { const input = document.querySelector(".panel input[type=file][accept*=srt]");' +
    'const data = new DataTransfer(); data.items.add(new File([' + JSON.stringify(srt) + '], "补录.ja.srt"));' +
    'input.files = data.files; input.dispatchEvent(new Event("change", { bubbles: true })) })()')
  await wait('document.querySelector(".subtitle-source")?.textContent.includes("手动导入")', '手动字幕')
  assert.equal(await js(intervals + '.length'), 0, '手动导入后隐藏进度条识别区间')
  assert.equal(completed(), 1, '手动字幕要能在识别期间生效')
  await waitForStatus('.subtitle-status', '已保留手动导入的字幕')
  assert.equal(completed(), 2)
  if (!await js('document.querySelector(".side .list")?.offsetWidth')) {
    if (await js('document.querySelector(".capsule .close")?.offsetWidth')) await click('.capsule .close')
    await click('.side-open')
  }
  await visible('.side .list .item .ja')
  assert.equal(await js(count), 1)
  assert.equal(await js(el('.side .list .item .ja') + '.textContent'), manual)
  assert.equal(await js('!!document.querySelector(".subtitle-partial")'), false)
  console.log('手动导入优先，后台完成后仍展示手动字幕')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-progressive-'))
  try {
    const python = process.env.SUBTRAINER_PYTHON || path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    const fixture = [
      'import importlib.util, pathlib, sys',
      'spec = importlib.util.spec_from_file_location("fixture", sys.argv[1])',
      'fixture = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(fixture)',
      'for filename, duration in zip(sys.argv[2:], (200, 48)):',
      '    fixture.DURATION = duration',
      '    fixture.make_clip(pathlib.Path(filename))',
    ].join('\n')
    execFileSync(python, ['-B', '-X', 'utf8', '-c', fixture, path.join(__dirname, 'smoke-ocr-resume.py'),
      ...videos.map(name => path.join(root, name))])
    const env = { ...process.env, SUBTRAINER_USER_DATA: root, SUBTRAINER_PYTHON: python }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 420000 })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-progressive-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
