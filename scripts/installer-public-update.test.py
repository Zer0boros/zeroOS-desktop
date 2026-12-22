"""205 S3 B4b: the native Update view and its route runner, without a GUI.

Authorized scope (lead decision, review condition R4 in the B4c review): one Update button for the Check results
that allow Update, one confirm, a confirmed Cancel honoured only before the first app move, and a runner that
starts the existing Finder update route (``zeroos-finder-update/1``, approval kind 3) and shows its stages and its
outcome. The window is compiled for real and never shown (activation policy Prohibited, no ``orderFront``).
"""
from pathlib import Path
import json
import os
import plistlib
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT/'native/zeroos'
HEADER = NATIVE/'InstallerPublicCheck.h'
FRAME = b'zeroos-finder-update/1\n'
OPEN = 'Open zeroOS or ZER0 from the Applications folder.'
FINISHING = 'It is too late to cancel. The update is finishing safely.'

# The texts of each --finder-update exit status. Proposed copy for the Owner's morning preview unless it is the
# gate's own text (the 76/5 lines are the issuer's TEXTS and foreign_recovery_message, checked below).
RESULTS = {
    (0, False): ('zeroOS was updated', OPEN, 'updated'),
    (3, False): ('The update was undone', 'The previous version of zeroOS is installed. ' + OPEN, 'restored'),
    (3, True): ('The update was cancelled', 'The previous version of zeroOS is installed. ' + OPEN, 'restored'),
    (4, False): ('The update could not be finished', 'Open this installer again to finish the update.', '-'),
    (76, False): ('zeroOS was not updated', 'Nothing was changed.', 'unchanged'),
}
UNKNOWN = ('The update result could not be read', 'Open this installer again and click Check.', '-')


def route():
    sys.path.insert(0, str(ROOT/'scripts'))
    try:
        import installer_apps_update
        import installer_public_chooser
        import installer_update_progress
        import installer_maintenance_engine
        return installer_apps_update, installer_public_chooser, installer_update_progress, installer_maintenance_engine
    finally:
        sys.path.remove(str(ROOT/'scripts'))


def wire(state, installer=None):
    if installer is not None:
        return ('{"installer":"%s","protocol":1,"state":"%s"}\n' % (installer, state)).encode()
    return ('{"protocol":1,"state":"%s"}\n' % state).encode()


class PublicUpdateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='zeroos-public-update-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.binaries = {}

    def build(self, name, source, *frameworks):
        if name not in self.binaries:
            output = Path(self.temp.name)/name
            # The 205 switch ships Update off (InstallerPublicCheck.h); this suite exercises the Update view with
            # the test-only compile seam, so 206 keeps it (scripts/installer-update-switch.test.py guards OFF).
            result = subprocess.run(['/usr/bin/xcrun', 'clang', '-Wall', '-Werror', '-fobjc-arc', '-fblocks',
                                     '-DZO_APPS_UPDATE_ENABLED=1',
                                     '-I', str(NATIVE), str(source), str(HEADER.with_suffix('.m')),
                                     *[part for framework in frameworks for part in ('-framework', framework)],
                                     '-o', str(output)], capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            self.binaries[name] = output
        return self.binaries[name]

    def client(self, *args, data=b''):
        binary = self.build('update-client', NATIVE/'tests/InstallerPublicUpdateTests.m', 'Foundation')
        return subprocess.run([str(binary), *args], input=data, capture_output=True, timeout=10)

    def window(self, mode, data=b''):
        binary = self.build('update-window', NATIVE/'tests/InstallerPublicUpdateWindowTests.m', 'AppKit')
        result = subprocess.run([str(binary), mode], input=data, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        return result.stdout.decode().splitlines()

    def outer(self, mode):
        """The outer runner and its fixture issuer, both this binary, in an Install zeroOS.app layout."""
        client = self.build('update-client', NATIVE/'tests/InstallerPublicUpdateTests.m', 'Foundation')
        root = Path(self.temp.name)/'outer'/'Install zeroOS.app'
        outer = root/'Contents/MacOS/zeroos-installer'
        nested = root/'Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        if not outer.exists():
            outer.parent.mkdir(parents=True)
            nested.parent.mkdir(parents=True)
            shutil.copyfile(client, outer)
            shutil.copyfile(client, nested)
            outer.chmod(0o700)
            nested.chmod(0o700)
            (root/'Contents/Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier': 'local.fixture.update-outer', 'CFBundlePackageType': 'APPL',
                'CFBundleExecutable': 'zeroos-installer', 'CFBundleVersion': '1'}))
        with tempfile.TemporaryDirectory(dir=self.temp.name) as scratch:
            capture = Path(scratch)/'input'
            (root.parent/'fixture.plist').write_bytes(plistlib.dumps({'mode': mode, 'capture': str(capture)}))
            started = time.monotonic()
            result = subprocess.run([str(outer), 'transport', mode, str(capture)], capture_output=True, timeout=15)
            return result, capture.read_bytes() if capture.exists() else None, time.monotonic()-started

    # The Update button.

    def test_update_button_appears_only_for_the_check_results_that_allow_update(self):
        _, chooser, _, _ = route()
        states = [result.value for result in chooser.CheckResult] + ['not-a-state']
        shown = dict(line.split('=', 1) for line in self.window('offers', '\n'.join(states).encode())[:-1])
        allowed = {chooser.CheckResult.CHECK_APPS_UPDATE.value, chooser.CheckResult.CHECK_APPS_UPDATE_RUNNING.value,
                   chooser.CheckResult.UPDATE_INTERRUPTED.value}
        for state in states:
            with self.subTest(state=state):
                if state in allowed:
                    self.assertEqual(shown[state], 'offered:Update')
                else:
                    self.assertNotEqual(shown[state], 'offered:Update')
        self.assertEqual({state for state, value in shown.items() if value.startswith('offered:')},
                         allowed | {'check-install', 'check-install-keep-data', 'install-record-missing'})
        # Offering is display only: no Check result ever starts the route or asks for confirmation.
        self.assertEqual(self.window('offers', '\n'.join(states).encode())[-1], 'updates=0 confirms=0')

    def test_update_offer_is_the_exact_check_row_and_never_a_modified_one(self):
        _, chooser, _, _ = route()
        for state in ('check-apps-update', 'check-apps-update-running', 'update-interrupted'):
            with self.subTest(state=state):
                self.assertIn(state, {result.value for result in chooser.CheckResult})
                check = self.build('check-client', NATIVE/'tests/InstallerPublicCheckTests.m', 'Foundation')
                for status, raw in (('0', wire(state)), ('1', wire(state)), ('0', wire(state)*2),
                                    ('0', wire(state).rstrip()),
                                    ('0', wire(state).replace(b'"state"', b'"action":"update","state"'))):
                    shown = subprocess.run([str(check), 'display', status], input=raw, capture_output=True,
                                           timeout=5).stdout
                    self.assertEqual(shown, b'update' if (status, raw) == ('0', wire(state)) else b'unavailable')

    # The confirm.

    def test_confirm_appears_exactly_once_per_click_and_a_decline_starts_nothing(self):
        lines = self.window('confirm')
        # 206 (L291 e): the Check row is one title with no detail.
        self.assertEqual(lines[0], 'offered install=shown:Update check=shown:enabled stop=hidden '
                                   'heading=An update to zeroOS is available detail=')
        self.assertEqual(lines[1], 'declined confirms=1 updates=0')
        self.assertEqual(lines[2], lines[0].replace('offered ', 'after-decline ', 1))
        self.assertEqual(lines[3], 'working install=hidden:Update check=shown:disabled stop=hidden '
                                   'heading=Preparing to update… detail=')
        self.assertEqual(lines[4], 'accepted confirms=2 updates=1 checks=1 installs=0 finishes=0')
        self.assertEqual(lines[5], 'unchanged install=shown:Update check=shown:enabled stop=hidden '
                                   'heading=zeroOS was not updated detail=Nothing was changed.')
        self.assertEqual(lines[6], 'again confirms=2 updates=3')
        self.assertEqual(lines[7], 'install-offer confirms=0 updates=3 installs=0')
        self.assertEqual(len(lines), 8, lines)

    def test_confirm_text_is_the_gates_and_names_the_closing(self):
        source = (NATIVE/'InstallerPublicOuter.m').read_text()
        body = source[source.index('- (BOOL)confirmUpdate {'):source.index('- (void)update:(id)sender {')]
        self.assertIn('@"zeroOS will close during the update."', body)
        self.assertEqual(body.count('runModal'), 1)
        update = source[source.index('- (void)update:(id)sender {'):source.index('- (BOOL)confirmCancel {')]
        self.assertEqual(update.count('confirmUpdate'), 1)

    # Cancel.

    def test_cancel_is_honoured_only_before_the_first_app_move(self):
        _, _, progress, engine = route()
        codes = progress.APPS_UPDATE_STAGE_CODES
        # Honoured while the last recorded stage is approved ... runtime-placed: the engine still polls the Cancel
        # byte before recording the next stage (APPS_ONLY_CANCELLABLE_STAGES ends at apps-swapping).
        forward = engine.APPS_ONLY_FORWARD
        honoured = [codes[stage] for stage in forward[:-1] if forward[forward.index(stage)+1]
                    in engine.APPS_ONLY_CANCELLABLE_STAGES and stage in codes]
        self.assertEqual(honoured, list(range(codes['approved'], codes['apps-swapping'])))
        self.assertEqual(self.client('update-cancel-window').stdout.decode(), ''.join('%d,' % code for code in honoured))
        rows = dict(line.split(':', 1) for line in self.client('update-cancel-unit').stdout.decode().splitlines())
        closed = 'unattached=0 open=0 first=0 second=0 finishing=0 sent=-'
        self.assertEqual(rows, {
            '': closed, '1,2,8,3': closed,
            '16': 'unattached=0 open=1 first=1 second=0 finishing=0 sent=01',
            '3,16,17': 'unattached=0 open=1 first=1 second=0 finishing=0 sent=01',
            '16,22': 'unattached=0 open=1 first=1 second=0 finishing=0 sent=01',
            '16,23': 'unattached=0 open=0 first=0 second=0 finishing=1 sent=-',
            '16,24,25': 'unattached=0 open=0 first=0 second=0 finishing=1 sent=-',
            '16,22,41': 'unattached=0 open=0 first=0 second=0 finishing=1 sent=-',
            '16,35,40': closed,
            '16,23,31': 'unattached=0 open=0 first=0 second=0 finishing=1 sent=-',
            '16,35': closed})

    def test_window_cancel_is_confirmed_and_sends_one_byte_only_before_the_app_move(self):
        lines = self.window('cancel')
        self.assertEqual(len(lines), 14, lines)
        self.assertRegex(lines[0], r'^approval .*stop=hidden ')
        self.assertRegex(lines[1], r'^approved install=hidden:Update check=shown:disabled stop=shown '
                                   r'heading=Checking free space…')
        self.assertEqual(lines[2], 'kept confirms=1 sent=-')
        self.assertEqual(lines[3], lines[1].replace('approved ', 'kept ', 1))
        self.assertEqual(lines[4], 'cancelled confirms=2 sent=01')
        self.assertRegex(lines[5], r'^cancelled .*stop=hidden heading=Cancelling the update… detail=$')
        self.assertEqual(lines[6], 'again confirms=2 sent=-')
        self.assertRegex(lines[7], r'^runtime-placed .*stop=shown heading=Copying the new version…')
        self.assertEqual(lines[8], 'raced confirms=1 sent=-')
        self.assertRegex(lines[9], r'^raced .*stop=hidden .*detail=' + re.escape(FINISHING) + '$')
        self.assertRegex(lines[10], r'^apps-swapping .*stop=hidden heading=Replacing zeroOS and ZER0… detail=$')
        self.assertEqual(lines[11], 'late confirms=0 sent=-')
        self.assertRegex(lines[12], r'^finishing-safely .*stop=hidden heading=Replacing zeroOS and ZER0… detail='
                         + re.escape(FINISHING) + '$')

    def test_window_keeps_finishing_safely_under_later_stages(self):
        last = self.window('cancel')[-1]
        self.assertRegex(last, r'^apps-swapped .*stop=hidden heading=Replacing zeroOS and ZER0… detail='
                         + re.escape(FINISHING) + '$')

    def test_transport_cancel_reaches_the_issuer_once_before_the_app_move_and_never_after(self):
        good, sent, _ = self.outer('update-cancel')
        self.assertEqual(good.returncode, 0, good.stderr)
        self.assertEqual(good.stdout, b'1,2,8,3,16,17,open=1,cancel=1,35,40,|The update was cancelled|restored|finishing=0')
        self.assertEqual(sent, b'progress\n' + FRAME + b'|--finder-update|\x01')
        late, sent, _ = self.outer('update-late-cancel')
        self.assertEqual(late.returncode, 0, late.stderr)
        self.assertEqual(late.stdout, b'16,22,23,open=0,cancel=0,24,25,26,27,28,29,30,|zeroOS was updated|updated|finishing=1')
        self.assertEqual(sent, b'progress\n' + FRAME + b'|--finder-update|')

    # Outcomes.

    def test_each_exit_status_maps_to_its_text(self):
        apps, _, _, _ = route()
        self.assertEqual((apps.DONE, apps.RESTORED, apps.RECOVERY_REQUIRED, apps.NOT_CHANGED, apps.FOREIGN_RECOVERY),
                         (0, 3, 4, 76, 5))
        for (status, cancelled), row in RESULTS.items():
            with self.subTest(status=status, cancelled=cancelled):
                shown = self.client('update-result', str(status), '1' if cancelled else '0').stdout.decode()
                self.assertEqual(shown, '|'.join(row))
        # The gate's cap texts (status 76) and the other installer's name (status 5) are the issuer's own strings.
        for state, text in apps.TEXTS.items():
            with self.subTest(state=state):
                shown = self.client('update-result', '76', '0', data=wire(state)).stdout.decode().split('|')
                self.assertEqual(shown[1:], [text, 'unchanged'])
                for status in ('0', '3', '4', '5'):
                    self.assertEqual(self.client('update-result', status, '0', data=wire(state)).stdout.decode(),
                                     '|'.join(UNKNOWN))
        name = '0.1.0 (build 69205)'
        shown = self.client('update-result', '5', '0', data=wire('foreign-recovery', name)).stdout.decode()
        self.assertEqual(shown, 'Another installer started this update|%s|-' % apps.foreign_recovery_message(name))
        for status, raw in (('5', b''), ('1', b''), ('2', b''), ('9', b''), ('-1', b''), ('0', wire('in-use')),
                            ('76', b'{'), ('76', wire('in-use')*2), ('3', b'\x10')):
            with self.subTest(status=status, raw=raw):
                self.assertEqual(self.client('update-result', status, '0', data=raw).stdout.decode(), '|'.join(UNKNOWN))

    def test_window_ends_with_done_only_when_a_version_is_selected_and_clean(self):
        lines = self.window('results')
        rows = dict(zip(lines[0::2], lines[1::2]))
        self.assertEqual(len(rows), 8, lines)
        expected = {
            'status-0-plain': ('zeroOS was updated', OPEN, True),
            'status-3-plain': ('The update was undone', RESULTS[(3, False)][1], True),
            'status-3-cancelled': ('The update was cancelled', RESULTS[(3, True)][1], True),
            'status-4-plain': (*RESULTS[(4, False)][:2], False),
            'status-76-plain': (*RESULTS[(76, False)][:2], False),
            'status-76-plain-line': ('zeroOS is still closing', route()[0].STILL_CLOSING, False),
            'status-5-plain': ('Another installer started this update',
                               route()[0].foreign_recovery_message('1.2.0 (build 131)'), False),
            'status-9-plain': (*UNKNOWN[:2], False)}
        seen = {}
        for line, close in rows.items():
            label = line.split(' ', 1)[0]
            label = label + '-line' if label in seen else label
            seen[label] = (line, close)
        self.assertEqual(set(seen), set(expected))
        for label, (title, detail, done) in expected.items():
            with self.subTest(label=label):
                line, close = seen[label]
                self.assertEqual(close, 'close=enabled')
                tail = 'heading=%s detail=%s' % (title, detail)
                self.assertTrue(line.endswith(tail), line)
                if done:
                    self.assertIn('install=shown:Done check=hidden', line)
                elif label.startswith('status-76'):
                    # Nothing was changed: the texts say "click Update again", so the same button is offered again.
                    self.assertIn('install=shown:Update check=shown:enabled', line)
                else:
                    self.assertIn('install=hidden:', line)
                    self.assertIn('check=shown:enabled', line)
                self.assertIn('stop=hidden', line)

    def test_stage_labels_cover_exactly_the_existing_stage_names(self):
        _, _, progress, _ = route()
        labels = dict(line.split('=', 1) for line in self.client('update-labels').stdout.decode().splitlines())
        names = {code: stage for stage, code in progress.APPS_UPDATE_STAGE_CODES.items()}
        names[progress.CANCEL_ACCEPTED_CODE] = 'cancel-accepted'
        self.assertEqual(set(map(int, labels)), set(names))
        self.assertNotIn(progress.FINISHING_SAFELY_CODE, set(map(int, labels)))
        self.assertFalse(set(range(1, 9)) & set(map(int, labels)))
        self.assertEqual(set(labels.values()), {
            'Checking free space…', 'Making sure zeroOS is closed…', 'Copying the new version…',
            'Replacing zeroOS and ZER0…', 'Checking the new version…', 'Finishing the update…',
            'Restoring the previous version…', 'Stopping the update…', 'Cancelling the update…'})

    # The runner and the route.

    def test_transport_sends_only_the_fixed_update_frame_to_its_verified_child_and_shows_every_stage(self):
        done, sent, _ = self.outer('update-done')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, b'1,2,8,3,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,'
                                      b'|zeroOS was updated|updated|finishing=0')
        self.assertEqual(sent, b'progress\n' + FRAME + b'|--finder-update|')
        refused, sent, _ = self.outer('update-unverified')
        self.assertEqual(refused.returncode, 0, refused.stderr)
        self.assertEqual(refused.stdout, b'|The update result could not be read|-|finishing=0')
        self.assertIn(sent, (None, b'|--finder-update'))

    def test_transport_shows_the_closed_reply_line_and_refuses_anything_else(self):
        for mode, shown in (('update-refused', b'1,2,8,|zeroOS is still closing|unchanged|finishing=0'),
                            ('update-foreign', b'|Another installer started this update|-|finishing=0'),
                            ('update-restored', b'16,17,18,19,20,21,22,23,24,25,31,32,33,34,'
                                                b'|The update was undone|restored|finishing=0'),
                            ('update-garbage', b'1,|The update result could not be read|-|finishing=0'),
                            ('update-trailing', b'|The update result could not be read|-|finishing=0')):
            with self.subTest(mode=mode):
                result, sent, _ = self.outer(mode)
                self.assertEqual((result.returncode, result.stdout), (0, shown), result.stderr)
                self.assertEqual(sent, b'progress\n' + FRAME + b'|--finder-update|')

    def test_native_update_frame_reaches_the_sealed_issuer_route(self):
        # Route level: the real embedded issuer program, given the native frame, runs --finder-update; without
        # verified release members it refuses before any effect (76) and the window says nothing was changed.
        self.assertEqual(self.client('update-request').stdout, FRAME)
        builder = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))
        program = builder['_payload'](ROOT, qualification=False, unified_official=True)
        for request, status in ((b'progress\n' + FRAME, 76), (FRAME, 76)):
            with self.subTest(request=request):
                child = subprocess.run(['/usr/bin/python3', '-I', '-B', '-S', '-c', program, '--finder-update'],
                                       input=request, capture_output=True, timeout=10)
                self.assertEqual((child.returncode, child.stdout), (status, b''))
                shown = self.client('update-result', str(child.returncode), '0', data=child.stdout).stdout.decode()
                self.assertEqual(shown, '|'.join(RESULTS[(76, False)]))
        # The issuer's frame and the native one are the same bytes.
        source = (ROOT/'scripts/installer_unified_entry.py').read_text()
        self.assertIn("'--finder-update': b'zeroos-finder-update/1\\n'", source)
        # Approval kind 3 is the Update approval the route asks for (InstallerEntryActions.h).
        actions = (NATIVE/'InstallerEntryActions.h').read_text()
        self.assertIn('InstallerFreshApproveUpdate = 3', actions)
        self.assertIn('{ "--finder-update", InstallerEntryLegacyUpdate | InstallerEntryUnifiedOfficial }', actions)

    def test_unqualified_presenter_never_starts_the_update_route(self):
        import json
        from installer_public_signing import public_signing_line
        from installer_signing_trust import official_requirement
        signing = runpy.run_path(str(ROOT/'scripts/installer-public-native-trust.test.py'))['signing']()
        with tempfile.TemporaryDirectory(dir=self.temp.name) as temporary:
            root = Path(temporary).resolve()
            app = root/'Install zeroOS.app'
            executable = app/'Contents/MacOS/zeroos-installer'
            executable.parent.mkdir(parents=True)
            (app/'Contents/Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier': 'local.fixture.update-probe', 'CFBundlePackageType': 'APPL',
                'CFBundleExecutable': 'zeroos-installer', 'CFBundleVersion': '1'}))
            expected = public_signing_line(signing)
            (root/'InstallerOuterBuild.h').write_text(''.join('#define ZO_'+role.upper()+'_ROLE '+
                json.dumps(official_requirement(expected, role))+'\n' for role in ('outer', 'carrier', 'issuer')))
            probe = root/'headless.m'
            probe.write_text('#import "InstallerPublicPresenter.h"\n#import "InstallerPublicCheck.h"\n'
                'int main(void) { @autoreleasepool { ZOInstallerUpdateCancel *cancel = [ZOInstallerUpdateCancel new];'
                ' NSDictionary *r = ZOOfficialFinderUpdate(nil, cancel);'
                ' return [r[@"title"] isEqual:@"The update result could not be read"] && !cancel.open'
                ' && ![cancel requestCancel] ? 0 : 1; } }\n')
            import shlex
            sentinel = root/'unexpected-launch'
            child = app/'Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
            child.parent.mkdir(parents=True)
            child.write_text('#!/bin/sh\n: > '+shlex.quote(str(sentinel))+'\nexit 0\n')
            child.chmod(0o755)
            subprocess.run(['/usr/bin/xcrun', 'clang', '-fobjc-arc', '-fblocks', '-I', root, '-I', NATIVE, probe,
                            NATIVE/'InstallerPublicPresenter.m', HEADER.with_suffix('.m'), '-framework', 'Foundation',
                            '-framework', 'Security', '-Wno-incompatible-pointer-types', '-o', executable],
                           capture_output=True, check=True, timeout=60)
            result = subprocess.run([executable], capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(sentinel.exists())

    def test_no_force_quit_in_the_update_runner_presenter_or_window(self):
        regions = []
        for name, marker in (('InstallerPublicCheck.m', 'update runner'), ('InstallerPublicPresenter.m', 'update action'),
                             ('InstallerPublicOuter.m', 'update window')):
            source = (NATIVE/name).read_text()
            begin = '// 205 S3 B4b %s: begin' % marker
            end = '// 205 S3 B4b %s: end' % marker
            self.assertEqual(source.count(begin), 1, name)
            self.assertEqual(source.count(end), 1, name)
            regions.append(source[source.index(begin):source.index(end)])
        for region in regions:
            for token in ('forceTerminate', 'terminate', 'kill(', 'killpg', 'SIGKILL', 'SIGTERM', 'signal(',
                          'stopCheck(', 'NSRunningApplication', 'zeroos_installer_request_quit'):
                self.assertNotIn(token, region)
            self.assertIsNone(re.search(r'\bkill\b', region))
        # After the request frame the runner gives up the pre-request cleanup (it owns no kill path any more).
        runner = regions[0][regions[0].index('static NSDictionary *awaitUpdate('):]
        self.assertLess(runner.index('*owned = -1;'), runner.index('waitForUpdate('))
        exchange = (NATIVE/'InstallerPublicCheck.m').read_text()
        exchange = exchange[exchange.index('static NSDictionary *exchange('):]
        # The Update branch leaves the shared exchange right after the complete frame was written.
        self.assertLess(exchange.index('write(fd, request.bytes'), exchange.index('return awaitUpdate(&owned'))
        self.assertLess(exchange.index('return awaitUpdate(&owned'), exchange.index('if (installing)'))

    # L247 (Owner, 7 Dec 2026), lead 26 decisions (2) and (3).
    def test_a_completed_installation_ends_with_done_and_offers_no_open_button(self):
        outer = (NATIVE/'InstallerPublicOuter.m').read_text()
        completed = outer[outer.index('- (void)showCompletedInstallation {'):outer.index('// 205 S3 B4b update window: begin')]
        self.assertIn('ZOInstallerInstalledDisplay()', completed)
        self.assertIn('[self showDone];', completed)
        self.assertIn('self.install.title = @"Done";', completed)
        self.assertIn('self.check.hidden = YES;', completed)
        # Every title the window's buttons can show: the action button, Check and the Update's Cancel.
        titles = {text for line in re.findall(r'self\.(?:install|check|stop)\.title = [^;]*;', outer)
                  for text in re.findall(r'@"([^"]+)"', line)}
        titles |= set(re.findall(r'buttonWithTitle:@"([^"]+)"', outer))
        # Gate 2026-12-07-205-installer-remove §7 adds the one Remove button; the 206 amendment of
        # gate 2026-12-07-205-install-cancel §10 adds Try Again after a dismissed approval or a failed step.
        self.assertEqual(titles, {'Check', 'Install', 'Update', 'Finish', 'Done', 'Cancel', 'Remove', 'Try Again'})
        for name in ('InstallerPublicOuter.m', 'InstallerPublicPresenter.m', 'InstallerPublicCheck.m'):
            source = (NATIVE/name).read_text()
            with self.subTest(name=name):
                for token in ('NSWorkspace', 'openApplication', 'launchApplication', 'openURL', '"/usr/bin/open"'):
                    self.assertNotIn(token, source)

    def test_the_apps_skip_only_their_own_confirmation_for_the_installers_quit_request(self):
        quit_source = ROOT/'native/zer0/InstallerQuitRequest.swift'
        controller_source = NATIVE/'InstallerQuitRequirement.swift'
        binary = Path(self.temp.name)/'installer-quit-request'
        with tempfile.TemporaryDirectory(dir=self.temp.name) as scratch:
            main = Path(scratch)/'main.swift'
            shutil.copyfile(ROOT/'native/zer0/tests/InstallerQuitRequestTests.swift', main)
            built = subprocess.run(['/usr/bin/xcrun', 'swiftc', '-swift-version', '5', '-target', 'arm64-apple-macos13.0',
                                    '-module-cache-path', str(Path(scratch)/'cache'), str(main), str(quit_source),
                                    str(controller_source),
                                    '-o', str(binary)], capture_output=True, timeout=180)
            self.assertEqual(built.returncode, 0, built.stderr.decode(errors='replace'))
        ran = subprocess.run([str(binary)], capture_output=True, timeout=30)
        self.assertEqual(ran.returncode, 0, ran.stderr.decode(errors='replace'))
        self.assertEqual(ran.stdout, b'installer-quit-request: 8 checks passed\n')
        # The sender the apps accept is the issuer that sends the quit request (InstallerEntry.m): both apps require
        # exactly the issuer's own official requirement, with their own team. That request stays the standard one:
        # terminate, never forceTerminate or a signal.
        entry = (NATIVE/'InstallerEntry.m').read_text()
        define = entry[entry.index('#define INSTALLER_OFFICIAL_REQUIREMENT '):]
        define = define[:define.index('\n\n')]
        issuer = ''.join(json.loads(part) for part in re.findall(r'"(?:[^"\\]|\\.)*"', define.replace('" INSTALLER_OFFICIAL_TEAM "', 'TEAM')))
        self.assertTrue(issuer.startswith('identifier "local.zeroos.installer.entry" and anchor apple generic'), issuer)
        self.assertTrue(issuer.endswith('certificate leaf[subject.OU] = "TEAM"'), issuer)
        controller = controller_source.read_text()
        body = controller[controller.index('return "identifier'):controller.index('\n    }', controller.index('return "identifier'))]
        body = body.replace('\\(issuerIdentifier)', 'local.zeroos.installer.entry').replace('\\(team)', 'TEAM')
        self.assertEqual(''.join(json.loads(part) for part in re.findall(r'"(?:[^"\\]|\\.)*"', body)), issuer)
        profile = (ROOT/'native/zer0/PreviewProfile.swift').read_text()
        release = profile[profile.index('#if ZEROOS_RELEASE_TEAM && !ZEROOS_PREVIEW'):profile.index('#else', profile.index('#if ZEROOS_RELEASE_TEAM'))]
        plain = profile[profile.index('#else', profile.index('#if ZEROOS_RELEASE_TEAM')):profile.index('#endif', profile.index('#if ZEROOS_RELEASE_TEAM'))]
        zer0_text = re.search(r'static var installerQuitRequirement:String\? \{ (".*") \}\n', release).group(1)
        self.assertEqual(json.loads(zer0_text.replace('\\(ZER0ReleaseSigning.team)', 'TEAM')), issuer)
        self.assertIn('static var installerQuitRequirement:String? { nil }\n', plain)  # development and preview ZER0
        self.assertEqual(profile.count('installerQuitRequirement'), 2)
        request = entry[entry.index('int zeroos_installer_request_quit(int role) {'):entry.index('// 205 S3 B4c (a) quit request: end')]
        self.assertIn('[application terminate]', request)
        self.assertNotIn('forceTerminate', entry)
        swift = quit_source.read_text() + controller
        for token in ('forceTerminate', 'terminate(', 'kill(', 'exit(', 'NSApp.reply'):
            self.assertNotIn(token, swift)
        # zeroOS: only the "Quit zeroOS?" alert is skipped; the same awaited graceful shutdown, with its Chat confirm.
        app = (NATIVE/'ControllerApp.swift').read_text()
        should = app[app.index('func applicationShouldTerminate('):]
        skip = 'if !InstallerQuitRequest.current(requirement:InstallerQuitRequest.controllerRequirement()) {'
        self.assertEqual(app.count('InstallerQuitRequest'), 2)
        self.assertEqual(should.count(skip), 1)
        self.assertLess(should.index('guard host.quitNeedsShutdown else{return .terminateNow}'), should.index(skip))
        self.assertLess(should.index(skip), should.index('alert.messageText="Quit zeroOS?"'))
        self.assertLess(should.index('guard alert.runModal() == .alertSecondButtonReturn else{return .terminateCancel}\n        }\n        quitPending=true'),
                        should.index('let settled=await host.shutdown(confirmChat:ControllerWindow.confirmChatShutdown)'))
        # ZER0: the same quit path, only the "Quit ZER0?" alert is skipped.
        zer0 = (ROOT/'native/zer0/ZER0App.swift').read_text()
        self.assertIn('if flags.any && !InstallerQuitRequest.current(requirement:PreviewProfile.installerQuitRequirement) {', zer0)
        self.assertEqual(zer0.count('InstallerQuitRequest'), 1)
        for builder, entry_name in ((ROOT/'native/zeroos/build-paired.py', "'native/zer0/InstallerQuitRequest.swift'"),
                                    (ROOT/'native/zer0/build-release.py', "'InstallerQuitRequest.swift'"),
                                    (ROOT/'native/zer0/build-dev.py', "'InstallerQuitRequest.swift'")):
            self.assertEqual(builder.read_text().count(entry_name), 1, builder.name)
        # The zeroOS requirement is built into zeroOS only; ZER0 gets its own from PreviewProfile.
        self.assertEqual((ROOT/'native/zeroos/build-paired.py').read_text().count("'native/zeroos/InstallerQuitRequirement.swift'"), 1)
        for builder in ('build-release.py', 'build-dev.py'):
            self.assertNotIn('InstallerQuitRequirement', (ROOT/'native/zer0'/builder).read_text())


if __name__ == '__main__':
    unittest.main()
