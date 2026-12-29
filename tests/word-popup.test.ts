import { createRenderer, nextTick } from 'vue'
import { readFileSync } from 'node:fs'
import * as vue from 'vue'
import { compile } from '@vue/compiler-dom'
import { compileScript, parse } from '@vue/compiler-sfc'
import { afterEach, expect, it, vi } from 'vitest'
import type { LookupRequest } from '../electron/shared/ipc'

class TestNode {
  parent: TestNode | null = null
  children: TestNode[] = []
  props: Record<string, unknown> = {}
  constructor(public tag: string, public text = '') {}
  get content(): string { return this.text + this.children.map(child => child.content).join('') }
  find(predicate: (node: TestNode) => boolean): TestNode | undefined {
    if (predicate(this)) return this
    for (const child of this.children) {
      const result = child.find(predicate)
      if (result) return result
    }
  }
}

function remove(node: TestNode) {
  if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
  node.parent = null
}

const renderer = createRenderer<TestNode, TestNode>({
  createElement: tag => new TestNode(tag),
  createText: value => new TestNode('#text', value),
  createComment: () => new TestNode('#comment'),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.text = text; node.children = [] },
  patchProp: (node, prop, _old, value) => { node.props[prop] = value },
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  insert(node, parent, anchor) {
    remove(node)
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
    node.parent = parent
  },
  remove,
})

afterEach(() => { vi.unstubAllGlobals() })

it('点名词后可分别收藏本词和原句的语法，并打开语法库样式的词典原文', async () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  const lookup = vi.fn(async ({ kind, base }: LookupRequest) => ({
    entries: [{ dictId: 1, dictTitle: '测试辞典', expression: base, reading: '', html: '<p>词典正文</p>',
      summary: [kind === 'grammar' ? '推测' : '主题曲'], match: 'base' }],
    styles: {}, notes: {},
  }))
  vi.stubGlobal('window', {
    innerWidth: 1280, innerHeight: 800, clearInterval,
    api: { dictionary: { lookup, list: async () => [{ id: 1 }] } },
  })
  vi.stubGlobal('document', new EventTarget())
  const { default: WordPopup } = await import('../src/components/WordPopup.vue')
  const { default: DictionaryArticle } = await import('../src/components/DictionaryArticle.vue')
  const { default: DictionaryEntry } = await import('../src/components/DictionaryEntry.vue')
  // Vitest compiles .vue files for SSR. Mount their client templates on the same real setup functions.
  for (const [name, component] of Object.entries({ WordPopup, DictionaryArticle, DictionaryEntry })) {
    const source = readFileSync(new URL('../src/components/' + name + '.vue', import.meta.url), 'utf8')
    const descriptor = parse(source).descriptor
    const { bindings } = compileScript(descriptor, { id: name })
    const { code } = compile(descriptor.template!.content, { prefixIdentifiers: true, bindingMetadata: bindings })
    Object.assign(component, { render: new Function('Vue', code)(vue) })
  }
  const clip = {
    path: 'D:/剧集/第一集.mp4', cueStart: 1202, start: 1202.5, end: 1205,
    ja: 'これは何の主題歌でしょう？', zh: '这是哪部剧的主题曲呢？',
    word: '主題歌', reading: 'しゅだいか', surface: '主題歌', kind: '单词' as const, meaning: '', learned: false,
  }
  const info = { ...clip, pos: '名詞', rect: { top: 690, bottom: 720, left: 100, right: 160 } }
  const root = new TestNode('root')
  const app = renderer.createApp(WordPopup, { clip, info })
  app.provide(Symbol.for('v-scx'), { modules: new Set() })
  app.component('DictionaryArticle', DictionaryArticle)
  app.component('DictionaryEntry', DictionaryEntry)
  async function click(label: string) {
    const node = root.find(node => node.tag === 'button' && node.content.includes(label))
    expect(node, '缺少按钮 ' + label).toBeDefined()
    expect(node!.props.disabled).toBeFalsy()
    ;(node!.props.onClick as () => void)()
    await nextTick()
  }
  app.mount(root)
  try {
    await vi.waitFor(() => expect(root.find(node => node.tag === 'button' && node.content.includes('加入生词库'))?.props.disabled).toBe(false))
    await click('加入生词库')
    await click('加入语法库')
    const saved = JSON.parse(storage.get('subtrainer.studyBook.v1') ?? '[]')
    expect(saved).toHaveLength(2)
    const context = { path: clip.path, ja: clip.ja, zh: clip.zh, cueStart: clip.cueStart, start: clip.start, end: clip.end }
    expect(saved).toContainEqual(expect.objectContaining({ ...context, word: '主題歌', kind: '单词', reading: 'しゅだいか' }))
    expect(saved).toContainEqual(expect.objectContaining({ ...context, word: '～でしょう', surface: 'でしょう', kind: '语法', reading: '' }))
    if (!root.find(node => String(node.props.class).includes('reader-layout'))) await click('でしょう')
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ kind: 'grammar', base: '～でしょう' }))
      expect(root.find(node => String(node.props.class).includes('reader-layout'))).toBeDefined()
    })
  } finally {
    app.unmount()
  }

  const ja = '運んでもらえた。次も運んでもらえる？'
  const surface = 'でもらえ'
  const selectionStart = ja.lastIndexOf(surface)
  const second = renderer.createApp(WordPopup, {
    clip: { ...clip, ja, word: surface, surface, kind: '表达', reading: '' },
    info: { word: surface, surface, selectionStart, pos: '', reading: '', rect: info.rect },
  })
  second.provide(Symbol.for('v-scx'), { modules: new Set() })
  second.component('DictionaryArticle', DictionaryArticle)
  second.component('DictionaryEntry', DictionaryEntry)
  second.mount(root)
  try {
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'grammar', base: '～てもらえる', surface: 'でもらえる',
      }))
      expect(root.find(n => n.tag === 'mark')?.content).toBe('でもらえる')
      expect(root.find(n => String(n.props.class).includes('reader-layout'))).toBeDefined()
    })
    await click('加入语法库')
    expect(JSON.parse(storage.get('subtrainer.studyBook.v1') ?? '[]')).toContainEqual(expect.objectContaining({
      ja, kind: '语法', word: '～てもらえる', surface: 'でもらえる',
    }))
  } finally {
    second.unmount()
  }
})
