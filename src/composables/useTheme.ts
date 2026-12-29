import { ref, watch } from 'vue'
import { appThemeKey, readAppTheme } from '../../electron/shared/theme'

const readingScaleKey = 'subtrainer.readingScale'
const minReadingScale = 85
const maxReadingScale = 175

export const appTheme = ref(readAppTheme())
watch(appTheme, value => {
  try { localStorage.setItem(appThemeKey, value) }
  catch { /* Keep the theme for this session. */ }
}, { flush: 'sync' })

function initialReadingScale(): number {
  try {
    const saved = Number(localStorage.getItem(readingScaleKey))
    if (Number.isInteger(saved) && saved >= minReadingScale && saved <= maxReadingScale) return saved
  } catch {
    // Fall back to the default when storage is unavailable.
  }
  return 100
}

export const readingScale = ref(initialReadingScale())

export function zoomReading(event: WheelEvent): void {
  if (!event.ctrlKey || !event.deltaY) return
  event.preventDefault()
  const next = readingScale.value - Math.sign(event.deltaY) * 5
  readingScale.value = Math.max(minReadingScale, Math.min(maxReadingScale, next))
}

watch(readingScale, value => {
  try { localStorage.setItem(readingScaleKey, String(value)) }
  catch { /* Keep the scale for this session. */ }
}, { flush: 'sync' })


