import { detectGrammar } from './grammar'

type Context = { meaning: string; reason: string }

function shimau(before: string, form: string, translation: string): Context | undefined {
  const expanded = form.replace(/^ちゃ/, 'てしま').replace(/^じゃ/, 'でしま')
  const short = expanded !== form ? '「' + form + '」是「' + expanded + '」的口语缩略形式，' : ''
  if (/^[てで]しまおう$/.test(expanded)) {
    const meaning = /寝$/.test(before) ? '干脆睡一觉吧' : '干脆就这么做吧'
    return { meaning, reason: short + '「しまおう」是「しまう」的意志形，表示下决心去做前面的动作。' }
  }
  if (!/^[てで]しま(?:った|いました)$/.test(expanded)) return
  if (/(?:わざと|あえて|故意に)/.test(before)) return
  const accident = before.match(/(?:忘れ|失くし|間違え|遅れ|失敗し)$/)?.[0]
  const careless = /うっかり|つい(?!に)|思わず/.test(before) || /不小心|一不留神|没忍住/.test(translation)
  if (accident || careless) {
    const evidence = accident ? '「' + accident + form + '」说的是出了差错' : '上下文提示这个动作并非有意为之'
    return { meaning: accident === '忘れ' ? '不小心忘了' : '事情出乎意料地发生了', reason: short + evidence + '，这里可能带有懊恼的语气。' }
  }
  if (/(?:全部|すべて|全て|最後まで|残らず|すっかり)(?:やっ|し|食べ|読ん|飲ん|書い|見|使っ|片付け|終え)$/.test(before)
    || (/(?:やっ|し|食べ|読ん|飲ん|書い|見|使っ|片付け|終え)$/.test(before) && /(?:做|吃|读|看|写|喝|用|收拾)完/.test(translation))) {
    return { meaning: '把这件事做完了', reason: short + '原句强调动作已经全部完成。' }
  }
}

function iru(before: string, form: string): Context | undefined {
  if (!/^[てで]い?(?:る|た|ます|ました)$/.test(form)) return
  const verb = before.match(/(?:歩い|走っ|読ん|飲ん|食べ|歌っ|泳い|働い|勉強し|練習し|運動し|見|書い|通っ|話し|待っ|遊ん|作っ|洗っ|降っ)$/)?.[0]
  const frequency = before.match(/毎(?:朝|日|晩|週|月|年)|いつも|しょっちゅう|たびたび|週に[一二三四五六七\d]回/)?.[0]
  if (frequency && verb) return { meaning: '反复发生的习惯', reason: '「' + frequency + '」说明「' + verb + form + '」这个动作会反复发生。' }
  if (frequency) return
  const state = before.match(/(?:結婚し|知っ|住ん|開い|閉まっ|壊れ|消え|咲い|止まっ)$/)?.[0]
  if (state) return { meaning: '状态在持续', reason: '「' + state + form + '」描述的是当时所处的状态。' }
  const now = before.match(/(?:^|[はがも])(?:今まさに|今ちょうど|ちょうど今|今|いま|現在)(?![日週年月晩朝夜度回後頃]|まで)/)?.[0]
  if (now && verb) return { meaning: '正在做这个动作', reason: '表示时间的「' + now.replace(/^[はがも]/, '') + '」和「' + verb + form + '」连用，说明动作正在进行。' }
}

// 复习记录只保留选区文字。多个相同选区无法定位时不替用户挑选其中一句。
export function grammarContext(label: string, surface: string, ja: string, zh: string): Context | undefined {
  const key = '～' + label.trim().replace(/^[～〜~]\s*/, '')
  const form = surface.replace(/\s/g, '')
  const sentence = ja.replace(/\s/g, '')
  const hits = detectGrammar(sentence).filter(h => h.label === key && h.surface === form)
  if (hits.length !== 1) return
  const index = hits[0].index
  const before = sentence.slice(0, index).replace(/(毎朝|毎日|今|いま|現在)[、，,]/g, '$1').split(/[。！？!?、，,「」]/).at(-1) ?? ''
  const after = sentence.slice(index + form.length)
  // 跨句的译文不能用来推断当前高亮位置的语气。
  const translation = !/[。！？!?]./.test(sentence) && sentence.indexOf(form) === sentence.lastIndexOf(form) ? zh : ''
  switch (key) {
    case '～てくる':
      if (/(?:戻っ|帰っ|かえっ|もどっ)$/.test(before) && /^て(?:きた|来た|きました|来ました)$/.test(form)) {
        return { meaning: '回来了', reason: '前面的动词表示返回，「くる」说明移动的方向是朝说话人这边。' }
      }
      if (/なっ$/.test(before) && /^て(?:きた|来た|きました|来ました)$/.test(form)) {
        return { meaning: '逐渐变得……了', reason: '「なってきた」说明变化一直发展到现在。' }
      }
      return
    case '～てしまう':
      return shimau(before, form, translation)
    case '～ている':
      return iru(before, form)
    case '～てもいい':
      if (/(?:よかった|良かった)/.test(form)) return
      if (/ですか$/.test(form) || /^[？?]/.test(after)) {
        return { meaning: '可以这样做吗？', reason: '「' + form + '」用在问句里，是在征求许可。' }
      }
      if (/^よ[。！？!?」]*$/.test(after)) return { meaning: '可以这样做', reason: '句尾的「' + form + 'よ」告诉对方这个动作是允许的。' }
      return
    case '～のに（逆接）':
      return { meaning: '明明……却……', reason: '「のに」后面的结果与前面的情况形成反差。' }
    case '～のに（用途・所要）':
      if (/^[、，]?[^。！？!?、，]{0,30}(?:かか|掛か|要し)/.test(after)) {
        return { meaning: '做这件事要花……', reason: '「のに」前面是要做的事，后面说明所需的时间或费用。' }
      }
      if (/^[、，]?[^。！？!?、，]{0,30}(?:使います|使う)/.test(after)) {
        return { meaning: '用来做这件事', reason: '「のに」前面的动作用来说明用途。' }
      }
  }
}