import { computed, ref } from 'vue'
import type { UpdateOffer, UpdateInfo } from '../../electron/shared/update'
import { api, ipcMessage } from '../lib/desktop'
import { captureBrowser, dataError, dataNotice } from '../lib/learningData'
import { settleClips } from '../lib/studyBook'
import { flushActivity } from './useActivity'
import { subtitleTasks } from './useSubtitleTasks'

const service = api?.updates
export const updateInfo = ref<UpdateInfo>()
export const available = ref<UpdateOffer>()
export const step = ref<'idle' | 'checking' | 'transfer' | 'prepare' | 'ready' | 'install'>('idle')
export const updateText = ref('')
export const updateError = ref('')
export const offer = ref(false)
export const inBackground = ref(false)
const deferredKey = 'kotobun.update.deferredVersion'

// 只影响启动公告。保留 available，设置页仍可直接下载或重新检查。
function deferred(version: string) {
  try { return localStorage.getItem(deferredKey) === version }
  catch { return false }
}

export function deferUpdate() {
  if (!available.value || step.value !== 'idle') return
  try { localStorage.setItem(deferredKey, available.value.version) }
  catch { dataNotice.value = '未能保存提醒偏好，下次启动可能会再次提示更新。' }
  offer.value = false
}

export const percent = ref(0)
export const localPackage = ref(false)
export const canFallback = ref(false)
const usingFull = ref(false)
export const activeDelta = computed(() => usingFull.value ? undefined : available.value?.delta)
export const transferText = computed(() => step.value === 'prepare'
  ? (activeDelta.value ? '正在合并并校验本地文件…' : '正在校验和解压…')
  : (localPackage.value ? '正在读取更新包 ' : '正在下载 ') + percent.value + '%')

export function updateSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  return bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
}

export const blocked = computed(() => dataError.value || (subtitleTasks.some(task => task.active || task.pending || task.state === 'paused')
  ? '请先完成字幕任务，再重启更新。' : ''))

export async function initUpdates() {
  if (!service) return
  service.onProgress(p => {
    step.value = p.stage
    percent.value = Math.floor(100 * p.received / p.total)
  })
  try {
    const info = updateInfo.value = await service.startup(!dataError.value)
    if (info.result === 'reverted') dataNotice.value = '新版未能正常启动，已恢复原版本。'
    if (info.result === 'upgraded') dataNotice.value = '已更新到 KotoBun ' + info.current + '，更新前的数据已备份。'
    if (!info.result && info.automatic && info.feed && info.portable) await checkUpdate(false, true)
  } catch (e) { updateError.value = ipcMessage(e) }
}

export async function configureUpdate(url: string, automatic: boolean) {
  if (!service || step.value !== 'idle') return
  updateError.value = updateText.value = ''
  try {
    updateInfo.value = await service.configure(url, automatic)
    available.value = undefined
    canFallback.value = usingFull.value = false
    offer.value = false
    updateText.value = '更新设置已保存'
  } catch (e) { updateError.value = ipcMessage(e) }
}

export async function checkUpdate(local = false, startup = false) {
  if (!service || step.value !== 'idle') return
  step.value = 'checking'
  updateError.value = updateText.value = ''
  available.value = undefined
  canFallback.value = usingFull.value = offer.value = false
  try {
    const result = await service.check(local)
    if (result) {
      available.value = result
      localPackage.value = local
      offer.value = startup && !deferred(result.version)
    } else if (result !== false) updateText.value = local ? '这份更新包没有更新的版本。' : '已是最新版本'
  } catch (e) { updateError.value = ipcMessage(e) }
  finally { step.value = 'idle' }
}

export async function downloadUpdate(fullFallback = false) {
  if (!service || step.value !== 'idle' || !available.value || (fullFallback && !canFallback.value)) return
  usingFull.value = fullFallback
  updateError.value = updateText.value = ''
  step.value = 'transfer'
  percent.value = 0
  try {
    if (await service.download(fullFallback) === 'cancelled') {
      updateText.value = '已取消下载'
      usingFull.value = false
      step.value = 'idle'
      return
    }
    canFallback.value = false
    step.value = 'ready'
  } catch (e) {
    if (activeDelta.value) canFallback.value = true
    usingFull.value = false
    updateError.value = ipcMessage(e)
    step.value = 'idle'
  } finally { inBackground.value = false }
}

export async function restartUpdate() {
  if (!service || step.value !== 'ready' || blocked.value) return
  step.value = 'install'
  updateError.value = ''
  try {
    await settleClips()
    flushActivity()
    const data = await captureBrowser()
    if (blocked.value) throw Error(blocked.value)
    await service.install(data)
  } catch (e) { updateError.value = ipcMessage(e) }
  finally { step.value = 'ready' }
}
