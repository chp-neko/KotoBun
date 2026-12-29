// 构建后执行 node tests/smoke-review.cjs。KOTOBUN_REVIEW_PREVIEW 可选，指定截图保存目录。
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function fixtures(root) {
  const first = {
    path: path.join(root, '夏日物语 - 01.mp4'), start: 3, end: 6, cueStart: 3,
    ja: 'まだ間に合うよ。最後まで諦めないで。', zh: '还来得及，别轻言放弃。',
    surface: '諦め', word: '諦める', reading: 'あきらめる', kind: '单词',
    meaning: '放弃，死心', senses: ['放弃', '断念'], learned: false,
  }
  const second = { ...first, start: 8, end: 10, cueStart: 8, ja: '駅で待ち合わせしよう。', zh: '我们在车站碰头吧。',
    word: '駅', surface: '駅', reading: 'えき', meaning: '车站', senses: ['车站'] }
  return [
    first,
    { ...first, path: path.join(root, '夏日物语 - 02.mp4'), cueStart: 11, start: 11, end: 14,
      ja: '夢を諦める理由なんてないよ。', zh: '没有理由放弃梦想。', surface: '諦める' },
    second,
    { ...second, kind: '语法', word: '～てしまう', reading: '', meaning: '', senses: [],
      start: 4, end: 6, cueStart: 4, surface: 'てしまおう', ja: '帰ってビール飲んで寝てしまおう', zh: '回去喝点啤酒睡一觉算了' },
    { ...second, kind: '语法', word: '～てしまう', reading: '', meaning: '', senses: [],
      path: path.join(root, '夏日物语 - 02.mp4'), surface: 'ちゃった', ja: '宿題を忘れちゃった。', zh: '我忘了做作业。' },
    { ...second, start: 4, end: 6, cueStart: 4, ja: '帰ってビール飲んで寝てしまおう', zh: '回去喝点啤酒睡一觉算了',
      word: '飲む', surface: '飲ん', reading: 'のむ', meaning: '',
      senses: ['１〔咀嚼(そしゃく)しないで〕 ［飲料を］喝，饮；［つばなどを］咽；［薬を］吃。',
        '２〔飲み込む〕吞下去。', '３〔引き込む〕吞没。', '４〔たばこを〕吸（烟），抽。',
        '５〔こらえる〕饮（泣），吞（声）。', '６〔見くびる〕藐视，不放在眼里。'] },
    { ...second, path: path.join(root, '未连接的影片.mp4'), ja: '空がきれいだね。', zh: '天空真美啊。',
      word: '空', surface: '空', reading: 'そら', meaning: '天空', senses: ['天空'] },
    { ...second, cueStart: 18, start: 18, end: 20, ja: 'また明日。', zh: '明天见。',
      word: '明日', surface: '明日', reading: 'あした', meaning: '明天', senses: ['明天'], learned: true },
  ]
}

async function verify() {
  const { app, BrowserWindow } = require('electron')
  const root = process.env.SUBTRAINER_USER_DATA
  assert.match(path.basename(root), /^kotobun-review-/)
  const clips = fixtures(root)
  await import('../out/main/index.js')
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(check, label) {
    const end = Date.now() + 25000
    while (Date.now() < end) {
      const result = await check()
      if (result) return result
      await sleep(50)
    }
    throw Error('等待超时，未出现' + label)
  }
  const win = await until(() => BrowserWindow.getAllWindows().find(w => {
    const wc = w.webContents
    return !wc.isDestroyed() && wc.getURL().startsWith('app://') && !wc.isLoadingMainFrame()
  }), '首页加载完成')
  const js = code => win.webContents.executeJavaScript(code)
  const wait = (code, label) => until(() => js(code), label)
  const el = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const visible = selector => wait(el(selector) + '?.offsetWidth', selector)
  async function click(selector) {
    await wait(el(selector) + '?.offsetWidth && !' + el(selector) + '.disabled', selector)
    await js(el(selector) + '.click()')
  }
  const key = (value, code) => js('(() => { document.activeElement?.blur(); document.body.dispatchEvent(new KeyboardEvent("keydown",' +
    JSON.stringify({ key: value, code, bubbles: true, cancelable: true }) + ')) })()')
  const entry = '.home .review-entry'
  const card = '.review-page .review-word'
  const video = 'video.review-video, .review-video video'
  const word = el(card) + '?.textContent.trim()'
  const snapshot = async filename => {
    const dir = process.env.KOTOBUN_REVIEW_PREVIEW
    if (!dir) return
    await js('document.fonts.ready.then(() => true)')
    await sleep(350)
    const content = await js('document.body.innerText')
    assert.ok(!content.includes(root) && !/[A-Za-z]:[\\/]/.test(content), '截图不能包含本机路径')
    const image = await win.webContents.capturePage()
    assert.ok(!image.isEmpty())
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, filename + '.png'), image.toPNG())
  }
  const read = async () => JSON.parse(await js('window.api.learning.open(null).then(data => data.clips)'))
  async function checkNewIntervals() {
    await visible('[data-rating=good] small')
    const intervals = await js('Array.from(document.querySelectorAll("[data-rating] small"), node => node.textContent)')
    assert.deepEqual(intervals, ['10 分钟后', '15 分钟后', '2 天后'])
  }
  async function reload() {
    const loaded = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
    win.webContents.reload()
    await loaded
    await visible(entry)
  }
  await visible('.home')
  if (process.env.KOTOBUN_REVIEW_PREVIEW) win.setContentSize(1360, 880)
  await js('localStorage.setItem("subtrainer.studyBook.v1",' + JSON.stringify(JSON.stringify(clips)) + ')')
  await reload()
  assert.equal((await read()).length, clips.length)
  await js('document.querySelector(".learning-notice button")?.click()')
  await snapshot('home')
  await click(entry)
  await wait(el('[data-mode=mixed]') + '.getAttribute("aria-pressed")==="true"', '首页进入混合复习')
  await click('[data-mode=grammar]')
  await wait(word + '?.includes("てしまう")', '语法卡')
  await wait(el(video) + '?.readyState >= 2', '语法原片')
  assert.equal(await js(el('.sentence mark') + '.textContent'), 'てしまおう')
  assert.ok(!await js(el('.review-page') + '.innerText.includes("意志形")'))
  await snapshot('grammar-question')
  await key(' ', 'Space')
  await visible('.grammar-answer')
  assert.ok(await js(el('.grammar-answer') + '.innerText.includes("动词て形") && ' + el('.grammar-answer') + '.innerText.includes("意志形")'))
  const visibleMeanings = () => js('Array.from(document.querySelectorAll(".grammar-meanings li")).filter(item => item.offsetHeight).map(item => item.innerText)')
  const allShimau = ['把动作做完', '发生了令人懊恼或意外的事']
  assert.deepEqual(await visibleMeanings(), allShimau)
  await snapshot('grammar-answer')
  await click('.grammar-answer summary')
  await visible('.grammar-answer .example')
  await click('.sentence .link')
  await wait(el('.sentence mark') + '?.textContent === "ちゃった"', '第二集语法缩略形')
  await wait(el('.grammar-answer') + '?.innerText.includes("口语缩略")', '语法讲解同步更新')
  assert.deepEqual(await visibleMeanings(), allShimau)
  console.log('通过语法全部释义默认展示与跨集换句')
  await click('[data-mode=words]')
  await wait(word + '?.includes("諦める")', '回到单词')
  assert.equal(await js('!!document.querySelector(".review-answer")'), false)
  await click('[data-mode=grammar]')
  await click('.review-page header .link')
  await visible('.collection-toolbar .review-link')
  await click('.collection-toolbar .review-link')
  await wait(el('[data-mode=grammar]') + '?.getAttribute("aria-pressed")==="true"', '从语法库进入')
  await click('.review-reveal')
  await checkNewIntervals()
  await click('[data-rating=good]')
  await visible('.review-complete')
  await reload()
  const graded = await read()
  const grammar = graded.filter(c => c.kind === '语法')
  assert.equal(grammar.length, 2)
  assert.equal(grammar[0].review.rating, 'good')
  assert.equal(grammar[0].review.fsrs.reps, 1)
  assert.equal(grammar[0].review.fsrs.scheduled_days, 2)
  assert.deepEqual(grammar[0].review, grammar[1].review)
  assert.ok(graded.filter(c => c.kind === '单词').every(c => !c.review))
  console.log('通过语法复习分类、原片高亮、跨集换句、活用讲解及独立评分持久化')
  await click(entry)
  await wait(word + '?.includes("諦める")', '第一张题卡')
  await wait(el(video) + '?.readyState >= 2', '收藏片段首帧')
  await visible('.review-replay')
  const first = clips[0]
  const before = await js(el('.review-page') + '.innerText')
  assert.ok(before.includes(first.ja) || before.includes(clips[1].ja))
  assert.ok(!before.includes(first.meaning) && !before.includes(first.zh) && !before.includes(clips[1].zh))
  await snapshot('question')
  await wait(el(video) + '.paused && ' + el(video) + '.currentTime >= 5.95', '单句自动停止')
  assert.ok(await js(el(video) + '.currentTime < 6.4'))
  await click('.review-replay')
  await wait('!' + el(video) + '.paused && ' + el(video) + '.currentTime < 5', '从收藏起点重播')
  await click('.sentence .link')
  await wait(el('.review-page') + '.innerText.includes("夢を諦める理由なんてないよ。")', '切换跨集例句')
  await click('.sentence .link')
  await wait(el(video) + '?.readyState >= 2 && ' + el(video) + '.currentTime >= 3', '返回第一集')
  await key(' ', 'Space')
  await visible('.review-answer')
  const after = await js(el('.review-page') + '.innerText')
  assert.ok(after.includes('放弃') && (after.includes(first.zh) || after.includes(clips[1].zh)))
  for (const rating of ['again', 'hard', 'good']) await visible('[data-rating=' + rating + ']')
  await checkNewIntervals()
  await snapshot('answer')
  if (process.env.KOTOBUN_REVIEW_PREVIEW) {
    await click('.theme-switch')
    await snapshot('dark')
    await click('.theme-switch')
    win.setContentSize(1024, 650)
    await snapshot('compact')
    assert.ok(await js(el('[data-rating=good]') + '.getBoundingClientRect().bottom <= window.innerHeight'))
    win.setContentSize(1360, 880)
  }
  await key('3', 'Digit3')
  await wait(word + ' && !' + word + '.includes("諦める")', '评分后下一张题卡')
  await reload()
  const result = await read()
  const duplicates = result.filter(c => c.word === '諦める')
  assert.equal(duplicates.length, 2)
  assert.equal(duplicates[0].review?.rating, 'good')
  assert.deepEqual(duplicates[0].review, duplicates[1].review)
  assert.ok(duplicates[0].review.due > Date.now())
  assert.equal(duplicates[0].review.fsrs.reps, 1)
  assert.equal(duplicates[0].review.fsrs.scheduled_days, 2)
  assert.ok(duplicates[0].review.fsrs.stability > 0)
  assert.equal(result.find(c => c.learned).review, undefined)
  console.log('通过场景词卡、答案揭示、跨集共享进度及重载')
  await click(entry)
  const pending = new Set(['駅', '空', '飲む'])
  while (pending.size) {
    await wait('["駅","空","飲む"].some(w => ' + word + '?.includes(w))', '剩余生词')
    const text = await js(word)
    const term = [...pending].find(w => text.includes(w))
    assert.ok(term, '没有重复或已掌握的单词')
    pending.delete(term)
    if (term === '空') {
      await visible('.review-fallback')
      assert.ok(await js(el('.review-page') + '.innerText.includes("空がきれいだね。")'))
    }
    await click('.review-reveal')
    await visible('.review-answer')
    if (term === '飲む') {
      await wait(el(video) + '?.readyState >= 2', '多义词片段')
      assert.equal(await js('document.querySelectorAll(".definitions li").length'), 6)
      for (const [w, h, name] of [[1249, 773, 'senses'], [1024, 650, 'senses-compact']]) {
        win.setContentSize(w, h)
        await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
        await snapshot(name)
        const bounds = await js('(' + function () {
          const v = document.querySelector('.review-video')
          const box = v.getBoundingClientRect()
          const list = document.querySelector('.definitions')
          const r = document.querySelector('[data-rating=good]').getBoundingClientRect()
          return { error: Math.abs(box.width - box.height * v.videoWidth / v.videoHeight),
            visible: r.bottom <= innerHeight && list.getBoundingClientRect().bottom <= r.top,
            overflow: list.scrollWidth - list.clientWidth }
        }.toString() + ')()')
        assert.ok(bounds.error < 1 && bounds.visible && bounds.overflow < 1, JSON.stringify(bounds))
      }
      win.setContentSize(1360, 880)
    }
    if (term === '空') await key('1', 'Digit1')
    else await click('[data-rating=hard]')
    await wait('!' + el(card) + ' || !' + word + '.includes(' + JSON.stringify(term) + ')', '更新待复习列表')
  }
  await visible('.review-complete')
  await snapshot('complete')
  await click('.review-page header .link')
  await click('.collection-toolbar .review-link')
  await visible('.review-complete')
  const saved = await read()
  const again = saved.find(c => c.word === '空').review
  assert.equal(again.rating, 'again')
  assert.equal(again.due - again.ratedAt, 600000)
  assert.equal(again.fsrs.reps, 1)
  const hard = saved.find(c => c.word === '駅').review
  assert.equal(hard.rating, 'hard')
  assert.equal(hard.due - hard.ratedAt, 900000)
  assert.ok(hard.fsrs.stability > again.fsrs.stability)
  console.log('通过视频缺失时的文本例句、三档评价、遗忘后 10 分钟复习和任务完成')
  await js('(' + (async function (path) {
    const request = indexedDB.open('subtrainer-learning-library', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('episodes')
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const tx = db.transaction('episodes', 'readwrite')
    tx.objectStore('episodes').put({ path, offset: 0, cues: [
      { id: 1, start: 3, end: 5, ja: '行ってみる。', zh: '去试试。', other: '' }
    ] }, path.replaceAll('\\', '/').toLowerCase())
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    db.close()
  }).toString() + ')(' + JSON.stringify(first.path) + ')')
  await js('Array.from(document.querySelectorAll(".nav-links button")).find(b => b.textContent.includes("语法库")).click()')
  await visible('.term-list button')
  await wait('Array.from(document.querySelectorAll(".term-list button")).some(b => b.textContent.includes("てみる"))','语法库已归档例句')
  await js('Array.from(document.querySelectorAll(".term-list button")).find(b => b.textContent.includes("てみる")).click()')
  await click('.dialogue-list .add-grammar')
  await visible('.dialogue-list .clip-remove')
  await click('.collection-toolbar .review-link')
  await wait(word + '?.includes("てみる")', '已加入复习')
  console.log('通过语法库归档台词加入复习')
  const more = [
    { ...first, word: '～ている', surface: 'ている', kind: '语法', reading: '', meaning: '', senses: [], ja: '走っている。', zh: '在跑步。', cueStart: 19 },
    { ...first, word: '～ている', surface: 'ている', kind: '语法', reading: '', meaning: '每天跑步', senses: ['持续进行', '反复发生的习惯'], ja: '毎朝ここを走っている。', zh: '每天早晨都在这里跑步。', cueStart: 20 }
  ]
  const original = await js('window.api.learning.open(null).then(data => data.clips)')
  const next = JSON.stringify([...JSON.parse(original), ...more])
  await js('window.api.learning.save(' + JSON.stringify(original) + ',' + JSON.stringify(next) + ')')
  await reload()
  await click(entry)
  await click('[data-mode=grammar]')
  await wait(word + '?.includes("てみる")', '刚收藏的语法')
  await click('.review-reveal')
  await visible('.grammar-meanings')
  await click('[data-rating=good]')
  await wait(word + '?.includes("ている")', '多义语法卡')
  await click('.review-reveal')
  await visible('.grammar-meanings')
  const allIru = ['动作正在进行', '变化后留下的状态', '反复发生的习惯']
  assert.deepEqual(await visibleMeanings(), allIru)
  await click('.sentence .link')
  await visible('.personal-meaning')
  assert.deepEqual(await visibleMeanings(), [...allIru, '持续进行'])
  assert.ok(await js(el('.personal-meaning') + '.innerText.includes("每天跑步")'))
  await click('[data-rating=hard]')
  await visible('.review-complete')
  console.log('通过多义句型、收藏释义去重和个人释义独立展示')
  win.close()
  app.quit()
}

if (process.versions.electron) {
  verify().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kotobun-review-'))
  try {
    const movie = process.env.KOTOBUN_REVIEW_MOVIE || path.join(__dirname, '../samples/sample-video.mp4')
    for (const c of fixtures(root).slice(0, 2)) fs.copyFileSync(movie, c.path)
    const env = { ...process.env, SUBTRAINER_USER_DATA: root }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    execFileSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 150000 })
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^kotobun-review-/)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
