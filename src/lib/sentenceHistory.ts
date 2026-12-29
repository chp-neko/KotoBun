import type { AiConfig, AiContext, AiTurn } from '../../electron/shared/ipc'
import { transaction } from './learningData'
import { pathKey } from './studyBook'

// 本地定位信息只用于查找记录，不能随着问题发送给模型。
export interface ChatContext extends AiContext {
  path: string
  cueStart: number
}

export interface Conversation {
  includeAfter: boolean
  turns: AiTurn[]
}

// 问答缓存独立于手动收藏和学习备份，每个选区和模型只读取自己的记录。
const database = ['kotobun-sentence-chat', 'conversations'] as const

export function conversationKey(context: ChatContext, config: AiConfig) {
  const { path, cueStart, current, selection } = context
  return [pathKey(path), cueStart, current.trim(), selection.trim(), config.mode, config.baseUrl, config.model]
}

type Key = ReturnType<typeof conversationKey>

export async function readConversation(key: Key): Promise<Conversation | undefined> {
  let result: Conversation | undefined
  await transaction(database, 'readonly', store => {
    const request = store.get(key)
    request.onsuccess = () => { result = request.result }
  })
  return result
}

export function writeConversation(key: Key, value: Conversation | null) {
  return transaction(database, 'readwrite', store => {
    if (value) store.put(value, key)
    else store.delete(key)
  })
}

// 与视频库改名、重新定位同步。已有目标记录时保留两边的数据。
export async function renameConversations(from: string, to: string) {
  const oldPath = pathKey(from)
  const newPath = pathKey(to)
  if (oldPath === newPath) return
  await transaction(database, 'readwrite', store => {
    const request = store.openCursor(IDBKeyRange.bound([oldPath], [oldPath, []]))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const target = [newPath, ...(cursor.key as Key).slice(1)]
      const lookup = store.getKey(target)
      lookup.onsuccess = () => {
        if (lookup.result === undefined) {
          store.add(cursor.value, target)
          cursor.delete()
        }
        cursor.continue()
      }
    }
  })
}
