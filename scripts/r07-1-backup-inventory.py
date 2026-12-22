#!/usr/bin/env python3
"""Dependency-free R07.1 regression coverage for exact backup inventory."""

from __future__ import annotations

import importlib.util
import os
import shutil
import socket
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path


MODULE_PATH = Path(__file__).with_name("backup_inventory.py")
SPEC = importlib.util.spec_from_file_location("backup_inventory", MODULE_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("cannot load backup inventory helper")
inventory = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = inventory
SPEC.loader.exec_module(inventory)


class ExactInventoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = Path(tempfile.mkdtemp(prefix="zeroos-r07-1-"))

    def tearDown(self) -> None:
        shutil.rmtree(self.temporary, ignore_errors=True)

    def make_backup(self, name: str = "backup", runtime: bool = False) -> Path:
        backup = self.temporary / name
        data = backup / "ZeroOS"
        for directory in inventory.REQUIRED_DIRECTORIES:
            (data / directory).mkdir(parents=True, exist_ok=True)
        (data / ".zeroos-root").write_text("zeroOS\n", encoding="utf-8")
        (data / ".zeroos-root.json").write_text('{"product":"zeroOS","layoutVersion":1,"createdAt":"2026-09-13T00:00:00Z"}\n', encoding="utf-8")
        (data / "conversations/admin.json").write_text('{"id":"admin","messages":[]}\n', encoding="utf-8")
        (data / "memory/memories.json").write_text('{"memories":[]}\n', encoding="utf-8")
        (data / "conversations/nested").mkdir()
        (data / "conversations/nested/sentinel.txt").write_text("verified payload\n", encoding="utf-8")
        (data / "assets/empty").mkdir()
        if runtime:
            (backup / ".zeroos").mkdir()
            (backup / ".zeroos/runtime.json").write_text('{"setting":true}\n', encoding="utf-8")
        (backup / "BACKUP-INFO.txt").write_text(
            "zeroOS data backup\n"
            "backupSchemaVersion=2\n"
            "scope=ZeroOS\n"
            "createdAt=2026-09-13T00:00:00Z\n"
            "dataRoot=/synthetic/ZeroOS\n"
            f"includedRuntime={1 if runtime else 0}\n"
            "runtimeExcludedByDefault=1\n"
            "modelsExcluded=1\n"
            "sourceCheckoutExcluded=1\n"
            "lifecycleMarkerExcluded=1\n"
            "excludedPaths=runtime/, .zeroos/last-session.json, models/, node_modules/\n",
            encoding="utf-8",
        )
        inventory.create_manifest(backup)
        return backup

    def make_configuration_backup(self, name="configuration"):
        backup=self.make_backup(name)
        (backup/"MANIFEST.sha256").unlink()
        info=backup/"BACKUP-INFO.txt"
        info.write_text(info.read_text().replace("backupSchemaVersion=2", "backupSchemaVersion=4")+"captureMode=coherent-staging\nincludedConfiguration=1\ncontentLayoutVersion=1\n")
        (backup/".zeroos").mkdir()
        (backup/".zeroos/config.json").write_text('{"dataRoot":"/synthetic/ZeroOS","layoutVersion":1}\n')
        inventory.create_manifest(backup)
        return backup

    def test_configuration_only_exact_roundtrip(self):
        backup=self.make_configuration_backup()
        verified,_=inventory.verify_backup(backup)
        self.assertFalse(verified.include_runtime)
        target=self.temporary/'config-restore'
        inventory.restore_backup(backup,target)
        self.assertEqual((target/'.zeroos/config.json').read_bytes(),(backup/'.zeroos/config.json').read_bytes())
        self.assertEqual(list((target/'.zeroos').iterdir()),[target/'.zeroos/config.json'])
        self.assertFalse((target/'ZeroOS/runtime').exists())

    def test_configuration_backup_carries_optional_runtime_settings(self):
        # 69191: runtime-preferences.json is allowed next to config.json (configuration Backup only), within 4096 bytes.
        backup=self.make_configuration_backup('runtime-settings')
        (backup/'MANIFEST.sha256').unlink()
        body=b'{"ram":{"adaptive":false,"thresholdShares":{"emergencyReserveGb":0}},"parallelReplies":"serial"}'
        (backup/'.zeroos/runtime-preferences.json').write_bytes(body)
        inventory.create_manifest(backup)
        inventory.verify_backup(backup)
        target=self.temporary/'runtime-settings-restore'
        inventory.restore_backup(backup,target)
        self.assertEqual((target/'.zeroos/runtime-preferences.json').read_bytes(),body)
        self.assertEqual(sorted(p.name for p in (target/'.zeroos').iterdir()),['config.json','runtime-preferences.json'])
        oversize=self.make_configuration_backup('runtime-settings-oversize')
        (oversize/'MANIFEST.sha256').unlink()
        (oversize/'.zeroos/runtime-preferences.json').write_text(' '*4097)
        with self.assertRaisesRegex(inventory.InventoryError,'size limit'):inventory.create_manifest(oversize)

    def test_configuration_only_closed_metadata_and_payload(self):
        for kind in ['flag','runtime','layout','extra','missing','link','runtime-tree','oversize']:
            backup=self.make_configuration_backup(kind);info=backup/'BACKUP-INFO.txt';config=backup/'.zeroos/config.json'
            if kind=='flag':info.write_text(info.read_text().replace('includedConfiguration=1','includedConfiguration=0'))
            if kind=='runtime':info.write_text(info.read_text().replace('includedRuntime=0','includedRuntime=1'))
            if kind=='layout':info.write_text(info.read_text().replace('contentLayoutVersion=1','contentLayoutVersion=2'))
            if kind=='extra':(backup/'.zeroos/credentials.json').write_text('{}')
            if kind=='missing':config.unlink()
            if kind=='link':config.unlink();config.symlink_to(backup/'ZeroOS/memory/memories.json')
            if kind=='runtime-tree':(backup/'ZeroOS/runtime').mkdir()
            if kind=='oversize':
                config.write_text(' '*8193)
                (backup/'MANIFEST.sha256').unlink()
                with self.assertRaisesRegex(inventory.InventoryError,'size limit'):inventory.create_manifest(backup)
                continue
            with self.subTest(kind=kind):self.assert_rejected(lambda:inventory.verify_backup(backup))

    def assert_rejected(self, callback, fragment: str = "") -> None:
        with self.assertRaises(inventory.InventoryError) as captured:
            callback()
        if fragment:
            self.assertIn(fragment, str(captured.exception))

    def test_exact_nested_and_optional_runtime_round_trip(self) -> None:
        for runtime in (False, True):
            with self.subTest(runtime=runtime):
                backup = self.make_backup(f"backup-{runtime}", runtime)
                verified, validated = inventory.verify_backup(backup)
                self.assertEqual(validated, 4 if runtime else 3)
                self.assertEqual(set(verified.manifest), set(verified.payload_files))
                destination = self.temporary / f"restore-{runtime}"
                restored_json, restored_runtime = inventory.restore_backup(backup, destination)
                self.assertEqual(restored_json, validated)
                self.assertEqual(restored_runtime, runtime)
                self.assertEqual(
                    (destination / "ZeroOS/conversations/nested/sentinel.txt").read_text(encoding="utf-8"),
                    "verified payload\n",
                )
                self.assertTrue((destination / "ZeroOS/assets/empty").is_dir())

    def test_unlisted_extra_file_is_rejected_and_not_restored(self) -> None:
        backup = self.make_backup()
        (backup / "ZeroOS/conversations/unlisted.txt").write_text("bypass\n", encoding="utf-8")
        self.assert_rejected(lambda: inventory.verify_backup(backup), "not an exact")
        destination = self.temporary / "restore"
        self.assert_rejected(lambda: inventory.restore_backup(backup, destination))
        self.assertFalse(destination.exists())

    def test_missing_listed_file_and_digest_mismatch_are_rejected(self) -> None:
        missing = self.make_backup("missing")
        (missing / "ZeroOS/conversations/nested/sentinel.txt").unlink()
        self.assert_rejected(lambda: inventory.verify_backup(missing), "not an exact")

        mismatch = self.make_backup("mismatch")
        (mismatch / "ZeroOS/conversations/nested/sentinel.txt").write_text("changed\n", encoding="utf-8")
        self.assert_rejected(lambda: inventory.verify_backup(mismatch), "digest mismatch")

    def test_manifest_duplicate_traversal_noncanonical_and_collision_are_rejected(self) -> None:
        mutations = {
            "duplicate": lambda line: line + line,
            "traversal": lambda line: line[:66] + "ZeroOS/../escape\n",
            "absolute": lambda line: line[:66] + "/ZeroOS/escape\n",
            "double-slash": lambda line: line[:66] + "ZeroOS//escape\n",
            "old-star": lambda line: line[:66] + "*ZeroOS/escape\n",
            "invalid-hash": lambda line: "g" * 64 + line[64:],
            "invalid-record": lambda line: line[:64] + " " + line[66:],
            "crlf": lambda line: line.rstrip("\n") + "\r\n",
            "case-collision": lambda line: line[:66] + "ZeroOS/conversations/Admin.json\n" + line[:66] + "ZeroOS/conversations/admin.json\n",
            "unicode-normalization": lambda line: line[:66] + "ZeroOS/conversations/cafe\u0301.json\n",
        }
        for name, mutate in mutations.items():
            with self.subTest(name=name):
                backup = self.make_backup(name)
                manifest = backup / "MANIFEST.sha256"
                first = manifest.read_text(encoding="utf-8").splitlines(keepends=True)[0]
                manifest.write_bytes(mutate(first).encode("utf-8"))
                self.assert_rejected(lambda: inventory.verify_backup(backup))

    def test_symlinked_directories_inside_and_outside_are_rejected(self) -> None:
        outside = self.temporary / "outside-directory"
        outside.mkdir()
        for name, target in (
            ("contained-directory-link", "../conversations"),
            ("escaping-directory-link", outside),
        ):
            with self.subTest(name=name):
                backup = self.make_backup(name)
                (backup / f"ZeroOS/assets/{name}").symlink_to(target, target_is_directory=True)
                self.assert_rejected(lambda: inventory.verify_backup(backup), "symbolic links")

    def test_symlink_hardlink_fifo_and_socket_are_rejected(self) -> None:
        for name in ("contained-symlink", "escaping-symlink", "hardlink", "fifo", "socket"):
            with self.subTest(name=name):
                backup = self.make_backup(name)
                path = backup / f"ZeroOS/assets/{name}"
                if name == "contained-symlink":
                    path.symlink_to(backup / "ZeroOS/conversations/admin.json")
                elif name == "escaping-symlink":
                    path.symlink_to(self.temporary / "outside")
                elif name == "hardlink":
                    os.link(backup / "ZeroOS/conversations/admin.json", path)
                elif name == "fifo":
                    os.mkfifo(path)
                else:
                    item = socket.socket(socket.AF_UNIX)
                    try:
                        item.bind(str(path))
                    finally:
                        item.close()
                self.assert_rejected(lambda: inventory.verify_backup(backup))

    def test_extra_control_file_and_linked_control_are_rejected(self) -> None:
        extra = self.make_backup("extra-control")
        (extra / "UNDECLARED.txt").write_text("control\n", encoding="utf-8")
        self.assert_rejected(lambda: inventory.verify_backup(extra), "top-level")

        linked = self.make_backup("linked-control")
        manifest = linked / "MANIFEST.sha256"
        manifest.unlink()
        manifest.symlink_to(linked / "BACKUP-INFO.txt")
        self.assert_rejected(lambda: inventory.verify_backup(linked), "symbolic links")

    def test_forbidden_dependencies_models_and_default_runtime_are_rejected(self) -> None:
        cases = (
            "ZeroOS/models/file.txt",
            "ZeroOS/projects/node_modules/file.txt",
            "ZeroOS/runtime/worker.py",
            "ZeroOS/assets/weights.safetensors",
        )
        for index, relative in enumerate(cases):
            with self.subTest(relative=relative):
                backup = self.make_backup(f"forbidden-{index}")
                path = backup / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("forbidden\n", encoding="utf-8")
                self.assert_rejected(lambda: inventory.verify_backup(backup))

    def test_old_schema_and_control_tampering_are_unsupported(self) -> None:
        backup = self.make_backup()
        info = backup / "BACKUP-INFO.txt"
        info.write_text(info.read_text(encoding="utf-8").replace("backupSchemaVersion=2", "backupSchemaVersion=1"), encoding="utf-8")
        self.assert_rejected(lambda: inventory.verify_backup(backup), "unsupported backup schema")

    def test_lifecycle_clean_marker_is_never_accepted(self) -> None:
        backup = self.make_backup(runtime=True)
        (backup / ".zeroos/last-session.json").write_text('{"state":"clean"}\n', encoding="utf-8")
        self.assert_rejected(lambda: inventory.verify_backup(backup), "clean-session marker")

    def test_source_change_between_verification_and_copy_fails_removes_destination(self) -> None:
        backup = self.make_backup()
        payload = backup / "ZeroOS/conversations/nested/sentinel.txt"
        destination = self.temporary / "restore"
        self.assert_rejected(
            lambda: inventory.restore_backup(backup, destination, before_copy=lambda: payload.write_text("changed\n", encoding="utf-8")),
            "changed",
        )
        self.assertFalse(destination.exists())

    def test_source_change_after_safe_open_is_detected(self) -> None:
        backup = self.make_backup()
        payload = backup / "ZeroOS/conversations/nested/sentinel.txt"
        destination = self.temporary / "restore"
        changed = False

        def mutate(relative: str) -> None:
            nonlocal changed
            if relative == "ZeroOS/conversations/nested/sentinel.txt" and not changed:
                changed = True
                payload.write_text("mutated during copy\n", encoding="utf-8")

        self.assert_rejected(lambda: inventory.restore_backup(backup, destination, after_source_open=mutate), "changed")
        self.assertFalse(destination.exists())

    def test_source_symlink_swap_after_verification_is_detected(self) -> None:
        backup = self.make_backup()
        payload = backup / "ZeroOS/conversations/nested/sentinel.txt"
        destination = self.temporary / "restore"

        def swap() -> None:
            payload.unlink()
            payload.symlink_to(backup / "ZeroOS/conversations/admin.json")

        self.assert_rejected(lambda: inventory.restore_backup(backup, destination, before_copy=swap), "symbolic links")
        self.assertFalse(destination.exists())

    def test_destination_must_not_exist_and_extra_destination_object_fails(self) -> None:
        backup = self.make_backup()
        existing = self.temporary / "existing"
        existing.mkdir()
        self.assert_rejected(lambda: inventory.restore_backup(backup, existing), "already exists")

        destination = self.temporary / "restore"
        self.assert_rejected(
            lambda: inventory.restore_backup(
                backup,
                destination,
                before_destination_verify=lambda: (destination / "ZeroOS/assets/unverified.txt").write_text("extra\n", encoding="utf-8"),
            ),
            "custody changed",
        )
        self.assertEqual((destination / "ZeroOS/assets/unverified.txt").read_text(), "extra\n")

    def test_replace_restore_root_or_nested_directory_preserves_both_objects(self):
        for target_name in ("", "ZeroOS/assets"):
            for use_link in (False, True):
                with self.subTest(target=target_name, symlink=use_link):
                    case = self.temporary / f"swap-{len(list(self.temporary.iterdir()))}"
                    case.mkdir()
                    backup = self.make_backup(case.name + "-backup")
                    destination, saved, external = case / "restore", case / "saved", case / "external"
                    external.mkdir()
                    (external / "sentinel").write_text("unrelated")
                    target = destination / target_name

                    def replace():
                        target.rename(saved)
                        if use_link:
                            target.symlink_to(external, target_is_directory=True)
                        else:
                            external.rename(target)

                    self.assert_rejected(lambda: inventory.restore_backup(backup, destination, before_destination_verify=replace))
                    self.assertTrue(saved.is_dir())
                    self.assertEqual((target / "sentinel").read_text(), "unrelated")

    def test_substitution_between_cleanup_check_and_claim_preserves_replacement(self):
        for name in ("restore", "assets"):
            with self.subTest(name=name):
                case = self.temporary / name
                case.mkdir()
                backup = self.make_backup(name + "-backup")
                destination = case / "restore"
                saved = case / "saved"
                renamed = os.rename
                raced = []

                def swap_once(source, target, **kwargs):
                    if source == name and not raced:
                        raced.append(True)
                        d = kwargs["src_dir_fd"]
                        renamed(source, saved, src_dir_fd=d)
                        os.mkdir(source, mode=0o700, dir_fd=d)
                        fd = os.open(source, os.O_RDONLY | os.O_DIRECTORY, dir_fd=d)
                        try:
                            file = os.open("sentinel", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
                            os.close(file)
                        finally:
                            os.close(fd)
                    return renamed(source, target, **kwargs)

                def fail_validation():
                    (destination / "ZeroOS/.zeroos-root").write_text("unexpected content")

                with mock.patch.object(inventory.os, "rename", side_effect=swap_once):
                    self.assert_rejected(lambda: inventory.restore_backup(backup, destination, before_destination_verify=fail_validation))
                self.assertEqual(raced, [True])
                self.assertTrue(saved.is_dir())
                target = destination if name == "restore" else destination / "ZeroOS/assets"
                self.assertTrue((target / "sentinel").is_file())

    def test_destination_reverification_catches_missing_and_altered_copies(self) -> None:
        for name, mutate in (
            ("missing", lambda path: path.unlink()),
            ("altered", lambda path: path.write_text("altered after copy\n", encoding="utf-8")),
        ):
            with self.subTest(name=name):
                backup = self.make_backup(name)
                destination = self.temporary / f"restore-{name}"

                def change_destination() -> None:
                    mutate(destination / "ZeroOS/conversations/nested/sentinel.txt")

                self.assert_rejected(
                    lambda: inventory.restore_backup(backup, destination, before_destination_verify=change_destination)
                )
                self.assertFalse(destination.exists())

    def test_manifest_or_backup_changes_after_initial_verification_fail_restore(self) -> None:
        for name, mutate in (
            ("payload", lambda backup: (backup / "ZeroOS/assets/late.txt").write_text("late\n", encoding="utf-8")),
            ("manifest", lambda backup: (backup / "MANIFEST.sha256").write_text("0" * 64 + "  ZeroOS/assets/late.txt\n", encoding="utf-8")),
        ):
            with self.subTest(name=name):
                backup = self.make_backup(name)
                destination = self.temporary / f"restore-{name}"
                self.assert_rejected(lambda: inventory.restore_backup(backup, destination, before_copy=lambda: mutate(backup)))
                self.assertFalse(destination.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
