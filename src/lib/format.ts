/** 秒数 → “1 小时 20 分钟”“35 分钟”“不到 1 分钟” */
export function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
  if (m < 1) return sec > 0 ? '不到 1 分钟' : '0 分钟'
  const h = Math.floor(m / 60)
  return h > 0 ? `${h} 小时 ${m % 60} 分钟` : `${m} 分钟`
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

export function formatVideoTitle(filename: string, inFolder = false): string {
  const stem = filename.replace(/\.(?:mp4|mkv|webm|mov|avi|m4v|wmv|flv|ts|m2ts|mpg|mpeg|ogv|rmvb|3gp)$/i, '')
  if (!stem || stem === filename) return filename
  const releaseTitle = stem.replace(/^(?:\[[^\[\]]+\]\s*)+/, '').trim()
  const episode = /^(.+?)\s+[-–—]\s+(\d{1,3})(v\d+)?(?:\s*\[[^\[\]]+\])*$/i.exec(releaseTitle)
  if (!episode) return stem

  const [, series, number, version] = episode
  const label = `第 ${number.padStart(2, '0')} 集${version ? `（${version}）` : ''}`
  return inFolder ? label : `${series.trim()} · ${label}`
}

export function greeting(hour: number): string {
  if (hour < 5) return '夜深了'
  if (hour < 11) return '早上好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

/** “刚刚”“5 分钟前”“昨天”“3 天前”“2026-11-02” */
export function formatAgo(ts: number, now = Date.now()): string {
  const d = Math.floor((now - ts) / 1000)
  if (d < 60) return '刚刚'
  if (d < 3600) return `${Math.floor(d / 60)} 分钟前`
  if (d < 86400) return `${Math.floor(d / 3600)} 小时前`
  const days = Math.floor(d / 86400)
  if (days === 1) return '昨天'
  if (days < 30) return `${days} 天前`
  const t = new Date(ts)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
