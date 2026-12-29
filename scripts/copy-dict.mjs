// 把 kuromoji 的词典文件复制到 public/dict，供浏览器按 /dict/ 路径加载。
// 在 npm install 之后自动运行（见 package.json 的 postinstall）。
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = resolve(root, 'node_modules/@sglkc/kuromoji/dict')
const dest = resolve(root, 'public/dict')

if (!existsSync(src)) {
  console.warn('[copy-dict] 找不到 kuromoji 词典目录，跳过：', src)
  process.exit(0)
}

mkdirSync(dest, { recursive: true })
cpSync(src, dest, { recursive: true })
console.log('[copy-dict] 词典已复制到 public/dict')
