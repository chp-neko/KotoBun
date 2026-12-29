import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { api, ipcMessage } from '../lib/desktop'
import type { StudyClip } from '../lib/studyBook'

export function useClipAudio() {
  const playing = shallowRef<StudyClip | null>(null)
  const error = ref('')
  let audio: HTMLAudioElement | undefined
  let timer: number | undefined
  let request = 0

  function stop() {
    request++
    window.clearInterval(timer)
    if (audio) {
      audio.onerror = audio.onended = null
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      audio = undefined
    }
    playing.value = null
  }

  async function play(clip: StudyClip) {
    stop()
    const id = request
    error.value = ''
    if (!api) return
    try {
      const handle = await api.video.register(clip.path)
      if (id !== request) return
      const el = new Audio(handle.url)
      audio = el
      el.onerror = () => {
        if (id !== request) return
        stop()
        error.value = '无法播放原声，请检查视频文件和音轨。'
      }
      el.onended = stop
      el.currentTime = clip.start
      playing.value = clip
      await el.play()
      if (id !== request) return
      timer = window.setInterval(() => { if (el.currentTime >= clip.end) stop() }, 30)
    } catch (e) {
      if (id !== request) return
      stop()
      error.value = ipcMessage(e, '原声播放失败') + '。如果视频已移动，请到视频库重新定位。'
    }
  }
  onBeforeUnmount(stop)
  return { playing, error, play, stop }
}
