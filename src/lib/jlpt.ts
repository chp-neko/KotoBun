import vocabulary from './jlptVocabulary.json'

export const levels = ['N5', 'N4', 'N3', 'N2', 'N1'] as const
type Level = typeof levels[number]
const grammar: Record<Level, string[]> = {
  N5: ['～ている','～たりする','～なくてもいい','～てもいい','～てはいけない','～てください','～ないでください','～たことがある','～ことができる','～なければならない','～なくてはいけない'],
  N4: ['～てほしい','～ていただく','～ことがある','～のに（用途・所要）','～のに（逆接）','～てみてください','～ことになる','～ことにする','～ようになる','～ようにする','～てしまう','～ておく','～てみる','～かもしれない','～つもりだ'],
  N3: ['～させていただく','～といえば','～わけではない','～に違いない'],
  N2: [], N1: [],
}

function index(entries: Record<Level, string[]>) {
  const map = new Map<string, Level>()
  for (const level of levels) {
    for (const term of entries[level]) if (!map.has(term)) map.set(term, level)
  }
  return map
}
const words = index(vocabulary)
const patterns = index(grammar)
export function studyLevel(term: string, mode: 'grammar' | 'words') {
  return (mode === 'grammar' ? patterns.get(term) : words.get(term.normalize('NFKC'))) ?? '未分级'
}
