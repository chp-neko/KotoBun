import config from '../../build/feedback.json'

export function receiver(value: string): string {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search &&
        !url.hash && url.pathname === '/feedback') return url.href
  } catch { /* Offline build */ }
  return ''
}

export const feedbackEndpoint = receiver(config.endpoint)
export type FeedbackResult = 'received' | 'pending' | 'limited' | 'unavailable'
