import { ref, shallowRef } from 'vue'
import { loadTokenizer, type Token, type Tokenizer } from '../lib/japanese'

export type TokenizerStatus = 'loading' | 'ready' | 'error'

let tokenizerPromise: Promise<Tokenizer> | undefined

/** 播放器和手动搜索复用同一份分词词典。 */
export function getTokenizer() {
  return tokenizerPromise ??= loadTokenizer(import.meta.env.BASE_URL + 'dict/').catch(error => {
    tokenizerPromise = undefined
    throw error
  })
}

/** 异步加载分词器，并缓存每一行的分词结果 */
export function useTokenizer() {
  const status = ref<TokenizerStatus>('loading')
  const error = ref('')
  const tokenizer = shallowRef<Tokenizer | null>(null)
  const cache = new Map<string, Token[]>()

  getTokenizer()
    .then((t) => {
      tokenizer.value = t
      status.value = 'ready'
    })
    .catch((e) => {
      status.value = 'error'
      error.value = e instanceof Error ? e.message : String(e)
    })

  /** 分词器未就绪时返回 null，调用方应退回显示纯文本 */
  function tokenize(line: string): Token[] | null {
    const tk = tokenizer.value
    if (!tk) return null
    let hit = cache.get(line)
    if (!hit) {
      hit = tk.tokenize(line)
      if (cache.size > 2000) cache.clear()
      cache.set(line, hit)
    }
    return hit
  }

  return { status, error, tokenizer, tokenize }
}
