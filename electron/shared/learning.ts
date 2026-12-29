/** Portable learning data. Paths identify media but the actual videos stay outside the archive. */
export const studyKey = 'subtrainer.studyBook.v1'
export const episodePrefix = 'subtrainer.episode.v1:'
export const seriesPrefix = 'kotobun.series.v1:'
export const activityKey = 'subtrainer.activity.v1'
export const coverKey = 'subtrainer.cover.v1'
export const managedKey = (key: string) => key === activityKey || key === coverKey || key.startsWith(episodePrefix) || key.startsWith(seriesPrefix)

export interface ManualCopy {
  episode: string
  name: string
  modified: number
  content: string
}

export interface BrowserData {
  storage: Record<string, string>
  manual: ManualCopy[]
  corpus: { path: string; offset: number; cues: { id: number; start: number; end: number; ja: string; zh: string; other: string }[] }[]
}
export interface LearningSession {
  clips: string
  message?: string
  error?: string
}
export interface LearningApi {
  open(legacy: string | null, browser?: BrowserData): Promise<LearningSession>
  save(previous: string, next: string): Promise<void>
  export(browser: BrowserData): Promise<boolean>
  select(): Promise<boolean>
  pending(): Promise<'restore' | 'rollback' | false>
  begin(browser: BrowserData | null): Promise<{ data: BrowserData; rollback: boolean }>
  finish(rollback: boolean): Promise<void>
  backups(): Promise<void>
}
