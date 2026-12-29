"""Tests for moving an isolated portable directory and restoring the previous one."""
from pathlib import Path
from unittest.mock import Mock
import json
import random
import sys
import tempfile
import unittest
import zipfile


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from update_worker import apply_delta, build_delta, read_delta, install, unpack


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        self.root = base / "KotoBun"
        self.stage = base / ".kotobun-update-Test01"
        self.profile = base / "profile"
        self.profile.mkdir()
        (self.profile / "learning.db").write_bytes(b'my data')
        for folder, version in ((self.root, "0.2.1"), (self.stage / "KotoBun", "0.3.0")):
            app = folder / "resources/app"
            for f in ["main/index.js", "preload/index.cjs", "renderer/index.html"]:
                file = app / "out" / f
                file.parent.mkdir(parents=True)
                file.touch()
            (app / "package.json").write_text(json.dumps(dict(name="kotobun", version=version)))
            (folder / "KotoBun.exe").write_text(version)
            (folder / "versions.json").touch()
        self.starts = []

    def start(self, folder, upgraded):
        self.starts.append((folder / "KotoBun.exe").read_text())
        return self

    def poll(self):
        return 1

    def attempt(self, exit=True, ready=True):
        return install(self.root, self.stage, '0.2.1', '0.3.0', lambda: exit, self.start, lambda _: ready)

    def test_good(self):
        self.assertEqual(self.attempt(), "updated")
        self.assertEqual(self.starts, ["0.3.0"])
        self.assertEqual((self.stage / "previous/KotoBun.exe").read_text(), "0.2.1")
        self.assertEqual((self.profile / "learning.db").read_bytes(), b'my data')

    def test_bad_boot(self):
        self.assertEqual(self.attempt(ready=False), "reverted")
        self.assertEqual(self.starts, ["0.3.0", "0.2.1"])
        self.assertEqual((self.root / "KotoBun.exe").read_text(), "0.2.1")

    def test_no_exit(self):
        self.assertEqual(self.attempt(exit=False), "cancelled")
        self.assertEqual(self.starts, [])
        self.assertEqual((self.root / "KotoBun.exe").read_text(), "0.2.1")

    def test_reject_unsafe_archive(self):
        for name in ['KotoBun/../outside', 'C:/apps/1', 'KotoBun/x\\z', 'KotoBun/file:extra']:
            package = self.stage / 'untrusted.zip'
            with zipfile.ZipFile(package, 'w') as z:
                # ZipInfo normalizes backslashes at creation on Windows.
                z.writestr(name.replace("\\", "_"), "abc")
            if "\\" in name:
                package.write_bytes(package.read_bytes().replace(b"KotoBun/x_z", name.encode()))
            with self.subTest(member=name), self.assertRaises(ValueError):
                unpack(package, self.stage)
        self.assertFalse((self.stage / "outside").exists())


class DeltaTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.old_zip = self.base / "old.zip"
        self.new_zip = self.base / "new.zip"
        self.delta = self.base / "delta.zip"
        self.root = self.base / "installed"
        self.root.mkdir()
        self.stage = self.base / ".kotobun-update-TEST01"
        self.stage.mkdir()
        self.old = "0.2.9"
        self.new = "0.2.10"
        key = "test public key"
        required = {
            "KotoBun.exe": b"exe",
            "versions.json": b"{}",
            "resources/app/out/main/index.js": b"main",
            "resources/app/out/preload/index.cjs": b"preload",
            "resources/app/out/renderer/index.html": b"page",
        }
        self.before = {
            **required,
            "resources/app/package.json": b'{"name":"kotobun","version":"0.2.9"}',
            "resources/app/update-config.json": json.dumps({"publicKey": key}).encode(),
            "renamed-asset.js": b"same original bytes",
            "changed.js": b"old bytes",
            "removed.js": b"only old",
        }
        self.after = {
            **required,
            "resources/app/package.json": b'{"name":"kotobun","version":"0.2.10"}',
            "resources/app/update-config.json": json.dumps({"publicKey": key}).encode(),
            "new-asset.js": b"same original bytes",
            "changed.js": b"new bytes",
            "new/nested/module.js": b"added nested",
        }
        self.write_archives()
        for name, data in self.before.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

    def write_archives(self):
        for archive, files in ((self.old_zip, self.before), (self.new_zip, self.after)):
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
                for name, data in files.items():
                    z.writestr("KotoBun/" + name, data)

    @staticmethod
    def contents(path):
        return {p.relative_to(path).as_posix(): p.read_bytes() for p in path.rglob("*") if p.is_file()}

    def test_build_and_apply_is_exact_and_does_not_modify_previous(self):
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        with zipfile.ZipFile(self.delta) as z:
            rows, _ = read_delta(z, self.old, self.new)
        renamed = next(row for row in rows if row["path"] == "new-asset.js")
        self.assertEqual(renamed["source"], "renamed-asset.js")
        apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        target = self.stage / "KotoBun"
        self.assertEqual(self.contents(target), self.after)
        self.assertEqual(self.contents(self.root), self.before)
        self.assertFalse((self.root / "KotoBun.exe").samefile(target / "KotoBun.exe"))

    def test_build_rejects_wrong_versions_and_channel_key(self):
        changed = self.base / "wrong-key.zip"
        with zipfile.ZipFile(self.new_zip) as src, zipfile.ZipFile(changed, "w") as dst:
            for item in src.infolist():
                data = src.read(item.filename)
                if item.filename.endswith("update-config.json"):
                    data = b'{"publicKey":"another"}'
                dst.writestr(item.filename, data)
        for before, after, old, new in [
            (self.old_zip, self.new_zip, "0.2.8", "0.2.10"),
            (self.old_zip, self.new_zip, "0.2.9", "0.2.9"),
            (self.old_zip, changed, "0.2.9", "0.2.10"),
            (changed, self.new_zip, "0.2.9", "0.2.10"),
        ]:
            with self.subTest(old=old, new=new), self.assertRaises(ValueError):
                build_delta(before, after, self.delta, old, new)

    def damaged(self, name, mutate=None, omit=None):
        out = self.base / (name + ".zip")
        with zipfile.ZipFile(self.delta) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
            manifest = json.loads(src.read("delta.json"))
            if mutate:
                mutate(manifest)
            for item in src.namelist():
                if item != omit:
                    dst.writestr(item, json.dumps(manifest) if item == "delta.json" else src.read(item))
        return out

    def test_invalid_baseline_destination_hash_missing_and_path_are_rejected(self):
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        cases = [
            ("wrong-baseline", lambda m: m.update({"from": "0.2.8"}), None),
            ("wrong-target", lambda m: m.update({"version": "0.3.0"}), None),
            ("unsafe-target", lambda m: m["files"][0].update({"path": "../../outside"}), None),
            ("bad-hash", lambda m: m["files"][0].update({"sha256": "f" * 64}), None),
            ("missing-payload", None, "KotoBun/new/nested/module.js"),
        ]
        for name, mutate, omit in cases:
            stage = self.base / ("stage-" + name)
            stage.mkdir()
            bad = self.damaged(name, mutate, omit)
            with self.subTest(name=name), self.assertRaises(ValueError):
                apply_delta(bad, self.root, stage, self.old, self.new)
        (self.root / "KotoBun.exe").unlink()
        with self.assertRaises((ValueError, FileNotFoundError)):
            apply_delta(self.delta, self.root, self.stage, self.old, self.new)

    def test_metadata_only_delta_reuses_all_bytes(self):
        # Even if the exact target package metadata already existed under a
        # different name, a manifest-only update must remain installable.
        self.before["future-package.json"] = self.after["resources/app/package.json"]
        (self.root / "future-package.json").write_bytes(self.before["future-package.json"])
        self.after = {**self.before, "resources/app/package.json": self.before["future-package.json"]}
        self.write_archives()
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        with zipfile.ZipFile(self.delta) as z:
            self.assertEqual(z.namelist(), ["delta.json"])
        apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        self.assertEqual(self.contents(self.stage / "KotoBun"), self.after)

    def test_reuses_small_renamed_renderer_bundles_after_an_insertion(self):
        for suffix, separator in [('js', b';'), ('css', b'}')]:
            old, new = 'App-before.' + suffix, 'App-after.' + suffix
            data = b''.join((str(i).encode() + b'x' * 42 + separator) for i in range(5800))
            self.before[old] = data
            self.after[new] = data[:4000] + b'inserted' + data[4000:]
            (self.root / old).write_bytes(data)
        self.write_archives()
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        with zipfile.ZipFile(self.delta) as z:
            for name in ['App-after.js', 'App-after.css']:
                self.assertLess(z.getinfo('KotoBun/' + name).file_size, 36000)
        apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        self.assertEqual(self.contents(self.stage / 'KotoBun'), self.after)

    def build_blocks(self):
        # Pseudorandom enough that a full retransmission cannot shrink by compression.
        data = random.Random(7).randbytes(3 * 1024 * 1024)
        new = data[:10000] + b"inserted" + data[10000:-500] + b"changed"
        self.before["old-resource.bin"] = data
        self.after["new-resource.bin"] = new
        (self.root / "old-resource.bin").write_bytes(data)
        self.write_archives()
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)

    def test_reuses_renamed_blocks_after_insertion_and_rollback(self):
        self.build_blocks()
        with zipfile.ZipFile(self.delta) as z:
            rows, _ = read_delta(z, self.old, self.new)
            row = next(row for row in rows if row["path"] == "new-resource.bin")
            self.assertEqual(row["source"], "old-resource.bin")
            self.assertLess(z.getinfo("KotoBun/new-resource.bin").file_size, row["size"] // 3)
        apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        rebuilt = self.stage / "KotoBun/new-resource.bin"
        self.assertEqual(rebuilt.read_bytes(), self.after["new-resource.bin"])
        boots = []

        def start(folder, upgraded):
            boots.append(upgraded)
            return Mock(**{"poll.return_value": 1})

        result = install(self.root, self.stage, self.old, self.new, lambda: True, start, lambda _: False)
        self.assertEqual(result, "reverted")
        self.assertEqual(boots, [True, False])
        self.assertEqual((self.root / "old-resource.bin").read_bytes(), self.before["old-resource.bin"])
        self.assertFalse((self.root / "new-resource.bin").exists())

    def test_rejects_out_of_bounds_blocks_bad_literals_and_corrupt_local_file(self):
        self.build_blocks()
        for i, bad in enumerate([
            {"spans": [[-2, 1]]},
            {"spans": [[0, -1]]},
            {"spans": [[False, 2]]},
            {"spans": [[0, 4 * 1024 * 1024]]},
            {"spans": [[0, len(self.after["new-resource.bin"])]]},
            {"source": "../outside.bin"},
            {"sourceSize": False},
        ]):
            def edit(manifest):
                next(item for item in manifest["files"] if "spans" in item).update(bad)
            package = self.damaged("bad-block-" + str(i), edit)
            with self.subTest(case=bad), zipfile.ZipFile(package) as z, self.assertRaises(ValueError):
                read_delta(z, self.old, self.new)
        source = self.root / "old-resource.bin"
        source.write_bytes(b"x" * source.stat().st_size)
        with self.assertRaisesRegex(ValueError, "Delta file mismatch"):
            apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        self.assertEqual(source.read_bytes(), b"x" * len(self.before["old-resource.bin"]))

    def test_omitted_files_and_untracked_local_additions_stay_in_previous(self):
        (self.root / "untracked.txt").write_bytes(b"local")
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        apply_delta(self.delta, self.root, self.stage, self.old, self.new)
        result = install(self.root, self.stage, self.old, self.new, lambda: True,
                         lambda *_: None, lambda _: True)
        self.assertEqual(result, "updated")
        for name in ["untracked.txt", "removed.js"]:
            self.assertFalse((self.root / name).exists())
            self.assertTrue((self.stage / "previous" / name).is_file())

    def test_rejects_unexpected_archive_members(self):
        build_delta(self.old_zip, self.new_zip, self.delta, self.old, self.new)
        with zipfile.ZipFile(self.delta, "a") as z:
            z.writestr("KotoBun/../../outside", b"no")
        with self.assertRaises(ValueError):
            apply_delta(self.delta, self.root, self.stage, self.old, self.new)


if __name__ == '__main__':
    unittest.main()
