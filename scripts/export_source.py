"""Export the exact, reviewed source set. Never copy a working directory recursively."""

import argparse
import base64
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from check_public_files import REQUIRED, ROOT, risk


MANIFEST = "scripts/public-files.txt"
MEDIA = {
    "src/assets/japan-cover.jpg": "a60fd02222b8be26f50b130f2bc0f33cf4898b2d0eec19a1bac0beaed4f1215c",
    "samples/sample-video.mp4": "261a7c7b457b9f26477b2375c8a288b17f28778e5fcd7f822aef39309a0040a8",
}
PUBLIC_TEXT = {".ts", ".vue", ".css", ".svg", ".json", ".jsonc", ".md", ".sql", ".txt",
               ".mjs", ".cjs", ".py", ".srt", ".html", ".yml"}
BINARY = {"build/icon.ico", "build/icon.png", *MEDIA}


def read_file(name):
    path = ROOT / name
    if path.resolve() != path or not path.is_file() or path.stat().st_nlink > 1:
        raise ValueError(f"Missing file or link in source list: {name}")
    return path.read_bytes()


def members():
    names = read_file(MANIFEST).decode("utf-8-sig").splitlines()
    required = {"LICENSE", "THIRD_PARTY.md", MANIFEST, "scripts/export_source.py", *REQUIRED, *MEDIA}
    if not required.issubset(names) or len(names) != len(set(name.casefold() for name in names)):
        raise ValueError("Invalid source list: missing required entry or duplicate")
    for name in names:
        path = PurePosixPath(name)
        if (not re.fullmatch(r"[a-zA-Z0-9_./-]+", name) or path.is_absolute()
                or path.as_posix() != name or ".." in path.parts or ".git" in path.parts
                or any(p.endswith(".") for p in path.parts) or risk(name)):
            raise ValueError(f"Excluded source path: {name}")
        if name not in BINARY | {"LICENSE", ".gitignore"} and path.suffix not in PUBLIC_TEXT:
            raise ValueError(f"Unexpected file type: {name}")
    return sorted(names)


def public_data(name):
    if name in MEDIA:
        # Maintainer builds use separate, reviewed demonstration assets.
        asset = ROOT / ".local/public-media" / Path(name).name
        data = read_file(asset.relative_to(ROOT).as_posix() if asset.exists() else name)
        if sha256(data).hexdigest() != MEDIA[name]:
            raise ValueError(f"Unreviewed demonstration asset: {name}")
        return data
    data = read_file(name)
    if name in BINARY:
        return data
    text = data.decode("utf-8-sig").replace("\r\n", "\n")
    if name == "build/feedback.json":
        return b'{"endpoint":""}\n'
    if name == "build/update-config.json":
        config = {"publicKey": json.loads(text)["publicKey"], "feed": ""}
        text = json.dumps(config, indent=2) + "\n"
    if name in {"updates/wrangler.jsonc", "feedback/wrangler.jsonc"}:
        # Keep deployment-specific identifiers and new bindings out of source exports.
        worker = json.loads(text)
        keys = ("name", "main", "compatibility_date")
        if name.startswith("updates/"):
            keys += ("workers_dev", "preview_urls")
            placeholders = {"RELEASE_REPO": "your-account/your-public-repo"}
        else:
            keys += ("ratelimits", "durable_objects", "migrations")
            placeholders = {"FEEDBACK_REPO": "your-account/your-private-feedback-repo"}
        config = {key: worker[key] for key in keys}
        config["vars"] = placeholders
        text = json.dumps(config, indent=2) + "\n"
    if name in {".gitignore", "scripts/check_public_files.py"}:
        text = re.sub(r"(?ms)^ *# begin-local-only\n.*?^ *# end-local-only\n", "", text)
    if name in {"docs/ARCHITECTURE.md", "docs/STATUS.md", "feedback/README.md"}:
        text = "".join(line for line in text.splitlines(keepends=True)
                       if "](archive/" not in line and "verify-production.cjs" not in line)
    if "\x00" in text:
        raise ValueError(f"Unexpected binary content: {name}")
    return text.encode("utf-8")


def snapshot(version):
    """Print only the sanitized public files to the caller, without changing the workspace."""
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", version):
        raise ValueError("Invalid release version")
    payload = {name: public_data(name) for name in members()}
    if f"docs/releases/{version}.txt" not in payload:
        raise ValueError("Missing reviewed release notes")
    for name in ("package.json", "package-lock.json"):
        meta = json.loads(payload[name])
        meta["version"] = version
        if name == "package-lock.json":
            meta["packages"][""]["version"] = version
        payload[name] = (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode("utf8")
    print(json.dumps({name: base64.b64encode(data).decode("ascii") for name, data in payload.items()}))


def export(check=False):
    names = members()
    payload = {name: public_data(name) for name in names}
    version = json.loads(payload["package.json"])["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?", version):
        raise ValueError("Invalid version")
    if check:
        print(f"Verified {len(names)} source paths and public assets.")
        return
    out = ROOT / "dist/source"
    if out.resolve() != out:
        raise ValueError("Export directory cannot be a link")
    out.mkdir(parents=True, exist_ok=True)
    base = "KotoBun-" + version + "-source"
    with TemporaryDirectory(dir=out) as stage:
        archive = Path(stage) / (base + ".zip")
        with ZipFile(archive, "w") as bundle:
            for name in names:
                entry = ZipInfo("KotoBun/" + name)
                entry.external_attr = 0o100644 << 16
                bundle.writestr(entry, payload[name], compress_type=ZIP_DEFLATED)
        with ZipFile(archive) as bundle:
            if bundle.namelist() != ["KotoBun/" + name for name in names]:
                raise ValueError("Archive list does not match the reviewed source list")
            for name in names:
                if bundle.read("KotoBun/" + name) != payload[name]:
                    raise ValueError(f"Archive verification failed: {name}")
        digest = sha256(archive.read_bytes()).hexdigest()
        listing = Path(stage) / (base + ".files.txt")
        listing.write_text("\n".join(names) + "\n", encoding="utf-8")
        checksum = Path(stage) / (archive.name + ".sha256")
        checksum.write_text(f"{digest}  {archive.name}\n", encoding="ascii")
        for artifact in (listing, checksum, archive):
            artifact.replace(out / artifact.name)
        print(f"Verified {len(names)} files in {out / archive.name}\nSHA-256 {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the list and sources without writing")
    parser.add_argument("--snapshot", metavar="VERSION", help="emit versioned public sources as JSON")
    args = parser.parse_args()
    if args.snapshot is not None:
        snapshot(args.snapshot)
    else:
        export(args.check)
