// 预加载脚本和 Vue 共用同一份主题偏好，读取时不依赖学习库。
export const appThemeKey = 'subtrainer.appTheme'

export function readAppTheme(): 'light' | 'dark' {
  try { return localStorage.getItem(appThemeKey) === 'dark' ? 'dark' : 'light' }
  catch { return 'light' }
}
