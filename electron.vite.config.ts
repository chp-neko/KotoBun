import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { serveDictAsBinary } from './build/dictPlugin'

/**
 * 桌面版的构建配置：主进程、预加载脚本、界面（渲染进程）三部分。
 *
 * 预加载脚本必须输出 CommonJS（.cjs）：开了沙箱的预加载脚本不能是 ES 模块，
 * 而项目的 package.json 声明了 "type": "module"，所以要显式指定。
 */
// 发布构建与源码导出共用审核过的封面，公开仓库直接使用随附的图片。
const releaseCover = resolve('.local/public-media/japan-cover.jpg')

export default defineConfig({
  main: {
    build: {
      rollupOptions: { input: { index: resolve('electron/main/index.ts') } },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve('electron/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    // 界面代码仍然放在项目根目录的 index.html 和 src/ 里，网页版和桌面版共用
    root: '.',
    resolve: {
      alias: existsSync(releaseCover) && process.env.NODE_ENV === 'production'
        ? [{ find: /^\.\.\/assets\/japan-cover\.jpg$/, replacement: releaseCover }]
        : [],
    },
    build: {
      rollupOptions: { input: resolve('index.html') },
    },
    plugins: [vue(), serveDictAsBinary()],
  },
})
