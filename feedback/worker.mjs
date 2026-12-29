// Deploy separately. Only the worker has access to the private repository.
const reply = (status, outcome) => Response.json({ received: status === 201 }, {
  status, headers: { 'Cache-Control': 'no-store', ...(outcome && { 'X-Feedback-Status': outcome }) },
})
const limit = 16384

async function readReport(request) {
  if (!request.body || Number(request.headers.get('content-length')) > limit) return null
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let n = 0, text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.byteLength
    if (n > limit) { await reader.cancel(); return null }
    text += decoder.decode(value, { stream: true })
  }
  const data = JSON.parse(text + decoder.decode())
  if (typeof data?.message !== 'string' || data.message.length > 1000 ||
      typeof data.report !== 'string' || !data.report.startsWith('KotoBun ') ||
      data.report.length > 10000 || typeof data.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(data.id) ||
      Object.keys(data).length !== 3) return null
  return data
}

function literal(text) {
  return text.replace(/@/g, '＠').replace(/\r\n?/g, '\n').split('\n').map(line => '    ' + line).join('\n')
}

const day = 24 * 60 * 60 * 1000

// The object name is a one-way hash of this submission. No report, IP or free text is persisted here.
export class FeedbackReceipt {
  constructor(state, env) {
    this.state = state
    this.env = env
  }

  async alarm() {
    await this.state.storage.deleteAll()
  }

  async fetch(request) {
    const data = await request.json()
    return this.state.blockConcurrencyWhile(async () => {
      try { return await this.deliver(data) }
      catch { return reply(503, 'receipt-storage') }
    })
  }

  async deliver(data) {
    const store = this.state.storage
    const receipt = await store.get('receipt')
    if (receipt === 'done') return reply(201, 'replayed')
    const repo = this.env.FEEDBACK_REPO
    const url = 'https://api.github.com/repos/' + repo
    const headers = {
      'Authorization': 'Bearer ' + this.env.GITHUB_TOKEN.trim(),
      'User-Agent': 'KotoBun-feedback',
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
    }
    // Workers supports manual redirects. Never forward this token to a redirect target.
    const options = { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) }
    let check
    try { check = await fetch(url, { ...options, cache: 'no-store' }) }
    catch (e) { return reply(503, e instanceof TypeError ? 'repository-request' : 'repository-network') }
    if (!check.ok) return reply(503, [401, 403, 404, 429].includes(check.status) ? 'repository-' + check.status : 'repository-unavailable')
    const meta = await check.json().catch(() => null)
    if (!meta) return reply(503, 'repository-response')
    if (meta.private !== true || meta.has_issues !== true || meta.archived ||
        meta.full_name?.toLowerCase() !== repo.toLowerCase()) return reply(503, 'repository-policy')

    const marker = '<!-- kb:' + data.id + ' -->'
    if (receipt === 'pending') {
      // GitHub may have accepted a POST whose response was lost. Never blindly replay it.
      const recent = await fetch(url + '/issues?state=all&sort=created&direction=desc&per_page=100', { ...options, cache: 'no-store' })
      if (!recent.ok) return reply(503, 'reconciliation')
      const found = (await recent.json()).some(item => !item.pull_request &&
        typeof item.body === 'string' && item.body.startsWith(marker + '\n'))
      if (!found) return reply(202)
      await store.put('receipt', 'done')
      return reply(201, 'recovered')
    }

    const version = /^KotoBun (\d{1,5}\.\d{1,5}\.\d{1,5})\b/.exec(data.report)?.[1] || '未知版本'
    const issue = {
      title: '[KotoBun ' + version + '] 诊断反馈',
      body: marker + '\n用户说明\n\n' + literal(data.message.trim() || '未填写') + '\n\n诊断报告\n\n' + literal(data.report),
    }
    await store.setAlarm(Date.now() + day)
    await store.put('receipt', 'pending')
    let result
    try { result = await fetch(url + '/issues', { ...options, method: 'POST', body: JSON.stringify(issue) }) }
    catch { return reply(503, 'delivery-unknown') }
    if (result.status >= 400 && result.status < 500 && result.status !== 408) {
      await store.delete('receipt')
      return reply(result.status === 429 ? 429 : 502)
    }
    if (result.status !== 201) return reply(202)
    const number = (await result.json()).number
    if (!Number.isSafeInteger(number) || number < 1) return reply(202)
    await store.put('receipt', 'done')
    return reply(201, 'created')
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/feedback') return reply(404)
    if (request.method !== 'POST') return reply(405)
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415)
    if (!env.GITHUB_TOKEN || !env.REPORT_LIMIT || !env.RECEIPTS ||
        !/^[\w-]+\/[\w-][\w.-]*$/.test(env.FEEDBACK_REPO)) return reply(503, 'configuration')
    try {
      const client = request.headers.get('CF-Connecting-IP') || 'unknown'
      if (!(await env.REPORT_LIMIT.limit({ key: client })).success) return reply(429)
      const data = await readReport(request).catch(() => null)
      if (!data) return reply(400)
      const key = JSON.stringify([env.FEEDBACK_REPO, data.id, data.report, data.message])
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
      const name = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('')
      const inbox = env.RECEIPTS.get(env.RECEIPTS.idFromName(name))
      return await inbox.fetch('https://internal/receipt', {
        method: 'POST', body: JSON.stringify({ ...data, id: name }),
      })
    } catch { return reply(503, 'gateway') }
  },
}
