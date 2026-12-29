export function videoLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('请输入 B 站视频链接')
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('请输入完整的 B 站视频链接') }
  const match = /^\/video\/(BV[A-Za-z0-9]{10}|av[1-9]\d{0,16})\/?$/.exec(url.pathname)
  if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password ||
      !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname) || !match) {
    throw new Error('请使用 bilibili.com/video/ 开头的视频详情页链接')
  }
  const part = url.searchParams.get('p') ?? '1'
  if (!/^[1-9]\d{0,3}$/.test(part)) throw new Error('链接中的分 P 编号无效')
  return { key: match[1] + '-P' + part, url: 'https://www.bilibili.com/video/' + match[1] + '?p=' + part }
}
