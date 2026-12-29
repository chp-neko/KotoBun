import { computed, ref, type Ref } from 'vue'

/** AB 点使用视频的实际时间，不依赖字幕时间轴或识别进度。 */
export function useAbLoop(video: Ref<HTMLVideoElement | null>) {
  const start = ref<number>()
  const end = ref<number>()
  const hint = ref('')
  const active = computed(() => start.value !== undefined && end.value !== undefined)
  let revision = 0

  function clear() {
    revision++
    start.value = end.value = undefined
    hint.value = ''
  }

  function rewind(resume: boolean) {
    const el = video.value
    if (!el || start.value === undefined || !active.value) return
    const current = ++revision
    el.currentTime = start.value
    if (resume && el.paused) {
      void el.play().catch(() => {
        if (revision === current) hint.value = '请点击播放继续循环'
      })
    }
  }

  function mark(point: 'a' | 'b') {
    const el = video.value
    if (!el || !Number.isFinite(el.duration) || el.duration <= 0 || !Number.isFinite(el.currentTime)) return
    const time = el.currentTime
    if (point === 'a') {
      if (el.duration - time < 0.3 - 1e-6) {
        hint.value = '起点太靠近片尾，请向前移动'
        return
      }
      clear()
      start.value = time
    } else if (start.value === undefined) {
      hint.value = '请先标记起点 A'
    } else if (time - start.value < 0.3 - 1e-6) {
      hint.value = '终点 B 至少要比起点 A 晚 0.3 秒'
    } else {
      hint.value = ''
      end.value = time
      rewind(true)
    }
  }

  function seekedTo(time: number) {
    if (start.value !== undefined && end.value !== undefined && (time < start.value - 0.001 || time >= end.value)) clear()
    else hint.value = ''
  }

  function tick() {
    const el = video.value
    if (!el || el.paused || el.seeking || end.value === undefined) return
    if (el.currentTime >= end.value - Math.min(0.03, el.playbackRate / 60)) rewind(false)
  }

  function ended() {
    if (active.value && video.value?.ended) rewind(true)
    return start.value !== undefined
  }

  return { start, end, active, hint, clear, mark, seekedTo, tick, ended }
}
