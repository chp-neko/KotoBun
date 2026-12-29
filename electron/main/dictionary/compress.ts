/**
 * 释义的压缩。
 *
 * 一本词典里几十万条释义的结构几乎一样（同样的几十层标签嵌套），单条单独压缩共享不到这些重复。
 * 解决办法是给压缩器一个“预设字典”：导入时从这本词典自己的词条里抽样，拼成一个 32KB 的字典，
 * 之后每条释义都用它压缩，压缩器一开始就“认识”这些结构。
 *
 * 在 Jitendex 日中辞典上实测：逐条压缩只能压到原大小的 39%，用预设字典压到 13%，
 * 压缩加解压一条平均 0.055 毫秒。
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'

/** deflate 的窗口只有 32KB，字典再大也只有最后 32KB 有用 */
export const ZDICT_SIZE = 32 * 1024

const MIN_SAMPLE = 200
const MAX_SAMPLE = 6000

/**
 * 从样本里拼出预设字典。
 * 优先选长度适中的样本（太短的没有结构可学，太长的会占满字典），按间隔取，尽量覆盖不同写法。
 * 样本太少（比如只有几条）时返回 null，调用方就不用字典，照常压缩。
 */
export function trainDictionary(samples: Buffer[]): Buffer | null {
  const usable = samples.filter((s) => s.length >= MIN_SAMPLE && s.length <= MAX_SAMPLE)
  if (usable.length < 8) return null

  const byLen = [...usable].sort((a, b) => a.length - b.length)
  const median = byLen[byLen.length >> 1].length
  const typical = usable.filter((s) => s.length >= median / 2 && s.length <= median * 3)
  const pool = typical.length >= 8 ? typical : usable

  // 间隔取样：先取一个间隔大的，覆盖整个池子；没填满再换间隔小的补
  const picked: Buffer[] = []
  const seen = new Set<number>()
  let total = 0
  for (let stride = Math.max(1, Math.floor(pool.length / 64)); stride >= 1 && total < ZDICT_SIZE; stride = Math.floor(stride / 2)) {
    for (let i = 0; i < pool.length && total < ZDICT_SIZE; i += stride) {
      if (seen.has(i)) continue
      if (total + pool[i].length > ZDICT_SIZE) continue
      seen.add(i)
      picked.push(pool[i])
      total += pool[i].length
    }
    if (stride === 1) break
  }
  if (total < 2048) return null
  return Buffer.concat(picked)
}

export function compress(data: string, zdict: Buffer | null): Buffer {
  const buf = Buffer.from(data, 'utf8')
  return deflateRawSync(buf, zdict ? { level: 6, dictionary: zdict } : { level: 6 })
}

export function decompress(data: Uint8Array, zdict: Buffer | null): string {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  return inflateRawSync(buf, zdict ? { dictionary: zdict } : undefined).toString('utf8')
}
