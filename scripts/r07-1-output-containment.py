#!/usr/bin/env python3
"""R07.1-A regressions for canonical backup output ownership."""

from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).with_name("backup_inventory.py")
SPEC = importlib.util.spec_from_file_location("backup_inventory", MODULE_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("cannot load backup inventory helper")
inventory = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = inventory
SPEC.loader.exec_module(inventory)


class OutputContainmentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = Path(tempfile.mkdtemp(prefix="zeroos-r07-1a-"))
        self.data = self.temporary / "data"
        self.source = self.temporary / "source"
        self.external = self.temporary / "external"
        self.data.mkdir()
        self.source.mkdir()
        self.external.mkdir()

    def tearDown(self) -> None:
        shutil.rmtree(self.temporary, ignore_errors=True)

    def rejected(self, callback, fragment: str = "") -> None:
        with self.assertRaises((inventory.InventoryError, OSError)) as captured:
            callback()
        if fragment:
            self.assertIn(fragment, str(captured.exception))

    def make_data(self, root: Path) -> None:
        for directory in inventory.REQUIRED_DIRECTORIES:
            (root / directory).mkdir(parents=True, exist_ok=True)
        (root / ".zeroos-root").write_text("zeroOS\n", encoding="utf-8")
        (root / ".zeroos-root.json").write_text('{"root":"ZeroOS"}\n', encoding="utf-8")
        (root / "conversations/admin.json").write_text('{"id":"admin","messages":[]}\n', encoding="utf-8")
        (root / "memory/memories.json").write_text('{"memories":[]}\n', encoding="utf-8")
        (root / "conversations/sentinel.txt").write_text("payload\n", encoding="utf-8")

    def shell_checkout(self) -> Path:
        checkout = self.temporary / "synthetic-checkout"
        scripts = checkout / "scripts"
        scripts.mkdir(parents=True)
        for name in ("backup-zeroos-data.sh", "backup-python.sh", "backup_inventory.py"):
            shutil.copy2(Path(__file__).with_name(name), scripts / name)
        return checkout

    def run_backup(self, checkout: Path, data: Path, output: Path, coherent: bool = True) -> subprocess.CompletedProcess[str]:
        home = self.temporary / "home"
        home.mkdir(exist_ok=True)
        environment = dict(os.environ)
        environment.update(
            {
                "HOME": str(home),
                "ZEROOS_DATA_ROOT": str(data),
                "XDG_CONFIG_HOME": str(home / "config"),
                "XDG_DATA_HOME": str(home / "data"),
                "XDG_CACHE_HOME": str(home / "cache"),
                "PYTHONPYCACHEPREFIX": str(home / "pycache"),
                "TMPDIR": str(self.temporary / "tmp"),
            }
        )
        if coherent:
            staging = Path(tempfile.mkdtemp(prefix="zeroos-backup-capture-", dir=self.temporary))
            captured = staging / "ZeroOS"
            shutil.copytree(data, captured, symlinks=True)
            environment.update(
                {
                    "ZEROOS_DATA_ROOT": str(captured),
                    "ZEROOS_BACKUP_ORIGINAL_ROOT": str(data),
                    "ZEROOS_BACKUP_STAGING_ROOT": str(staging),
                    "ZEROOS_BACKUP_CAPTURED_AT": "2026-09-13T12:34:56.000Z",
                }
            )
        (self.temporary / "tmp").mkdir(exist_ok=True)
        return subprocess.run(
            [str(checkout / "scripts/backup-zeroos-data.sh"), "--output", str(output)],
            cwd=checkout,
            env=environment,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

    def test_direct_protected_outputs_are_rejected_before_creation(self) -> None:
        for label, output in (
            ("data-equal", self.data),
            ("data-child", self.data / "new/backup"),
            ("source-equal", self.source),
            ("source-child", self.source / "new/backup"),
        ):
            with self.subTest(label=label):
                self.rejected(lambda: inventory.prepare_output(output, self.data, self.source))
        self.assertFalse((self.data / "new").exists())
        self.assertFalse((self.source / "new").exists())

    def test_symlink_ancestors_into_protected_roots_are_rejected(self) -> None:
        for label, target in (("data", self.data), ("source", self.source)):
            with self.subTest(label=label):
                alias = self.temporary / f"{label}-alias"
                alias.symlink_to(target, target_is_directory=True)
                self.rejected(lambda: inventory.prepare_output(alias / "backup", self.data, self.source), "protected")
                self.assertFalse((target / "backup").exists())

    def test_dotdot_paths_are_normalized_before_containment(self) -> None:
        path = self.external / ".." / "data" / "dotdot-backup"
        self.rejected(lambda: inventory.prepare_output(path, self.data, self.source), "protected data root")
        self.assertFalse((self.data / "dotdot-backup").exists())

    def test_case_variant_existing_ancestor_uses_filesystem_identity(self) -> None:
        variant = self.source.with_name(self.source.name.upper())
        if not variant.exists() or not os.path.samefile(variant, self.source):
            self.skipTest("fixture filesystem is case-sensitive")
        self.rejected(lambda: inventory.prepare_output(variant / "case-backup", self.data, self.source), "protected source checkout")
        self.assertFalse((self.source / "case-backup").exists())

    def test_existing_and_dangling_final_destinations_are_rejected_unchanged(self) -> None:
        existing_directory = self.external / "directory"
        existing_file = self.external / "file"
        existing_link = self.external / "link"
        dangling = self.external / "dangling"
        existing_directory.mkdir()
        existing_file.write_text("keep\n", encoding="utf-8")
        existing_link.symlink_to(existing_file)
        dangling.symlink_to(self.external / "missing-target")
        for path in (existing_directory, existing_file, existing_link, dangling):
            with self.subTest(path=path.name):
                self.rejected(lambda: inventory.prepare_output(path, self.data, self.source), "already exists")
        self.assertEqual(existing_file.read_text(encoding="utf-8"), "keep\n")
        self.assertTrue(existing_link.is_symlink())
        self.assertTrue(dangling.is_symlink())
        self.assertFalse((self.external / "missing-target").exists())

    def test_dangling_intermediate_symlink_is_rejected(self) -> None:
        dangling = self.external / "dangling-parent"
        dangling.symlink_to(self.external / "missing-parent")
        self.rejected(lambda: inventory.prepare_output(dangling / "backup", self.data, self.source), "dangling symlink ancestor")
        self.assertFalse((self.external / "missing-parent").exists())

    def test_ordinary_external_symlink_parent_resolves_and_cleans_canonical_output(self) -> None:
        alias = self.temporary / "external-alias"
        alias.symlink_to(self.external, target_is_directory=True)
        neighbor = self.external / "neighbor.txt"
        neighbor.write_text("keep\n", encoding="utf-8")
        receipt = inventory.prepare_output(alias / "nested/backup", self.data, self.source)
        self.assertEqual(receipt.path, self.external / "nested/backup")
        inventory.assert_output(receipt)
        inventory.cleanup_output(receipt)
        self.assertFalse(receipt.path.exists())
        self.assertTrue(alias.is_symlink())
        self.assertEqual(neighbor.read_text(encoding="utf-8"), "keep\n")

    def test_changed_output_identity_blocks_writes_and_cleanup_of_replacement(self) -> None:
        output = self.external / "backup"
        receipt = inventory.prepare_output(output, self.data, self.source)
        moved = self.external / "moved-owned-output"
        output.rename(moved)
        (output / "ZeroOS").mkdir(parents=True)
        replacement = output / "replacement.txt"
        replacement.write_text("do not remove\n", encoding="utf-8")
        self.rejected(lambda: inventory.assert_output(receipt))
        self.rejected(lambda: inventory.cleanup_output(receipt))
        self.assertEqual(replacement.read_text(encoding="utf-8"), "do not remove\n")
        self.assertTrue((moved / "ZeroOS").is_dir())

    def test_changed_payload_identity_blocks_cleanup_without_following_replacement(self) -> None:
        output = self.external / "backup"
        receipt = inventory.prepare_output(output, self.data, self.source)
        owned_payload = output / "owned-payload"
        (output / "ZeroOS").rename(owned_payload)
        outside = self.external / "outside"
        outside.mkdir()
        sentinel = outside / "sentinel.txt"
        sentinel.write_text("keep\n", encoding="utf-8")
        (output / "ZeroOS").symlink_to(outside, target_is_directory=True)
        self.rejected(lambda: inventory.assert_output(receipt))
        self.rejected(lambda: inventory.cleanup_output(receipt))
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "keep\n")
        self.assertTrue(owned_payload.is_dir())

    def test_production_shell_uses_its_actual_checkout_root(self) -> None:
        checkout = self.shell_checkout()
        data = self.temporary / "shell-data"
        self.make_data(data)
        alias = self.temporary / "checkout-alias"
        alias.symlink_to(checkout, target_is_directory=True)
        result = self.run_backup(checkout, data, alias / "backup")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("protected source checkout", result.stderr)
        self.assertFalse((checkout / "backup").exists())

    def test_production_shell_rejects_an_uncoordinated_live_copy(self) -> None:
        checkout = self.shell_checkout()
        data = self.temporary / "shell-data"
        self.make_data(data)
        output = self.external / "direct-backup"
        result = self.run_backup(checkout, data, output, coherent=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("coordinated staging identity", result.stderr)
        self.assertFalse(output.exists())

    def test_production_shell_reports_canonical_external_output(self) -> None:
        checkout = self.shell_checkout()
        data = self.temporary / "shell-data"
        self.make_data(data)
        alias = self.temporary / "external-alias"
        alias.symlink_to(self.external, target_is_directory=True)
        result = self.run_backup(checkout, data, alias / "backup")
        self.assertEqual(result.returncode, 0, result.stderr)
        canonical = self.external / "backup"
        self.assertIn(f"Path: {canonical}\n", result.stdout)
        self.assertTrue((canonical / "MANIFEST.sha256").is_file())
        self.assertFalse((alias / "backup").is_symlink())

    def test_production_failure_cleans_only_unchanged_owned_output(self) -> None:
        checkout = self.shell_checkout()
        data = self.temporary / "shell-data"
        self.make_data(data)
        outside = self.temporary / "outside-file"
        outside.write_text("never follow\n", encoding="utf-8")
        (data / "assets/unsupported-link").symlink_to(outside)
        output = self.external / "failed-backup"
        neighbor = self.external / "neighbor"
        neighbor.write_text("keep\n", encoding="utf-8")
        result = self.run_backup(checkout, data, output)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(output.exists())
        self.assertEqual(neighbor.read_text(encoding="utf-8"), "keep\n")
        self.assertEqual(outside.read_text(encoding="utf-8"), "never follow\n")


if __name__ == "__main__":
    unittest.main(verbosity=2)
