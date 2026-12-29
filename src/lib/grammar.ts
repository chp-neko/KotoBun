export interface GrammarHit {
  label: string
  explanation: string
  surface: string
  index: number
}

// 同一活用只定义一次。长词尾优先，以便高亮完整的「ませんでした」等形式。
const polite = '(?:ませんでした|ません|ました|ましょう|ます)'
const neg = '(?:なかった|なくても|なくて|なければ|ない|ませんでした|ません)'
const negativeCopula = '(?:ありませんでした|ありません|' + neg + ')'
const adjective = '(?:く' + negativeCopula + '|かった|ければ|くて|い)'
const wish = 'た' + adjective
const ichidan = '(?:' + polite + '|' + neg + '|' + wish + '|たら|れば|よう|そう|られ' + polite + '|る|た|て)'
const continuing = '(?:い(?:' + polite + '|' + neg + '|る|た|て)|る|た)'
const godanU = '(?:い(?:' + polite + '|' + wish + ')|わ' + neg + '|って' + continuing + '?|ったら?|えば|おう|う)'
const godanKu = '(?:き(?:' + polite + '|' + wish + ')|か' + neg + '|いたら?|いて|けば|こう|く)'
const itadaku = '(?:け' + ichidan + '|' + godanKu + ')'
const suru = '(?:して' + continuing + '?|したら?|し' + polite + '|し' + neg + '|しよう|すれば|する)'
const naru = '(?:なって' + continuing + '?|なったら?|なり' + polite + '|なら' + neg + '|なれば|なる)'
const aru = '(?:あり' + polite + '|あったら?|あって|あれば|ある|なかった|ない)'
const obligation = '(?:なら' + neg + '|なりません(?:でした)?|いけ' + neg + ')'
const permission = '(?:いい|よい|良い|よかった|良かった|大丈夫)(?:ですか?)?'
const copula = '(?:でした|です|だった|だろう|だ)'
// 「で」作为动词接续时前面一般是拨音或イ音便。避免把「できた」「ここまで来た」当作「てくる」。
const teLink = '(?:て|(?<=[んい])で)'
const contractedOku = '(?:(?<=[っしべみ])と|(?<=[んい])ど)(?!く[さる])'
const contractedIru = '(?:(?<=[っしべいみき見来寝れげけ])て|(?<=[んい])で)'
function form(stem: string, ending: string) {
  return new RegExp(stem + ending, 'g')
}

const rules: [RegExp, string, string][] = [
  [/でしょう|でしょ(?=[。！？!?、，」』\s]|$)/g, '～でしょう', '可表示推测或确认。接在疑问句末，也可用于委婉地向对方发问。'],
  [form('[てで](?:もら|貰)え', ichidan), '～てもらえる', '表示能得到别人的帮助，由对方为自己做某事。'],
  [/と(?:い|言)えば/g, '～といえば', '以刚提到的事物引出话题，相当于“说起……”。'],
  [form('[てで]い(?!ただ[かきくけこい])', ichidan), '～ている', '表示动作持续或结果状态。気になっている 表示一直在意。'],
  [form('[てで](?:ほし|欲し)', adjective), '～てほしい', '希望对方或别人做某事。前面接动作的て形。'],
  [form('(?:させ|[わかがまたなばら]せ)て(?:いただ|頂)', itadaku), '～させていただく', '用使役形加 ていただく，谦逊地表示承蒙允许，由自己来做。'],
  [form('[てで](?:いただ|頂)', itadaku), '～ていただく', '谦逊地表达请对方为自己做某事、承蒙对方帮助。'],
  [form('[ただ]り', suru), '～たりする', '举一个有代表性的情形，语气比直接断言更柔和。'],
  [form('ことが', aru), '～ことがある', 'こと 把前面的内容当作一件事。依上下文，可表示有这样的事或有时会这样。'],
  [/(?<=[うくぐすつぬぶむる])のに(?=[、，]?\s*[^。！？、，]{0,36}(?:(?:時間|分|秒|日|月|週|年|円|費用|お金)[^。！？、，]{0,12}(?:かか|掛か|要し)|必要|使います|使う))/g, '～のに（用途・所要）', 'の 将动作名词化，に 标出用途或所需资源所针对的事。'],
  [/のに(?=[、，]|[^。！？]{0,20}(?:できな|だめ|残念|来な|こな))/g, '～のに（逆接）', '前项与实际结果相反，常带有意外、遗憾的语气。'],
  [/[てで]みて(?:ください|下さい)/g, '～てみてください', '请对方试着做某事。てみる 表示尝试，ください 表示礼貌请求。'],
  [form('ことに', naru), '～ことになる', '事情被这样安排，或最终得出这样的结果。'],
  [form('ことに', suru), '～ことにする', '说话人决定去做前面提到的事。'],
  [form('[ただ]ことが', aru), '～たことがある', '谈过去有没有某种经历。'],
  // 「着いた」「読んだ」都接た形。与表示原因的「ばかりに」和递进的「ばかりか」分开。
  [/(?:た|(?<=^|[んい])だ)ば(?:かり|っかり?)(?!に|か|で(?:なく|はなく))(?:なのに|なので|なんです|だった|でした|です|だ|の|で)?/g, '～たばかりだ', '前接动词た形，表示说话人觉得某个动作刚刚完成。'],
  [/ばかりに/g, '～ばかりに', '仅仅因为前面的原因，导致了不如意的结果。'],
  [form(teLink + 'ばかりい', ichidan), '～てばかりいる', '反复做同一件事，常带有不满的语气。'],
  [form('ことが(?:でき|出来)', ichidan), '～ことができる', '表示具备做某事的能力或条件。'],
  [form('ように', naru), '～ようになる', '描述能力、习惯或状态发生的变化。'],
  [form('ように', suru), '～ようにする', '有意识地尽量做到某件事。'],
  [form('(?:なければ|なけりゃ|なきゃ)', obligation), '～なければならない', '表示有义务或有必要做某事。'],
  [form('(?:なくては|なくちゃ)', obligation), '～なくてはいけない', '用否定条件说明必须做某事。'],
  [form('なくても', permission), '～なくてもいい', '表示即使不做某事也可以。'],
  [/ないで(?:ください|下さい)/g, '～ないでください', '礼貌地请求对方别做某事。'],
  [form('[てで]も', permission), '～てもいい', '表示允许，也可以用疑问句征求许可。'],
  [form('(?:[てで]は|ちゃ|じゃ)いけ', neg), '～てはいけない', '表示禁止做某事。'],
  [/[てで](?:ください|下さい)/g, '～てください', '礼貌地请求对方做某事。'],
  [form('(?:[てで]しま|(?<!めっ|むっ)[ちじ]ゃ)', godanU), '～てしまう', '强调动作完成，也可能带有遗憾或意外的语气。'],
  [form('(?:[てで]お|' + contractedOku + ')', godanKu), '～ておく', '表示提前做准备，或让某种状态持续。'],
  [form(teLink + '(?:み|見)', ichidan), '～てみる', '试着做某事，看看结果。'],
  [form('かも(?:しれ|知れ)', neg), '～かもしれない', '说话人认为有这种可能，但还不能确定。'],
  [form('(?:わけ|訳)(?:では|じゃ)', negativeCopula), '～わけではない', '对前面的理解加以限定，表示并非如此。'],
  [form('に(?:違|ちが)い', negativeCopula), '～に違いない', '表示说话人有把握的推断。'],
  [form('つもり', copula), '～つもりだ', '表示打算，也可能表示当事人自己的认定。'],
  [form('[てで](?:もら|貰)', godanU), '～てもらう', ''],
  [form(teLink + '(?:くれ|呉れ)', ichidan), '～てくれる', ''],
  [form(teLink + '(?:あげ|上げ)', ichidan), '～てあげる', ''],
  [form(teLink, '(?:き' + polite + '|きたら?|きて|くる|こ' + neg + '|来' + ichidan + ')'), '～てくる', ''],
  [form(teLink + '(?:い|行)', '(?:き' + polite + '|ったら?|って|く|か' + neg + ')'), '～ていく', ''],
  [form(contractedIru, '(?:る|たら?|なかった|ない|' + polite + ')'), '～ている', ''],
  [/(?<=[っいしんべ見来き])(?:たり|だり)(?=[、。！？!?]|$|[^。！？]{1,16}[ただ]り)/g, '～たりする', ''],
  [/(?:なきゃ|なけりゃ)(?=[。！？!?、…」]|$)/g, '～なければならない', ''],
  [/なくちゃ(?=[。！？!?、…」]|$)/g, '～なくてはいけない', ''],
  [/かも(?:しれん|知れん)(?:かった)?/g, '～かもしれない', ''],
  [form('わけが', negativeCopula), '～わけがない', ''],
  [form('わけにはいか', neg), '～わけにはいかない', ''],
  [form('ざるを(?:得|え)', neg), '～ざるを得ない', ''],
  [form('に(?:過ぎ|すぎ)', neg), '～にすぎない', ''],
  [form('に(?:限|かぎ)', '(?:ら' + neg + '|りません(?:でした)?)'), '～に限らない', ''],
  [form('とは(?:限|かぎ)', '(?:ら' + neg + '|りません(?:でした)?)'), '～とは限らない', ''],
  [form('はずが', negativeCopula), '～はずがない', ''],
  [form('ずにはいられ', neg), '～ずにはいられない', ''],
  [form('はず', copula), '～はずだ', ''],
  [form('べき', copula), '～べきだ', ''],
]

// OCR 空格、换行不能截断词尾。索引和 surface 始终来自原字幕，供高亮和收藏使用。
function compact(line: string) {
  const positions: number[] = []
  let text = ''
  for (let i = 0; i < line.length; i++) {
    if (/\s/.test(line[i])) continue
    positions.push(i)
    text += line[i]
  }
  return { text, positions }
}

function matches(line: string) {
  const { text, positions } = compact(line)
  const hits: GrammarHit[] = []
  for (const [re, label, explanation] of rules) {
    for (const match of text.matchAll(re)) {
      const index = positions[match.index!]
      const end = positions[match.index! + match[0].length - 1] + 1
      hits.push({ label, explanation, surface: line.slice(index, end), index })
    }
  }
  return hits.sort((a, b) => a.index - b.index || b.surface.length - a.surface.length)
}

export function detectGrammar(line: string): GrammarHit[] {
  const distinct: GrammarHit[] = []
  let end = 0
  for (const hit of matches(line)) {
    if (hit.index < end) {
      if (hit.label === '～ていただく' && distinct.at(-1)?.label === '～させていただく') distinct.push(hit)
      continue
    }
    distinct.push(hit)
    end = hit.index + hit.surface.length
  }
  return distinct
}

const trailing = /^(?:んです|んだ|です|でした|でしょう|のだ)?[よねかのなわぞさっ]{0,3}$/

export function selectedGrammar(line: string, selection: string, selectionStart?: number): GrammarHit | undefined {
  const raw = selection.trim()
  if (!raw) return
  const { text, positions } = compact(line)
  const selected = raw.replace(/\s/g, '')
  const start = selectionStart === undefined ? text.indexOf(selected) : positions.indexOf(selectionStart)
  if (start < 0 || !text.startsWith(selected, start)) return
  const clean = selected.replace(/[、。？！!?…」』，,.]+$/, '')
  if (clean.length < 2) return
  const left = positions[start]
  const right = positions[start + clean.length - 1] + 1
  const hits = matches(line)
  const exact = hits.find(h => h.index === left && h.index + h.surface.length === right)
  if (exact) return exact
  if (selectionStart === undefined && start !== text.lastIndexOf(selected)) return

  // 允许少划词尾，或连着前面的动词、句尾助词一起划。不能只凭一个假名补全。
  const candidates = hits.filter(hit => {
    const end = hit.index + hit.surface.length
    if (hit.index < left || hit.index >= right) return false
    const prefix = line.slice(left, hit.index).replace(/\s/g, '')
    if (prefix.length > 12 || /[、。！？!?，,「」]/.test(prefix)) return false
    if (right < end) {
      const fragment = line.slice(hit.index, right).replace(/\s/g, '')
      return fragment.length >= 3 || /^(?:[ただ]り|[ちじ]ゃ)$/.test(fragment)
    }
    return trailing.test(line.slice(end, right).replace(/\s/g, ''))
  })
  const aligned = candidates.find(h => h.index === left)
  if (aligned) return aligned
  if (candidates.length && !hits.some(h => h.index >= left && h.index + h.surface.length <= candidates[0].index)) {
    return candidates[0]
  }
}
