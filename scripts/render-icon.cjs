// Run with node scripts/render-icon.cjs after editing the brand SVG.
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')

async function render() {
  const { app, BrowserWindow } = require('electron')
  app.setPath('userData', process.env.KOTOBUN_ICON_TEMP)
  await app.whenReady()
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const svg = fs.readFileSync(path.resolve(__dirname, '../src/assets/kotobun.svg'))
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
  await win.loadURL('about:blank')
  const images = await win.webContents.executeJavaScript(`(async () => {
    const image = new Image()
    image.src = 'data:image/svg+xml;base64,${svg.toString('base64')}'
    await image.decode()
    const canvas = document.createElement('canvas')
    return ${JSON.stringify(sizes)}.map(size => {
      canvas.width = canvas.height = size
      canvas.getContext('2d').drawImage(image, 0, 0, size, size)
      return canvas.toDataURL().split(',')[1]
    })
  })()`)
  const pngs = images.map(image => Buffer.from(image, 'base64'))
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((size, i) => {
    const entry = 6 + i * 16
    header[entry] = header[entry + 1] = size === 256 ? 0 : size
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(pngs[i].length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += pngs[i].length
  })
  fs.writeFileSync(path.resolve(__dirname, '../build/icon.ico'), Buffer.concat([header, ...pngs]))
  fs.writeFileSync(path.resolve(__dirname, '../build/icon.png'), pngs.at(-1))
  win.destroy()
  app.quit()
}

if (process.versions.electron) {
  render().catch(error => { console.error(error); require('electron').app.exit(1) })
} else {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'kotobun-icon-'))
  try {
    const env = { ...process.env, KOTOBUN_ICON_TEMP: temp }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(require('electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 30000 })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4 })
  }
}
