import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { FeedbackReceipt } from './worker.mjs'

function withReceipts(env) {
  const objects = new Map()
  env.RECEIPTS = {
    idFromName: name => name,
    get(name) {
      assert.match(name, /^[a-f0-9]{64}$/)
      if (!objects.has(name)) {
        const values = new Map()
        const state = {
          storage: { get: k => values.get(k), put: (k, v) => values.set(k, v),
            delete: k => values.delete(k), setAlarm() {}, deleteAll: () => values.clear() },
          blockConcurrencyWhile: fn => fn(),
        }
        const receipt = new FeedbackReceipt(state, env)
        objects.set(name, { fetch: (url, init) => receipt.fetch(new Request(url, init)) })
      }
      return objects.get(name)
    },
  }
  return env
}

test('only delivers validated reports to a private repo and waits for an issue number', async t => {
  const env = { GITHUB_TOKEN: 'test', FEEDBACK_REPO: 'example/private', REPORT_LIMIT: { limit: async () => ({ success: true }) } }
  withReceipts(env)
  const post = (message = '') => worker.fetch(new Request('https://receiver.example/feedback', {
    method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), report: 'KotoBun 0.2.4\nFFmpeg 正常', message }),
    headers: { 'Content-Type': 'application/json' },
  }), env)
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ private: false }))
  assert.equal((await post('x'.repeat(1001))).status, 400)
  assert.equal(send.mock.callCount(), 0)
  assert.equal((await post()).status, 503)
  assert.equal(send.mock.callCount(), 1)
  let created = false
  send.mock.mockImplementation(async (url, options) => {
    if (options.method !== 'POST') return Response.json({ private: true, has_issues: true, full_name: 'example/private' })
    assert.equal(url, 'https://api.github.com/repos/example/private/issues')
    const issue = JSON.parse(options.body)
    assert.ok(issue.body.includes('FFmpeg 正常'))
    assert.ok(!issue.body.includes('@'))
    return created ? Response.json({ number: 4 }, { status: 201 }) : new Response(null, { status: 403 })
  })
  assert.equal((await post()).status, 502)
  created = true
  const ok = await post('@name')
  assert.equal(ok.status, 201)
  assert.equal(ok.headers.get('X-Feedback-Status'), 'created')
  assert.deepEqual(await ok.json(), { received: true })
  env.REPORT_LIMIT.limit = async () => ({ success: false })
  assert.equal((await post()).status, 429)
})

test('one GitHub issue after a lost reply and repeated client retries', async t => {
  const env = withReceipts({ GITHUB_TOKEN: 'test', FEEDBACK_REPO: 'example/private', REPORT_LIMIT: { limit: async () => ({ success: true }) } })
  const body = JSON.stringify({ id: crypto.randomUUID(), message: 'test', report: 'KotoBun 0.2.4\nOK' })
  const submit = () => worker.fetch(new Request('https://receiver.example/feedback', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  }), env)
  let posts = 0
  let issue
  let visible = false
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      posts++
      issue = JSON.parse(init.body)
      throw Error('Response lost')
    }
    if (url.includes('/issues?')) return Response.json(visible ? [issue] : [])
    return Response.json({ full_name: env.FEEDBACK_REPO, private: true, has_issues: true })
  })
  assert.equal((await submit()).status, 503)
  assert.equal((await submit()).status, 202)
  visible = true
  const confirmed = await submit()
  assert.equal(confirmed.status, 201)
  assert.equal(confirmed.headers.get('X-Feedback-Status'), 'recovered')
  const replay = await submit()
  assert.equal(replay.status, 201)
  assert.equal(replay.headers.get('X-Feedback-Status'), 'replayed')
  assert.equal(posts, 1)
})

test('does not send a report or follow a redirect when the repository has moved', async t => {
  const env = withReceipts({ GITHUB_TOKEN: 'test', FEEDBACK_REPO: 'example/private', REPORT_LIMIT: { limit: async () => ({ success: true }) } })
  const send = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://example.org/elsewhere', 301))
  const result = await worker.fetch(new Request('https://receiver.example/feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: crypto.randomUUID(), report: 'KotoBun 0.2.5', message: 'sample' }),
  }), env)
  assert.equal(result.status, 503)
  assert.equal(send.mock.callCount(), 1)
  assert.equal(send.mock.calls[0].arguments[1].redirect, 'manual')
  assert.deepEqual(await result.json(), { received: false })
})
