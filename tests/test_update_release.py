"""Exercise the release CLI with isolated test keys and synthetic Windows packages."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import zipfile


PROJECT = Path(__file__).resolve().parents[1]


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.dist = self.root / "dist"
        self.history = self.dist / "releases"
        for folder in ("scripts", "build", "dist/releases"):
            (self.root / folder).mkdir(parents=True)
        for name in ("update-release.mjs", "update_worker.py"):
            shutil.copyfile(PROJECT / "scripts" / name, self.root / "scripts" / name)
        self.cli("init")

    def cli(self, command="sign", origins=None, fails=False):
        env = {k: v for k, v in os.environ.items() if not k.startswith("KOTOBUN_")}
        if origins is not None:
            env["KOTOBUN_DELTA_FROM"] = origins
        result = subprocess.run(["node", "scripts/update-release.mjs", command],
                                cwd=self.root, env=env, capture_output=True, timeout=30)
        self.assertEqual(result.returncode != 0, fails, result.stderr.decode("utf8", "replace"))
        if command == "sign" and not fails:
            envelope = json.loads((self.dist / "latest.json").read_bytes())
            return json.loads(envelope["payload"])

    def package(self, version, archive=False):
        metadata = json.dumps({"name": "kotobun", "version": version})
        (self.root / "package.json").write_text(metadata, encoding="utf8")
        zip_path = self.dist / f"KotoBun-{version}-win-x64.zip"
        with zipfile.ZipFile(zip_path, "w") as z:
            z.writestr("KotoBun/KotoBun.exe", b"runtime" * 8192)
            z.writestr("KotoBun/versions.json", metadata)
            z.writestr("KotoBun/resources/app/package.json", metadata)
            z.writestr("KotoBun/resources/app/update-config.json", (self.root / "build/update-config.json").read_bytes())
            for name in ("main/index.js", "preload/index.cjs", "renderer/index.html"):
                z.writestr("KotoBun/resources/app/out/" + name, version)
        checksum = hashlib.sha256(zip_path.read_bytes()).hexdigest()
        Path(str(zip_path) + ".sha256").write_text(f"{checksum}  {zip_path.name}\n")
        if archive:
            self.assertNotIn("deltas", self.cli(origins="none"))
            folder = self.history / version
            folder.mkdir()
            for path in (zip_path, self.dist / "latest.json"):
                shutil.copyfile(path, folder / path.name)
            return folder / zip_path.name

    def test_automatic_bases_and_explicit_overrides(self):
        (self.history / "0.2.10").mkdir()
        (self.history / "scratch").mkdir()
        self.package("0.2.11")
        self.assertNotIn("deltas", self.cli())
        for version in ("0.2.11", "0.2.12", "0.3.0", "0.10.0"):
            self.package(version, archive=True)
        self.package("0.10.1")
        release = self.cli()
        self.assertEqual([item["from"] for item in release["deltas"]], ["0.10.0", "0.3.0", "0.2.12"])
        for item in release["deltas"]:
            self.assertEqual(item["file"], f"KotoBun-0.10.1-from-{item['from']}-win-x64.delta.zip")
            patch = self.dist / item["file"]
            self.assertEqual(hashlib.sha256(patch.read_bytes()).hexdigest(), item["sha256"])
            self.assertEqual(patch.stat().st_size, item["bytes"])
            self.assertLess(item["bytes"], release["bytes"])
            with zipfile.ZipFile(patch) as z:
                self.assertNotIn("KotoBun/KotoBun.exe", z.namelist())
                self.assertEqual(json.loads(z.read("delta.json"))["from"], item["from"])
        self.assertEqual([item["from"] for item in self.cli(origins="0.2.11")["deltas"]], ["0.2.11"])
        self.assertNotIn("deltas", self.cli(origins="none"))
        for invalid in ("0.2.10", "0.10.1", "0.10.2", "0.2.11,0.2.11", "0.2.11,0.2.12,0.3.0,0.10.0"):
            self.cli(origins=invalid, fails=True)

    def test_invalid_signed_base_or_corrupt_archives_do_not_publish_a_manifest(self):
        base = self.package("0.2.11", archive=True)
        self.package("0.2.12")
        (self.dist / "latest.json").unlink()
        manifest = base.parent / "latest.json"
        original = manifest.read_bytes()
        data = json.loads(original)
        data["signature"] = "invalid"
        manifest.write_text(json.dumps(data))
        self.cli(fails=True)
        manifest.write_bytes(original)
        base.write_bytes(bytes(base.stat().st_size))
        self.cli(fails=True)
        (self.dist / "KotoBun-0.2.12-win-x64.zip").write_bytes(b"corrupt")
        self.cli(origins="none", fails=True)
        self.assertFalse((self.dist / "latest.json").exists())


if __name__ == "__main__":
    unittest.main()
