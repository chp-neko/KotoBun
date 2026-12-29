# KotoBun 组件与素材来源

[MIT 许可](LICENSE)适用于贡献者有权授权的项目代码。第三方代码、模型和数据遵循各自的授权。公开源码包不包含已安装的 npm、Python 依赖和用户导入的外部词典。

| 项目 | 获取与许可说明 |
|---|---|
| Vue、Electron、Vite、TypeScript、Lucide 等 | 依赖版本由 [package-lock.json](package-lock.json) 固定。分发二进制文件时保留对应版本的许可证、版权和必要声明，包括 Electron 及 Chromium 声明。 |
| 间隔复习 | [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.4.2，MIT 许可，Copyright (c) 2026 Open Spaced Repetition。分发时保留该版本的版权及许可声明。 |
| 日语分词 | 安装时从 [@sglkc/kuromoji](https://www.npmjs.com/package/@sglkc/kuromoji) 复制分词数据。分词代码使用 Apache-2.0。IPADIC 数据的版权与使用条件见包内 `licenses/node_modules/@sglkc/kuromoji/NOTICE.md`。 |
| JLPT 词表 | [elzup/jlpt-word-list](https://github.com/elzup/jlpt-word-list) 及其上游。随代码保留[原始版权与 MIT 许可](src/lib/jlptVocabulary.LICENSE.txt)。 |
| 日中入门词典 | 项目自编的 [350 条简明释义](electron/main/dictionary/starter.json)。其他词典由用户按[词典指南](docs/DICTIONARIES.md)自行取得。 |
| 文字识别、音视频处理 | 见 [Python 依赖](tools/ocr_subs/requirements.txt) 与[日文模型下载脚本](tools/ocr_subs/download_models.py)。Windows 版的模型、字符表与 FFmpeg 声明见下文。 |

Windows 便携包的 `versions.json` 记录实际依赖版本。程序目录内的 `LICENSE` 和 `LICENSES.chromium.html` 适用于 Electron 与 Chromium。`licenses` 目录包含 KotoBun、分词及其余组件声明。

Node.js 组件的版权与许可文件位于 `licenses/node_modules/`。其中 isarray 的 MIT 许可在 `isarray/README.md` 末尾。Python 环境及依赖的声明保留在 `resources/app/tools/ocr_subs/.venv/Scripts/` 内，通常位于各组件目录或对应的 `.dist-info` 目录。FlatBuffers 和 RapidOCR 使用 Apache-2.0，许可全文见 `licenses/Apache-2.0.txt`。ONNX Runtime 的声明另见 `Lib/site-packages/onnxruntime/ThirdPartyNotices.txt`。

## OCR 模型与字符表

模型权重版权归 Baidu 和/或相应 PaddleOCR 权利人。RapidOCR Authors 提供转换、封装及工程代码。四个模型按 [RapidOCR 模型声明](https://github.com/RapidAI/RapidOCR/blob/37de834f93d6f859f64a295d7596637a598c9c35/python/MODEL_LICENSES.md) 的 Apache-2.0 条款分发。SHA-256 与[模型登记表](https://github.com/RapidAI/RapidOCR/blob/37de834f93d6f859f64a295d7596637a598c9c35/python/rapidocr/default_models.yaml)一致，包括 PP-OCRv4 中文检测和识别、ch_ppocr_mobile_v2.0_cls 方向分类、PP-OCRv6_rec_small 多语种识别。最后一个模型在本地命名为 `ja_rec.onnx`。

日文识别字符表 `ja_dict.txt` 与 [PaddleOCR ppocrv6_dict.txt](https://github.com/PaddlePaddle/PaddleOCR/blob/5cf92330404ea5860077b488557bdce2268e980e/ppocr/utils/dict/ppocrv6_dict.txt) 内容一致，按 [PaddleOCR 的 Apache-2.0 许可](https://github.com/PaddlePaddle/PaddleOCR/blob/5cf92330404ea5860077b488557bdce2268e980e/LICENSE) 单独列出。KotoBun 仅更改上述两个文件的名称，未修改权重或字符表内容。许可全文见 `Apache-2.0.txt`。

## FFmpeg

KotoBun 使用 [FFmpeg](https://ffmpeg.org/)，Copyright (c) the FFmpeg developers。以下三处 FFmpeg 组件按 GNU LGPL 2.1 或更高版本提供。许可全文见 `LGPL-2.1.txt`。Windows 包的 `licenses/FFmpeg-SOURCES.txt` 列出实际相对路径和校验值。同目录的 `ffmpeg-sources.zip` 内含源码与构建材料。单独分发时的文件名为 `KotoBun-<版本号>-ffmpeg-sources.zip`。

| 用途 | 组件 | 源码包目录 |
|---|---|---|
| 内封字幕和本地音视频流处理 | 从官方 9.0.2 源码构建的独立 ffmpeg.exe，详见 FFmpeg-build.txt | cli |
| 播放器 | Electron 45.6.0 的 ffmpeg.dll，Chromium 156.0.8078.114 及 Electron 补丁 | electron |
| 本地 OCR 读取画面 | opencv-python 5.1.0.95 的 opencv_videoio_ffmpeg510_64.dll | opencv |

可以按相应许可修改、重建和替换这些组件，也可为调试此类修改进行逆向工程。关闭应用后将兼容版本复制到原路径即可。维护者在构建阶段核对文件，应用运行时不要求这些文件的哈希与分发版相同。开发环境使用的 imageio-ffmpeg 和它自带的程序不随此 Windows 版分发。

公开源码包的首页插图与测试短片使用为项目生成的风景和合成音频。示例字幕用于练习导入、查词和双语显示。分发自行加入的影视片段、截图、字幕、词典和字体前请核实使用权限。
