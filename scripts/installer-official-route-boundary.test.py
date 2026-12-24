"""Public Finder dispatch, retained package custody and signed admission on disposable folders."""
import ast
import ctypes
from contextlib import ExitStack, nullcontext
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import plistlib
import runpy
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import installer_finder as finder
import installer_official_actions as actions
import installer_production_issuer as issuer
import installer_public_delivery as carrier
import installer_public_signing as signing
import installer_starting_release as starting
import installer_unified_entry as entry
import native_installation as installation
from installer_release_description import DESCRIPTION_MEMBER, carried_member, decode
from installer_update_policy import _encoded


def fixture(script, case):
    return runpy.run_path(str(Path(__file__).with_name(script)))[case]


def mapped_runtime(test):
    """Build this test's package with a mapped AI runtime (installer-official-package.test.py stage_ai)."""
    test.mapped_runtime = True
    return test


class PublicBoundary(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.bundle = fixture('installer-official-package.test.py', 'HeldPackageTests')()
        mapping = getattr(getattr(self, self._testMethodName, None), 'mapped_runtime', False)
        if mapping:
            self.bundle.dependency_case = 'ai-venv' if mapping == 'venv' else 'ai-mapped'
        self.addCleanup(self.bundle.doCleanups)
        self.bundle.setUp()
        self.fx = self.bundle.fx
        self.members = self.bundle.members
        self.expected = self.fx.expected
        self.scratch = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.home = self.scratch/'login-home'
        self.home.mkdir(mode=0o700)
        self.apps = self.home/'Applications'
        self.apps.mkdir()
        self.marker_dir = self.scratch/'ignored-environment'
        self.marker_dir.mkdir()
        (self.marker_dir/'marker').write_bytes(b'owner-marker')
        self.pair_held = issuer._AuthenticatedEnrolledDelivery
        self.read_pin = starting._validate_official_helper_pin
        self.volume = SimpleNamespace(identity=lambda fd:[17,os.fstat(fd).st_ino])
        self.install_base = self.home/installation.SUPPORT
        self.install_base.mkdir(parents=True, mode=0o700)
        with installation.installation_lock(self.home, os.getuid()):
            pass
        (self.install_base/'releases/disposable/.zeroos-runtime').mkdir(parents=True,mode=0o700)
        config = self.home/'settings'
        config.mkdir(mode=0o700)
        data = self.home/'selected'/'data'
        data.mkdir(parents=True,mode=0o700)
        self.lock_paths = issuer.installation_lock_paths(self.install_base,config,data)
        with issuer.lock_descriptions(self.lock_paths):
            pass

        # The outer executable is a sealed-role fixture. Only the system's running-process
        # and code-signing observations are substituted, never the presenter's Python checks.
        self.presenter_path = self.fx.outer/'Contents/MacOS/Install-zeroOS'
        self.presenter_path.parent.mkdir(parents=True)
        self.presenter_path.write_bytes(b'disposable presenter')
        self.presenter_path.chmod(0o755)
        (self.fx.outer/'Contents/Info.plist').write_bytes(plistlib.dumps({
            'CFBundleIdentifier':self.expected['identifiers']['outer'],'CFBundleExecutable':self.presenter_path.name}))
        def identity(pid):
            executable = self.fx.entry if pid == os.getpid() else self.presenter_path
            return {'executable':str(executable),'uid':os.getuid(),'pid':pid}
        self.fx.process.side_effect = identity
        self.peer = Mock(return_value=1)
        original_dlopen = ctypes.CDLL
        running = Mock(return_value=5)
        def native(name, *args, **kwargs):
            lib = original_dlopen(name,*args,**kwargs)
            if name is None:
                lib.zeroos_installer_parent_presenter = self.peer
                lib.zeroos_installer_own_identity = running
                for name in ('zeroos_installer_approve','zeroos_installer_journal_key','zeroos_installer_trust'):
                    setattr(lib,name,Mock(side_effect=AssertionError('unexpected platform call')))
            return lib
        stack.enter_context(patch.object(ctypes,'CDLL',side_effect=native))
        (self.fx.entry.parents[1]/'Info.plist').write_bytes(plistlib.dumps({'CFBundleVersion':'5'}))
        fixture_uid = os.getuid()
        stack.enter_context(patch('pwd.getpwuid', side_effect=lambda uid: SimpleNamespace(pw_dir=str(self.home), pw_uid=fixture_uid)))
        stack.enter_context(patch.object(carrier,'_console_uid', return_value=os.getuid()))
        stack.enter_context(patch('installer_volume_identity.system_data_volume', side_effect=lambda: nullcontext(self.volume)))
        stack.enter_context(patch.object(actions.platform,'machine', return_value='arm64'))
        stack.enter_context(patch.object(actions.platform,'mac_ver', return_value=('26.2',(),'')))
        self.requested = []
        # Map exactly the fixed kernel path /Applications into the disposable volume. Preserve
        # the chooser's canonical display name while every filesystem operation uses the fixture.
        boundary = self
        class Applications(type(Path())):
            def __truediv__(self, part):
                return Path(super().__str__()) / part
            def __fspath__(self):
                return super().__str__()
            def __str__(self):
                real = super().__str__()
                return '/Applications' if real == str(boundary.apps) else real
        def system_path(*parts):
            requested = Path(*parts)
            if requested == Path('/Applications'):
                boundary.requested.append(requested)
                return Applications(boundary.apps)
            return requested
        stack.enter_context(patch.object(carrier,'Path',side_effect=system_path))
        stack.enter_context(patch.dict(os.environ, HOME=str(self.marker_dir), TMPDIR=str(self.marker_dir)))
        self.approve = stack.enter_context(patch.object(issuer.MacAuthority,'approve_missing_apps',return_value=None))
        self.original_stage = issuer.EnrolledMissingAppsDriver.stage_missing_apps
        self.stage = stack.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'stage_missing_apps',
                                                     side_effect=AssertionError('unexpected stage')))
        self.launch = stack.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'start_closed',
                                                      side_effect=AssertionError('unexpected launch')))
        self.keys = stack.enter_context(patch.object(issuer.MacAuthority,'receipt_key',return_value=b'k'*32))
        stack.enter_context(patch('phone_link.TAILSCALE',str(self.scratch/'absent-vpn')))
        stack.enter_context(patch.object(issuer.MacAuthority,'trust',return_value='5'*64))
        stack.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'assert_quiet'))
        stack.enter_context(patch('installer_missing_apps_consent.require_clean_off',return_value={'sha256':'4'*64}))

    def action(self, mode, *, descriptor=True, progress=False, cancel=False, fresh_only=False):
        flag = '--finder-'+mode
        frame = b'zeroos-finder/1\n' if mode == 'check' else ('zeroos-finder-%s/1\n' % mode).encode()
        if fresh_only:
            frame = b'zeroos-finder-install-fresh/1\n'
        if progress:
            frame = b'progress\n' + frame
        stdin = SimpleNamespace(buffer=io.BytesIO(frame))
        if mode == 'install':
            # F6 §4.4: Install reads its frame from the request pipe, which stays open for the Cancel byte.
            reader, self.install_writer = os.pipe()
            os.write(self.install_writer, frame + (b'\x01' if cancel else b''))
            stdin = io.TextIOWrapper(io.BufferedReader(io.FileIO(reader, 'rb', closefd=True)))
        try:
            with patch.object(sys,'stdin',stdin), patch.object(sys,'stdout',io.StringIO()) as out:
                code = entry.main([flag],release_members=self.members,official_signing=self.expected if descriptor else None)
        finally:
            if mode == 'install':
                stdin.close()
                os.close(self.install_writer)
        return (code,json.loads(out.getvalue())['state']) if mode == 'check' else code

    def snapshot(self):
        def snap(root):
            result = {}
            for p in (root, *sorted(root.rglob('*'))):
                info = p.lstat()
                content = sha256(p.read_bytes()).digest() if p.is_file() and not p.is_symlink() else None
                result[str(p.relative_to(root))] = info.st_ino, info.st_mode, info.st_mtime_ns, info.st_ctime_ns, content
            return result
        return tuple(snap(root) for root in (self.home,self.fx.outer,self.marker_dir))

    def unchanged_refusal(self, *, descriptor=True, expected='delivery-unverified'):
        before = self.snapshot()
        self.assertEqual(self.action('check',descriptor=descriptor), (0,expected))
        self.assertEqual(self.action('install',descriptor=descriptor), 76)
        self.assertEqual(self.snapshot(), before)
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assert_released()

    def assert_released(self):
        with finder.single_finder_writer(self.install_base):
            with issuer.lock_descriptions(self.lock_paths,legacy_launchers=set(self.lock_paths[3:]),create_missing=False):
                pass
        self.assertEqual([p.name for p in self.marker_dir.iterdir()],['marker'])
        self.assertEqual((self.marker_dir/'marker').read_bytes(),b'owner-marker')

    def test_missing_descriptor_and_presenter_refuse_without_effects(self):
        self.unchanged_refusal(descriptor=False)
        observed_process = carrier.process_identity
        def other_login(pid):
            process = observed_process(pid)
            return {**process, 'uid':os.getuid()+1} if pid == os.getppid() else process
        with patch.object(carrier, 'process_identity', side_effect=other_login):
            self.unchanged_refusal()
        self.peer.assert_not_called()
        self.peer.return_value = 0
        self.unchanged_refusal()
        self.assertTrue(self.peer.called)

    def test_unavailable_console_account_refuses_without_effects(self):
        with patch.object(carrier,'_console_uid',return_value=os.getuid()+1):
            self.unchanged_refusal()
        self.peer.assert_not_called()

    def test_same_release_uses_exact_held_manifest_bytes(self):
        from installer_missing_apps_admission import _classify, SAME_RELEASE
        with carrier.verified_enrolled_delivery(self.expected,self.members,self.volume) as live:
            manifest = live.checked_manifest(live.package)
            raw = self.fx.manifest.read_bytes()
            self.assertNotEqual(raw,issuer.canonical(manifest))
            kind, start = _classify(live,live.package,manifest,live.package[1])
            self.assertEqual(kind,SAME_RELEASE)
            self.assertEqual(start._raw,raw)
            self.assertEqual(start.previous,(None,*live.package[1:]))
        self.assert_released()

    def test_busy_finder_holds_off_check_and_install(self):
        before = self.snapshot()
        with finder.single_finder_writer(self.install_base):
            self.assertEqual(self.action('check'), (0, 'finder-busy'))
            self.assertEqual(self.action('install'), 76)
        self.assertEqual(self.snapshot(), before)
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assert_released()

    def test_blocked_destination_read_is_not_reported_as_finder_contention(self):
        before = self.snapshot()
        with patch.object(actions, '_checked_destination', side_effect=BlockingIOError('fixture observation busy')) as read:
            # S5-B P7: a failed read after delivery verification is not a delivery failure either.
            self.assertEqual(self.action('check'), (0, 'inspection-unavailable'))
        read.assert_called_once()
        self.assertEqual(self.snapshot(), before)
        self.approve.assert_not_called()
        self.assert_released()

    def test_unavailable_guard_directory_is_not_reported_as_finder_contention(self):
        before = self.snapshot()
        with patch.object(finder, 'single_finder_writer', side_effect=PermissionError('fixture access refused')) as guard:
            self.assertEqual(self.action('check'), (0, 'inspection-unavailable'))
        guard.assert_called_once_with(self.install_base)
        self.assertEqual(self.snapshot(), before)
        self.approve.assert_not_called()
        self.assert_released()

    def test_inspection_failures_after_delivery_verification_are_not_delivery_failures(self):
        # S5-B P7 (204 VM row 7): only a failure of delivery verification says "This installer could not be
        # verified". Any failure of the later read-only inspection says the installer could not check this Mac.
        for error in (ValueError('fixture'), OSError('fixture'), RuntimeError('fixture'), TypeError('fixture'),
                      KeyError('fixture'), AttributeError('fixture'), installation.InstallationError('fixture')):
            with self.subTest(error=type(error).__name__):
                before = self.snapshot()
                with patch.object(actions, '_checked_destination', side_effect=error) as read:
                    self.assertEqual(self.action('check'), (0, 'inspection-unavailable'))
                read.assert_called_once()
                self.assertEqual(self.snapshot(), before)
        self.approve.assert_not_called()
        self.assert_released()

    def test_a_delivery_that_changes_during_check_stays_unverified(self):
        # S5-B P7: an inspection failure while the held delivery no longer verifies stays a delivery failure.
        def changed(*args, **kwargs):
            info = self.fx.manifest.stat()
            os.utime(self.fx.manifest, ns=(info.st_atime_ns, info.st_mtime_ns + 1000))
            raise ValueError('fixture inspection after the delivery changed')
        with patch.object(actions, '_checked_destination', side_effect=changed) as read:
            self.assertEqual(self.action('check'), (0, 'delivery-unverified'))
        read.assert_called_once()
        self.approve.assert_not_called()

    def check_reply(self):
        with patch.object(sys,'stdin',SimpleNamespace(buffer=io.BytesIO(b'zeroos-finder/1\n'))), \
                patch.object(sys,'stdout',io.StringIO()) as out:
            code = entry.main(['--finder-check'],release_members=self.members,official_signing=self.expected)
        return code, json.loads(out.getvalue())

    def test_partial_install_names_the_missing_app_and_offers_nothing(self):
        # S5-B F3 (204 VM row 6): Check names the missing app read-only. Install refuses it (custody gate).
        for present, missing in (('zeroOS.app', 'ZER0'), ('ZER0.app', 'zeroOS')):
            with self.subTest(present=present):
                (self.apps/present).mkdir()
                before = self.snapshot()
                self.assertEqual(self.check_reply(), (0, {'app': missing, 'protocol': 1, 'state': 'partial-install'}))
                self.assertEqual(self.action('install'), 76)
                self.assertEqual(self.snapshot(), before)
                (self.apps/present).rmdir()
        self.approve.assert_not_called()
        self.assert_released()

    def test_a_changed_installation_reply_names_only_a_known_app(self):
        # S5-C F2: the issuer attaches the changed app's name from a closed set; anything else is a bare state.
        from installer_public_chooser import CheckResult
        for app, reply in (('ZER0', {'app': 'ZER0'}), ('zeroOS', {'app': 'zeroOS'}), ('both', {'app': 'both'}),
                           ('Safari', {}), (None, {})):
            with self.subTest(app=app):
                with patch.object(actions, '_checked_destination',
                                  return_value=(CheckResult('installation-changed'), app)):
                    self.assertEqual(self.check_reply(), (0, {**reply, 'protocol': 1, 'state': 'installation-changed'}))

    def test_busy_install_keeps_an_existing_workspace_and_history(self):
        floor, _ = self.enrolled_start()
        saved = floor.driver.data/'busy-install-document.txt'
        saved.write_bytes(b'local synthetic document')
        records = floor.driver.root
        self.assertTrue(any(records.iterdir()))
        self.assertEqual(self.action('check'), (0, 'check-install-keep-data'))
        before = self.snapshot()
        with finder.single_finder_writer(self.install_base):
            self.assertEqual(self.action('check'), (0, 'finder-busy'))
            self.assertEqual(self.action('install'), 76)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(saved.read_bytes(), b'local synthetic document')
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assert_released()

    def test_missing_helper_refuses_at_finder_entry(self):
        self.bundle.helper.unlink()
        self.unchanged_refusal()

    def test_unsigned_helper_observation_refuses_at_finder_entry(self):
        import installer_official_helper_pin as helper
        with patch.object(helper, 'observe_signature', side_effect=helper.HelperRefusal('unsigned fixture')) as observed:
            self.unchanged_refusal()
        self.assertTrue(observed.called)

    def test_other_signing_line_refuses_at_finder_entry(self):
        self.bundle.value['signing'] = {**self.bundle.value['signing'], 'team': 'OTHERTEAM0'}
        self.fx._publish_bytes(installation.encoded(self.bundle.value))
        self.unchanged_refusal()

    def test_runtime_and_app_inventory_are_verified_independently(self):
        package = self.bundle
        with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
            self.assertEqual(live.checked_manifest(live.package), package.value)
        package.release_check.assert_called_with(package.runtime, package.root/'release-inventory.json',
                                                profile=package.value['releaseProfile'], context='pristine')
        declared = next(row for row in package.value['apps']['ZER0.app'] if row['type'] == 'file')
        declared['sha256'] = '0'*64 if declared['sha256'] != '0'*64 else '1'*64
        self.fx._publish_bytes(installation.encoded(package.value))
        self.unchanged_refusal()

    def test_read_only_fresh_destination_reuses_one_live_admission(self):
        with patch.object(carrier, '_read_only', return_value=True) as read_only:
            with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
                self.assertEqual(live.fresh_destination_manifest(), self.bundle.value)
                self.assertEqual(live.fresh_destination_manifest(), self.bundle.value)
                self.assertEqual(self.bundle.release_check.call_count, 1)
                self.assertEqual(live.checked_manifest(live.package), self.bundle.value)
                self.assertEqual(self.bundle.release_check.call_count, 2)
                read_only.return_value = False
                with self.assertRaises(issuer.CutoverRefusal):
                    live.fresh_destination_manifest()
        with self.assertRaises(issuer.CutoverRefusal):
            live.fresh_destination_manifest()

    def test_fresh_destination_refuses_a_changed_admitted_member(self):
        with patch.object(carrier, '_read_only', return_value=True):
            with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
                (self.bundle.runtime/'scripts'/'launcher.py').write_bytes(b'changed after signature verification')
                with self.assertRaises(issuer.CutoverRefusal):
                    live.fresh_destination_manifest()

    def test_writable_fresh_destination_verifies_each_time(self):
        with patch.object(carrier, '_read_only', return_value=False):
            with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
                self.assertEqual(live.fresh_destination_manifest(), self.bundle.value)
                self.assertEqual(live.fresh_destination_manifest(), self.bundle.value)
                self.assertEqual(self.bundle.release_check.call_count, 3)

    def test_official_entry_modules_have_no_ambient_configuration_reader(self):
        directory = Path(__file__).parent
        modules = ('installer_unified_entry', 'installer_official_actions', 'installer_public_delivery',
                   'installer_official_package', 'installer_official_helper_pin', 'installer_held_helper_signature')
        forbidden = {'environ', 'environb', 'getenv', 'getenvb', 'expanduser', 'home'}
        for module in modules:
            tree = ast.parse((directory/(module+'.py')).read_text())
            with self.subTest(module=module):
                for node in ast.walk(tree):
                    if isinstance(node, ast.Attribute):
                        self.assertNotIn(node.attr, forbidden - {'home'}, f'{module}:{node.lineno}')
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                        self.assertNotEqual(node.func.attr, 'home', f'{module}:{node.lineno}')
                    if isinstance(node, ast.ImportFrom) and node.module in ('os', 'os.path', 'posixpath'):
                        self.assertFalse(any(alias.name in forbidden for alias in node.names))

    def test_all_authority_accessors_expire_with_the_delivery(self):
        _, tip = self.enrolled_start()
        with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
            self.assertEqual(live.start(tip).previous[1], tip)
            self.assertEqual(live.running_issuer(), live.issuer)
            self.assertEqual(live.target_manifest_bytes(), self.fx.manifest.read_bytes())
        for getter in (lambda: live.start(tip), live.running_issuer, live.target_manifest_bytes):
            with self.assertRaises(issuer.CutoverRefusal):
                getter()
        self.assert_released()

    def test_install_rechecks_package_content_before_approval(self):
        self.enrolled_start()
        order = []
        verify = self.pair_held._verified_manifest

        def observe(delivery):
            manifest = verify(delivery)
            order.append('package-verified')
            return manifest

        def decline(*_):
            order.append('approval')

        before = self.snapshot()
        self.approve.side_effect = decline
        with patch.object(self.pair_held, '_verified_manifest', observe):
            self.assertEqual(self.action('install'), 76)
        self.assertEqual(order[-1:], ['approval'])
        self.assertIn('package-verified', order[:-1])
        self.assertEqual(self.snapshot(), before)
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assert_released()

    def test_bad_carrier_refuses_without_effects(self):
        self.fx.signature.side_effect = ValueError('synthetic invalid carrier')
        self.unchanged_refusal()
        self.peer.assert_not_called()

    def test_stray_pin_cannot_replace_the_signed_manifest_member(self):
        pin = self.bundle.value['keyHelper']
        self.bundle.value.pop('keyHelper')
        self.fx._publish_bytes(installation.encoded(self.bundle.value))
        stray = self.fx.parent/'helper-pin.json'
        for raw in (installation.encoded(pin),b'bad'):
            stray.write_bytes(raw)
            self.unchanged_refusal()
        self.peer.assert_not_called()

    def test_same_fixture_capability_expires_and_decoy_cannot_select_paths(self):
        stray = self.fx.parent/'helper-pin.json'
        for raw in (installation.encoded(self.bundle.value['keyHelper']),b'bad'):
            stray.write_bytes(raw)
            before = self.snapshot()
            with carrier.verified_enrolled_delivery(self.expected,self.members,self.volume) as live:
                self.assertEqual(live.home,self.home)
                self.assertEqual(str(live.applications),'/Applications')
                self.assertTrue(os.path.samestat(os.fstat(live.applications_fd),self.apps.stat()))
                self.assertEqual(live.checked_manifest(live.package), self.bundle.value)
            with self.assertRaises(ValueError):
                live.checked_manifest(live.package)
            self.assertEqual(self.snapshot(),before)
        self.assertEqual(self.requested,[Path('/Applications')]*2)

    def test_frozen_graph_carries_only_the_build_selected_descriptor(self):
        from installer_release_engine import _program_identity
        directory = Path(__file__).resolve().parent
        builder = runpy.run_path(str(directory/'installer-entry-build.py'))
        decoy = self.marker_dir/'signing.json'
        decoy.write_bytes(installation.encoded({**self.expected,'team':'WRONGTEAM0'}))
        try:
            with patch.dict(os.environ, ZEROOS_SIGNING_FILE=str(decoy), ZEROOS_HELPER_PIN=str(decoy)):
                program = builder['_payload'](directory.parent,qualification=False,unified_official=True,
                                              official_signing=self.expected,release_members=self.members)
                _, _, members, code = _program_identity(program)
                self.assertEqual(members,self.members)
                self.assertIn('installer_official_actions.py',code)
                self.assertIn('installer_official_package.py',code)
                self.assertNotIn('installer_official_package_build.py',code)
                self.assertFalse(any('.test.' in name or name in ('installer_issuer_fixture.py','installer_native_fixture.py') for name in code))
                self.assertFalse(any(b'class FixtureDelivery(' in source for source in code.values()))
                selected = next(line for line in program.splitlines() if line.startswith('official_signing='))
                import ast
                self.assertEqual(ast.literal_eval(selected.split('=',1)[1]),self.expected)
        finally:
            decoy.unlink()

    def enrolled_start(self):
        floor = fixture('installer-enrolled-floor-writer.test.py','EnrolledFloorWriterTests')()
        self.addCleanup(floor.doCleanups)
        scope = floor.setUp.__globals__['DELIVERY']['EnrolledDeliveryTests'].setUp.__globals__
        original = scope['official_fixture']
        def official_prior():
            previous = original()
            release = previous.release
            def measured(identifier, build):
                manifest, slots, staged = release(identifier,build)
                # The disposable historical generation has a signed manifest and synthetic leaf
                # observations. A detached start authenticates that prefix without running its helper.
                manifest['keyHelper'] = {**self.bundle.value['keyHelper'], **manifest['keyHelper']}
                return manifest, slots, staged
            previous.release = measured
            return previous
        with patch.dict(os.environ,TMPDIR=str(self.scratch),HOME=str(self.scratch)), patch.dict(
                scope, SIGNING=self.expected, ROLE_IDS=self.expected['identifiers'], official_fixture=official_prior):
            floor.setUp()
            floor._finish_then_delete_apps()
        self.home = floor.driver.home
        self.apps = floor.driver.applications
        self.install_base = self.home/installation.SUPPORT
        self.volume = floor.volume
        self.lock_paths = issuer.installation_lock_paths(self.install_base,floor.driver.config,floor.driver.data)
        active = ExitStack()
        self.addCleanup(active.close)
        active.enter_context(patch.object(issuer,'_AuthenticatedEnrolledDelivery',self.pair_held))
        active.enter_context(patch.object(starting,'_validate_official_helper_pin',self.read_pin))
        prior = floor.driver.incoming
        prior_raw = issuer.canonical(prior)
        prior_sha = sha256(prior_raw).hexdigest()
        self.assertEqual(prior_sha, floor.driver.new_hash)
        description = decode(self.members[DESCRIPTION_MEMBER])
        description['starts'] = [{**{k:prior['releaseProfile'][k] for k in ('buildVersion','productCommit','productTree')},
            'manifestSHA256':prior_sha,'manifest':'mac-or-carried','adapter':None}]
        raw = _encoded(description)
        self.members = {DESCRIPTION_MEMBER:raw,carried_member(prior_sha):prior_raw}
        (self.fx.entry.parents[1]/'Resources'/DESCRIPTION_MEMBER).write_bytes(raw)
        self.bundle.value['releaseDescriptionSHA256'] = sha256(raw).hexdigest()
        self.fx._publish_bytes(installation.encoded(self.bundle.value))
        return floor, prior_sha

    def test_checked_forward_offer_repeats_under_same_placement_before_local_approval(self):
        from installer_public_chooser import CheckResult
        _, tip = self.enrolled_start()
        before = self.snapshot()
        with carrier.verified_enrolled_delivery(self.expected,self.members,self.volume) as live:
            old = live.start(tip)
            self.assertEqual(old.previous[1],tip)
            self.assertEqual(old.source,'kept')
        self.assertEqual(self.action('check'),(0,CheckResult.CHECK_INSTALL_KEEP_DATA.value))
        self.assertEqual(self.snapshot(),before)
        self.approve.assert_not_called()
        import installer_missing_apps_admission as admission
        original = admission._held_admission
        observed = []
        from contextlib import contextmanager
        @contextmanager
        def admitted(delivery, volume, authority, running):
            with original(delivery,volume,authority,running) as authorized:
                observation, driver, key = authorized
                observed.append((observation.kind, driver.request.receipt, observation.incoming,
                                 observation.previous, observation.floor, key))
                yield authorized
        with patch.object(admission,'_held_admission',side_effect=admitted):
            self.assertEqual(self.action('install'),76)  # real approval boundary declines in this fixture
        self.assertEqual(len(observed),2)
        self.assertEqual(observed[0],observed[1])
        self.approve.assert_called_once()
        self.assertEqual(self.approve.call_args.args[0],'update-apps-absent')
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assertEqual(self.snapshot(),before)
        self.assert_released()

    def complete_target(self, floor):
        """Install the existing release fixture's full runtime in the signed disposable carrier."""
        import shutil
        from desktop_release import native_identity_policy, release_inventory_bytes
        from installer_update_policy import _target
        from rollback_kit import inventory
        package = self.bundle
        value = package.value
        target, _, staged = floor.cases.setup.release('public-candidate','69205')
        profile = target['releaseProfile']
        runtime = package.runtime.with_name(profile['releaseID'])
        # Combine the enrolled-release product files with the independently qualified dependencies
        # already used by this disposable issuer. Keep the existing inventory and its trusted pin.
        shutil.copytree(staged['runtime'],runtime)
        for name in ('runtime', 'node_modules'):
            (runtime/name).rmdir()  # The enrolled-release fixture supplies these empty placeholders.
            shutil.copytree(package.runtime/name, runtime/name)
        shutil.copy2(package.runtime/'qualified-input-inventory.json', runtime/'qualified-input-inventory.json')
        owned=value['releaseProfile']['ownedPython']
        profile['ownedPython']=owned
        backend_path=runtime/'backend-release.json'
        backend=json.loads(backend_path.read_bytes())
        backend.update(ownedPython=owned,pythonVersion=owned['version'],pythonSha256=owned['launcherSha256'])
        backend_path.write_bytes(installation.encoded(backend))
        profile['qualifiedInventorySha256'] = value['releaseProfile']['qualifiedInventorySha256']
        (runtime/'scripts/release-profiles'/(profile['releaseID']+'.json')).write_bytes(installation.encoded(profile))
        shutil.rmtree(package.runtime)
        swift = 'native/zeroos/ControllerRelease.swift'
        (runtime/swift).parent.mkdir(parents=True)
        (runtime/swift).write_bytes(b'synthetic controller source')
        source_pin = sha256((runtime/swift).read_bytes()).hexdigest()
        proof = release_inventory_bytes(inventory(runtime))
        (package.root/'release-inventory.json').write_bytes(proof)
        value.update(releaseID=profile['releaseID'],releaseProfile=profile,frontendDigest=profile['frontendDigest'],
                     runtimeInventorySha256=sha256(proof).hexdigest(),
                     installationProfile={**target['installationProfile'],'controllerReleaseSourceSha256':source_pin},
                     sourceBinding={**target['sourceBinding'],'controllerSourceHashes':{swift:source_pin}})
        controller = json.loads((staged['controller']/package.package._CONTROLLER).read_bytes())
        controller['backendManifestSha256'] = sha256(backend_path.read_bytes()).hexdigest()
        controller['runtimeInventorySha256'] = value['runtimeInventorySha256']
        cutover = {'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest'],
                   'inventorySHA256':value['runtimeInventorySha256'],'qualification':False,
                   'issuer':{'identifier':signing.ISSUER_ID,'minimumEngine':2}}
        generated = {package.package._CONTROLLER:installation.encoded(controller),
                     package.package._CUTOVER:installation.encoded(cutover)}
        for path,raw in generated.items():
            (package.root/'zeroOS.app'/path).write_bytes(raw)
        (package.root/'ZER0.app/Contents/Resources/zer0-release.json').write_bytes(installation.encoded(
            {'schema':2,'releaseID':profile['releaseID'],'frontendDigest':profile['frontendDigest']}))
        for app in installation.APPS:
            plist_path = package.root/app/'Contents/Info.plist'
            info = plistlib.loads(plist_path.read_bytes())
            info.update(CFBundleVersion=profile['buildVersion'],ZeroOSIdentity=native_identity_policy(profile['identity']))
            plist_path.write_bytes(plistlib.dumps(info))
        value['apps'] = {name:inventory(package.root/name) for name in installation.APPS}
        description = decode(self.members[DESCRIPTION_MEMBER])
        description['target'] = _target(profile,value['runtimeInventorySha256'],value['matchedManifestSha256'])
        description['appsPayloadSha256'] = package.package.kind_two_digest(value['apps'],generated)
        raw = _encoded(description)
        self.members[DESCRIPTION_MEMBER] = raw
        value['releaseDescriptionSHA256'] = sha256(raw).hexdigest()
        (self.fx.entry.parents[1]/'Resources'/DESCRIPTION_MEMBER).write_bytes(raw)
        self.fx._publish_bytes(installation.encoded(value))

    def test_confirmed_forward_placement_preserves_an_unversioned_library_on_refusal(self):
        from installer_public_chooser import CheckResult
        floor, _ = self.enrolled_start()
        self.complete_target(floor)
        retained_runtime = floor.volume.identity_at(floor.driver.slots['runtime'])
        library = floor.driver.config/'model-library.json'
        unversioned = b'{"synthetic":"retained"}'
        library.write_bytes(unversioned)
        self.assertEqual(self.action('check'), (0, CheckResult.CHECK_INSTALL_KEEP_DATA.value))
        self.approve.side_effect = lambda action, pin: pin
        self.assertEqual(self.action('install'), 76)
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.launch.assert_not_called()
        self.assertEqual(library.read_bytes(), unversioned)
        self.assertEqual(floor.volume.identity_at(floor.driver.slots['runtime']), retained_runtime)
        self.assertFalse(floor.base.pending.exists())
        self.assertTrue(all(not (self.apps/app).exists() for app in installation.APPS))

    def test_confirmed_forward_placement_commits_using_the_public_entry(self):
        retained_library = (b'{"version":1,"folders":[],"approvals":[],"assignments":{"chat":null,'
                            b'"coding":null,"research":null},"overrides":[],"autoPick":false}')
        self.assert_committed_forward_placement(retained_library)

    def test_confirmed_forward_placement_commits_without_a_model_library(self):
        self.assert_committed_forward_placement(None)

    def assert_committed_forward_placement(self, retained_library):
        from installer_public_chooser import CheckResult
        from installer_missing_apps_progress import NativePlacementProgress
        from rollback_kit import inventory
        floor, _ = self.enrolled_start()
        self.complete_target(floor)
        retained_runtime = floor.volume.identity_at(floor.driver.slots['runtime'])
        library = floor.driver.config/'model-library.json'
        if retained_library is None:
            self.assertFalse(library.exists())
        else:
            library.write_bytes(retained_library)
        self.assertEqual(self.action('check'),(0,CheckResult.CHECK_INSTALL_KEEP_DATA.value))
        self.approve.side_effect = lambda action,pin:pin
        frames = []
        def displayed(frame):
            version, variant, approval, verb = frame.decode('ascii').split(' ')
            self.assertEqual((version,variant,approval),('zeroos-placement/1','update-apps-absent',
                                                        self.approve.call_args.args[1]))
            frames.append(verb)
            return 1
        with ExitStack() as host:
            host.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'stage_missing_apps',self.original_stage))
            host.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'stop',floor._run_placement.__globals__['APPLY_STOP']))
            host.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'start_closed',
                                           side_effect=floor.driver.start_closed.side_effect))
            host.enter_context(patch.object(issuer.EnrolledMissingAppsDriver,'retire',return_value=True))
            host.enter_context(patch('installer_missing_apps_progress.NativePlacementProgress',
                                    side_effect=lambda action,pin:NativePlacementProgress(action,pin,exchange=displayed)))
            self.assertEqual(self.action('install'),0)
        self.approve.assert_called_once()
        self.assertEqual(frames[-2:],['installed','finish'])
        self.assertFalse(floor.base.pending.exists())
        from installer_maintenance_engine import MARKER
        self.assertFalse((floor.driver.data/MARKER).exists())
        if retained_library is None:
            self.assertFalse(library.exists())
        else:
            self.assertEqual(library.read_bytes(),retained_library)
        self.assertEqual(floor.volume.identity_at(floor.driver.slots['runtime']),retained_runtime)
        for app in installation.APPS:
            self.assertEqual(inventory(self.apps/app),self.bundle.value['apps'][app])
        self.assert_released()

    # Public Fresh dispatch (L92 leftover): a clean Mac reaches the reviewed Fresh coordinator.
    def clean_mac(self):
        import shutil
        for path in (self.install_base, self.home/'settings', self.home/'selected'):
            shutil.rmtree(path)
        self.stack.enter_context(patch('installer_plan._port_blocker', return_value=None))
        self.fresh_native = []
        self.fresh_answer = 1
        self.approve_hook = None
        current = ctypes.CDLL

        def native(name, *args, **kwargs):
            lib = current(name, *args, **kwargs)
            if name is None:
                capability = Mock(return_value=1)
                approve = Mock(side_effect=lambda code, pin: self.approve_hook(code, pin) if self.approve_hook
                               else self.fresh_native.append((code, pin)) or self.fresh_answer)
                lib.zeroos_installer_fresh_capability = capability
                lib.zeroos_installer_approve_fresh = approve
            return lib
        self.stack.enter_context(patch.object(ctypes, 'CDLL', side_effect=native))

    def fresh_spy(self, outcome=None):
        import installer_fresh as fresh
        import installer_fresh_coordinator as coordinator
        seen = []
        boundary = self

        class Spy:
            def __init__(self, home, applications, package, manifest, manifest_bytes, volume, authority,
                         reverify_payload, *, running_issuer, sealed_members=None, expected_signing=None, runtime_descriptor=None):
                seen.append(dict(home=home, applications=applications, package=package, manifest=manifest,
                                 raw=manifest_bytes, volume=volume, authority=authority,
                                 reverify=reverify_payload, running_issuer=running_issuer,
                                 sealed_members=sealed_members))

            def install(self, token, **options):
                row = seen[-1]
                row['token'], row['options'] = token, options
                row['offer'] = fresh.read_unified_install_offer(row['home'], row['package'], token)
                row['reverified'] = row['reverify']()
                row['issuer'] = row['running_issuer']()
                row['capability'] = row['authority'].fresh_capability()
                row['approved'] = row['authority'].approve_fresh('install', 'a'*64)
                if outcome is not None:
                    raise outcome
                if row['approved'] is not True:
                    raise ValueError('The installation was not approved on this computer.')
                return boundary.home/'receipt.json'
        real = coordinator._FreshCoordinator

        class Checked(Spy):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                # The reviewed constructor's own scope checks accept exactly these delivery inputs.
                seen[-1]['real'] = real(*args, **kwargs)
        self.stack.enter_context(patch.object(coordinator, '_FreshCoordinator', Checked))
        return seen

    def test_clean_mac_check_offers_fresh_install_without_writes(self):
        self.clean_mac()
        before = self.snapshot()
        with patch.object(actions.platform,'mac_ver',return_value=('26.1',(),'')):
            self.assertEqual(self.action('check'), (0, 'platform-unsupported'))
        self.assertEqual(self.action('check'), (0, 'check-install'))
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.install_base.exists())
        self.approve.assert_not_called()

    def test_read_only_progress_frames_leave_check_result_unchanged(self):
        self.clean_mac()
        with patch.object(finder, '_progress') as progress:
            self.assertEqual(self.action('check', progress=True), (0, 'check-install'))
        self.assertEqual([entry.args for entry in progress.call_args_list], [(True,1), (True,2), (True,8)])

    def assert_fresh_released(self):
        with finder.single_finder_writer(self.install_base):
            pass
        self.assertEqual([p.name for p in self.marker_dir.iterdir()], ['marker'])

    def test_clean_mac_install_dispatches_the_fresh_coordinator_with_the_verified_issuer(self):
        from installer_signing_trust import read_manifest_signing
        self.clean_mac()
        seen = self.fresh_spy()
        self.assertEqual(self.action('install'), 0)
        row, = seen
        self.assertEqual(row['home'], self.home)
        self.assertEqual(str(row['applications']), '/Applications')
        self.assertEqual(row['raw'], self.fx.manifest.read_bytes())
        self.assertEqual(sha256(row['raw']).hexdigest(), row['package'][1])
        self.assertEqual(row['manifest'], self.bundle.value)
        self.assertIs(row['volume'], self.volume)
        self.assertEqual(row['sealed_members'], self.members)
        self.assertEqual(json.loads(row['raw']), row['manifest'])
        self.assertEqual((row['real'].package, row['real'].manifest_bytes, row['real'].running_issuer),
                         (row['package'], row['raw'], row['running_issuer']))
        # The floor's issuer is the delivery's natively verified running issuer (N249, R-CH N3).
        self.assertIs(row['running_issuer'].__func__, issuer._AuthenticatedEnrolledDelivery.running_issuer)
        self.assertIs(type(row['running_issuer'].__self__), issuer._AuthenticatedEnrolledDelivery)
        self.assertEqual(row['issuer']['team'], read_manifest_signing(row['manifest']).team)
        self.assertEqual(row['issuer']['team'], self.expected['team'])
        self.assertIs(row['reverified'], True)
        # F6 §4.4: the coordinator also receives the Install request pipe's private duplicate (o2 below).
        self.assertEqual(set(row['options']), {'progress_enabled', 'cancel_fd'})
        self.assertIs(row['options']['progress_enabled'], False)
        self.assertEqual(row['offer'][1]['token'], row['token'])
        self.assertIs(row['capability'], True)
        self.assertIs(row['approved'], True)
        self.assertEqual(self.fresh_native, [(1, b'a'*64)])
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        # The one-use offer never outlives the Install action.
        self.assertEqual(list((self.install_base/'finder-fresh-offers').iterdir()), [])
        # The live delivery expired with the action.
        with self.assertRaises(issuer.CutoverRefusal):
            row['running_issuer']()
        self.assert_fresh_released()

    @mapped_runtime
    def test_fresh_click_reads_signed_ai_contents_once_and_standalone_check_still_walks(self):
        import installer_runtime_package as runtime
        self.clean_mac()
        seen = self.fresh_spy()
        leaf = self.bundle.runtime/'ai-runtime/lib/site-packages/fixture.py'
        observed = []
        open_file = Path.open

        def counted(path, *args, **kwargs):
            if path == leaf:
                observed.append(path)
            return open_file(path, *args, **kwargs)

        with (patch.object(carrier, '_read_only', return_value=True),
              patch.object(runtime, '_file_matches', wraps=runtime._file_matches) as hashed,
              patch.object(self.bundle.package, '_stamp', wraps=self.bundle.package._stamp) as stamp,
              patch.object(Path, 'open', counted)):
            self.assertEqual(self.action('install', fresh_only=True), 0)
            self.assertEqual(observed, [leaf])
            self.assertEqual(hashed.call_count, 0)
            # Admission (2), destination (2), coordinator construction and one spy recheck.
            self.assertEqual(stamp.call_count, 6)
            self.assertEqual(self.bundle.release_check.call_count, 1)
            self.assertIn('_fresh_package_fd', self.bundle.release_check.call_args.kwargs)
            self.assertTrue(seen[0]['real']._fresh_runtime())
            self.assertTrue(seen[0]['reverified'])
            self.assertEqual(self.fresh_native, [(1, b'a'*64)])
            self.assertEqual(self.action('check'), (0, 'check-install'))
            self.assertEqual(observed, [leaf, leaf])
            self.assertGreater(hashed.call_count, 0)
            self.assertEqual(self.bundle.release_check.call_count, 2)
            self.assertNotIn('_fresh_package_fd', self.bundle.release_check.call_args.kwargs)

    def test_fresh_click_retains_the_alias_link_count_rule(self):
        self.clean_mac()
        seen = self.fresh_spy()
        alias = self.bundle.runtime/'ai-runtime/bin/python'
        with patch.object(carrier, '_read_only', return_value=True):
            os.link(alias, self.scratch/'same-link', follow_symlinks=False)
            self.assertEqual(alias.lstat().st_nlink, 2)
            self.assertEqual(self.action('install', fresh_only=True), 76)
            self.assertFalse(seen)
            self.assertFalse(self.install_base.exists())
            (self.scratch/'same-link').unlink()
            self.assertEqual(self.action('install', fresh_only=True), 0)
            self.assertEqual(seen[0]['real']._fresh_runtime()['layout'], 'venv')
    test_fresh_click_retains_the_alias_link_count_rule.mapped_runtime = 'venv'

    @mapped_runtime
    def test_read_only_mount_changed_during_classification_refuses(self):
        import installer_runtime_package as runtime
        self.clean_mac()
        seen = self.fresh_spy()
        original = runtime.verified_runtime_projection
        def changed(*args):
            result = original(*args)
            read_only.return_value = False
            return result
        with (patch.object(carrier, '_read_only', return_value=True) as read_only,
              patch.object(runtime, 'verified_runtime_projection', side_effect=changed)):
            self.assertEqual(self.action('install', fresh_only=True), 76)
        self.assertFalse(seen)
        self.assertFalse(self.install_base.exists())
        self.assertEqual(self.fresh_native, [])

    @mapped_runtime
    def test_writable_fresh_click_still_reads_the_runtime_tree(self):
        import installer_runtime_package as runtime
        self.clean_mac()
        self.fresh_spy()
        with (patch.object(carrier, '_read_only', return_value=False),
              patch.object(runtime, '_file_matches', wraps=runtime._file_matches) as hashed):
            self.assertEqual(self.action('install', fresh_only=True), 0)
            self.assertGreater(hashed.call_count, 0)
            self.assertGreater(self.bundle.release_check.call_count, 1)
            for call in self.bundle.release_check.call_args_list:
                self.assertNotIn('_fresh_package_fd', call.kwargs)

    @mapped_runtime
    def test_fresh_refuses_a_stable_ai_stat_size_disagreement_before_approval(self):
        import rollback_kit
        self.clean_mac()
        seen = self.fresh_spy()
        leaf = self.bundle.runtime/'ai-runtime/lib/site-packages/fixture.py'
        original = leaf.stat()
        data = leaf.read_bytes()
        readings = []
        real_stat, real_fstat, real_lstat = os.stat, os.fstat, Path.lstat

        class WrongSize:
            st_size = original.st_size + 1

            def __getattr__(self, name):
                return getattr(original, name)

        def altered(info, kind):
            if os.path.samestat(info, original):
                readings.append(kind)
                return WrongSize()
            return info

        # Both named and opened observations agree forever, including every stamp.
        # Only the comparison with the actual and signed length can reject this.
        with (patch.object(carrier, '_read_only', return_value=True),
              # Python 3.9 Path.lstat uses its own accessor, separate from os.stat.
              patch.object(Path, 'lstat', lambda path: altered(real_lstat(path), 'lstat')),
              patch.object(os, 'stat', lambda *a, **kw: altered(real_stat(*a, **kw), 'name')),
              patch.object(os, 'fstat', lambda fd: altered(real_fstat(fd), 'fd')),
              patch.object(rollback_kit, 'refuse', wraps=rollback_kit.refuse) as refused):
            self.assertEqual(self.action('install', fresh_only=True), 10)
        refused.assert_called_once_with('FILE_SIZE_MISMATCH: ai-runtime/lib/site-packages/fixture.py')
        self.assertEqual(set(readings), {'name', 'lstat', 'fd'})
        self.assertEqual(leaf.read_bytes(), data)
        self.assertFalse(seen)
        self.assertFalse(self.install_base.exists())
        self.assertEqual(self.fresh_native, [])

    @mapped_runtime
    def test_tampered_ai_file_before_fresh_admission_never_reaches_approval(self):
        self.clean_mac()
        path = self.bundle.runtime/'ai-runtime/lib/site-packages/fixture.py'
        path.chmod(0o644)
        path.write_bytes(b'altered')
        path.chmod(0o444)
        before = self.snapshot()
        with patch.object(carrier, '_read_only', return_value=True):
            self.assertEqual(self.action('install', fresh_only=True), 10)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.fresh_native, [])

    @mapped_runtime
    def test_mutation_during_fresh_classification_refuses_before_approval(self):
        import installer_runtime_package as runtime
        self.clean_mac()
        seen = self.fresh_spy()
        original = runtime.verified_runtime_projection
        def changed(*args):
            result = original(*args)
            leaf = self.bundle.runtime/'ai-runtime/lib/site-packages/fixture.py'
            leaf.chmod(0o644)
            leaf.write_bytes(b'altered')
            leaf.chmod(0o444)
            return result
        with (patch.object(carrier, '_read_only', return_value=True),
              patch.object(runtime, 'verified_runtime_projection', side_effect=changed) as projection):
            self.assertEqual(self.action('install', fresh_only=True), 76)
        self.assertTrue(projection.called)
        self.assertFalse(seen)
        self.assertFalse(self.install_base.exists())
        self.assertEqual(self.fresh_native, [])

    @mapped_runtime
    def test_fresh_admission_still_requires_the_runtime_platform(self):
        import installer_runtime_package as runtime
        self.clean_mac()
        with (patch.object(carrier, '_read_only', return_value=True),
              patch.object(runtime.platform, 'system', return_value='unsupported')):
            self.assertEqual(self.action('install', fresh_only=True), 76)
        self.assertFalse(self.install_base.exists())
        self.assertEqual(self.fresh_native, [])

    def test_clean_read_only_install_verifies_the_package_once(self):
        self.clean_mac()
        seen = self.fresh_spy()
        with (patch.object(carrier, '_read_only', return_value=True),
              patch('installer_finder._progress') as progress):
            self.assertEqual(self.action('install', progress=True), 0)
        stages = [call.args[1] for call in progress.call_args_list]
        self.assertEqual(stages.count(1), 1)
        self.assertNotIn(7, stages)
        self.assertEqual(self.bundle.release_check.call_count, 1)
        self.assertTrue(seen[0]['reverified'])
        self.assertEqual(self.fresh_native, [(1, b'a'*64)])
        self.assert_fresh_released()

    def test_first_click_accepts_fresh_and_requests_check_for_a_changed_layout(self):
        before = self.snapshot()
        self.assertEqual(self.action('install', fresh_only=True), 9)
        self.assertEqual(self.snapshot(), before)
        self.clean_mac()
        seen = self.fresh_spy()
        with patch.object(carrier, '_read_only', return_value=True):
            self.assertEqual(self.action('install', fresh_only=True), 0)
        self.assertTrue(seen[0]['reverified'])
        self.assert_fresh_released()

    def test_first_click_cannot_enter_keep_data_install(self):
        self.enrolled_start()
        self.assertEqual(self.action('check')[1], 'check-install-keep-data')
        before = self.snapshot()
        self.assertEqual(self.action('install', fresh_only=True), 9)
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.assertEqual(self.snapshot(), before)

    def test_first_click_reports_package_or_process_verification_failure_before_writes(self):
        before = self.snapshot()
        for owner, name in ((self.bundle.release_check, 'side_effect'), (carrier, 'require_presenter'),
                            (signing, 'require_running_issuer')):
            with self.subTest(check=name):
                refusal = ValueError('unverified fixture')
                fault = patch.object(owner, name, refusal) if name == 'side_effect' else patch.object(
                    owner, name, side_effect=refusal)
                with fault:
                    self.assertEqual(self.action('install', fresh_only=True), 10)
                self.assertEqual(self.snapshot(), before)

    def test_read_only_package_change_during_approval_never_reaches_setup(self):
        import installer_fresh as fresh
        self.remove_ready()

        def approve(code, pin):
            self.fresh_native.append((code, pin))
            (self.bundle.runtime/'scripts'/'launcher.py').write_bytes(b'changed during approval')
            return 1

        self.approve_hook = approve
        with (patch.object(carrier, '_read_only', return_value=True), patch.object(fresh, 'run_setup') as setup):
            self.assertEqual(self.action('install', fresh_only=True), 76)
        self.assertEqual([code for code, _ in self.fresh_native], [1])
        self.assertEqual(self.bundle.release_check.call_count, 1)
        setup.assert_not_called()
        self.assertFalse((self.install_base/fresh.FRESH_ATTEMPT).exists())
        self.assertFalse((self.home/'ZeroOS').exists())
        self.assert_fresh_released()

    def test_refused_fresh_install_leaves_no_offer_and_checks_again(self):
        self.clean_mac()
        self.fresh_answer = 0
        self.fresh_spy()
        self.assertEqual(self.action('install'), 76)
        # F5 (gate 2026-12-07-205-installer-remove §4.1): a Decline leaves neither the offer nor its folders.
        self.assertFalse(os.path.lexists(self.install_base/'finder-fresh-offers'))
        self.assertFalse(os.path.lexists(self.install_base))
        self.assertEqual(self.action('check'), (0, 'check-install'))

    # F5: Decline removes exactly the folders this run created, under one Finder-mutex acquisition.
    def support_tree(self):
        parent = self.install_base.parent
        if not os.path.lexists(parent):
            return None
        rows = {}
        for path in (parent, *sorted(parent.rglob('*'))):
            info = path.lstat()
            rows[str(path.relative_to(parent))] = (info.st_ino, info.st_mode,
                                                   path.read_bytes() if path.is_file() and not path.is_symlink() else None)
        return rows

    def fresh_clean(self):
        import shutil
        if not hasattr(self, 'fresh_native'):
            self.clean_mac()
        elif os.path.lexists(self.install_base):
            shutil.rmtree(self.install_base)
        self.fresh_native.clear()

    def decline(self, during=None):
        self.fresh_answer = 0
        seen = self.fresh_spy()
        if during is not None:
            import installer_fresh_coordinator as coordinator
            spy = coordinator._FreshCoordinator
            install = spy.install

            def declined(this, token, **options):
                during()
                return install(this, token, **options)
            self.stack.enter_context(patch.object(spy, 'install', declined))
        self.assertEqual(self.action('install'), 76)
        self.assertEqual([code for code, _ in self.fresh_native], [1])
        return seen

    def test_declined_fresh_install_leaves_the_home_tree_byte_identical(self):
        self.clean_mac()
        before = self.support_tree()
        self.decline()
        self.assertEqual(self.support_tree(), before)
        self.assertFalse(os.path.lexists(self.install_base))
        self.assertEqual([p.name for p in self.marker_dir.iterdir()], ['marker'])

    def test_decline_keeps_an_existing_support_and_removes_only_its_new_offer_folder(self):
        self.clean_mac()
        self.install_base.mkdir(mode=0o700)
        before = self.support_tree()
        self.decline()
        self.assertEqual(self.support_tree(), before)
        self.assertEqual(list(self.install_base.iterdir()), [])

    def test_decline_cleanup_keeps_a_non_empty_or_replaced_folder(self):
        offers = self.install_base/'finder-fresh-offers'

        def replace_offers():
            # The same offer file in an identical new folder: a different folder identity.
            offer, = offers.iterdir()
            raw = offer.read_bytes()
            offer.unlink()
            offers.rmdir()
            offers.mkdir(mode=0o700)
            offer.write_bytes(raw)
            offer.chmod(0o600)
        for name, change, kept in (
                ('foreign file in support', lambda: (self.install_base/'foreign').write_bytes(b'kept'), {'foreign'}),
                ('foreign file in offers', lambda: (offers/'foreign').write_bytes(b'kept'), {'finder-fresh-offers'}),
                ('replaced offer folder', replace_offers, {'finder-fresh-offers'})):
            with self.subTest(name):
                self.fresh_clean()
                self.decline(during=change)
                self.assertEqual({p.name for p in self.install_base.iterdir()}, kept)
                if name == 'foreign file in offers':
                    self.assertEqual([p.name for p in offers.iterdir()], ['foreign'])
                for path in (self.install_base/'foreign', offers/'foreign'):
                    if path.exists():
                        self.assertEqual(path.read_bytes(), b'kept')

    def test_decline_keeps_application_support_created_by_make_owned(self):
        import shutil
        self.clean_mac()
        shutil.rmtree(self.home/'Library')
        self.decline()
        self.assertTrue((self.home/'Library/Application Support').is_dir())
        self.assertEqual(list((self.home/'Library/Application Support').iterdir()), [])
        self.assertFalse(os.path.lexists(self.install_base))

    def test_decline_cleanup_takes_the_finder_mutex_once(self):
        self.clean_mac()
        events = []
        real_writer = finder.single_finder_writer
        real_rmdir = os.rmdir

        def counted(root):
            events.append(('mutex', Path(root).name))
            return real_writer(root)

        def observed(path, *args, **kwargs):
            try:
                with real_writer(self.install_base):
                    held = False
            except (BlockingIOError, OSError, ValueError):
                held = True
            events.append(('rmdir', str(path), held))
            return real_rmdir(path, *args, **kwargs)
        self.stack.enter_context(patch.object(finder, 'single_finder_writer', side_effect=counted))
        self.stack.enter_context(patch.object(os, 'rmdir', side_effect=observed))
        self.decline()
        self.assertEqual(events, [('mutex', 'zeroOS'), ('mutex', 'zeroOS'),
                                  ('rmdir', 'finder-fresh-offers', True), ('rmdir', 'zeroOS', True)])
        self.assertFalse(os.path.lexists(self.install_base))

    def test_decline_does_not_claim_a_folder_created_by_another_run(self):
        real_mkdir = os.mkdir
        for name in ('zeroOS', 'finder-fresh-offers'):
            with self.subTest(name):
                self.fresh_clean()
                raced = []

                def racing(path, *args, **kwargs):
                    # Another run creates the same folder between this run's absence check and its mkdir.
                    if Path(path).name == name and not raced:
                        target = Path(path) if kwargs.get('dir_fd') is None else None
                        if target is None:
                            real_mkdir(path, *args, **kwargs)
                        else:
                            real_mkdir(target, 0o700)
                        raced.append(path)
                    return real_mkdir(path, *args, **kwargs)
                with patch.object(os, 'mkdir', side_effect=racing):
                    self.decline()
                self.assertEqual(len(raced), 1)
                self.assertTrue((self.install_base/'finder-fresh-offers' if name != 'zeroOS' else self.install_base).is_dir())

    def test_fresh_approval_is_closed_to_install_and_finish(self):
        self.clean_mac()
        with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
            authority = actions._presenter_authority(live)
            self.assertIs(authority.approve_fresh('finish', 'b'*64), True)
            # Gate 2026-12-07-205-installer-remove §4.5: Remove is native approval code 4.
            self.assertIs(authority.approve_fresh('remove', 'c'*64), True)
            for other in ('update', 'cancel', 'Remove', 'remove '):
                self.assertIs(authority.approve_fresh(other, 'c'*64), False)
            self.assertIs(authority.approve_fresh('install', 'not-a-digest'), False)
            self.peer.return_value = 0
            with self.assertRaises(issuer.CutoverRefusal):
                authority.approve_fresh('install', 'd'*64)
        self.assertEqual(self.fresh_native, [(2, b'b'*64), (4, b'c'*64)])

    def test_occupied_destination_never_reaches_the_fresh_coordinator(self):
        self.clean_mac()
        seen = self.fresh_spy()
        for occupy in (lambda: (self.install_base/'releases/disposable/.zeroos-runtime').mkdir(parents=True, mode=0o700),
                       lambda: (self.apps/installation.APPS[0]).mkdir()):
            occupy()
            before = self.snapshot()
            self.assertNotEqual(self.action('check')[1], 'check-install')
            self.assertEqual(self.action('install'), 76)
            self.assertEqual(seen, [])
            self.assertEqual(self.snapshot(), before)
            self.assertEqual(self.fresh_native, [])

    # Gate 2026-12-07-205-install-cancel (F6) §4.4, §8 o1-o5: the Install request pipe carries the Cancel byte.
    ENTRY_PROGRAM = '\n'.join([
        'import json, os, stat, subprocess, sys',
        'sys.path.insert(0, "scripts")',
        'import installer_official_actions as actions, installer_public_signing, installer_unified_entry as entry',
        'installer_public_signing.require_running_issuer = lambda *a, **k: None',
        'seen = {}',
        'def official(action, members, signing, *, progress_enabled=False, cancel_fd=None, **options):',
        '    info = os.fstat(cancel_fd)',
        '    seen.update(action=action, progress=progress_enabled, fd=cancel_fd, fifo=stat.S_ISFIFO(info.st_mode),',
        '                links=info.st_nlink, inheritable=os.get_inheritable(cancel_fd),',
        '                stdin_null=os.path.samestat(os.fstat(0), os.stat("/dev/null")))',
        '    seen["fresh_only"] = options.get("fresh_only", False)',
        '    seen["child"] = subprocess.run(["/bin/cat"], capture_output=True, timeout=5).stdout.hex()',
        '    seen["byte"] = os.read(cancel_fd, 8).hex()',
        '    return 0',
        'actions._official_action = official',
        'code = entry.main(["--finder-install"], release_members={"member": "pin"}, official_signing=object())',
        'print(json.dumps(dict(seen, code=code)))',
    ])

    def entry_child(self, data):
        import subprocess
        child = subprocess.Popen(['/usr/bin/python3', '-I', '-B', '-c', self.ENTRY_PROGRAM],
                                 cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            child.stdin.write(data)
            child.stdin.flush()
            # The writer stays open, as the native window keeps it: the frame alone must not block.
            child.wait(timeout=20)
        finally:
            child.stdin.close()
            out, err = child.stdout.read(), child.stderr.read()
            child.stdout.close()
            child.stderr.close()
            if child.poll() is None:
                child.kill()
                child.wait()
        self.assertEqual(child.returncode, 0, err)
        return json.loads(out)

    def test_official_install_reads_the_exact_frame_and_keeps_stdin_for_cancel(self):
        for prefix in (b'', b'progress\n'):
            with self.subTest(progress=bool(prefix)):
                seen = self.entry_child(prefix + b'zeroos-finder-install/1\n\x01')
                self.assertEqual((seen['code'], seen['action'], seen['progress']), (0, '--finder-install', bool(prefix)))
                self.assertGreaterEqual(seen['fd'], 3)
                self.assertEqual((seen['fifo'], seen['links'], seen['inheritable']), (True, 0, False))
                self.assertIs(seen['stdin_null'], True)
                self.assertEqual(seen['byte'], '01')

    def test_first_click_frame_keeps_a_queued_cancel_byte(self):
        for prefix in (b'', b'progress\n'):
            with self.subTest(progress=bool(prefix)):
                seen = self.entry_child(prefix + b'zeroos-finder-install-fresh/1\n\x01')
                self.assertEqual((seen['code'], seen['progress'], seen['fresh_only'], seen['byte']),
                                 (0, bool(prefix), True, '01'))

    def test_issuer_children_never_inherit_the_cancel_pipe(self):
        seen = self.entry_child(b'progress\nzeroos-finder-install/1\n\x01')
        self.assertEqual(seen['child'], '')
        self.assertEqual(seen['byte'], '01')

    def test_official_install_passes_the_cancel_channel_to_the_coordinator(self):
        from installer_update_progress import cancel_pipe
        self.clean_mac()
        seen = self.fresh_spy()
        channels = []
        real = actions._fresh_install
        def observed(*args, **kwargs):
            fd = kwargs.get('cancel_fd')
            channels.append((fd, fd is not None and cancel_pipe(fd), self.install_writer))
            os.write(self.install_writer, b'\x01')
            self.assertEqual(os.read(fd, 1), b'\x01')
            return real(*args, **kwargs)
        with patch.object(actions, '_fresh_install', side_effect=observed):
            self.assertEqual(self.action('install'), 0)
        (fd, piped, _), = channels
        self.assertIs(piped, True)
        self.assertEqual(seen[0]['options'], {'progress_enabled': False, 'cancel_fd': fd})

    def test_install_exit_codes(self):
        import installer_fresh as fresh
        self.clean_mac()
        for outcome, code in ((None, 0), (fresh.InstallCancelled('Installation cancelled. Nothing was installed.'), 3),
                              (fresh.InstallStopped('stopped'), 6), (ValueError('refused'), 76)):
            with self.subTest(outcome=outcome):
                self.fresh_clean()
                self.fresh_spy(outcome)
                self.assertEqual(self.action('install'), code)

    def test_install_exit_codes_through_the_coordinator(self):
        # Decline is 3, a Cancel read at P0 is 3 with byte 40, and a failed reverse after byte 40 is 76.
        # Only a read at P0-P4 sends 40.
        import installer_fresh as fresh
        self.clean_mac()
        self.real_fresh_coordinator()
        for case, expected, frames in (('decline', 3, False), ('cancel', 3, True), ('reverse-fails', 76, True),
                                       ('late', None, False)):
            with self.subTest(case=case):
                self.fresh_clean()
                self.fresh_answer = 0 if case == 'decline' else 1
                sent = []
                with ExitStack() as stack:
                    for module in (finder, fresh):
                        stack.enter_context(patch.object(module, '_progress', side_effect=lambda on, stage: sent.append(stage)))
                    if case == 'reverse-fails':
                        import installer_fresh_coordinator as coordinator
                        stack.enter_context(patch.object(coordinator._FreshCoordinator, '_remove_locked',
                                                         side_effect=ValueError('reverse stopped')))
                        stack.enter_context(self.cancel_after(fresh, 'write_unified_records'))
                    if case == 'late':
                        stack.enter_context(self.cancel_after(fresh, 'run_setup', before=True))
                    code = self.action('install', progress=True, cancel=case == 'cancel')
                if case == 'late':
                    # Setup is stopped by the fixture; the queued byte is read at no later poll.
                    self.assertEqual(code, 76)
                    self.assertNotIn(40, sent)
                    continue
                self.assertEqual(code, expected)
                self.assertEqual(40 in sent, frames)

    def real_fresh_coordinator(self):
        """The reviewed coordinator up to Setup, which the fixture stops (as in the real-coordinator test below)."""
        import installer_fresh as fresh
        self.stack.enter_context(patch('qualification.require_free_ports'))
        account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        self.stack.enter_context(patch('qualification.actual_account', return_value=account))
        self.stack.enter_context(patch('identity_selection.actual_account', return_value=account))
        publication = fixture('installer-transaction.test.py', 'FreshPublicationVolume')

        class Volume(publication):
            def mount_identity(self):
                return list(self.identity_at(self.root))
        self.volume = Volume(0x9389219c64b74d009a2956365911f41a, self.scratch)

        def stop_setup(package, home, manifest):
            raise InterruptedError('fixture stops before Setup')
        self.stack.enter_context(patch.object(fresh, 'run_setup', side_effect=stop_setup))

    def cancel_after(self, owner, name, *, before=False):
        real = getattr(owner, name)
        def wrapped(*args, **kwargs):
            if before:
                os.write(self.install_writer, b'\x01')
            result = real(*args, **kwargs)
            os.write(self.install_writer, b'\x01')
            return result
        return patch.object(owner, name, wrapped)

    def test_check_after_a_cancel_shows_install_and_a_second_install_reaches_approval(self):
        import installer_fresh as fresh
        import login_binding
        self.clean_mac()
        self.real_fresh_coordinator()
        self.install_base.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        before = self.support_tree()
        for point in ('approval', 'records'):
            with self.subTest(point=point):
                self.fresh_native.clear()
                with ExitStack() as stack:
                    if point == 'approval':
                        self.approve_hook = lambda code, pin: (self.fresh_native.append((code, pin)),
                                                               os.write(self.install_writer, b'\x01'), 1)[-1]
                    else:
                        self.approve_hook = None
                        stack.enter_context(self.cancel_after(fresh, 'write_unified_records'))
                    self.assertEqual(self.action('install'), 3)
                self.approve_hook = None
                self.assertEqual([code for code, _ in self.fresh_native], [1])
                # §4.3 allow-list: support itself (approval passed), an empty installation.lock, an empty
                # installer-starting. No offer folder, fence, records, workspace or apps.
                after = self.support_tree()
                support = str(self.install_base.relative_to(self.install_base.parent))
                allowed = {support, support+'/installation.lock', support+'/installer-starting'}
                self.assertEqual({k: v for k, v in after.items() if k not in allowed}, before)
                self.assertLessEqual(set(after) - set(before), allowed)
                self.assertEqual(after[support+'/installation.lock'][2], b'')
                if support+'/installer-starting' in after:
                    self.assertEqual(list((self.install_base/'installer-starting').iterdir()), [])
                for name in (fresh.FRESH_ATTEMPT, login_binding.RECORD, 'finder-fresh-offers'):
                    self.assertFalse(os.path.lexists(self.install_base/name))
                self.assertFalse(any(os.path.lexists(self.apps/name) for name in installation.APPS))
                self.assertEqual(self.action('check'), (0, 'check-install'))
        # A second Install reaches approval again and its fence (Setup is stopped by the fixture).
        self.fresh_native.clear()
        self.assertEqual(self.action('install'), 76)
        self.assertEqual([code for code, _ in self.fresh_native], [1])
        self.assertTrue((self.install_base/fresh.FRESH_ATTEMPT).is_file())

    def test_clean_mac_install_reaches_the_real_coordinator_approval_and_fence(self):
        # Without a spy: the public action runs the reviewed coordinator up to Setup, which is stopped.
        import installer_fresh as fresh
        self.clean_mac()
        self.stack.enter_context(patch('qualification.require_free_ports'))
        # The native entry sets HOME from the password database before Python starts (establishAccountHome).
        account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        self.stack.enter_context(patch('qualification.actual_account', return_value=account))
        self.stack.enter_context(patch('identity_selection.actual_account', return_value=account))
        publication = fixture('installer-transaction.test.py', 'FreshPublicationVolume')

        class Volume(publication):
            def mount_identity(self):
                return list(self.identity_at(self.root))
        self.volume = Volume(0x9389219c64b74d009a2956365911f41a, self.scratch)
        setups = []
        def stop_setup(package, home, manifest):
            setups.append((package, home))
            self.assertTrue((self.install_base/fresh.FRESH_ATTEMPT).is_file())
            raise InterruptedError('fixture stops before Setup')
        self.stack.enter_context(patch.object(fresh, 'run_setup', side_effect=stop_setup))
        self.assertEqual(self.action('install'), 76)
        (package, home), = setups
        self.assertEqual(home, self.home)
        self.assertEqual(package[1], sha256(self.fx.manifest.read_bytes()).hexdigest())
        code, pin = self.fresh_native[0]
        self.assertEqual((len(self.fresh_native), code), (1, 1))
        attempt = fresh.read_unified_attempt(self.install_base)
        self.assertEqual(attempt['approval'], pin.decode('ascii'))
        self.assertEqual(attempt['manifestSHA256'], package[1])
        self.assertEqual(list((self.install_base/'finder-fresh-offers').iterdir()), [])
        # The fence holds: nothing offers Install. Gate 2026-12-07-205-installer-remove §4.3: a fence stopped
        # before any Setup output is the X2 state; Check offers Remove (setup-interrupted), never Install.
        self.assertEqual(self.action('check'), (0, 'setup-interrupted'))
        # Public Finish: the real read-only probe refuses an unfinished Setup; Finish asks nothing, keeps the fence.
        before = self.snapshot()
        self.assertEqual(self.action('finish'), 76)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(fresh.read_unified_attempt(self.install_base), attempt)
        self.assertEqual(len(self.fresh_native), 1)
        self.approve.assert_not_called()
        self.stage.assert_not_called()
    # Public Finish (204 slice 9): an interrupted Fresh install reaches the existing Finish owner.
    def interrupted_fresh(self):
        import installer_fresh as fresh
        self.clean_mac()
        self.install_base.mkdir(mode=0o700)
        fence = self.install_base/fresh.FRESH_ATTEMPT
        fence.write_bytes(b'{"fixture":"interrupted Fresh attempt"}')
        fence.chmod(0o600)
        return fence

    def finish_spy(self, *, probe=None, outcome=None):
        import installer_fresh_coordinator as coordinator
        seen = {'built': [], 'probed': [], 'finished': []}
        boundary = self
        real = coordinator._FreshCoordinator

        def mutex_held():
            try:
                with finder.single_finder_writer(boundary.install_base):
                    return False
            except BlockingIOError:
                return True

        class Spy:
            def __init__(self, home, applications, package, manifest, manifest_bytes, volume, authority,
                         reverify_payload, *, running_issuer, sealed_members=None, expected_signing=None):
                # The reviewed constructor's own scope checks accept exactly these delivery inputs.
                real(home, applications, package, manifest, manifest_bytes, volume, authority, reverify_payload,
                     running_issuer=running_issuer, sealed_members=sealed_members, expected_signing=expected_signing)
                self.row = dict(home=home, applications=applications, package=package, manifest=manifest,
                                raw=manifest_bytes, volume=volume, authority=authority, reverify=reverify_payload,
                                running_issuer=running_issuer, sealed_members=sealed_members)
                seen['built'].append(self.row)

            def inspect_finish(self, *, finder_guard=None):
                seen['probed'].append(mutex_held())
                if probe is not None:
                    raise probe
                return {'fixture': 'finish snapshot'}

            def finish(self):
                row = self.row
                row['mutex_free_at_finish'] = not mutex_held()
                row['reverified'] = row['reverify']()
                # R-CJ finding 5 (X10): the shared helper is wired to the held package's re-verification.
                with patch.object(issuer._AuthenticatedEnrolledDelivery, 'checked_manifest',
                                  return_value={**row['manifest'], 'releaseID': 'changed'}):
                    row['reverified_after_change'] = row['reverify']()
                row['issuer'] = row['running_issuer']()
                row['approved'] = row['authority'].approve_fresh('finish', 'e'*64)
                seen['finished'].append(row)
                if outcome is not None:
                    raise outcome
                return boundary.home/'receipt.json'

            def install(self, token, **options):
                raise AssertionError('Finish never starts a new installation')
        self.stack.enter_context(patch.object(coordinator, '_FreshCoordinator', Spy))
        return seen

    def test_finishable_fence_check_offers_finish_without_writes(self):
        self.interrupted_fresh()
        seen = self.finish_spy()
        before = self.snapshot()
        self.assertEqual(self.action('check'), (0, 'install-record-missing'))
        self.assertEqual(self.snapshot(), before)
        # The read-only probe ran once, under the Check's Finder mutex, over the delivery's verified inputs.
        self.assertEqual(seen['probed'], [True])
        row, = seen['built']
        self.assertEqual(row['raw'], self.fx.manifest.read_bytes())
        self.assertEqual(row['sealed_members'], self.members)
        self.assertIs(row['running_issuer'].__func__, issuer._AuthenticatedEnrolledDelivery.running_issuer)
        self.assertEqual(seen['finished'], [])
        self.assertEqual(self.fresh_native, [])
        self.approve.assert_not_called()
        self.assert_fresh_released()

    def test_unproven_fence_stays_fenced_and_finish_never_reaches_the_owner(self):
        import installer_enrollment as enrollment
        self.interrupted_fresh()
        for refusal in (ValueError('The approved Fresh completion scope changed.'),
                        enrollment.CutoverRefusal(enrollment.FRESH_REPLACED_FOLDER), OSError('fixture')):
            with self.subTest(refusal=refusal):
                seen = self.finish_spy(probe=refusal)
                before = self.snapshot()
                self.assertEqual(self.action('check'), (0, 'fenced'))
                self.assertEqual(self.action('finish'), 76)
                self.assertEqual(self.snapshot(), before)
                self.assertEqual(seen['finished'], [])
                self.assertEqual(self.fresh_native, [])
        self.approve.assert_not_called()
        self.assert_fresh_released()

    def test_finish_runs_the_existing_owner_after_a_locked_recheck(self):
        from installer_signing_trust import read_manifest_signing
        fence = self.interrupted_fresh()
        seen = self.finish_spy()
        self.assertEqual(self.action('finish'), 0)
        # One re-check under the Finder mutex, then the owner re-takes the mutex itself.
        self.assertEqual(seen['probed'], [True])
        row, = seen['finished']
        self.assertIs(row['mutex_free_at_finish'], True)
        self.assertEqual(str(row['applications']), '/Applications')
        self.assertEqual(row['home'], self.home)
        self.assertIs(row['volume'], self.volume)
        self.assertEqual(row['sealed_members'], self.members)
        self.assertIs(row['running_issuer'].__func__, issuer._AuthenticatedEnrolledDelivery.running_issuer)
        self.assertEqual(row['issuer']['team'], read_manifest_signing(row['manifest']).team)
        self.assertIs(row['reverified'], True)
        self.assertIs(row['reverified_after_change'], False)
        self.assertIs(row['approved'], True)
        self.assertEqual(self.fresh_native, [(2, b'e'*64)])
        # The spy owner does not clear the fence; the route itself never removes or converts it.
        self.assertTrue(fence.is_file())
        self.approve.assert_not_called()
        self.stage.assert_not_called()
        self.assert_fresh_released()

    def test_refused_finish_keeps_the_fence_and_stays_finishable(self):
        import installer_enrollment as enrollment
        fence = self.interrupted_fresh()
        raw = fence.read_bytes()
        for refusal in (enrollment.CutoverRefusal(enrollment.FRESH_REPLACED_FOLDER),
                        ValueError('Finishing the installation was not approved on this computer.'),
                        ValueError('The verified Fresh package changed before approval.')):
            with self.subTest(refusal=refusal):
                seen = self.finish_spy(outcome=refusal)
                self.assertEqual(self.action('finish'), 76)
                self.assertEqual(len(seen['finished']), 1)
                self.assertEqual(fence.read_bytes(), raw)
                self.assertEqual(self.action('check'), (0, 'install-record-missing'))
        self.assert_fresh_released()

    def test_finish_requires_its_exact_frame_and_a_fenced_folder(self):
        fence = self.interrupted_fresh()
        seen = self.finish_spy()
        for frame in (b'', b'zeroos-finder-install/1\n', b'zeroos-finder-finish/2\n', b'zeroos-finder-finish/1'):
            with self.subTest(frame=frame):
                with patch.object(sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(frame))):
                    code = entry.main(['--finder-finish'], release_members=self.members, official_signing=self.expected)
                self.assertNotEqual(code, 0)
        self.assertEqual(seen['built'], [])
        # A clean Mac, or a folder without a fence, has nothing to finish.
        fence.unlink()
        self.assertEqual(self.action('finish'), 76)
        self.assertEqual(seen['finished'], [])
        self.assertEqual(self.fresh_native, [])

    # R-CI note 2: an earlier install with no installer folder never gets a folder created.
    def test_earlier_install_without_installer_folder_creates_nothing(self):
        self.clean_mac()
        seen = self.fresh_spy()
        # 206 fix 8 (gate 2026-12-08-206-data-folder-name): an earlier install's data folder is ZeroOS.
        for occupy in (lambda: (self.home/'ZeroOS').mkdir(mode=0o700),
                       lambda: (self.apps/installation.APPS[0]).mkdir()):
            occupy()
            with self.subTest(occupied=sorted(p.name for p in (*self.home.iterdir(), *self.apps.iterdir()))):
                before = self.snapshot()
                self.assertNotEqual(self.action('check')[1], 'check-install')
                self.assertEqual(self.action('install'), 76)
                self.assertEqual(self.action('finish'), 76)
                self.assertEqual(self.snapshot(), before)
                self.assertFalse(os.path.lexists(self.install_base))
                self.assertEqual(seen, [])
                self.assertEqual(self.fresh_native, [])

    # Gate 2026-12-07-205-installer-remove §4.2, §4.4, §4.5: one Remove route, approval code 4 bound to D.
    def remove_ready(self):
        """A clean Mac on a volume with stable identities, with the real coordinator's account observations."""
        self.clean_mac()
        self.stack.enter_context(patch('qualification.require_free_ports'))
        account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        self.stack.enter_context(patch('qualification.actual_account', return_value=account))
        self.stack.enter_context(patch('identity_selection.actual_account', return_value=account))
        publication = fixture('installer-transaction.test.py', 'FreshPublicationVolume')

        class Volume(publication):
            def mount_identity(self):
                return list(self.identity_at(self.root))
        self.volume = Volume(0x9389219c64b74d009a2956365911f41a, self.scratch)

    def leftover(self):
        """The exact runtime of this package at support/runtimes/mlx/<installedDigest>, as Fresh placed it."""
        from installer_runtime_fresh_stage import _stage_digest
        self.remove_ready()
        mlx = self.install_base/'runtimes'/'mlx'
        mlx.mkdir(parents=True, mode=0o700)
        for folder in (self.install_base, self.install_base/'runtimes'):
            folder.chmod(0o700)
        with carrier.verified_enrolled_delivery(self.expected, self.members, self.volume) as live:
            package, manifest = live.package[0], live.fresh_destination_manifest()
        fd = os.open(mlx, os.O_RDONLY | os.O_DIRECTORY)
        try:
            _stage_digest(package, manifest, fd, '0'*32, self.volume, self.volume.identity(fd))
        finally:
            os.close(fd)
        digest, = os.listdir(mlx)
        return mlx/digest

    def fenced_before_setup(self):
        """The real coordinator approved an Install and stopped while Setup ran: fence 'started'."""
        import installer_fresh as fresh
        self.remove_ready()
        self.stack.enter_context(patch.object(fresh, 'run_setup', side_effect=InterruptedError('fixture stop')))
        self.assertEqual(self.action('install'), 76)
        self.assertEqual(fresh.read_unified_attempt(self.install_base)['setupState'], 'started')
        self.fresh_native.clear()

    def check_row(self, *, progress=False):
        frame = (b'progress\n' if progress else b'') + b'zeroos-finder/1\n'
        with patch.object(sys,'stdin',SimpleNamespace(buffer=io.BytesIO(frame))), patch.object(sys,'stdout',io.StringIO()) as out:
            self.assertEqual(entry.main(['--finder-check'], release_members=self.members, official_signing=self.expected), 0)
        raw = out.getvalue()
        row = json.loads(raw)
        self.assertEqual(raw, json.dumps(row, separators=(',', ':'), sort_keys=True)+'\n')
        return row

    def remove(self, scope, *, frame=None):
        frame = frame if frame is not None else b'zeroos-finder-remove/1\n' + scope.encode() + b'\n'
        with patch.object(sys,'stdin',SimpleNamespace(buffer=io.BytesIO(frame))), patch.object(sys,'stdout',io.StringIO()):
            return entry.main(['--finder-remove'], release_members=self.members, official_signing=self.expected)

    def tree(self):
        rows = {}
        for top in (self.home, self.apps):
            for path in (top, *sorted(top.rglob('*'))):
                info = path.lstat()
                rows[str(path)] = (info.st_ino, info.st_mode,
                                   path.read_bytes() if path.is_file() and not path.is_symlink() else None)
        return rows

    @mapped_runtime
    def test_leftover_runtime_check_offers_remove_without_writes(self):
        self.leftover()
        before = self.tree()
        row = self.check_row()
        self.assertEqual(set(row), {'protocol', 'scope', 'state'})
        self.assertEqual(row['state'], 'leftover-runtime')
        self.assertRegex(row['scope'], '^[0-9a-f]{64}$')
        self.assertEqual(self.check_row(progress=True), row)
        self.assertEqual(self.tree(), before)
        self.assertFalse((self.install_base/'installation.lock').exists())
        self.assertEqual(self.fresh_native, [])

    @mapped_runtime
    def test_leftover_runtime_remove_deletes_only_that_tree_then_install_reaches_the_fresh_offer(self):
        self.leftover()
        (self.home/'Documents').mkdir()
        (self.home/'Documents'/'kept.txt').write_bytes(b'owner file')
        before = {k: v for k, v in self.tree().items() if '/runtimes' not in k and not k.endswith('/zeroOS')}
        scope = self.check_row()['scope']
        self.assertEqual(self.remove(scope), 0)
        self.assertEqual(self.fresh_native, [(4, scope.encode())])
        self.assertEqual(sorted(os.listdir(self.install_base)), ['installation.lock'])
        after = {k: v for k, v in self.tree().items() if not k.endswith('/zeroOS') and not k.endswith('installation.lock')}
        self.assertEqual(after, before)
        self.assertEqual(self.check_row(), {'protocol': 1, 'state': 'check-install'})
        seen = self.fresh_spy()
        self.assertEqual(self.action('install'), 0)
        self.assertEqual(len(seen), 1)

    @mapped_runtime
    def test_unproven_runtime_leftovers_show_earlier_installation_and_remove_refuses(self):
        import shutil
        cases = {
            'other runtime files': lambda d: d.rename(d.with_name('f'*64)),
            'an extra file': lambda d: (d.chmod(0o755), (d/'extra').write_bytes(b'x')),
            'one byte changed': lambda d: next(self.change_one_byte(p) for p in sorted(d.rglob('*'))
                                               if p.is_file() and not p.is_symlink()),
            'a link': lambda d: (d.chmod(0o755), (d/'link').symlink_to('/tmp')),
            'mlx/.partial-x': lambda d: (d.parent/'.partial-x').mkdir(),
            'an extra name in runtimes': lambda d: (d.parents[1]/'other').mkdir(),
            'self-fix in support': lambda d: (self.install_base/'self-fix').mkdir(),
            'quarantine plus runtimes': lambda d: (self.install_base/'.zeroos-removing-runtimes').mkdir(mode=0o700),
        }
        digest = self.leftover()
        pristine = self.scratch/'pristine-runtimes'
        shutil.copytree(self.install_base/'runtimes', pristine, symlinks=True)
        def restore():
            for extra in ('self-fix', '.zeroos-removing-runtimes'):
                if (self.install_base/extra).exists():
                    (self.install_base/extra).rmdir()
            for folder in (self.install_base/'runtimes').rglob('*'):
                if folder.is_dir() and not folder.is_symlink():
                    folder.chmod(0o755)
            shutil.rmtree(self.install_base/'runtimes')
            shutil.copytree(pristine, self.install_base/'runtimes', symlinks=True)
        for name, change in cases.items():
            with self.subTest(name):
                restore()  # Each case starts from the exact leftover, even after a failed case.
                good = self.check_row()
                change(digest)
                before = self.tree()
                # 206 integration: no ZeroOS entry here, only the installer's own runtime, so the row is earlier-files.
                self.assertEqual(self.check_row(), {'protocol': 1, 'state': 'earlier-files'})
                self.assertEqual(self.remove(good['scope']), 76)
                self.assertEqual(self.tree(), before)
                self.assertEqual(self.fresh_native, [])

    def change_one_byte(self, path):
        path.chmod(0o644)
        raw = path.read_bytes()
        path.write_bytes(bytes([raw[0] ^ 1]) + raw[1:] if raw else b'x')
        return path

    @mapped_runtime
    def test_each_household_signal_refuses_remove_with_nothing_removed(self):
        import login_binding
        signals = {
            'workspace': lambda: (self.home/'zeroos-qualification').mkdir(),
            'legacy config': lambda: (self.home/'.zeroos').mkdir(),
            'default data root': lambda: (self.home/'ZeroOS').mkdir(),
            'phone LaunchAgent': lambda: ((self.home/'Library/LaunchAgents').mkdir(exist_ok=True),
                                          (self.home/'Library/LaunchAgents/local.zeroos.private-dns.plist').write_bytes(b'x')),
            'aside folder': lambda: (self.home/'zeroos-qualification.pre-rb3-x').mkdir(),
            'dangling link': lambda: (self.home/'ZeroOS').symlink_to(self.scratch/'absent'),
            'an app': lambda: (self.apps/installation.APPS[1]).mkdir(),
            'an app stage': lambda: (self.apps/'.zeroos-stage-x').mkdir(),
            'installer history': lambda: (self.install_base/'installer-history').mkdir(mode=0o700),
            'login binding': lambda: (self.install_base/login_binding.RECORD).write_bytes(b'{}'),
            'non-empty installer-starting': lambda: ((self.install_base/'installer-starting').mkdir(mode=0o700),
                                                     (self.install_base/'installer-starting'/'x.json').write_bytes(b'{}')),
        }
        import shutil
        self.leftover()
        for name, add in signals.items():
            for when in ('at check', 'after check', 'after approval'):
                with self.subTest(signal=name, when=when):
                    self.fresh_native.clear()
                    self.fresh_answer = 1
                    scope = self.check_row()['scope']
                    if when == 'at check':
                        add()
                        self.assertNotEqual(self.check_row().get('state'), 'leftover-runtime')
                    elif when == 'after check':
                        add()
                    else:
                        def approve_then_add(code, pin):
                            self.fresh_native.append((code, pin))
                            add()
                            return 1
                        self.fresh_answer = None
                        self.approve_hook = approve_then_add
                    before = None if when == 'after approval' else self.tree()
                    self.assertEqual(self.remove(scope), 76)
                    if before is not None:
                        self.assertEqual(self.tree(), before)
                    self.assertTrue((self.install_base/'runtimes').is_dir())
                    self.assertEqual(len(self.fresh_native), 1 if when == 'after approval' else 0)
                    self.approve_hook = None
                    for path in (self.home/'zeroos-qualification', self.home/'.zeroos', self.home/'ZeroOS',
                                 self.home/'Library/LaunchAgents', self.home/'zeroos-qualification.pre-rb3-x',
                                 self.apps/installation.APPS[1], self.apps/'.zeroos-stage-x',
                                 self.install_base/'installer-history', self.install_base/login_binding.RECORD,
                                 self.install_base/'installer-starting'):
                        if path.is_symlink() or path.is_file():
                            path.unlink()
                        elif path.is_dir():
                            shutil.rmtree(path)
        self.fresh_answer = 1

    @mapped_runtime
    def test_changed_state_between_check_and_remove_refuses(self):
        import shutil
        digest = self.leftover()
        def replace_digest():
            copy = digest.with_name('copy')
            digest.parent.chmod(0o700)
            shutil.copytree(digest, copy, symlinks=True)
            for folder in (digest, *digest.rglob('*')):
                if folder.is_dir() and not folder.is_symlink():
                    folder.chmod(0o755)
            shutil.rmtree(digest)
            copy.rename(digest)
        for name, change in (('digest replaced by an identical copy', replace_digest),
                             ('an empty folder added', lambda: (self.install_base/'finder-fresh-offers').mkdir(mode=0o700))):
            with self.subTest(name):
                scope = self.check_row()['scope']
                change()
                self.assertEqual(self.check_row()['state'], 'leftover-runtime')
                before = self.tree()
                self.assertEqual(self.remove(scope), 76)
                self.assertEqual(self.tree(), before)
                self.assertEqual(self.fresh_native, [])
        before = self.tree()
        self.assertEqual(self.remove('0'*64), 76)
        self.assertNotEqual(self.remove('A'*64), 0)
        self.assertEqual(self.tree(), before)
        # An X26 D sent to an X2 state.
        scope = self.check_row()['scope']
        shutil.move(str(self.install_base/'runtimes'), str(self.scratch/'moved-runtimes'))
        import installer_fresh as fresh
        with patch.object(fresh, 'run_setup', side_effect=InterruptedError('fixture stop')):
            self.assertEqual(self.action('install'), 76)
        self.fresh_native.clear()
        self.assertEqual(self.check_row()['state'], 'setup-interrupted')
        before = self.tree()
        self.assertEqual(self.remove(scope), 76)
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.fresh_native, [])

    def test_setup_interrupted_household_signal_refuses_at_every_remove_boundary(self):
        self.fenced_before_setup()
        launch_agents = self.home/'Library/LaunchAgents'
        launch_agents.mkdir(parents=True, exist_ok=True)
        default_data = self.home/'ZeroOS'
        signals = (
            (self.home/'.zeroos', lambda path: path.mkdir()),
            (default_data, lambda path: path.mkdir()),
            (launch_agents/'local.zeroos.private-dns.plist', lambda path: path.write_bytes(b'fixture')),
            (self.home/'zeroos-qualification.pre-rb3-x', lambda path: path.mkdir()),
            (default_data, lambda path: path.symlink_to(self.scratch/'absent')),
            (self.apps/installation.APPS[1], lambda path: path.mkdir()),
            (self.apps/'.zeroos-stage-x', lambda path: path.mkdir()),
        )
        lock = str(self.install_base/'installation.lock')
        def contents():
            return {name: row for name, row in self.tree().items() if name != lock}
        for target, create in signals:
            for when in ('at check', 'after check', 'after approval'):
                with self.subTest(signal=str(target.relative_to(self.scratch)), when=when):
                    row = self.check_row()
                    self.assertEqual(row['state'], 'setup-interrupted')
                    scope = row['scope']
                    self.fresh_native.clear()
                    before = []
                    if when == 'after approval':
                        def approve_then_add(code, pin):
                            self.fresh_native.append((code, pin))
                            create(target)
                            before.append(contents())
                            return 1
                        self.fresh_answer = None
                        self.approve_hook = approve_then_add
                    else:
                        create(target)
                        before.append(contents())
                        if when == 'at check':
                            self.assertNotEqual(self.check_row()['state'], 'setup-interrupted')
                    try:
                        self.assertEqual(self.remove(scope), 76)
                        self.assertEqual(self.fresh_native, [(4, scope.encode())] if when == 'after approval' else [])
                        self.assertEqual(contents(), before[0])
                    finally:
                        self.approve_hook = None
                        self.fresh_answer = 1
                        if target.is_symlink() or target.is_file():
                            target.unlink()
                        elif target.is_dir():
                            target.rmdir()

    def test_setup_interrupted_keeps_any_folder_and_offers_remove_once_it_is_moved(self):
        # 206 fix 8, lead decision on review finding 1 (gate 2026-12-08-206-data-folder-name): a stopped Setup records no
        # folder identity, so a folder at the workspace name (even Setup-shaped) is never removed and Remove is not offered.
        from installer_setup_shape import templates
        self.fenced_before_setup()
        workspace = self.home/'zeroos-qualification'  # this package fixture's policy workspace
        store = workspace/'data/identity/store.json'
        for directory in (workspace, workspace/'data', store.parent):
            directory.mkdir(mode=0o700)
        values = {'store': b'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                  'activity': b'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'at': b'2026-12-07T00:00:00.000Z'}
        original = b''.join(part if isinstance(part, bytes) else values[part[0]]
                            for part in templates(workspace/'data')['store'])
        store.write_bytes(original)
        store.chmod(0o600)
        before = self.tree()
        row = self.check_row()
        self.assertNotEqual(row['state'], 'setup-interrupted')
        self.assertNotIn('scope', row)
        self.assertEqual(self.remove('0'*64), 76)
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.fresh_native, [])
        moved = self.scratch/'moved-workspace'
        os.rename(workspace, moved)
        row = self.check_row()
        self.assertEqual(row['state'], 'setup-interrupted')
        self.assertEqual(self.remove(row['scope']), 0)
        self.assertEqual(self.fresh_native, [(4, row['scope'].encode())])
        self.assertEqual(self.check_row(), {'protocol': 1, 'state': 'check-install'})
        self.assertEqual((moved/'data/identity/store.json').read_bytes(), original)

    @mapped_runtime
    def test_remove_approval_is_code_four_bound_to_the_scope(self):
        self.leftover()
        scope = self.check_row()['scope']
        self.fresh_answer = 0
        before = self.tree()
        self.assertEqual(self.remove(scope), 76)
        self.assertEqual(self.fresh_native, [(4, scope.encode())])
        self.assertEqual(self.tree(), before)
        self.fresh_answer = 1
        self.assertEqual(self.remove(scope), 0)
        self.assertEqual(self.fresh_native[-1], (4, scope.encode()))

    @mapped_runtime
    def test_remove_frame_requires_exact_scope_line(self):
        self.leftover()
        scope = self.check_row()['scope']
        before = self.tree()
        prefix = b'zeroos-finder-remove/1\n'
        for frame in (b'', prefix, prefix+scope.encode(), prefix+scope.encode()+b'\n\n', prefix+scope.upper().encode()+b'\n',
                      b'zeroos-finder-remove/2\n'+scope.encode()+b'\n', prefix+scope[:63].encode()+b'\n',
                      b'zeroos-finder-install/1\n', b'progress\nprogress\n'+prefix+scope.encode()+b'\n'):
            with self.subTest(frame=frame):
                self.assertEqual(self.remove(scope, frame=frame), 2)  # Refused as a malformed frame, before any read.
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.fresh_native, [])
        self.assertEqual(self.remove(scope, frame=b'progress\n'+prefix+scope.encode()+b'\n'), 0)

    def test_remove_never_uses_a_light_snapshot(self):
        import installer_fresh_coordinator as coordinator
        import installer_mapped_fresh_publication as mapped
        light = []
        real_snapshot, real_committed = coordinator._FreshCoordinator._snapshot, mapped.committed_snapshot
        def snapshot(this, *args, content=True, **kwargs):
            light.append(content is not True)
            return real_snapshot(this, *args, content=content, **kwargs)
        def committed(*args, content=True, **kwargs):
            light.append(content is not True)
            return real_committed(*args, content=content, **kwargs)
        self.stack.enter_context(patch.object(coordinator._FreshCoordinator, '_snapshot', snapshot))
        self.stack.enter_context(patch.object(mapped, 'committed_snapshot', committed))
        self.fenced_before_setup()
        self.assertEqual(self.remove(self.check_row()['scope']), 0)
        self.assertNotIn(True, light)

    @mapped_runtime
    def test_check_and_remove_never_open_the_journal_key(self):
        keys = []
        def spying(current):
            def native(name, *args, **kwargs):
                lib = current(name, *args, **kwargs)
                if name is None:
                    lib.zeroos_installer_journal_key = Mock(side_effect=lambda *a: keys.append(a) or 0)
                return lib
            return native
        for state in ('leftover', 'fenced'):
            with self.subTest(state):
                if state == 'leftover':
                    self.leftover()
                else:
                    self.stack.close()
                    self.setUp()
                    self.fenced_before_setup()
                # Wrap the fixture's native calls as they are now (after its approval and capability mocks).
                self.stack.enter_context(patch.object(ctypes, 'CDLL', side_effect=spying(ctypes.CDLL)))
                self.assertEqual(self.remove(self.check_row()['scope']), 0)
                self.assertEqual(keys, [])
                self.keys.assert_not_called()

    # R-CI note 3: offer cleanup runs under the Finder mutex and never removes another attempt's offer.
    def test_offer_cleanup_holds_the_finder_mutex_and_keeps_a_foreign_offer(self):
        import installer_fresh as fresh
        import installer_maintenance_engine as engine
        self.clean_mac()
        foreign = {'version':1, 'token':'f'*64, 'created':1}
        held = []
        real_remove = engine.remove_if

        def observed_remove(path, record):
            try:
                with finder.single_finder_writer(self.install_base):
                    held.append(False)
            except BlockingIOError:
                held.append(True)
            return real_remove(path, record)
        self.stack.enter_context(patch.object(fresh, 'remove_if', side_effect=observed_remove))
        seen = self.fresh_spy()

        def replaced(*_args, **_kwargs):
            # A competing Install minted its own offer before this attempt's cleanup.
            row = seen[-1]
            fresh.replace_record(fresh.offer_path(row['home'], row['package']), foreign)
            raise ValueError('A second Install replaced the offer.')
        import installer_fresh_coordinator as coordinator
        spy = coordinator._FreshCoordinator
        self.stack.enter_context(patch.object(spy, 'install', side_effect=replaced))
        self.assertEqual(self.action('install'), 76)
        self.assertEqual(held, [True])
        offers = list((self.install_base/'finder-fresh-offers').iterdir())
        self.assertEqual(len(offers), 1)
        self.assertEqual(fresh.read_object(offers[0]), foreign)
        self.assert_fresh_released()


if __name__ == '__main__':
    unittest.main()
