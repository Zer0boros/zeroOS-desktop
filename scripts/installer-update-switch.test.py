"""Keep the as-built Finder Update switch aligned across the issuer and native presenter."""
from pathlib import Path
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT/'native/zeroos'
HEADER = NATIVE/'InstallerPublicCheck.h'
sys.path.insert(0, str(ROOT/'scripts'))

import installer_official_actions as actions  # noqa: E402
import installer_public_chooser as chooser  # noqa: E402
import installer_unified_entry as entry  # noqa: E402
from installer_public_chooser import CheckResult  # noqa: E402

EXPECTED_UPDATE_SWITCH = False
UPDATE_RESULTS = (CheckResult.CHECK_APPS_UPDATE, CheckResult.CHECK_APPS_UPDATE_RUNNING, CheckResult.UPDATE_INTERRUPTED)
# What Check shows instead while the switch is off (existing results, no new text).
INSTEAD = {CheckResult.CHECK_APPS_UPDATE: CheckResult.START_UNSUPPORTED,
           CheckResult.CHECK_APPS_UPDATE_RUNNING: CheckResult.START_UNSUPPORTED,
           CheckResult.UPDATE_INTERRUPTED: CheckResult.RECOVERY_REQUIRED}


def stdin_with(data):
    read_end, write_end = os.pipe()
    os.write(write_end, data)
    os.close(write_end)
    return read_end, io.TextIOWrapper(io.BufferedReader(io.FileIO(read_end, 'rb', closefd=False)))


class UpdateSwitchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='zeroos-update-switch-')
        cls.addClassCleanup(cls.temp.cleanup)

    def native_switch(self):
        found = re.findall(r'^#define ZO_APPS_UPDATE_ENABLED ([01])$', HEADER.read_text(), re.M)
        self.assertEqual(len(found), 1, found)
        return bool(int(found[0]))

    def test_default_switch_disables_update_in_both_components(self):
        self.assertIs(chooser.APPS_UPDATE_ENABLED, EXPECTED_UPDATE_SWITCH)
        self.assertIs(self.native_switch(), EXPECTED_UPDATE_SWITCH)
        for result in UPDATE_RESULTS:
            self.assertIs(chooser.check_without_update(result), INSTEAD[result])

    def test_the_switch_lives_in_one_python_and_one_native_place_and_only_tests_force_it(self):
        self.assertIs(self.native_switch(), chooser.APPS_UPDATE_ENABLED)
        # A production source or build script never assigns the Python switch or defines the native one; only the
        # test harnesses use the seams (an in-process patch, -DZO_APPS_UPDATE_ENABLED=1 on their own compiles).
        defines = re.compile(r'-DZO_APPS_UPDATE_ENABLED|#\s*define\s+ZO_APPS_UPDATE_ENABLED\b')
        # An assignment anywhere on a line counts, also through a module ('chooser.APPS_UPDATE_ENABLED = True',
        # review C-1 mutant C2) or setattr naming the switch; a comparison ('==') does not.
        assigns = re.compile(r'(?<!\w)APPS_UPDATE_ENABLED\s*=(?!=)|setattr\s*\(.*[\'"]APPS_UPDATE_ENABLED[\'"]')
        # Any other mention outside the presenter's own header and source counts, however the define is spelled
        # (for example '-D','ZO_APPS_UPDATE_ENABLED=1' as two clang arguments, review F1 mutant M6b). Whole-line
        # '#' comments in Python and shell files cannot define anything and are skipped.
        allowed = {NATIVE/'InstallerPublicCheck.h', NATIVE/'InstallerPublicCheck.m'}
        python, native, elsewhere = [], [], []
        for path in sorted((ROOT/'scripts').glob('*')) + sorted((ROOT/'native').rglob('*')):
            if (not path.is_file() or '.test.' in path.name or 'tests' in path.parts or path.suffix == '.md'):
                continue
            text = path.read_text(errors='replace')
            if path.suffix in ('.py', '.sh', '.mjs', '.h', '.m', '.c', '.swift'):
                python += [path.name for line in text.splitlines() if assigns.search(line)
                           and not (path.suffix in ('.py', '.sh') and line.lstrip().startswith('#'))]
                native += [path.name] * len(defines.findall(text))
            if path not in allowed:
                comment = '#' if path.suffix in ('.py', '.sh') else None
                elsewhere += [path.name for line in text.splitlines() if 'ZO_APPS_UPDATE_ENABLED' in line
                              and not (comment and line.lstrip().startswith(comment))]
        self.assertEqual(python, ['installer_public_chooser.py'])
        self.assertEqual(native, ['InstallerPublicCheck.h'])
        self.assertEqual(elsewhere, [])

    def test_check_never_reports_an_update_result_while_the_switch_is_off(self):
        for result in CheckResult:
            with self.subTest(result=result):
                fd, stdin = stdin_with(b'zeroos-finder/1\n')
                self.addCleanup(os.close, fd)
                out = io.StringIO()
                with (patch.object(chooser, 'APPS_UPDATE_ENABLED', False),
                      patch.object(sys, 'stdin', stdin), patch.object(sys, 'stdout', out),
                      patch('installer_public_signing.require_running_issuer'),
                      patch.object(actions, '_official_action', return_value=result)):
                    self.assertEqual(entry.main(['--finder-check'], release_members={'member': 'pin'},
                                                official_signing=object()), 0)
                state = json.loads(out.getvalue())['state']
                self.assertNotIn(state, {value.value for value in UPDATE_RESULTS})
                self.assertEqual(state, INSTEAD.get(result, result).value)

    def test_finder_update_with_switch_off_refuses_before_read_check_quit_or_recovery(self):
        def refuse(name):
            return patch(name, side_effect=AssertionError(name))

        class Untouchable:
            def __getattr__(self, name):
                raise AssertionError('stdin ' + name)

        for members in ({'member': 'pin'}, None):
            with self.subTest(members=members):
                with (patch.object(chooser, 'APPS_UPDATE_ENABLED', False),
                      patch.object(sys, 'stdin', Untouchable()),
                      refuse('installer_public_signing.require_running_issuer'),
                      refuse('installer_official_actions._official_action'),
                      refuse('installer_official_actions._confirmed_update'),
                      refuse('installer_official_actions._checked_destination'),
                      refuse('installer_apps_update.close_zeroos'),
                      refuse('installer_apps_update.recover_interrupted_update'),
                      refuse('installer_apps_update.run_apps_update')):
                    self.assertEqual(entry.main(['--finder-update'], release_members=members,
                                                official_signing=object()), 76)

    def native(self, name, source, framework, enable_update=False):
        output = Path(self.temp.name)/name
        if not output.exists():
            flags = ['-DZO_APPS_UPDATE_ENABLED=1'] if enable_update else []
            built = subprocess.run(['/usr/bin/xcrun', 'clang', '-Wall', '-Werror', '-fobjc-arc', '-fblocks',
                                    *flags, '-I', str(NATIVE), str(source), str(HEADER.with_suffix('.m')),
                                    '-framework', framework, '-o', str(output)], capture_output=True, timeout=60)
            self.assertEqual(built.returncode, 0, built.stderr.decode(errors='replace'))
        return output

    def test_native_check_view_never_offers_update_with_switch_off(self):
        client = self.native('check-client', NATIVE/'tests/InstallerPublicCheckTests.m', 'Foundation')
        # Defence in depth: the issuer never sends these states with the switch off; if one arrived, the view
        # shows exactly the row of the result the issuer sends instead, without an action.
        # 206 (L291 e): the client's 'copy' is the row's one title; rows have no detail.
        unsupported = 'This installer cannot update this zeroOS. See the zeroOS FAQ on GitHub.'
        for result, detail in ((CheckResult.CHECK_APPS_UPDATE, unsupported),
                               (CheckResult.CHECK_APPS_UPDATE_RUNNING, unsupported),
                               (CheckResult.UPDATE_INTERRUPTED, 'An earlier installation or update did not finish. '
                                                                'See the zeroOS FAQ on GitHub.')):
            with self.subTest(result=result):
                wire = ('{"protocol":1,"state":"%s"}\n' % result.value).encode()
                instead = ('{"protocol":1,"state":"%s"}\n' % INSTEAD[result].value).encode()
                rows = {}
                for mode in ('display', 'copy'):
                    rows[mode] = [subprocess.run([str(client), mode, '0'], input=raw, capture_output=True,
                                                 timeout=5).stdout for raw in (wire, instead)]
                    self.assertEqual(rows[mode][0], rows[mode][1])
                self.assertNotIn(rows['display'][0], (b'update', b'unavailable', b'apps-update', b'update-interrupted'))
                self.assertEqual(rows['copy'][0].decode(), detail)
                if result is CheckResult.UPDATE_INTERRUPTED:
                    self.assertEqual(rows['display'][0], b'recovery-required')

    def update_window_offers(self, *, enable_update):
        window = self.native('update-window-enabled' if enable_update else 'update-window',
                             NATIVE/'tests/InstallerPublicUpdateWindowTests.m', 'AppKit', enable_update=enable_update)
        states = [result.value for result in CheckResult]
        result = subprocess.run([str(window), 'offers'], input='\n'.join(states).encode(), capture_output=True,
                                timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        lines = result.stdout.decode().splitlines()
        shown = dict(line.split('=', 1) for line in lines[:-1])
        self.assertEqual(set(shown), set(states))
        self.assertEqual(lines[-1], 'updates=0 confirms=0')
        return shown

    def test_native_update_button_is_offered_for_checked_update_results(self):
        shown = self.update_window_offers(enable_update=True)
        self.assertEqual({state for state, value in shown.items() if value == 'offered:Update'},
                         {result.value for result in UPDATE_RESULTS})

    def test_native_update_button_is_hidden_with_switch_off(self):
        shown = self.update_window_offers(enable_update=False)
        self.assertEqual({state for state, value in shown.items() if value == 'offered:Update'}, set())
        self.assertEqual({state for state, value in shown.items() if value.startswith('offered:')},
                         {'check-install', 'check-install-keep-data', 'install-record-missing'})


if __name__ == '__main__':
    unittest.main()
