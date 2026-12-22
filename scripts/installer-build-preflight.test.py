import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import installer_build_preflight as preflight


class BuildPreflightTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_disk_reserve_and_cleanup_target_are_decimal(self):
        for free, result, cleanup in (
            (69_999_999_999, 'FAIL', True),
            (70_000_000_000, 'PASS', True),
            (70_000_000_001, 'PASS', False),
            (98_000_000_000, 'PASS', False),
        ):
            with self.subTest(free=free), patch.object(preflight.shutil, 'disk_usage') as usage, \
                    patch.object(preflight, 'command', side_effect=OSError):
                usage.return_value.free = free
                report = preflight.inspect(self.root, self.root, self.root / 'Downloads')
                self.assertEqual(report['R2.diskSpace'], result)
                self.assertEqual(report['R2.diskBudget']['reviewCleanup'], cleanup)
                self.assertEqual(report['R2.diskBudget']['cleanupTargetBytes'], 30_000_000_000)
                self.assertEqual(report['R2.diskBudget']['availableAboveReserveBytes'], max(0, free - 70_000_000_000))
                usage.assert_called_once_with(self.root)

    def test_unknown_space_never_reports_a_pass(self):
        with patch.object(preflight.shutil, 'disk_usage', side_effect=OSError), \
                patch.object(preflight, 'command', side_effect=OSError):
            report = preflight.inspect(self.root, self.root, self.root / 'Downloads')
            self.assertEqual(report['R2.diskSpace'], 'NOT RUN')
            self.assertIsNone(report['R2.diskBudget'])

    def test_power_checks_the_active_profile(self):
        profiles = 'Battery Power:\n lowpowermode 1\nAC Power:\n lowpowermode 0\n'
        self.assertTrue(preflight.ac_power("Now drawing from 'AC Power'\n", profiles))
        self.assertFalse(preflight.ac_power("Now drawing from 'Battery Power'\n", profiles))
        self.assertFalse(preflight.ac_power("Now drawing from 'AC Power'\n", 'Battery Power:\n lowpowermode 0\n'))
        swapped = 'AC Power:\n lowpowermode 1\nBattery Power:\n lowpowermode 0\n'
        self.assertFalse(preflight.ac_power("Now drawing from 'AC Power'\n", swapped))

        for source, profiles, expected in (
            ('Battery Power', profiles, 'Battery Power, Low Power Mode on'),
            ('AC Power', swapped, 'AC Power, Low Power Mode on'),
            ('AC Power', profiles, 'AC Power, Low Power Mode off'),
            ('AC Power', '', 'AC Power, Low Power Mode unknown'),
            ('Other', '', 'unavailable'),
        ):
            with self.subTest(source=source, expected=expected):
                def command(*args):
                    if args[0] == '/usr/bin/pmset':
                        return (f"Now drawing from '{source}'" if args[-1] == 'ps' else profiles).encode()
                    raise OSError('unavailable')

                with patch.object(preflight, 'command', side_effect=command), \
                        patch.object(preflight.shutil, 'disk_usage') as usage:
                    usage.return_value.free = preflight.MINIMUM_FREE_BYTES
                    report = preflight.inspect(self.root, self.root, self.root / 'Downloads')
                    self.assertEqual(report['R2.power'], 'INFO: ' + expected)
                    self.assertNotIn('FAIL', report.values())
                    usage.return_value.free -= 1
                    report = preflight.inspect(self.root, self.root, self.root / 'Downloads')
                    self.assertEqual(report['R2.diskSpace'], 'FAIL')

    def test_work_directory_cannot_resolve_into_downloads(self):
        downloads = self.root / 'Downloads'
        source = self.root / 'source'
        downloads.mkdir()
        source.mkdir()
        alias = self.root / 'alias'
        alias.symlink_to(downloads, target_is_directory=True)
        self.assertTrue(preflight.outside_downloads(source, downloads))
        self.assertFalse(preflight.outside_downloads(alias, downloads))
        self.assertFalse(preflight.outside_downloads(downloads, downloads))
        self.assertFalse(preflight.outside_downloads(self.root / 'missing', downloads))

    def test_provenance_requires_clean_and_tagged_controls(self):
        clean, tagged = self.root / 'empty', self.root / 'tagged'
        clean.touch()
        tagged.touch()
        attributes = {self.root: [], clean: [], tagged: []}
        with patch.object(preflight, 'attribute_names', side_effect=attributes.__getitem__):
            self.assertFalse(preflight.provenance_controls(self.root))
            attributes[tagged] = ['org.zeroos.test.synthetic']
            self.assertTrue(preflight.provenance_controls(self.root))
            attributes[clean] = ['com.apple.provenance']
            self.assertFalse(preflight.provenance_controls(self.root))
            attributes[clean] = []
            clean.unlink()
            clean.symlink_to(tagged)
            self.assertFalse(preflight.provenance_controls(self.root))

    def test_plist_refuses_relaunch_background_and_gui_routes(self):
        path = self.root / 'job.plist'
        job = dict(RunAtLoad=True, KeepAlive=False, Umask=0o022,
                   ProgramArguments=['/usr/bin/caffeinate', '-i', '/usr/bin/python3', '-I', '-B', 'build.py'])
        path.write_bytes(plistlib.dumps(job))
        self.assertTrue(preflight.one_shot_configuration(path))
        for variant in (dict(KeepAlive=True), dict(ProcessType='Background'), dict(Umask=0o002),
                        dict(ProgramArguments=['/usr/bin/open', '-a', 'Terminal']), dict(StartInterval=5)):
            with self.subTest(variant=variant):
                path.write_bytes(plistlib.dumps(dict(job, **variant)))
                self.assertFalse(preflight.one_shot_configuration(path))

    def make_checkout(self):
        # Give the test an exact valid starting point, even under a private umask.
        admin = self.root / '.git'
        admin.mkdir(mode=0o755)
        admin.chmod(0o755)
        for name in ('HEAD', 'config', 'index'):
            (admin / name).touch(mode=0o644)
            (admin / name).chmod(0o644)
        self.root.chmod(0o755)
        return admin

    def test_checkout_modes_use_committed_modes_and_admin_modes(self):
        admin = self.make_checkout()
        tracked = self.root / 'executable'
        tracked.touch(mode=0o755)
        tracked.chmod(0o755)
        entries = b'100755 blob 1234\texecutable\0'
        self.assertTrue(preflight.checkout_modes(self.root, entries))
        tracked.chmod(0o775)
        self.assertFalse(preflight.checkout_modes(self.root, entries))
        tracked.chmod(0o755)
        (admin / 'index').chmod(0o664)
        self.assertFalse(preflight.checkout_modes(self.root, entries))

    def test_checkout_modes_never_follow_parent_replacements(self):
        self.make_checkout()
        other = self.root / 'other'
        other.mkdir()
        other.chmod(0o755)
        (other / 'regular').touch(mode=0o644)
        (other / 'regular').chmod(0o644)
        self.assertTrue(preflight.checkout_modes(self.root, b'100644 blob 1234\tother/regular\0'))
        (self.root / 'directory').symlink_to(other, target_is_directory=True)
        self.assertFalse(preflight.checkout_modes(self.root, b'100644 blob 1234\tdirectory/regular\0'))

    def test_reporting_keeps_unavailable_checks_distinct_from_failures(self):
        with patch.object(preflight, 'command', side_effect=OSError('unavailable')):
            result = preflight.inspect(self.root, self.root, self.root / 'Downloads')
        self.assertEqual(result['R2.power'], 'INFO: unavailable')
        self.assertEqual(result['R10.checkoutModes'], 'NOT RUN')
        self.assertEqual(result['R3.oneShotPlist'], 'NOT RUN')
        self.assertEqual(result['R4.signingRehearsal'], 'NOT RUN')
        self.assertEqual(result['R6.readerBudgets'], 'NOT RUN')
        self.assertEqual(result['R1.workOutsideDownloads'], 'PASS')

    def test_cli_prints_each_required_rule_in_read_only_report(self):
        work = self.root / 'build'
        work.mkdir()
        command = [sys.executable, '-I', '-B', str(Path(preflight.__file__).resolve()), '--work-dir', str(work)]
        result = subprocess.run(command, cwd=self.root, capture_output=True, text=True, check=False)
        self.assertIn(result.returncode, (1, 2), result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual({name.split('.')[0] for name in report}, {'R1', 'R2', 'R3', 'R4', 'R6', 'R10'})
        self.assertEqual(list(work.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
