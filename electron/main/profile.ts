import { statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function profileDirectory(appData: string, override?: string): string {
  if (override) return override
  // Electron 可能已自动创建 KotoBun。两者并存时继续读取旧版实际使用的目录。
  const legacy = join(appData, 'subtrainer')
  return statSync(legacy, { throwIfNoEntry: false })?.isDirectory() ? legacy : join(appData, 'KotoBun')
}

// Explorer can keep a previous EXE icon at the same path even after a folder refresh.
// Remember the bundled image's content-based filename, independently of app versions.
export async function syncExplorerIcon(profile: string, icon: string, existing: boolean, notify: () => Promise<void>) {
  const marker = join(profile, 'explorer-icon.txt')
  try {
    const previous = await readFile(marker, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return ''
    })
    if (previous === icon) return
    if (existing || previous) await notify()
    await writeFile(marker, icon, 'utf8')
  } catch {
    // Cosmetic only. A failed notification can be retried on the next launch.
  }
}
