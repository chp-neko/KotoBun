import { grammarContext } from './grammarContext'
import { grammarReview } from './grammarReview'
import { grammarLabel } from './review'
import type { StudyClip } from './studyBook'

// 每条只放一个学习目标。没有可靠的语境线索时，讲明共通含义和判断方法。
const guides: Record<string, [string, string]> = {
  '～てしまう': ['强调动作完成或事情已经发生', '听到「全部」时留意完成的意思。说话人是否感到懊恼，还要听前后文和语气。'],
  '～ている': ['描述某个时点的动作或状态', '看前面的动词和时间词。「今、本を読んでいる」是正在读，「毎朝読んでいる」是每天读。'],
  '～でしょう': ['大概……吧', '陈述时常译成“大概……吧”，句末升调时常是在确认“……对吧”。'],
  '～といえば': ['说起……', '前面是话题，后面接由这个话题想到的事。'],
  '～てほしい': ['希望……', '看前面的动作是谁做的，就知道说话人希望谁做什么。'],
  '～させていただく': ['请允许我……', '说话人谦逊地说明自己获准做某事。'],
  '～ていただく': ['请对方帮忙做……', '动作由对方完成，说话人谦逊地表达受益。'],
  '～たりする': ['举一个有代表性的例子', '看「たり」前的动作。还有其他可能，句中没有一一列出。'],
  '～ことがある': ['有这样的情况', '前面是动词基本形时，常表示有时会做某事。'],
  '～のに': ['先看「のに」后面的内容', '后面说花费时是“做……需要”，出现意外结果时是“明明……却……”。'],
  '～のに（用途・所要）': ['说明做某件事的用途或所需条件', '前面的动作是目的，后面常说要用什么或花多少时间。'],
  '～ことになる': ['事情有了这样的结果', '看前面的内容是已经定下的安排，还是由事实推出来的结果。'],
  '～ことにする': ['决定……', '重点是说话人作了选择。「なかったことにする」常表示“就当没发生过”。'],
  '～ことができる': ['能够……', '前面是可以做的事。看主语和场合，分辨是个人能力还是条件允许。'],
  '～ようになる': ['逐渐变得……', '对比以前和现在，找出发生变化的能力或习惯。'],
  '～ようにする': ['尽量做到……', '前面是有意识地努力实现的目标。'],
  '～てもいい': ['可以这样做', '句尾的「ですか」常在征求许可，「よ」常在告诉对方可以做。'],
  '～ておく': ['为了之后的需要先做安排', '看动作是在做准备，还是让某个状态继续保持。'],
  '～つもりだ': ['说话人心里的打算或认定', '前接动词原形常表示打算，接过去形常表示自认为已经做了。'],
  '～てくる': ['朝当前的位置或时间发展', '移动时看「来」的方向。说变化时，重点是从过去一直发展到现在。'],
  '～ていく': ['从这里向前发展', '移动时看离开的方向。说变化时，重点是从现在起的趋势。'],
}

export type AnswerHint = { title: string; meaning: string; reason?: string }

export function grammarHint(clip: StudyClip, surface: string): AnswerHint | undefined {
  const label = grammarLabel(clip.word)
  const personal = clip.meaning.trim()
  if (personal) return { title: '我的本句释义', meaning: personal }
  const local = grammarContext(label, surface, clip.ja, clip.zh)
  if (local) return { title: '本句用法', ...local }
  const form = surface.replace(/\s/g, '')
  const info = grammarReview(label, surface, clip.ja)
  if (label === '～てしまう' && info.form && /(?:[てで]しまった|[ちじ]ゃった)$/.test(form)) {
    return { title: '从词形可以看出', meaning: '这个动作已经发生了', reason: (/^[ちじ]ゃ/.test(form) ? '「' + form + '」是「' + form.replace(/^ちゃ/, 'てしま').replace(/^じゃ/, 'でしま') + '」的口语形式。' : '') + '是否带有遗憾，要结合前后文和语气判断。' }
  }
  const guide = guides[label]
  if (guide) return { title: '句型要点', meaning: guide[0], reason: guide[1] }
  if (info.explanation) return { title: '句型要点', meaning: info.explanation, reason: info.form }
  const saved = clip.senses?.find(s => s.trim())
  if (saved) return { title: '收藏时的释义', meaning: saved.trim() }
}

// 只使用词条中的释义区，避免把英译、例句或其他句型的标题当成本句意思。
export function dictionaryHint(label: string, entries: {expression:string; html:string; summary:string[]; dictTitle:string}[]): AnswerHint | undefined {
  const normalize = (term: string) => term.replace(/^[～〜~]/, '').replace(/（[^）]*）$/, '').replace(/\s/g, '')
  for (const entry of entries) {
    if (normalize(entry.expression) !== normalize(label)) continue
    const tpl = document.createElement('template')
    tpl.innerHTML = entry.html
    const root = tpl.content
    root.querySelectorAll('rt, .en, .examples, .eb-example, .translationHeader, [data-orgtag="example"]').forEach(el => el.remove())
    const section = [...root.querySelectorAll('.eb-section')].find(s => /解説|意味/.test(s.querySelector('.eb-heading')?.textContent ?? ''))
    const texts = [
      root.querySelector('.patternTranslation.zh, .explains .translationBlock.zh, .explains .translationRow.zh, .explains .translationContent.zh')?.textContent,
      section?.querySelector('.eb-lines')?.textContent,
      root.querySelector('[data-sc-content="glossary"], [data-orgtag="meaning"]')?.textContent,
      ...entry.summary,
    ]
    for (const text of texts) {
      const line = text?.trim().split(/[\r\n]/)[0].replace(/\s+/g, ' ').trim()
      if (!line || normalize(line) === normalize(label) || line.length > 120 || !/[\u3040-\u30ff\u3400-\u9fff]/.test(line)) continue
      return { title: '词典参考', meaning: line, reason: entry.dictTitle }
    }
  }
}
