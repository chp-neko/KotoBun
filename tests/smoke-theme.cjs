// npm run build, then node tests/smoke-theme.cjs [preview-directory]
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

async function verify() {
  const { app, BrowserWindow, dialog } = require('electron')
  await import('../out/main/index.js')
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function until(check) {
    for (let i = 0; i < 200; i++) {
      if (await check()) return
      await wait(60)
    }
    throw Error('Timeout ' + check)
  }
  await until(() => BrowserWindow.getAllWindows().length)
  const win = BrowserWindow.getAllWindows()[0]
  const js = src => win.webContents.executeJavaScript(src).catch(error => { throw Error(src + ' ' + error.message) })
  const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const bg = selector => js('getComputedStyle(document.querySelector(' + JSON.stringify(selector) + ')).backgroundColor')
  const theme = () => js('document.documentElement.dataset.theme')
  async function ready() {
    await until(() => js('!!document.querySelector(".theme-switch") && !!document.querySelector(".hero img")?.naturalWidth'))
    await wait(250)
  }
  async function capture(name) {
    await wait(280)
    const dim = await js('({width:innerWidth, nav:document.querySelector(".nav").scrollWidth, content:document.querySelector(".content").scrollWidth})')
    console.log(name,dim)
    assert.ok(dim.nav <= dim.width + 1 && dim.content <= dim.width + 1)
    const dest = process.env.SUBTRAINER_PREVIEW
    if (dest) {
      fs.mkdirSync(dest, { recursive: true })
      const shot = await win.webContents.capturePage()
      fs.writeFileSync(path.join(dest,name + '.png'), shot.resize({ width:dim.width }).toPNG())
    }
  }
  await ready()
  assert.equal(await theme(), 'light')
  assert.equal(await bg('.nav'), 'rgb(255, 255, 255)')
  assert.equal(await bg('.home'), 'rgb(255, 255, 255)')
  await capture('home-light')
  await click('.theme-switch')
  assert.equal(await theme(), 'dark')
  await capture('home-dark')
  await js('localStorage.setItem("subtrainer.readingTheme", "dark")')
  const reload = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await reload
  await ready()
  assert.equal(await theme(), 'dark')
  await click('.theme-switch')
  await click('.study-link')
  assert.equal(await theme(), 'light')
  for (const element of ['.nav', '.placeholder', '.player-bar']) assert.equal(await bg(element), 'rgb(255, 255, 255)')
  await capture('study-light')
  await click('.theme-switch')
  assert.equal(await theme(), 'dark')
  assert.equal(await bg('.player-bar'), 'rgb(25, 25, 28)')
  await click('.theme-switch')
  await click('.nav-links button:nth-child(4)')
  assert.equal(await theme(), 'light')
  assert.equal(await bg('.reader'), 'rgb(255, 255, 255)')
  assert.equal(await js('!!document.querySelector(".reading-toggle")'), false)
  await click('.theme-switch')
  assert.equal(await bg('.reader'), 'rgb(27, 27, 30)')
  assert.equal(await bg('.nav'), 'rgb(25, 25, 28)')
  await click('.nav-links button:nth-child(3)')
  assert.equal(await js('!!document.querySelector(".reading-toggle")'), false)
  assert.equal(await bg('.reader'), 'rgb(27, 27, 30)')
  await click('.theme-switch')
  assert.equal(await bg('.reader'), 'rgb(255, 255, 255)')
  await click('.nav-links button:nth-child(5)')
  assert.equal(await bg('.search-page'), 'rgb(255, 255, 255)')
  win.setSize(900,600)
  await click('.nav-links button:first-child')
  await ready()
  await capture('home-compact')
  win.setSize(1280,800)
  const clip = {path:'D:/sample/第 01 集.mp4',start:62,end:66,cueStart:62,ja:'昔から地味に気になっていることがある。',zh:'有件事我一直有点在意。',surface:'地味に',word:'地味に',kind:'表达',meaning:'有点儿，隐隐地',reading:'じみに',learned:false}
  const examples = [clip, ...['窓口','統一','シャーペン','近く','いただく'].map((word,i) => ({...clip, word,surface:word,ja:word,zh:'',meaning:'',reading:'',kind:'单词',cueStart:90+i}))]
  await js('localStorage.setItem("subtrainer.studyBook.v1", ' + JSON.stringify(JSON.stringify(examples)) + ')')
  const refresh = new Promise(resolve => win.webContents.once('did-finish-load', resolve))
  win.webContents.reload()
  await refresh
  await ready()
  await click('.nav-links button:nth-child(4)')
  await until(() => js('!!document.querySelector(".dialogue")'))
  await capture('words-light')
  await click('nav button[title=设置]')
  await capture('settings-light')
  const sample = path.join(process.env.SUBTRAINER_USER_DATA, '第 01 集')
  fs.copyFileSync(path.join(__dirname, '../samples/sample-video.mp4'), sample + '.mp4')
  for (const lang of ['ja','zh']) fs.copyFileSync(path.join(__dirname, '../samples/sample-' + lang + '.srt'), sample + '.' + lang + '.srt')
  dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[sample + '.mp4'] })
  await click('.nav-links button:first-child')
  await click('.home button.import')
  await until(() => js('!!document.querySelector(".episode")'))
  await click('.episode')
  await until(() => js('document.querySelector("video").readyState >= 2'))
  if (!await js('!!document.querySelector(".panel")?.offsetWidth')) await click('.panel-toggle')
  const command = async label => {
    const button = 'Array.from(document.querySelectorAll("button")).find(b => b.offsetWidth && b.textContent.trim() === ' + JSON.stringify(label) + ')'
    await until(() => js('!!' + button))
    await js(button + '.click()')
  }
  await command('加载字幕')
  assert.equal(await bg('.panel'), 'rgb(255, 255, 255)')
  await command('加载查词字幕')
  await until(() => js('!!document.querySelector(".side-open")'))
  await command('句子列表')
  await until(() => js('!!document.querySelector(".side .list .ja")'))
  await js('document.body.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab", bubbles:true}))')
  await click('.side .item .seek')
  await until(() => js('!document.querySelector("video").seeking && !!document.querySelector(".overlay .line.ja")'))
  assert.equal(await bg('.side'), 'rgb(255, 255, 255)')
  await capture('study-subtitles-light')
  const position = await js('document.querySelector("video").currentTime')
  await click('.theme-switch')
  assert.equal(await bg('.side'), 'rgb(19, 19, 21)')
  assert.equal(await js('document.querySelector("video").currentTime'), position)
  await click('.theme-switch')
  assert.equal(await bg('.side'), 'rgb(255, 255, 255)')
  win.close()
  app.quit()
}
if (process.versions.electron) {
  verify().catch(err => { console.error(err); require('electron').app.exit(1) })
} else {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'subtrainer-theme-'))
  try {
    const env = { ...process.env, SUBTRAINER_USER_DATA:dir, SUBTRAINER_PREVIEW:process.argv[2] || '' }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const run = require('node:child_process').spawnSync(require('electron'),[__filename],{env,stdio:'inherit',windowsHide:true,timeout:95000})
    assert.equal(run.status,0,String(run.error ?? 'theme smoke failed'))
  } finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
}
