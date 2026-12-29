import { computed, reactive } from 'vue'
import { STARTER_TITLE } from '../../electron/shared/ipc'
import type { DictImportItem, DictionaryInfo, DictProgress } from '../../electron/shared/ipc'
import { api, ipcMessage } from '../lib/desktop'

export interface Message {
  kind: 'ok' | 'error'
  text: string
}

/** 整个应用共用一份词典状态：词典管理页和点词弹窗都要读它 */
const state = reactive({
  list: [] as DictionaryInfo[],
  loaded: false,
  busy: false,
  installing: false,
  starterError: '',
  /** 正在导入的进度 */
  progress: null as null | { file: string; pct: number; stage: string },
  messages: [] as Message[],
})

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

const STAGE_TEXT: Record<DictProgress['stage'], string> = {
  reading: '正在读取…',
  terms: '正在导入词条…',
  media: '正在导入图片…',
  done: '完成',
}

const hasWords = computed(() => state.list.some(d => d.kind === 'word' && d.enabled && d.termCount > 0))
const starter = computed(() => state.list.find(d => d.kind === 'word' && d.title === STARTER_TITLE && d.revision === 'starter-1' && d.author === 'KotoBun'))

async function installStarter() {
  if (!api || state.busy) return
  state.busy = state.installing = true
  state.starterError = ''
  try {
    await api.dictionary.installStarter()
    await refresh()
  } catch (e) {
    state.starterError = ipcMessage(e, '入门词典安装失败，请重试')
  } finally {
    state.busy = state.installing = false
  }
}

async function refresh(): Promise<void> {
  if (!api) return
  state.list = await api.dictionary.list()
  state.loaded = true
}

function report(items: DictImportItem[]): DictImportItem[] {
  for (const r of items) {
    if (r.ok) {
      const n = (r.termCount ?? 0).toLocaleString()
      state.messages.push({ kind: 'ok', text: `已导入“${r.title}”，共 ${n} 条词条${r.replaced ? '（已替换旧版本）' : ''}` })
    } else if (r.code !== 'DUPLICATE') {
      state.messages.push({ kind: 'error', text: `${fileName(r.path)}：${r.error ?? '导入失败'}` })
    }
  }
  return items.filter((r) => r.code === 'DUPLICATE')
}

async function importFromDialog(kind: 'word' | 'grammar'): Promise<void> {
  if (!api || state.busy) return
  state.busy = true
  state.messages = []
  const off = api.dictionary.onProgress((p) => {
    state.progress = { file: fileName(p.path), pct: p.total > 0 ? Math.round((p.done / p.total) * 100) : 0, stage: STAGE_TEXT[p.stage] }
  })
  try {
    const first = await api.dictionary.import({ kind })
    const dups = report(first)
    // 同名词典：逐个问用户要不要替换，不替用户决定
    const replace = dups.filter((d) => window.confirm(`已经导入过“${d.title}”。要用这个文件替换它吗？\n（新的导入成功之后才会删除旧的）`)).map((d) => d.path)
    if (replace.length > 0) report(await api.dictionary.import({ paths: replace, replace: true, kind }))
  } catch (e) {
    state.messages.push({ kind: 'error', text: ipcMessage(e, '导入失败') })
  } finally {
    off()
    state.progress = null
    state.busy = false
    await refresh()
  }
}

async function setEnabled(id: number, enabled: boolean): Promise<void> {
  if (!api) return
  await api.dictionary.setEnabled(id, enabled)
  await refresh()
}

/** 把第 index 本词典往前（-1）或往后（+1）挪一位，决定查词时谁的释义排在前面 */
async function move(index: number, delta: -1 | 1): Promise<void> {
  if (!api) return
  const ids = state.list.map((d) => d.id)
  const j = index + delta
  if (j < 0 || j >= ids.length) return
  ;[ids[index], ids[j]] = [ids[j], ids[index]]
  await api.dictionary.reorder(ids)
  await refresh()
}

async function remove(id: number): Promise<void> {
  if (!api) return
  const d = state.list.find((x) => x.id === id)
  if (!d || !window.confirm(`删除词典“${d.title}”？\n它的所有词条和图片都会被删掉（原来的 zip 文件不受影响）。`)) return
  try {
    await api.dictionary.remove(id)
  } catch (e) {
    state.messages.push({ kind: 'error', text: ipcMessage(e, '删除失败') })
  }
  await refresh()
}

export function useDictionaries() {
  return { state, refresh, importFromDialog, setEnabled, move, remove, starter, installStarter, hasWords }
}
