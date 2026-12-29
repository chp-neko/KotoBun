# KotoBun 分支与版本管理

本地源码仓库用 `main` 集成和发布。每项功能从 `main` 新建一个 `feature/` 分支，修复用 `fix/`。主题使用小写英文字母、数字和短横线，例如 `feature/word-review`、`fix/subtitle-offset`。分支只保存在本机。

## 日常开发

在项目根目录打开 PowerShell。先查看状态，确认当前在 `main` 且没有待提交文件，再创建分支。

```powershell
npm.cmd run git:status
npm.cmd run git:start -- feature/word-review
```

完成修改后，检查差异并运行相关测试。只暂存本次修改的文件。下面用 `src/App.vue` 举例，请替换成实际路径。新增或删除源码、测试、公告时，同步更新并暂存 `scripts/public-files.txt`。

```powershell
git diff
git add -- src/App.vue
git diff --cached
git commit -m "feat: 增加单词复习入口"
npm.cmd run git:finish
```

`git:finish` 要求工作区干净。它将 `main` 快进到当前提交，切回 `main` 并保留原分支。如果 `main` 已有其他提交导致历史分叉，在自己的主题分支运行 `git rebase main`。如有冲突，解决后逐个暂存文件并运行 `git rebase --continue`，也可用 `git rebase --abort` 取消。重新测试后再执行 `git:finish`。

## 准备内测版

1. 选择高于当前版本的三段数字版本号。以下以 `0.2.11` 为例。提前将 `docs/releases/0.2.11.txt` 和对应的清单条目提交并合入 `main`。保留现有包版本，发版工具负责更新。
2. 在干净的 `main` 上运行 `npm.cmd run git:check -- 0.2.11`，再用 `npm.cmd run source:preview -- 0.2.11` 离线核对公开源码的文件数和摘要。详见[源码公开前检查](PUBLICATION.md)。
3. 按[一键发布说明](UPDATES.md#一键发布-windows-内测版)执行 `npm.cmd run release:beta -- 0.2.11`。核对草稿和源码后，输入完整版本号即授权公开这两项。脚本先同步公开源码，再发布内测包。核对附件并归档后，脚本在本机提交版本变更，记录标签 `source/v0.2.11`。

生成草稿和恢复上传也要使用干净的 `main`。续传时保留构建时的提交、配置及候选包，使用 `--resume` 继续。仅复核线上版本用 `--verify-only`，本地演练用 `--dry-run`。这两种模式不限分支。

## 追溯版本

| 要查的内容 | 查找位置 |
| --- | --- |
| 经审核的公开源码 | GitHub 仓库标签 `v0.2.11`，适用于通过源码同步流程发布的版本 |
| 本机开发源码与版本变更 | 本地 `git show --stat source/v0.2.11` |
| 从该版至今的修改 | 本地 `git log --oneline source/v0.2.11..main` |
| 内测用户下载的文件 | [GitHub Releases](https://github.com/chp-neko/KotoBun/releases) 中的 `v0.2.11` 及本地 `dist/releases/0.2.11/` |

上表用 `0.2.11` 举例。GitHub 上早期的 `v0.2.9`、`v0.2.10` 指向下载说明页，保留原有标签。当前开发基线包含后续改动，无法据此还原这两版源码。

## 备份与公开

本地源码仓库没有远端。当前维护机在提交时自动核对暂存清单，并通过本机 Git 钩子阻止推送。可以手动运行 `python -B scripts/check_public_files.py --index` 复核。备份时一并保留本地 Git 配置、钩子和候选包对应的提交记录。请私下备份仓库及其 `.git` 目录。另行保管 `build/feedback.json`、`build/update-config.json`、`feedback/wrangler.jsonc`、`updates/wrangler.jsonc`、原始封面和示例视频。这些文件不在本地源码历史中。请同时保存 `.local/public-media` 中审核过的素材、构建材料和签名所需的私钥，私钥单独安全保管。

一键发布通过 GitHub API 在公开仓库的 `main` 上创建独立提交，保留既有历史。开发仓库的本地分支、历史和 `source/v*` 标签留在本机。请勿推送整个开发仓库或打包开发目录。
