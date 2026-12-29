/**
 * 预加载脚本：界面和主进程之间唯一的桥。
 * 只暴露 Api 里声明的这些函数；界面拿不到 ipcRenderer、Node、文件系统。
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type Api, type DictProgress, type SubtitlePartial } from '../shared/ipc'
import { readAppTheme } from '../shared/theme'

const api: Api = {
  updates: {
    startup: healthy => ipcRenderer.invoke(IPC.updateStartup, healthy),
    configure: (url, automatic) => ipcRenderer.invoke(IPC.updateConfigure, url, automatic),
    check: local => ipcRenderer.invoke(IPC.updateCheck, local),
    download: fullFallback => ipcRenderer.invoke(IPC.updateDownload, fullFallback === true),
    cancel: () => ipcRenderer.invoke(IPC.updateCancel),
    install: browser => ipcRenderer.invoke(IPC.updateInstall, browser),
    onProgress: cb => {
      const listener = (_: Electron.IpcRendererEvent, p: import('../shared/update').UpdateProgress) => cb(p)
      ipcRenderer.on(IPC.updateProgress, listener)
      return () => ipcRenderer.removeListener(IPC.updateProgress, listener)
    },
  },
  learning: {
    open: (legacy, browser) => ipcRenderer.invoke(IPC.learningOpen, legacy, browser),
    save: (previous, next) => ipcRenderer.invoke(IPC.learningSave, previous, next),
    export: data => ipcRenderer.invoke(IPC.learningExport, data),
    select: () => ipcRenderer.invoke(IPC.learningSelect),
    pending: () => ipcRenderer.invoke(IPC.learningPending),
    begin: data => ipcRenderer.invoke(IPC.learningBegin, data),
    finish: rollback => ipcRenderer.invoke(IPC.learningFinish, rollback),
    backups: () => ipcRenderer.invoke(IPC.learningBackups),
  },
  ai: {
    get: () => ipcRenderer.invoke(IPC.aiGet),
    check: config => ipcRenderer.invoke(IPC.aiCheck, config),
    set: (config, key) => ipcRenderer.invoke(IPC.aiSet, config, key),
    ask: request => ipcRenderer.invoke(IPC.aiAsk, request),
    cancel: id => ipcRenderer.invoke(IPC.aiCancel, id),
  },
  library: {
    importLink: url => ipcRenderer.invoke(IPC.libraryImportLink, url),
    bindLink: url => ipcRenderer.invoke(IPC.libraryBindLink, url),
    list: () => ipcRenderer.invoke(IPC.libraryList),
    missing: paths => ipcRenderer.invoke(IPC.libraryMissing, paths),
    planRelink: (from, folder, paths) => ipcRenderer.invoke(IPC.libraryPlanRelink, from, folder, paths),
    commitRelink: id => ipcRenderer.invoke(IPC.libraryCommitRelink, id),
    cachedEpisodes: () => ipcRenderer.invoke(IPC.libraryCachedEpisodes),
    add: (kind) => ipcRenderer.invoke(IPC.libraryAdd, kind),
    remove: (folder) => ipcRenderer.invoke(IPC.libraryRemove, folder),
  },
  dictionary: {
    list: () => ipcRenderer.invoke(IPC.dictList),
    installStarter: () => ipcRenderer.invoke(IPC.dictInstallStarter),
    import: (req) => ipcRenderer.invoke(IPC.dictImport, req),
    onProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, p: DictProgress) => cb(p)
      ipcRenderer.on(IPC.dictProgress, listener)
      return () => ipcRenderer.removeListener(IPC.dictProgress, listener)
    },
    setEnabled: (id, enabled) => ipcRenderer.invoke(IPC.dictSetEnabled, id, enabled),
    reorder: (ids) => ipcRenderer.invoke(IPC.dictReorder, ids),
    remove: (id) => ipcRenderer.invoke(IPC.dictRemove, id),
    lookup: (req) => ipcRenderer.invoke(IPC.dictLookup, req),
  },
  video: {
    frameText: (url, seconds, region, reviewEnd) => ipcRenderer.invoke(IPC.videoFrameText, url, seconds, region, reviewEnd),
    captureOnlineFrame: () => ipcRenderer.invoke(IPC.captureOnlineFrame),
    originalStudy: url => ipcRenderer.invoke(IPC.originalStudy, url),
    clipboardSubtitleText: () => ipcRenderer.invoke(IPC.clipboardSubtitleText),
    closeOriginalStudy: () => ipcRenderer.invoke(IPC.closeOriginalStudy),
    onlineFrameText: (id, region) => ipcRenderer.invoke(IPC.videoOnlineFrameText, id, region),
    resolveRenames: paths => ipcRenderer.invoke(IPC.videoResolveRenames, paths),
    prepare: (url, retry, regions, priority) => ipcRenderer.invoke(IPC.videoPrepare, url, retry, regions, priority),
    prioritizeSubtitles: (url, seconds) => ipcRenderer.invoke(IPC.subtitlePriority, url, seconds),
    recoverSubtitles: () => ipcRenderer.invoke(IPC.subtitleRecovery),
    cached: url => ipcRenderer.invoke(IPC.videoCached, url),
    controlSubtitles: (url, action) => ipcRenderer.invoke(IPC.subtitleControl, url, action),
    onProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, url: string, message: string, partial?: SubtitlePartial) => cb(url, message, partial)
      ipcRenderer.on(IPC.subtitleProgress, listener)
      return () => ipcRenderer.removeListener(IPC.subtitleProgress, listener)
    },
    companions: (url, layoutOnly, choice) => ipcRenderer.invoke(IPC.videoCompanions, url, layoutOnly, choice),
    openDialog: () => ipcRenderer.invoke(IPC.videoOpenDialog),
    register: (path, mode) => ipcRenderer.invoke(IPC.videoRegister, path, mode),
  },
  // 拖进窗口的文件，界面拿不到路径（出于安全），要靠这个函数取
  pathForFile: (file) => webUtils.getPathForFile(file),
  shell: {
    openExternal: (url) => ipcRenderer.invoke(IPC.shellOpenExternal, url),
    openLookup: (url) => ipcRenderer.invoke(IPC.lookupOpen, url),
  },
  app: {
    setTheme: theme => ipcRenderer.invoke(IPC.appTheme, theme),
    info: () => ipcRenderer.invoke(IPC.appInfo),
    previewDiagnostics: () => ipcRenderer.invoke(IPC.diagnosticsPreview),
    saveDiagnostics: report => ipcRenderer.invoke(IPC.diagnosticsSave, report),
    submitFeedback: (report, message) => ipcRenderer.invoke(IPC.feedbackSubmit, report, message),
  },
}

contextBridge.exposeInMainWorld('api', api)

// 预加载早于 HTML 解析。根元素一出现就应用主题，让首帧与原生窗口按钮同色。
if (process.isMainFrame) {
  const theme = readAppTheme()
  void api.app.setTheme(theme).catch(() => console.warn('启动页窗口配色未能同步'))
  if (document.documentElement) document.documentElement.dataset.theme = theme
  else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return
      document.documentElement.dataset.theme = theme
      observer.disconnect()
    })
    observer.observe(document, { childList: true })
  }
}
