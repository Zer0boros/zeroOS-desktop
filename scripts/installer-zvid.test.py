"""Exercise zVid package and prior-bundle verification without signing or installation."""
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import installer_apply
import installer_zvid as zvid
from rollback_kit import inventory, inventory_digest


class ZVidPackageTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-zvid-verification-')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve(strict=True)
        self.app = self.root / zvid.ZVID_APP
        self.binary = self.app / 'Contents/MacOS/zVid'
        self.binary.parent.mkdir(parents=True)
        self.binary.write_bytes(b'test code')
        self.binary.chmod(0o755)
        self.version = self.app / 'Contents/Info.plist'
        self.write_version(zvid.ZVID_BUILD)
        self.resource = self.app / 'Contents/binary-link'
        self.resource.symlink_to('MacOS/zVid')
        rows = inventory(self.app)
        self.pin = {**zvid.ZVID_PIN, 'inventorySha256': inventory_digest(rows),
                    'entries': len(rows), 'regularBytes': sum(row['bytes'] for row in rows if row['type'] == 'file')}
        pin = patch.object(zvid, 'ZVID_PIN', self.pin)
        codesign = patch.object(zvid.subprocess, 'run')
        pin.start()
        self.codesign = codesign.start()
        self.addCleanup(pin.stop)
        self.addCleanup(codesign.stop)

    def write_version(self, build, version=zvid.ZVID_VERSION):
        self.version.write_bytes(plistlib.dumps({'CFBundleIdentifier': zvid.ZVID_IDENTIFIER,
                                                 'CFBundleExecutable': 'zVid',
                                                 'CFBundleShortVersionString': version,
                                                 'CFBundleVersion': build}))

    def test_exact_bytes_are_checked_before_strict_signature(self):
        before = inventory(self.app)
        self.assertEqual(zvid.verify_zvid_bundle(self.app), self.pin)
        self.assertEqual(inventory(self.app), before)
        self.codesign.assert_called_once()
        command = self.codesign.call_args.args[0]
        self.assertEqual(command[:4], ['/usr/bin/codesign', '--verify', '--strict', '--deep'])
        self.assertIn(zvid.ZVID_IDENTIFIER, command[4])
        self.assertEqual(self.codesign.call_args.kwargs['timeout'], 30)

    def test_changed_file_is_refused_even_when_version_and_size_match(self):
        self.binary.write_bytes(b'fake code')
        with self.assertRaisesRegex(zvid.ZVidError, 'does not match'):
            zvid.verify_zvid_bundle(self.app)
        self.codesign.assert_not_called()

    def test_stale_build_with_same_version_can_only_be_fingerprinted_for_retention(self):
        self.write_version('20261024.0907')
        self.assertEqual(zvid.read_zvid_build(self.app), ('0.2.6', '20261024.0907', (20261024, 907)))
        with self.assertRaisesRegex(zvid.ZVidError, 'does not match'):
            zvid.verify_zvid_bundle(self.app)
        self.codesign.assert_not_called()
        previous = zvid.verify_installed_zvid_bundle(self.app)
        self.assertEqual(previous['build'], '20261024.0907')
        self.assertNotEqual(previous['inventorySha256'], self.pin['inventorySha256'])
        self.codesign.assert_called_once()

    def test_invalid_build_metadata_is_rejected_without_a_path_in_error(self):
        for build in ('20261324.0907', '20260229.0907', '20261112.2400', '20261112.2360', '20261112.9999', '20261112.０９０７'):
            with self.subTest(build=build):
                self.write_version(build)
                with self.assertRaises(zvid.ZVidError) as error:
                    zvid.read_zvid_build(self.app)
                self.assertNotIn(str(self.root), str(error.exception))

    def test_higher_installed_version_or_build_is_preserved(self):
        for version, build in (('0.10.0', '20261024.0907'), ('0.2.5', '20261112.2005')):
            with self.subTest(version=version, build=build):
                self.write_version(build, version)
                before = inventory(self.app)
                outcome = installer_apply._zvid_plan({'zVid': self.pin}, self.app, self.root / 'previous' / zvid.ZVID_APP, None)
                self.assertEqual(outcome, (False, None))
                self.assertEqual(inventory(self.app), before)

    def test_equal_build_with_different_contents_refuses_with_guidance(self):
        self.binary.write_bytes(b'same build, different executable')
        before = inventory(self.app)
        with self.assertRaisesRegex(zvid.ZVidInstallRefusal, 'same build number.*Keep a backup'):
            installer_apply._zvid_plan({'zVid': self.pin}, self.app, self.root / 'previous' / zvid.ZVID_APP, None)
        self.assertEqual(inventory(self.app), before)
        self.assertFalse((self.root / 'previous').exists())

    def test_unsuitable_previous_app_guidance_keeps_private_signature_details_out(self):
        self.codesign.side_effect = subprocess.CalledProcessError(1, ['codesign'], stderr=b'private output')
        with self.assertRaisesRegex(zvid.ZVidInstallRefusal, 'could not be verified.*Keep a backup') as error:
            installer_apply._zvid_plan({'zVid': self.pin}, self.app, self.root / 'previous' / zvid.ZVID_APP, None)
        self.assertNotIn('private output', str(error.exception))
        self.assertNotIn(str(self.root), str(error.exception))

    def test_over_limit_and_missing_entries_are_rejected(self):
        extra = self.app / 'extra'
        extra.touch()
        with self.assertRaises(zvid.ZVidError):
            zvid.verify_zvid_bundle(self.app)
        extra.unlink()
        self.resource.unlink()
        with self.assertRaisesRegex(zvid.ZVidError, 'does not match'):
            zvid.verify_zvid_bundle(self.app)
        self.codesign.assert_not_called()

    def test_link_escape_and_hard_link_are_refused(self):
        outside = self.root / 'outside'
        outside.write_bytes(b'outside')
        self.resource.unlink()
        self.resource.symlink_to('../../outside')
        with self.assertRaisesRegex(zvid.ZVidError, 'points outside'):
            zvid.verify_installed_zvid_bundle(self.app)
        self.resource.unlink()
        os.link(outside, self.resource)
        with self.assertRaisesRegex(zvid.ZVidError, 'unexpected file'):
            zvid.verify_installed_zvid_bundle(self.app)
        self.codesign.assert_not_called()

    def test_app_and_ancestor_symlinks_are_refused(self):
        elsewhere = self.root / 'real'
        elsewhere.mkdir()
        self.app.rename(elsewhere / zvid.ZVID_APP)
        self.app.symlink_to(elsewhere / zvid.ZVID_APP, target_is_directory=True)
        alias = self.root / 'alias'
        alias.symlink_to(elsewhere, target_is_directory=True)
        for linked in (self.app, alias / zvid.ZVID_APP):
            with self.subTest(alias=linked.name), self.assertRaisesRegex(zvid.ZVidError, 'real zVid'):
                zvid.verify_zvid_bundle(linked)
        self.codesign.assert_not_called()

    def test_signature_failure_does_not_leak_native_output(self):
        self.codesign.side_effect = subprocess.CalledProcessError(1, ['codesign'], stderr=b'private output')
        with self.assertRaisesRegex(zvid.ZVidError, 'signature could not be verified') as error:
            zvid.verify_zvid_bundle(self.app)
        self.assertNotIn('private output', str(error.exception))

    def test_host_compatibility_uses_numeric_macos_version_and_architecture(self):
        for system, arch, version, fits in (
            ('Darwin', 'arm64', '27.1.9', False), ('Darwin', 'arm64', '27.2', True),
            ('Darwin', 'arm64', '28.0', True), ('Darwin', 'x86_64', '28.0', False),
            ('Linux', 'arm64', '28.0', False), ('Darwin', 'arm64', '', False),
        ):
            with self.subTest(system=system, arch=arch, version=version), \
                    patch.object(zvid.platform, 'system', return_value=system), \
                    patch.object(zvid.platform, 'machine', return_value=arch), \
                    patch.object(zvid.platform, 'mac_ver', return_value=(version, (), arch)):
                self.assertEqual(zvid.supports_zvid(), fits)


if __name__ == '__main__':
    unittest.main()
