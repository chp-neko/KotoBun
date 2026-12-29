import type { BrowserData } from './learning'

export interface DeltaRelease {
  from: string
  file: string
  sha256: string
  bytes: number
}
export interface Release {
  version: string
  file: string
  sha256: string
  bytes: number
  notes: string
  deltas?: DeltaRelease[]
}
export interface UpdateOffer extends Omit<Release, 'deltas'> {
  delta?: DeltaRelease
}
export interface UpdateInfo {
  current: string
  feed: string
  automatic: boolean
  portable: boolean
  result?: 'upgraded' | 'reverted'
}
export interface UpdateProgress {
  stage: 'transfer' | 'prepare'
  received: number
  total: number
}
export interface UpdateApi {
  startup(healthy: boolean): Promise<UpdateInfo>
  configure(address: string, automatic: boolean): Promise<UpdateInfo>
  check(local: boolean): Promise<UpdateOffer | null | false>
  download(fullFallback?: boolean): Promise<void | 'cancelled'>
  cancel(): Promise<void>
  install(browser: BrowserData): Promise<void>
  onProgress(cb: (progress: UpdateProgress) => void): () => void
}
