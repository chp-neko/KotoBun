import { reactive } from 'vue'
import { api, ipcMessage } from '../lib/desktop'
import { SubtitleProgress } from '../lib/subtitle/progress'

type Outcome = 'done' | 'empty' | 'failed'
type TaskState = 'queued' | 'running' | 'paused' | Outcome
type TaskAction = 'pause' | 'resume' | 'delete'

export interface SubtitleTask {
  path: string
  name: string
  url: string
  message: string
  percent?: number
  eta?: string
  state: TaskState
  readonly active: boolean
  pending?: TaskAction
  error?: string
}

export const subtitleTasks = reactive<SubtitleTask[]>([])
const handles = new Map<string, SubtitleTask>()
const progress = new WeakMap<SubtitleTask, SubtitleProgress>()
const deleted = new Set<(task: SubtitleTask) => void | Promise<void>>()

export function onSubtitleTaskDeleted(callback: (task: SubtitleTask) => void | Promise<void>) {
  deleted.add(callback)
  return () => deleted.delete(callback)
}

function removeTask(task: SubtitleTask) {
  const index = subtitleTasks.indexOf(task)
  if (index >= 0) subtitleTasks.splice(index, 1)
  for (const [url, entry] of handles) if (entry === task) handles.delete(url)
}

export function startSubtitleTask(path: string, name: string, url: string, recovered = false) {
  const existing = subtitleTasks.find(task => task.path === path)
  if (existing && (existing.active || existing.state === 'paused' || existing.pending)) {
    handles.set(url, existing)
    existing.url = url
    return existing
  }
  if (existing) removeTask(existing)
  const task = reactive<SubtitleTask>({ path, name, url, message: '等待处理', state: 'queued',
    get active() { return this.state === 'queued' || this.state === 'running' } })
  if (recovered) subtitleTasks.push(task)
  else subtitleTasks.unshift(task)
  handles.set(url, task)
  return task
}

export function finishSubtitleTask(task: SubtitleTask, state: Outcome, message: string) {
  if (task.pending === 'delete' || !subtitleTasks.includes(task)) return
  progress.delete(task)
  Object.assign(task, { state, message, percent: undefined, eta: undefined, error: undefined })
}

export function updateSubtitleTask(url: string, line: string, restoredPercent?: number) {
  const task = handles.get(url)
  if (!task || task.url !== url || task.pending === 'delete' || (!task.active && task.state !== 'paused')) return
  let meter = progress.get(task)
  if (!meter) progress.set(task, meter = new SubtitleProgress())
  const { message, percent, eta } = meter.read(line)
  if (message.includes('已暂停')) {
    task.state = 'paused'
  } else if (/排队|等待处理/.test(message)) {
    task.state = 'queued'
  } else {
    task.state = 'running'
  }
  task.message = message
  task.percent = percent ?? restoredPercent ?? task.percent
  task.eta = eta
  return task
}

export async function controlSubtitleTask(task: SubtitleTask, action: TaskAction) {
  if (!api || task.pending || !subtitleTasks.includes(task)) return
  task.pending = action
  task.error = undefined
  try {
    await api.video.controlSubtitles(task.url, action)
    if (action === 'delete') {
      for (const callback of deleted) await callback(task)
      removeTask(task)
    } else if (action === 'pause' && task.active) {
      updateSubtitleTask(task.url, '已暂停')
    } else if (action === 'resume' && task.state === 'paused') {
      updateSubtitleTask(task.url, '等待处理')
    }
  } catch (e) {
    task.error = ipcMessage(e)
  } finally {
    task.pending = undefined
  }
}
