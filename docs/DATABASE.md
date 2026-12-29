# 数据库设计与存储清单

桌面端已使用 `dictionaries.db` 保存词典、`learning.db` 保存 V1 收藏。[LearningStore](../electron/main/learningStore.ts) 在 V1 基础上增加 `desktop_clip` 表保存原始顺序、路径写法和可选字段。V2 仍为设计稿，勿在实际用户库执行。升级操作见[备份和恢复](BACKUP.md)。

## 1. 现有文件和数据归属

[启动入口](../electron/main/index.ts)将 `userData` 和 `sessionData` 指向[同一目录](../electron/main/profile.ts)。指定 `SUBTRAINER_USER_DATA` 时优先使用该路径。Windows 全新安装使用 `%APPDATA%\KotoBun`。如果已有 `%APPDATA%\subtrainer` 目录，升级后继续使用它，即使两个目录同时存在。应用不会自动合并或覆盖两份数据。历史存储键保留 `subtrainer` 前缀。以下路径均相对此目录。

| 文件或目录 | 内容和写入者 | 维护边界 |
|---|---|---|
| `learning.db` | [LearningStore](../electron/main/learningStore.ts) 在已有 V1 库补建 `term_review`，按词条保存到期和评分时间（毫秒）、上次评价和可空的 `fsrs_json`。其中包含稳定性、难度、已过天数、排期天数、学习步骤、复习次数、遗忘次数和学习状态。`stage` 仅为兼容旧版保留 | 旧表自动补列，已有到期时间不变，下次评分才初始化记忆状态。备份中的 `review.fsrs` 字段可选。渲染层同步写入同词等价读音或同句型的各出处，删除最后一条收藏时清理对应进度 |
| `video-folders.json` | [VideoLibrary](../electron/main/library.ts) 保存 `folders[]`、`files[]` 与可选 `links`，兼容旧数组格式 | 扫描结果来自磁盘，移出库只改变来源登记。源视频通常仍在原位置 |
| `video-identities.json` | [VideoIdentityIndex](../electron/main/videoIdentity.ts) 保存 `[路径, 文件身份, 元数据]` 数组，兼容原两列 | 文件身份由设备号、文件号、创建时间组成。元数据保留缓存归属路径、可选的文件大小、修改时间和抽样摘要。单个视频登记时最多读取首中尾共 48 KiB，抽样不能校验视频全部内容 |
| `subtitles/<版本摘要>/` | [SubtitleJobs](../electron/main/subtitleJobs.ts)、[prepare_video.py](../tools/ocr_subs/prepare_video.py) 和 [ocr_subs.py](../tools/ocr_subs/ocr_subs.py) | `result.json` 提交整批文件名和提示，另有 SRT、布局、`*.ocr-cache.json` 检查点和 `episode.id`。空清单也可能表示任务已正常完成 |
| `subtitle-queue.json` | [SubtitleJobs](../electron/main/subtitleJobs.ts) | 按执行顺序保存未结束任务的路径摘要、文件版本摘要、暂停与重试标记、最近进度。仅从视频库重新匹配视频并登记临时播放地址。学习备份不含此队列 |
| `dictionaries.db`、`dictionary-media/` | [DictStore](../electron/main/dictionary/store.ts) 与 [DictionaryService](../electron/main/dictionary/service.ts) 管理词典和媒体 | 词典可重新导入。备份时保留媒体和 SQLite 日志的一致性 |
| `sentence-ai.json` | [SentenceAI](../electron/main/sentenceAI.ts) 写入服务配置和可选的系统加密密文 | 不进入学习库或导出样例。换系统账户可能需要重新配置 |
| `B站视频/` | 现有在线导入模块可能写入视频 | 可能包含用户媒体，不能当作临时缓存随意清空 |

**版本摘要的计算**。使用身份索引保留的最早路径作为 `owner`，找不到则使用当前路径。目录名是 `SHA256(JSON.stringify([1, owner, size, mtimeMs]))`，`episode.id` 内容是 `SHA256(owner)`。同目录改名可复用完整缓存。重新定位时如果核验成功、大小相同且原修改时间有记录，程序会尝试把已完成的字幕和位置文件复制到新版本目录，保留原缓存。OCR 断点不随文件复制迁移。删除会匹配当前版本以及可凭 `episode.id` 确认归属的历史目录。

### Chromium 存储

以下数据按渲染页来源隔离。开发服务器的协议、主机或端口改变，或切到 `app://renderer`，都可能看到另一组数据。导出时记录来源，先确认正在查看哪套记录。

| 类型和键 | 数据结构 | 源码 |
|---|---|---|
| 旧版 localStorage `subtrainer.studyBook.v1` | 桌面端先备份旧 `StudyClip[]` 再迁入 SQLite。迁移成功或另存冲突副本后移除旧键 | [启动恢复](../src/lib/learningData.ts)、[事务与快照](../electron/main/learningData.ts) |
| `subtrainer.activity.v1`、`subtrainer.cover.v1` | `days[本地日期]={watchSec,chars}`、`words[词]=次数`、最多 50 条最近记录，查词上限 20,000 个键。最新封面单独存，当前阅读句子在内存中 | [useActivity.ts](../src/composables/useActivity.ts) |
| `subtrainer.episode.v1:<小写路径>` | 每集选择、位置、两套布局、偏移、语言、移除清单、逐句修改和 OCR 纠错 | [episode.ts](../src/lib/episode.ts) |
| `subtrainer.settings.v3`、`subtrainer.appTheme`、`subtrainer.readingScale` | 全局设置、主题、阅读缩放 | [useSettings](../src/composables/useSettings.ts)、[useTheme](../src/composables/useTheme.ts) |
| `subtrainer.online-library.v1`、`subtrainer.online-mask.<key>` | 既有链接与在线遮罩 | [onlineLibrary](../src/lib/onlineLibrary.ts)、[OnlineStudy](../src/views/OnlineStudy.vue) |
| IndexedDB `subtrainer-subtitles` / `files` | 键为 `[episodeKey, 小写文件名]`，值为原始 File | [episode.ts](../src/lib/episode.ts) |
| IndexedDB `subtrainer-learning-library` / `episodes` | 键为 `pathKey(path)`，值为 `{path,offset,cues}`，只保留日文非空的句子 | [subtitleCorpus.ts](../src/lib/subtitleCorpus.ts) |

### 现有词典库

词典库使用 WAL、外键和 `synchronous=NORMAL`。以 [store.ts 的 SCHEMA 和构造函数](../electron/main/dictionary/store.ts)为准，旧表缺 `kind` 时构造函数会补列。

| 表 | 主键和约束 | 重要字段与索引 |
|---|---|---|
| `dictionaries` | `id INTEGER PRIMARY KEY AUTOINCREMENT` | `kind` 区分 word/grammar，含 title、revision、语言、styles、zdict、enabled、priority、term_count、imported_at。按标题与类别检查同名 |
| `terms` | `id`，`dict_id` 级联引用词典 | expression、reading、dict_id 分别建索引，glossary 是压缩 BLOB，不能直接转 UTF-8 |
| `tags` | `(dict_id,name)`，`dict_id` 级联引用词典 | category、sort_order、notes、score |

学习释义属于用户的例句快照。替换词典、清空字幕或移除文件夹均不应级联删除它。

## 2. 学习数据库 V1 和后续 V2 设计

[learning.sql](design/learning.sql) 是第一阶段试点的建表脚本。[local.sql](design/local.sql) 在 V1 之上增加后续本地模块。建议 SQLite 3.38+ 且启用 JSON 函数，连接建立后逐个启用外键。仅在空白实验库按顺序执行一次。正式接入时由 Java 管理迁移版本，启动前检查当前版本并备份。

```mermaid
erDiagram
    VIDEO_SOURCE ||--o{ STUDY_CLIP : "来源"
    STUDY_TERM ||--o{ STUDY_CLIP : "例句"
    STUDY_CLIP ||--o{ CLIP_NOTE : "问答"
    VIDEO_SOURCE o|--o{ LIBRARY_ROOT : "单文件入库"
    VIDEO_SOURCE ||--o| EPISODE_STATE : "进度和偏好"
    VIDEO_SOURCE ||--o| RECENT_VIDEO : "最近观看"
    VIDEO_SOURCE ||--o{ MANUAL_SUBTITLE : "手动副本"
    VIDEO_SOURCE ||--o{ CORPUS_CUE : "可检索字幕"
    VIDEO_SOURCE ||--o{ SUBTITLE_CACHE : "版本"
```

### V1 · 生词、表达与语法共用一套收藏

| 表 | 一行代表什么 | 不变量 |
|---|---|---|
| `video_source` | 视频的稳定 UUID、实际路径和可选文件身份 | `bound` 已关联，`missing` 暂不可用，`replaced` 原路径被占用。当前路径唯一，找回原文件后可改路径而保留 UUID |
| `study_term` | 一个词或句型 | `(kind,word,reading)` 唯一。保留原字符串，允许空读音。词典重导不影响此表 |
| `study_clip` | 一个被收藏的出处 | `(term_id,video_id,cue_start_sec)` 唯一。含 surface、ja、zh、meaning、senses_json、learned 和 revision。按来源时间和收藏顺序建索引 |
| `clip_note` | 一条 AI 注释 | 同例句按问题和回答去重，保留模型名。删除例句时级联清理 |
| `migration_receipt` | 一次成功导入的来源、内容摘要和对账数 | 同一来源和摘要只能登记一次，记录和回执同事务提交 |

举例，第一集 `12.35` 秒和第三集 `86` 秒各收藏一次「見る／みる」，得到 1 个词条、2 个例句。第一集再次点击只命中已有记录。字幕延后 `0.5` 秒，第一集的 `start_sec` 为 `12.85`，判重仍用原始 `cue_start_sec=12.35`。播放器生成快照的逻辑见 [PlayerView](../src/views/PlayerView.vue)。秒值保持 REAL 双精度，避免迁移时取整合并相邻句。绝对时间一律为 Unix 毫秒，日期仍按本地日历。

保存时在同一事务内取得或创建词条、按来源插入例句并保存笔记。重复请求返回原记录，保留用户修改。编辑及删除按 `id + revision` 检查冲突。删除最后一条例句时同事务清理无引用词条，视频来源继续保留。例句回听时用 `video_id` 找到最新路径，原视频不可用仍可读文本。

### V2 · 扩展到本地视频和学习统计

| 从哪里迁入 | 去向 | 规则 |
|---|---|---|
| `folders/files`、分集设置 | `library_root`、`episode_state` | 保留显式根，子目录按需扫描。单文件改名时同步路径。移除根只移除登记 |
| `recents`、封面 | `recent_video` 和 `episode_state.position_sec` | 采用分集进度，缺失时用 recent 位置。封面转为相对文件引用，删历史不删分集和收藏 |
| `days`、`words` | `daily_activity`、`lookup_stat` | 日期沿用旧字符串，词频只保留已有的累计次数，不推算每天每个词的次数 |
| 手动文件、语料、缓存清单 | `manual_subtitle`、`corpus_cue`、`subtitle_cache` | 原始编码保留，语料按集替换，偏移读分集设置。大文件仍留磁盘。删除字幕要清除相应记录、分集字幕字段和可确认的磁盘产物 |

多种存储不能靠一次 SQL 事务同时回滚。建议删除字幕时先停工作进程，将文件清理任务写入可重试日志，数据库提交后再执行磁盘清理。重启时核对日志与清单。V2 暂不接管网络记录、主题、AI 配置和词典库。

## 3. 未来切换 Java 写入方的演练草案

下列步骤记录早期从浏览器直接导入的设计。当前桌面端已由 Node.js 管理 V1 数据库，Java 试点应优先接手该库，并保留原始副本。现行恢复流程见[迁移说明](BACKUP.md)。

1. **做可恢复快照。** 完全退出应用及其工作进程后备份整个配置目录，另行保留源视频和外置字幕。用 `SUBTRAINER_USER_DATA` 指向副本，在相同来源下验证。Chromium 的存储文件无需手工编辑。
2. **只读导出。** 由原渲染端读取 `subtrainer.studyBook.v1`，写出原始 UTF-8 数组、来源、条数和 SHA-256。缺键、空数组、损坏 JSON 三种状态分别记录。损坏时停止切换。源文件路径、笔记和句子仅在本地处理。
3. **在独立实验库导入。** 按现有 `pathKey` 规则将反斜线改成正斜线，去末尾斜线再小写。路径与现有身份索引矛盾、同键内容不同或缺少必要字段时，输出行号和原因供复核，先保留原记录。无法访问的文件保留为 missing。纯重复才能合并。`senses` 和 `aiNotes` 缺省为空数组，旧数据无收藏时间时，取批次时间减去距数组末尾的记录数作为 saved_at_ms，保留原有先后顺序。该字段只代表迁入顺序。
4. **原子写入和对账。** 迁移期间冻结收藏写入或在切换前重算快照摘要。写入词条、例句、笔记和回执后检查 `PRAGMA foreign_key_check` 与 `PRAGMA integrity_check`。核对原始数 = 新增数 + 完全重复数，并按业务键比较双语原句、读音、释义、笔记、播放时间和掌握状态。重跑同一快照应零新增。
5. **切换一个写入方。** 在同一配置目录下记录存储模式和来源标识。用真实界面抽验重复收藏、同词跨集、同目录改名、断盘、回听、删除和重启。通过后仅由 Java 写入 V1 收藏，旧键留作回退依据。V1 期间主进程仍需把确认过的改名同步给服务。
6. **回退。** 切换前失败则回滚导入事务，保留旧库。切换后如有新增、编辑或删除，先停止写入并备份两边，再从新库按最新路径还原完整 `StudyClip[]`，在副本验证回读与容量后替换旧键并切回。不能还原则保留新库等待修复，避免用旧快照覆盖新学习记录。
