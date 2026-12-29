# KotoBun Windows x64 便携包

发布新内测版请优先使用[一键发布命令](UPDATES.md#一键发布-windows-内测版)。以下操作可单独构建本机 Windows x64 便携包。在项目根目录的 PowerShell 里执行下面两步，构建机需已按[开发指南](DEVELOPMENT.md)安装 npm 锁定依赖、64 位 CPython 3.12、项目虚拟环境及日文模型。构建脚本读取当前版本号。备齐下面的文件和[更新签名配置](UPDATES.md)后，可离线执行。

### 准备 FFmpeg 构建输入

1. 从同批次 Windows 包的 `KotoBun/licenses/` 取出 `ffmpeg-sources.zip`（旧版文件名含产品名和版本号），或使用单独提供的 `KotoBun-<版本号>-ffmpeg-sources.zip`。将其中的 `cli`、`electron` 和 `opencv` 解压至项目的 `.local/redistribution/`。维护者也可直接保留已经核对的三份材料。
2. 在单独的短路径复制一份 `cli`，按其 README 在 MSYS2 UCRT64 中运行 `bash build.sh`。将生成的 `ffmpeg-9.0.2/ffmpeg.exe` 复制到 `.local/redistribution/cli-bin/ffmpeg.exe`。同版本也可直接使用 Windows 版 `resources/app/tools/ocr_subs/bin/ffmpeg.exe`。
3. [锁定清单](../build/ffmpeg-sources.json)记录三份程序和每个源码文件的 SHA-256。升级 Electron、OpenCV 或字幕工具时，先按实际二进制核对对应版本、补丁、许可和构建步骤，再同步修订清单与第三方说明。脚本只收录清单中列出的材料。打包前核对已安装的依赖，包括 Electron 45.6.0 和 opencv-python 5.1.0.95。

### 构建与验证

```powershell
npm.cmd run package:win
python -B tests/smoke-portable.py
```

生成 `dist/KotoBun-<版本号>-win-x64.zip`、内嵌的 FFmpeg 源码包副本及两份 `.sha256`。Windows ZIP 已含这份源码，初次试用者只需下载 Windows ZIP。签名清单 `dist/latest.json` 用于从旧版更新。若已归档支持增量更新的旧版本，签名步骤会自动生成匹配的增量 ZIP，详见[增量发布与归档](UPDATES.md#增量发布与归档)。同版本再次打包会替换上次产物。构建全程使用独立暂存目录。将 ZIP 完整解压到较短的本地路径，例如 `D:\Apps`，运行 `KotoBun\KotoBun.exe`。需保留解压目录结构。

第二步会校验哈希、解压并启动实际的 EXE，使用独立临时用户目录和精简 PATH，确认窗口出现且两份数据库已创建，再关闭应用。用户配置和学习数据仍按[数据目录规则](DATABASE.md)保存在本机。已有开发版用户请先阅读[迁移与恢复](BACKUP.md)。

### 下载体积与兼容性

完整包使用标准 ZIP 的 Deflate 9 级压缩。已压缩的 FFmpeg 配套源码包按原字节保存，三套源码、许可和构建材料随程序分发。构建日志按压缩后大小列出主程序、字幕工具、语言资源和 FFmpeg 源码，同时输出解压后的总字节数。

Electron 保留简体中文、繁体中文、日语、美式英语和英式英语资源。其他系统语言下，部分浏览器控件可能显示英语。应用的中文界面、日语分词词典和离线中日 OCR 模型不依赖这些语言包。便携版启动测试分别使用默认语言和未随包提供的法语启动参数，检查窗口与数据库。

字幕工具通过 OpenCV 读取视频帧，通过 ONNX Runtime 的 Python 扩展推理。当前 Windows CPU 版省略独立 C API 动态库和 Pillow 的 AVIF 插件。更新这两个依赖时，需重新验证打包后的 Python 在精简 PATH 下能运行两种 OCR，并确认没有借用本机安装的动态库。

### Windows 文件图标

修改 `src/assets/kotobun.svg` 后执行 `node scripts/render-icon.cjs`，同步生成窗口使用的 `build/icon.png` 和 EXE 使用的 `build/icon.ico`。打包时 [windows-icon.mjs](../scripts/windows-icon.mjs) 只在暂存目录生成 KotoBun.exe，逐一比对 9 个尺寸的图片资源。便携版启动测试还会从最终 ZIP 解压并复核图标。若需要 Windows 代码签名，须在图标写入之后、生成 ZIP 之前执行。

更换 EXE 后，Windows 可能沿用相同路径之前的图标。新版启动时在用户数据目录记录窗口图标的带摘要文件名（`explorer-icon.txt`）。旧档案首次迁移或图标内容变化时，后台发送一次 Windows Shell 刷新通知，使已有资源管理器窗口和桌面快捷方式重新读取图标。首次全新安装只记录标记。无需删除缓存文件或重启 Explorer。

**构建时会检查什么**

- [打包脚本](../scripts/package_windows.py)挑选 Electron 运行文件、构建后的应用、主进程依赖、分词字典和字幕处理程序。Python 使用原始解释器和独立搜索路径，避免虚拟环境指向开发机。第三方版本记录见包内 `versions.json`。
- 构建时校验日语模型 SHA-256，在精简环境中启动打包后的 Python、用随包的 FFmpeg 生成并提取 MP4 mov_text 和 MKV SRT、ASS、WebVTT 中日双轨，逐条比对文本，再读取样本帧并调用日中 OCR 模型。样本只用于验证。随后在主进程模块中检查词典依赖，压缩完成后读取所有 ZIP 条目校验 CRC。
- 分发前可以用 `Get-FileHash -Algorithm SHA256` 计算 ZIP 摘要，与旁边的 `.sha256` 文本比较。

维护目录用 `.local/public-media/japan-cover.jpg` 作为发布封面，公开源码直接使用随附封面。构建时会比对公开封面的 SHA-256。更换公开素材时同步更新打包与源码导出的校验值。

从 0.2.9 开始，维护者构建已内置在线更新地址，公开源码导出时清空此配置。网络不便时可从设置中的本地更新入口选择签名清单。FFmpeg 配套源码、模型来源和字符表授权见[第三方说明](../THIRD_PARTY.md)。

**发布前在干净的 Windows 机器验收**

1. 选用未安装开发工具的 Windows x64，断网并完整解压。用新的 Windows 测试账户打开程序，确认首页、视频库和设置可用。
2. 先测试同名外挂字幕及词典，再换带内封文本轨的视频检查提取，最后用无外挂和文本轨的硬字幕短片检查单帧 OCR、整集识别与暂停继续。模型加载错误时检查目标机的 Microsoft Visual C++ x64 运行库。
3. 导出一份学习备份，用另一份隔离配置验证恢复和回听。退出后确认没有遗留后台识别进程，再启动核对进度。
4. 公开分发前需独立审核 Electron、CPython、FFmpeg、模型、字体与数据的分发许可及随附声明，并确认签名和版本资源。EXE 图标使用 KotoBun 品牌，文件属性中的原始 Electron 版本信息仍保留。`package:win` 会用本机发布密钥生成签名清单，尚未签署 Windows EXE 或对外发布。详见[软件更新](UPDATES.md)。
