import { createApp } from 'vue'
import { startLearning } from './lib/learningData'
import { api, ipcMessage } from './lib/desktop'
import { readAppTheme } from '../electron/shared/theme'

async function boot() {
  if (!api) document.documentElement.dataset.theme = readAppTheme()
  await startLearning()
  const { default: App } = await import('./App.vue')
  createApp(App).mount('#app')
}
void boot().catch(error => {
  void api?.updates?.startup(false).catch(() => undefined)
  const root = document.getElementById('app')!
  root.textContent = '启动未完成，已停止加载以保护学习记录。' + ipcMessage(error)
  const retry = document.createElement('button')
  retry.textContent = '重新加载'
  retry.onclick = () => location.reload()
  root.append(retry)
})
