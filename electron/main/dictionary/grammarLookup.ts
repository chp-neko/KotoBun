import { toHiragana } from './kana'
import { detectGrammar, selectedGrammar } from '../../../src/lib/grammar'

const positive = ['得る', 'うる', 'える']
const negative = ['得ない', 'えない']
const combined = ['得る / 〜得ない', '得る・〜得ない']
const related = [
  ['ざるを得ない', 'ざるをえない'],
  ['を禁じ得ない', 'をきんじえない', '禁じ得ない', 'きんじえない'],
  ['やむを得ない', 'やむをえない'],
]

// 辞书对复合句型的拆分不同。只向下查组成部分，不能由「てください」反查所有复合句。
const alternatives: Record<string, string[]> = {
  'でしょう': ['だろう'],
  'てもらえる': ['てもらう', 'て貰える', 'て貰う'],
  'てもらう': ['て貰う'],
  'ていただく': ['て頂く'],
  'させていただく': ['させて頂く', 'ていただく', 'て頂く'],
  'てみてください': ['てみる', 'てください'],
  'てほしい': ['て欲しい'],
  'てください': ['て下さい'],
  'ないでください': ['ないで下さい', 'ないで'],
  'たことがある': ['ことがある'],
  'たばかりだ': ['たばかり'],
  'てばかり': ['てばかりいる'],
  'でばかり': ['てばかりいる'],
  'ばっかり': ['ばかり'],
  'ばっか': ['ばかり'],
  'に違いない': ['にちがいない'],
  'にすぎない': ['に過ぎない'],
  'に限らない': ['にかぎらない'],
  'とは限らない': ['とはかぎらない'],
  'かもしれない': ['かも知れない'],
  'ていく': ['て行く'],
  'てくる': ['て来る'],
  'たり': ['たりする'],
  'だり': ['たり', 'たりする'],
  'くらい': ['ぐらい'],
  'ぐらい': ['くらい'],
}

// 对内置句型以外的辞书词头，只还原选区末尾。候选必须精确命中已启用的词典。
function inflectedHeadwords(value: string) {
  const forms = new Set<string>()
  const plain = value.replace(/(?:よね|[よねかな])$/, '')
  const replace = (ending: RegExp, ...bases: string[]) => {
    const m = plain.match(ending)
    if (!m || !m.index) return
    for (const base of bases) forms.add(plain.slice(0, m.index) + base)
  }
  replace(/(?:では|じゃ)(?:なかった|なかったです|ない|ありません(?:でした)?)$/, 'ではない')
  replace(/(?:です|でした|だった|だったら|だろう)$/, 'だ', '')
  replace(/(?:くありません(?:でした)?|くなかった|くない|ければ)$/, 'い')
  replace(/(?:なかった|なくて|なければ|ないです|ません(?:でした)?)$/, 'ない')
  replace(/(?:しました|していた|している|していました|します|した|しない|しません(?:でした)?)$/, 'する')
  replace(/(?:なりました|なります|なった|なっている|なっていた)$/, 'なる')
  replace(/(?:ました|ます|ません(?:でした)?|ましょう)$/, 'る')
  const verb = plain.match(/([いきぎしちにびみり])(?:ました|ます|ません(?:でした)?|ましょう)$/)
  if (verb?.index) forms.add(plain.slice(0, verb.index) + 'うくぐすつぬぶむる'['いきぎしちにびみり'.indexOf(verb[1])])
  return [...forms].filter(f => f.length >= 2 && f !== value)
}

// 保留原词头参与精确匹配。额外接受从词典小标题复制的「Ｖ－…」等接续标记。
export function grammarSearchText(value: string) {
  return toHiragana(value.normalize('NFKC').trim())
    .replace(/\s/g, '').replace(/^[~〜]/, '').replace(/\([^)]*\)$/, '')
    .replace(/^(?:\d+[.)、]?)?[VNA][-‐−+~〜]/i, '').replace(/[、。?!…」』，,.]+$/, '')
}

// 仅当原词头和活用均未命中时补「だ」，否则「つもり」等会重复显示整篇正文。
export function grammarCompletion(base: string): string[] {
  const clean = grammarSearchText(base)
  if (!/^[ぁ-ゖ\p{Script=Han}々ー]{2,30}$/u.test(clean) || clean.endsWith('だ')) return []
  return headwords(clean + 'だ')
}

function headwords(value: string) {
  return ['', '～', '〜', '~'].map(prefix => prefix + value)
}

export function grammarLookupForms(base: string, includeRelated = false): Map<string, number> {
  const forms = new Map<string, number>()
  function add(value: string, rank: number) {
    if (value && rank < (forms.get(value) ?? Infinity)) forms.set(value, rank)
  }
  function addHeadword(value: string, rank: number) {
    for (const form of headwords(value)) add(form, rank)
  }

  const headword = toHiragana(base.trim()).replace(/^[～〜~]/, '').replace(/（[^）]*）$/, '')
  add(base, 0)
  if (!headword) return forms
  addHeadword(headword, 0)
  function expand(key: string, rank: number) {
    addHeadword(key, rank)
    if (Object.hasOwn(alternatives, key)) {
      for (const entry of alternatives[key]) addHeadword(entry, rank + 1)
    }
    if (/^(?:たりする|[.…]+たり[.…～〜~]+たりする)$/.test(key)) {
      addHeadword('たりする', rank + 1)
      addHeadword('たり', rank + 1)
    }
    if (positive.includes(key) || negative.includes(key)) {
      for (const entry of [...positive, ...negative, ...combined]) addHeadword(entry, rank + 1)
      if (includeRelated) {
        for (const entry of related.flat()) addHeadword(entry, rank + 2)
      }
    }
    for (const group of related) {
      if (group.includes(key)) {
        for (const entry of group) addHeadword(entry, rank + 1)
      }
    }
  }
  const clean = grammarSearchText(base)
  if (!clean) return forms
  expand(clean, 0)
  // 单独输入的浊音形式没有前面的动词，不能沿用整句识别时的接续判断。
  const lookup = clean.replace(/^で(?=み|見|くれ|あげ|来|くる|いく|行|ばかりい)/, 'て')
  const hit = selectedGrammar(lookup, lookup)
  if (hit) {
    const lemma = hit.label.slice(1).replace(/（[^）]*）$/, '')
    if (lemma !== clean) expand(lemma, 1)
  } else {
    if (/^[てで](?:る|た|たら|ない|なかった|ます|ました|ません(?:でした)?)$/.test(clean)) expand('ている', 1)
    if (/^[とど](?:く|いた|いて|けば|きます|きました|かない|かなかった)$/.test(clean)) expand('ておく', 1)
    if (/^[てで](?:もら|貰)え$/.test(clean)) expand('てもらえる', 1)
    if (/^[てで](?:いただ|頂)[きけ]$/.test(clean)) expand('ていただく', 1)
    for (const candidate of inflectedHeadwords(clean)) expand(candidate, 2)
    // 手动粘贴整句时，按出现顺序查其中的语法。字幕划选仍只匹配所选片段。
    if (includeRelated) {
      for (const [i, part] of detectGrammar(lookup).slice(0, 6).entries()) {
        expand(part.label.slice(1).replace(/（[^）]*）$/, ''), 4 + i)
      }
    }
  }
  return forms
}
