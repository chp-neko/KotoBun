import type { Api } from '../electron/shared/ipc'

declare global {
  interface Window {
    /** 桌面版由预加载脚本提供；在普通浏览器里是 undefined */
    api?: Api
  }

  /** Chromium 特有：已经解码的字节数。用来判断视频有没有解出画面、声音 */
  interface HTMLVideoElement {
    readonly webkitVideoDecodedByteCount?: number
    readonly webkitAudioDecodedByteCount?: number
  }
}
