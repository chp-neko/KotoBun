# Windows 开发指南

从项目根目录的 PowerShell 执行。接手时建议先看[架构图](ARCHITECTURE.md)和[业务验收](BUSINESS.md)，再按功能查[接口](API.md)与[数据](DATABASE.md)。现有代码使用 [package.json](../package.json) 的 npm 脚本。Java 本地服务仍在设计，启动桌面应用无需 Maven 或 JDK。

## 1. 第一次启动

建议用 Node.js 22.12 或更高版本。项目声明也允许 Node 20.19 系列，但词典测试依赖 `node:sqlite`。Python 工具建议 3.12，依赖范围见 [requirements.txt](../tools/ocr_subs/requirements.txt)。

```powershell
node --version
npm.cmd --version
py -3.12 --version
```

新检出、尚未安装依赖时按锁文件初始化。`npm.cmd ci` 会重建 `node_modules` 并在 postinstall 复制分词词典。现有开发环境依赖完整可以直接启动。

```powershell
npm.cmd ci
py -3.12 -m venv tools\ocr_subs\.venv
$pythonExe = ".\tools\ocr_subs\.venv\Scripts\python.exe"
& $pythonExe -m pip install -r tools\ocr_subs\requirements.txt
& $pythonExe tools\ocr_subs\download_models.py
```

`py` 启动器不可用时，先确认 `python --version`，再用相同版本的 `python` 替代 `py -3.12`。模型下载脚本校验文件摘要，日语模型放在 `tools\ocr_subs\models\ja_rec.onnx` 和 `ja_dict.txt`。分词字典、用户导入的释义词典、OCR 模型是三套独立资源。

**用独立配置启动**。以下设置仅影响当前 PowerShell 会话及其子进程，开发目录可在重启时复用。默认用户目录见[数据设计](DATABASE.md)。

```powershell
$env:SUBTRAINER_USER_DATA = Join-Path $env:LOCALAPPDATA 'KotoBun-dev'
npm.cmd run dev
```

在同一个终端重启应用即可复用该目录。要恢复默认目录，请退出应用后打开新终端。进行首次使用测试时可换一个新的开发目录。开发模式按 Vite 的实际来源隔离本地存储，换端口时先检查界面来源。

| 可选环境变量 | 用途 |
|---|---|
| `SUBTRAINER_USER_DATA` | 同时指定 Chromium 会话和应用数据目录 |
| `SUBTRAINER_PYTHON` | 解释器路径，优先于项目 `.venv`，再回退到 PATH 上的 python |
| `SUBTRAINER_FFMPEG` | 指定 FFmpeg 可执行文件。默认先查系统版本，再查 imageio-ffmpeg |
| `SUBTRAINER_TEST_DICT` | 指定用于真实词典测试的 Yomitan ZIP。缺少可用样本时这一组跳过 |

## 2. 跑通一条本地学习流程

1. 在独立测试目录放一份可解码的短片 `01.mp4` 和 `01.ja.srt`、`01.zh.srt`。可复制项目 `samples` 下的 sample-video、sample-ja 和 sample-zh 并按上述方式命名，保留原样本。
2. 从视频库加入测试目录，确认只入库。打开一集先试“只用遮罩”，再点“加载查词字幕”。有有效伴随字幕时应能直接显示。
3. 在设置中安装入门词典或导入可用的日语词典。点选有起止时间的日文句子中的词，查看释义、收藏、在生词库回听。重复收藏同一词的同一出处，核对记录数。
   在首页或生词库进入「今日复习」，检查原片重播、切换出处、评分和重启后的排期。构建后运行 `node tests/smoke-review.cjs` 可用独立临时目录测试，设置 `KOTOBUN_REVIEW_PREVIEW` 为输出目录可保存截图。
4. 退出后在同一目录改名，伴随字幕也要同步改成相同主名。用同一开发目录和页面来源重启，核对观看进度、字幕、历史与收藏出处。
5. 检查 OCR 时用另一集没有伴随字幕和内封文本、画面含日文的短片。只从目录中移开一份字幕不能排除已缓存结果。按[业务文档](BUSINESS.md)检查暂停、切集和删除分支。

## 3. 修改代码时从哪里打断点

- **视频打不开**。从 [App.vue](../src/App.vue) 的 `openVideo` 进入 [PlayerView](../src/views/PlayerView.vue)，再跟踪 [ipc.ts](../electron/main/ipc.ts) 的 `videoRegister` 和 [protocols.ts](../electron/main/protocols.ts)。能登记后缀不保证能解码，分别排查路径、Range 和音视频编码。
- **进度停住**。查看 [SubtitleJobs](../electron/main/subtitleJobs.ts) 的 `prepare → pump → run` 和 [prepare_video.py](../tools/ocr_subs/prepare_video.py)。先区分排队、暂停、缓存命中和 Python 异常，再看 stdout 阶段与 stderr。使用测试副本输出到单独目录，避免手改应用缓存。
- **查词空白**。在开发窗口的 DevTools 检查 `window.api` 是否存在，检查分词文件和词典是否已导入、启用、类型是否正确。通过 [API 示例](API.md) 直接查询可以区分分词、查询和弹窗问题。
- **收藏或回放不对**。沿 [WordPopup](../src/components/WordPopup.vue) / [CueList](../src/components/CueList.vue) → [studyBook](../src/lib/studyBook.ts) → [LearningLibrary](../src/views/LearningLibrary.vue) → [useClipAudio](../src/composables/useClipAudio.ts) 跟踪。检查 `cueStart`、字幕偏移、实际播放区间以及 `pathKey`。
- **新加的方法找不到**。检查 [共享 Api](../electron/shared/ipc.ts)、[preload 暴露](../electron/preload/index.ts) 和主进程注册是否都修改，确认当前打开的是 Electron 窗口。`dev` 包含 `--watch`，修改预加载后旧窗口仍未刷新时完整重启。`dev:web` 只启动网页原型。

## 4. 检查与构建

以下命令均从项目根目录执行。Python 直接使用项目虚拟环境，无需激活脚本。

```powershell
npm.cmd run typecheck
npm.cmd test
.\tools\ocr_subs\.venv\Scripts\python.exe -B -m unittest discover -s tools/ocr_subs
npm.cmd run build
```

| 变更 | 优先检查 |
|---|---|
| 视频入库、改名 | `tests/library.test.ts`、`tests/library-tree.test.ts`、`tests/video-identity.test.ts` |
| 队列、字幕与识别 | `tests/subtitle-jobs.test.ts`、`tests/ocr-review.test.ts`、Python 的 `test_extract_subs.py`、`test_ocr_subs.py` |
| 空结果与区域重试 | 构建后运行 `node tests/smoke-subtitle-retry.cjs`，检查无字幕时从首页回到本集、指定区域、手动导入与任务结果 |
| 边识别边查词 | 构建后运行 `node tests/smoke-progressive.cjs`，使用临时双语样片和入门词典，验证整集完成前查词、跳转后优先识别、分段标记与空缺补齐、暂停与切集、最终缓存和手动导入优先 |
| 真实断点续算 | 用项目虚拟环境执行 `python -B tests/smoke-ocr-resume.py`，在临时目录生成双语硬字幕样片，验证暂停、进程异常终止及最终字幕与完整运行一致 |
| 首页更新公告 | 构建后运行 `node tests/smoke-update-notice.cjs`，在独立配置中模拟新版，验证暂缓、手动检查、下载和重启确认 |
| 诊断报告 | `tests/diagnostics.test.ts` 检查脱敏和工具故障。构建后执行 `node tests/smoke-diagnostics.cjs` 验证版本公告、字体预览、取消、导出和防止覆盖。在配置了接收地址时还会拦截上传，模拟断网和重新提交 |
| 首次查词与重启 | 构建后运行 `node tests/smoke-first-run.cjs`，以独立配置启动两次，验证安装、点词、跳过引导、重启后字幕接续和暂停、删除任务与进入视频库 |
| 词典和查词 | `tests/dictionary.test.ts`、`tests/dictionary-real.test.ts`、`tests/word-popup.test.ts`、`tests/grammar.test.ts` |
| 布局和遮罩 | `tests/layout.test.ts`、`tests/hardsub.test.ts` 和画面人工检查 |
| 窗口与主进程协作 | 先构建，再执行 `node tests/smoke-library.cjs`。它使用临时配置和样本，启动两次 Electron 检查切集、改名恢复和任务 |
| 移动视频后的重新定位 | 构建后运行 `node tests/smoke-relink.cjs`。临时目录内复制整季并改变修改时间，再移出单集并改名，检查取消、确认、重启、进度、字幕与原声回放 |
| 文件夹布局与自动连播 | 构建后运行 `node tests/smoke-series.cjs`，检查同目录继承、单集覆盖、重启、倒计时、切页取消、末集停止和字幕选择 |
| 单句精听 | 构建后运行 `node tests/smoke-listening.cjs`，检查选句、实际播放遍数与跟读间隔、句尾暂停、查词、跳转和快捷键停止 |
| AB 区间循环 | 构建后运行 `node tests/smoke-ab-loop.cjs`，用无字幕样片检查标记、反复播放、暂停恢复、快捷键和跳出区间 |

`npm.cmd run build` 进行类型检查并生成 `out/main`、`out/preload`、`out/renderer`。`npm.cmd start` 预览构建产物。当前脚本不生成 Windows 安装程序。正式发布前还需评估 Python、模型、词典资源与运行时的分发。

## 5. 接手 Spring Boot 试点

1. 先评审[学习库 DDL](design/learning.sql)和 [OpenAPI](design/openapi.json)。可将后者导入接口工具，检查 `ClipInput`、`Clip`、`ClipPatch` 和错误响应。当前无可连接的 Java 实例。
2. 现有 `studyBook.ts` 已通过异步 IPC 写入本地 SQLite。先在副本上运行 `node tests/smoke-backup.cjs` 的跨目录恢复测试，再替换收藏数据访问层。覆盖词卡、语法收藏、AI 笔记、删除和改名所有入口。
3. 用真实数据的本地副本演练迁移，再对比两个适配器的行为。验收时核对同词跨集、同一集多个句首、时间偏移、来源丢失、释义编辑、笔记去重、版本冲突和重启回放。
4. 试点可交付的条件是能在 IDEA 单独调试业务，打包实验能离线启动和退出，旧数据可核对和回退，服务异常时播放器和遮罩可继续使用。迁移步骤和恢复条件见[数据设计](DATABASE.md)。

### 试点接口怎样接入现有代码

下面是第一批 Java 方法的建议边界。`StudyBookService` 负责事务和业务规则，`VideoSourceService` 只维护来源映射。控制器使用 OpenAPI 的 DTO，Repository 将 JSON 数组和数据库字段相互转换。

| 现有触发点 | 拟议方法与 HTTP 操作 | 需要保留的行为 |
|---|---|---|
| [App.vue](../src/App.vue) 同步更名、打开视频 | `VideoSourceService.resolve` → POST `/videos/resolve` | 仅提交确认过的更名。身份冲突不自动覆盖原出处 |
| [WordPopup](../src/components/WordPopup.vue)、[CueList](../src/components/CueList.vue) 收藏 | `StudyBookService.saveClip` → POST `/clips` | 性质不同的词头、表达、句型保留各自类别。重复保存返回相同 ID |
| [WordPopup](../src/components/WordPopup.vue) 改释义 | `StudyBookService.updateClip` → PATCH `/clips/{clipId}` | 只改当前出处，旧版本提交触发冲突 |
| [SentenceChat](../src/components/SentenceChat.vue) 保存问答 | `StudyBookService.addClipNote` → POST `/clips/{clipId}/notes` | 先确认例句存在。首次收藏附带笔记，若并发请求命中已有例句，再按问答追加去重 |
| [LearningLibrary](../src/views/LearningLibrary.vue) 读取和取消收藏 | `listClips / deleteClip` → GET `/clips` 或 DELETE `/clips/{clipId}` | 分页时按 total 读全所选范围再做客户端分组，保留语料自动识别的语法 |
| [useClipAudio](../src/composables/useClipAudio.ts) 播放 | `VideoSourceService.getVideo` → GET `/videos/{videoId}` | 取最新路径交给现有 `video.register`。仅在 bound 时播放，保留离线例句文本 |

建议先用旧存储适配器封装这些操作。新接口返回的 ID 和版本号由适配层传递，避免直接改写旧记录结构。界面继续按原有交互更新，接入新服务后减少对整份数组重写的依赖。

### 在内存中预览数据库

以下命令仅在内存中按顺序试建两个版本并检查数据库完整性。可在项目根目录执行，要求 Python 自带的 SQLite 版本至少为 3.38 且带 JSON 函数。

```powershell
@'
from pathlib import Path
import sqlite3
db = sqlite3.connect(":memory:")
for name in ("learning.sql", "local.sql"):
    db.executescript((Path("docs/design") / name).read_text(encoding="utf-8"))
    print(name, db.execute("PRAGMA user_version").fetchone()[0])
    assert not db.execute("PRAGMA foreign_key_check").fetchall()
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
'@ | python -
```
