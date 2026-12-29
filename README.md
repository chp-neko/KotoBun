# KotoBun

面向日语学习的 Windows 桌面应用。当前主线是用本地视频练听力和阅读，按需遮挡双语字幕、查词、收藏原句并回听。

[![下载 KotoBun 最新内测版 · Windows x64 便携版](docs/assets/download-windows.svg)](https://kotobun-updates.kotobun.workers.dev/windows/download)

[备用下载与历史版本](https://github.com/chp-neko/KotoBun/releases)

如果下载按钮无法打开，请在备用下载页展开最新内测版的 **Assets**，选择名称以 `-win-x64.zip` 结尾的完整包。首次安装只需这一个文件。带 `.delta.zip` 的文件由软件更新时使用，**Source code** 供开发者下载源码。

**首次使用**　完整解压 Windows x64 便携包，打开 `KotoBun\KotoBun.exe`。请保留解压后的目录结构，将视频和备份放在程序目录之外。Windows 程序暂未进行发布者代码签名，可核对发布页提供的 SHA-256。

在首页「试试字幕查词」安装入门词典，到视频库添加本地视频或文件夹。打开一集后选择「只用遮罩」或「加载查词字幕」。内测期间建议定期从「设置 → 学习数据与备份」导出备份。

[快速搭建开发环境](docs/DEVELOPMENT.md) · [数据与隐私](docs/PRIVACY.md) · [开源许可](LICENSE) · [第三方组件及素材](THIRD_PARTY.md)

**用示例视频试查词**　示例文件位于[源码仓库的 samples 目录](samples)，需单独下载。将其中的 `sample-video.mp4`、`sample-ja.srt` 和 `sample-zh.srt` 复制到同一个空文件夹，分别命名为 `01.mp4`、`01.ja.srt` 和 `01.zh.srt`。在视频库打开视频并选择「加载查词字幕」，暂停后选中日文即可查词。使用这组外挂字幕无需等待画面识别。

初次使用请看[词典获取与导入指南](docs/DICTIONARIES.md)，了解如何离线试查、导入词书和文法辞典。

首页「今日复习」支持混合、单词和语法三种模式。收藏单词或语法后即可复习，也可在语法库的台词旁点「加入复习」。同一句型支持跨集换句，查看接续、用法与例句。按 R 重播，空格查看答案，数字 1、2、3 分别选「忘记了」「有点模糊」「记住了」。评分会自动保存到本地学习库。

查看答案后，每个按钮都会显示下次复习时间。新卡首次选择「忘记了」会在 10 分钟后再练，「有点模糊」为 15 分钟后，「记住了」为 2 天后。后续由本地 FSRS 算法按每张卡的记忆情况调整，目标记忆保持率为 90%。

在「设置 → 字幕与字体」可以直接调整默认样式并预览。播放器中为单集调整过的字号优先使用。

本地视频打开后，按 **Tab → 剧集**。选「设为文件夹默认布局」即可让同目录其他剧集沿用遮罩开关、遮罩与字幕位置及分集字号。已单独调整的剧集保留原布局，可在该集选择「恢复跟随文件夹」。每集独立选择是否加载字幕。

「自动播放下一集」按文件夹开启，默认关闭。播放结束后可在 5 秒内取消或立即播放。顺序与视频库相同，播完当前目录最后一集就停止。

点击顶栏「帮助 → 使用教程」，可搜索操作步骤、暂停演示并标记已学会。遇到问题时，可从「帮助 → 问题反馈」或「设置 → 诊断与反馈」生成报告。已开通服务的版本可选择「上传反馈」，补充说明可留空。报告仅供开发者排查，修复结果见版本公告。

## 开发资料

0.2.1 起，Windows 便携版支持在线检查及离线签名更新。维护者可参考[一键发布 Windows 内测版](docs/UPDATES.md#一键发布-windows-内测版)，了解[源码预览与同步](docs/PUBLICATION.md)、构建演练、签名、草稿复核、续传与线上验证。

从开发版切换到 Windows 便携版请先看[数据迁移和恢复](docs/BACKUP.md)。执行 `npm.cmd run package:win` 构建本地内测包，详见[打包和验收](docs/WINDOWS-PACKAGE.md)。

| 从哪个问题入手 | 文档 |
|---|---|
| 产品面向谁，哪些能力已经存在 | [产品说明](docs/PRODUCT.md) · [当前进度](docs/STATUS.md) |
| 一集视频从入库到复习经历什么 | [业务流程与验收](docs/BUSINESS.md) |
| 业务逻辑在哪个进程，Java 可以先接手哪里 | [架构图与源码导航](docs/ARCHITECTURE.md) |
| 数据如何关联、迁移和恢复 | [存储清单、ER 图与迁移步骤](docs/DATABASE.md) · [SQLite 设计稿](docs/design/learning.sql) |
| 如何查现有 IPC 或评审本地服务 | [接口说明](docs/API.md) · [OpenAPI 设计稿](docs/design/openapi.json) |
| 如何在 Windows 本地启动和排错 | [开发指南](docs/DEVELOPMENT.md) · [字幕工具](tools/ocr_subs/README.md) |

现有桌面端使用 Vue、Electron 和 Python。Spring Boot 处于设计阶段，当前启动无需 JDK。开发调试建议用独立数据目录，详见开发指南。

## 运行（开发）

建议 Node.js 22.12+（词典与测试使用 node:sqlite）。**开发阶段不需要打包**，`npm run dev` 就是在本机跑真实的 Electron，支持热更新。

```bat
npm ci
npm run dev
```

国内网络下 Electron 本体经常下载失败（报 `Electron uninstall`），改用镜像（**注意地址末尾的 `/` 不能少**）：

```bat
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
node node_modules\electron\install.js
npm run dev
```

PowerShell 写法：`$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"`

其他命令：

| 命令 | 作用 |
|---|---|
| `npm test` | 单元测试（Vitest）。`tests/dictionary-real.test.ts` 需要真实词典 zip：用环境变量 `SUBTRAINER_TEST_DICT` 指定路径，没有时整组自动跳过 |
| `npm run typecheck` | `vue-tsc --noEmit` |
| `npm run build` | 类型检查 + `electron-vite build`（只构建，不打安装包） |
| `npm run dev:web` | 老的纯网页模式（原型，已不再维护，见 STATUS） |

Python 工具的测试：`python -m unittest discover -s tools/ocr_subs`。

## 开发环境首次使用

1. `npm run dev` 打开应用。
2. 首页没有观看记录时，可在「试试字幕查词」里安装日中入门词典，点例句中的「見」查看「見る」。只想遮住字幕时可跳过。已有观看记录时，在「设置 → 词典管理」安装或导入自己的 Yomitan ZIP、MDict 或 EB/EPWING 词典。
3. 在**视频库**添加文件夹后打开一集，或在**学习**页拖入视频。点击“加载查词字幕”后可继续播放。画面识别优先处理当前播放位置和后面约 2 分半钟，看到日文就能点词。拖动进度条会调整识别顺序，后台自动补齐空缺。播放进度条上方的青绿色线段表示已扫描的区间，包含没有对白的画面。点播放栏的字幕进度或按 **Tab** 打开字幕菜单，可查看整集进度和预计剩余时间。选择“只用遮罩”后仍可随时点击加载。
4. 开发环境的后台字幕工具优先使用项目内的 Python 虚拟环境，也可用 `SUBTRAINER_PYTHON` 指定解释器。新环境请按 [字幕工具说明](tools/ocr_subs/README.md) 安装依赖和日文模型。

外挂字幕支持 SRT、ASS、SSA 和 VTT。可和视频放在一起，也可放进同级的 `字幕`、`Subs` 或 `Subtitles` 文件夹。支持在字幕文件夹里按语言分开存放，例如 `Subs/ja/01.srt` 和 `Subs/zh/01.srt`。优先匹配同名文件，也能识别 `第01集`、`EP01`、`S01E01` 等写法。中日文分开的字幕建议标为 `.ja.srt` 和 `.zh.srt`。若出现「字幕待确认」，打开本集，按 **Tab → 加载字幕 → 加载查词字幕**，勾选需要的文件。可在同一面板重选。

## 快捷键（学习页）

| 键 | 作用 |
|---|---|
| Tab | 打开 / 收起菜单 |
| 空格 / K | 播放、暂停 |
| ← / → | 快退、快进 5 秒 |
| A / D | 上一句 / 下一句 |
| R | 重播当前句 |
| L / Esc | 开始或停止单句精听 / 退出精听 |
| `[` / `]` | 设置 A 点 / 设置 B 点并循环，按 Esc 清除 |
| J / C | 日文 / 中文行的显示模式（显示→模糊→隐藏） |
| 按住 Shift | 临时显示被盖住的字幕 |
| F | 全屏 |
| Esc | 关闭菜单或词典弹窗 |

## 版权和数据

- 本地学习会在电脑上保存词典、字幕缓存与学习记录。云端问答、外部查词与在线视频功能涉及网络请求。
- 分享 OCR 识别的字幕或原声片段前，请先确认拥有相应的使用和分发权限。
- 分词：kuromoji（Apache-2.0）及其 IPADIC 词典。
- 软件随附可选的[日中入门词典](electron/main/dictionary/starter.json)，提供 350 条自编简明释义。外部词典请按各自的授权使用。
