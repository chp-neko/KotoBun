import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { serveDictAsBinary } from './build/dictPlugin'

/**
 * 网页版（npm run dev:web）和单元测试（npm test）用这份配置。
 * 桌面版的构建配置在 electron.vite.config.ts。
 */
export default defineConfig({
  plugins: [vue(), serveDictAsBinary()],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
