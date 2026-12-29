import { shallowRef, type Ref } from 'vue'
import type { Cue } from '../types'

export const practiceCounts = [1, 2, 3, 4, 5, 10]
export const practiceGaps = [0, 1, 2, 3, 4, 5, 8, 10]
type Media = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'paused' | 'ended' | 'seeking' | 'playbackRate' | 'pause' | 'play'>
type Session = {
  cueStart: number
  cueEnd: number
  start: number
  end: number
  count: number
  gap: number
  pass: number
  phase: 'playing' | 'gap'
  remaining: number
}

/** 以媒体时间判断句尾，以实际时间计跟读间隔。播放变速、缓冲均不会缩短跟读时间。 */
export function useSentencePractice(video: Ref<Media | null>, onError: (message: string) => void) {
  const session = shallowRef<Session>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let target: number | undefined

  function stop() {
    if (!session.value) return
    clearTimeout(timer)
    session.value = undefined
    target = undefined
    video.value?.pause()
  }

  function playPass(current: Session) {
    const media = video.value
    if (!media) return stop()
    session.value = current
    target = current.start
    media.currentTime = current.start
    void media.play().catch(() => {
      if (session.value !== current) return
      stop()
      onError('无法播放这句，请检查视频后重试。')
    })
  }

  function start(cue: Cue, offset: number, count: number, gap: number) {
    stop()
    const media = video.value
    const start = Math.max(0, cue.start + offset)
    const end = Math.min(media?.duration ?? 0, cue.end + offset)
    if (!media || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      onError('这句超出了视频范围，请检查字幕偏移。')
      return
    }
    playPass({ cueStart: cue.start, cueEnd: cue.end, start, end, pass: 1, phase: 'playing', remaining: 0,
      count: practiceCounts.includes(count) ? count : 3, gap: practiceGaps.includes(gap) ? gap : 2 })
  }

  function finishPass() {
    const current = session.value
    const media = video.value
    if (!media || !current || current.phase !== 'playing') return
    media.pause()
    // 视频帧有可能越过句尾，保留当前字幕供跟读。
    if (media.currentTime >= current.end) {
      target = Math.max(current.start, current.end - 0.025)
      media.currentTime = target
    }
    if (current.pass >= current.count) return stop()
    const deadline = performance.now() + current.gap * 1000
    const countdown = () => {
      const ms = deadline - performance.now()
      if (ms <= 0) {
        playPass({ ...current, pass: current.pass + 1 })
        return
      }
      session.value = { ...current, phase: 'gap', remaining: Math.ceil(ms / 1000) }
      timer = setTimeout(countdown, Math.min(1000, ms))
    }
    countdown()
  }

  function tick() {
    const current = session.value
    const media = video.value
    if (!media || !current || current.phase !== 'playing' || media.seeking || media.paused) return
    const margin = Math.min(0.016 * media.playbackRate, (current.end - current.start) / 5)
    if (media.currentTime >= current.end - margin) finishPass()
  }

  function onSeeking() {
    if (target === undefined || Math.abs((video.value?.currentTime ?? -1) - target) > 0.05) stop()
  }
  function onSeeked() { target = undefined }
  function onPause() {
    if (session.value?.phase === 'playing' && video.value?.paused && !video.value.ended) stop()
  }
  return { session, start, stop, finishPass, tick, onSeeking, onSeeked, onPause }
}
