import { effectScope, nextTick } from 'vue'
import { expect, it, vi } from 'vitest'
import { usePlayerSettings, useSettings } from '../src/composables/useSettings'
import { subtitleFontStyle } from '../src/lib/fonts'

it('全局预览和播放器共享字体，分集字号不会污染默认值或其他剧集', async () => {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  })
  const scope = effectScope()
  try {
    const global = scope.run(() => useSettings())!
    const player = usePlayerSettings(global, () => true)
    global.jaSize = 5.2
    global.jaFont = 'mincho'
    expect(player.sizes).toEqual({})
    expect(subtitleFontStyle('ja', player.settings, 500)).toEqual(subtitleFontStyle('ja', global, 500))
    Object.assign(player.settings, { jaSize: 3.5, zhSize: 3.0 })
    player.settings.bold = false
    global.jaSize = 6
    expect(player.settings.jaSize).toBe(3.5)
    expect(global.bold).toBe(false)
    await nextTick()
    const restarted = scope.run(() => useSettings())!
    expect(restarted.jaSize).toBe(6)
    expect(restarted.zhSize).toBe(4.2)
    player.resetSizes()
    expect(player.settings.jaSize).toBe(6)
    expect(player.settings.zhSize).toBe(4.2)
  } finally {
    scope.stop()
    vi.unstubAllGlobals()
  }
})
