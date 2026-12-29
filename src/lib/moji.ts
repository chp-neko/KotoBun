/**
 * 生成 MOJi 辞書网页版的查词链接。
 * 格式来自公开可访问的搜索页：https://www.mojidict.com/searchText/<关键词>
 * 这不是官方文档承诺的接口，如果以后失效，只需要改这里。
 */
export function mojiSearchUrl(word: string): string {
  return 'https://www.mojidict.com/searchText/' + encodeURIComponent(word.trim())
}

/** 查词窗口的名字：同名窗口会被复用，而不是每次新开一个标签页 */
export const MOJI_WINDOW_NAME = 'subtrainer-moji'

type OpenerWindow = { open: (url?: string, target?: string, features?: string) => Window | null }

/**
 * 在同一个标签页里打开 MOJi 查词：第一次新开，之后都在这个标签页里覆盖。
 *
 * 必须直接用 window.open(url, 窗口名)，并且不能加 noopener、也不能手动断开 opener：
 * 在真实 Chromium 里实测，断开 opener 之后浏览器就找不到这个同名窗口了，每次都会新开一个
 * （点 3 次开了 3 个标签页）。代价是 MOJi 页面理论上能通过 window.opener 跳转我们的页面，
 * 对一个本地学习工具、一个知名词典站来说可以接受；桌面版会改用应用内窗口，不存在这个问题。
 *
 * 必须在用户点击事件里调用，否则会被浏览器的弹窗拦截。
 */
export function openMoji(word: string, host: OpenerWindow = window): void {
  const url = mojiSearchUrl(word)
  const w = host.open(url, MOJI_WINDOW_NAME)
  if (!w) {
    // 被拦截时退回普通的新标签页
    host.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  try {
    w.focus()
  } catch {
    // 有的浏览器不允许脚本把标签页切到前台，忽略
  }
}
