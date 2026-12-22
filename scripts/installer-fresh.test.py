"""Fresh Finder admission uses disposable state; no signatures or live accounts."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import tempfile
import time
import uuid
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

import desktop_release
import installer_fresh as fresh


class FreshFinderTests(unittest.TestCase):
    def setUp(self):
        area = tempfile.TemporaryDirectory(prefix='zeroos-fresh-finder-', dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.home = Path(area.name)
        self.apps = self.home/'Applications'
        self.apps.mkdir()
        self.bundle = self.home/'Installer.app'
        self.package = (self.bundle/fresh.FRESH_PAYLOAD, 'a'*64, 'helper')
        self.package[0].mkdir(parents=True)
        self.manifest = {'releaseID':'candidate', 'releaseProfile':{'buildVersion':'69203', 'schema':3,
            'identity':{'home':str(self.home), 'uid':os.getuid(), 'account':'synthetic', 'workspace':'zeroos-qualification'}}}
        runtime = self.package[0]/'releases'/self.manifest['releaseID']
        runtime.mkdir(parents=True)
        proof = self.package[0]/'release-inventory.json'
        desktop_release.write_release_inventory(runtime, proof)
        self.manifest['runtimeInventorySha256'] = fresh.installer.sha(proof)
        self.plan = {'path':'fresh', 'status':'plan-only', 'blockers':[]}
        self.mock(fresh, 'verified_inputs', return_value=(self.home, self.apps, self.manifest))
        self.planner = self.mock(fresh, 'inspect_plan', side_effect=lambda *a,**kw:self.plan)
        self.setup = self.mock(fresh, 'run_setup', side_effect=self.create_workspace)
        self.apply = self.mock(fresh.installer_apply, 'apply', side_effect=self.publish)
        self.verify_completed = self.mock(fresh, 'verify_completed', return_value=None)
        self.mock(fresh.qualification,'require_free_ports',return_value=None)
        self.mock(fresh.installer,'plan',return_value=None)

    def mock(self, owner, name, **options):
        active = patch.object(owner, name, **options)
        self.addCleanup(active.stop)
        return active.start()

    def create_workspace(self, *_):
        (self.home/'zeroos-qualification').mkdir()

    def publish(self, *_a, **_kw):
        for name in fresh.installer.APPS:
            (self.apps/name).mkdir()
        return self.home/'receipt.json'

    def check(self):
        return fresh.coordinate('check', '', self.package)

    def install(self, token):
        return fresh.coordinate('install', token, self.package)

    def serve(self, action, request, *, write_progress=None):
        resources = self.bundle/'Contents/Resources'
        resources.mkdir(parents=True, exist_ok=True)
        (resources/'fresh-package.json').write_text(json.dumps({
            'schema':1, 'manifestSHA256':self.package[1], 'keyHelperIdentity':'a'*64+':'+'b'*40,
        }))
        stream = io.BytesIO()
        stdout = io.TextIOWrapper(stream, encoding='utf-8', write_through=True)
        if write_progress is None:
            write_progress = stream.write
        write_file = os.write
        def capture(fd, data):
            return write_progress(data) if fd == 1 else write_file(fd, data)
        with (redirect_stdout(stdout),
              patch.object(fresh.sys, 'stdin', SimpleNamespace(buffer=io.BytesIO(request))),
              patch.object(fresh, 'inspect_process', return_value=SimpleNamespace(executable='/synthetic')),
              patch.object(fresh, 'issuer_bundle', return_value=self.bundle),
              patch.object(fresh.subprocess, 'run'),
              patch.object(fresh.os, 'write', side_effect=capture)):
            self.assertEqual(fresh.serve(action, 'c'*40), 0)
        data = stream.getvalue()
        start = data.index(b'{')
        return data[:start], json.loads(data[start:])

    def test_check_reports_verified_stages_only_on_request(self):
        frames, result = self.serve('check', b'')
        self.assertEqual(frames, b'')
        self.assertEqual(result['action'], 'install')
        frames, result = self.serve('check', b'progress\n')
        self.assertEqual(frames, b'\x01\x02\x03')
        self.assertEqual(result['action'], 'install')
        self.setup.assert_not_called()

    def test_install_reports_setup_publication_and_verification(self):
        _, result = self.serve('check', b'')
        frames, result = self.serve('install', b'progress\n'+result['token'].encode('ascii'))
        self.assertEqual(frames, b'\x01\x02\x03\x04\x05\x06')
        self.assertEqual(result['state'], 'installed')
        self.apply.assert_called_once()

    def test_legacy_install_request_keeps_json_only_output(self):
        _, result = self.serve('check', b'')
        frames, result = self.serve('install', result['token'].encode('ascii'))
        self.assertEqual(frames, b'')
        self.assertEqual(result['state'], 'installed')
        self.apply.assert_called_once()

    def test_install_refusal_and_setup_failure_emit_no_publication_frames(self):
        _, result = self.serve('check', b'')
        token = result['token'].encode('ascii')
        frames, result = self.serve('install', b'progress\n'+token+b'extra')
        self.assertEqual(frames, b'')
        self.assertEqual(result['state'], 'blocked')
        frames, result = self.serve('install', b'progress\n'+b'0'*64)
        self.assertEqual(frames, b'\x01\x02\x03')
        self.assertEqual(result['state'], 'blocked')
        self.setup.side_effect = ValueError('synthetic Setup failure')
        frames, result = self.serve('install', b'progress\n'+token)
        self.assertEqual(frames, b'\x01\x02\x03\x04')
        self.assertEqual(result['state'], 'stopped')
        self.apply.assert_not_called()

    def test_apply_failure_stops_at_stage_five_and_keeps_fence(self):
        _, offer = self.serve('check', b'')
        self.apply.side_effect = ValueError('synthetic apply failure')
        frames, result = self.serve('install', b'progress\n'+offer['token'].encode('ascii'))
        self.assertEqual(frames, b'\x01\x02\x03\x04\x05')
        self.assertEqual(result['state'], 'stopped')
        self.assertTrue(fresh.attempt_path(self.home).is_file())
        self.verify_completed.assert_not_called()

    def test_final_verification_failure_stops_at_stage_six_and_keeps_fence(self):
        _, offer = self.serve('check', b'')
        self.verify_completed.side_effect = ValueError('synthetic verification failure')
        frames, result = self.serve('install', b'progress\n'+offer['token'].encode('ascii'))
        self.assertEqual(frames, b'\x01\x02\x03\x04\x05\x06')
        self.assertEqual(result['state'], 'stopped')
        self.assertTrue(fresh.attempt_path(self.home).is_file())
        self.apply.assert_called_once()
        self.verify_completed.assert_called_once()

    def test_closed_progress_pipe_does_not_interrupt_install(self):
        _, offer = self.serve('check', b'')
        write_progress = Mock(side_effect=BrokenPipeError(32, 'Broken pipe'))
        frames, result = self.serve('install', b'progress\n'+offer['token'].encode('ascii'),
                                    write_progress=write_progress)
        self.assertEqual(write_progress.call_args_list, [call(bytes([stage])) for stage in range(1, 7)])
        self.assertEqual(frames, b'')
        self.assertEqual(result['state'], 'installed')
        self.apply.assert_called_once()
        self.verify_completed.assert_called_once()
        self.assertFalse(fresh.attempt_path(self.home).exists())

    def test_preview_does_not_create_workspace_or_publish_and_install_consumes_offer(self):
        offered = self.check()
        self.assertEqual(offered['action'], 'install')
        self.assertFalse((self.home/'zeroos-qualification').exists())
        self.apply.assert_not_called()
        result = self.install(offered['token'])
        self.assertEqual(result['state'], 'installed')
        self.setup.assert_called_once()
        self.apply.assert_called_once_with(self.home,self.apps,self.package,confirm_off=True)
        self.assertEqual(self.install(offered['token'])['state'],'blocked')
        self.assertEqual(self.apply.call_count,1)

    def test_changed_plan_after_offer_refuses_before_setup(self):
        offered = self.check()
        self.plan = {'path':'fresh','status':'blocked','blockers':['EXISTING_WORKSPACE']}
        self.assertEqual(self.install(offered['token'])['state'],'blocked')
        self.setup.assert_not_called()
        self.apply.assert_not_called()

    def test_update_and_partial_destinations_never_offer_install(self):
        for plan in [{'path':'update','status':'plan-only','blockers':[]},
                     {'path':'undetermined','status':'blocked','blockers':['PARTIAL_INSTALL']}]:
            self.plan = plan
            self.assertNotIn('action',self.check())
        self.setup.assert_not_called()

    def test_replaced_offer_and_old_offer_refuse(self):
        first = self.check()
        second = self.check()
        self.assertNotEqual(first['token'], second['token'])
        self.assertEqual(self.install(first['token'])['state'],'blocked')
        self.setup.assert_not_called()
        third = self.check()
        with patch.object(fresh.time,'time',return_value=10**12):
            self.assertEqual(self.install(third['token'])['state'],'blocked')
        self.setup.assert_not_called()

    def test_symlinked_offer_is_not_followed_or_overwritten(self):
        self.check()
        offer = fresh.offer_path(self.home,self.package)
        offer.unlink()
        sentinel = self.home/'sentinel'
        sentinel.write_text('preserve')
        offer.symlink_to(sentinel)
        with self.assertRaises((OSError,ValueError)):
            self.check()
        self.assertEqual(sentinel.read_text(),'preserve')

    def test_setup_failure_preserves_partial_state_and_does_not_publish(self):
        offered = self.check()
        def partial(*_):
            self.create_workspace()
            raise ValueError('private diagnostic must not be shown')
        self.setup.side_effect = partial
        result = self.install(offered['token'])
        self.assertEqual(result['state'],'stopped')
        self.assertNotIn('private diagnostic',json.dumps(result))
        self.assertTrue((self.home/'zeroos-qualification').is_dir())
        self.apply.assert_not_called()
        self.assertEqual(self.install(offered['token'])['state'],'blocked')

    def test_failed_publication_never_claims_installed(self):
        offered = self.check()
        self.apply.side_effect = ValueError('private diagnostic')
        result = self.install(offered['token'])
        self.assertEqual(result['state'],'stopped')
        self.assertNotIn('private diagnostic',json.dumps(result))

    def test_concurrent_attempt_cannot_provision(self):
        offered = self.check()
        with fresh.single_finder_writer(self.home/fresh.installer.SUPPORT):
            self.assertEqual(self.install(offered['token'])['state'],'busy')
        self.setup.assert_not_called()

    def test_active_fenced_attempt_is_busy_and_is_not_called_abandoned(self):
        self.check()
        fresh.place_record(fresh.attempt_path(self.home),{'active':'sentinel'})
        self.planner.reset_mock()
        with fresh.single_finder_writer(self.home/fresh.installer.SUPPORT):
            self.assertEqual(self.check()['state'],'busy')
        self.planner.assert_not_called()
        self.assertEqual(self.check()['state'],'blocked')
        self.assertEqual(fresh.read_object(fresh.attempt_path(self.home)),{'active':'sentinel'})

    def test_install_lock_is_checked_before_setup(self):
        offered = self.check()
        with fresh.installer.installation_lock(self.home,os.getuid()):
            self.assertEqual(self.install(offered['token'])['state'],'stopped')
        self.setup.assert_not_called()

    def test_unknown_action_cannot_write(self):
        with self.assertRaises(ValueError):
            fresh.coordinate('update','',self.package)
        self.assertEqual(sorted(p.name for p in self.home.iterdir()),['Applications',self.bundle.name])

    def test_real_planner_does_not_probe_a_lock_already_owned_by_setup(self):
        def planner(*_a,**_kw):
            # Exercise the actual admission check hidden by the original mock.
            fresh.installer.apply_probe(self.apps,self.home,os.getuid())
            return self.plan
        self.planner.side_effect=planner
        offered=self.check()
        self.assertEqual(self.install(offered['token'])['state'],'installed')
        self.setup.assert_called_once()

    def test_existing_attempt_fence_blocks_a_different_package(self):
        offered=self.check()
        self.setup.side_effect=ValueError('interrupted')
        self.assertEqual(self.install(offered['token'])['state'],'stopped')
        other=(self.package[0],'b'*64,self.package[2])
        result=fresh.coordinate('check','',other)
        self.assertEqual(result['state'],'blocked')
        self.assertNotIn('action',result)

    def test_delayed_descendant_cannot_write_after_setup_timeout_returns(self):
        marker=self.home/'late-write'
        program=('import os,time,pathlib; child=os.fork(); '
                 '\nif child==0:\n time.sleep(.5); pathlib.Path('+repr(str(marker))+').write_text("late"); os._exit(0)'
                 '\ntime.sleep(10)')
        with self.assertRaises(ValueError):
            fresh.run_setup_child(['/usr/bin/python3','-I','-c',program],self.home,{'PATH':'/usr/bin:/bin'},timeout=.05)
        time.sleep(.6)
        self.assertFalse(marker.exists())


class UnifiedFreshFenceTest(unittest.TestCase):
    def setUp(self):
        import hashlib
        import login_binding
        from installer_maintenance_engine import canonical

        area = tempfile.TemporaryDirectory(prefix='zeroos-unified-fresh-fence-', dir='/private/tmp')
        self.addCleanup(area.cleanup)
        self.home = Path(area.name).resolve()
        self.support = self.home/fresh.installer.SUPPORT
        self.support.mkdir(parents=True, mode=0o700)
        self.applications = self.home/'Apps'
        self.applications.mkdir()
        self.workspace = self.home/'zeroos-qualification'
        self.manifest = {'releaseID': 'fixture', 'releaseProfile': {'identity': {'workspace': self.workspace.name}}}
        self.manifest_bytes = b'{"fixture":true}\n'
        self.pin = hashlib.sha256(self.manifest_bytes).hexdigest()
        self.package = (self.home/'package', self.pin, 'b'*64+':'+'c'*40)
        self.expected_login = login_binding.expected_record(
            {'uid': os.getuid(), 'username': 'fixture', 'home': str(self.home)}, self.workspace.name)
        self.volume_uuid = 9876543210
        self.canonical = canonical

    def begin(self, contents=None):
        return fresh.begin_unified_attempt(
            self.home, self.support, self.package, self.expected_login,
            self.manifest_bytes if contents is None else contents, 'd'*64, 'e'*32, self.volume_uuid)

    def test_install_approval_exactly_binds_package_login_volume_and_nonce(self):
        import hashlib

        uid = os.getuid()
        volume = [(1 << 127) + 77, 0x0FFFFFFF00000002]
        nonce = 'd'*32
        body = {'domain':'zeroos/install-approval/v1', 'action':'install',
                'manifest':self.pin, 'helper':self.package[2], 'uid':uid,
                'volume':volume, 'attemptNonce':nonce}
        expected = hashlib.sha256(self.canonical(body)).hexdigest()
        self.assertEqual(fresh.unified_install_approval(self.package, uid, volume, nonce), expected)
        for label, inputs in {
            'other package': ((self.package[0], 'b'*64, self.package[2]), uid, volume, nonce),
            'other helper': ((self.package[0], self.pin, 'c'*64+':'+'c'*40), uid, volume, nonce),
            'other mount root': (self.package, uid, [volume[0], volume[1]+1], nonce),
            'other volume': (self.package, uid, [volume[0]+1, volume[1]], nonce),
            'second attempt': (self.package, uid, volume, 'e'*32),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(fresh.unified_install_approval(*inputs), expected)
        for inputs in (
            (self.package, uid+1, volume, nonce),
            (self.package, True, volume, nonce),
            (self.package, uid, [float(volume[0]), volume[1]], nonce),
            (self.package, uid, [volume[0], True], nonce),
            (self.package, uid, [volume[0], 1 << 64], nonce),
            (self.package, uid, volume, 'D'*32),
        ):
            with self.subTest(inputs=inputs), self.assertRaises(ValueError):
                fresh.unified_install_approval(*inputs)

    def test_clear_only_the_verified_fence_after_sealing(self):
        started = fresh.advance_unified_attempt(self.support, self.begin(), 'started')
        with self.assertRaises(ValueError):
            fresh.clear_unified_attempt(self.support, started)

        final = fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(), apply_anchor=self.apply_anchor())
        path = self.support/fresh.FRESH_ATTEMPT
        original = path.read_bytes()
        with self.assertRaises(ValueError):
            fresh.clear_unified_attempt(self.support, dict(final, approval='f'*64))
        self.assertEqual(path.read_bytes(), original)

        scratch = self.support/fresh.FRESH_INVENTORY_PARTIAL
        scratch.symlink_to(self.support/'no-such-object')
        with self.assertRaises(ValueError):
            fresh.clear_unified_attempt(self.support, final)
        self.assertEqual(path.read_bytes(), original)
        self.assertTrue(scratch.is_symlink())
        scratch.unlink()

        fresh.clear_unified_attempt(self.support, final)
        self.assertFalse(path.exists())

    def test_install_offer_observation_validates_without_writing(self):
        token = 'e'*64
        folder = self.support/'finder-fresh-offers'
        with self.assertRaises((OSError, ValueError)):
            fresh.read_unified_install_offer(self.home, self.package, token)
        self.assertFalse(folder.exists())

        offer_path = fresh.offer_path(self.home, self.package)
        now = int(time.time())
        for row in (
            {'version':True, 'token':token, 'created':now},
            {'version':1, 'token':token, 'created':now+60},
            {'version':1, 'token':token, 'created':now-fresh.OFFER_SECONDS-30},
            {'version':1, 'token':token, 'created':now, 'action':'finish'},
            {'version':1, 'token':'f'*64, 'created':now},
        ):
            with self.subTest(row=row):
                fresh.place_record(offer_path, row)
                with self.assertRaises(ValueError):
                    fresh.read_unified_install_offer(self.home, self.package, token)
                self.assertEqual(offer_path.read_bytes(), self.canonical(row))
                offer_path.unlink()

        valid = {'version':1, 'token':token, 'created':now}
        fresh.place_record(offer_path, valid)
        self.assertEqual(fresh.read_unified_install_offer(self.home, self.package, token), (offer_path, valid))
        self.assertEqual(offer_path.read_bytes(), self.canonical(valid))

    def _checked_setup_fixture(self):
        token = '6'*64
        offer = {'version':1, 'token':token, 'created':int(time.time())}
        authority, volume = Mock(), Mock()
        authority.fresh_capability.return_value = True
        authority.approve_fresh.return_value = True
        self.manifest_bytes = self.canonical(self.manifest)
        from hashlib import sha256
        self.package = (self.package[0], sha256(self.manifest_bytes).hexdigest(), self.package[2])
        path = fresh.offer_path(self.home, self.package)
        fresh.place_record(path, offer)
        volume.mount_identity.return_value = [self.volume_uuid, 7]
        account = {'uid':os.getuid(), 'username':'fixture', 'home':str(self.home)}
        return token, path, offer, authority, volume, account

    def test_unified_setup_uses_one_issuer_nonce_and_approved_started_fence(self):
        token, path, offer, authority, volume, account = self._checked_setup_fixture()

        reverify = Mock(return_value=True)

        def run_child(package, home, manifest):
            reverify.assert_called_once()
            current = fresh.read_unified_attempt(self.support)
            self.assertEqual(current['setupState'], 'started')
            self.assertEqual(current['attemptNonce'], '8'*32)
            self.assertEqual(Path(current['keptManifest']['path']).read_bytes(), self.manifest_bytes)
            self.assertTrue(Path(current['loginRecord']['path']).is_file())
            with self.assertRaises((ValueError, OSError)):
                with fresh.installer.installation_lock(self.home, os.getuid()):
                    self.fail('Setup lost the installation lock')
            self.workspace.mkdir()

        with patch.object(fresh.qualification, 'actual_account', return_value=account), \
                patch.object(fresh.qualification, 'require_free_ports'), \
                patch.object(fresh.secrets, 'token_hex', return_value='8'*32) as nonce, \
                patch.object(fresh, 'run_setup', side_effect=run_child) as setup:
            with fresh._approved_unified_setup(self.package, self.home, self.applications, self.manifest,
                                              self.manifest_bytes, token, volume, authority,
                                              reverify_payload=reverify) as attempt:
                self.assertEqual(attempt['setupState'], 'started')
                self.assertEqual(attempt['approval'], fresh.unified_install_approval(
                    self.package, os.getuid(), volume.mount_identity.return_value, '8'*32))
                self.assertFalse(path.exists())
                with self.assertRaises((ValueError, OSError)):
                    with fresh.installer.installation_lock(self.home, os.getuid()):
                        self.fail('Inventory lost the installation lock')
            setup.assert_called_once()
            nonce.assert_called_once_with(16)
        authority.approve_fresh.assert_called_once_with('install', attempt['approval'])
        authority.receipt_key.assert_not_called()

    def test_unified_setup_refuses_authority_or_locked_volume_drift_before_fence(self):
        token, path, offer, authority, volume, account = self._checked_setup_fixture()
        with patch.object(fresh.qualification, 'actual_account', return_value=account), \
                patch.object(fresh.qualification, 'require_free_ports'), patch.object(fresh, 'run_setup') as setup:
            for failure in ('unauthorized', 'declined', 'drift', 'payload'):
                authority.reset_mock()
                authority.fresh_capability.return_value = failure != 'unauthorized'
                authority.approve_fresh.return_value = failure != 'declined'
                volume.mount_identity.side_effect = [[self.volume_uuid,7], [self.volume_uuid,8]] if failure == 'drift' else None
                with self.subTest(failure=failure), self.assertRaises(ValueError):
                    with fresh._approved_unified_setup(self.package, self.home, self.applications, self.manifest,
                                                      self.manifest_bytes, token, volume, authority,
                                                      reverify_payload=Mock(return_value=failure != 'payload')):
                        self.fail('Unapproved Setup entered.')
                if failure == 'unauthorized':
                    authority.approve_fresh.assert_not_called()
                else:
                    self.assertEqual(authority.approve_fresh.call_count, 1)
                self.assertEqual(path.read_bytes(), self.canonical(offer))
                self.assertFalse((self.support/fresh.FRESH_ATTEMPT).exists())
                self.assertFalse(self.workspace.exists())
                setup.assert_not_called()
                authority.receipt_key.assert_not_called()

    def apply_anchor(self):
        def identity(file_id):
            return [self.volume_uuid, file_id]
        return {
            'version': 1,
            'receipt': '2809f86a-9628-4c79-8abc-09a517c11454.json',
            'selection': {
                'configSHA256': 'c'*64,
                'configIdentity': identity(23),
                'workspaceIdentity': identity(24),
                'identitySHA256': 'd'*64,
            },
            'parents': {'applications': identity(25), 'support': identity(26), 'releases': None, 'history': None},
        }

    def _publish_anchor_fixture(self, *, sync=None, observe_after=None, observed_receipt=None):
        token, _, _, authority, volume, account = self._checked_setup_fixture()
        volume.identity.side_effect = lambda fd: [self.volume_uuid, os.fstat(fd).st_ino]
        volume.identity_at.side_effect = lambda path: [self.volume_uuid, path.stat().st_ino]
        anchor = self.apply_anchor()
        attempted_receipt = anchor['receipt']
        new_uuid = uuid.UUID(attempted_receipt[:-5])
        self.anchored_apply = Mock()
        observations = []

        def observe(home, applications, package, manifest, actual_volume, volume_uuid, receipt_name):
            self.assertEqual((home, applications, package, manifest, actual_volume, volume_uuid, receipt_name),
                             (self.home, self.applications, self.package, self.manifest, volume, self.volume_uuid,
                              attempted_receipt))
            self.assertTrue((self.workspace/'fixture').is_file())
            with self.assertRaises((ValueError, OSError)):
                with fresh.installer.installation_lock(self.home, os.getuid()):
                    self.fail('The anchor was observed outside the installation lock.')
            observations.append(fresh.read_unified_attempt(self.support)['setupState'])
            if len(observations) == 2 and observe_after is not None:
                return observe_after
            if observed_receipt is not None:
                return dict(anchor, receipt=observed_receipt)
            return anchor

        def no_second_finder_writer():
            with self.assertRaises(BlockingIOError):
                with fresh.single_finder_writer(self.support):
                    self.fail('The Finder mutex was released early.')

        def setup(*_):
            no_second_finder_writer()
            self.assertIsNone(fresh.read_unified_attempt(self.support)['applyAnchor'])
            self.workspace.mkdir()
            (self.workspace/'fixture').write_bytes(b'synthetic workspace')

        def apply(home, applications, package, *, new_receipt_name, attempt, volume, reverify_payload):
            no_second_finder_writer()
            self.assertEqual(observations, ['started', 'inventory-recorded'])
            self.assertEqual((home, applications, package, new_receipt_name),
                             (self.home, self.applications, self.package, attempted_receipt))
            with fresh.installer.installation_lock(self.home, os.getuid()):
                self.assertEqual(fresh.require_unified_attempt(self.support, attempt), attempt)
            self.assertEqual(attempt['applyAnchor'], anchor)
            self.assertEqual([row['path'] for row in attempt['setupInventory']], ['.', 'fixture'])
            self.assertEqual(attempt['setupInventory'][0]['identity'],
                             [self.volume_uuid, self.workspace.stat().st_ino])
            return self.support/'installer-history'/new_receipt_name

        self.anchored_apply.side_effect = apply
        with (patch.object(fresh.qualification, 'actual_account', return_value=account),
              patch.object(fresh.qualification, 'require_free_ports'),
              patch.object(fresh, 'run_setup', side_effect=setup),
              patch.object(uuid, 'uuid4', return_value=new_uuid) as issue,
              patch.object(fresh.os, 'fsync', side_effect=sync or os.fsync),
              patch.object(fresh.installer_apply, 'observe_fresh_apply_anchor', side_effect=observe, create=True),
              patch.object(fresh.installer_apply, 'apply_fresh_anchored', self.anchored_apply, create=True)):
            receipt = fresh._publish_unified_fresh(
                self.package, self.home, self.applications, self.manifest, self.manifest_bytes, token,
                volume, authority, reverify_payload=lambda: True)
            issue.assert_called_once_with()
            return receipt

    def test_exact_predeclared_paths_and_content_before_writes(self):
        import hashlib

        row = self.begin()
        self.assertEqual(row['schema'], 2)
        self.assertEqual(row['setupState'], 'not-started')
        self.assertIsNone(row['setupInventory'])
        self.assertIsNone(row['applyAnchor'])
        self.assertEqual(row['dataVolumeUUID'], self.volume_uuid)
        self.assertEqual(row['attemptNonce'], 'e'*32)
        self.assertEqual(row['approval'], 'd'*64)
        self.assertEqual(row['setupInventoryTemporary'], '.finder-fresh-attempt.inventory.partial')
        login, kept = row['loginRecord'], row['keptManifest']
        expected_login = self.canonical(self.expected_login)
        self.assertEqual(login, {
            'path':str(self.support/'login-binding.json'), 'temporary':str(self.support/'.login-binding.json.partial'),
            'size':len(expected_login), 'sha256':hashlib.sha256(expected_login).hexdigest(),
        })
        keep_folder = self.support/'installer-starting'
        self.assertEqual(kept, {
            'path':str(keep_folder/(self.pin+'.json')), 'temporary':str(keep_folder/('.'+self.pin+'.json.partial')),
            'size':len(self.manifest_bytes), 'sha256':self.pin,
        })
        self.assertFalse(Path(login['path']).exists())
        self.assertFalse(Path(kept['path']).exists())
        self.assertEqual(fresh.read_unified_attempt(self.support), row)

    def inventory(self, uuid=None):
        return [{'path':'.', 'type':'directory', 'identity':[self.volume_uuid if uuid is None else uuid, 3],
                 'size':0, 'sha256':None}]

    def test_fence_advances_only_forward_with_exact_custody(self):
        first = self.begin()
        started = fresh.advance_unified_attempt(self.support, first, 'started')
        with self.assertRaises(ValueError):
            fresh.advance_unified_attempt(self.support, first, 'started')
        with self.assertRaises(ValueError):
            fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(42), apply_anchor=self.apply_anchor())
        final = fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(), apply_anchor=self.apply_anchor())
        self.assertEqual(final['setupInventory'], self.inventory())
        self.assertEqual(fresh.read_unified_attempt(self.support), final)
        with self.assertRaises(ValueError):
            fresh.advance_unified_attempt(self.support, final, 'started')

    def test_interrupted_publications_preserve_prior_fence_and_scratch(self):
        first = self.begin()
        scratch = self.support/'.finder-fresh-attempt.inventory.partial'
        for prior, state, inventory in ((first, 'started', None),):
            with patch.object(fresh.os,'replace',side_effect=OSError('synthetic interruption')), self.assertRaises(OSError):
                fresh.advance_unified_attempt(self.support, prior, state, inventory)
            raw = scratch.read_bytes()
            with self.assertRaises((ValueError, OSError)):
                fresh.advance_unified_attempt(self.support, prior, state, inventory)
            self.assertEqual(scratch.read_bytes(), raw)
            self.assertEqual(fresh.read_unified_attempt(self.support), prior)
        scratch.unlink()
        started = fresh.advance_unified_attempt(self.support, first, 'started')
        with patch.object(fresh.os,'replace',side_effect=OSError('synthetic interruption')), self.assertRaises(OSError):
            fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(), apply_anchor=self.apply_anchor())
        self.assertEqual(fresh.read_unified_attempt(self.support), started)
        self.assertTrue(scratch.is_file())

    def test_inventory_interruption_between_rename_and_directory_sync(self):
        started = fresh.advance_unified_attempt(self.support, self.begin(), 'started')
        directory_synced = False
        real_sync = fresh.os.fsync

        def interrupt_after_replace(fd):
            nonlocal directory_synced
            if os.path.samestat(os.fstat(fd), self.support.lstat()):
                directory_synced = True
                self.assertFalse((self.support/fresh.FRESH_INVENTORY_PARTIAL).exists())
                raise OSError('synthetic directory sync interruption')
            real_sync(fd)

        with patch.object(fresh.os, 'fsync', side_effect=interrupt_after_replace):
            with self.assertRaisesRegex(OSError, 'directory sync interruption'):
                fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(), apply_anchor=self.apply_anchor())
        self.assertTrue(directory_synced)
        final = fresh.read_unified_attempt(self.support)
        self.assertEqual(final['setupState'], 'inventory-recorded')
        self.assertEqual(final['setupInventory'], self.inventory())
        with self.assertRaises(ValueError):
            fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(), apply_anchor=self.apply_anchor())

    def test_apply_anchor_requires_closed_shape_and_stable_identities(self):
        started = fresh.advance_unified_attempt(self.support, self.begin(), 'started')
        self.assertIsNone(started['applyAnchor'])
        original = fresh.attempt_path(self.home).read_bytes()
        anchor = self.apply_anchor()
        for malformed in (
            None,
            dict(anchor, version=True),
            dict(anchor, version=2),
            dict(anchor, receipt='../'+anchor['receipt']),
            dict(anchor, extra=True),
            {key: value for key, value in anchor.items() if key != 'parents'},
            dict(anchor, selection=dict(anchor['selection'], configSHA256='unknown')),
            dict(anchor, selection=dict(anchor['selection'], configIdentity=[self.volume_uuid, True])),
            dict(anchor, selection=dict(anchor['selection'], workspaceIdentity=[self.volume_uuid + 1, 24])),
            dict(anchor, parents=dict(anchor['parents'], applications=None)),
            dict(anchor, parents=dict(anchor['parents'], support=None)),
            dict(anchor, parents=dict(anchor['parents'], releases=[self.volume_uuid, 0])),
            dict(anchor, parents=dict(anchor['parents'], history=[self.volume_uuid, 1 << 64])),
        ):
            with self.subTest(malformed=malformed), self.assertRaises(ValueError):
                fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(),
                                              apply_anchor=malformed)
            self.assertEqual(fresh.attempt_path(self.home).read_bytes(), original)
            self.assertFalse((self.support/fresh.FRESH_INVENTORY_PARTIAL).exists())
        final = fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(),
                                              apply_anchor=anchor)
        self.assertEqual(final['applyAnchor'], anchor)
        self.assertEqual(fresh.read_unified_attempt(self.support), final)

    def test_require_exact_attempt_refuses_drift_or_interrupted_scratch(self):
        started = fresh.advance_unified_attempt(self.support, self.begin(), 'started')
        anchor = self.apply_anchor()
        final = fresh.advance_unified_attempt(self.support, started, 'inventory-recorded', self.inventory(),
                                              apply_anchor=anchor)
        self.assertEqual(fresh.require_unified_attempt(self.support, final), final)
        with self.assertRaises(ValueError):
            fresh.require_unified_attempt(self.support, dict(final, approval='f'*64))
        scratch = self.support/fresh.FRESH_INVENTORY_PARTIAL
        scratch.symlink_to(self.support/'absent')
        with self.assertRaises(ValueError):
            fresh.require_unified_attempt(self.support, final)
        self.assertTrue(scratch.is_symlink())
        self.assertEqual(fresh.read_unified_attempt(self.support), final)

    def test_unified_publish_hands_one_synced_anchor_to_apply_under_finder_mutex(self):
        receipt = self._publish_anchor_fixture()
        self.assertEqual(receipt, self.support/'installer-history'/self.apply_anchor()['receipt'])
        self.anchored_apply.assert_called_once()
        with fresh.single_finder_writer(self.support):
            pass

    def test_unified_publish_stops_before_apply_when_final_scratch_sync_fails(self):
        real_sync = os.fsync
        scratch = self.support/fresh.FRESH_INVENTORY_PARTIAL

        def interrupt(fd):
            if (scratch.is_file() and os.path.samestat(os.fstat(fd), scratch.lstat())
                    and json.loads(scratch.read_bytes())['setupState'] == 'inventory-recorded'):
                raise OSError('synthetic final scratch sync failure')
            real_sync(fd)

        with self.assertRaisesRegex(OSError, 'synthetic final scratch sync failure'):
            self._publish_anchor_fixture(sync=interrupt)
        self.anchored_apply.assert_not_called()
        self.assertEqual(fresh.read_unified_attempt(self.support)['setupState'], 'started')
        self.assertEqual(json.loads(scratch.read_bytes())['applyAnchor'], self.apply_anchor())
        self.assertFalse((self.support/'installer-history').exists())

    def test_unified_publish_stops_before_apply_when_final_parent_sync_fails(self):
        real_sync = os.fsync
        fence = fresh.attempt_path(self.home)

        def interrupt(fd):
            if (os.path.samestat(os.fstat(fd), self.support.lstat()) and fence.is_file()
                    and json.loads(fence.read_bytes())['setupState'] == 'inventory-recorded'):
                raise OSError('synthetic final parent sync failure')
            real_sync(fd)

        with self.assertRaisesRegex(OSError, 'synthetic final parent sync failure'):
            self._publish_anchor_fixture(sync=interrupt)
        self.anchored_apply.assert_not_called()
        self.assertEqual(fresh.read_unified_attempt(self.support)['applyAnchor'], self.apply_anchor())
        self.assertFalse((self.support/'installer-history').exists())

    def test_unified_publish_refuses_an_anchor_for_a_different_receipt(self):
        with self.assertRaises(ValueError):
            self._publish_anchor_fixture(observed_receipt='e1d3a27c-f20b-48ca-995f-ae6668d8a31c.json')
        self.anchored_apply.assert_not_called()
        self.assertEqual(fresh.read_unified_attempt(self.support)['setupState'], 'started')
        self.assertFalse((self.support/'installer-history').exists())

    def test_unified_publish_refuses_parent_drift_after_anchor_publication(self):
        anchor = self.apply_anchor()
        replaced = dict(anchor, parents=dict(anchor['parents'], applications=[self.volume_uuid, 27]))
        with self.assertRaises(ValueError):
            self._publish_anchor_fixture(observe_after=replaced)
        self.anchored_apply.assert_not_called()
        self.assertEqual(fresh.read_unified_attempt(self.support)['applyAnchor'], anchor)
        self.assertFalse((self.support/'installer-history').exists())

    def test_C12_and_after_check_residue_refuse_dangling_symlinks(self):
        for leaf in ('installer-cutover', 'installer-history', 'installer-starting',
                     'login-binding.json', '.login-binding.json.partial',
                     '.finder-fresh-attempt.inventory.partial', 'finder-fresh-attempt.json',
                     'installer-engine-floor-v1.json', 'installer-engine-floor-witnesses-v1'):
            path = self.support/leaf
            path.symlink_to(self.support/'absent')
            with self.subTest(leaf=leaf), self.assertRaises(ValueError):
                fresh.admit_unified_setup(self.home, self.applications, self.manifest)
            self.assertTrue(path.is_symlink())
            path.unlink()

    def test_unified_admission_preserves_engine_floor_and_witness_store(self):
        from installer_fresh_engine_floor import FLOOR, WITNESSES
        floor = self.support/FLOOR
        witnesses = self.support/WITNESSES
        with patch.object(fresh.qualification, 'require_free_ports') as ports:
            floor.write_bytes(b'earlier floor')
            with self.assertRaisesRegex(ValueError, 'Earlier installer files'):
                fresh.admit_unified_setup(self.home, self.applications, self.manifest)
            self.assertEqual(floor.read_bytes(), b'earlier floor')
            floor.unlink()
            witnesses.mkdir(mode=0o700)
            with self.assertRaisesRegex(ValueError, 'Earlier installer files'):
                fresh.admit_unified_setup(self.home, self.applications, self.manifest)
            self.assertEqual(list(witnesses.iterdir()), [])
            ports.assert_not_called()
        self.assertFalse((self.support/fresh.FRESH_ATTEMPT).exists())

    def test_orphan_floor_scratch_holds_fresh_install(self):
        from installer_floor_paths import FLOOR
        scratch = self.support/(FLOOR+'.'+'1'*32+'.tmp-'+'2'*32)
        scratch.write_bytes(b'earlier engine floor')
        with patch.object(fresh.qualification, 'require_free_ports') as ports:
            with self.assertRaisesRegex(ValueError, 'Earlier installer files'):
                fresh.admit_unified_setup(self.home, self.applications, self.manifest)
        ports.assert_not_called()
        self.assertEqual(scratch.read_bytes(), b'earlier engine floor')
        scratch.unlink()

        genuine = os.stat
        def unreadable(name, *args, **kwargs):
            if name == FLOOR and kwargs.get('dir_fd') is not None:
                raise PermissionError('synthetic unreadable floor')
            return genuine(name, *args, **kwargs)
        with (patch.object(os, 'stat', side_effect=unreadable),
              patch.object(fresh.qualification, 'require_free_ports') as ports,
              self.assertRaises(PermissionError)):
            fresh.admit_unified_setup(self.home, self.applications, self.manifest)
        ports.assert_not_called()

    def test_finder_sidecars_in_support_do_not_block_fresh_install(self):
        store = self.support/'.DS_Store'
        sidecar = self.support/'._item'
        store.write_bytes(b'Finder metadata')
        sidecar.symlink_to(self.support/'absent')
        with patch.object(fresh.qualification, 'require_free_ports'):
            self.assertIsNone(fresh.admit_unified_setup(self.home, self.applications, self.manifest))
        self.assertEqual(store.read_bytes(), b'Finder metadata')
        self.assertTrue(sidecar.is_symlink())

    def test_unified_admission_rechecks_floor_paths_before_return(self):
        from installer_fresh_engine_floor import FLOOR
        floor = self.support/FLOOR
        with patch.object(fresh.qualification, 'require_free_ports', side_effect=lambda: floor.touch(mode=0o600)):
            with self.assertRaisesRegex(ValueError, 'Earlier installer files'):
                fresh.admit_unified_setup(self.home, self.applications, self.manifest)
        self.assertTrue(floor.exists())
        self.assertFalse((self.support/fresh.FRESH_ATTEMPT).exists())

    def test_predeclared_records_publish_and_replay_equal_files_only(self):
        import login_binding

        row = self.begin()
        kept = Path(row['keptManifest']['path'])
        partial = Path(row['keptManifest']['temporary'])
        kept.parent.mkdir(mode=0o700)
        partial.write_bytes(self.manifest_bytes[:4])
        partial.chmod(0o600)
        for _ in range(2):
            fresh.write_unified_records(self.support, row, self.expected_login, self.manifest_bytes)
        self.assertEqual(login_binding.read(self.expected_login), self.expected_login)
        self.assertEqual(kept.read_bytes(), self.manifest_bytes)
        self.assertFalse(partial.exists())
        self.assertEqual(kept.stat().st_mode & 0o777, 0o600)

        kept.write_bytes(b'changed retained manifest')
        partial.write_bytes(self.manifest_bytes[:4])
        partial.chmod(0o600)
        with self.assertRaises(ValueError):
            fresh.write_unified_records(self.support, row, self.expected_login, self.manifest_bytes)
        self.assertEqual(kept.read_bytes(), b'changed retained manifest')
        self.assertEqual(partial.read_bytes(), self.manifest_bytes[:4])

    def test_plain_workspace_inventory_uses_stable_ids_and_refuses_aliases(self):
        import hashlib

        self.workspace.mkdir()
        (self.workspace/'config').mkdir()
        settings = self.workspace/'config'/'synthetic.json'
        settings.write_bytes(b'fixture')
        volume = SimpleNamespace(identity=lambda fd: [self.volume_uuid, os.fstat(fd).st_ino])
        rows = fresh.observe_unified_setup(self.workspace, volume, self.volume_uuid)
        self.assertEqual([row['path'] for row in rows], ['.', 'config', 'config/synthetic.json'])
        self.assertEqual(rows[-1]['identity'], [self.volume_uuid, settings.stat().st_ino])
        self.assertEqual(rows[-1]['sha256'], hashlib.sha256(b'fixture').hexdigest())
        self.assertEqual(rows[-1]['size'], 7)
        alias = self.workspace/'alias'
        alias.symlink_to(settings)
        with self.assertRaises((ValueError, OSError)):
            fresh.observe_unified_setup(self.workspace, volume, self.volume_uuid)
        alias.unlink()
        os.link(settings, alias)
        with self.assertRaises(ValueError):
            fresh.observe_unified_setup(self.workspace, volume, self.volume_uuid)

    def test_manifest_digest_matches_bytes_before_any_fence_write(self):
        with self.assertRaises(ValueError):
            self.begin(b'wrong contents')
        self.assertFalse(fresh.attempt_path(self.home).exists())


if __name__=='__main__':
    unittest.main()
