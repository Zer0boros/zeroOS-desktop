"""F6 (gate 2026-12-07-205-install-cancel §4.4, §7, §8 n1-n6) and its 206 amendment (§10; Owner L299, L301): the
native Install Cancel and Quit, without a GUI.

Before stage 5 ("Installing the apps and runtime…") one click on Cancel cancels at once, with no question; Quit does
exactly the same. From stage 5 Cancel is greyed out (shown, never hidden) with no text, Quit is greyed out too, no
byte is sent and the install always finishes. Quit comes back when the action ends. Finish and Remove show the
same greyed Cancel and greyed Quit. Screens show one title and no detail (L291 e).
The window is compiled for real and never shown (activation policy Prohibited, no orderFront).
"""
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT/'native/zeroos'
HEADER = NATIVE/'InstallerPublicCheck.h'
FRAME = b'progress\nzeroos-finder-install/1\n'
LABELS = {1: 'Verifying the package…', 2: 'Checking this computer…', 3: 'Waiting for your approval…',
          4: 'Preparing your workspace…', 5: 'Installing the apps and runtime…', 6: 'Verifying installation…',
          7: 'Verifying the approved package…', 8: 'Checking runtime requirements…'}
BUSY = 'check=shown:disabled action=hidden:Install'
INSTALLED = 'heading=zeroOS is installed detail='
OPEN = 'stop=shown:Cancel:enabled quit=enabled'
GREY = 'stop=shown:Cancel:disabled quit=disabled'
IDLE = 'stop=hidden quit=enabled'


class PublicInstallCancelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='zeroos-public-install-cancel-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.binaries = {}

    def build(self, name, source, framework):
        if name not in self.binaries:
            output = Path(self.temp.name)/name
            result = subprocess.run(['/usr/bin/xcrun', 'clang', '-Wall', '-Werror', '-fobjc-arc', '-fblocks',
                                     '-I', str(NATIVE), str(source), str(HEADER.with_suffix('.m')),
                                     '-framework', framework, '-o', str(output)], capture_output=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            self.binaries[name] = output
        return self.binaries[name]

    def client(self, *args):
        binary = self.build('install-client', NATIVE/'tests/InstallerPublicInstallCancelTests.m', 'Foundation')
        return subprocess.run([str(binary), *args], capture_output=True, timeout=10).stdout.decode()

    def window(self, mode):
        binary = self.build('install-window', NATIVE/'tests/InstallerPublicInstallCancelWindowTests.m', 'AppKit')
        result = subprocess.run([str(binary), mode], capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
        return result.stdout.decode().splitlines()

    def outer(self, mode):
        """The outer runner and its fixture issuer, both this binary, in an Install zeroOS.app layout."""
        client = self.build('install-client', NATIVE/'tests/InstallerPublicInstallCancelTests.m', 'Foundation')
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
                'CFBundleIdentifier': 'local.fixture.install-outer', 'CFBundlePackageType': 'APPL',
                'CFBundleExecutable': 'zeroos-installer', 'CFBundleVersion': '1'}))
        with tempfile.TemporaryDirectory(dir=self.temp.name) as scratch:
            capture = Path(scratch)/'input'
            (root.parent/'fixture.plist').write_bytes(plistlib.dumps({'mode': mode, 'capture': str(capture)}))
            result = subprocess.run([str(outer), 'transport', mode, str(capture)], capture_output=True, timeout=15)
            return result, capture.read_bytes() if capture.exists() else None

    # n1: the control by stage.

    def test_install_window_greys_cancel_and_quit_from_stage_five_without_text(self):
        lines = self.window('stages')
        self.assertEqual(lines[0], 'ready %s check=shown:enabled action=shown:Install heading=Install zeroOS detail=' % IDLE)
        self.assertEqual(lines[1], 'clicked %s %s heading=Preparing to install… detail=' % (OPEN, BUSY))
        for row, code in zip(lines[2:8], (1, 2, 8, 3, 7, 4)):
            self.assertEqual(row, 'stage-%d %s %s heading=%s detail=' % (code, OPEN, BUSY, LABELS[code]))
        self.assertEqual(lines[8], 'stage-5 %s %s heading=%s detail=' % (GREY, BUSY, LABELS[5]))
        self.assertEqual(lines[9], 'stage-6 %s %s heading=%s detail=' % (GREY, BUSY, LABELS[6]))
        self.assertEqual(lines[10], 'done %s check=hidden:disabled action=shown:Done %s' % (IDLE, INSTALLED))
        self.assertEqual(lines[11], 'installs=1 checks=0 sent=-')
        self.assertEqual(len(lines), 12, lines)

    def test_install_progress_tracks_copying_then_checks_and_hides_at_done(self):
        self.assertEqual(self.window('copy-progress'), [])

    def test_no_question_no_stop_and_no_too_late_text_remain(self):
        outer = (NATIVE/'InstallerPublicOuter.m').read_text()
        check = (NATIVE/'InstallerPublicCheck.m').read_text()
        header = HEADER.read_text()
        window = outer[outer.index('// F6 install cancel window: begin'):outer.index('// F6 install cancel window: end')]
        for word in ('NSAlert', 'runModal', 'confirmInstallCancel', 'tellWait'):
            self.assertNotIn(word, window)
            self.assertNotIn(word, outer[outer.index('- (NSApplicationTerminateReply)applicationShouldTerminate:'):])
        for text in ('Stop Installation', 'Stop the installation', 'Stopping the installation', 'too late to undo',
                     'is finishing.', 'almost installed', 'Wait until', 'too late to cancel', 'longer than 30 seconds'):
            for name, source in (('outer', outer), ('check', check), ('header', header)):
                # The Update view (switched off, unchanged in 206) keeps its own line.
                rest = source.replace('@"It is too late to cancel. The update is finishing safely."', '')
                self.assertNotIn(text, rest, (name, text))

    def test_quit_is_one_menu_item_with_command_q_validated_by_the_window(self):
        self.assertEqual(self.window('menu'),
                         ['title=Quit Install zeroOS key=q modifiers=1048576 target=1 action=quit: in-menu=1'])

    # n2: Cancel and Quit.

    def test_cancel_before_stage_five_is_one_click_and_sends_one_byte(self):
        lines = self.window('cancel')
        cancelling = '%s %s heading=Cancelling the installation… detail=' % (GREY, BUSY)
        self.assertEqual(lines, [
            'clicked sent=01 requested=1',
            'cancelling ' + cancelling,
            'again sent=-',
            'accepted ' + cancelling,
            'outcome %s check=shown:enabled action=shown:Install heading=The installation was cancelled detail=' % IDLE,
            'installs=1 checks=0'])

    def test_greyed_cancel_from_stage_five_sends_nothing_and_the_install_finishes(self):
        lines = self.window('past-undo')
        self.assertEqual(lines, [
            'past-undo %s %s heading=%s detail=' % (GREY, BUSY, LABELS[5]),
            'clicked sent=- requested=0 direct=0',
            'after-click %s %s heading=%s detail=' % (GREY, BUSY, LABELS[5]),
            'verifying %s %s heading=%s detail=' % (GREY, BUSY, LABELS[6]),
            'done %s check=hidden:disabled action=shown:Done %s' % (IDLE, INSTALLED),
            'checks=0'])

    def test_a_cancel_that_crosses_stage_five_shows_the_stages_and_installs(self):
        self.assertEqual(self.window('race'), [
            'clicked sent=01',
            'stage-5 %s %s heading=%s detail=' % (GREY, BUSY, LABELS[5]),
            'done %s check=hidden:disabled action=shown:Done %s' % (IDLE, INSTALLED)])

    def test_quit_cancels_before_stage_five_and_is_greyed_while_cancel_is(self):
        self.assertEqual(self.window('quit'), [
            'idle quit=enabled reply=1',
            'before quit=enabled',
            'quit-cancel reply=0 sent=01 requested=1',
            'cancelling %s %s heading=Cancelling the installation… detail=' % (GREY, BUSY),
            'quit-again reply=0 sent=-',
            # Lead decision on Q1 (206): Quit cancels, then closes the installer once the install has stopped.
            'quit-cancelled closed=1',
            'quit-after reply=1',
            # The Cancel button keeps the window open to show the result.
            'button-cancelled closed=0',
            'button-cancelled %s check=shown:enabled action=shown:Install heading=The installation was cancelled detail=' % IDLE,
            # A Quit that raced stage 5: the install finished, and the installer closes.
            'quit-raced closed=1',
            # A Quit whose Cancel did not finish stays open and says what to do.
            'quit-unfinished closed=0',
            'quit-unfinished %s check=shown:enabled action=hidden:Install heading=Cancelling did not finish. Click Check. detail=' % IDLE,
            'quit-past-undo quit=disabled reply=0 sent=- requested=0',
            'past-undo %s %s heading=%s detail=' % (GREY, BUSY, LABELS[5]),
            'quit-verifying quit=disabled reply=0 sent=-',
            'quit-done quit=enabled reply=1',
            'finishing %s check=shown:disabled action=hidden:Finish heading=Finishing the installation… detail=' % GREY,
            'quit-finish reply=0',
            'quit-finished quit=enabled finishes=1',
            'removing %s %s heading=Removing… detail=' % (GREY, BUSY),
            'quit-remove reply=0',
            'quit-removed quit=enabled removes=1'])

    def test_keep_data_install_greys_cancel_and_quit_from_the_start(self):
        # Lead decision on review finding 1 (Owner L299): this route cannot be cancelled at all, so Cancel and
        # Quit are greyed for the whole install with no text, as for Finish. The runner still gets its transport.
        self.maxDiff = None
        self.assertEqual(self.window('keep-data'), [
            'offered %s check=shown:enabled action=shown:Install heading=Install zeroOS. Your data is kept. detail='
            % IDLE,
            'installing %s %s heading=Preparing to install… detail=' % (GREY, BUSY),
            'keep-data click+quit reply=0 sent=- transport=1',
            'still-installing %s %s heading=Preparing to install… detail=' % (GREY, BUSY),
            'done %s check=hidden:disabled action=shown:Done %s' % (IDLE, INSTALLED),
            'keep-data installs=1'])

    def test_fresh_retry_does_not_run_check_and_recovery_offers_are_rechecked(self):
        retry = 'check=shown:enabled action=shown:Try Again'
        failed = ('check=shown:enabled action=hidden:Install '
                  'heading=The installation did not finish. Click Check or visit the zeroOS FAQ on GitHub. detail=')
        self.assertEqual(self.window('retry'), [
            'declined %s %s heading=The installation was not approved. Click Try Again. detail=' % (IDLE, retry),
            'checks=0',
            'declined-other %s %s heading=The installation was not approved. Click Try Again. detail=' % (IDLE, retry),
            'checks=0',
            'refused %s %s' % (IDLE, failed),
            'checks=0',
            'refused-installed %s %s' % (IDLE, failed),
            'checks=0',
            'unknown %s %s' % (IDLE, failed),
            'checks=0',
            'finish-refused %s %s heading=The installation could not be finished. Click Try Again. detail='
            % (IDLE, retry),
            'checks=1',
            'finish-other %s check=shown:enabled action=shown:Install heading=Install zeroOS detail=' % IDLE,
            'checks=1',
            'try-again %s check=shown:disabled action=hidden:Try Again heading=Preparing to install… detail=' % OPEN,
            'installs=1',
            'remove-refused %s %s heading=Removing did not finish. Click Try Again. detail=' % (IDLE, retry),
            'checks=1',
            'remove-other %s check=shown:enabled action=shown:Install heading=Install zeroOS detail=' % IDLE,
            'checks=1'])

    def test_check_required_only_runs_after_the_user_clicks_check(self):
        self.assertEqual(self.window('check-required'), [
            'refused %s check=shown:enabled action=hidden:Install '
            'heading=This computer needs a check before installation. Click Check. detail=' % IDLE,
            'checks=0',
            'checked %s check=shown:enabled action=shown:Finish heading=Finish installing zeroOS detail=' % IDLE,
            'checks=1'])

    # n3: the transport.

    def test_install_transport_keeps_stdin_open_and_sends_one_byte(self):
        result, sent = self.outer('install-cancel')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b'1,2,8,3,7,4,open=1,cancel=1,|status=3|requested=1|accepted=1|finishing=0')
        self.assertEqual(sent, FRAME + b'|--finder-install|\x01')
        # From stage 5 nothing is sent: the issuer finishes the install.
        result, sent = self.outer('install-stop')
        self.assertEqual(result.stdout, b'1,2,8,3,7,4,5,open=0,cancel=0,6,|status=0|requested=0|accepted=0|finishing=1')
        self.assertEqual(sent, FRAME + b'|--finder-install|')
        # None after stage 6.
        result, sent = self.outer('install-late')
        self.assertEqual(result.stdout, b'1,2,8,3,7,4,5,6,open=0,cancel=0,|status=0|requested=0|accepted=0|finishing=1')
        self.assertEqual(sent, FRAME + b'|--finder-install|')
        # None before the frame: the runner withholds the frame; the worker, which owns nothing, sees no request
        # byte and is ended by the existing pre-frame stopCheck (it may record its empty input first).
        result, sent = self.outer('install-withheld')
        self.assertEqual(result.stdout, b'withheld=1,|status=3|requested=1|accepted=0|finishing=0')
        self.assertIn(sent, (None, b'|--finder-install'))

    def test_fresh_only_transport_sends_the_restricted_frame_and_keeps_cancellation(self):
        result, sent = self.outer('fresh-install-cancel')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.endswith(b'|status=3|requested=1|accepted=1|finishing=0'))
        self.assertEqual(sent, b'progress\nzeroos-finder-install-fresh/1\n|--finder-install|\x01')

    def test_cancel_during_verification_settles_without_starting_install(self):
        result, sent = self.outer('fresh-verification-failure')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b'withheld=1,|status=3|requested=1|accepted=0|finishing=0')
        self.assertIn(sent, (None, b'|--finder-install'))

    def test_install_cancel_object_sends_at_most_one_byte_and_none_from_stage_five(self):
        rows = dict(line.split(':', 1) for line in self.client('install-cancel-unit').splitlines())
        self.assertEqual(rows, {
            '': 'open=1 pastUndo=0 finishing=0 first=1 second=0 sent=4601',
            '1,2,8,3': 'open=1 pastUndo=0 finishing=0 first=1 second=0 sent=4601',
            '3,7,4': 'open=1 pastUndo=0 finishing=0 first=1 second=0 sent=4601',
            '4,5': 'open=0 pastUndo=1 finishing=0 first=0 second=0 sent=46',
            '5,6': 'open=0 pastUndo=1 finishing=1 first=0 second=0 sent=46',
            '4,40': 'open=0 pastUndo=0 finishing=0 first=0 second=0 sent=46',
            '6': 'open=0 pastUndo=0 finishing=1 first=0 second=0 sent=46',
            'before-frame': 'withheld=1 frame=0 requested=1 open=0 sent=-'})

    # n4: outcomes.

    def test_install_outcomes_map_to_titles_and_check_buttons(self):
        retry = 'The installation did not finish. Click Try Again.|-|install|-|yes'
        expected = {
            (0, 0, 0): '-|-|-|installed|-',
            (0, 1, 0): '-|-|-|installed|-',
            (3, 1, 1): 'The installation was cancelled|-|install|-|-',
            (3, 1, 0): 'The installation was cancelled|-|install|-|-',
            (3, 0, 0): 'The installation was not approved. Click Try Again.|-|install|-|yes',
            (6, 0, 0): 'The installation stopped before the end. Click Finish.|-|finish|-|-',
            (6, 1, 0): 'The installation stopped before the end. Click Finish.|-|finish|-|-',
            (76, 1, 1): 'Cancelling did not finish. Click Check.|-|-|-|-',
            (76, 1, 0): retry, (76, 0, 0): retry, (-1, 0, 0): retry, (2, 0, 0): retry,
        }
        for row, text in expected.items():
            with self.subTest(row=row):
                self.assertEqual(self.client('install-result', *map(str, row)), text)
        lines = self.window('outcomes')
        rows = dict(zip(lines[0::2], lines[1::2]))
        self.assertEqual(len(rows), 7, lines)
        shown = {line.split(' ', 1)[0]: (line, checks) for line, checks in rows.items()}
        for name in ('status-0-plain-install', 'status-0-cancel-install'):
            self.assertTrue(shown[name][0].endswith('action=shown:Done ' + INSTALLED), shown[name][0])
        self.assertTrue(shown['status-3-cancel-install'][0].endswith(
            'action=shown:Install heading=The installation was cancelled detail='))
        self.assertTrue(shown['status-3-cancel-none'][0].endswith(
            'action=shown:Install heading=The installation was cancelled detail='))
        for name in ('status-6-plain-finish', 'status-6-plain-install'):
            self.assertTrue(shown[name][0].endswith(
                'action=hidden:Install heading=The installation stopped before the end. Click Check to finish. detail='))
        self.assertTrue(shown['status-76-cancel-install'][0].endswith(
            'heading=Cancelling did not finish. Click Check. detail='))
        self.assertEqual({name: checks for name, (_, checks) in shown.items()}, {
            'status-0-plain-install': 'checks=0', 'status-0-cancel-install': 'checks=0',
            'status-3-cancel-install': 'checks=0', 'status-3-cancel-none': 'checks=0',
            'status-6-plain-finish': 'checks=0', 'status-6-plain-install': 'checks=0',
            'status-76-cancel-install': 'checks=0'})
        withheld = self.window('withheld')
        self.assertEqual(withheld, [
            'before-frame %s %s heading=Preparing to install… detail=' % (OPEN, BUSY),
            'withheld requested=1',
            'outcome %s check=shown:enabled action=shown:Install heading=The installation was cancelled detail=' % IDLE])

    # n5: the stage cap and unknown bytes.

    def test_install_stage_cap_and_unknown_bytes(self):
        result, _ = self.outer('install-flood')
        shown, status = result.stdout.decode().split('|', 1)
        codes = [int(code) for code in shown.rstrip(',').split(',')]
        # Byte 40 and stage bytes share the cap of 32; only stage bytes 1-8 are shown; unknown bytes are ignored.
        self.assertEqual(codes, [1, 2, 3, 4, 5, 6, 7, 8] * 3 + [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(status, 'status=76|requested=0|accepted=1|finishing=1')

    # n6: nothing in the Install Cancel path kills the worker.

    def test_no_kill_in_the_install_cancel_path(self):
        check = (NATIVE/'InstallerPublicCheck.m').read_text()
        outer = (NATIVE/'InstallerPublicOuter.m').read_text()
        regions = [
            check[check.index('// F6 install cancel: begin'):check.index('// F6 install cancel: end')],
            check[check.index('static pid_t waitForInstall('):check.index('static BOOL waitForCheck(')],
            check[check.index('        if (installCancel) {'):check.index('        if (write(fd, request.bytes,')],
            check[check.index('int ZOInstallerExchangePublicInstallStatus('):check.index('BOOL ZOInstallerExchangePublicFinish(')],
            outer[outer.index('// F6 install cancel window: begin'):outer.index('// F6 install cancel window: end')],
            outer[outer.index('- (void)install:(id)sender {'):outer.index('// F6 install cancel window: begin')],
            outer[outer.index('- (NSApplicationTerminateReply)applicationShouldTerminate:'):outer.index('@end\n\nint main(')],
        ]
        for region in regions:
            for word in ('kill(', 'killpg', 'SIGKILL', 'SIGTERM', 'forceTerminate', 'terminate:', 'stopCheck('):
                self.assertNotIn(word, region)
        # Listed and allowed: the pre-frame stopCheck (the worker owns nothing before the frame) and Setup's own
        # process-group retirement in the issuer (installer_fresh.run_setup_child).
        self.assertEqual(check.count('(void)kill(owned, SIGKILL);'), 1)
        self.assertIn('stopCheck(owned);', check[check.index('    } @finally {'):])


if __name__ == '__main__':
    unittest.main()
