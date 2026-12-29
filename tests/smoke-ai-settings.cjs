const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const key = 'dummy-test-key-52'
const config = { mode: 'cloud', baseUrl: 'https://example.invalid/v1', model: 'test-model' }

async function smoke() {
  const { app, BrowserWindow } = require('electron')
  const file = path.join(process.env.SUBTRAINER_USER_DATA, 'sentence-ai.json')
  globalThis.fetch = async (url, init) => {
    if (url === config.baseUrl + '/models') {
      assert.equal(init.headers.Authorization, 'Bearer ' + key)
      assert.equal(init.method, 'GET')
      assert.equal(init.body, undefined)
      return Response.json({ data: [{ id: 'deepseek-v4-flash' }, { id: 'deepseek-v4-pro' }] })
    }
    assert.equal(url, config.baseUrl + '/chat/completions')
    assert.equal(init.headers.Authorization, 'Bearer ' + key)
    return Response.json({ choices: [{ message: { content: 'mock reply' } }] })
  }
  await import('../out/main/index.js')
  async function until(fn) {
    for (let i = 0; i < 150; i++) {
      const value = await fn()
      if (value) return value
      await new Promise(r => setTimeout(r, 50))
    }
    throw Error('等待超时 ' + fn)
  }
  const win = await until(() => BrowserWindow.getAllWindows()[0])
  const js = s => win.webContents.executeJavaScript(s)
  await until(() => js('!!document.querySelector("nav button[title=设置]")'))
  await js('document.querySelector("nav button[title=设置]").click()')
  await until(() => js('!!document.querySelector(".ai-settings button[type=submit]:enabled")'))
  await js('document.querySelector(".ai-settings").closest("details").open = true')
  const fill = (n, v) => js('(() => { const f = document.querySelectorAll(".ai-settings input")[' + n + ']; f.value = ' + JSON.stringify(v) + '; f.dispatchEvent(new Event("input", {bubbles:true})) })()')
  const submit = async () => {
    await js('document.querySelector(".ai-settings button[type=submit]").click()')
    await until(() => js('!!document.querySelector(".ai-settings button[type=submit]:enabled")'))
    const error = await js('document.querySelector(".ai-settings [role=alert]")?.textContent')
    assert.ok(!error, error)
    assert.match(await js('document.querySelector(".ai-settings [role=status]").textContent'), /已保存/)
    assert.deepEqual(await js('window.api.ai.get()'), config)
    assert.equal(await js('document.querySelector(".ai-settings input[type=password]").value'), '')
    assert.equal(fs.readFileSync(file, 'utf8').includes(key), false)
  }
  if (process.env.AI_PHASE === 'save') {
    await js('document.querySelector(".ai-settings .modes button:last-child").click()')
    await fill(0, config.baseUrl)
    await fill(1, config.model)
    await js('document.querySelector(".ai-settings button[type=submit]").click()')
    assert.match(await js('document.querySelector(".ai-settings [role=alert]")?.textContent'), /API Key/)
    await fill(2, key)
    await submit()
    console.log('通过：正常顺序填写云端设置和加密落盘')
    await js('document.querySelector(".ai-settings .check-model").click()')
    await until(() => js('document.querySelector(".ai-settings [role=status]").textContent.includes("当前 ID 未列出")'))
    assert.equal(await js('document.querySelector(".ai-settings select").value'), '')
    await js('document.querySelector(".ai-settings select").value = "deepseek-v4-flash"')
    await js('document.querySelector(".ai-settings select").dispatchEvent(new Event("change"))')
    assert.deepEqual(await js('window.api.ai.get()'), config)
    const initialModel = config.model
    config.model = 'deepseek-v4-flash'
    await submit()
    await js('document.querySelector(".ai-settings .check-model").click()')
    await until(() => js('document.querySelector(".ai-settings [role=status]").textContent.includes("列表中有该模型")'))
    config.model = initialModel
    await js('document.querySelector(".ai-settings .clear").click()')
    await until(() => js('!!document.querySelector(".ai-settings button[type=submit]:enabled")'))
    await js('document.querySelector(".ai-settings .modes button:last-child").click()')
    await fill(2, key)
    await fill(1, config.model)
    await fill(0, config.baseUrl)
    assert.ok(await js('!!document.querySelector(".ai-settings input[type=password]").value'), '先填 Key 再填地址，密钥被清空')
    await submit()
  } else {
    assert.deepEqual(await js('window.api.ai.get()'), config)
    assert.equal(await js('document.querySelector(".ai-settings input[type=password]").value'), '')
    config.model = 'another-model'
    await fill(1, config.model)
    await submit()
    const req = { id: '1', config, context: { selection: '地味に', current: '地味に気になる', before: [], after: [] }, question: '什么意思', history: [] }
    assert.equal(await js('window.api.ai.ask(' + JSON.stringify(req) + ')'), 'mock reply')
    await fill(0, 'https://other.invalid/v1')
    await js('document.querySelector(".ai-settings button[type=submit]").click()')
    assert.match(await js('document.querySelector(".ai-settings [role=alert]")?.textContent'), /更换服务地址/)
    assert.deepEqual(await js('window.api.ai.get()'), config)
    console.log('通过：重启后更改模型，沿用已保存的密钥')
  }
  win.close()
  app.quit()
}

if (process.versions.electron) {
  smoke().catch(e => { console.error(e); require('electron').app.exit(1) })
} else {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'subtrainer-ai-test-'))
  try {
    for (const phase of ['save', 'restore']) {
      const env = { ...process.env, SUBTRAINER_USER_DATA: dir, AI_PHASE: phase }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      const run = require('node:child_process').spawnSync(require('electron'), [__filename], { env, stdio: 'inherit', timeout: 30000, windowsHide: true })
      assert.equal(run.status, 0, phase + ' ' + (run.error || 'failed'))
    }
  } finally {
    fs.rmSync(dir, { recursive:true, force:true, maxRetries:5, retryDelay:200 })
  }
}
