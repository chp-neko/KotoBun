import { createHash, randomUUID } from 'node:crypto'
import { net } from 'electron'
import { receiver, type FeedbackResult } from '../shared/feedback'

// One anonymous id per preview and description. Keep only the last digest and id in memory.
let last: { digest: string; id: string } | undefined

/** The renderer can refer to the last report, but cannot supply a destination or arbitrary log. */
export async function submitFeedback(endpoint: string, preview: string, report: unknown, message: unknown): Promise<FeedbackResult> {
  const destination = receiver(endpoint)
  if (!destination || !preview || report !== preview || typeof message !== 'string' || message.length > 1000) {
    return 'unavailable'
  }
  const text = message.trim()
  const digest = createHash('sha256').update(JSON.stringify([destination, preview, text])).digest('hex')
  if (last?.digest !== digest) last = { digest, id: randomUUID() }
  try {
    // Use the OS's network settings without sending session cookies to the receiver.
    const response = await net.fetch(destination, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: last.id, report: preview, message: text }),
    })
    if (response.status === 202) return 'pending'
    if (response.status === 429) return 'limited'
    if (response.status !== 201) return 'unavailable'
    const ack = await response.json()
    return ack?.received === true ? 'received' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}
