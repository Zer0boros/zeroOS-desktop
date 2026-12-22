"""Public Check exercises native wire bytes against the real embedded issuer program."""
from pathlib import Path
import os
import runpy
import plistlib
import shutil
import time
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
HEADER = ROOT/'native/zeroos/InstallerPublicCheck.h'
REFUSAL = b'{"protocol":1,"state":"delivery-unverified"}\n'
# 206 (Owner L310): errors the installer cannot fix point to the FAQ on the zeroOS GitHub page (no URL yet).
FAQ = ' See the zeroOS FAQ on GitHub.'
# 206 (Owner L291 e, L299): every Check row is one short title and no detail. The Owner previews these.
TITLES = {
    'check-install': 'Install zeroOS',
    'check-install-keep-data': 'Install zeroOS. Your data is kept.',
    'install-record-missing': 'Finish installing zeroOS',
    'delivery-unverified': 'This installer could not be verified. Download the installer again.',
    'earlier-installation': 'A folder named ZeroOS is already in your home folder. Move or rename it, then click Check.',
    'earlier-files': 'Files from an earlier zeroOS are still here.' + FAQ,
    'check-update': 'zeroOS is installed',
    'installer-does-not-match': 'This installer does not match the zeroOS on this computer. Download the latest installer.',
    'start-unverified': 'The installer could not check the zeroOS on this computer. Click Check to try again.',
    'finder-busy': 'Another installer is running. Click Check when it is done.',
    'recovery-required': 'An earlier installation or update did not finish.' + FAQ,
    'fenced': 'An installation was interrupted. Follow the install guide on the zeroOS GitHub page.',
    'check-apps-update': 'An update to zeroOS is available',
    'up-to-date': 'zeroOS is up to date',
    'installed-newer': 'A newer zeroOS is already installed. You can close this installer.',
    'start-unsupported': 'This installer cannot update this zeroOS.' + FAQ,
    'selection-changed': 'The zeroOS data folder or drive has changed.' + FAQ,
    'installation-in-use': 'zeroOS is open. Quit zeroOS, then click Check.',
    'check-apps-update-running': 'An update to zeroOS is available',
    'check-again': 'zeroOS could not be checked. Quit zeroOS, then click Check.',
    'update-interrupted': 'An update was interrupted. Click Update to finish it.',
    'platform-unsupported': 'zeroOS cannot run on this computer. Use a computer with Apple silicon and macOS 26.2 or later.',
    'inspection-unavailable': 'The installer could not check this computer. Click Check to try again.',
    'setup-interrupted': 'An earlier installation did not finish.' + FAQ,
    'leftover-runtime': 'Parts of an earlier zeroOS are still here.' + FAQ,
    'install-fence-remains': 'An earlier installation did not finish.' + FAQ,
    'destination-unsupported': 'zeroOS can only be installed in the Applications folder.' + FAQ,
    'destination-not-writable': ('This computer account cannot add apps to the Applications folder. '
                                 'Sign in with an administrator account, then click Check.'),
    'partial-install': 'zeroOS or ZER0 is missing.' + FAQ,
    'another-login': 'zeroOS on this computer belongs to another computer account. Sign in to that computer account and click Check.',
    'enrollment-missing': 'This installer cannot recognize the zeroOS on this computer.' + FAQ,
    'ports-in-use': 'Another app is using a network port zeroOS needs. Quit that app, then click Check.',
    'installation-changed': 'zeroOS on this computer was changed.' + FAQ,
    'record-damaged': 'The zeroOS installation record is damaged.' + FAQ,
}
UNAVAILABLE = 'The installer could not read the check. Click Check to try again.'
# Lead decision (206 Q3, Owner rule L306): every error says what to do. These rows offer or report, not refuse.
NOT_ERRORS = {'check-install', 'check-install-keep-data', 'install-record-missing', 'check-update',
              'check-apps-update', 'check-apps-update-running', 'up-to-date'}
WHAT_TO_DO = ('Click ', 'Quit ', 'Sign in ', 'Follow ', 'Download ', 'See the zeroOS FAQ', 'Use ', 'You can close ',
              'Remove ', 'Connect ', 'Move ')


class PublicFinderCheckTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        builder = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))
        cls.program = builder['_payload'](ROOT, qualification=False, unified_official=True)
        cls.temp = tempfile.TemporaryDirectory(prefix='zeroos-finder-wire-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.client = Path(cls.temp.name)/'client'
        cls.built = False

    def worker(self, data, *args, program=None):
        return subprocess.run(['/usr/bin/python3', '-I', '-B', '-S', '-c', program or self.program, *args],
            input=data, capture_output=True, timeout=5)

    def client_run(self, *args, data=b''):
        if not type(self).built:
            source = ROOT/'native/zeroos/tests/InstallerPublicCheckTests.m'
            # The 205 switch ships Update off; the test-only compile seam keeps the Update rows covered for 206
            # (scripts/installer-update-switch.test.py checks the default OFF build).
            result = subprocess.run(['/usr/bin/xcrun','clang','-Wall','-Werror','-fobjc-arc','-DZO_APPS_UPDATE_ENABLED=1',
                '-I',str(HEADER.parent),str(source),str(HEADER.with_suffix('.m')),'-framework','Foundation','-o',str(self.client)],
                capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            type(self).built = True
        return subprocess.run([str(self.client), *args], input=data, capture_output=True, timeout=5)

    def outer_fixture(self, mode):
        self.client_run('request')
        root = Path(self.temp.name)/'Install zeroOS.app'
        outer = root/'Contents/MacOS/zeroos-installer'
        nested = root/'Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
        if not outer.exists():
            outer.parent.mkdir(parents=True)
            nested.parent.mkdir(parents=True)
            shutil.copyfile(self.client, outer)
            shutil.copyfile(self.client, nested)
            outer.chmod(0o700)
            nested.chmod(0o700)
            (root/'Contents/Info.plist').write_bytes(plistlib.dumps({
                'CFBundleIdentifier':'local.fixture.check-outer', 'CFBundlePackageType':'APPL',
                'CFBundleExecutable':'zeroos-installer', 'CFBundleVersion':'1'}))
        # Capture what the child actually saw, including EOF on a refused peer.
        with tempfile.TemporaryDirectory(dir=self.temp.name) as tmp:
            capture = Path(tmp)/'input'
            (root.parent/'fixture.plist').write_bytes(plistlib.dumps({'mode':mode,'capture':str(capture)}))
            started = time.monotonic()
            result = subprocess.run([str(outer),'transport',mode,str(capture)], capture_output=True, timeout=9,
                env={**os.environ,'ZEROOS_CHECK_ENTRY':str(outer)})
            return result, capture.read_bytes() if capture.exists() else None, time.monotonic()-started

    def test_existing_install_files_have_an_action_free_message(self):
        import json
        from dataclasses import replace
        from installer_public_chooser import AppPair, CheckResult, InstallFence, InstallerObservations, choose_check
        observation = InstallerObservations(delivery_verified=True, platform_supported=True, finder_busy=False,
            install_fence=InstallFence.ABSENT, pending_recovery=False, applications_path='/Applications',
            destination_writable=True, app_pair=AppPair.ABSENT, apps_owner=None, has_installation_record=False,
            has_local_workspace=False, has_runtime_or_history=True, ports_free=None)
        result = choose_check(observation)
        wire = (json.dumps({'protocol': 1, 'state': result.value}, separators=(',', ':')) + '\n').encode()
        # 206 integration: with no ZeroOS entry in the home folder the screen never names that folder.
        self.assertIs(result, CheckResult.EARLIER_FILES)
        self.assertEqual(self.client_run('copy', '0', data=wire).stdout.decode(), TITLES['earlier-files'])
        self.assertNotIn('ZeroOS', TITLES['earlier-files'])
        folder = choose_check(replace(observation, has_local_workspace=True))
        self.assertIs(folder, CheckResult.EARLIER_INSTALLATION)
        for status, data in [('1', wire), ('0', wire + wire), ('0', wire.replace(b':1,', b':2,')),
                             ('0', wire.replace(b'{"protocol"', b'{"action":"remove","protocol"'))]:
            with self.subTest(status=status, data=data):
                self.assertEqual(self.client_run('display', status, data=data).stdout, b'unavailable')

    def test_every_error_row_says_what_to_do(self):
        for state, title in [*TITLES.items(), ('unavailable', UNAVAILABLE)]:
            if state in NOT_ERRORS:
                continue
            with self.subTest(state=state):
                self.assertTrue(any(action in title for action in WHAT_TO_DO), title)
                self.assertTrue(title.endswith('.'), title)

    def test_no_screen_sends_the_person_to_whoever_supplied_zeroos(self):
        # Owner L310: the FAQ pointer replaces "Ask the person who supplied zeroOS for help", in one constant
        # each for the window and the zeroOS start text, so the FAQ address can be added in one place later.
        check = (ROOT/'native/zeroos/InstallerPublicCheck.m').read_text()
        launcher = (ROOT/'scripts/launcher.py').read_text()
        plan = (ROOT/'scripts/installer_plan.py').read_text()
        host = (ROOT/'native/zeroos/ControllerHost.swift').read_text()
        # 206 integration: the update texts, the Finder update screen and README's Recall line too.
        apply = (ROOT/'scripts/installer_apply.py').read_text()
        finder = (ROOT/'scripts/installer_finder.py').read_text()
        readme = (ROOT/'README.md').read_text()
        for name, text in (('check', check), ('launcher', launcher), ('plan', plan), ('host', host),
                           ('apply', apply), ('finder', finder), ('readme', readme)):
            with self.subTest(name=name):
                self.assertNotIn('supplied zeroOS', text)
                self.assertNotIn('Ask the person who supplied', text)
                for phrase in ('supplied zeroos', 'supplied it', 'who supplied', 'whoever supplied', 'the supplier',
                               'supplied this package', 'supplied the installer'):
                    self.assertNotIn(phrase, text.lower())
        self.assertEqual(check.count('"' + FAQ + '"'), 1)
        self.assertIn('#define ZO_SEE_FAQ "' + FAQ + '"', check)
        self.assertEqual(launcher.count(repr(FAQ)), 1)
        self.assertEqual(plan.count(repr(FAQ)), 1)
        self.assertEqual(apply.count(repr(FAQ)), 1)
        self.assertIn('SEE_FAQ', finder)

    def test_the_faq_explains_every_error_screen_and_ships(self):
        # Owner L310: docs/FAQ.md answers every error screen; it ships in the public source (not an internal paper).
        import desktop_release
        import installer_plan
        import launcher
        faq = (ROOT/'docs/FAQ.md').read_text()
        self.assertFalse(desktop_release.not_shipped('docs/FAQ.md'))
        self.assertIn('docs/FAQ.md', (ROOT/'README.md').read_text())
        self.assertIn('If you know this was the first install and it stopped during Setup', faq)
        self.assertIn('select both apps in Finder and choose **File → Put Back**', faq)
        self.assertIn('If the Trash has been emptied, keep the **ZeroOS** folder intact', faq)
        self.assertIn('Where your data is', faq)
        shown = [title for state, title in TITLES.items() if state not in NOT_ERRORS] + [
            UNAVAILABLE, 'The macOS version could not be checked. Click Check to try again.',
            'zeroOS needs macOS 26.2 or later. Update macOS, then install zeroOS.',
            launcher.UPDATE_INTERRUPTED, installer_plan.BLOCKERS['LIVE_UPDATES_DISABLED']]
        for title in shown:
            with self.subTest(title=title):
                self.assertIn('"' + title.removesuffix(FAQ), faq)

    def test_install_guide_follows_this_installers_offers(self):
        readme = (ROOT / 'README.md').read_text()
        install = readme.split('## Install on a Mac\n', 1)[1].split('### Build prerequisites', 1)[0]
        self.assertNotIn('build 205', install.lower())
        for action in ('**Install**', '**Check**'):
            self.assertIn(action, install)
        faq = (ROOT / 'docs/FAQ.md').read_text()
        unsupported = faq.split('### "This installer cannot update this zeroOS."', 1)[1].split('\n### ', 1)[0]
        self.assertIn('release notes', unsupported.lower())
        self.assertNotIn('automatic fix is planned', faq.lower())

    # "Download the installer again." (lead decision, 206 Q3) is what to do, not a promise that it will verify.
    def test_public_refusal_does_not_promise_that_another_copy_will_verify(self):
        for state, reply in [('delivery-unverified', REFUSAL), ('unavailable', b'')]:
            with self.subTest(state=state):
                result = self.client_run('copy','0',data=reply)
                self.assertEqual(result.returncode, 0)
                self.assertEqual(result.stdout.decode(), {
                    'delivery-unverified': TITLES['delivery-unverified'], 'unavailable': UNAVAILABLE}[state])

    def test_check_refuses_before_launch_when_the_parent_cannot_reap_its_worker(self):
        for mode in ('auto-reap', 'ignore-child', 'custom-handler'):
            with self.subTest(mode=mode):
                result, captured, _ = self.outer_fixture(mode)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, b'unavailable')
                self.assertIsNone(captured)

    def test_matching_nested_check_peer_reads_only_exact_request_and_eof(self):
        result, captured, _ = self.outer_fixture('valid')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((result.stdout,captured), (b'delivery-unverified',b'zeroos-finder/1\n'))

    def test_progress_frames_are_separate_from_check_and_install_result(self):
        for mode, shown, request in (
                ('check-progress', b'1,2,8,delivery-unverified', b'zeroos-finder/1\n'),
                ('check-progress-overflow', b'1,8,unavailable', b'zeroos-finder/1\n'),
                ('install-progress', b'1,2,8,delivered', b'zeroos-finder-install/1\n'),
                ('install-progress-fail', b'1,2,8,unavailable', b'zeroos-finder-install/1\n')):
            with self.subTest(mode=mode):
                result, captured, _ = self.outer_fixture(mode)
                self.assertEqual((result.returncode, result.stdout, captured), (0, shown, b'progress\n' + request))

    def test_install_copy_progress_ignores_invalid_and_decreasing_frames(self):
        result, captured, _ = self.outer_fixture('install-copy-progress')
        self.assertEqual((result.returncode, result.stdout, captured), (
            0, b'1,2,8,5,229,148,230,151,231,202,232,228,233,6,delivered',
            b'progress\nzeroos-finder-install/1\n'))

    def test_check_consumes_copy_frames_without_changing_the_action_reply(self):
        result, captured, _ = self.outer_fixture('check-copy-progress')
        self.assertEqual((result.returncode, result.stdout, captured), (
            0, b'1,2,8,1,delivery-unverified', b'progress\nzeroos-finder/1\n'))

    def test_completed_install_and_finish_show_done_and_close_without_checking(self):
        fixture = HEADER.parent/'tests/InstallerPublicCompletionTests.m'
        binary = Path(self.temp.name)/'completion'
        build = subprocess.run(['/usr/bin/xcrun','clang','-Wall','-Werror','-fobjc-arc',str(fixture),
                                str(HEADER.with_suffix('.m')),'-framework','AppKit','-o',str(binary)],
                               capture_output=True, timeout=30)
        self.assertEqual(build.returncode, 0, build.stderr)
        result = subprocess.run([binary],capture_output=True,timeout=10)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_only_exact_keep_data_result_exposes_install(self):
        offer = b'{"protocol":1,"state":"check-install-keep-data"}\n'
        self.assertEqual(self.client_run('display','0',data=offer).stdout, b'install')
        for raw in (offer+offer, offer.rstrip(), offer.replace(b'keep-data',b'fresh'),
                    offer.replace(b'"state"',b'"token":"provided","state"')):
            self.assertNotEqual(self.client_run('display','0',data=raw).stdout, b'install')
        self.assertNotEqual(self.client_run('display','1',data=offer).stdout, b'install')

    def test_exact_clean_mac_result_exposes_fresh_install(self):
        # Public Fresh dispatch: a clean Mac's exact Check result offers Install with new-workspace copy.
        offer = b'{"protocol":1,"state":"check-install"}\n'
        self.assertEqual(self.client_run('display','0',data=offer).stdout, b'install')
        self.assertEqual(self.client_run('copy','0',data=offer).stdout.decode(), TITLES['check-install'])
        for raw in (offer+offer, offer.rstrip(), offer.replace(b'install',b'installs'),
                    offer.replace(b'"state"',b'"token":"provided","state"')):
            self.assertNotEqual(self.client_run('display','0',data=raw).stdout, b'install')
        self.assertNotEqual(self.client_run('display','1',data=offer).stdout, b'install')

    def test_exact_interrupted_install_result_exposes_finish(self):
        # Public Finish (204 slice 9): only the exact proven finishable result offers Finish.
        offer = b'{"protocol":1,"state":"install-record-missing"}\n'
        self.assertEqual(self.client_run('display','0',data=offer).stdout, b'finish')
        self.assertEqual(self.client_run('copy','0',data=offer).stdout.decode(), TITLES['install-record-missing'])
        for raw in (offer+offer, offer.rstrip(), offer.replace(b'missing',b'missings'),
                    offer.replace(b'"state"',b'"action":"finish","state"'), b'{"protocol":1,"state":"fenced"}\n',
                    b'{"protocol":1,"state":"setup-interrupted"}\n', b'{"protocol":1,"state":"install-fence-remains"}\n'):
            self.assertNotIn(self.client_run('display','0',data=raw).stdout, (b'finish', b'install'))
        self.assertNotEqual(self.client_run('display','1',data=offer).stdout, b'finish')

    def test_installed_and_unfinishable_results_have_honest_rows_without_action(self):
        # R-CI note 1: after an install the window never claims "Nothing on this Mac was changed".
        # 206 fix 9: the interrupted copy has one plain title that points to the install guide's manual steps.
        for state, shown in (('check-update', b'installed'), ('fenced', b'unfinished')):
            with self.subTest(state=state):
                wire = ('{"protocol":1,"state":"%s"}\n' % state).encode()
                self.assertEqual(self.client_run('display','0',data=wire).stdout, shown)
                self.assertEqual(self.client_run('copy','0',data=wire).stdout.decode(), TITLES[state])
                for raw in (wire+wire, wire.rstrip(), wire.replace(b'"state"', b'"action":"install","state"')):
                    self.assertEqual(self.client_run('display','0',data=raw).stdout, b'unavailable')
                self.assertEqual(self.client_run('display','1',data=wire).stdout, b'unavailable')

    def test_apps_update_admission_results_have_plain_rows_and_only_update_rows_offer_update(self):
        # 205 S3 B1: Check reports the read-only Update admission. 205 S3 B4b: exactly the three results that
        # allow Update offer the Update button (display "update"); the others stay without an action.
        for state, shown in (
                ('check-apps-update', b'update'), ('up-to-date', b'up-to-date'),
                ('installed-newer', b'installed-newer'), ('start-unsupported', b'start-unsupported'),
                ('selection-changed', b'selection-changed'), ('installation-in-use', b'in-use'),
                # 205 S3 B4a (C2): the lock-free double read while zeroOS holds its locks.
                ('check-apps-update-running', b'update'),
                # 206: one honest title replaces "Something changed / Nothing was changed".
                ('check-again', b'check-again'),
                # B4c (b), gate 2026-12-07 §5: pending.json or an open apps-only journal (lock-free).
                ('update-interrupted', b'update')):
            with self.subTest(state=state):
                wire = ('{"protocol":1,"state":"%s"}\n' % state).encode()
                self.assertEqual(self.client_run('display','0',data=wire).stdout, shown)
                self.assertEqual(self.client_run('copy','0',data=wire).stdout.decode(), TITLES[state])
                for raw in (wire+wire, wire.rstrip(), wire.replace(b'"state"', b'"action":"update","state"')):
                    self.assertEqual(self.client_run('display','0',data=raw).stdout, b'unavailable')
                self.assertEqual(self.client_run('display','1',data=wire).stdout, b'unavailable')

    # S5-B: the Check results that offer an action (205 Update compiled on in this client, see client_run).
    ACTIONS = {'check-install': 'install', 'check-install-keep-data': 'install', 'install-record-missing': 'finish',
               'check-apps-update': 'update', 'check-apps-update-running': 'update', 'update-interrupted': 'update'}

    def row(self, wire, status='0'):
        return self.client_run('row', status, data=wire).stdout.decode().split('|')

    def test_every_check_result_has_a_named_row_and_only_action_states_offer_an_action(self):
        # S5-B: no state the issuer can send shows the generic fallback; the fallback is for unreadable replies.
        # 206 (L291 e): each row is exactly the Owner-previewed title, with no detail.
        from installer_public_chooser import CheckResult
        fallback = self.row(b'')
        self.assertEqual(fallback, [UNAVAILABLE, '-', '-', '1'])
        self.assertEqual(set(TITLES), {result.value for result in CheckResult})
        for result in CheckResult:
            with self.subTest(state=result.value):
                title, detail, action, count = self.row(('{"protocol":1,"state":"%s"}\n' % result.value).encode())
                self.assertEqual((title, detail), (TITLES[result.value], '-'))
                self.assertNotIn('Nothing', title)
                self.assertNotIn('cancel', title.lower())
                # Gate §10.5 (review finding 1): the keep-data offer also carries cancel=none (one more key).
                keys = '3' if result.value == 'check-install-keep-data' else '2'
                self.assertEqual((action, count), (self.ACTIONS[result.value], keys) if result.value in self.ACTIONS
                                 else ('-', '1'))
                self.assertEqual(self.row(('{"protocol":1,"state":"%s"}\n' % result.value).encode(), '1')[0],
                                 fallback[0])

    def test_another_login_and_partial_install_rows_say_what_to_do(self):
        # S5-B F1 and F3 (204 VM rows 4a and 6). Neither row offers an action: placing one missing app into an
        # installation is a custody change that needs its own gate.
        with self.subTest(state='another-login'):
            self.assertEqual(self.row(b'{"protocol":1,"state":"another-login"}\n'),
                             [TITLES['another-login'], '-', '-', '1'])
        for missing, kept in (('ZER0', 'zeroOS'), ('zeroOS', 'ZER0')):
            with self.subTest(missing=missing):
                wire = ('{"app":"%s","protocol":1,"state":"partial-install"}\n' % missing).encode()
                self.assertEqual(self.row(wire), ['%s is missing.%s' % (missing, FAQ), '-', '-', '1'])
                self.assertEqual(self.row(wire, '1')[0], UNAVAILABLE)
        for raw in (b'{"app":"zer0","protocol":1,"state":"partial-install"}\n',
                    b'{"app":"Safari","protocol":1,"state":"partial-install"}\n',
                    b'{"protocol":1,"state":"partial-install","app":"ZER0"}\n',
                    b'{"app":"ZER0","protocol":1,"state":"another-login"}\n',
                    b'{"app":"ZER0","protocol":1,"state":"partial-install"}\n'*2,
                    b'{"app":"ZER0","app":"ZER0","protocol":1,"state":"partial-install"}\n',
                    b'{"action":"install","app":"ZER0","protocol":1,"state":"partial-install"}\n'):
            with self.subTest(raw=raw):
                self.assertEqual(self.row(raw)[0], UNAVAILABLE)

    def test_changed_installation_and_damaged_record_rows_never_say_open(self):
        # S5-C F2 and F4 (204 VM rows 5 and 9): no action, no "open" advice, the changed app is named.
        for app, title in (
                ('ZER0', 'ZER0 on this computer was changed.' + FAQ),
                ('zeroOS', 'zeroOS on this computer was changed.' + FAQ),
                ('both', 'zeroOS and ZER0 on this computer were changed.' + FAQ)):
            with self.subTest(app=app):
                wire = ('{"app":"%s","protocol":1,"state":"installation-changed"}\n' % app).encode()
                self.assertEqual(self.row(wire), [title, '-', '-', '1'])
                self.assertEqual(self.row(wire, '1')[0], UNAVAILABLE)
        self.assertEqual(self.row(b'{"protocol":1,"state":"record-damaged"}\n'),
                         [TITLES['record-damaged'], '-', '-', '1'])
        for state in ('installation-changed', 'record-damaged'):
            shown = self.row(('{"protocol":1,"state":"%s"}\n' % state).encode())
            self.assertNotIn('Open', shown[0] + shown[1])
            self.assertNotEqual(shown[0], UNAVAILABLE)
        for raw in (b'{"app":"Safari","protocol":1,"state":"installation-changed"}\n',
                    b'{"app":"zer0","protocol":1,"state":"installation-changed"}\n',
                    b'{"app":"ZER0","protocol":1,"state":"record-damaged"}\n',
                    b'{"app":"both","protocol":1,"state":"partial-install"}\n',
                    b'{"protocol":1,"state":"installation-changed","app":"ZER0"}\n'):
            with self.subTest(raw=raw):
                self.assertEqual(self.row(raw)[0], UNAVAILABLE)

    def test_update_outcome_texts_are_the_issuers_closed_states_and_status_five_names_the_installer(self):
        # B4c part (a) and (b): --finder-update ends with one closed outcome line; the native view owns the
        # texts and they equal the issuer's. Status 5 names "<version> (build <N>)" (lead decision, B4c-2).
        import sys
        sys.path.insert(0, str(ROOT/'scripts'))
        try:
            import installer_apps_update as route
        finally:
            sys.path.remove(str(ROOT/'scripts'))
        def wire(state, installer=None):
            row = '{"installer":"%s","protocol":1,"state":"%s"}\n' % (installer, state) if installer \
                else '{"protocol":1,"state":"%s"}\n' % state
            return row.encode()
        for state, text in route.TEXTS.items():
            with self.subTest(state=state):
                self.assertEqual(self.client_run('outcome', '76', '-', data=wire(state)).stdout.decode(), text)
                for status in ('0', '3', '4', '5'):
                    self.assertEqual(self.client_run('outcome', status, '-', data=wire(state)).stdout, b'unavailable')
                for raw in (wire(state)*2, wire(state).rstrip(), wire(state).replace(b'"state"', b'"action":"update","state"')):
                    self.assertEqual(self.client_run('outcome', '76', '-', data=raw).stdout, b'unavailable')
        for name in ('1.2.0 (build 131)', '0.1.0 (build 69205)', '1.2.0', '0.1'):
            with self.subTest(name=name):
                shown = self.client_run('outcome', '5', '-', data=wire('foreign-recovery', name)).stdout.decode()
                self.assertEqual(shown, route.foreign_recovery_message(name))
                self.assertEqual(self.client_run('outcome', '76', '-', data=wire('foreign-recovery', name)).stdout,
                                 b'unavailable')
        for name in ('', '1.2.0 (build 0131)', '1.2.0\u202e', '1.2.0 (build 131) ', 'x'*80, '1.2.0 (Build 131)'):
            with self.subTest(bad=name):
                self.assertEqual(self.client_run('outcome', '5', '-', data=wire('foreign-recovery', name).replace(
                    b'\\u202e', '\u202e'.encode())).stdout, b'unavailable')
        self.assertEqual(self.client_run('outcome', '5', '-', data=wire('foreign-recovery')).stdout, b'unavailable')
        self.assertEqual(self.client_run('outcome-title', '5', '-', data=wire('foreign-recovery', '1.2.0 (build 131)')
                                         ).stdout, b'Another installer started this update')

    def test_update_stage_bytes_name_exactly_the_apps_only_grammar(self):
        # 205 S3 B4a: the native parser knows every apps-only stage byte the issuer sends, including
        # runtime-placing and runtime-placed, and no Check/Install stage byte (1-8) is an Update stage.
        import sys
        sys.path.insert(0, str(ROOT/'scripts'))
        try:
            from installer_update_progress import (APPS_UPDATE_STAGE_CODES, CANCEL_ACCEPTED_CODE,
                                                   FINISHING_SAFELY_CODE)
        finally:
            sys.path.remove(str(ROOT/'scripts'))
        expected = {code: stage for stage, code in APPS_UPDATE_STAGE_CODES.items()}
        expected.update({CANCEL_ACCEPTED_CODE: 'cancel-accepted', FINISHING_SAFELY_CODE: 'finishing-safely'})
        self.assertIn('runtime-placing', expected.values())
        self.assertIn('runtime-placed', expected.values())
        shown = self.client_run('update-stages').stdout.decode()
        self.assertEqual(shown, ''.join('%d=%s,' % row for row in sorted(expected.items())))
        self.assertFalse(set(range(1, 9)) & set(expected))

    def test_finish_transport_delivers_only_fixed_verb_and_frame_to_its_verified_child(self):
        good, sent, _ = self.outer_fixture('finish-confirmed')
        self.assertEqual((good.stdout, sent), (b'delivered', b'zeroos-finder-finish/1\n--finder-finish'))
        refused, sent, _ = self.outer_fixture('finish-unverified')
        self.assertEqual(refused.stdout, b'unavailable')
        self.assertIn(sent, (None, b''))

    def test_install_transport_delivers_only_fixed_frame_to_its_verified_child(self):
        good, sent, _ = self.outer_fixture('install-confirmed')
        self.assertEqual((good.stdout, sent), (b'delivered', b'zeroos-finder-install/1\n'))
        refused, sent, _ = self.outer_fixture('install-unverified')
        self.assertEqual(refused.stdout, b'unavailable')
        self.assertIn(sent, (None, b''))

    # Gate 2026-12-07-205-installer-remove §4.5, §7: only the exact scoped reply of the two Remove states offers Remove.
    def test_remove_rows_carry_the_scope_and_offer_remove(self):
        scope = '0123456789abcdef'*4
        for state, shown, title in (
                ('leftover-runtime', b'remove-leftover-runtime',
                 'Parts of an earlier zeroOS are still here. Remove them, then install.'),
                ('setup-interrupted', b'remove-setup-interrupted',
                 'An earlier installation did not finish. Remove it, then install.')):
            with self.subTest(state=state):
                wire = ('{"protocol":1,"scope":"%s","state":"%s"}\n' % (scope, state)).encode()
                self.assertEqual(self.client_run('display','0',data=wire).stdout, shown)
                self.assertEqual(self.client_run('copy','0',data=wire).stdout.decode(), title)
                self.assertEqual(self.client_run('scope','0',data=wire).stdout.decode(), scope)
                self.assertEqual(self.client_run('display','1',data=wire).stdout, b'unavailable')
                # The bare state keeps the (S5-B) row without an action.
                bare = ('{"protocol":1,"state":"%s"}\n' % state).encode()
                self.assertNotIn(self.client_run('display','0',data=bare).stdout, (shown, b'install', b'finish'))
                self.assertEqual(self.client_run('scope','0',data=bare).stdout, b'none')

    def test_malformed_remove_scope_shows_no_action(self):
        scope = '0123456789abcdef'*4
        good = ('{"protocol":1,"scope":"%s","state":"leftover-runtime"}\n' % scope).encode()
        for raw in (good+good, good.rstrip(), good.replace(scope.encode(), scope.upper().encode()),
                    good.replace(scope.encode(), scope[:63].encode()), good.replace(scope.encode(), (scope+'a').encode()),
                    good.replace(b'"scope"', b'"action":"remove","scope"'), good.replace(b'leftover-runtime', b'fenced'),
                    ('{"protocol":1,"state":"leftover-runtime","scope":"%s"}\n' % scope).encode(),
                    good.replace(scope.encode(), ('g'+scope[1:]).encode()), good.replace(b'"protocol":1', b'"protocol":2')):
            with self.subTest(raw=raw):
                self.assertEqual(self.client_run('display','0',data=raw).stdout, b'unavailable')
                self.assertEqual(self.client_run('scope','0',data=raw).stdout, b'none')

    def test_remove_transport_delivers_only_its_verb_and_exact_scope_line(self):
        scope = ('0123456789abcdef'*4).encode()
        good, sent, _ = self.outer_fixture('remove-confirmed')
        self.assertEqual((good.stdout, sent), (b'delivered', b'zeroos-finder-remove/1\n' + scope + b'\n--finder-remove'))
        for mode in ('remove-unverified', 'remove-uppercase', 'remove-short', 'remove-none'):
            with self.subTest(mode=mode):
                refused, sent, _ = self.outer_fixture(mode)
                self.assertEqual(refused.stdout, b'unavailable')
                self.assertIn(sent, (None, b''))

    def test_build_real_outer_and_refuse_unqualified_presenter_without_gui(self):
        import json
        from installer_public_signing import public_signing_line
        from installer_signing_trust import official_requirement

        builder = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))['stage_unified_presenter']
        signing = runpy.run_path(str(ROOT/'scripts/installer-public-native-trust.test.py'))['signing']()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            app = root/'Install zeroOS.app'
            self.assertEqual(builder(ROOT, app, official_signing=signing), app)
            executable = app/'Contents/MacOS/zeroos-installer'
            plist = plistlib.loads((app/'Contents/Info.plist').read_bytes())
            self.assertEqual((plist['CFBundleIdentifier'],plist['CFBundleExecutable']),
                             ('local.zeroos.installer.delivery','zeroos-installer'))
            # 206 fix 3: the installer carries the zeroOS icon, rendered from the repository's zeroOS-icon.svg with
            # the same qualified renderer and ICNS writer as the zeroOS app.
            self.assertEqual(plist['CFBundleIconFile'], 'zeroOS.icns')
            icon = app/'Contents/Resources/zeroOS.icns'
            runpy.run_path(str(ROOT/'native/zer0/build-release.py'))['verify_icns'](icon)
            self.assertEqual(icon.stat().st_mode & 0o777, 0o644)
            self.assertEqual((app/'Contents/Resources').stat().st_mode & 0o777, 0o755)
            self.assertEqual(sorted(path.name for path in (app/'Contents/Resources').iterdir()), ['zeroOS.icns'])
            for arguments in (['--finder-install'], ['--finder-check','receipt']):
                self.assertEqual(subprocess.run([executable,*arguments], timeout=10).returncode, 2)
            with self.assertRaises(ValueError):
                builder(ROOT, app, official_signing=signing)
            # A separate headless test main calls the real production resolver. The synthetic
            # process has no Developer ID role. Neither Check, Install nor Finish may spawn the worker.
            expected = public_signing_line(signing)
            (root/'InstallerOuterBuild.h').write_text(''.join('#define ZO_'+role.upper()+'_ROLE '+
                json.dumps(official_requirement(expected,role))+'\n' for role in ('outer','carrier','issuer')))
            probe = root/'headless.m'
            probe.write_text('#import "InstallerPublicPresenter.h"\nint main(void) { @autoreleasepool {'
                ' NSDictionary *r=ZOOfficialFinderCheck(nil); return [r[@"title"] isEqual:@"The installer could not read'
                ' the check. Click Check to try again."]'
                ' && !ZOOfficialFinderInstall(nil) && !ZOOfficialFinderFinish(nil) ? 0 : 1; } }\n')
            child = app/'Contents/Resources/Installer/payload/ZeroOSInstaller.app/Contents/MacOS/installer-entry'
            child.parent.mkdir(parents=True)
            import shlex
            sentinel = root/'unexpected-launch'
            child.write_text('#!/bin/sh\n: > '+shlex.quote(str(sentinel))+'\nexit 0\n')
            child.chmod(0o755)
            subprocess.run(['/usr/bin/xcrun','clang','-fobjc-arc','-fblocks','-I',root,'-I',HEADER.parent,probe,
                HEADER.parent/'InstallerPublicPresenter.m',HEADER.with_suffix('.m'),'-framework','Foundation',
                '-framework','Security','-Wno-incompatible-pointer-types','-o',executable],
                capture_output=True, check=True, timeout=30)
            result = subprocess.run([executable], capture_output=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(sentinel.exists())

    def test_unverified_or_wrong_location_or_verb_child_never_receives_the_request(self):
        for mode in ('unverified','no-verifier','failed-verifier','failed-preflight','wrong-path','wrong-verb'):
            with self.subTest(mode=mode):
                result, captured, _ = self.outer_fixture(mode)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, b'unavailable')
                self.assertIn(captured, (None, b''))

    def test_strict_prefix_is_unavailable(self):
        for short in (REFUSAL[:-1], REFUSAL[:10]):
            with self.subTest(length=len(short)):
                self.assertEqual(self.client_run('display', '0', data=short).stdout, b'unavailable')

    def test_silent_worker_is_gone_and_reaped_before_return(self):
        result, _, elapsed = self.outer_fixture('silent-reap')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b'unavailable')
        self.assertLess(elapsed, 7.5)

    def test_continuing_writer_is_gone_and_reaped_before_return(self):
        result, _, elapsed = self.outer_fixture('writer-reap')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b'unavailable')
        self.assertLess(elapsed, 2.5)

    def test_child_environment_and_error_handle_are_fixed(self):
        result, _, _ = self.outer_fixture('environment')
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, b'delivery-unverified', b''))
        for mode in ('inherited', 'inherited-stderr'):
            with self.subTest(mode=mode):
                result, _, _ = self.outer_fixture(mode)
                self.assertEqual((result.returncode, result.stdout), (0, b'unavailable'))

    def test_outer_environment_cannot_redirect_the_program(self):
        result, captured, _ = self.outer_fixture('path-override')
        self.assertEqual((result.returncode, result.stdout), (0, b'unavailable'), result.stderr)
        self.assertNotEqual(captured, b'zeroos-finder/1\n')

    def test_excess_bytes_nonzero_exit_and_wrong_version_are_unavailable(self):
        for mode in ('oversize','bad-status','bad-version','closed-input'):
            with self.subTest(mode=mode):
                result, _, _ = self.outer_fixture(mode)
                self.assertEqual((result.returncode,result.stdout), (0,b'unavailable'), result.stderr)

    def test_oversized_unfinished_stream_is_refused_before_waiting_for_eof(self):
        result, _, elapsed = self.outer_fixture('oversize-open')
        self.assertEqual((result.returncode,result.stdout), (0,b'unavailable'), result.stderr)
        self.assertLess(elapsed, 2.5)

    def test_response_deadline_includes_exit_after_a_valid_reply_and_eof(self):
        result, _, elapsed = self.outer_fixture('stalled-exit')
        self.assertEqual((result.returncode,result.stdout), (0,b'unavailable'), result.stderr)
        self.assertLess(elapsed, 7.5)

    def test_response_deadline_includes_the_read_before_any_reply(self):
        result, _, elapsed = self.outer_fixture('stalled-output')
        self.assertEqual((result.returncode,result.stdout), (0,b'unavailable'), result.stderr)
        self.assertLess(elapsed, 7.5)

    def test_unavailable_and_older_macos_refuse_before_sending_check(self):
        for mode, title in [('macos-unavailable', b'unknown-macos'), ('macos-25', b'older-macos'), ('macos-26.1', b'older-macos')]:
            with self.subTest(mode=mode):
                result, captured, _ = self.outer_fixture(mode)
                self.assertEqual((result.returncode, result.stdout, captured), (0, title, None))

    def test_supported_macos_only_continues_the_existing_verified_check(self):
        for mode in ('macos-26.2', 'macos-27'):
            with self.subTest(mode=mode):
                result, captured, _ = self.outer_fixture(mode)
                self.assertEqual((result.returncode, result.stdout, captured),
                                 (0, b'delivery-unverified', b'zeroos-finder/1\n'))

    def test_delivery_refusal_on_older_macos_precedes_the_host_version_message(self):
        result, captured, _ = self.outer_fixture('macos-25-unverified')
        self.assertEqual((result.returncode, result.stdout, captured), (0, b'unavailable', None))

    def test_exact_request_reaches_the_embedded_public_check(self):
        child = self.worker(b'zeroos-finder/1\n', '--finder-check')
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(child.stdout, REFUSAL)

    def test_sealed_descriptor_and_description_alone_cannot_offer_an_action(self):
        fixture = runpy.run_path(str(ROOT/'scripts/installer-public-native-trust.test.py'))
        build = runpy.run_path(str(ROOT/'scripts/installer-entry-build.py'))['_payload']
        program = build(ROOT, qualification=False, unified_official=True,
                        release_members=fixture['candidate_members'](), official_signing=fixture['signing']())
        check = self.worker(b'zeroos-finder/1\n', '--finder-check', program=program)
        self.assertEqual((check.returncode, check.stdout), (0, REFUSAL))

    def test_native_check_and_sealed_worker_round_trip(self):
        request = self.client_run('request')
        self.assertEqual(request.returncode, 0, request.stderr)
        self.assertEqual(request.stdout, b'zeroos-finder/1\n')
        check = self.worker(request.stdout, '--finder-check')
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertEqual(self.client_run('display', '0', data=check.stdout).stdout, b'delivery-unverified')

    def test_wrong_request_cannot_receive_a_result_or_select_a_branch(self):
        for line in (b'', b'progress\n', b'zeroos-finder/2\n', b'zeroos-update/1\n',
                     b'zeroos-finder/1 \n', b'zeroos-finder/1 token\n', b'zeroos-finder/1\n\x01',
                     b'zeroos-finder/1\r\n', b'x'*16385):
            with self.subTest(line=line[:30]):
                child = self.worker(line, '--finder-check')
                self.assertEqual((child.returncode,child.stdout), (2,b''))
        self.assertEqual(self.worker(b'zeroos-finder/1\n','--finder-open').returncode, 2)
        # 205 S3 B4a: Update is an official action. Without verified release members it refuses (76).
        # Gate 2026-12-07-205-installer-remove §4.5: so is Remove, before it reads any frame.
        for action in ('--finder-update', '--finder-remove'):
            with self.subTest(action=action):
                self.assertEqual(self.worker(b'zeroos-finder/1\n',action).returncode, 76)

    def test_unknown_mixed_failed_or_actionable_stream_is_never_displayed_as_verified(self):
        for data in (b'', b'{"state":"delivery-unverified"}\n', REFUSAL.replace(b':1,',b':2,'),
                     REFUSAL.replace(b':1,',b':true,'), REFUSAL.replace(b':1,',b':1.0,'),
                     REFUSAL.replace(b':1,',b':2,"protocol":1,'), b'\1'+REFUSAL, REFUSAL*2,
                     b'\0zeroos-update/1 stage approved\n'+REFUSAL,
                     REFUSAL.replace(b'{"protocol"',b'{"action":"install","token":"fake","protocol"'),
                     b'a'*16385):
            with self.subTest(data=data[:60]):
                self.assertEqual(self.client_run('display','0',data=data).stdout,b'unavailable')
        self.assertEqual(self.client_run('display','76',data=REFUSAL).stdout,b'unavailable')


if __name__ == '__main__':
    unittest.main()
