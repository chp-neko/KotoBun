// Write a fresh packaging copy. BrowserWindow.icon only controls the running window.
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

const [mode, target] = process.argv.slice(2)
if (!['build', 'check'].includes(mode) || !target || basename(target) !== 'KotoBun.exe') {
  throw Error('Usage: node scripts/windows-icon.mjs <build|check> <path to KotoBun.exe>')
}
const icon = Data.IconFile.from(readFileSync(new URL('../build/icon.ico', import.meta.url)))
const images = icon.icons.map(item => item.data)
const sizes = images.map(item => item.width)
if (![16, 32, 48, 256].every(size => sizes.includes(size)) ||
    images.some(item => item.width !== item.height || !item.isRaw())) {
  throw Error('Regenerate build/icon.ico with node scripts/render-icon.cjs')
}

function appIcons(entries) {
  const groups = Resource.IconGroupEntry.fromEntries(entries)
  if (groups.length !== 1) throw Error('Unexpected Electron icon groups. Review the Windows runtime.')
  return groups[0]
}

function build() {
  const electron = new URL('../node_modules/electron/dist/electron.exe', import.meta.url)
  const exe = NtExecutable.from(readFileSync(electron))
  const resources = NtExecutableResource.from(exe)
  const group = appIcons(resources.entries)
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, images)
  resources.outputResource(exe)
  writeFileSync(target, Buffer.from(exe.generate()), { flag: 'wx' })
}

function check() {
  const { entries } = NtExecutableResource.from(NtExecutable.from(readFileSync(target)))
  const group = appIcons(entries)
  if (group.icons.length !== images.length) throw Error('Windows icon size count mismatch')
  for (const image of images) {
    // The ICO directory stores 256 as zero in its one-byte dimensions.
    const icon = group.icons.find(i => (i.width || 256) === image.width && (i.height || 256) === image.height)
    const resource = entries.find(e => e.type === 3 && e.id === icon?.iconID && e.lang === group.lang)
    if (!resource || !Buffer.from(resource.bin).equals(Buffer.from(image.bin))) {
      throw Error('Incorrect Windows icon at ' + image.width + 'px')
    }
  }
  console.log('Verified KotoBun.exe icons (px):', sizes.join(', '))
}

if (mode === 'build') build()
check()
