import { onBeforeUnmount, ref, type Ref } from 'vue'

/**
 * 跟踪 <video> 的播放状态。
 * 用 requestAnimationFrame 读取 currentTime，比 timeupdate 事件（约 4 次/秒）更精确，字幕切换更跟手。
 */
export function usePlayer(video: Ref<HTMLVideoElement | null>) {
  const time = ref(0)
  const paused = ref(true)
  const duration = ref(0)
  const videoWidth = ref(0)
  const videoHeight = ref(0)
  const error = ref('')

  let raf = 0
  const tick = () => {
    const v = video.value
    if (v) {
      time.value = v.currentTime
      paused.value = v.paused
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  onBeforeUnmount(() => cancelAnimationFrame(raf))

  function onLoadedMetadata() {
    error.value = ''
    duration.value = video.value?.duration ?? 0
    videoWidth.value = video.value?.videoWidth ?? 0
    videoHeight.value = video.value?.videoHeight ?? 0
  }

  function setVolume(v: number) {
    if (video.value) video.value.volume = Math.min(Math.max(v, 0), 1)
  }

  function setRate(r: number) {
    if (video.value) {
      video.value.defaultPlaybackRate = r
      video.value.playbackRate = r
    }
  }

  function onError() {
    const v = video.value
    if (!v || !v.src) return
    const code = v.error?.code
    error.value =
      code === 4
        ? '浏览器无法播放这个视频（常见于 mkv、HEVC/H.265 编码）。请先用 ffmpeg 转成 mp4（H.264），或等桌面版。'
        : '视频加载失败，请换一个文件试试。'
  }

  function seek(t: number) {
    const v = video.value
    if (!v) return
    v.currentTime = Math.max(0, Math.min(t, v.duration || t))
    time.value = v.currentTime
  }

  function togglePlay() {
    const v = video.value
    if (!v || !v.src) return
    if (v.paused) void v.play()
    else v.pause()
  }

  function pause() {
    video.value?.pause()
  }

  function play() {
    void video.value?.play()
  }

  return {
    time,
    paused,
    duration,
    videoWidth,
    videoHeight,
    error,
    onLoadedMetadata,
    onError,
    seek,
    togglePlay,
    pause,
    play,
    setVolume,
    setRate,
  }
}
