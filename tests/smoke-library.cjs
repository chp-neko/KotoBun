// 先 npm run build，再 node tests/smoke-library.cjs。两次 Electron 启动共用临时档案。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

async function smoke() {
  const { app, BrowserWindow, dialog } = require('electron')
  const dir = process.env.SUBTRAINER_USER_DATA
  const season = path.join(dir, '剧集')
  const aiMessages = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (url !== 'http://127.0.0.1:11434/v1/chat/completions') return originalFetch(url, init)
    aiMessages.push(JSON.parse(init.body).messages)
    return Response.json({ choices: [{ message: { content: '测试回答 ' + aiMessages.length } }] })
  }
  dialog.showOpenDialog = async (...args) => {
    assert.ok(args.at(-1).properties.includes('openFile'))
    return { canceled: false, filePaths: ['01.mp4', '02.mp4', '03.mp4'].map(name => path.join(season, name)) }
  }
  await import('../out/main/index.js')
  const until = async (fn) => {
    for (let i = 0; i < 1200; i++) {
      const result = await fn()
      if (result) return result
      await new Promise(r => setTimeout(r, 100))
    }
    throw new Error('等待界面超时：' + fn.toString())
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = code => win.webContents.executeJavaScript(code).catch(error => {
    throw new Error(code + ': ' + error.message)
  })
  const click = text => js('Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && b.textContent.trim() === ' + JSON.stringify(text) + ').click()')
  const correctedJa = 'あしたははれです。'
  const correctedZh = '明天会放晴。'
  const firstRow = 'document.querySelector(".list .item")'
  const hasCorrections = () => js(`${firstRow}?.querySelector(".ja")?.textContent === ${JSON.stringify(correctedJa)}
    && ${firstRow}?.querySelector(".zh")?.textContent === ${JSON.stringify(correctedZh)}`)
  const waitForEpisode = name => until(() => js(
    `document.querySelector('.stage-tools .library-open')?.title === ${JSON.stringify(name)}`
  ))
  const toggleWithTab = () => js('document.body.dispatchEvent(new KeyboardEvent("keydown", {key: "Tab", bubbles: true, cancelable: true}))')
  const openSubtitleSettings = async () => {
    if (!await js('!!document.querySelector(".panel")?.offsetWidth')) await toggleWithTab()
    await until(() => js('!!document.querySelector(".panel")?.offsetWidth'))
    await click('加载字幕')
  }
  const openInStudy = async name => {
    await js('document.querySelector(".library-open").click()')
    const selector = '.picker-video[title="' + name + '"]'
    await until(() => js('!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth'))
    await js('document.querySelector(' + JSON.stringify(selector) + ').click()')
    await waitForEpisode(name)
    await until(() => js('!document.querySelector(".panel")?.offsetWidth'))
  }
  const closeWord = () => js('document.querySelector(".popup .close").click()')
  const lookupWord = () => js('document.querySelector(".popup .word")?.textContent.trim()')
  const dragText = async (first, last, dx = 0) => {
    // 关闭侧栏后要等字幕层按新的画面宽度完成布局，再量取字符坐标。
    await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))')
    const glyphs = await js(`(() => {
      const walker = document.createTreeWalker(document.querySelector('.overlay .line.ja'), NodeFilter.SHOW_TEXT)
      const points = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement.closest('rt')) continue
        for (let i = 0; i < n.length; i++) {
          const r = document.createRange()
          r.setStart(n, i)
          r.setEnd(n, i + 1)
          const b = r.getBoundingClientRect()
          points.push({x: Math.round(b.x + b.width/2), y: Math.round(b.y + b.height/2)})
        }
      }
      return points
    })()`)
    const end = { x: glyphs[last].x + dx, y: glyphs[last].y }
    const send = (type, point) => win.webContents.sendInputEvent({ type, ...point, button:'left', clickCount:1 })
    win.webContents.sendInputEvent({ type:'mouseMove', ...glyphs[first] })
    send('mouseDown', glyphs[first])
    win.webContents.sendInputEvent({ type:'mouseMove', ...end, modifiers:['leftButtonDown'] })
    send('mouseUp', end)
    for (let i = 0; i < 30 && !await lookupWord(); i++) await new Promise(r => setTimeout(r, 50))
    assert.ok(await lookupWord(), '拖选未打开面板，起点 ' + JSON.stringify(glyphs[first]) + '，终点 ' + JSON.stringify(end))
    assert.equal(await js('document.querySelector("video").paused'), true)
  }
  const selectSentence = async () => {
    win.focus()
    await dragText(0, correctedJa.length - 1)
    assert.equal(await lookupWord(), correctedJa)
  }
  const reopenChat = async (turnCount, requestCount) => {
    await click('问这句')
    await until(() => js('!!document.querySelector(".chat textarea:enabled")'))
    const turns = await js(`Array.from(document.querySelectorAll('.chat article'), el =>
      [el.querySelector('strong').textContent, el.querySelector('p').textContent])`)
    assert.deepEqual(turns, [
      ['这里什么意思', '测试回答 1'],
      ['为什么这么说', '测试回答 2'],
      ['换个说法', '测试回答 3'],
    ].slice(0, turnCount))
    assert.equal(aiMessages.length, requestCount, '恢复问答时不应请求模型')
  }
  await until(() => js('!!document.querySelector("nav button")'))
  if (process.env.SUBTRAINER_SMOKE_PHASE === '1') {
    assert.equal(await js('document.body.innerText.includes("夜蓝")'), false)
    await js('document.querySelector(".home button.import").click()')
  } else {
    await until(() => js('document.querySelector(".hero img")?.naturalWidth'))
    await click('视频库')
  }
  await until(() => js('document.querySelectorAll(".episode").length === 3'))
  assert.equal(await js('document.querySelectorAll(".page details.folder").length'), 1)
  await js('document.querySelector(".page details.folder > summary").click()')
  assert.equal(await js('document.querySelector(".page details.folder").open'), false)
  await js('document.querySelector(".page details.folder > summary").click()')
  const firstName = process.env.SUBTRAINER_SMOKE_PHASE === '1' ? '01.mp4' : '01-重新命名.mp4'
  assert.equal(await js('document.querySelector(".episode").title'), firstName)
  assert.equal(await js('document.querySelector(".episode .filename").textContent.trim()'), firstName.slice(0, -4))
  await js('document.querySelector(".episode").click()')
  await waitForEpisode(firstName)
  assert.equal(await js('!!document.querySelector(".panel")?.offsetWidth'), false)
  assert.equal(await js('!!document.querySelector(".list .ja")'), false)
  await openSubtitleSettings()
  if (process.env.SUBTRAINER_SMOKE_PHASE === '1') await click('加载查词字幕')
  await until(() => js('!!document.querySelector("button[title=展开句子列表]")'))
  await until(() => js('document.querySelector(".subtitle-source")?.textContent.includes("外挂字幕")'))
  assert.equal(await js('!!document.querySelector(".side .list")'), false)
  await click('句子列表')
  await until(() => js('document.querySelector(".list .ja") && document.querySelector("video").readyState >= 2'))
  await toggleWithTab()
  await until(() => js('!document.querySelector(".panel")?.offsetWidth'))
  if (process.env.SUBTRAINER_SMOKE_PHASE === '1') {
    await click('语法库')
    await until(() => js('document.querySelector(".collection aside")?.textContent.includes("～てみてください")'))
    const chooseLevel = value => js('(() => { const field = document.querySelector(".level-filter select"); field.value=' + JSON.stringify(value) + '; field.dispatchEvent(new Event("change")) })()')
    await chooseLevel('N1')
    await until(() => js('!document.querySelector(".term-list button")'))
    await chooseLevel('N4')
    await until(() => js('document.querySelector(".collection aside")?.textContent.includes("～てみてください")'))
    await chooseLevel('全部')
    await click('生词库')
    await until(() => js('document.querySelector(".collection")?.textContent.includes("暂无收藏")'))
    await js('document.querySelector("nav .study-link").click()')
    const edit = () => js(firstRow + '.querySelector("[data-edit-id]").click()')
    const fill = async (lang, value) => {
      await js(`{ const field = document.querySelector('textarea[lang="${lang}"]')
        field.value = ${JSON.stringify(value)}
        field.dispatchEvent(new Event('input', {bubbles: true})) }`)
    }
    const original = await js(firstRow + '.querySelector(".ja").textContent')
    await edit()
    await js('document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown", {key: " ", bubbles: true, cancelable: true}))')
    assert.equal(await js('document.querySelector("video").paused'), true)
    await fill('ja', '取り消し')
    await click('取消')
    assert.equal(await js(firstRow + '.querySelector(".ja").textContent'), original)
    await edit()
    await fill('ja', correctedJa)
    await fill('zh', correctedZh)
    await click('保存')
    await until(hasCorrections)
    await js(firstRow + '.querySelector(".seek").click()')
    const beforeReplay = await js('document.querySelector("video").currentTime')
    await until(() => js('document.querySelector(".overlay")?.textContent.includes(' + JSON.stringify(correctedZh) + ')'))
    assert.ok(await js('document.querySelector(".overlay").textContent.includes(' + JSON.stringify(correctedJa) + ')'))
    // Select a phrase from the actual subtitle and keep its episode and time on reload.
    win.focus()
    await dragText(1, 3)
    assert.equal(await lookupWord(), correctedJa.slice(1,4))
    await closeWord()
    await dragText(6, 3)
    assert.equal(await lookupWord(), correctedJa.slice(3,7))
    await closeWord()
    await dragText(2, correctedJa.length - 1, 50)
    assert.equal(await lookupWord(), correctedJa.slice(2))
    await closeWord()
    await js('document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"s",bubbles:true}))')
    assert.equal(await lookupWord(), undefined)
    assert.equal(await js('!!document.querySelector(".select-sentence")'), false)
    await dragText(0, correctedJa.length - 1)
    assert.equal(await lookupWord(), correctedJa)
    assert.equal(await js('getSelection().toString().trim()'), correctedJa)
    console.log('通过：正反向划词、移出字幕松手、拖选全句和移除 S 快捷键')
    assert.equal(await js('!!document.querySelector(".collect input")'), false)
    await click('调整词条')
    const changeField = (label, value) => js(`{
      const field = document.querySelector('.collect input[aria-label="' + ${JSON.stringify(label)} + '"]')
      field.value = ${JSON.stringify(value)}
      field.dispatchEvent(new Event('input', { bubbles:true }))
    }`)
    await changeField('收藏词条', 's')
    await changeField('此处释义', '测试释义')
    await until(() => js('document.querySelector(".popup .word").textContent.trim() === "s" && !!document.querySelector(".collect button.primary:enabled")'))
    await click('加入生词库')
    await until(() => js('!!document.querySelector(".collect button.primary:disabled")'))
    await changeField('此处释义', 'gj')
    await click('保存释义')
    await until(() => js('!!document.querySelector(".collect button.primary:disabled")'))
    await changeField('收藏词条', 'x')
    await changeField('收藏词条', 's')
    assert.equal(await js('document.querySelector(".collect input[aria-label=此处释义]").value'), 'gj')
    await click('问这句')
    await until(() => js('!!document.querySelector(".chat form button[type=submit]:enabled")'))
    await click('保存设置')
    await until(() => js('!!document.querySelector(".chat textarea")'))
    assert.equal(aiMessages.length, 0)
    await click('这里什么意思')
    await until(() => js('document.querySelector(".chat article")?.textContent.includes("测试回答 1")'))
    const sent = JSON.parse(aiMessages[0][1].content.split('\n')[0])
    assert.equal(sent.当前台词, correctedJa)
    assert.deepEqual(sent.后文, [])
    await click('为什么这么说')
    await until(() => js('document.querySelector(".chat")?.textContent.includes("测试回答 2")'))
    assert.equal(aiMessages[1][2].content, '测试回答 1')
    await click('保存到我的释义')
    await until(() => js('!!document.querySelector(".chat article button:disabled")'))
    assert.equal(await js('document.querySelector(".chat").scrollWidth <= document.querySelector(".chat").clientWidth'), true)
    await js('document.querySelector(".popup .back").click()')
    assert.equal(await js('document.querySelector(".collect input[aria-label=此处释义]").value'), 'gj')
    await reopenChat(2, 2)
    await closeWord()
    await dragText(1, 3)
    await reopenChat(0, 2)
    await closeWord()
    await selectSentence()
    await reopenChat(2, 2)
    await click('换个说法')
    await until(() => js('document.querySelector(".chat article:last-child p")?.textContent === "测试回答 3"'))
    assert.equal(aiMessages.length, 3)
    assert.deepEqual(aiMessages[2], [
      ...aiMessages[0],
      { role: 'assistant', content: '测试回答 1' },
      { role: 'user', content: '为什么这么说' },
      { role: 'assistant', content: '测试回答 2' },
      { role: 'user', content: '换个说法' },
    ])
    await closeWord()
    console.log('通过：返回和重新划选后恢复两轮问答，追问携带完整历史')
    await click('生词库')
    await until(() => js('document.querySelector(".collection .dialogue")?.textContent.includes(' + JSON.stringify(correctedJa) + ')'))
    assert.equal(await js('document.querySelector(".collection .personal-meaning")?.textContent'), '我的释义gj')
    assert.equal(await js('document.querySelector(".ai-note p")?.textContent'), '测试回答 1')
    assert.equal(await js('document.querySelectorAll(".collection .term-list button").length'), 1)
    await chooseLevel('N5')
    await until(() => js('!document.querySelector(".collection .dialogue")'))
    await chooseLevel('未分级')
    await until(() => js('!!document.querySelector(".collection .dialogue")'))
    await js('document.querySelector(".collection .clip-play").click()')
    await until(() => js('document.querySelector(".collection .clip-play").getAttribute("aria-label").startsWith("停止原声")'))
    await until(() => js('document.querySelector(".collection .clip-play").getAttribute("aria-label").startsWith("播放原声")'))
    assert.equal(await js('document.querySelector(".collection [role=alert]")?.textContent'), undefined)
    assert.equal(await js('document.querySelector("video").currentTime'), beforeReplay)
    await js('document.querySelector("nav .study-link").click()')
    const grammarRow = 'Array.from(document.querySelectorAll(".grammar-list > div")).find(el => el.querySelector("strong")?.textContent === "てみてください")'
    await until(() => js('!!(' + grammarRow + ')'))
    await js(grammarRow + '.querySelector("button").click()')
    await until(() => js(grammarRow + '.querySelector("button").disabled'))
    await click('语法库')
    await js('document.querySelector(".collection input[type=checkbox]").click()')
    await until(() => js('document.querySelector(".collection .dialogue")?.textContent.includes("食べてみてください")'))
    await js('document.querySelector("nav .study-link").click()')
  } else {
    assert.equal(await hasCorrections(), true)
    await click('生词库')
    await until(() => js('document.querySelector(".video-filter select")?.value.includes("01-重新命名.mp4") && !!document.querySelector(".collection .dialogue")'))
    assert.equal(await js('document.querySelector(".collection .personal-meaning")?.textContent'), '我的释义gj')
    assert.equal(await js('document.querySelector(".ai-note p")?.textContent'), '测试回答 1')
    await js('document.querySelector("nav .study-link").click()')
  }
  await js('document.querySelector(\'.panel-toggle[aria-label="播放设置"]\').click()')
  await click('遮挡原字幕')
  await until(() => js('document.querySelector(".panel")?.textContent.includes("已使用识别工具生成的位置文件")'))
  const slider = 'document.querySelector(".panel .slider input")'
  if (process.env.SUBTRAINER_SMOKE_PHASE === '1') {
    await js(slider + '.value = "0.64";' + slider + '.dispatchEvent(new Event("input"))')
    assert.equal(await js(slider + '.value'), '0.64')
    await click('加载字幕')
    await click('+0.5')
    await js('document.querySelector("video").currentTime = 5')
    await until(() => js('!document.querySelector("video").seeking'))
    await openInStudy('02.mp4')
    await until(() => js('!document.querySelector(".list .ja")'))
    await openSubtitleSettings()
    await click('只用遮罩')
    await until(() => js('document.querySelector("video").readyState >= 2'))
    assert.equal(await js('!!document.querySelector(".list .ja, .panel progress")'), false)
    assert.equal(fs.existsSync(path.join(dir, 'subtitles')), false)
    await toggleWithTab()
    await until(() => js('!document.querySelector(".panel")?.offsetWidth'))
    await js('document.querySelector("video").pause()')
    const masks = await js(`Array.from(document.querySelectorAll('.mask-root .mask'), el => {
      const box = el.getBoundingClientRect()
      return { x: Math.round(box.left + box.width/2), y: Math.round(box.top + box.height/2) }
    })`)
    assert.equal(masks.length, 2)
    const clickPoint = async (point, selector) => {
      assert.ok(await js('document.elementFromPoint(' + point.x + ',' + point.y + ')?.matches(' + JSON.stringify(selector) + ')'))
      for (const type of ['mouseDown','mouseUp']) win.webContents.sendInputEvent({ type, ...point, button:'left', clickCount:1 })
      await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))')
    }
    for (const point of masks) {
      await clickPoint(point, '.mask')
      assert.equal(await js('document.querySelector("video").paused'), true)
    }
    const outside = await js(`(() => {
      const box = document.querySelector('video').getBoundingClientRect()
      return { x: Math.round(box.left + box.width/2), y: Math.round(box.top + box.height/3) }
    })()`)
    await clickPoint(outside, 'video')
    assert.equal(await js('document.querySelector("video").paused'), false)
    await clickPoint(masks[1], '.mask')
    assert.equal(await js('document.querySelector("video").paused'), false)
    await clickPoint(outside, 'video')
    assert.equal(await js('document.querySelector("video").paused'), true)
    console.log('通过：中日文遮罩内点击保持播放状态，遮罩外可正常播放和暂停')
    await openSubtitleSettings()
    await click('加载查词字幕')
    await until(() => js('document.querySelector(".subtitle-status")?.textContent === "内封字幕已加载"'))
    assert.match(await js('document.querySelector(".subtitle-source").textContent'), /内封字幕/)
    assert.match(await js('document.querySelector(".list .ja").textContent'), /今日はいい天気/)
    const cacheRoot = path.join(dir, 'subtitles')
    const cacheDirs = () => fs.readdirSync(cacheRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
    const episodeTwoCache = cacheDirs()
    assert.equal(episodeTwoCache.length, 1)
    await openInStudy('01.mp4')
    await openSubtitleSettings()
    await until(hasCorrections)
    await openInStudy('03.mp4')
    await openSubtitleSettings()
    await js(`window.seenPercent = false
      new MutationObserver(() => {
        const bar = document.querySelector('.panel progress[value]')
        if (bar?.offsetWidth && /%/.test(document.querySelector('.panel .subtitle-status')?.textContent)) window.seenPercent = true
      }).observe(document.body, { attributes: true, childList: true, characterData: true, subtree: true })`)
    await click('加载查词字幕')
    await click('首页')
    const thirdTask = 'Array.from(document.querySelectorAll(".task")).find(el => el.querySelector("strong")?.textContent.startsWith("03"))'
    await until(() => js(thirdTask + '?.dataset.state === "running"'))
    await js(thirdTask + '.querySelector(".task-toggle").click()')
    await until(() => js(thirdTask + '?.dataset.state === "paused" && !(' + thirdTask + ').querySelector(".task-toggle").disabled'))
    await js(thirdTask + '.querySelector(".task-toggle").click()')
    await js('document.querySelector("nav .study-link").click()')
    await openSubtitleSettings()
    let lastSubtitleStatus = ''
    await until(async () => {
      const status = await js('document.querySelector(".subtitle-status")?.textContent')
      if (status !== lastSubtitleStatus) console.log('继续任务后：', status)
      lastSubtitleStatus = status
      assert.doesNotMatch(status || '', /失败|已中断/)
      return status === '画面字幕已识别并加载'
    })
    assert.equal(await js('Array.from(document.querySelectorAll(".panel button")).some(b => b.textContent.includes("识别当前帧日文"))'), false)
    assert.match(await js('document.querySelector(".list .ja").textContent'), /天気/)
    assert.match(await js('document.querySelector(".list .zh").textContent'), /天气/)
    assert.equal(await js('window.seenPercent'), true)
    assert.match(await js('document.querySelector(".subtitle-source").textContent'), /画面识别 OCR/)
    await click('首页')
    await until(() => js('document.querySelector(".task-list")?.textContent.includes("字幕就绪")'))
    fs.renameSync(path.join(season, '03.mp4'), path.join(season, '03-画面字幕.mp4'))
    await js('document.querySelector("nav button[title=观看历史]").click()')
    await until(() => js('document.querySelector(".card .name")?.textContent === "03-画面字幕"'))
    assert.equal(await js('document.querySelector(".card").title'), '继续观看：03-画面字幕.mp4')
    await click('首页')
    await until(() => js('document.querySelector(".hero h2")?.textContent === "03-画面字幕"'))
    assert.equal(await js('Array.from(document.querySelectorAll(".recent-grid .name")).some(el => el.textContent === "03-画面字幕")'), false)
    assert.ok(await js('Array.from(document.querySelectorAll(".task strong")).some(el => el.textContent === "03-画面字幕")'))
    await click('继续播放')
    await waitForEpisode('03-画面字幕.mp4')
    await until(() => js('document.querySelector("video").readyState >= 2'))
    // 同一集点击继续播放会复用现有画面。先切集，确认改名后的字幕确实能从磁盘恢复。
    await openInStudy('02.mp4')
    await openSubtitleSettings()
    await until(() => js('document.querySelector(".subtitle-status")?.textContent.includes("缓存")'))
    assert.match(await js('document.querySelector(".subtitle-source").textContent'), /内封字幕/)
    await openInStudy('03-画面字幕.mp4')
    await openSubtitleSettings()
    await until(() => js('document.querySelector(".subtitle-status")?.textContent.includes("缓存")'))
    assert.match(await js('document.querySelector(".subtitle-source").textContent'), /画面识别 OCR/)
    assert.equal(cacheDirs().length, 2)
    await click('首页')
    await js('document.querySelector(".job-summary[aria-expanded=false]")?.click()')
    await until(() => js(thirdTask + '?.querySelector(".task-delete").offsetWidth > 0'))
    await js(thirdTask + '.querySelector(".task-delete").click()')
    await until(() => js('!(' + thirdTask + ')'))
    assert.deepEqual(cacheDirs(), episodeTwoCache)
    assert.ok(fs.existsSync(path.join(cacheRoot, episodeTwoCache[0], 'result.json')))
    assert.ok(fs.existsSync(path.join(season, '03-画面字幕.mp4')))
    await click('继续播放')
    await waitForEpisode('03-画面字幕.mp4')
    await openSubtitleSettings()
    await until(() => js('Array.from(document.querySelectorAll("button")).some(b => b.offsetWidth && b.textContent.includes("加载查词字幕"))'))
    assert.equal(await js('!!document.querySelector(".list .ja, .list .zh")'), false)
  } else {
    assert.equal(await js(slider + '.value'), '0.64')
    assert.ok(Math.abs(await js('document.querySelector("video").currentTime') - 5) < 0.2)
    await click('加载字幕')
    assert.equal(await js('document.querySelector(".offset b").textContent'), '+0.5s')
    await toggleWithTab()
    await until(() => js('!document.querySelector(".panel")?.offsetWidth'))
    await js(firstRow + '.querySelector(".seek").click()')
    await until(() => js('document.querySelector(".overlay")?.textContent.includes(' + JSON.stringify(correctedJa) + ')'))
    await selectSentence()
    await reopenChat(3, 0)
    console.log('通过：改名重启后恢复三轮问答，未请求模型')
    await js(`(() => {
      const originalConfirm = window.confirm
      window.confirm = () => true
      try { document.querySelector('.chat [aria-label="清空这段对话"]').click() }
      finally { window.confirm = originalConfirm }
    })()`)
    await until(() => js('!document.querySelector(".chat article")'))
    await closeWord()
    await selectSentence()
    await reopenChat(0, 0)
    await closeWord()
    await click('生词库')
    await until(() => js('document.querySelector(".ai-note p")?.textContent === "测试回答 1"'))
    console.log('通过：清空后重新进入没有旧问答，手动保存的释义仍保留')
  }
  win.close()
  app.quit()
}

if (process.versions.electron) {
  smoke().catch(error => {
    console.error(error)
    require('electron').app.exit(1)
  })
} else {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'subtrainer-smoke-'))
  try {
    const season = path.join(dir, '剧集')
    fs.mkdirSync(season)
    fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), path.join(season, '01.mp4'))
    const python = process.env.SUBTRAINER_PYTHON || path.join(__dirname, '../tools/ocr_subs/.venv/Scripts/python.exe')
    require('node:child_process').execFileSync(python, [path.join(__dirname, 'subtitle_fixtures.py'), season])
    for (const lang of ['ja', 'zh']) {
      fs.copyFileSync(path.join(__dirname, '../samples/sample-' + lang + '.srt'), path.join(season, '01.' + lang + '.srt'))
    }
    fs.writeFileSync(path.join(season, '01.layout.json'), JSON.stringify({ version: 1, zh: { text: [0.1,0.8,0.9,0.85] }, ja: { text: [0.1,0.9,0.9,0.95] } }))
    for (const phase of ['1', '2']) {
      if (phase === '2') {
        for (const lang of ['ja', 'zh']) {
          assert.deepEqual(fs.readFileSync(path.join(season, '01.' + lang + '.srt')), fs.readFileSync(path.join(__dirname, '../samples/sample-' + lang + '.srt')))
        }
        for (const suffix of ['.mp4', '.ja.srt', '.zh.srt', '.layout.json']) {
          fs.renameSync(path.join(season, '01' + suffix), path.join(season, '01-重新命名' + suffix))
        }
      }
      const env = { ...process.env, SUBTRAINER_USER_DATA: dir, SUBTRAINER_SMOKE_PHASE: phase }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      const run = require('node:child_process').spawnSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 170000, windowsHide: true })
      assert.equal(run.status, 0, 'Electron 测试阶段 ' + phase + ' 失败：' + (run.error ?? run.status))
    }
    console.log('通过：视频库切集、双语字幕编辑、原文件保留、改名重启恢复字幕与进度、字幕任务')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
