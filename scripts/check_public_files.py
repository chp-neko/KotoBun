"""Check KotoBun's public source file list without reading candidate file contents."""

from collections import Counter
from fnmatch import fnmatchcase
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = (
    ".gitignore", "README.md", "package.json", "package-lock.json", "build/update-config.json",
    "build/icon.ico", "build/dictPlugin.ts", "electron/main/index.ts", "src/App.vue",
    "electron/main/dictionary/starter.json", "src/lib/jlptVocabulary.LICENSE.txt",
    "scripts/package_windows.py", "tools/ocr_subs/prepare_video.py", "tools/ocr_subs/download_models.py",
    "tests/smoke-portable.py", "samples/sample-video.mp4", "samples/sample-ja.srt", "samples/sample-zh.srt",
)

# Six files are provided separately in the maintainer workspace. Public
# exports include their reviewed media or sanitized configuration instead.
MAINTAINER_INPUTS = {
    "build/feedback.json", "build/update-config.json", "feedback/wrangler.jsonc",
    "updates/wrangler.jsonc", "samples/sample-video.mp4", "src/assets/japan-cover.jpg",
}

# Independent of .gitignore so a removed rule or forced add can still be caught.
BLOCKED = {
    "密钥及本机配置": ".local .aws .ssh .env .env.* *.local *.pem *.key *.pfx *.p12 *.jks id_rsa id_ed25519",
    "词典或词典媒体": "dictionaries dictionary-media dictionaries.db* *.mdx *.mdd *.mdict *.epwing jitendex*.zip",
    "本地数据和缓存": (
        "learning.db* *.sqlite *.sqlite3 *.kotobun learning-backups learning-restore.json "
        "video-identities.json video-folders.json subtitle-queue.json sentence-ai.json updates.json "
        "indexeddb *.ocr-cache.json *.probe.png"
    ),
    "个人文档及压缩文件": (
        "*.ppt *.pptx *.pptm *.pps *.ppsx *.odp *.keynote *.doc *.docx *.docm *.odt *.pdf "
        "*.xlsx *.xls *.xlsm *.ods *.rtf *.pages *.numbers *.one *.zip *.rar *.7z *.tar *.gz *.bak"
    ),
    "日志与诊断": "*.log *.dmp c-drive-diagnostics.txt kotobun-diagnostic* kotobun-report*",
    "依赖或打包产物": "node_modules .venv __pycache__ *.pyc *.exe *.dll *.msi *.appx *.msix",
}
LOCAL_ROOTS = {
    "open-source", "docs/brand-preview", "docs/logo-candidates", "docs/home-concept-v1.png",
    "out", "dist", "public/dict", "tools/ocr_subs/models",
}


def risk(name):
    name = name.casefold()
    if any(name == root or name.startswith(root + "/") for root in LOCAL_ROOTS):
        return "本地资料或生成文件"
    for part in name.split("/"):
        if part == ".env.example":
            continue
        for group, patterns in BLOCKED.items():
            if any(fnmatchcase(part, pattern) for pattern in patterns.split()):
                return group
    return None


def git_files(*args):
    raw = subprocess.run(
        ["git", "ls-files", "-z", *args], cwd=ROOT, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    ).stdout
    return {os.fsdecode(p) for p in raw.split(b"\0") if p}


def before_init():
    # Only the simple root, basename and directory patterns used by this project.
    rules = []
    for line in (ROOT / ".gitignore").read_text(encoding="utf-8-sig").splitlines():
        if not line or line.startswith("#"):
            continue
        if "**" in line or "\\" in line or "[" in line:
            raise ValueError("初始化前预检遇到复杂忽略规则，需要用 Git 复核。")
        pattern = line.lstrip("!").rstrip("/")
        rules.append((line.startswith("!"), line.endswith("/"), "/" in pattern, pattern.lstrip("/")))

    def onerror(error):
        raise error

    candidates = set()
    for current, folders, files in os.walk(ROOT, onerror=onerror):
        directory = Path(current)
        for name in folders[:] + files:
            is_folder = name in folders
            path = directory / name
            relative = path.relative_to(ROOT).as_posix()
            include = True
            for allow, only_folder, rooted, pattern in rules:
                if (is_folder or not only_folder) and fnmatchcase(relative if rooted else name, pattern):
                    include = allow
            # Do not traverse private folders, even if someone dropped the ignore rule.
            if is_folder and (not include or risk(relative) or path.is_symlink()
                              or getattr(path, "is_junction", lambda: False)()):
                folders.remove(name)
            if include and (not is_folder or name not in folders):
                candidates.add(relative)
    return candidates


def maintainer():
    flag = subprocess.run(["git", "config", "--local", "--bool", "--get", "kotobun.maintainer"],
                          cwd=ROOT, stdout=subprocess.PIPE, check=False)
    if flag.returncode not in (0, 1):
        raise ValueError("无法检查本地 Git 设置。")
    return flag.stdout.strip() == b"true"


def check_index():
    # Compare the index with its own manifest, even if another version is on disk.
    manifest = subprocess.run(["git", "show", ":scripts/public-files.txt"], cwd=ROOT, check=True,
                              stdout=subprocess.PIPE).stdout.decode("utf-8-sig").splitlines()
    expected = set(manifest)
    if len({name.casefold() for name in manifest}) != len(manifest) or not set(REQUIRED) <= expected:
        raise ValueError("暂存的源码清单有重复项或缺少必需文件。")
    if maintainer():
        expected -= MAINTAINER_INPUTS
    tracked = git_files("--cached")
    if tracked != expected or any(risk(name) for name in tracked):
        raise ValueError(f"Git 索引与审核清单不符。多出 {len(tracked - expected)} 项，"
                         f"缺少 {len(expected - tracked)} 项。请核对暂存路径和个人资料。")
    print(f"Git 索引检查通过，共 {len(tracked)} 项。")
    return 0


def main():
    if sys.argv[1:] == ["--index"]:
        return check_index()
    repo = (ROOT / ".git").exists()
    tracked = set()
    if repo:
        if not shutil.which("git"):
            raise ValueError("发现 Git 仓库，但无法检查索引。请安装 Git 后重试。")
        tracked = git_files("--cached")
        other = git_files("--others", "--exclude-standard")
        print(f"Git 跟踪 {len(tracked)} 项，未跟踪且未忽略 {len(other)} 项。")
    else:
        other = before_init()
        print(f"初始化前预检，按根目录 .gitignore 估算有 {len(other)} 个候选项。")

    candidates = tracked | other
    if repo and maintainer():
        if tracked & MAINTAINER_INPUTS:
            raise ValueError("本地配置或原始演示素材被加入了索引。")
        candidates |= {name for name in MAINTAINER_INPUTS if (ROOT / name).is_file()}
    missing = set(REQUIRED) - candidates
    for required in sorted(missing):
        print(f"缺少公开构建或验证需要的文件 {required}")
    if not {"LICENSE", "LICENSE.md", "LICENSE.txt"} & candidates:
        print("提示：根目录缺少 LICENSE。公开前请项目所有者确定代码许可并加入许可全文。")

    issues = Counter()
    for name in candidates:
        category = risk(name)
        if category:
            issues[("已跟踪" if name in tracked else "待加入", category)] += 1
    for (status, group), count in sorted(issues.items()):
        print(f"请复核 {status} · {group} · {count} 项")
    if issues or missing:
        return 1
    print("候选路径检查通过。请另行核对内容、历史记录与素材授权。")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(str(exc) if isinstance(exc, ValueError) and not isinstance(exc, UnicodeError)
              else "文件清单读取失败，请检查 .gitignore、Git 索引与目录权限。", file=sys.stderr)
        sys.exit(2)
