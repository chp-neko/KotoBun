# KotoBun 桌面架构

2026-12-15 · [开发指南](DEVELOPMENT.md) · [业务与验收](BUSINESS.md) · [数据设计](DATABASE.md) · [接口设计](API.md)

KotoBun 0.2.2 的本地功能由三个运行部分协作。窗口里的 Vue 既负责显示，也持有一部分业务数据。Electron 主进程管理磁盘、窗口和任务。主进程按需启动 Python 进行字幕提取、画面识别或[便携版程序更新](UPDATES.md)。当前运行项目无需 Java 服务。

## 现有进程和调用关系

```mermaid
flowchart TB
  subgraph R["渲染进程 · Vue + TypeScript"]
    UI["App.vue / PlayerView / LearningLibrary"] --> State["composables 与 lib"]
    State --> WebDB[("localStorage / IndexedDB")]
  end
  UI --> Bridge["preload · window.api"]
  State --> Bridge
  Bridge -->|"invoke / 事件回调"| IPC["主进程 ipc.ts"]
  IPC --> Library["VideoLibrary / VideoIdentityIndex"]
  Library --> Files["本地视频、外挂字幕、索引 JSON"]
  IPC --> Registry["VideoRegistry"]
  Registry -->|"注册临时 URL"| Protocol["protocols.ts"]
  Protocol -->|"按 Range 读取本地视频"| UI
  IPC --> Dict["DictionaryService"]
  IPC --> Learning["LearningData / LearningStore"]
  Learning --> Clips[("learning.db + 学习备份")]
  Dict --> DB[("dictionaries.db + 媒体文件")]
  IPC --> Jobs["SubtitleJobs 串行队列"]
  Jobs -->|"spawn"| Worker["prepare_video.py / FFmpeg / OCR"]
  Worker --> Cache["subtitles 下的结果与检查点"]
  IPC -->|"单帧识别"| Frame["frame_lookup.py"]
```

**启动顺序**见 [index.ts](../electron/main/index.ts)。先定位配置目录、注册协议、申请单实例锁。就绪后建词典服务、视频登记表，注册协议处理器与 IPC，最后创建窗口。开发时加载 Vite 地址，构建预览加载 `app://renderer/index.html`。退出前关闭词典库并通知字幕调度器结束工作。

**Java 开发者可以沿下表定位改动。** 表里的 Java 概念用于说明职责，现有代码中没有 Spring 容器。

| 要改的行为 | 当前入口 | 对应职责 |
|---|---|---|
| 页面导航、切换分集、同步更名 | [App.vue](../src/App.vue)、[PlayerView.vue](../src/views/PlayerView.vue) | 界面控制与用例编排。学习页通过 `v-show` 保留实例，切页暂停播放且保留分集状态 |
| 点击按钮后跨进程调用 | [desktop.ts](../src/lib/desktop.ts) → [Api](../electron/shared/ipc.ts) → [preload](../electron/preload/index.ts) → [IPC](../electron/main/ipc.ts) | 接口、DTO、客户端代理、Controller。新增方法要逐层接通 |
| 文件夹树、改名、播放流 | [libraryTree](../src/lib/libraryTree.ts)、[library](../electron/main/library.ts)、[videoIdentity](../electron/main/videoIdentity.ts)、[video](../electron/main/video.ts) | 展示树、扫描、文件身份、临时句柄各有独立职责 |
| 遮罩、字幕显示、校对 | [HardSubMask](../src/components/HardSubMask.vue)、[StudyOverlay](../src/components/StudyOverlay.vue)、[useSubtitles](../src/composables/useSubtitles.ts)、[episode](../src/lib/episode.ts) | 画面比例、时间轴与用户编辑留在播放端，原字幕遮罩与学习字幕分别持有位置和显示模式 |
| 字幕排队与暂停 | [useSubtitleTasks](../src/composables/useSubtitleTasks.ts)、[SubtitleJobs](../electron/main/subtitleJobs.ts)、[Python 入口](../tools/ocr_subs/prepare_video.py) | 前端任务列表、主进程调度、独立计算进程。子进程输出进度，结果由清单发布 |
| 分词与查词 | [useTokenizer](../src/composables/useTokenizer.ts)、[WordPopup](../src/components/WordPopup.vue)、[service](../electron/main/dictionary/service.ts)、[store](../electron/main/dictionary/store.ts) | 分词在渲染进程，查询和导入在主进程，Store 类似 DAO |
| 收藏、回听、学习统计 | [studyBook](../src/lib/studyBook.ts)、[LearningStore](../electron/main/learningStore.ts)、[useClipAudio](../src/composables/useClipAudio.ts)、[useActivity](../src/composables/useActivity.ts) | 桌面端经 learning IPC 提交收藏，主进程事务写入。统计和进度仍在界面端 |
| 句子问答 | [SentenceChat](../src/components/SentenceChat.vue)、[sentenceAI](../electron/main/sentenceAI.ts) | 可选的本地 Ollama 或云端兼容接口。使用云端时问题、上下文及对话会发给所选服务 |

## 一次点词怎样成为可回听的例句

```mermaid
sequenceDiagram
  actor U as 学习者
  participant V as 播放器与词卡
  participant D as 主进程词典
  participant S as studyBook
  participant L as 学习库
  U->>V: 点击字幕中的词
  V->>D: dictionary.lookup(surface, base, reading)
  D-->>V: 词条、释义摘要、样式
  U->>V: 选择释义并收藏
  V->>S: saveClip(词、原句、路径、起止时间)
  S->>S: sameClip 去重，等待 learning.save 提交成功后更新 clips
  L->>S: 按词和来源读取收藏
  L->>L: 用路径和播放区间回听原视频
```

查词和收藏的持久化边界不同。替换词典不应抹去已收藏的释义。字幕偏移只作用于播放时间，原始句首还用于判重。离线文件可能暂时不可播放，仍需保留收藏快照。

## 协议与权限

| 入口 | 约束 |
|---|---|
| [window.ts](../electron/main/window.ts)、[security.ts](../electron/main/security.ts) | 隔离上下文、关闭 Node 集成、限制导航和窗口权限。主进程检查 IPC 来源与参数 |
| [protocols.ts](../electron/main/protocols.ts)、[http.ts](../electron/main/http.ts) | `app://` 提供应用资源，`subtrainer-media://` 读取词典媒体，`subtrainer-video://v/<uuid>` 支持 Range。`VideoHandle` 同时包含原始路径与播放 URL，后者仅在本次登记有效，最多保留 200 项 |
| [structured.ts](../electron/main/dictionary/structured.ts) | 词典内容来自内置词表或外部文件。保留 HTML 清洗、样式作用域和导入限额 |
| [copy-dict.mjs](../scripts/copy-dict.mjs)、[dictPlugin.ts](../build/dictPlugin.ts) | 安装后复制分词字典至 `public/dict`。`.gz` 按原始二进制返回，避免浏览器和分词器各解压一次 |

本地导入、遮罩、已安装词典和本地 OCR 可离线工作。MOJi、云端问答、现有在线播放等存在独立网络边界。链接库扩展已暂缓。分发 Python、模型和播放器编解码支持仍需单独验证。

## Spring Boot 试点设计（待实现）

第一阶段只迁移**学习收藏**。它有清楚的去重、编辑、例句回放和删除规则，且可以用固定数据验证。OCR、词典和播放器继续走原调用链。先比较现有版本与试点版本的启动时间、空闲内存和打包大小，再决定下一阶段。

```mermaid
flowchart LR
  Vue["Vue 学习库"] -->|"异步 StudyBook 接口"| Preload["window.api.studyBook（拟新增）"]
  Preload --> Main["Electron 主进程"]
  Main -->|"本机 HTTP，/api/v1"| Java["Spring Boot 单进程"]
  Java --> SQL[("learning.db")]
  Main -->|"原 IPC 服务"| Other["词典、视频、Python 调度"]
```

- **应用边界**。`studyBook.ts` 已封装异步写入，保存释义、笔记、删除与改名共用相同队列。Java 试点应替换主进程中的收藏写入实现，避免两个服务同时写库。
- **Java 模块**。建议单个 Maven 工程，按 `studybook`、`video` 分包。Controller 校验 DTO，Service 处理去重与事务，Repository 负责 SQLite 查询。视频模块在试点只维护来源身份映射。界面继续负责播放、分词、词卡和可见状态。
- **启动和退出**。主进程随应用启动 JVM，服务仅绑定 `127.0.0.1` 的动态端口。端口由子进程报告，主进程持有每次启动生成的访问凭据并检查版本和就绪状态。窗口无需感知端口。应用退出时先完成写入再关闭服务，父进程异常退出也应回收子进程。
- **异常策略**。旧库为主时试点失败继续使用旧库。切换成功后如服务不可用，显示收藏暂不可用并允许重试，播放和遮罩继续使用。自动切回旧库写入会产生两套冲突记录。切换与回退见[数据设计](DATABASE.md)。
- **下一阶段候选**。先迁观看进度和文件索引，最后评估任务调度。每个阶段只允许一个模块写同一份数据，保留 Node 对词典库和 Python 子进程的管理，直到对应测试覆盖替代实现。

