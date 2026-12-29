import type { Api } from '../../electron/shared/ipc'

/** 桌面版里是预加载脚本提供的接口；在普通浏览器里是 null，这时桌面功能一律不可用 */
export const api: Api | null = typeof window !== 'undefined' && window.api ? window.api : null
export const isDesktop = api !== null

/**
 * 主进程抛出的错误到了界面，消息会变成
 *   “Error invoking remote method 'video:register': Error: 不是受支持的视频文件”
 * 只留最后那句人话。
 */
export function ipcMessage(e: unknown, fallback = '操作失败'): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : ''
  const m = /Error: ([^\n]+)$/.exec(raw)
  const msg = (m ? m[1] : raw).trim()
  return msg || fallback
}
