# 接口设计

当前桌面端使用 Electron IPC。下面先列已接通的接口，再给出供 Java 开发评审的本机 HTTP 设计。[返回开发资料](../README.md)

## 1. 当前契约

[类型和通道](../electron/shared/ipc.ts) → [预加载脚本](../electron/preload/index.ts) → [主进程处理器](../electron/main/ipc.ts)。组件通过 [desktop.ts](../src/lib/desktop.ts) 访问 `window.api`。下表列出 51 个通道，结果列省略 `Promise` 包装。`onProgress` 同步返回取消订阅函数。另有 `pathForFile(file): string` 在预加载层直接调用 `webUtils`，没有 IPC 通道。

### 便携版软件更新

| 方法 | 通道 | 结果 | 行为 |
|---|---|---|---|
| `updates.startup(healthy)` | `update:startup` | UpdateInfo | 获取版本与配置，启动完成时确认新程序可用 |
| `updates.configure(address,automatic)` | `update:configure` | UpdateInfo | 检查并保存 HTTPS 清单地址和自动检查选项 |
| `updates.check(local)` | `update:check` | UpdateOffer、null 或 false | 校验签名，在线时仅返回与当前版本匹配的可选 delta，离线时使用完整 ZIP。无新版返回 null，取消选择返回 false |
| `updates.download(fullFallback?)` | `update:download` | void 或 'cancelled' | 默认优先下载增量包并校验重建。增量失败时由用户明确选择完整包才传 true，取消传输返回 'cancelled' |
| `updates.cancel()` | `update:cancel` | void | 取消正在传输的文件 |
| `updates.onProgress(cb)` | `update:progress` | 取消订阅函数 | 提供传输或准备阶段、已传字节和本次选中包的总字节 |
| `updates.install(browser)` | `update:install` | void | 确认重启，备份学习数据并交给辅助程序 |

### 学习记录与备份

[共享类型](../electron/shared/learning.ts)中的 BrowserData 包含观看记录和分集键、手动字幕副本和语料。主进程单独读取 SQLite 收藏。

| 方法 | 通道 | 成功结果 | 行为 |
|---|---|---|---|
| `learning.open(legacy,browser?)` | `learning:open` | LearningSession | 启动时检查旧数据、备份并读取收藏 |
| `learning.save(previous,next)` | `learning:save` | void | 比较旧快照后事务写入，新旧值都是序列化的完整收藏数组 |
| `learning.export(browser)` | `learning:export` | boolean | 选择输出文件，取消返回 false |
| `learning.select()` | `learning:select` | boolean | 选择备份并校验，用户确认后暂存，页面重载 |
| `learning.pending()` | `learning:pending` | restore、rollback 或 false | 检查暂存数据和持久化回退日志 |
| `learning.begin(browser)` | `learning:begin` | {data,rollback} | 备份当前数据并启动恢复，已有日志时优先返回旧快照 |
| `learning.finish(rollback)` | `learning:finish` | void | 浏览器写入完成后提交收藏并清除日志 |
| `learning.backups()` | `learning:backups` | void | 打开自动备份目录 |

### 视频库、播放与字幕

| window.api 方法 | 通道 | 成功结果 | 调用约定 |
|---|---|---|---|
| `library.list()` | `library:list` | LibraryListing | 扫描来源并返回 folders、videos、unavailable。hasSubtitles 表示发现外挂字幕，subtitleCandidates 列出需确认的相对文件名 |
| `library.missing(paths)` | `library:missing` | string[] | 检查独立入库视频与学习记录里的本地视频，返回无法访问的路径 |
| `library.planRelink(from, folder, paths)` | `library:plan-relink` | RelinkPlan 或 null | 由原生对话框选择文件或目录。返回原位置、新位置、已匹配路径、未核实和跳过的数量。取消返回 null |
| `library.commitRelink(id)` | `library:commit-relink` | { cacheWarnings } | 只接受当前窗口最近一次预览的编号。重新核对后更新身份索引、视频库、播放句柄和完整缓存。渲染端按预览映射迁移分集与收藏 |
| `library.add(kind?)` | `library:add` | boolean | files 多选文件，默认 folder。取消返回 false，入库不启动 OCR |
| `library.remove(folder)` | `library:remove` | void | 移除文件夹登记，保留原文件。当前处理器操作 folders 列表 |
| `library.cachedEpisodes()` | `library:cached-episodes` | string[] | 遍历库并检查现有结果中的 .ja.srt，返回视频路径数组 |
| `video.openDialog()` | `video:open-dialog` | VideoHandle 或 null | 取消返回 null，选中后登记并加入库 |
| `video.register(path, mode?)` | `video:register` | VideoHandle | 尝试确认改名，返回 url、name、path。默认登记为本地来源，复习使用 `preview` 只创建临时播放地址 |
| `video.resolveRenames(paths)` | `video:resolve-renames` | {from,to}[] | 每次最多 512 个路径。主进程刷新已登记路径，界面仍需迁移各存储 |
| `video.companions(url, layoutOnly?, choice?)` | `video:companions` | Companions | files 为 name/text，errors 可与成功文件同时出现。传 true 只读布局。candidates 为可能的相对文件名，choice 含 options 和 selected，主进程重新扫描核对后返回 confirmed |
| `video.cached(url)` | `video:cached-subtitles` | PreparedSubtitles 或 null | 按本集版本读缓存，缺清单或文件时可为 null。不会创建任务 |
| `video.recoverSubtitles()` | `video:recover-subtitles` | { tasks, warning } | 主窗口启动时获取未结束的字幕任务。每项含新登记的视频句柄、暂停状态和可选的上次进度。按顺序调用 prepare 订阅，暂停的任务需另行继续 |
| `video.prepare(url, retry?, regions?, priority?)` | `video:prepare-subtitles` | PreparedSubtitles | 长调用，返回 files、message、cached 及可选 source 和 emptyReason。retry=true 时可传 regions 指定画面识别范围，ja 和 zh 各为归一化的 [左,上,右,下]。priority 为优先处理的字幕时间（秒） |
| `video.prioritizeSubtitles(url, seconds)` | `video:subtitle-priority` | void | 只更新同集最新播放地址关联的任务。非负秒数，排队和暂停时记住最新落点，运行时通过标准输入发送 `PRIORITY <seconds>` 一行 |
| `video.onProgress(cb)` | `video:subtitle-progress` | 取消订阅函数 | 参数为 `(url, message, partial?)`。普通阶段和进度消息用于估算剩余时间。收到 partial 时只更新本集字幕，跳过进度采样 |
| `video.controlSubtitles(url, action)` | `video:control-subtitles` | void | pause、resume、delete。删除后由前端另行清理分集字段、手动字幕和语料 |
| `video.frameText(url, seconds, region, reviewEnd?)` | `video:frame-text` | string | 本地画面识别。区域为归一化 [左,上,右,下]，reviewEnd 须晚于起点 |

```ts
// Electron 渲染端示例。只在用户决定加载且已有字幕不足时发起 prepare。
const handle = await window.api!.video.openDialog()
if (handle) {
  const video = window.api!.video
  const unsubscribe = video.onProgress((url, message) => {
    if (url === handle.url) console.log(message)
  })
  try {
    const { files, message } = await video.prepare(handle.url)
    console.log(files.map(f => f.name), message)
  } finally {
    unsubscribe()
  }
}
```

`prepare` 可能正常返回空文件数组，emptyReason 区分 bitmap 和 no-text。成功时 source 使用 embedded 或 ocr，旧缓存无法判别时可省略。暂停保留调用，继续后排到队尾，删除会拒绝未完成的调用。阶段文本由 [useSubtitleTasks](../src/composables/useSubtitleTasks.ts) 映射到界面状态，百分比与剩余时间由[进度计算](../src/lib/subtitle/progress.ts)解析。实际加载还包括伴随字幕、用户导入和恢复分支，详见[业务流程](BUSINESS.md)。

受控 OCR 进程将 `KOTOBUN_PARTIAL ` 和一份 JSON 放在同一行。`SubtitlePartial` 包含累计的 `ja`、`zh` 两个 SRT 字符串、最晚一句的结束秒数 `through` 和按时间排序的已扫描区间 `ranges`。区间采用左闭右开的秒数对。无对白时两轨可为空，through 可为零。旧工作进程缺少 ranges 时按从零到 through 的连续区间显示。主进程保留最新快照，重新订阅时回放。只有 `prepare` 返回的完整结果才可用于完成任务和归档。

### 词典与文法

| window.api 方法 | 通道 | 成功结果 | 调用约定 |
|---|---|---|---|
| `dictionary.list()` | `dict:list` | DictionaryInfo[] | 列出词典类别、顺序、状态、条目数等 |
| `dictionary.installStarter()` | `dict:install-starter` | void | 从随包词表安装日中入门词典，已安装时重新启用。遇到同名外部词书则停止并提示 |
| `dictionary.import(req?)` | `dict:import` | DictImportItem[] | 可选 kind、paths、replace，省略 paths 弹出选择器。传路径时限 1～20 项，取消返回空数组，逐项检查 ok/code |
| `dictionary.onProgress(cb)` | `dict:progress` | 取消订阅函数 | 事件携带 path、stage、done、total，阶段 reading、terms、media、done |
| `dictionary.setEnabled(id, enabled)` | `dict:set-enabled` | void | 正整数编号和布尔值 |
| `dictionary.reorder(idsInOrder)` | `dict:reorder` | void | 按优先级排列，最多 200 个编号 |
| `dictionary.remove(id)` | `dict:remove` | void | 删除指定词典及其媒体 |
| `dictionary.lookup(req)` | `dict:lookup` | LookupResult | surface、base 必传，reading、kind、includeRelatedGrammar 可选。返回 entries、styles、notes |

```ts
const result = await window.api!.dictionary.lookup({
  surface: '見た', base: '見る', reading: 'みる', kind: 'word'
})
// result.entries 可以为空。释义摘要用 summary，展示内容用已处理的 html。
```

当 `kind=grammar` 且 `includeRelatedGrammar=true` 时，可用整句检索已识别的句型。结果中的 `relatedGrammar?: string[]` 最多包含 8 个可再次查询的词头，只取自已启用的语法词典。`entry.match=pattern` 表示按语法候选词头命中，`reading` 仅用于读音命中。

`kind` 在词典接口取 `word / grammar`，在收藏中取 `单词 / 表达 / 语法`。词典导入时 `DUPLICATE` 供界面提示替换，`ERROR` 表示该项失败。其他 IPC 失败通常以 Promise 拒绝返回，界面用 `ipcMessage` 提取提示。

### 应用与可选问答

| window.api 方法 | 通道 | 成功结果 | 调用约定 |
|---|---|---|---|
| `ai.get()` | `ai:get` | AiConfig 或 null | 读取 mode、baseUrl、model |
| `ai.set(config, key?)` | `ai:set` | AiConfig 或 null | 保存配置，config=null 清除。密钥由主进程处理 |
| `ai.check(config)` | `ai:check` | string[] | 检查已保存的云端配置并获取模型列表 |
| `ai.ask(request)` | `ai:ask` | string | 提交 id、config、context、question、history，完成后返回回答文本 |
| `ai.cancel(id)` | `ai:cancel` | void | 取消当前发送窗口的请求 |
| `app.setTheme(theme)` | `app:theme` | void | light 或 dark，更新原生窗口主题 |
| `app.info()` | `app:info` | AppInfo | 运行时版本、平台、Electron、Chromium 和 Node 版本 |
| `app.previewDiagnostics()` | `app:diagnostics-preview` | string | 仅主窗口可调用。按需检查工具，汇总本次运行的操作异常，返回可预览文本 |
| `app.saveDiagnostics(report)` | `app:diagnostics-save` | boolean | 核对是否为上次预览，弹出保存对话框。取消返回 false，仅新建 .txt 文件 |
| `app.submitFeedback(report, message)` | `app:submit-feedback` | received / pending / limited / unavailable | 主窗口显式提交上次预览和可选说明。仅向打包时指定的 HTTPS 接口发送，创建成功后确认 |
| `shell.openExternal(url)` | `shell:open-external` | void | 用系统浏览器打开符合规则的 HTTP 或 HTTPS 链接 |
| `shell.openLookup(url)` | `lookup:open` | void | 复用应用内 MOJi 窗口 |

### 既有在线功能（暂缓扩展）

| window.api 方法 | 通道 | 成功结果 | 调用约定 |
|---|---|---|---|
| `library.importLink(url)` | `library:import-link` | string 或 BlockedVideoLink | 已存在的 B 站导入入口，可返回受限状态或抛出错误 |
| `library.bindLink(url)` | `library:bind-link` | string 或 null | 绑定现有本地视频，取消返回 null |
| `video.captureOnlineFrame()` | `video:capture-online-frame` | {id,preview} | 取得嵌入播放器画面 |
| `video.originalStudy(url)` | `video:original-study` | 快照、blocked 或 null | 原站窗口结果，区分受限和取消 |
| `video.clipboardSubtitleText()` | `video:clipboard-subtitle-text` | string | 显式触发剪贴板画面识别 |
| `video.closeOriginalStudy()` | `video:close-original-study` | void | 关闭原站窗口 |
| `video.onlineFrameText(id, region)` | `video:online-frame-text` | string | 按快照 id 识别，区域为 x、y、width、height，格式和本地不同 |

### 主进程与 Python

| 入口 | 输入 | 成功和中断 |
|---|---|---|
| [prepare_video.py](../tools/ocr_subs/prepare_video.py) | `python -u prepare_video.py <视频> <缓存目录> --controlled` | stdout 按行发进度，`result.tmp` 替换为 `result.json` 后完成，清单含 `files: string[]` 和 `message`。关闭标准输入请求中断，受控退出码 130，异常 1 |
| [frame_lookup.py](../tools/ocr_subs/frame_lookup.py) | 本地视频路径、秒、逗号分隔的坐标、可选结束秒，或 `--image-stdin` | 读取 stdout 最后一行的 JSON 字符串，单次超时 60 秒。同一时刻限制一个画面识别请求 |

## 2. 本地 Spring Boot 接口草案

[OpenAPI 3.0.3 文件](design/openapi.json)可导入 Apifox、Postman 或支持 OpenAPI 的 IDE。以下 9 个操作供试点评审。应用当前没有这些 HTTP 路由。视频库和整集字幕仍走上表 IPC。

请求由 Electron 主进程发起，基址为 `http://127.0.0.1:<启动时分配的端口>/api/v1`，通过 `Authorization: Bearer <本次启动凭据>` 标识本次运行。端口 18080 仅为契约示例值。请求和响应使用 UTF-8 JSON。ID 采用 UUID，播放时间用秒，`savedAtMs` 用 Unix 毫秒。

| 操作 | 输入与返回 | 服务行为 |
|---|---|---|
| GET `/health` | Health | 检查 ready、apiVersion 和 schemaVersion，未完成初始化返回 503 |
| POST `/videos/resolve` | ResolveVideo → Video | 登记返回 201，已有记录返回 200。主进程确认更名时携带 previousPath 和 fileIdentity，同身份保留 UUID，歧义返回 409 |
| GET `/videos/{videoId}` | Video | 回听前取当前路径与状态，再交给现有播放器登记。离线状态仍可保留例句 |
| POST `/clips` | ClipInput → Clip | 201 新增，200 重复。以词条、来源、未偏移的原始句首判重。重复提交保留原始记录 |
| GET `/clips` | Page | 可组合 videoId、termId、kind、word、learned。offset 从 0 开始，limit 默认 50、最大 100。按 savedAtMs 和 id 倒序，返回 items、total、offset、limit |
| GET `/clips/{clipId}` | Clip | 读取例句、释义、笔记和 revision |
| PATCH `/clips/{clipId}?revision=1` | ClipPatch → Clip | 仅更新 meaning 或 learned，至少提供一个字段。成功后版本递增 |
| DELETE `/clips/{clipId}?revision=2` | 204 空响应 | 删除本例句和所属笔记，其他来源保留 |
| POST `/clips/{clipId}/notes` | Note → Clip | 新问题与回答返回 201 并递增例句版本，相同问答返回 200。未收藏时可直接在初次 POST 例句时附带 aiNotes |

**收藏调用示例**。第一步登记来源，取得 `videoId`。第二步将 [StudyClip](../src/lib/studyBook.ts) 的 `path` 换为 `videoId`，`cueStart/start/end` 映射为 `cueStartSec/startSec/endSec`。其余字段保留。示例来源 ID 仅用于说明。

```json
{
  "videoId": "56bfcf83-8e9a-4c6e-a33d-e100e178bb7f",
  "kind": "单词",
  "word": "見る",
  "reading": "みる",
  "surface": "見た",
  "cueStartSec": 12.35,
  "startSec": 12.85,
  "endSec": 14.42,
  "ja": "もう見た？",
  "zh": "已经看过了吗？",
  "meaning": "看",
  "senses": [
    "看",
    "观看"
  ],
  "learned": false,
  "aiNotes": []
}
```

返回值包含上面的字段和 `id`、`termId`、`revision`、`savedAtMs`，完整样例在 OpenAPI 的 `Clip.example`。可选的 `learned` 默认 false，`senses` 和 `aiNotes` 默认空数组。后续编辑可提交 `{"meaning":"看过、看了"}`。如果版本过时，读取最新记录并让用户核对后再提交。

| HTTP 状态 | code | 应用处理 |
|---|---|---|
| 400 | INVALID_ARGUMENT | 校验必填字段、枚举、非负回听起点和结束时间顺序 |
| 401 | UNAUTHORIZED | 主进程重建本地服务会话 |
| 404 | NOT_FOUND | 刷新列表，检查来源或例句是否仍在 |
| 409 | STALE_REVISION / SOURCE_CONFLICT | 重新获取最新版本或核对文件身份，保留用户编辑 |
| 500 / 503 | INTERNAL_ERROR / UNAVAILABLE | 保存输入，提示稍后重试，继续本地播放 |

```json
{"code":"STALE_REVISION","message":"该例句已修改，请刷新后重试。"}
```

收藏请求在同一事务内处理词条、例句和笔记。来源失效时保留例句文本，替换文件不能继承旧片段。参见[接入位置](DEVELOPMENT.md)和[数据库设计](DATABASE.md)。
