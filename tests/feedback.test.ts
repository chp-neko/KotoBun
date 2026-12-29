import { afterEach, expect, it, vi } from 'vitest'
import { submitFeedback } from '../electron/main/feedback'

const url = 'https://feedback.example.org/feedback'
const preview = 'KotoBun 0.2.4\nFFmpeg 正常'
const send = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { fetch: send } }))
afterEach(() => send.mockReset())

it('does not submit when offline, tampered, or given an insecure endpoint', async () => {
  for (const endpoint of ['', 'http://example.org/feedback', 'https://user@example.org/feedback']) {
    expect(await submitFeedback(endpoint, preview, preview, '')).toBe('unavailable')
  }
  expect(await submitFeedback(url, preview, 'edited', '')).toBe('unavailable')
  expect(await submitFeedback(url, preview, preview, 'x'.repeat(1001))).toBe('unavailable')
  expect(send).not.toHaveBeenCalled()
})

it('only confirms an explicit acknowledgement of the reviewed report', async () => {
  send.mockResolvedValueOnce(Response.json({ received: true }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ received: false }, { status: 201 }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockRejectedValueOnce(new Error('offline'))
  expect(await submitFeedback(url, preview, preview, '')).toBe('received')
  expect(send).toHaveBeenCalledWith(url, expect.objectContaining({
    method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
  }))
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ report: preview, message: '' })
  expect(await submitFeedback(url, preview, preview, '')).toBe('unavailable')
  expect(await submitFeedback(url, preview, preview, '')).toBe('limited')
  expect(await submitFeedback(url, preview, preview, '')).toBe('unavailable')
})

it('keeps the id on a lost acknowledgement but uses a new id for an edited description', async () => {
  send.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ received: true }, { status: 201 }))
  expect(await submitFeedback(url, preview, preview, ' 重启 ')).toBe('unavailable')
  expect(await submitFeedback(url, preview, preview, '重启')).toBe('pending')
  expect(await submitFeedback(url, preview, preview, '重启后')).toBe('received')
  const ids = send.mock.calls.map(([, init]) => JSON.parse(init.body).id)
  expect(ids[0]).toBeTruthy()
  expect(ids[1]).toBe(ids[0])
  expect(ids[2]).not.toBe(ids[0])
})
