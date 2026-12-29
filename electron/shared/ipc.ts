/**
 * 主进程和界面之间的通信约定（类型和频道名）。
 * 预加载脚本把这些能力放到 window.api 上，界面只能通过它们使用桌面功能，
 * 拿不到 Node、文件系统或 Electron 的任何其他东西。
 */

export const IPC = {
  updateStartup: 'update:startup',
  updateConfigure: 'update:configure',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateCancel: 'update:cancel',
  updateProgress: 'update:progress',
  learningOpen: 'learning:open',
  learningSave: 'learning:save',
  learningExport: 'learning:export',
  learningSelect: 'learning:select',
  learningPending: 'learning:pending',
  learningBegin: 'learning:begin',
  learningFinish: 'learning:finish',
  learningBackups: 'learning:backups',
  aiGet: 'ai:get',
  aiCheck: 'ai:check',
  aiSet: 'ai:set',
  aiAsk: 'ai:ask',
  aiCancel: 'ai:cancel',
  libraryList: 'library:list',
  libraryMissing: 'library:missing',
  libraryPlanRelink: 'library:plan-relink',
  libraryCommitRelink: 'library:commit-relink',
  libraryCachedEpisodes: 'library:cached-episodes',
  libraryAdd: 'library:add',
  libraryImportLink: 'library:import-link',
  libraryBindLink: 'library:bind-link',
  libraryRemove: 'library:remove',
  videoCompanions: 'video:companions',
  videoPrepare: 'video:prepare-subtitles',
  subtitleRecovery: 'video:recover-subtitles',
  videoCached: 'video:cached-subtitles',
  videoFrameText: 'video:frame-text',
  videoOnlineFrameText: 'video:online-frame-text',
  captureOnlineFrame: 'video:capture-online-frame',
  originalStudy: 'video:original-study',
  clipboardSubtitleText: 'video:clipboard-subtitle-text',
  closeOriginalStudy: 'video:close-original-study',
  subtitleControl: 'video:control-subtitles',
  subtitlePriority: 'video:subtitle-priority',
  subtitleProgress: 'video:subtitle-progress',
  dictList: 'dict:list',
  dictInstallStarter: 'dict:install-starter',
  dictImport: 'dict:import',
  dictProgress: 'dict:progress',
  dictSetEnabled: 'dict:set-enabled',
  dictReorder: 'dict:reorder',
  dictRemove: 'dict:remove',
  dictLookup: 'dict:lookup',
  videoOpenDialog: 'video:open-dialog',
  videoRegister: 'video:register',
  videoResolveRenames: 'video:resolve-renames',
  shellOpenExternal: 'shell:open-external',
  lookupOpen: 'lookup:open',
  appInfo: 'app:info',
  diagnosticsPreview: 'app:diagnostics-preview',
  diagnosticsSave: 'app:diagnostics-save',
  feedbackSubmit: 'app:submit-feedback',
  appTheme: 'app:theme',
} as const

// ------------------------------------------------------------------ 词典

export const STARTER_TITLE = 'KotoBun 日中入门词典'

export interface DictionaryInfo {
  kind: 'word' | 'grammar'
  id: number
  title: string
  revision: string
  author: string
  url: string
  description: string
  sourceLanguage: string
  targetLanguage: string
  enabled: boolean
  priority: number
  termCount: number
  importedAt: string
}

export type ImportErrorCode = 'DUPLICATE' | 'ERROR'

export interface DictImportItem {
  kind?: 'word' | 'grammar'
  /** 导入的文件路径（只用来在界面上提示是哪个文件） */
  path: string
  ok: boolean
  title?: string
  termCount?: number
  replaced?: boolean
  error?: string
  code?: ImportErrorCode
}

export interface DictImportRequest {
  kind?: 'word' | 'grammar'
  /** 省略时选择文件或文件夹。替换同名词典时传入已选文件。 */
  paths?: string[]
  replace?: boolean
}

export interface DictProgress {
  path: string
  stage: 'reading' | 'terms' | 'media' | 'done'
  done: number
  total: number
}

export interface LookupRequest {
  kind?: 'word' | 'grammar'
  /** 手动搜索语法时，同时查相关句型 */
  includeRelatedGrammar?: boolean
  /** 字幕里出现的写法 */
  surface: string
  /** 基本形 */
  base: string
  /** 读音（平假名），可选 */
  reading?: string
}

export interface LookupEntry {
  dictId: number
  dictTitle: string
  expression: string
  reading: string
  /** pattern 为语法候选词头，reading 仅用于单词读音匹配。 */
  match: 'exact' | 'base' | 'surface' | 'reading' | 'pattern'
  /** 已经过白名单清洗的 HTML，可以直接显示 */
  html: string
  /** 各义项的纯文字，用来做摘要或存进生词本 */
  summary: string[]
}

export interface LookupResult {
  entries: LookupEntry[]
  /** 手动搜索时可点开的相关文法词头，不附带整篇释义。 */
  relatedGrammar?: string[]
  /** 词典编号 → 这本词典自带的样式（已限定范围、清洗过） */
  styles: Record<number, string>
  /** 词典编号 → 词典简介，界面上用来提示这本词典的来源和可靠程度 */
  notes: Record<number, string>
}

// ------------------------------------------------------------------ 文件

export interface VideoHandle {
  /** 可以直接给 <video src> 用的地址 */
  url: string
  name: string
  /** 原始路径，之后做转码、截图、记住播放位置时用 */
  path: string
}

export interface AppInfo {
  version: string
  platform: string
  electron: string
  chrome: string
  node: string
}

// ------------------------------------------------------------------ window.api

export interface AiConfig {
  mode: 'local' | 'cloud'
  baseUrl: string
  model: string
}
export interface AiContext {
  selection: string
  current: string
  before: string[]
  after: string[]
}
export interface AiTurn { question: string; answer: string }
export interface AiRequest {
  id: string
  config: AiConfig
  context: AiContext
  question: string
  history: AiTurn[]
}

export interface Api {
  updates: import('./update').UpdateApi
  learning: import('./learning').LearningApi
  ai: {
    get(): Promise<AiConfig | null>
    set(config: AiConfig | null, key?: string): Promise<AiConfig | null>
    ask(request: AiRequest): Promise<string>
    check(config: AiConfig): Promise<string[]>
    cancel(id: string): Promise<void>
  }
  library: {
    importLink(url: string): Promise<string | BlockedVideoLink>
    bindLink(url: string): Promise<string | null>
    list(): Promise<LibraryListing>
    missing(paths: string[]): Promise<string[]>
    planRelink(from: string, folder: boolean, paths: string[]): Promise<RelinkPlan | null>
    commitRelink(id: string): Promise<{ cacheWarnings: number }>
    cachedEpisodes(): Promise<string[]>
    add(kind?: 'files' | 'folder'): Promise<boolean>
    remove(folder: string): Promise<void>
  }
  dictionary: {
    list(): Promise<DictionaryInfo[]>
    installStarter(): Promise<void>
    import(req?: DictImportRequest): Promise<DictImportItem[]>
    onProgress(cb: (p: DictProgress) => void): () => void
    setEnabled(id: number, enabled: boolean): Promise<void>
    reorder(idsInOrder: number[]): Promise<void>
    remove(id: number): Promise<void>
    lookup(req: LookupRequest): Promise<LookupResult>
  }
  video: {
    resolveRenames(paths: string[]): Promise<{ from: string; to: string }[]>
    recoverSubtitles(): Promise<{ tasks: RestoredSubtitleTask[]; warning: string }>
    prepare(url: string, retry?: boolean, regions?: SubtitleRegions, priority?: number): Promise<PreparedSubtitles>
    prioritizeSubtitles(url: string, seconds: number): Promise<void>
    cached(url: string): Promise<PreparedSubtitles | null>
    frameText(url: string, seconds: number, region: number[], reviewEnd?: number): Promise<string>
    captureOnlineFrame(): Promise<{ id: string; preview: string }>
    originalStudy(url: string): Promise<{ id: string; preview: string } | 'blocked' | null>
    clipboardSubtitleText(): Promise<string>
    closeOriginalStudy(): Promise<void>
    onlineFrameText(id: string, region: FrameRegion): Promise<string>
    controlSubtitles(url: string, action: 'pause' | 'resume' | 'delete'): Promise<void>
    onProgress(cb: (url: string, message: string, partial?: SubtitlePartial) => void): () => void
    companions(url: string, layoutOnly?: boolean, choice?: CompanionChoice): Promise<Companions>
    openDialog(): Promise<VideoHandle | null>
    /** 拖进窗口的视频：先用 pathForFile 取到路径，再登记，得到可播放的地址 */
    register(path: string, mode?: 'preview'): Promise<VideoHandle>
  }
  pathForFile(file: File): string
  shell: {
    openExternal(url: string): Promise<void>
    /** 在应用内的查词窗口里打开 MOJi；窗口只有一个，再次调用会覆盖上一次的内容 */
    openLookup(url: string): Promise<void>
  }
  app: {
    setTheme(theme: 'light' | 'dark'): Promise<void>
    info(): Promise<AppInfo>
    previewDiagnostics(): Promise<string>
    saveDiagnostics(report: string): Promise<boolean>
    submitFeedback(report: string, message: string): Promise<import('./feedback').FeedbackResult>
  }
}

export interface FrameRegion { x: number; y: number; width: number; height: number }

export interface BlockedVideoLink {
  status: 'blocked'
  url: string
  message: string
}

export interface RelinkPlan {
  id: string
  from: string
  to: string
  folder: boolean
  changes: { from: string; to: string }[]
  unverified: number
  skipped: number
}

export interface LibraryListing {
  folders: string[]
  videos: { path: string; name: string; folder: string; hasSubtitles: boolean; subtitleCandidates?: string[] }[]
  unavailable: string[]
}

export interface CompanionChoice {
  options: string[]
  selected: string[]
}

export interface Companions {
  candidates?: string[]
  confirmed?: boolean
  files: { name: string; text: string }[]
  errors: string[]
}

/** Full-frame normalized bounds [left, top, right, bottom]. */
export type SubtitleRegions = {
  ja: [number, number, number, number]
  zh: [number, number, number, number]
}

/** 已确认扫描的字幕时间区间，单位为秒，左闭右开。 */
export type SubtitleRange = [number, number]

/** 两轨累计 SRT。through 只表示最晚一句的结束时间，不能代替扫描范围。 */
export interface SubtitlePartial {
  ja: string
  zh: string
  through: number
  ranges?: SubtitleRange[]
}

export interface PreparedSubtitles {
  files: Companions['files']
  message: string
  /** 缓存命中时保留字幕原本的来源。未取得字幕或旧缓存无法判断时省略。 */
  source?: 'embedded' | 'ocr'
  cached: boolean
  emptyReason?: 'bitmap' | 'no-text'
}

export interface RestoredSubtitleTask extends VideoHandle {
  paused: boolean
  percent?: number
}
