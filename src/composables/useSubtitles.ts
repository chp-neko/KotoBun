import { computed, ref, shallowRef } from 'vue'
import type { SubtitlePartial, SubtitleRange } from '../../electron/shared/ipc'
import type { Cue, CueEdits, LangSetting, SubtitleFile, SubtitleFileInfo, SubtitleSource } from '../types'
import { readTextFile } from '../lib/decode'
import { guessLangFromFileName } from '../lib/subtitle/lang'
import { parseSubtitle } from '../lib/subtitle/parse'
import { countByLang, mergeSegments, toSegments } from '../lib/subtitle/merge'
import { japaneseOcrRegion, type Box } from '../lib/hardsub'

let nextFileId = 1

// 列表序号随字幕源增减而变化，用原始时间和基准语言的原文辨认句子。
function cueKey(cue: Cue) {
  const lang = cue.ja ? 'ja' : cue.zh ? 'zh' : 'other'
  return JSON.stringify([cue.start, cue.end, lang, cue[lang]])
}

/** 管理已加载的字幕文件，并把它们合并成双语字幕 */
export function useSubtitles() {
  const files = ref<SubtitleFile[]>([])
  const errors = ref<string[]>([])

  /** 界面展示用：每个文件各语言的片段数（随语言设置变化） */
  const infos = computed<SubtitleFileInfo[]>(() =>
    files.value.map((f) => ({ ...f, stats: countByLang(toSegments(f.cues, f.lang)) })),
  )

  // 临时台词参与查词和校对，但不会写进分集的文件选择或语言设置。
  const partial = shallowRef<{ through: number; ranges: SubtitleRange[]; cues: Cue[]; hasJapanese: boolean }>()
  function showPartial({ ja, zh, through, ranges }: SubtitlePartial) {
    if (files.value.length || (!ranges && partial.value && through < partial.value.through)) return
    const cues = mergeSegments([
      ...toSegments(parseSubtitle(ja), 'ja'),
      ...toSegments(parseSubtitle(zh), 'zh'),
    ])
    if (!cues.length && (!ranges?.length || ja.trim() || zh.trim())) return
    partial.value = { through, ranges: ranges ?? [[0, through]], cues, hasJapanese: cues.some(c => !!c.ja) }
  }
  function clearPartial() {
    partial.value = undefined
  }
  const originalCues = computed(() => partial.value?.cues ??
    mergeSegments(files.value.flatMap((f) => toSegments(f.cues, f.lang))),
  )
  const edits = shallowRef<CueEdits>({})
  const ocrFixes = shallowRef<Record<string, string>>({})
  // 保留识别原文作为手动修改的键，自动纠错只改变显示的默认值。
  const reviewed = computed(() => {
    if (!Object.keys(ocrFixes.value).length) return originalCues.value
    return originalCues.value.map(cue => {
      const ja = ocrFixes.value[cueKey(cue)]
      return ja ? { ...cue, ja } : cue
    })
  })
  const cues = computed(() => {
    if (!Object.keys(edits.value).length) return reviewed.value
    return reviewed.value.map(cue => {
      const patch = edits.value[cueKey(originalCues.value[cue.id])]
      return patch ? { ...cue, ...patch } : cue
    })
  })

  function editCue(cue: Cue, ja: string, zh: string) {
    if (cues.value[cue.id] !== cue) return
    const original = reviewed.value[cue.id]
    const key = cueKey(originalCues.value[cue.id])
    const next = { ...edits.value }
    const patch: CueEdits[string] = {}
    if (ja !== original.ja) patch.ja = ja
    if (zh !== original.zh) patch.zh = zh
    if (Object.keys(patch).length) next[key] = patch
    else delete next[key]
    edits.value = next
  }

  async function reviewOcr(layout: string, read: (start: number, region: Box, end: number) => Promise<string>,
    current: () => boolean, save: () => void) {
    const region = japaneseOcrRegion(layout)
    if (!region) return
    const source = originalCues.value
    const active = () => current() && source === originalCues.value
    for (const cue of source) {
      // 仅复核旧缓存中数字密集、夹杂异常符号的行。日期、金额和普通编号跳过。
      if (!/\d[¥￥$#<>\\](?!\d)/.test(cue.ja) || (cue.ja.match(/\d+/g)?.length ?? 0) < 4) continue
      const key = cueKey(cue)
      if (ocrFixes.value[key] || edits.value[key]?.ja !== undefined) continue
      if (!active()) return
      const ja = await read(cue.start, region, cue.end)
      if (!active()) return
      if (ja && ja !== cue.ja && edits.value[key]?.ja === undefined) {
        ocrFixes.value = { ...ocrFixes.value, [key]: ja }
        save()
      }
    }
  }

  function addText(name: string, text: string, source: SubtitleSource = '外挂字幕') {
    const raw = parseSubtitle(text, name)
    if (raw.length === 0) {
      errors.value.push(name + '：没有解析到任何字幕，请确认格式')
      return false
    }
    clearPartial()
    const existing = files.value.find(f => f.name.toLowerCase() === name.toLowerCase())
    if (existing) Object.assign(existing, { cues: raw, source })
    else files.value.push({ id: nextFileId++, name, source, cues: raw, lang: guessLangFromFileName(name) })
    return true
  }

  async function addFile(file: File, current = () => true) {
    try {
      const text = await readTextFile(file)
      return current() && addText(file.name, text, '手动导入')
    } catch (e) {
      if (current()) errors.value.push(`${file.name}：读取失败（${e instanceof Error ? e.message : String(e)}）`)
      return false
    }
  }

  function setLang(id: number, lang: LangSetting) {
    const f = files.value.find((x) => x.id === id)
    if (f) f.lang = lang
  }

  function removeFile(id: number) {
    files.value = files.value.filter((f) => f.id !== id)
  }

  function clearErrors() {
    errors.value = []
  }

  return { files, infos, cues, edits, editCue, ocrFixes, reviewOcr, errors, addText, addFile, setLang, removeFile, clearErrors,
    partial, showPartial, clearPartial }
}
