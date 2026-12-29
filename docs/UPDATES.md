# KotoBun Windows 便携版更新

## 首次下载

[下载最新版 Windows x64 便携包](https://kotobun-updates.kotobun.workers.dev/windows/download)　·　[版本说明与备用下载](https://github.com/chp-neko/KotoBun/releases)

分享时使用上面的固定下载地址。GitHub 首页的按钮也指向这个地址。更新服务按软件内检查更新的选版规则核对发布记录、清单和附件信息，然后通过 HTTP 302 跳转到 GitHub 对应版本的完整 ZIP。浏览器不会永久缓存跳转目标。公开的内测版也参与选择。新版本发布后，发布列表缓存通常需要约两分钟刷新。

请保留客户端设置中的 /windows/latest.json 地址。/windows/download 供浏览器下载完整包，支持 GET 和 HEAD。发布后可先检查跳转地址，再确认 GitHub 返回的文件名和大小与最新清单一致。

```powershell
curl.exe -sSI https://kotobun-updates.kotobun.workers.dev/windows/download
```

## 测试者如何更新

维护者提供的 Windows x64 便携版从 0.2.9 起内置 [Cloudflare 更新地址](https://kotobun-updates.kotobun.workers.dev/windows/latest.json)。首次运行默认开启「启动时检查更新」。这一操作仅获取版本清单，不会上传学习资料或下载整个应用。与其他 HTTPS 请求一样，服务提供方可见请求的网络地址。

1. 从 0.2.11 开始，启动检查发现新版时，首页会弹出更新公告，列出改动和实际下载量。学习或复习时会等到返回首页再提示。0.2.10 升级到本版时仍显示原来的右下角提示。
2. 选择「继续使用旧版本」后，本机不再自动弹出该版本的公告，发现更高版本时会再次提示。点右上角关闭或按 Esc 只跳过本次提醒。以后可以在「设置 → 软件更新」中点击「检查更新」和「下载更新」，也可关闭启动检查。
3. 选择「立即更新」开始下载。有匹配补丁时优先下载补丁，可以取消下载或转到后台，在「设置 → 软件更新」查看进度。程序会核对发布者签名、版本、包大小与 SHA-256，并验证安装结构。
4. 结束字幕任务和词典导入后，在弹窗中点击「备份并重启」或在设置中点击「重启更新」，再确认安装。程序先把学习快照写入用户目录的 `learning-backups/update-*.kotobun` 并回读，再退出、替换程序和重启。备份异常会阻止安装。详见[备份说明](BACKUP.md)。
5. 重启后核对版本、最近观看、收藏、查词和原声。不要在程序目录内存放个人视频、词典、笔记等文件。更新时会整体替换程序目录，之前的程序目录保存在同级更新目录中。

**哪些情况需要下载完整包？** 0.2.10 及更早版本只支持完整包。首次升级到支持增量更新的版本（计划为 0.2.11）仍需下载一次完整包。以后有匹配的补丁时，下载内容包括文件清单、新增或修改的文件，以及可拆分的大文件中变动的数据块。用户跳过部分版本也可以直接使用匹配的补丁。

没有匹配补丁时，设置页会在下载前显示完整包大小。若补丁下载失败、损坏或本地文件无法复用，可以重试，也可手动选择「下载完整包」。客户端不会在补丁失败后自动下载完整包。取消下载后可以重新开始。增量更新节省网络流量，仍需预留一份完整新程序的磁盘空间。

0.2.1 到 0.2.8 的原版没有预填地址。可直接使用已解压的新版，或在发布方上传了新版后，在旧版「软件更新 → 更新地址」手动填入上面的链接并保存。0.2.0 需要手动安装新版。已经配置过自定义地址或关闭自动检查的用户会保留原有设置。全新配置使用 `%APPDATA%\KotoBun`，旧版可沿用原数据目录，详见[配置目录规则](DATABASE.md)。

网络不可用时才需要离线更新。将同一版本的签名清单和原名完整 ZIP（不选 .delta.zip）放到同一目录，保持 ZIP 未解压，选择「设置 → 软件更新 → 离线更新 → 选择本地更新」，选取清单并按提示操作。旧版直接显示「选择本地更新」按钮。

## 一键发布 Windows 内测版

维护者在 Windows x64 的项目根目录操作。先按[构建说明](WINDOWS-PACKAGE.md)准备 npm 依赖、Python 环境、OCR 模型及 FFmpeg 材料。发布使用 [GitHub CLI](https://cli.github.com/) 当前已登录的账号，需要对 `updates/wrangler.jsonc` 的 `RELEASE_REPO` 有仓库内容写入权限。新增或修改 `.github/workflows/` 文件时，还需工作流写入权限。工具优先使用 `.local/release-tools/gh-*/bin/gh.exe`，找不到时使用 PATH 上的 `gh`。

在 `docs/releases/0.2.11.txt` 写好面向用户的公告（1 至 2000 个字符）。把示例版本换成准备发布的新版本，保持三段数字。将公告路径加入 `scripts/public-files.txt` 并提交到 `main`。包版本由命令设置。[分支与版本管理](GIT.md)介绍了如何合入改动和追溯已发布代码。维护者配置 `build/update-config.json` 的更新地址和发布公钥，私钥留在 `.local/update-signing.pem` 或由 `KOTOBUN_SIGNING_KEY` 指定。Ed25519 签名用于校验更新清单，Windows EXE 的发布者代码签名仍需单独配置。

```powershell
npm.cmd run git:check -- 0.2.11
npm.cmd run source:preview -- 0.2.11
npm.cmd run release:beta -- 0.2.11
```

1. `git:check` 在本地预检分支、工作区、版本和公告。`source:preview` 离线显示[公开源码](PUBLICATION.md)的文件数和摘要。`release:beta` 会再次预检，并检查 GitHub 仓库权限、同名草稿和标签。它按 `scripts/public-files.txt` 复制独立构建目录，临时写入目标版本，加载审核过的构建材料，复用本机已安装的依赖。新增源码和测试文件请先列入清单。
2. 依次执行发布工具、更新服务、反馈服务、应用和 OCR 测试，进行类型检查和打包，签署清单，再校验签名与文件摘要。若设置 `SUBTRAINER_TEST_DICT`，应用测试额外读取指定词典，词典不会进入发布包。
3. 用隔离的学习数据启动便携版，测试升级、备份与重启。有归档时测试最近的旧版及所有补丁对应的来源版本。通过后仅保存完整包、校验文件、可选补丁和 `latest.json` 到 `dist/candidates/0.2.11/`，按此清单上传 GitHub 草稿。清单最后上传。到这一步，公开仓库的源码仍保持原样。
4. 检查目标仓库、版本号、源码摘要、附件、正文和草稿链接。**输入完整版本号 `0.2.11` 即确认公开源码和内测包。** 直接回车、输入其他内容或无交互终端都会保留草稿。
5. 工具通过 GitHub API 将公开仓库的 `main` 快进到独立的源码提交，保留原有历史。随后以该提交为目标发布 Pre-release，复查 `v0.2.11` 标签指向。此时任何人都能下载，内测更新通道也会读到此版本。
6. 公开后核对 GitHub 的附件数量、名称、大小和 SHA-256，把候选目录转为 `dist/releases/0.2.11/` 归档，更新本机 `package.json` 和 `package-lock.json`，自动提交版本变更并创建本地源码标签 `source/v0.2.11`。本地开发历史和 `source/v*` 标签留在本机。
7. 自动等待更新缓存刷新（最多约三分钟），检查签名清单与永久链接的跳转目标，完整下载一次 GitHub ZIP 计算 SHA-256，检查应用通道的完整包响应和 ZIP 文件头，并完整校验每个补丁。请预留相应下行流量。终端输出核验结果、版本页面和下载地址。

### 演练、分步发布与恢复

公开发布、创建草稿和恢复都要求在干净的 `main` 上操作。恢复时保留原始提交、部署配置和候选文件，`--resume` 会使用已生成的文件。演练和纯核验可在任意分支进行。

| 使用场景 | 在 PowerShell 中执行 |
|---|---|
| 只跑本地构建与升级测试，用临时签名，退出时清理演练包 | `npm.cmd run release:beta -- 0.2.11 --dry-run` |
| 签名并上传草稿附件，保留草稿，暂不公开源码 | `npm.cmd run release:beta -- 0.2.11 --draft-only` |
| 上传中断、保留草稿、源码已同步但发版失败，或已发布但尚未归档 | `npm.cmd run release:beta -- 0.2.11 --resume` |
| 只读核验线上最新版，兼容早期仅提供下载的版本 | `npm.cmd run release:beta -- 0.2.11 --verify-only` |

演练会使用最新旧版归档解压出的临时副本，将副本中的公钥换为测试公钥，模拟网络响应。无旧版归档时模拟较早的版本号。演练只测试完整包的升级路径，增量生成和合并由自动化用例覆盖。在正式构建时使用实际发布密钥、原始归档和生成的真实补丁再做验收。

**源码提交和发布内测包分两步完成。** 如果源码已经公开，但内测包仍为草稿，保留原始本地提交、部署配置和候选包，在干净的 `main` 上执行 `npm.cmd run release:beta -- 0.2.11 --resume` 并重新确认。工具会复用匹配的公开源码提交和候选包。如果远端 `main` 与预期不符，工具会停止，请先核对分支变化，避免强制推送。

上传出错后保留原始公告和 `dist/candidates/<版本>/`。续传时复用摘要匹配的已上传附件，避免再生成不同的 ZIP。同名标签、来历不明的草稿、未完成的附件、已改动的公告或文件都会阻止继续发布。先到草稿页面核对冲突。需要换包时先处理旧草稿和候选文件，不能覆盖已公开的版本。

如果已经公开，网络验证失败不会撤下用户正在使用的版本。先查看 GitHub 对应版本，确认附件齐全后按上表重试。如果尚未归档，使用 `--resume` 补全归档。如果线上已有更高版本，永久链接会指向较新的版本，校验旧版时会提示版本不符。

## 手动发布与服务维护

[更新服务](../updates/worker.mjs)从 [GitHub Releases](https://github.com/chp-neko/KotoBun/releases) 获取公开发布记录。内测期间正式版和标记为 Pre-release 的版本共用同一渠道，所有使用这个地址的用户都能收到提示。公开仓库的 Pre-release 可被任何人下载。仅限邀请试用时请直接分发 ZIP，保留 GitHub 草稿。更新服务不会读取草稿或本机 dist 文件。

1. 在 `package.json`、`package-lock.json` 更新三段数字版本号，写入 `docs/releases/<版本>.txt`，并同步 `scripts/public-files.txt`。说明不超过 2000 字符。
2. 运行 `npm.cmd run package:win`。该命令仅构建并签名本地文件，随后按下文验收。[发布脚本](../scripts/update-release.mjs)使用 Ed25519 签署清单。公钥与地址保存在 [update-config.json](../build/update-config.json)。私钥默认为 `.local/update-signing.pem`，也可由环境变量 `KOTOBUN_SIGNING_KEY` 指向安全位置。独立备份原密钥，旧客户端只能验证相同公钥签发的更新。不要上传私钥。更新签名与 Windows EXE 签名各自独立。
3. 手动发布时，先按[源码检查说明](PUBLICATION.md)审核并提交对应版本的公开源码，以该提交为目标创建 Release 草稿。标签必须与三段数字版本匹配，例如 `v0.2.12`。先上传完整 ZIP 和清单列出的全部增量 ZIP，核对名称、版本、字节数和校验值，最后上传同批次签名清单 `latest.json`，建议附上完整包的 `.zip.sha256`。新用户仍下载完整 ZIP，其中已附 FFmpeg 源码。避免直接上传工作目录或整个 dist。发布后不要覆盖同版本文件。
4. 发布后服务从最近 30 条发布记录中选择版本号最高且附件齐全的版本，索引缓存约 2 分钟。未发布时清单接口返回 HTTP 204。有版本时接口返回 HTTP 200 及原始签名清单。ZIP 由服务按发布标签流式转发，客户端无需处理 GitHub 的跳转。服务拒绝无关路径，源站异常返回 502。发布新版本无需重新部署 Worker。
5. 发布后用低一版客户端检查真实下载、取消后重试与备份重启。确认客户端收到正确版本，再通知测试者。文件缺失时检查是否仍处于草稿，标签、ZIP 和清单名称是否匹配，GitHub 发布页是否可公开访问。

## 增量发布与归档

维护者的更新 Worker 已支持增量文件名。独立部署时先部署对应版本的 Worker。现有客户端和新用户仍可通过同一地址使用完整包。下面以 0.2.11 升级到 0.2.12 为例，版本号仅供演练。

- 一键发布会自动归档。手动发布后将该版本原始完整 ZIP、签名清单和校验文件归档在 `dist/releases/0.2.11/` 等对应目录。保留原名，不要重新打包旧版本。校验文件供升级演练使用。归档目录只放已发布的版本。
- 后续运行 `npm.cmd run package:win` 会按版本号选取最近三个早于目标版本、从 0.2.11 起的归档，核对同一发布者签名和完整 ZIP 的校验值。基线缺失文件或校验失败会中止签名。没有合格版本目录时只生成完整包。若已有完整包且校验文件齐全，可单独运行 `npm.cmd run update:sign`。
- 需要指定来源时，在打包前设置 `$env:KOTOBUN_DELTA_FROM = '0.2.11,0.2.12'`，最多三个，且都必须低于目标版本。设为 `'none'` 只发布完整包。用 `Remove-Item Env:KOTOBUN_DELTA_FROM` 恢复默认选择。
- 签名清单沿用 schema 1，完整包字段保留。可选的 `deltas` 数组中每一项都列出来源版本、文件名、字节数和 SHA-256。每个增量包直接从来源版升到目标版，无需连续安装。只列出小于完整包的补丁。
- 例如同一个 Release 包含 `KotoBun-0.2.12-win-x64.zip`、`KotoBun-0.2.12-from-0.2.11-win-x64.delta.zip` 和 `latest.json`。发布前检查清单内所有补丁均已上传，漏传会导致服务拒绝该清单。

## 服务维护与验证

更新 Worker 和反馈 Worker 相互独立。更新服务只使用公开仓库标识，不需要 GitHub 令牌。仅在变更服务代码或仓库标识时才需要在已授权的 Cloudflare 账号重新部署。自行构建的公开源码默认清除维护者地址，独立发布前请设置自己的仓库、Worker 地址和签名配置。

```powershell
node --test updates/worker.test.mjs
npx.cmd wrangler@4.173.1 deploy --config updates/wrangler.jsonc --dry-run
npx.cmd wrangler@4.173.1 deploy --config updates/wrangler.jsonc
```

维护者版已配置更新地址。其他构建可使用 `npm.cmd run update:feed -- https://updates.example.org/windows/latest.json` 设置自己的地址再打包。终端访问的清单和 ZIP 必须同源、同目录、HTTPS 直达。

```powershell
npm.cmd test -- tests/update.test.ts tests/learning-backup.test.ts
python -B tests/test_update.py
python -B tests/test_update_release.py
python -B tests/smoke-portable.py
python -B -X utf8 tests/smoke-feed.py
python -B tests/smoke-update.py
$env:KOTOBUN_TEST_ONLINE = '1'
python -B tests/smoke-update.py
Remove-Item Env:KOTOBUN_TEST_ONLINE
```

`smoke-feed.py` 用隔离的应用副本请求真实清单两次，确认默认启动和手动检查，整个过程不安装更新。`smoke-update.py` 默认测试离线更新，设置 `KOTOBUN_TEST_ONLINE=1` 后使用本地响应流模拟线上通知和下载，安装真实签名 ZIP。可指定环境变量 `KOTOBUN_TEST_PREVIOUS_ZIP` 指向旧版 ZIP，未指定时在临时副本中模拟较低版本。

若目标清单中提供对应增量包，可在独立 PowerShell 窗口中验证增量路径。测试使用真实便携程序和临时学习数据，网络响应来自本地文件。以下示例假设目标清单和 ZIP 已在 dist 下，旧版旁边有对应的 .sha256 文件。

```powershell
$env:KOTOBUN_TEST_ONLINE = '1'
$env:KOTOBUN_TEST_DELTA = '1'
$env:KOTOBUN_TEST_BASE_VERSION = '0.2.11'
$env:KOTOBUN_TEST_PREVIOUS_ZIP = (Resolve-Path 'dist/releases/0.2.11/KotoBun-0.2.11-win-x64.zip').Path
python -B tests/smoke-update.py
$env:KOTOBUN_TEST_CORRUPT_DELTA = '1'
python -B tests/smoke-update.py
```

第一轮只允许请求清单和一个补丁。第二轮模拟损坏的补丁，验证显示错误后需要明确点击「下载完整包」。可用 `KOTOBUN_TEST_MANIFEST` 指定其他目录的签名清单，完整包和补丁应与其同目录。

## 故障恢复

[主进程](../electron/main/updates.ts)限制应用目录与用户数据目录分离。主进程核对版本、签名、长度与 SHA-256。[辅助程序](../scripts/update_worker.py)在程序旁边的 `.kotobun-update-随机后缀` 目录内解压或重建新版，并核对安装结构和公钥。增量模式按目标文件清单复用未变化的文件和数据块，逐文件核对大小及 SHA-256，删除的文件和额外添加的文件不会进入新版。准备失败时原程序仍可使用。请保留足够磁盘空间以容纳旧版、新版和下载的 ZIP。当前下载上限 2 GiB，展开上限 5 GiB。

应用正常退出后，辅助程序把原目录移至 `previous`，再把新目录放到原位置。新程序加载学习库和界面后写入 `ready`。若新进程未就绪便退出，辅助程序尝试移回旧版并启动。程序长时间未响应时为保护数据会等待它退出。新版本和原版兼容性仍需验证，程序回退不会自动还原数据库或覆盖学习记录。未来数据库结构升级需要单独实施迁移与回退。

更新目录中的 `result` 记录 `updated`、`reverted` 或 `cancelled`。旧程序和学习快照保留在磁盘上，暂时没有自动清理策略。遇到断电、目录锁定或异常中断时，确认程序已经退出，保留当前资料和上述目录，再从 `previous` 或原始 ZIP 恢复程序。须在确认新版本正常且已另存重要文件后，才考虑清理先前的版本。
