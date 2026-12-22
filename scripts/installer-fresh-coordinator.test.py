"""Headless official Fresh coordinator proof with real disposable publication and seal storage."""
from contextlib import ExitStack, contextmanager, nullcontext
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import unittest
from unittest.mock import Mock, call, patch

import installer_fresh_inventory_remove as inv
import installer_fresh_cancel
import native_installation
import identity_selection
import installer_fresh as fresh
import installer_fresh_coordinator as coordinator
import installer_enrollment as enrollment
import installer_transaction as tx
import release_preflight
import restore_promotion
from restore_promotion import PromotionError

fixtures = runpy.run_path(str(Path(__file__).with_name('installer-transaction.test.py')))
layout = runpy.run_path(str(Path(__file__).with_name('u28-fresh-layout2.test.py')))


class FixtureVolume(fixtures['FreshPublicationVolume']):
    root_observation = 0

    def mount_identity(self):
        uid, file_id = self.identity_at(self.root)
        return [uid, file_id + self.root_observation]


def listed_workspace(root, inventory):
    out = {}
    for row in inventory:
        p = root if row['path'] == '.' else root/row['path']
        out[row['path']] = (p.lstat().st_ino, p.read_bytes() if row['type'] == 'file' else None) if os.path.lexists(p) else None
    return out


FLOOR_TEAM = 'FIXTUREABC'


class FreshCoordinatorTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        real_selection_anchor = fresh.installer_apply._selection_anchor
        self.real_package_opener = fresh.installer_apply._open_package
        self.fixture = f = fixtures['Fixture'](stack, previous=False)
        # The coordinator imported the real service check before the transaction fixture patched it.
        # Simulate only its loopback socket so the real seal guard never probes this Mac.
        sockets = stack.enter_context(patch.object(restore_promotion, 'socket'))
        self.connect = sockets.socket.return_value.__enter__.return_value.connect_ex
        self.connect.return_value = errno.ECONNREFUSED
        # Reuse the packaging and OS trust fixture while keeping the real Identity path.
        stack.enter_context(patch.object(fresh.installer_apply, '_selection_anchor', real_selection_anchor))
        f.support.chmod(0o700)
        (f.support/'releases').rmdir()
        self.workspace = f.home/'zeroos-qualification'
        self.data = self.workspace/'data'
        self.config = self.workspace/'.zeroos'
        self.settings = self.config/'config.json'
        self.account = {'uid':os.getuid(), 'username':'fixture', 'home':str(f.home)}
        self.volume = FixtureVolume(0x9389219c64b74d009a2956365911f41a, f.root)
        self.token = 'b'*64
        self.manifest = f.packages[f.incoming[0]]
        self.manifest['releaseProfile'].update(schema=3, identity={
            'schema':2, 'mode':'production-required', 'scope':'production', 'binding':'login-record-v1',
            'namespace':None, 'workspace':self.workspace.name,
        })
        runtime = f.incoming[0]/'releases'/self.manifest['releaseID']
        raw_policy = fresh.canonical(self.manifest['releaseProfile']['identity'])
        (runtime/'identity-build.json').write_bytes(raw_policy)
        (runtime/'backend-release.json').write_text(
            json.dumps({'identityPolicySha256':hashlib.sha256(raw_policy).hexdigest()}))
        from desktop_release import write_release_inventory
        proof = f.incoming[0]/'release-inventory.json'
        write_release_inventory(f.incoming[0]/'releases'/self.manifest['releaseID'], proof)
        self.manifest['runtimeInventorySha256'] = hashlib.sha256(proof.read_bytes()).hexdigest()
        self.raw = fresh.canonical(self.manifest)
        f.incoming = (f.incoming[0], hashlib.sha256(self.raw).hexdigest(), 'a'*64+':'+'c'*40)
        self.offer = fresh.offer_path(f.home, f.incoming)
        fresh.place_record(self.offer, {'version':1, 'token':self.token, 'created':int(fresh.time.time())})
        self.authority = Mock()
        self.authority.fresh_capability.return_value = True
        self.authority.approve_fresh.return_value = True
        self.authority.receipt_key.return_value = b'k'*32
        self.reverify = Mock(return_value=True)
        # The official issuer verifies its own signed identity natively; the fixture injects that result.
        from installer_issuer_runtime import ISSUER_ID
        self.issuer = {'role':'issuer', 'identifier':ISSUER_ID, 'team':FLOOR_TEAM, 'engine':3,
                       'executableSHA256':hashlib.sha256(b'fixture issuer').hexdigest()}
        self.running_issuer = Mock(side_effect=lambda: dict(self.issuer))
        stack.enter_context(patch.object(fresh.qualification, 'actual_account', return_value=self.account))
        stack.enter_context(patch.object(identity_selection, 'actual_account', return_value=self.account))
        stack.enter_context(patch.object(fresh.qualification, 'require_free_ports'))
        stack.enter_context(patch.object(fresh, 'run_setup', side_effect=self.setup_workspace))
        release_preflight.installed_release.return_value = (
            {'status':'PASS', 'releaseID':self.manifest['releaseID']}, {}, f.new_slots['runtime'])

    def setup_workspace(self, package, home, manifest):
        # The real Fresh layout steps, with no app launch or external process approval.
        runtime = package[0]/'releases'/manifest['releaseID']
        self.assertEqual(home, self.fixture.home)
        data = Path(fresh.qualification.prepare(runtime, account=self.account))
        self.assertEqual(data, self.data)
        layout['product_create'](data)
        fresh.qualification.finish(runtime, account=self.account)
        fresh.installer_apply._selection_anchor(runtime, update=False)

    def service(self):
        f = self.fixture
        return coordinator._FreshCoordinator(f.home, f.apps, f.incoming, self.manifest, self.raw,
                                             self.volume, self.authority, self.reverify,
                                             running_issuer=self.running_issuer)

    @property
    def support(self):
        return self.fixture.support

    @property
    def fence(self):
        return self.support/fresh.FRESH_ATTEMPT

    @property
    def seal(self):
        return enrollment.seal_path(self.support/'installer-cutover')

    def publish_without_seal(self):
        with patch.object(fresh, 'clear_unified_attempt', side_effect=AssertionError('clear before seal')):
            with patch.object(enrollment, 'publish_fresh_enrollment', side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    self.service().install(self.token)
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())
        self.authority.reset_mock()
        return self.fixture.receipt()

    def test_publication_reopens_the_package_with_its_sealed_description(self):
        from installer_release_description import DESCRIPTION_MEMBER

        f = self.fixture
        self.manifest['releaseDescriptionSHA256'] = 'f'*64
        self.raw = fresh.canonical(self.manifest)
        f.incoming = (f.incoming[0], hashlib.sha256(self.raw).hexdigest(), *f.incoming[2:])
        fresh.place_record(fresh.offer_path(f.home, f.incoming), {
            'version': 1, 'token': self.token, 'created': int(fresh.time.time()),
        })
        members = {DESCRIPTION_MEMBER: b'fixture sealed bytes'}
        service = coordinator._FreshCoordinator(f.home, f.apps, f.incoming, self.manifest, self.raw,
                                                self.volume, self.authority, self.reverify,
                                                running_issuer=self.running_issuer, sealed_members=members)
        with patch.object(fresh.installer, 'verify_package', return_value=self.manifest) as package:
            # Exercise the real package opener below the fixture's platform verifier.
            with patch.object(fresh.installer_apply, '_open_package',
                              self.real_package_opener):
                receipt = service.install(self.token)
        package.assert_called_once_with(*f.incoming, sealed_members=members)
        self.assertEqual(receipt.suffix, '.json')
        self.assertFalse((f.support/fresh.FRESH_ATTEMPT).exists())

    def test_fresh_publication_uses_exact_prepared_package_and_sealed_description(self):
        from installer_release_description import DESCRIPTION_MEMBER

        f = self.fixture
        previous = {'buildVersion': '69203', 'productCommit': '1'*40, 'productTree': '2'*40}
        prepared_package = runpy.run_path(str(Path(__file__).with_name('installer-joined-package.fixture.py')))['prepared_package']
        with prepared_package(f.root/'joined', self.manifest['releaseProfile']['identity'],
                              previous_digest='1'*64, previous_profile=previous) as built:
            incoming, manifest, raw, members = built
            fresh.place_record(fresh.offer_path(f.home, incoming), {
                'version': 1, 'token': self.token, 'created': int(fresh.time.time()),
            })
            service = coordinator._FreshCoordinator(f.home, f.apps, incoming, manifest, raw, self.volume,
                                                    self.authority, self.reverify,
                                                    running_issuer=self.running_issuer, sealed_members=members)
            with patch.object(fresh.installer_apply, '_open_package', self.real_package_opener):
                receipt = service.install(self.token)
            self.assertEqual(tx.report(receipt)['state'], 'committed')
            self.assertFalse(self.fence.exists())
            self.assertEqual((self.support/'installer-starting'/(incoming[1]+'.json')).read_bytes(), raw)
            self.assertEqual(hashlib.sha256(members[DESCRIPTION_MEMBER]).hexdigest(),
                             manifest['releaseDescriptionSHA256'])
            sealed, _ = enrollment.read_enrollment(self.seal.parents[1], b'k'*32, self.volume)
            self.assertEqual(sealed['installed'], incoming[1])

    def test_live_service_blocks_sealing_and_preserves_the_fence(self):
        self.connect.side_effect = [errno.ECONNREFUSED, errno.ECONNREFUSED, 0]
        with self.assertRaisesRegex(PromotionError, 'listening on port 8787'):
            self.service().install(self.token)
        self.assertEqual(self.connect.call_args_list, [call(('127.0.0.1', p)) for p in (8080, 8090, 8787)])
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())

    def test_install_uses_one_approval_and_seals_before_clearing_under_finder_mutex(self):
        f = self.fixture
        clear = fresh.clear_unified_attempt

        def key(*, create):
            self.assertTrue(create)
            with self.assertRaises(BlockingIOError), fresh.single_finder_writer(self.support):
                self.fail('Finder mutex released before enrollment')
            with self.assertRaises((ValueError, OSError)), fresh.installer.installation_lock(f.home, os.getuid()):
                self.fail('installation lock released before enrollment')
            self.assertTrue(self.fence.is_file())
            self.assertEqual(tx.report(f.receipt())['state'], 'committed')
            return b'k'*32

        def clear_after_seal(*args, **kwargs):
            self.assertTrue(self.seal.is_file())
            with self.assertRaises(BlockingIOError), fresh.single_finder_writer(self.support):
                self.fail('Finder mutex released before clearing the fence')
            with fresh.installer.installation_lock(f.home, os.getuid()):
                pass
            return clear(*args, **kwargs)

        self.authority.receipt_key.side_effect = key
        with patch.object(fresh, 'clear_unified_attempt', side_effect=clear_after_seal):
            receipt = self.service().install(self.token)
        self.assertEqual(receipt, f.receipt())
        self.assertFalse(self.fence.exists())
        self.assertFalse(self.offer.exists())
        self.assertEqual(self.authority.approve_fresh.call_count, 1)
        self.assertEqual(self.authority.approve_fresh.call_args.args[0], 'install')
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=True)])
        body, _ = enrollment.read_enrollment(self.seal.parents[1], b'k'*32, self.volume)
        self.assertEqual(body['folders']['data'], self.volume.identity_at(self.data))
        self.assertEqual(body['folders']['config'], self.volume.identity_at(self.config))
        self.assertEqual(tx.report(receipt)['state'], 'committed')

    def test_install_does_not_readopt_the_receipt_between_apply_and_seal(self):
        apply = fresh.installer_apply.apply_fresh_anchored

        def substitute_at_handoff(*args, **kwargs):
            path = apply(*args, **kwargs)
            copy = path.with_suffix('.fixture')
            copy.write_bytes(path.read_bytes())
            copy.chmod(0o600)
            copy.replace(path)
            return path

        with patch.object(fresh.installer_apply, 'apply_fresh_anchored', side_effect=substitute_at_handoff):
            with self.assertRaisesRegex(ValueError, 'publication changed before enrollment'):
                self.service().install(self.token)
        self.assertEqual(tx.report(self.fixture.receipt())['state'], 'committed')
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())
        self.authority.receipt_key.assert_not_called()

    def test_install_mount_root_drift_after_apply_refuses_before_key(self):
        apply = fresh.installer_apply.apply_fresh_anchored

        def apply_then_renumber_root(*args, **kwargs):
            receipt = apply(*args, **kwargs)
            self.volume.root_observation = 100
            return receipt

        with patch.object(fresh.installer_apply, 'apply_fresh_anchored', side_effect=apply_then_renumber_root):
            with self.assertRaisesRegex(ValueError, 'completion changed before enrollment'):
                self.service().install(self.token)
        self.assertEqual(tx.report(self.fixture.receipt())['state'], 'committed')
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())
        self.authority.receipt_key.assert_not_called()

    def test_install_nonce_drift_after_apply_refuses_before_key(self):
        apply = fresh.installer_apply.apply_fresh_anchored

        def apply_then_change_nonce(*args, **kwargs):
            receipt = apply(*args, **kwargs)
            row = fresh.read_unified_attempt(self.support)
            row['attemptNonce'] = '8'*32 if row['attemptNonce'] != '8'*32 else '9'*32
            self.fence.write_bytes(fresh.canonical(row))
            return receipt

        with patch.object(fresh.installer_apply, 'apply_fresh_anchored', side_effect=apply_then_change_nonce):
            with self.assertRaises(ValueError):
                self.service().install(self.token)
        self.assertEqual(tx.report(self.fixture.receipt())['state'], 'committed')
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())
        self.authority.receipt_key.assert_not_called()

    def test_finish_unsealed_after_remount_and_use_gets_separate_approval(self):
        path = self.publish_without_seal()
        before = path.read_bytes()
        # Change the configuration bytes without invalidating the real selected layout.
        changed = json.dumps(json.loads(self.settings.read_text()), indent=2)+'\n'
        self.assertNotEqual(changed, self.settings.read_text())
        self.settings.write_text(changed)
        self.volume.root_observation = 100
        self.assertEqual(self.service().finish(), path)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(self.settings.read_text(), changed)
        self.assertTrue(self.seal.exists())
        self.assertFalse(self.fence.exists())
        self.assertEqual(self.authority.approve_fresh.call_count, 1)
        self.assertEqual(self.authority.approve_fresh.call_args.args[0], 'finish')
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=True)])

    def test_finish_approves_the_exact_new_digest_instead_of_the_install_digest(self):
        path = self.publish_without_seal()
        attempt = fresh.read_unified_attempt(self.support)
        snapshot = {
            'fenceIdentity': self.volume.identity_at(self.fence),
            'fenceSHA256': hashlib.sha256(self.fence.read_bytes()).hexdigest(),
            'receipt': path.name,
            'receiptIdentity': self.volume.identity_at(path),
            'receiptSHA256': hashlib.sha256(path.read_bytes()).hexdigest(),
        }
        finish_body = {
            'domain':'zeroos/finish-install-approval/v1', 'action':'finish', 'uid':self.account['uid'],
            'volumeUUID':self.volume.uuid, 'manifest':self.fixture.incoming[1], 'helper':self.fixture.incoming[2],
            'nonce':attempt['attemptNonce'], 'snapshot':snapshot,
        }
        pin = hashlib.sha256(fresh.canonical(finish_body)).hexdigest()

        self.service().finish()

        self.assertNotEqual(pin, attempt['approval'])
        self.authority.approve_fresh.assert_called_once_with('finish', pin)
        self.assertEqual(json.loads(self.seal.read_bytes())['body']['approval'], pin)

    def replace_fence_with_identical_bytes(self):
        raw = self.fence.read_bytes()
        original_id = self.volume.identity_at(self.fence)
        replacement = self.fence.with_suffix('.fixture')
        replacement.write_bytes(raw)
        replacement.chmod(0o600)
        replacement.replace(self.fence)
        new_id = self.volume.identity_at(self.fence)
        self.assertNotEqual(new_id, original_id)
        return raw, new_id

    def test_clear_refuses_identical_fence_replacement_as_the_launcher_lock_releases(self):
        locks = coordinator.launcher_locks
        replacement = []

        @contextmanager
        def release_then_replace(home):
            with locks(home):
                yield
            replacement.append(self.replace_fence_with_identical_bytes())

        with patch.object(coordinator, 'launcher_locks', side_effect=release_then_replace):
            with self.assertRaisesRegex(ValueError, 'fence was replaced'):
                self.service().install(self.token)
        self.assertTrue(self.seal.is_file())
        self.assertEqual([(self.fence.read_bytes(), self.volume.identity_at(self.fence))], replacement)
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=True)])

    def test_clear_refuses_identical_fence_replacement_inside_fence_clear(self):
        clear = fresh.clear_unified_attempt
        replacement = []

        def replace_then_clear(*args, **kwargs):
            replacement.append(self.replace_fence_with_identical_bytes())
            return clear(*args, **kwargs)

        with patch.object(fresh, 'clear_unified_attempt', side_effect=replace_then_clear):
            with self.assertRaises(ValueError):
                self.service().install(self.token)
        self.assertTrue(self.seal.is_file())
        self.assertEqual([(self.fence.read_bytes(), self.volume.identity_at(self.fence))], replacement)
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=True)])

    def test_finish_existing_seal_checks_it_without_replacing_it(self):
        with patch.object(fresh, 'clear_unified_attempt', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        seal = (self.seal.stat().st_ino, self.seal.read_bytes())
        self.authority.reset_mock()
        self.service().finish()
        self.assertEqual((self.seal.stat().st_ino, self.seal.read_bytes()), seal)
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=False)])
        self.assertEqual(self.authority.approve_fresh.call_count, 1)
        self.assertFalse(self.fence.exists())

    def test_finish_preserves_the_seal_and_fence_after_configuration_recreation(self):
        self.assert_finish_preserves_the_sealed_folder(self.config)

    def test_finish_preserves_the_seal_and_fence_after_data_root_recreation(self):
        self.assert_finish_preserves_the_sealed_folder(self.data)

    def assert_finish_preserves_the_sealed_folder(self, folder):
        with patch.object(fresh, 'clear_unified_attempt', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        seal = (self.seal.stat().st_ino, self.seal.read_bytes())
        fence = self.fence.read_bytes()
        original_identity = self.volume.identity_at(folder)
        original = folder.with_name(folder.name+'-original')
        folder.rename(original)
        shutil.copytree(original, folder)
        recreated = self.volume.identity_at(folder)
        self.assertEqual(original_identity[0], recreated[0])
        self.assertNotEqual(original_identity[1], recreated[1])
        self.authority.reset_mock()

        def preserved_entries():
            return {p.relative_to(self.workspace):(p.lstat().st_ino, p.read_bytes() if p.is_file() else None)
                    for p in (self.workspace, *self.workspace.rglob('*'))}

        entries = preserved_entries()
        for _ in range(2):
            with self.assertRaises(ValueError) as refusal:
                self.service().finish()
            self.assertEqual(str(refusal.exception),
                             'Installation could not finish because one of its folders was replaced. '
                             'Nothing further was changed.')
            self.assertEqual((self.seal.stat().st_ino, self.seal.read_bytes()), seal)
            self.assertEqual(self.fence.read_bytes(), fence)
            self.assertEqual(preserved_entries(), entries)
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=False), call(create=False)])

        self.authority.reset_mock()
        with self.assertRaises(ValueError) as refusal:
            self.service().remove()
        self.assertEqual(str(refusal.exception),
                         'Installation could not finish because one of its folders was replaced. '
                         'Nothing further was changed.')
        self.assertEqual(preserved_entries(), entries)
        self.assertEqual(self.fence.read_bytes(), fence)
        self.assertEqual((self.seal.stat().st_ino, self.seal.read_bytes()), seal)
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()

        folder.rename(folder.with_name(folder.name+'-recreated'))
        original.rename(folder)
        self.assertEqual(self.volume.identity_at(folder), original_identity)
        self.service().finish()
        self.assertFalse(self.fence.exists())
        self.assertEqual((self.seal.stat().st_ino, self.seal.read_bytes()), seal)

    def _interrupt_with_only_fence(self):
        with patch.object(fresh, 'write_unified_records', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.authority.reset_mock()
        return self.fence.read_bytes()

    def test_remove_detects_unconfirmed_fence_unlink(self):
        before = self._interrupt_with_only_fence()
        unlink = os.unlink
        def ignored(name, *args, **kwargs):
            if name != fresh.FRESH_ATTEMPT:
                return unlink(name, *args, **kwargs)
        with patch.object(os, 'unlink', side_effect=ignored):
            with self.assertRaisesRegex(ValueError, 'changed during removal'):
                self.service().remove()
        self.assertEqual(self.fence.read_bytes(), before)

    def test_remove_detects_unconfirmed_login_record_unlink(self):
        import login_binding
        raw = self._interrupt_with_only_fence()
        expected = login_binding.expected_record(self.account, self.manifest['releaseProfile']['identity']['workspace'])
        with fresh.installer.installation_lock(self.fixture.home, os.getuid()):
            fresh.write_unified_records(self.support, json.loads(raw), expected, self.raw)
        unlink = os.unlink
        def ignored(name, *args, **kwargs):
            if name != login_binding.RECORD:
                return unlink(name, *args, **kwargs)
        with patch.object(os, 'unlink', side_effect=ignored):
            with self.assertRaisesRegex(ValueError, 'changed during removal'):
                self.service().remove()
        self.assertEqual(self.fence.read_bytes(), raw)

    def test_pre_setup_remove_refuses_started_setup_without_approval(self):
        # Gate 2026-12-07-205-installer-remove §4.3 [rev 2]: a stop during Setup is covered by the closed
        # Setup-shape rule. A workspace that holds anything else is still refused before any approval.
        with patch.object(fresh, 'run_setup', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        before = self.fence.read_bytes()
        self.assertEqual(json.loads(before)['setupState'], 'started')
        self.workspace.mkdir(mode=0o700)
        (self.workspace/'unlisted').write_bytes(b'not made by Setup')
        self.authority.approve_fresh.reset_mock()
        with self.assertRaises(ValueError):
            self.service().remove()
        self.assertEqual(self.fence.read_bytes(), before)
        self.assertEqual((self.workspace/'unlisted').read_bytes(), b'not made by Setup')
        self.authority.approve_fresh.assert_not_called()

    def test_changed_bytes_at_final_file_check_preserve_that_file_and_fence(self):
        self._all_pre_setup_artifacts()
        service = self.service()
        checked_unlink = service._unlink_pre_setup_file
        changed = []
        def change_before_final_read(parent, kept, directory, name, identity, login):
            folder = self.support if directory == parent else self.support/'installer-starting'
            path = folder/name
            altered = b'x'*len(path.read_bytes())
            path.write_bytes(altered)
            changed.append((path, altered))
            return checked_unlink(parent, kept, directory, name, identity, login)
        with patch.object(service, '_unlink_pre_setup_file', side_effect=change_before_final_read):
            with self.assertRaisesRegex(ValueError, 'changed before removal'):
                service.remove()
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0][0].read_bytes(), changed[0][1])
        self.assertTrue(self.fence.is_file())

    def test_recorded_setup_remove_checks_and_removes_only_the_attempt(self):
        self._interrupt_before_apply()
        sibling = self.workspace.with_name('other-workspace')
        sibling.mkdir(mode=0o700)
        (sibling/'kept').write_bytes(b'other attempt')
        self.authority.approve_fresh.reset_mock()
        self.service().remove()
        self.assertFalse(self.workspace.exists())
        self.assertFalse(self.fence.exists())
        self.assertEqual((sibling/'kept').read_bytes(), b'other attempt')
        self.assertEqual(self.authority.approve_fresh.call_args.args[0], 'remove')

    def _cancel_channel(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        self.addCleanup(os.close, writer)
        return reader, writer

    def test_install_cancel_before_prompt_never_reaches_approval(self):
        reader, writer = self._cancel_channel()
        os.write(writer, bytes([1]))
        with self.assertRaisesRegex(ValueError, 'Installation cancelled'):
            self.service().install(self.token, cancel_fd=reader)
        self.authority.approve_fresh.assert_not_called()
        self.assertFalse(self.fence.exists())
        self.assertFalse(self.workspace.exists())

    def test_install_cancel_during_setup_waits_for_inventory_and_uses_same_approval(self):
        reader, writer = self._cancel_channel()
        def setup(*args):
            os.write(writer, bytes([1, 1]))
            self.setup_workspace(*args)
        with patch.object(fresh, 'run_setup', side_effect=setup):
            with self.assertRaisesRegex(ValueError, 'Installation cancelled'):
                self.service().install(self.token, cancel_fd=reader)
        self.assertFalse(self.fence.exists())
        self.assertFalse(self.workspace.exists())
        self.assertEqual([x.args[0] for x in self.authority.approve_fresh.call_args_list], ['install'])
        self.authority.receipt_key.assert_not_called()

    def test_install_cancel_at_last_locked_poll_never_enters_apply(self):
        reader, writer = self._cancel_channel()
        require = fresh.require_unified_attempt
        armed = [True]
        def queued(support, row):
            value = require(support, row)
            if armed and row['setupState'] == 'inventory-recorded':
                armed.pop()
                os.write(writer, b'q'*300 + bytes([1]))
            return value
        with (patch.object(fresh, 'require_unified_attempt', side_effect=queued),
              patch.object(fresh.installer_apply, 'apply_fresh_anchored') as apply):
            with self.assertRaisesRegex(ValueError, 'Installation cancelled'):
                self.service().install(self.token, cancel_fd=reader)
        apply.assert_not_called()
        self.assertFalse(self.fence.exists())
        self.assertFalse(self.workspace.exists())

    def test_cancel_after_approval_leaves_the_offer_and_writes_no_fence(self):
        reader, writer = self._cancel_channel()
        def local_approval(*_):
            os.write(writer, bytes([1]))
            return True
        self.authority.approve_fresh.side_effect = local_approval
        with self.assertRaisesRegex(ValueError, 'Installation cancelled'):
            self.service().install(self.token, cancel_fd=reader)
        self.assertTrue(self.offer.exists())
        self.assertFalse(self.fence.exists())
        self.authority.receipt_key.assert_not_called()

    def test_cancel_after_record_writes_cleans_up_under_install_approval(self):
        reader, writer = self._cancel_channel()
        write = fresh.write_unified_records
        def queued(*args, **kwargs):
            result = write(*args, **kwargs)
            os.write(writer, bytes([1]))
            return result
        with patch.object(fresh, 'write_unified_records', side_effect=queued):
            with self.assertRaisesRegex(ValueError, 'Installation cancelled'):
                self.service().install(self.token, cancel_fd=reader)
        self.assertFalse(self.workspace.exists())
        self.assertFalse(self.fence.exists())
        self.assertEqual(self.authority.approve_fresh.call_count, 1)

    def test_queued_cancel_does_not_remove_failed_setup(self):
        reader, writer = self._cancel_channel()
        def failed(*args):
            os.write(writer, bytes([1]))
            raise ValueError('Setup failed')
        with patch.object(fresh, 'run_setup', side_effect=failed):
            with self.assertRaisesRegex(ValueError, 'Setup failed'):
                self.service().install(self.token, cancel_fd=reader)
        self.assertEqual(json.loads(self.fence.read_bytes())['setupState'], 'started')
        self.assertEqual(self.authority.approve_fresh.call_count, 1)

    def test_stray_bytes_never_cancel(self):
        reader, writer = self._cancel_channel()
        os.write(writer, b'not a cancel')
        self.service().install(self.token, cancel_fd=reader)
        self.assertFalse(self.fence.exists())
        self.assertTrue(self.seal.exists())

    # Gate 2026-12-07-205-install-cancel (F6) §8 c1-c7: P0-P4 reverse, S1 stops before the seal, later bytes wait.
    def _progress_log(self):
        sent = []
        self.stack_progress = patch.object(fresh, '_progress', side_effect=lambda enabled, stage: sent.append(stage))
        self.stack_progress.start()
        self.addCleanup(self.stack_progress.stop)
        return sent

    def _installer_items(self):
        """§4.3 allow-list: the empty installation.lock and an empty installer-starting (support exists already)."""
        support = 'home/'+native_installation.SUPPORT
        lock = self.support/'installation.lock'
        starting = self.support/'installer-starting'
        if lock.exists():
            self.assertEqual((lock.is_file(), lock.stat().st_size), (True, 0))
        if starting.exists():
            self.assertEqual((starting.is_dir(), list(starting.iterdir())), (True, []))
        return (support+'/installation.lock', support+'/installer-starting',
                str(self.offer.relative_to(self.fixture.root)))

    def test_cancel_at_each_reverse_poll_restores_the_prior_tree(self):
        reader, writer = self._cancel_channel()
        sent = self._progress_log()
        before = self.tree(*self._installer_items())
        cancel = lambda *_: os.write(writer, bytes([1]))
        def after(name, state=None):
            real = getattr(fresh, name)
            def wrapped(*args, **kwargs):
                result = real(*args, **kwargs)
                if state is None or args[2] == state:
                    cancel()
                return result
            return patch.object(fresh, name, side_effect=wrapped)
        def setup(*args):
            cancel()
            self.setup_workspace(*args)
        def approve(*_):
            cancel()
            return True
        points = {
            'P0': (lambda: nullcontext(cancel()), 0),
            'P1': (lambda: nullcontext(setattr(self.authority.approve_fresh, 'side_effect', approve)), 1),
            'P2': (lambda: after('begin_unified_attempt'), 1),
            'P3': (lambda: after('write_unified_records'), 1),
            'during Setup': (lambda: patch.object(fresh, 'run_setup', side_effect=setup), 1),
            'P4': (lambda: after('advance_unified_attempt', 'inventory-recorded'), 1),
        }
        for point, (inject, approvals) in points.items():
            with self.subTest(point=point):
                self.new_offer()
                self.authority.reset_mock()
                self.authority.approve_fresh.side_effect = None
                sent.clear()
                with inject(), self.assertRaisesRegex(fresh.InstallCancelled, 'Installation cancelled. Nothing was installed.'):
                    self.service().install(self.token, progress_enabled=True, cancel_fd=reader)
                self.assertEqual(self.tree(*self._installer_items()), before)
                self.assertEqual([c.args[0] for c in self.authority.approve_fresh.call_args_list], ['install']*approvals)
                self.authority.receipt_key.assert_not_called()
                self.assertEqual(sent.count(40), 1)
                self.assertNotIn(5, sent)
                self.assertFalse(self.fence.exists())
                self.assertFalse(any(os.path.lexists(self.fixture.apps/name) for name in native_installation.APPS))
        self.new_offer()
        self.authority.reset_mock()
        self.service().install(self.token, cancel_fd=reader)
        self.assertTrue(self.seal.exists())
        self.assertFalse(self.fence.exists())

    def _late_cancel_is_ignored(self, inject, *, service=None):
        """206 amendment (gate 2026-12-07-205-install-cancel §10, Owner L301): one Install with a Cancel byte written
        at ``inject``, past the point of no return. Nothing reads it: the install finishes, seals and clears."""
        reader, writer = self._cancel_channel()
        sent = self._progress_log()
        service = service or self.service()
        removes = patch.object(coordinator._FreshCoordinator, '_remove_locked',
                               side_effect=AssertionError('no reverse after the point of no return'))
        recovers = patch.object(tx, 'recover', side_effect=AssertionError('no rollback after a late Cancel'))
        with removes, recovers, inject(self._once(lambda: os.write(writer, bytes([1])))):
            receipt = service.install(self.token, progress_enabled=True, cancel_fd=reader)
        self.assertNotIn(40, sent)
        self.assertIn(6, sent)
        self.assertTrue(self.seal.exists())
        self.assertFalse(self.fence.exists())
        self.assertEqual(json.loads(receipt.read_bytes())['state'], 'committed')
        self.assertEqual([c.args[0] for c in self.authority.approve_fresh.call_args_list], ['install'])
        # The late byte is still queued, unread.
        os.set_blocking(reader, False)
        self.assertEqual(os.read(reader, 64), bytes([1]))

    @staticmethod
    def _once(action):
        # One Cancel byte at the first hit: a hook that runs again after it (for example _snapshot) adds no more.
        done = []
        def once():
            if not done:
                done.append(True)
                action()
        return once

    @staticmethod
    def _before(owner, name, *, when=lambda *a, **k: True):
        real = getattr(owner, name)
        @contextmanager
        def inject(cancel):
            def wrapped(*args, **kwargs):
                if when(*args, **kwargs):
                    cancel()
                return real(*args, **kwargs)
            with patch.object(owner, name, wrapped):
                yield
        return inject

    def test_cancel_before_the_lock_files_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(fresh.installer_apply, 'observe_fresh_apply_anchor',
                                                   when=lambda *a, **k: k.get('lock_stack') is not None))

    def test_cancel_during_staging_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(native_installation, 'stage_installation'))

    def test_cancel_before_the_pending_receipt_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(tx, '_fresh_pending_publication'))

    def test_cancel_before_publish_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(tx, 'publish'))

    def test_cancel_during_check_startup_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(fresh.installer_apply, 'check_startup'))

    def test_cancel_racing_the_point_of_no_return_is_ignored_and_the_install_finishes(self):
        """L301 addendum, correction 2 (gate §10): a Cancel clicked just before step 5 that reaches the engine just
        after the last poll (P4) returned. It is never read: no stop half-way, the install finishes and seals."""
        poll = installer_fresh_cancel.InstallCancellation.poll
        @contextmanager
        def inject(cancel):
            def polled(control, *, last=False):
                result = poll(control, last=last)
                if last:
                    cancel()
                return result
            with patch.object(installer_fresh_cancel.InstallCancellation, 'poll', polled):
                yield
        self._late_cancel_is_ignored(inject)

    def test_cancel_after_commit_is_ignored_and_the_install_finishes(self):
        self._late_cancel_is_ignored(self._before(coordinator._FreshCoordinator, '_snapshot'))

    def test_mapped_cancel_after_the_point_of_no_return_is_ignored_and_the_install_finishes(self):
        """F6 §8 c2 on the mapped route, 206 amendment §10: a Cancel byte at the lock files, the runtime copy, tx.begin,
        tx.publish, startup or commit is never read; the install finishes."""
        import installer_mapped_fresh_publication as mapped
        import installer_runtime_fresh_stage as stage
        import installer_startup
        import release_preflight

        self.doCleanups()
        placement = runpy.run_path(str(Path(__file__).with_name('installer-runtime-fresh-placement.test.py')))
        points = {
            'before the lock files': (fresh.installer_apply, 'observe_fresh_apply_anchor',
                                      lambda *a, **k: k.get('lock_stack') is not None),
            'during the runtime copy': (stage, '_stage_digest', lambda *a, **k: True),
            'before tx.begin': (tx, 'begin', lambda *a, **k: True),
            'before tx.publish': (tx, 'publish', lambda *a, **k: True),
            'during check_startup': (installer_startup, 'check_verified_startup', lambda *a, **k: True),
            'after commit': (coordinator._FreshCoordinator, '_snapshot', lambda *a, **k: True),
        }
        for point, (owner, name, when) in points.items():
            with self.subTest(point=point):
                case = placement['MappedFreshTests']('test_approved_mapped_install_enrolls_and_clears_the_fence')
                case.setUp()
                try:
                    j = case.joined
                    with (case.admitted() as (service, _, _),
                          patch.object(installer_startup, 'check_verified_startup', return_value=None)):
                        release_preflight.installed_release.return_value = (
                            {'status': 'PASS', 'releaseID': service.manifest['releaseID']}, {},
                            service.driver.old_slots['runtime'])
                        reader, writer = os.pipe()
                        case.addCleanup(os.close, reader)
                        case.addCleanup(os.close, writer)
                        with (patch.object(coordinator._FreshCoordinator, '_remove_locked',
                                           side_effect=AssertionError('reverse after P4')),
                              patch.object(tx, 'recover', side_effect=AssertionError('rollback after P4')),
                              patch.object(mapped, 'recover_pending', side_effect=AssertionError('recovery after P4')),
                              self._before(owner, name, when=when)(self._once(lambda: os.write(writer, bytes([1]))))):
                            receipt = service.install(j.token, cancel_fd=reader)
                        self.assertEqual(json.loads(receipt.read_bytes())['state'], 'committed')
                        self.assertFalse(j.fence.exists())
                        self.assertTrue(enrollment.seal_path(j.support/'installer-cutover').exists())
                        os.set_blocking(reader, False)
                        self.assertEqual(os.read(reader, 64), bytes([1]))
                finally:
                    case.doCleanups()

    def test_cancel_during_publication_never_rolls_back(self):
        states = []
        report = tx.report
        def observed(path, *args, **kwargs):
            value = report(path, *args, **kwargs)
            states.append(value['state'])
            return value
        with patch.object(tx, 'report', side_effect=observed):
            self._late_cancel_is_ignored(self._before(fresh.installer_apply, 'check_startup'))
        self.assertNotIn('rolled-back', states)
        self.assertNotIn('rolling-back', states)

    def test_cancel_after_the_last_stop_point_is_ignored(self):
        reader, writer = self._cancel_channel()
        cancel = lambda *a, **k: os.write(writer, bytes([1]))
        late = [(coordinator._FreshCoordinator, '_seal'), (enrollment, 'publish_fresh_enrollment'),
                (enrollment, 'place_record'), (fresh, 'clear_unified_attempt')]
        with ExitStack() as stack:
            for owner, name in late:
                stack.enter_context(self._before(owner, name)(cancel))
            self.service().install(self.token, cancel_fd=reader)
        self.assertTrue(self.seal.exists())
        self.assertFalse(self.fence.exists())
        # No read after P4: every late byte is still queued, unread.
        os.set_blocking(reader, False)
        self.assertGreaterEqual(len(os.read(reader, 64)), len(late))

    def test_cancel_polls_sit_at_the_named_boundaries_in_order(self):
        reader, writer = self._cancel_channel()
        events = []
        def spy(owner, name, label=None, *, when=lambda *a, **k: True, tag=lambda *a, **k: ''):
            real = getattr(owner, name)
            def wrapped(*args, **kwargs):
                if when(*args, **kwargs):
                    events.append((label or name) + tag(*args, **kwargs))
                return real(*args, **kwargs)
            return patch.object(owner, name, wrapped)
        poll = installer_fresh_cancel.InstallCancellation.poll
        stop = installer_fresh_cancel.InstallCancellation.stop_requested
        def polled(control, *, last=False):
            events.append('P4' if last else 'poll')
            return poll(control, last=last)
        def stopped(control):
            events.append('S1')  # 206 amendment §10: there is no later stop point.
            return stop(control)
        import private_connection_offline
        with ExitStack() as stack:
            stack.enter_context(patch.object(installer_fresh_cancel.InstallCancellation, 'poll', polled))
            stack.enter_context(patch.object(installer_fresh_cancel.InstallCancellation, 'stop_requested', stopped))
            stack.enter_context(patch.object(fresh, '_progress', side_effect=lambda enabled, stage: events.append('stage %d' % stage)))
            for owner, name, label, extra in (
                    (self.authority, 'approve_fresh', 'approval', {}),
                    (fresh, 'remove_if', 'offer removed', {}),
                    (fresh, 'begin_unified_attempt', 'fence not-started', {}),
                    (fresh, 'advance_unified_attempt', 'fence', {'tag': lambda *a, **k: ' '+a[2]}),
                    (fresh, 'run_setup', 'run_setup', {}),
                    (private_connection_offline, 'take', 'lock file', {'when': lambda *a, **k: a[2] is True}),
                    (tx, 'publish', 'tx.publish', {}),
                    (coordinator._FreshCoordinator, '_seal', '_seal', {}),
                    (enrollment, 'publish_fresh_enrollment', 'F2', {}),
                    (enrollment, 'place_record', 'place_record', {})):
                stack.enter_context(spy(owner, name, label, **extra))
            capture = fresh.installer_apply.apply_fresh_anchored
            def applied(*args, **kwargs):
                kwargs['capture_receipt'] = lambda value, keep=kwargs['capture_receipt']: (events.append('commit'), keep(value))
                return capture(*args, **kwargs)
            stack.enter_context(patch.object(fresh.installer_apply, 'apply_fresh_anchored', side_effect=applied))
            self.service().install(self.token, progress_enabled=True, cancel_fd=reader)
        polls = [i for i, e in enumerate(events) if e in ('poll', 'P4')]
        self.assertEqual([events[i] for i in polls], ['poll', 'poll', 'poll', 'poll', 'P4'])
        p4 = events.index('P4')
        self.assertLess(events.index('fence inventory-recorded'), p4)
        self.assertLess(p4, events.index('lock file'))
        self.assertLess(p4, events.index('stage 5'))
        self.assertLess(events.index('tx.publish'), events.index('commit'))
        self.assertLess(events.index('commit'), events.index('stage 6'))
        self.assertLess(events.index('stage 6'), events.index('_seal'))
        self.assertLess(events.index('_seal'), events.index('F2'))
        # 206 amendment §10: P4 is the last read of the Cancel pipe; nothing stops the install after it.
        self.assertNotIn('S1', events)
        self.assertFalse({'poll', 'P4'} & set(events[p4+1:]))
        self.assertEqual(events[:events.index('approval')+1][-2:], ['poll', 'approval'])

    def test_cancel_latency_during_setup_is_bounded_by_setup(self):
        reader, writer = self._cancel_channel()
        seen = []
        def slow(*args):
            os.write(writer, bytes([1]))
            seen.append(fresh.read_unified_attempt(self.support)['setupState'])
            self.setup_workspace(*args)
        advance = fresh.advance_unified_attempt
        def recorded(support, prior, state, *a, **k):
            seen.append('advance '+state)
            return advance(support, prior, state, *a, **k)
        removed = coordinator._FreshCoordinator._remove_locked
        def reverse(service, *a, **k):
            seen.append('reverse')
            return removed(service, *a, **k)
        with (patch.object(fresh, 'run_setup', side_effect=slow),
              patch.object(fresh, 'advance_unified_attempt', side_effect=recorded),
              patch.object(coordinator._FreshCoordinator, '_remove_locked', reverse)):
            with self.assertRaises(fresh.InstallCancelled):
                self.service().install(self.token, cancel_fd=reader)
        self.assertEqual(seen, ['advance started', 'started', 'advance inventory-recorded', 'reverse'])
        self.assertFalse(self.fence.exists())
        # A timed-out Setup keeps the fence 'started' and removes nothing, even with a queued Cancel.
        self.new_offer()
        reader, writer = self._cancel_channel()
        def timed_out(*args):
            os.write(writer, bytes([1]))
            raise ValueError('Fresh Setup timed out.')
        with (patch.object(fresh, 'run_setup', side_effect=timed_out),
              patch.object(coordinator._FreshCoordinator, '_remove_locked', side_effect=AssertionError('removed'))):
            with self.assertRaisesRegex(ValueError, 'timed out'):
                self.service().install(self.token, cancel_fd=reader)
        self.assertEqual(json.loads(self.fence.read_bytes())['setupState'], 'started')

    def test_queued_cancel_survives_a_closed_pipe(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        os.write(writer, bytes([1]))
        os.close(writer)
        with self.assertRaises(fresh.InstallCancelled):
            self.service().install(self.token, cancel_fd=reader)
        self.authority.approve_fresh.assert_not_called()
        self.assertFalse(self.fence.exists())

    def test_closed_cancel_pipe_does_not_cancel(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        os.close(writer)
        self.service().install(self.token, cancel_fd=reader)
        self.assertTrue(self.seal.exists())

    def test_W1_unlisted_entry_after_approval_deletes_nothing(self):
        attempt = self._interrupt_before_apply()
        before = listed_workspace(self.workspace, attempt['setupInventory'])
        extra = self.workspace/'data'/'reviewer-unlisted'
        def approve(*args):
            extra.write_bytes(b'not recorded by Setup')
            return True
        self.authority.approve_fresh.side_effect = approve
        with self.assertRaises(ValueError):
            self.service().remove()
        self.assertEqual(extra.read_bytes(), b'not recorded by Setup')
        self.assertEqual(listed_workspace(self.workspace, attempt['setupInventory']), before)
        self.assertTrue(self.fence.exists())

    def test_W4_rmdir_without_effect_is_stopped_by_the_name_check(self):
        self._interrupt_before_apply()
        real = os.rmdir
        state = {'armed': True}
        def ineffective(name, *a, **k):
            if state['armed']:
                state['armed'] = False
                return None
            return real(name, *a, **k)
        with patch.object(os, 'rmdir', side_effect=ineffective):
            with self.assertRaisesRegex(ValueError, 'workspace changed during removal'):
                self.service().remove()
        self.assertTrue(self.fence.exists())

    def test_W5_unlink_without_effect_is_stopped_by_zero_link(self):
        attempt = self._interrupt_before_apply()
        real = os.unlink
        state = {'armed': True}
        def ineffective(name, *a, **k):
            if state['armed'] and name not in (fresh.FRESH_ATTEMPT,):
                state['armed'] = False
                return None
            return real(name, *a, **k)
        with patch.object(os, 'unlink', side_effect=ineffective):
            with self.assertRaisesRegex(ValueError, 'workspace changed during removal'):
                self.service().remove()
        self.assertTrue(self.fence.exists())

    def test_W6_in_place_change_after_recheck_keeps_that_file(self):
        attempt = self._interrupt_before_apply()
        real = inv.remove_item
        changed = []
        def wrapped(home, workspace_name, entries, relative, volume, recheck):
            row = entries[relative]
            def recheck_then_change():
                recheck()
                if not changed and row['type'] == 'file':
                    target = self.workspace/relative
                    data = target.read_bytes()
                    altered = bytes([data[0] ^ 1]) + data[1:] if data else data
                    with open(target, 'r+b') as handle:
                        handle.write(altered)
                    changed.append((target, altered))
            return real(home, workspace_name, entries, relative, volume, recheck_then_change)
        with patch.object(inv, 'remove_item', side_effect=wrapped):
            with self.assertRaises(ValueError):
                self.service().remove()
        self.assertEqual(len(changed), 1)
        self.assertEqual(changed[0][0].read_bytes(), changed[0][1])
        self.assertTrue(self.fence.exists())

    def test_W7_last_poll_holds_the_installation_lock(self):
        reader, writer = os.pipe(); self.addCleanup(os.close, reader); self.addCleanup(os.close, writer)
        real_poll = installer_fresh_cancel.InstallCancellation.poll
        seen = []
        def poll(control, *, last=False):
            if last:
                try:
                    with native_installation.installation_lock(self.fixture.home, os.getuid()):
                        seen.append('free')
                except native_installation.InstallationError:
                    seen.append('held')
            return real_poll(control, last=last)
        with patch.object(installer_fresh_cancel.InstallCancellation, 'poll', poll):
            self.service().install(self.token, cancel_fd=reader)
        self.assertEqual(seen, ['held'])


    def test_W8_cancel_cleanup_requires_the_selected_attempt(self):
        attempt = json.loads(self._interrupt_with_only_fence())
        service = self.service()
        login = service._login()
        other = dict(attempt, attemptNonce='0'*32)
        with fresh.single_finder_writer(self.support), native_installation.installation_lock(self.fixture.home, os.getuid()):
            with self.assertRaisesRegex(ValueError, 'selected for cancellation changed'):
                service._remove_locked(login, continuing_install=other)
        self.assertTrue(self.fence.exists())
        self.authority.approve_fresh.assert_not_called()

    # Gate 2026-12-07-205-installer-remove (rev 2) §4.3, §6 x1-x13.
    def tree(self, *excluded):
        """Home and Applications by inode, mode and bytes, without the named relative paths and their contents."""
        rows = {}
        for top in (self.fixture.home, self.fixture.apps):
            for path in (top, *sorted(top.rglob('*'))):
                relative = str(path.relative_to(self.fixture.root))
                if any(relative == name or relative.startswith(name+'/') for name in excluded):
                    continue
                info = path.lstat()
                rows[relative] = (info.st_ino, info.st_mode,
                                  path.read_bytes() if path.is_file() and not path.is_symlink() else None)
        return rows

    def removed(self):
        """What a completed X2 removal may take: the workspace, the fence, its scratch and the declared files."""
        import login_binding
        support = 'home/'+native_installation.SUPPORT
        return ('home/'+self.workspace.name, support+'/'+fresh.FRESH_ATTEMPT, support+'/'+fresh.FRESH_INVENTORY_PARTIAL,
                support+'/'+login_binding.RECORD, support+'/'+login_binding.PARTIAL,
                support+'/installer-starting/'+self.fixture.incoming[1]+'.json')

    def new_offer(self):
        if not self.offer.exists():
            fresh.place_record(self.offer, {'version':1, 'token':self.token, 'created':int(fresh.time.time())})

    def started(self, build):
        """Install stops while Setup runs; ``build`` writes the Setup output that existed at the stop."""
        def stop(package, home, manifest):
            build(package[0]/'releases'/manifest['releaseID'])
            raise InterruptedError('fixture stop during Setup')
        with patch.object(fresh, 'run_setup', side_effect=stop):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.assertEqual(json.loads(self.fence.read_bytes())['setupState'], 'started')
        self.authority.reset_mock()

    def prepare(self, runtime):
        return Path(fresh.qualification.prepare(runtime, account=self.account))

    def create(self, runtime):
        layout['product_create'](self.prepare(runtime))

    def complete(self, runtime):
        self.create(runtime)
        fresh.qualification.finish(runtime, account=self.account)

    def assert_started_folder_kept(self, tag):
        """206 fix 8, lead decision on review finding 1: a stopped Setup records no folder identity, so Remove refuses and
        keeps the folder, even one Setup made. Once the person moves it away, Remove of the attempt completes."""
        before = self.tree()
        for action in (self.service().inspect_remove, self.service().remove):
            with self.assertRaisesRegex(ValueError, 'cannot prove it made it'):
                action()
        self.assertEqual(self.tree(), before)
        self.authority.approve_fresh.assert_not_called()
        moved = self.fixture.root/('moved-'+tag)
        os.rename(self.workspace, moved)
        kept = {str(p.relative_to(moved)): (p.lstat().st_ino, p.read_bytes() if p.is_file() and not p.is_symlink() else None)
                for p in moved.rglob('*')}
        before = self.tree(*self.removed())
        self.service().remove()
        self.assert_x2_removed(before)
        self.assertEqual({str(p.relative_to(moved)): (p.lstat().st_ino, p.read_bytes() if p.is_file() and not p.is_symlink() else None)
                          for p in moved.rglob('*')}, kept)

    def assert_x2_removed(self, before):
        self.assertFalse(os.path.lexists(self.workspace))
        self.assertFalse(self.fence.exists())
        self.assertEqual(self.tree(*self.removed()), before)
        self.assertEqual([c.args[0] for c in self.authority.approve_fresh.call_args_list], ['remove'])

    def test_read_only_prepublication_inspect_creates_no_lock_file(self):
        self._interrupt_before_apply()
        (self.support/'installation.lock').unlink()
        before = self.tree()
        with patch.object(fresh.installer_apply, '_selection_anchor', side_effect=AssertionError('selection')):
            with fresh.single_finder_writer(self.support) as guard:
                scope = self.service().inspect_remove(finder_guard=guard)
        self.assertRegex(scope, '^[0-9a-f]{64}$')
        self.assertFalse((self.support/'installation.lock').exists())
        self.assertEqual(self.tree(), before)
        self.authority.approve_fresh.assert_not_called()

    def test_fenced_prepublication_remove_deletes_only_installer_created_items(self):
        for name, interrupt in (('not-started', self._interrupt_with_only_fence), ('inventory-recorded', self._interrupt_before_apply)):
            with self.subTest(name):
                self.new_offer()
                interrupt()
                (self.fixture.home/'unrelated').write_bytes(b'owner file')
                offers = self.support/'finder-fresh-offers'
                before = self.tree(*self.removed())
                self.service().remove()
                self.assert_x2_removed(before)
                self.assertTrue((self.support/'installation.lock').is_file())
                self.assertTrue(offers.is_dir())
                (self.fixture.home/'unrelated').unlink()

    def test_changed_or_added_workspace_content_refuses_with_nothing_removed(self):
        self._interrupt_before_apply()
        original = self.settings.read_bytes()
        for name, change, undo in (
                ('changed', lambda: self.settings.write_bytes(original.replace(b'"layoutVersion": 2', b'"layoutVersion": 3')), lambda: self.settings.write_bytes(original)),
                ('added', lambda: (self.data/'library'/'added').write_bytes(b'x'), lambda: (self.data/'library'/'added').unlink())):
            with self.subTest(name):
                change()
                before = self.tree()
                with self.assertRaises(ValueError):
                    self.service().remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                undo()

    def test_runtime_staging_counts_as_publication_started(self):
        self._interrupt_before_apply()
        partial = self.support/'runtimes'/'mlx'/('.partial-'+'0'*32)
        partial.mkdir(parents=True, mode=0o700)
        before = self.tree()
        with self.assertRaisesRegex(ValueError, 'publication'):
            self.service().remove()
        self.assertEqual(self.tree(), before)
        self.authority.approve_fresh.assert_not_called()

    def test_publication_lock_files_count_as_publication_started(self):
        self._interrupt_before_apply()
        locks = (self.config/'identity-maintenance.lock', self.workspace/'.zeroos-promotion.lock')
        for name, files in (('both empty', {locks[0]: b'', locks[1]: b''}), ('one present', {locks[1]: b''}),
                            ('one with content', {locks[0]: b'pid 1'})):
            with self.subTest(name):
                for path, raw in files.items():
                    path.write_bytes(raw)
                before = self.tree()
                with self.assertRaisesRegex(ValueError, 'publication'):
                    self.service().remove()
                with self.assertRaisesRegex(ValueError, 'publication'):
                    self.service().inspect_remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                for path in files:
                    path.unlink()

    def test_publication_started_refuses_remove(self):
        self._interrupt_before_apply()
        for residue in (self.fixture.apps/'.zeroos-stage-x', self.support/'installer-history',
                        self.support/'.zeroos-removing-runtimes'):
            with self.subTest(residue.name):
                residue.mkdir(mode=0o700)
                before = self.tree()
                with self.assertRaisesRegex(ValueError, 'publication'):
                    self.service().remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                residue.rmdir()

    def interrupted_removal(self, call, nth):
        """Stop the first removal right after its nth successful call of os.unlink or os.rmdir."""
        real = getattr(os, call)
        count = []
        def stop(*args, **kwargs):
            real(*args, **kwargs)
            count.append(1)
            if len(count) == nth:
                raise InterruptedError('fixture power cut')
        with patch.object(os, call, side_effect=stop), self.assertRaises(InterruptedError):
            self.service().remove()
        self.assertTrue(self.fence.exists())

    def assert_resumes(self, interrupt, cases):
        for call, nth in cases:
            with self.subTest(call=call, nth=nth):
                self.new_offer()
                interrupt()
                before = self.tree(*self.removed())
                self.interrupted_removal(call, nth)
                with fresh.single_finder_writer(self.support) as guard:
                    self.assertRegex(self.service().inspect_remove(finder_guard=guard), '^[0-9a-f]{64}$')
                # Content added after the interruption still refuses, with nothing removed.
                if self.data.is_dir():
                    extra = self.data/'added-after'
                elif self.workspace.is_dir():
                    extra = self.workspace/'added-after'
                else:
                    extra = None
                if extra is not None:
                    extra.write_bytes(b'x')
                    snapshot = self.tree()
                    with self.assertRaises(ValueError):
                        self.service().remove()
                    self.assertEqual(self.tree(), snapshot)
                    extra.unlink()
                self.authority.reset_mock()
                self.service().remove()
                self.assert_x2_removed(before)
                self.authority.reset_mock()

    def test_interrupted_prepublication_remove_resumes(self):
        # Replaces test_interrupted_recorded_setup_cleanup_remains_fenced (gate §4.3 "Resumable").
        self.assert_resumes(self._interrupt_before_apply, (('unlink', 1), ('rmdir', 1), ('unlink', 6), ('rmdir', 9)))

    def test_remove_during_setup_never_removes_a_folder_setup_may_have_made(self):
        import uuid as uuids
        def probe(runtime):
            self.prepare(runtime)
            (self.data/'.zeroos-write-test-4242-1765100000000').write_bytes(b'zeroOS write')
        def meta_prefix(runtime):
            self.create(runtime)
            raw = (self.data/'.zeroos-root.json').read_bytes()
            (self.data/'.zeroos-root.json').write_bytes(raw[:31])
        def store_temp(runtime):
            self.create(runtime)
            store = self.data/'identity'/'store.json'
            temp = store.with_name('store.json.tmp-'+str(uuids.uuid4()))
            temp.write_bytes(store.read_bytes()[:200])
            store.unlink()
        def fresh_meta(runtime):
            self.complete(runtime)
            (self.config/'config.json').unlink()
            meta = (self.data/'.zeroos-root.json').read_bytes()
            (self.data/('.zeroos-root.json.fresh-'+'ab'*8)).write_bytes(meta[:20])
        def config_prefix(runtime):
            self.complete(runtime)
            self.settings.write_bytes(self.settings.read_bytes()[:25])
        for name, build in (('nothing', lambda runtime: None), ('prepare', self.prepare), ('probe', probe),
                            ('create', self.create), ('meta prefix', meta_prefix), ('store temp', store_temp),
                            ('fresh meta', fresh_meta), ('config prefix', config_prefix), ('complete', self.complete)):
            with self.subTest(name):
                self.new_offer()
                self.started(build)
                if not os.path.lexists(self.workspace):
                    before = self.tree(*self.removed())
                    self.service().remove()
                    self.assert_x2_removed(before)
                else:
                    self.assert_started_folder_kept(name)

    def create_remote(self, runtime):
        # 205 S8-a D1: the same create step on a Personal access release (store born with the empty remote section).
        import subprocess
        data = self.prepare(runtime)
        script = layout['CREATE'].replace("initializeIdentityStore(path.join(root,'identity'));",
                                          "initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});")
        self.assertNotEqual(script, layout['CREATE'])
        subprocess.run(['node', '--import', 'tsx', '--input-type=module', '--eval', script, str(data)], cwd=layout['REPO'],
                       check=True, timeout=120, env={**os.environ, 'HOME': str(Path(data).parents[2])})
        self.assertEqual(json.loads((data/'identity'/'store.json').read_bytes())['schemaVersion'], 3)

    def test_remove_during_setup_keeps_the_store_born_with_the_empty_remote_section(self):
        import uuid as uuids
        def store_temp(runtime):
            self.create_remote(runtime)
            store = self.data/'identity'/'store.json'
            store.with_name('store.json.tmp-'+str(uuids.uuid4())).write_bytes(store.read_bytes()[:300])
            store.unlink()
        for name, build in (('create remote', self.create_remote), ('remote store temp', store_temp)):
            with self.subTest(name):
                self.new_offer()
                self.started(build)
                self.assert_started_folder_kept(name)

    def test_remote_section_with_content_during_setup_refuses_with_nothing_removed(self):
        self.started(self.create_remote)
        pristine = self.fixture.root/'pristine-workspace'
        shutil.copytree(self.workspace, pristine, symlinks=True)
        store = self.data/'identity'/'store.json'
        def edit(change):
            value = json.loads(store.read_bytes())
            change(value)
            store.write_bytes((json.dumps(value, indent=2)+'\n').encode())
        cases = {
            'invitation': lambda v: v['remote']['invitations'].append({'id': 'x'}),
            'credential': lambda v: v['remote']['credentials'].append({'id': 'x'}),
            'blocked': lambda v: v['remote'].update(blocked=True),
            'schema 2 with remote': lambda v: v.update(schemaVersion=2),
        }
        for name, change in cases.items():
            with self.subTest(name):
                edit(change)
                before = self.tree()
                with self.assertRaises(ValueError):
                    self.service().remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                shutil.rmtree(self.workspace)
                shutil.copytree(pristine, self.workspace, symlinks=True)
        # 206 fix 8 (lead decision on review finding 1): the pristine Setup output is kept too.
        self.authority.reset_mock()
        self.assert_started_folder_kept('pristine')

    def personal_access_package(self):
        # 205 seed gate F1 (2026-12-07-205-restore-schema3-seed.md §2): the same package carrying the Personal package
        # marker, with its runtime inventory proof, manifest digest and offer renewed as setUp makes them.
        # The marker is bound as identity_selection requires (personal_preview.select_access; personal-access.test.py).
        import personal_preview as pp
        f = self.fixture
        runtime = f.incoming[0]/'releases'/self.manifest['releaseID']
        assets = runtime/'personal-dist'
        assets.mkdir()
        for name in pp.ASSETS:
            (assets/name).write_text('synthetic '+name)
        source = {'server/index.ts': 'a'*64}
        (runtime/'product-source-inventory.json').write_text(json.dumps(source))
        (runtime/'personal-access.json').write_text(json.dumps({
            'schema': 1, 'address': '127.0.0.1', 'productCommit': 'b'*40, 'productTree': 'c'*40,
            'productInventorySha256': pp.inventory_digest(source), 'assets': {n: pp.sha(assets/n) for n in pp.ASSETS}}))
        backend = json.loads((runtime/'backend-release.json').read_bytes())
        backend['personalAccessSha256'] = pp.sha(runtime/'personal-access.json')
        (runtime/'backend-release.json').write_text(json.dumps(backend))
        from desktop_release import write_release_inventory
        proof = f.incoming[0]/'release-inventory.json'
        write_release_inventory(runtime, proof)
        self.manifest['runtimeInventorySha256'] = hashlib.sha256(proof.read_bytes()).hexdigest()
        self.raw = fresh.canonical(self.manifest)
        f.incoming = (f.incoming[0], hashlib.sha256(self.raw).hexdigest(), *f.incoming[2:])
        self.offer = fresh.offer_path(f.home, f.incoming)
        fresh.place_record(self.offer, {'version':1, 'token':self.token, 'created':int(fresh.time.time())})
        return runtime

    def complete_remote(self, runtime):
        self.create_remote(runtime)
        fresh.qualification.finish(runtime, account=self.account)

    def test_personal_access_fresh_install_accepts_the_schema3_seed(self):
        # F1: Setup births the schema-3 store with the empty remote section; the selection anchor then runs the
        # first-use seed check (installer_apply._selection_anchor -> portable_restore.stopped_environment).
        self.personal_access_package()
        def setup(package, home, manifest):
            runtime = package[0]/'releases'/manifest['releaseID']
            self.complete_remote(runtime)
            fresh.installer_apply._selection_anchor(runtime, update=False)
        with patch.object(fresh, 'run_setup', side_effect=setup):
            receipt = self.service().install(self.token)
        self.assertEqual(tx.report(receipt)['state'], 'committed')
        self.assertFalse(self.fence.exists())
        store = json.loads((self.data/'identity'/'store.json').read_bytes())
        self.assertEqual(store['schemaVersion'], 3)
        self.assertTrue(fresh.qualification.fresh_remote(store['remote']))

    def test_personal_access_fresh_anchor_refuses_any_other_seed(self):
        # F1: on the same personal-access package the anchor still refuses a remote section with content, a store
        # beyond the seed, and the schema-3 seed once the marker is gone.
        runtime = self.personal_access_package()
        marker = runtime/'personal-access.json'
        def check(runtime):
            self.complete_remote(runtime)
            fresh.installer_apply._selection_anchor(runtime, update=False)
            store = self.data/'identity'/'store.json'
            pristine = store.read_bytes()
            def edit(change):
                value = json.loads(pristine)
                change(value)
                store.write_bytes((json.dumps(value, indent=2)+'\n').encode())
            cases = {
                'invitation': lambda v: v['remote']['invitations'].append({'id': 'x'}),
                'credential': lambda v: v['remote']['credentials'].append({'id': 'x'}),
                'blocked': lambda v: v['remote'].update(blocked=True),
                'remote revision 2': lambda v: v['remote'].update(revision=2),
                'remote version true': lambda v: v['remote'].update(version=True),
                'management': lambda v: v.update(management={}),
                'schema 2 with remote': lambda v: v.update(schemaVersion=2),
                'second activity': lambda v: v['activity'].append(dict(v['activity'][0])),
            }
            for name, change in cases.items():
                with self.subTest(name):
                    edit(change)
                    with self.assertRaisesRegex(ValueError, 'exact fresh Identity seed'):
                        fresh.installer_apply._selection_anchor(runtime, update=False)
            store.write_bytes(pristine)
            # The same schema-3 seed under a release without the Personal package (marker and its binding gone).
            backend = runtime/'backend-release.json'
            bound, marked = backend.read_bytes(), marker.read_bytes()
            backend.write_text(json.dumps({k: v for k, v in json.loads(bound).items() if k != 'personalAccessSha256'}))
            marker.unlink()
            with self.subTest('no marker'), self.assertRaisesRegex(ValueError, 'exact fresh Identity seed'):
                fresh.installer_apply._selection_anchor(runtime, update=False)
            backend.write_bytes(bound)
            marker.write_bytes(marked)
            fresh.installer_apply._selection_anchor(runtime, update=False)
        self.started(check)

    def test_remove_refuses_when_the_payload_changed_after_approval(self):
        # Gate §4.5 step 3 (X2): under both locks the payload is re-verified before anything is removed.
        # 206 fix 8: a started attempt whose Setup made nothing (any folder is kept and refuses earlier).
        self.started(lambda runtime: None)
        before = self.tree()
        def approve(action, scope):
            self.reverify.return_value = False
            return True
        self.authority.approve_fresh.side_effect = approve
        with self.assertRaises(ValueError):
            self.service().remove()
        self.assertEqual(self.tree(), before)
        self.assertEqual(len(self.authority.approve_fresh.call_args_list), 1)

    def test_foreign_content_during_setup_refuses_with_nothing_removed(self):
        import shutil
        self.started(self.complete)
        pristine = self.fixture.root/'pristine-workspace'
        shutil.copytree(self.workspace, pristine, symlinks=True)
        store = self.data/'identity'/'store.json'
        def edit_store(change):
            value = json.loads(store.read_bytes())
            change(value)
            store.write_bytes((json.dumps(value, indent=2)+'\n').encode())
        def edit_json(path, change):
            value = json.loads(path.read_bytes())
            change(value)
            path.write_bytes(json.dumps(value).encode())
        def dangling():
            shutil.rmtree(self.workspace)
            self.workspace.symlink_to(self.fixture.root/'absent')
        def diverging():
            raw = self.settings.read_bytes()[:25]
            self.settings.write_bytes(raw[:-1]+b'X')
        cases = {
            'file in conversations': lambda: (self.data/'conversations'/'chat.json').write_bytes(b'{}'),
            'extra top-level entry': lambda: (self.workspace/'notes').write_bytes(b'x'),
            'symlink': lambda: (self.data/'link').symlink_to(self.data/'library'),
            'nlink 2': lambda: os.link(self.data/'content-layout.json', self.fixture.root/'second-link'),
            'two accounts': lambda: edit_store(lambda v: v['accounts'].append(dict(v['accounts'][0], id='other'))),
            'two activity entries': lambda: edit_store(lambda v: v['activity'].append(dict(v['activity'][0]))),
            'credential': lambda: edit_store(lambda v: v['accounts'][0].update(credential={'kind': 'password'})),
            'externalRoot': lambda: edit_json(self.settings, lambda v: v.update(externalRoot='/Volumes/x')),
            'privateConnection': lambda: edit_json(self.settings, lambda v: v.update(privateConnection={})),
            'partitions': lambda: (self.data/'content-layout.json').write_bytes(
                (self.data/'content-layout.json').read_bytes().replace(b'"partitions":[]', b'"partitions":[1]')),
            'temp outside grammar': lambda: (self.data/'identity'/'store.json.tmp-1').write_bytes(b'{'),
            'over 64 KiB': lambda: (self.data/'.zeroos-write-test-1-2').write_bytes(b'z'*(65*1024)),
            'dangling link at the workspace': dangling,
            'diverging prefix': diverging,
        }
        for name, change in cases.items():
            with self.subTest(name):
                change()
                before = self.tree()
                with self.assertRaises(ValueError):
                    self.service().remove()
                with self.assertRaises(ValueError):
                    self.service().inspect_remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                if os.path.lexists(self.fixture.root/'second-link'):
                    (self.fixture.root/'second-link').unlink()
                if self.workspace.is_symlink():
                    self.workspace.unlink()
                else:
                    shutil.rmtree(self.workspace)
                shutil.copytree(pristine, self.workspace, symlinks=True)
        # 206 fix 8 (lead decision on review finding 1): the pristine Setup output is kept too.
        self.authority.reset_mock()
        self.assert_started_folder_kept('pristine')

    def test_interrupted_setup_remove_resumes(self):
        # 206 fix 8: in this state Remove takes only the attempt's own files (its folder is never removed).
        self.assert_resumes(lambda: self.started(lambda runtime: None), (('unlink', 1), ('unlink', 2)))

    def test_fence_scratch_states(self):
        raw = self._interrupt_with_only_fence()
        scratch = self.support/fresh.FRESH_INVENTORY_PARTIAL
        started = fresh.canonical(dict(json.loads(raw), setupState='started'))
        for name, data in (('diverging', started[:40]+b'X'), ('longer', started+b' ')):
            with self.subTest(name):
                scratch.write_bytes(data); scratch.chmod(0o600)
                before = self.tree()
                with self.assertRaises(ValueError):
                    self.service().remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
        scratch.write_bytes(started[:60]); scratch.chmod(0o600)
        order = []
        real = os.unlink
        def unlink(name, *args, **kwargs):
            order.append(name)
            return real(name, *args, **kwargs)
        with patch.object(os, 'unlink', side_effect=unlink):
            self.service().remove()
        self.assertEqual(order[-2:], [fresh.FRESH_INVENTORY_PARTIAL, fresh.FRESH_ATTEMPT])
        self.assertFalse(scratch.exists())
        self.assertFalse(self.fence.exists())
        # A started fence with any scratch is refused.
        self.new_offer()
        self.started(lambda runtime: None)
        scratch.write_bytes(b''); scratch.chmod(0o600)
        before = self.tree()
        with self.assertRaises(ValueError):
            self.service().remove()
        self.assertEqual(self.tree(), before)
        self.authority.approve_fresh.assert_not_called()

    def test_check_is_read_only_for_started(self):
        # 206 fix 8: with Setup output present the read-only inspection refuses; with none it returns a scope.
        for name, build in (('complete', self.complete), ('nothing', lambda runtime: None)):
            with self.subTest(name):
                self.new_offer()
                self.started(build)
                (self.support/'installation.lock').unlink()
                before = self.tree()
                with (patch.object(fresh.installer_apply, '_selection_anchor', side_effect=AssertionError('selection')),
                      patch.object(fresh.installer_apply, 'observe_fresh_apply_anchor', side_effect=AssertionError('anchor')),
                      patch.object(fresh.installer, 'installation_lock', side_effect=AssertionError('lock'))):
                    with fresh.single_finder_writer(self.support) as guard:
                        if name == 'complete':
                            with self.assertRaisesRegex(ValueError, 'cannot prove it made it'):
                                self.service().inspect_remove(finder_guard=guard)
                        else:
                            self.assertRegex(self.service().inspect_remove(finder_guard=guard), '^[0-9a-f]{64}$')
                self.assertFalse((self.support/'installation.lock').exists())
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                if name == 'complete':
                    os.rename(self.workspace, self.fixture.root/'moved-check')
                    self.service().remove()
                    self.authority.reset_mock()

    def test_unknown_support_entry_refuses_prepublication_remove(self):
        self._interrupt_before_apply()
        for name in ('self-fix', 'finder-update-offers', 'releases'):
            with self.subTest(name):
                (self.support/name).mkdir(mode=0o700)
                before = self.tree()
                with self.assertRaises(ValueError):
                    self.service().remove()
                self.assertEqual(self.tree(), before)
                self.authority.approve_fresh.assert_not_called()
                (self.support/name).rmdir()

    def _refuse_one_final_name_check(self, target):
        import login_binding
        import sys
        have_files = target == 'file'
        if have_files:
            self._all_pre_setup_artifacts()
        else:
            self._interrupt_with_only_fence()
        before = self.fence.read_bytes()
        original = login_binding._same_entry
        def observed(directory, name, info):
            caller = sys._getframe(1)
            if have_files and caller.f_code.co_name == '_unlink_pre_setup_file':
                return False
            if not have_files and name == fresh.FRESH_ATTEMPT and caller.f_code.co_name == '_remove_locked':
                held = 'fence' in caller.f_locals
                if held == (target == 'held fence'):
                    return False
            return original(directory, name, info)
        with patch.object(login_binding, '_same_entry', new=observed):
            with self.assertRaisesRegex(ValueError, 'changed before removal'):
                self.service().remove()
        self.assertEqual(self.fence.read_bytes(), before)

    def test_file_name_must_still_match_at_selected_unlink(self):
        self._refuse_one_final_name_check('file')

    def test_fence_name_recheck_before_open_must_succeed(self):
        self._refuse_one_final_name_check('fence before open')

    def test_opened_fence_still_has_the_selected_name(self):
        self._refuse_one_final_name_check('held fence')

    def test_remove_before_setup_needs_its_own_approval(self):
        raw = self._interrupt_with_only_fence()
        self.authority.approve_fresh.return_value = False
        with self.assertRaisesRegex(ValueError, 'approved'):
            self.service().remove()
        self.assertEqual(self.fence.read_bytes(), raw)
        self.authority.approve_fresh.return_value = True
        self.service().remove()
        self.assertFalse(self.fence.exists())
        self.assertEqual([x.args[0] for x in self.authority.approve_fresh.call_args_list], ['remove', 'remove'])
        self.authority.receipt_key.assert_not_called()

    def test_remove_rechecks_fence_identity_at_approval(self):
        raw = self._interrupt_with_only_fence()
        def replace_at_approval(*args):
            self.replace_fence_with_identical_bytes()
            return True
        self.authority.approve_fresh.side_effect = replace_at_approval
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.service().remove()
        self.assertEqual(self.fence.read_bytes(), raw)

    def test_remove_keeps_later_offer_and_its_fence(self):
        raw = self._interrupt_with_only_fence()
        fresh.place_record(self.offer, {'version':1, 'token':'3'*64, 'created':int(fresh.time.time())})
        before = self.offer.read_bytes()
        with self.assertRaises(ValueError):
            self.service().remove()
        self.assertEqual((self.fence.read_bytes(), self.offer.read_bytes()), (raw, before))
        self.authority.approve_fresh.assert_not_called()

    def test_remove_after_record_writes_preserves_kept_dir_and_allows_fresh_install(self):
        import login_binding

        raw = self._interrupt_with_only_fence()
        attempt = json.loads(raw)
        expected = login_binding.expected_record(self.account, self.manifest['releaseProfile']['identity']['workspace'])
        with fresh.installer.installation_lock(self.fixture.home, os.getuid()):
            fresh.write_unified_records(self.support, attempt, expected, self.raw)
        kept = self.support/'installer-starting'
        inode = kept.stat().st_ino
        self.service().remove()
        self.assertEqual(list(kept.iterdir()), [])
        self.assertFalse((self.support/login_binding.RECORD).exists())
        self.assertFalse(self.fence.exists())
        import installer_chooser_destination as destination
        chooser = runpy.run_path(str(Path(__file__).with_name('installer-public-chooser.test.py')))
        with (patch.object(destination, '_APPLICATIONS', self.fixture.apps),
              patch.object(destination.qualification, 'actual_account', return_value=self.account),
              patch('installer_plan._port_blocker', return_value=None)):
            self.assertIs(destination.check_destination(chooser['EMPTY']), chooser['CheckResult'].CHECK_INSTALL)
        fresh.place_record(self.offer, {'version':1, 'token':self.token, 'created':int(fresh.time.time())})
        self.service().install(self.token)
        self.assertEqual(kept.stat().st_ino, inode)
        self.assertTrue(self.seal.exists())

    def test_remove_valid_partial_files_and_empty_reusable_directory(self):
        import login_binding

        self._interrupt_with_only_fence()
        expected = login_binding.expected_record(self.account, self.manifest['releaseProfile']['identity']['workspace'])
        login = self.support/login_binding.PARTIAL
        login.write_bytes(fresh.canonical(expected)[:7]); login.chmod(0o600)
        kept = self.support/'installer-starting'; kept.mkdir(mode=0o700)
        temp = kept/('.'+self.fixture.incoming[1]+'.json.partial')
        temp.write_bytes(self.raw[:5]); temp.chmod(0o600)
        self.service().remove()
        self.assertFalse(self.fence.exists()); self.assertFalse(login.exists())
        self.assertEqual(list(kept.iterdir()), [])

    def test_invalid_last_declaration_prevents_every_unlink_and_prompt(self):
        import login_binding

        raw = self._interrupt_with_only_fence()
        expected = login_binding.expected_record(self.account, self.manifest['releaseProfile']['identity']['workspace'])
        login = self.support/login_binding.RECORD
        value = fresh.canonical(expected); login.write_bytes(value); login.chmod(0o600)
        kept = self.support/'installer-starting'; kept.mkdir(mode=0o700)
        temp = kept/('.'+self.fixture.incoming[1]+'.json.partial')
        temp.write_bytes(b'wrong'); temp.chmod(0o600)
        with self.assertRaises((ValueError, OSError)):
            self.service().remove()
        self.assertEqual((self.fence.read_bytes(), login.read_bytes(), temp.read_bytes()), (raw, value, b'wrong'))
        self.authority.approve_fresh.assert_not_called()

    def test_admit_empty_directory_only_with_its_own_custody_and_no_entries(self):
        kept = self.support/'installer-starting'; kept.mkdir(mode=0o700)
        def admit():
            with fresh.installer.installation_lock(self.fixture.home, os.getuid()):
                fresh.admit_unified_setup(self.fixture.home, self.fixture.apps, self.manifest)
        admit()
        kept.chmod(0o750)
        with self.assertRaises((ValueError, OSError)):
            admit()
        kept.chmod(0o700); (kept/'other').touch()
        with self.assertRaises((ValueError, OSError)):
            admit()
        (kept/'other').unlink(); kept.rename(kept.with_name('original-kept'))
        kept.symlink_to(kept.with_name('original-kept'), target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            admit()

    def test_replaced_empty_kept_directory_between_admission_and_use_refuses(self):
        kept = self.support/'installer-starting'; kept.mkdir(mode=0o700)
        original = fresh.write_unified_records
        def swap(*args, **kwargs):
            kept.rename(kept.with_name('original-kept')); kept.mkdir(mode=0o700)
            return original(*args, **kwargs)
        with patch.object(fresh, 'write_unified_records', side_effect=swap), self.assertRaises((ValueError, OSError)):
            self.service().install(self.token)
        self.assertTrue(self.fence.is_file()); self.assertEqual(list(kept.iterdir()), [])
        self.assertFalse(self.workspace.exists())

    def test_unrelated_seal_mismatch_has_generic_refusal(self):
        with patch.object(fresh, 'clear_unified_attempt', side_effect=InterruptedError), self.assertRaises(InterruptedError):
            self.service().install(self.token)
        with patch.object(enrollment, 'verified_enrollment', return_value='1'*64):
            with self.assertRaisesRegex(ValueError, 'record could not be verified'):
                self.service().finish()
        self.assertTrue(self.fence.exists()); self.assertTrue(self.seal.exists())

    def _all_pre_setup_artifacts(self):
        import login_binding

        self._interrupt_with_only_fence()
        expected = login_binding.expected_record(self.account, self.manifest['releaseProfile']['identity']['workspace'])
        raw = fresh.canonical(expected)
        kept = self.support/'installer-starting'; kept.mkdir(mode=0o700)
        final = kept/(self.fixture.incoming[1]+'.json')
        paths = {self.support/login_binding.PARTIAL:raw[:5], self.support/login_binding.RECORD:raw,
                 final.with_name('.'+final.name+'.partial'):self.raw[:5], final:self.raw}
        for path, data in paths.items():
            path.write_bytes(data); path.chmod(0o600)
        return paths

    def test_interruption_after_each_predeclared_unlink_resumes_and_syncs_both_folders(self):
        paths = self._all_pre_setup_artifacts()
        keep = self.support/'installer-starting'
        fence = self.fence.read_bytes()
        real_unlink = os.unlink
        def on_first(name, *, dir_fd):
            real_unlink(name, dir_fd=dir_fd)
            raise InterruptedError
        for removed, path in enumerate(paths):
            with patch.object(os, 'unlink', side_effect=on_first), self.assertRaises(InterruptedError):
                self.service().remove()
            self.assertEqual(self.fence.read_bytes(), fence)
            self.assertFalse(path.exists())
            for other in list(paths)[removed+1:]: self.assertEqual(other.read_bytes(),paths[other])
        synced = set()
        sync = os.fsync
        def sync_fd(fd):
            synced.add(os.fstat(fd).st_ino)
            sync(fd)
        def clear(name, *, dir_fd):
            self.assertEqual(name, fresh.FRESH_ATTEMPT)
            self.assertTrue({keep.stat().st_ino,self.support.stat().st_ino} <= synced)
            real_unlink(name, dir_fd=dir_fd)
        with patch.object(os, 'fsync', side_effect=sync_fd), patch.object(os,'unlink',side_effect=clear):
            self.service().remove()
        self.assertFalse(self.fence.exists()); self.assertTrue(keep.is_dir())

    def test_replaced_same_bytes_next_declaration_is_kept_with_fence(self):
        paths = self._all_pre_setup_artifacts()
        first, next_file, *later = paths
        inode = next_file.stat().st_ino
        real_unlink = os.unlink
        def swap(name, *, dir_fd):
            real_unlink(name, dir_fd=dir_fd)
            if name == first.name:
                replaced = self.support/'replacement-fixture'
                replaced.write_bytes(paths[next_file]); replaced.chmod(0o600)
                replaced.replace(next_file)
        with patch.object(os, 'unlink', side_effect=swap), self.assertRaises(ValueError):
            self.service().remove()
        self.assertFalse(first.exists()); self.assertNotEqual(next_file.stat().st_ino, inode)
        for path in [next_file, *later]: self.assertEqual(path.read_bytes(), paths[path])
        self.assertTrue(self.fence.exists())

    def test_changed_parent_custody_and_extra_kept_file_refuse_before_removal(self):
        paths = self._all_pre_setup_artifacts()
        kept = self.support/'installer-starting'
        original = kept.with_name('kept-original')
        def swap(*args):
            kept.rename(original); shutil.copytree(original, kept); return True
        self.authority.approve_fresh.side_effect = swap
        with self.assertRaises((ValueError,OSError)):
            self.service().remove()
        self.assertTrue(self.fence.exists())
        for path in paths: self.assertEqual(path.read_bytes(),paths[path])
        extra = kept/'unknown'; extra.write_bytes(b'preserve')
        self.authority.reset_mock(); self.authority.approve_fresh.side_effect = None
        with self.assertRaises((ValueError,OSError)):
            self.service().remove()
        self.authority.approve_fresh.assert_not_called(); self.assertEqual(extra.read_bytes(),b'preserve')

    def test_wrong_mode_hard_link_and_symlink_are_held_before_any_unlink(self):
        paths = self._all_pre_setup_artifacts()
        final = list(paths)[-1]; raw = paths[final]; other = self.support/'fixture-kept-copy'
        for kind in ('mode','hard-link','symlink'):
            if kind == 'mode': final.chmod(0o644)
            if kind == 'hard-link': os.link(final, other)
            if kind == 'symlink': final.rename(other); final.symlink_to(other)
            with self.subTest(kind=kind), self.assertRaises((ValueError,OSError)):
                self.service().remove()
            self.assertTrue(self.fence.exists()); self.authority.approve_fresh.assert_not_called()
            for path,data in paths.items(): self.assertEqual(path.read_bytes(), data)
            if kind == 'mode': final.chmod(0o600)
            if kind == 'hard-link': other.unlink()
            if kind == 'symlink': final.unlink(); other.rename(final)

    def _interrupt_before_apply(self):
        with patch.object(fresh.installer_apply, 'apply_fresh_anchored', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.authority.reset_mock()
        return fresh.read_unified_attempt(self.support)

    def test_remove_inspection_matches_the_canonical_inventory_and_keeps_the_fence(self):
        attempt = self._interrupt_before_apply()
        before = self.fence.read_bytes()
        inspected = self.service().inspect_prepublication_cleanup()
        self.assertEqual(inspected['attempt'], attempt)
        self.assertEqual(inspected['fenceIdentity'], self.volume.identity_at(self.fence))
        self.assertEqual(before, self.fence.read_bytes())
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()

    def test_remove_inspection_holds_changed_missing_and_extra_setup_entries(self):
        self._interrupt_before_apply()
        before = self.fence.read_bytes()
        original = self.settings.read_bytes()
        self.settings.write_bytes(original+b' ')
        with self.assertRaisesRegex(ValueError, 'workspace'):
            self.service().inspect_prepublication_cleanup()
        self.settings.write_bytes(original)
        extra = self.workspace/'unlisted-by-setup'
        extra.write_text('fixture')
        with self.assertRaisesRegex(ValueError, 'workspace'):
            self.service().inspect_prepublication_cleanup()
        self.assertEqual(extra.read_text(), 'fixture')
        extra.unlink()
        self.settings.unlink()
        with self.assertRaisesRegex(ValueError, 'workspace'):
            self.service().inspect_prepublication_cleanup()
        self.assertEqual(before, self.fence.read_bytes())
        self.assertFalse(self.settings.exists())

    def test_remove_inspection_holds_staging_and_an_empty_apply_history(self):
        self._interrupt_before_apply()
        for parent in (self.fixture.apps, self.support):
            residue = parent/'.zeroos-stage-fixture'
            residue.mkdir()
            with self.assertRaisesRegex(ValueError, 'publication'):
                self.service().inspect_prepublication_cleanup()
            self.assertTrue(residue.is_dir())
            residue.rmdir()
        history = self.support/'installer-history'
        history.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError, 'publication'):
            self.service().inspect_prepublication_cleanup()
        self.assertEqual(list(history.iterdir()), [])
        self.assertTrue(self.fence.is_file())

    def test_remove_inspection_rejects_an_occupied_slot_without_history(self):
        self._interrupt_before_apply()
        slot = self.fixture.new_slots['controller']
        slot.symlink_to(self.workspace/'absent')
        with self.assertRaisesRegex(ValueError, 'publication'):
            self.service().inspect_prepublication_cleanup()
        self.assertTrue(slot.is_symlink())

    def test_remove_inspection_before_setup_requires_absence_of_workspace(self):
        with patch.object(fresh, 'write_unified_records', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        before = self.fence.read_bytes()
        self.assertEqual(self.service().inspect_prepublication_cleanup()['attempt']['setupState'], 'not-started')
        self.workspace.mkdir()
        with self.assertRaisesRegex(ValueError, 'workspace'):
            self.service().inspect_prepublication_cleanup()
        self.assertEqual(before, self.fence.read_bytes())
        self.assertTrue(self.workspace.is_dir())

    def test_finish_receipt_replacement_at_prompt_refuses_before_key(self):
        path = self.publish_without_seal()
        before = path.read_bytes()

        def approve(*_):
            original = path.stat().st_ino
            copy = path.with_suffix('.fixture')
            copy.write_bytes(before)
            copy.chmod(0o600)
            copy.replace(path)
            self.assertNotEqual(path.stat().st_ino, original)
            return True

        self.authority.approve_fresh.side_effect = approve
        with self.assertRaises(ValueError):
            self.service().finish()
        self.assertEqual(path.read_bytes(), before)
        self.authority.receipt_key.assert_not_called()
        self.assertTrue(self.fence.exists())

    def test_finish_wrong_volume_or_kept_manifest_refuses_before_prompt(self):
        path = self.publish_without_seal()
        before = path.read_bytes()
        original_uuid = self.volume.uuid
        self.volume.uuid += 1
        with self.assertRaises(ValueError):
            self.service().finish()
        self.volume.uuid = original_uuid
        kept = self.support/'installer-starting'/(self.fixture.incoming[1]+'.json')
        kept.write_bytes(self.raw+b' ')
        with self.assertRaises(ValueError):
            self.service().finish()
        self.assertEqual(path.read_bytes(), before)
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()
        self.assertTrue(self.fence.exists())

    def test_finish_preserves_torn_seal_and_does_not_create_key(self):
        with patch.object(fresh, 'clear_unified_attempt', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.seal.write_bytes(b'{"body":')
        self.authority.reset_mock()
        with self.assertRaises(ValueError):
            self.service().finish()
        self.assertEqual(self.seal.read_bytes(), b'{"body":')
        self.assertTrue(self.fence.exists())
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=False)])

    def test_finish_leaves_running_launcher_and_fence_in_place(self):
        self.publish_without_seal()
        lock = self.fixture.new_slots['runtime']/'.zeroos-runtime'/'launcher.lock'
        lock.parent.mkdir()
        with lock.open('w') as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(PromotionError, 'still holds its lock'):
                self.service().finish()
        self.assertTrue(self.fence.exists())
        self.authority.receipt_key.assert_not_called()

    def test_finish_wrong_or_pending_attempt_never_gets_a_prompt_or_key(self):
        path = self.publish_without_seal()
        before = path.read_bytes()
        row = tx._record(path)
        key = self.fixture.incoming
        for outcome in ('wrong-pin', 'pending', 'extra-file'):
            with self.subTest(outcome=outcome):
                if outcome == 'wrong-pin':
                    self.fixture.incoming = (key[0], key[1], '0'*64+':'+'0'*40)
                if outcome == 'pending':
                    tx._write(path, dict(row,state='checking-startup'))
                extra = path.with_suffix('.unexpected')
                if outcome == 'extra-file':
                    extra.write_text('fixture')
                with self.assertRaises(ValueError):
                    self.service().finish()
                self.authority.approve_fresh.assert_not_called()
                self.authority.receipt_key.assert_not_called()
                self.fixture.incoming = key
                path.write_bytes(before)
                extra.unlink(missing_ok=True)
        self.assertTrue(self.fence.exists())

    def test_finish_fence_changes_at_key_boundary_cannot_write_seal(self):
        self.publish_without_seal()

        def key(*, create):
            row = json.loads(self.fence.read_bytes())
            row['attemptNonce'] = '8'*32
            self.fence.write_bytes(fresh.canonical(row))
            return b'k'*32

        self.authority.receipt_key.side_effect = key
        with self.assertRaises(ValueError):
            self.service().finish()
        self.assertFalse(self.seal.exists())
        self.assertTrue(self.fence.exists())

    def test_finish_receipt_identity_rechecked_at_the_final_seal_write(self):
        path = self.publish_without_seal()
        verify = enrollment._require_fresh_selection
        before = path.read_bytes()

        def last_layout_read(driver, runtime):
            verify(driver, runtime)
            if self.authority.receipt_key.called:
                copy = path.with_suffix('.fixture')
                copy.write_bytes(before)
                copy.chmod(0o600)
                copy.replace(path)

        with patch.object(enrollment, '_require_fresh_selection', side_effect=last_layout_read):
            with self.assertRaises(ValueError):
                self.service().finish()
        self.assertEqual(path.read_bytes(), before)
        self.assertTrue(self.fence.is_file())
        self.assertFalse(self.seal.exists())

    # L153: a finished Fresh Install or recovery Finish leaves the engine floor the Update admission requires.
    def floor_files(self):
        import installer_fresh_engine_floor as floor
        return self.support/floor.FLOOR, self.support/floor.WITNESSES

    def assert_update_admission_accepts(self, engine):
        """Run the public Update admission's own store reader and first-settlement rule on the result."""
        import installer_floor_admission as admission
        from installer_maintenance_engine import digest
        from types import SimpleNamespace
        floor, witnesses = self.floor_files()
        root = self.support/'installer-cutover'
        key = b'k'*32
        self.assertFalse(self.fence.exists())
        body, _ = enrollment.read_enrollment(root, key, self.volume)
        reference = digest(fresh.canonical(body))
        receipt = hashlib.sha256(self.fixture.receipt().read_bytes()).hexdigest()
        history = SimpleNamespace(attempts=[], committed=[], tip=body['installed'])
        support_fd = os.open(self.support, os.O_DIRECTORY | os.O_RDONLY)
        witness_fd = os.open(witnesses, os.O_DIRECTORY | os.O_RDONLY)
        try:
            store = admission._observe_store(SimpleNamespace(root=root), self.volume, key, reference, FLOOR_TEAM,
                                             self.volume.identity_at(root)[0], support_fd, witness_fd)
            admission._settled(store.witnesses, store.floor, store.floor_pin, history, body['installed'], receipt)
            admission._verified_scratch(store, history)
        finally:
            os.close(support_fd)
            os.close(witness_fd)
        self.assertEqual(store.floor['floor'], engine)
        self.assertEqual(store.floor['enrollment'], reference)
        self.assertEqual(store.floor['root'], self.volume.identity_at(root))
        (pin, witness), = store.witnesses.values()
        self.assertEqual(store.floor['settledBy'], pin)
        self.assertEqual(witness['issuer']['engine'], engine)
        self.assertEqual(witness['target'], self.fixture.incoming[1])
        return store

    def assert_update_admission_refuses(self):
        """An interrupted completion keeps the fence and has no settled floor: Update cannot be admitted."""
        import installer_floor_admission as admission
        from installer_maintenance_engine import CutoverRefusal
        from types import SimpleNamespace
        floor, witnesses = self.floor_files()
        self.assertTrue(self.fence.is_file())
        self.assertFalse(os.path.lexists(floor))
        support_fd = os.open(self.support, os.O_DIRECTORY | os.O_RDONLY)
        try:
            with self.assertRaises(CutoverRefusal):
                admission._observe_store(SimpleNamespace(root=self.support/'installer-cutover'), self.volume,
                                         b'k'*32, '0'*64, FLOOR_TEAM, self.volume.uuid, support_fd, support_fd)
        finally:
            os.close(support_fd)

    def test_install_leaves_the_engine_floor_before_clearing_the_fence(self):
        floor, witnesses = self.floor_files()
        clear = fresh.clear_unified_attempt
        order = []

        def clear_after_floor(*args, **kwargs):
            order.append(('clear', floor.is_file(), self.seal.is_file()))
            return clear(*args, **kwargs)

        with patch.object(fresh, 'clear_unified_attempt', side_effect=clear_after_floor):
            receipt = self.service().install(self.token)
        self.assertEqual(tx.report(receipt)['state'], 'committed')
        self.assertEqual(order, [('clear', True, True)])
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=True)])
        self.assert_update_admission_accepts(3)

    def test_finish_after_publication_without_seal_leaves_the_engine_floor(self):
        self.publish_without_seal()
        floor, witnesses = self.floor_files()
        self.assertFalse(os.path.lexists(witnesses))
        self.service().finish()
        self.assert_update_admission_accepts(3)

    def test_interruption_between_witness_and_seal_recovers_through_finish(self):
        floor, witnesses = self.floor_files()
        with patch.object(enrollment, 'place_record', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.assertFalse(self.seal.exists())
        witness, = witnesses.iterdir()
        raw = witness.read_bytes()
        self.assert_update_admission_refuses()

        # A lower engine cannot finish a completion witnessed by a newer one; nothing changes.
        self.authority.reset_mock()
        self.issuer = {**self.issuer, 'engine':2}
        with self.assertRaises((ValueError, OSError)):
            self.service().finish()
        self.assertFalse(self.seal.exists())
        self.assertEqual(witness.read_bytes(), raw)
        self.assert_update_admission_refuses()

        self.authority.reset_mock()
        self.issuer = {**self.issuer, 'engine':4,
                       'executableSHA256':hashlib.sha256(b'newer fixture issuer').hexdigest()}
        self.service().finish()
        self.assertEqual(witness.read_bytes(), raw)
        store = self.assert_update_admission_accepts(3)
        self.assertEqual(store.floor['writer']['engine'], 4)

    def test_recreated_folder_between_witness_and_seal_holds_with_the_replaced_folder_message(self):
        # R-CH N1: the witness is bound to the exact enrollment body. A folder recreated after the
        # witness and before the seal stays a permanent hold, with the existing plain message.
        floor, witnesses = self.floor_files()
        with patch.object(enrollment, 'place_record', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        witness, = witnesses.iterdir()
        raw, fence = witness.read_bytes(), self.fence.read_bytes()
        original = self.data.with_name(self.data.name+'-original')
        self.data.rename(original)
        shutil.copytree(original, self.data)
        for _ in range(2):
            self.authority.reset_mock()
            with self.assertRaises(ValueError) as refusal:
                self.service().finish()
            self.assertEqual(str(refusal.exception), enrollment.FRESH_REPLACED_FOLDER)
            self.assertFalse(self.seal.exists())
            self.assertFalse(os.path.lexists(floor))
            self.assertEqual(self.fence.read_bytes(), fence)
            self.assertEqual([p.name for p in witnesses.iterdir()], [witness.name])
            self.assertEqual(witness.read_bytes(), raw)
            self.assert_update_admission_refuses()

    def assert_fence_replaced_inside_floor_writer_refuses(self, stage):
        # R-CH N4 (mutation MG): the proof re-checks the fence and full snapshot at every writer step,
        # not only the held flag. A replaced fence stops the witness or the floor before publication.
        import installer_fresh_engine_floor as floor_store
        real = floor_store._publish
        floor, witnesses = self.floor_files()

        def replace_fence_then_publish(parent, directory, name, prefix, raw, check):
            if (name == floor_store.FLOOR) == (stage == 'floor'):
                copy = self.fence.with_name('fence-copy')
                shutil.copy2(self.fence, copy)
                os.replace(copy, self.fence)
            return real(parent, directory, name, prefix, raw, check)

        with patch.object(floor_store, '_publish', side_effect=replace_fence_then_publish):
            with self.assertRaises((ValueError, OSError)):
                self.service().install(self.token)
        self.assertTrue(self.fence.is_file())
        self.assertFalse(os.path.lexists(floor))
        return witnesses

    def test_fence_replaced_before_the_witness_is_published_refuses(self):
        witnesses = self.assert_fence_replaced_inside_floor_writer_refuses('witness')
        self.assertFalse(self.seal.exists())
        self.assertEqual(sorted(witnesses.glob('*.json')), [])

    def test_fence_replaced_before_the_floor_is_published_refuses(self):
        witnesses = self.assert_fence_replaced_inside_floor_writer_refuses('floor')
        self.assertTrue(self.seal.is_file())
        self.assertEqual(len(sorted(witnesses.glob('*.json'))), 1)

    def test_floor_changed_after_settlement_is_caught_by_the_reread(self):
        # R-CH N4 (mutation M5): the floor is read back again before the fence clears.
        import installer_fresh_engine_floor as floor_store
        floor, witnesses = self.floor_files()
        real = floor_store.FreshFloor.settle
        settled = []

        def settle_then_change(store):
            engine = real(store)
            settled.append(engine)
            if len(settled) == 1:
                value = json.loads(floor.read_bytes())
                value['mac'] = '0'*64
                floor.write_bytes(fresh.canonical(value))
            return engine

        with patch.object(floor_store.FreshFloor, 'settle', autospec=True, side_effect=settle_then_change):
            with self.assertRaises((ValueError, OSError)):
                self.service().install(self.token)
        self.assertEqual(settled, [3])
        self.assertTrue(self.seal.is_file())
        self.assertTrue(self.fence.is_file())

    def test_unreadable_witness_keeps_the_generic_evidence_refusal(self):
        # Only a well-formed witness naming another enrollment selects the replaced-folder message.
        from installer_engine_floor import FloorEvidenceError
        floor, witnesses = self.floor_files()
        with patch.object(enrollment, 'place_record', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        witness, = witnesses.iterdir()
        value = json.loads(witness.read_bytes())
        value['mac'] = '0'*64
        witness.write_bytes(fresh.canonical(value))
        self.authority.reset_mock()
        with self.assertRaises(FloorEvidenceError) as refusal:
            self.service().finish()
        self.assertNotEqual(str(refusal.exception), enrollment.FRESH_REPLACED_FOLDER)
        self.assertFalse(self.seal.exists())
        self.assert_update_admission_refuses()

    def test_interruption_between_seal_and_floor_recovers_through_finish(self):
        import installer_fresh_engine_floor as floor_store
        floor, witnesses = self.floor_files()
        with patch.object(floor_store.FreshFloor, 'settle', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.assertTrue(self.seal.is_file())
        witness, = witnesses.iterdir()
        seal = (self.seal.stat().st_ino, self.seal.read_bytes())
        self.assert_update_admission_refuses()
        self.authority.reset_mock()
        self.service().finish()
        self.assertEqual((self.seal.stat().st_ino, self.seal.read_bytes()), seal)
        self.assertEqual(self.authority.receipt_key.call_args_list, [call(create=False)])
        self.assert_update_admission_accepts(3)

    def test_issuer_change_during_completion_keeps_the_fence(self):
        floor, witnesses = self.floor_files()
        observed = []

        def changing_issuer():
            observed.append(True)
            return {**self.issuer, 'engine':3 if len(observed) == 1 else 4}

        self.running_issuer.side_effect = changing_issuer
        with self.assertRaises((ValueError, OSError)):
            self.service().install(self.token)
        self.assertFalse(self.seal.exists())
        self.assertEqual(sorted(witnesses.glob('*.json')) if witnesses.exists() else [], [])
        self.assert_update_admission_refuses()

    def test_install_preserves_preexisting_history_before_setup_or_key(self):
        history = self.support/'installer-history'
        history.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.service().install(self.token)
        self.authority.receipt_key.assert_not_called()
        self.assertTrue(history.is_dir())
        self.assertTrue(self.offer.exists())
        self.assertFalse(self.fence.exists())
        self.assertFalse(self.workspace.exists())


    # Public Finish (204 slice 9): the public Check offers Finish only when the read-only probe passes.
    def home_tree(self):
        root = self.fixture.root
        rows = {}
        for path in (root, *sorted(root.rglob('*'))):
            info = path.lstat()
            body = path.read_bytes() if path.is_file() and not path.is_symlink() else None
            rows[str(path.relative_to(root))] = (info.st_ino, info.st_mode, info.st_mtime_ns, body)
        return rows

    def test_inspect_finish_reads_the_finish_snapshot_without_writes_or_approval(self):
        self.publish_without_seal()
        self.reverify.reset_mock()
        before = self.home_tree()
        service = self.service()
        snapshot = service.inspect_finish()
        self.assertEqual(self.home_tree(), before)
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()
        self.reverify.assert_not_called()
        # It is exactly the scope the existing Finish approves and seals.
        attempt = fresh.read_unified_attempt(self.support)
        self.assertEqual(snapshot, service._snapshot(attempt, service._login()))
        self.assertTrue(self.fence.exists())
        self.assertFalse(self.seal.exists())
        self.service().finish()
        self.assertFalse(self.fence.exists())

    def test_inspect_finish_refuses_unfinished_setup(self):
        with patch.object(fresh, 'run_setup', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service().install(self.token)
        self.assertTrue(self.fence.is_file())
        self.authority.reset_mock()
        before = self.home_tree()
        with self.assertRaises(ValueError):
            self.service().inspect_finish()
        self.assertEqual(self.home_tree(), before)
        self.authority.approve_fresh.assert_not_called()

    def test_inspect_finish_refuses_wrong_volume_package_login_or_pending_receipt(self):
        path = self.publish_without_seal()
        before = self.home_tree()
        self.volume.uuid += 1
        with self.assertRaises(ValueError):
            self.service().inspect_finish()
        self.volume.uuid -= 1
        key = self.fixture.incoming
        self.fixture.incoming = (key[0], key[1], '0'*64+':'+'0'*40)
        with self.assertRaises(ValueError):
            self.service().inspect_finish()
        self.fixture.incoming = key
        self.authority.fresh_capability.return_value = False
        with self.assertRaises(ValueError):
            self.service().inspect_finish()
        self.authority.fresh_capability.return_value = True
        self.assertEqual(self.home_tree(), before)
        tx._write(path, dict(tx._record(path), state='checking-startup'))
        with self.assertRaises(ValueError):
            self.service().inspect_finish()
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()


    # R-CJ finding 1: a declined native Finish approval stops Finish before any key, seal or fence change.
    def test_declined_finish_approval_writes_nothing_and_finish_can_follow(self):
        path = self.publish_without_seal()
        fence, receipt = self.fence.read_bytes(), path.read_bytes()
        self.authority.approve_fresh.return_value = False
        with self.assertRaisesRegex(ValueError, 'not approved'):
            self.service().finish()
        self.assertEqual(self.authority.approve_fresh.call_args.args[0], 'finish')
        self.assertEqual(self.fence.read_bytes(), fence)
        self.assertEqual(path.read_bytes(), receipt)
        self.assertFalse(self.seal.exists())
        self.authority.receipt_key.assert_not_called()
        self.authority.approve_fresh.return_value = True
        self.assertEqual(self.service().finish(), path)
        self.assertTrue(self.seal.exists())
        self.assertFalse(self.fence.exists())

    # R-CJ finding 5 (X7): a package that changed after Check never reaches the Finish prompt.
    def test_finish_refuses_a_changed_package_before_the_prompt(self):
        self.publish_without_seal()
        fence = self.fence.read_bytes()
        self.reverify.return_value = False
        with self.assertRaisesRegex(ValueError, 'changed before approval'):
            self.service().finish()
        self.authority.approve_fresh.assert_not_called()
        self.authority.receipt_key.assert_not_called()
        self.assertEqual(self.fence.read_bytes(), fence)
        self.assertFalse(self.seal.exists())

    # X21 (docs/architecture-gates/2026-12-07-205-fresh-light-snapshot.md): on the mapped (schema-3) path
    # Full content stays the default; Light is opt-in and returns the same scope.
    @contextmanager
    def mapped_unsealed(self):
        """A real mapped Install (the placement fixture) stopped in _seal before enrollment."""
        import installer_startup
        import installer_mapped_fresh_publication as mapped

        # The mapped fixture builds its own joined fixture; release this case's schema-2 one first.
        self.doCleanups()
        placement = runpy.run_path(str(Path(__file__).with_name('installer-runtime-fresh-placement.test.py')))
        case = placement['MappedFreshTests']('test_approved_mapped_install_enrolls_and_clears_the_fence')
        self.addCleanup(case.doCleanups)
        case.setUp()
        j = case.joined
        with (case.admitted() as (service, _, _),
              patch.object(installer_startup, 'check_verified_startup', return_value=None)):
            with patch.object(enrollment, 'publish_fresh_enrollment', side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    service.install(j.token)
            with fresh.single_finder_writer(j.support) as guard:
                j.reverify.reset_mock()
                yield service, j, guard, mapped.read_completion_attempt(j.support)

    def test_snapshot_defaults_to_full_content(self):
        import inspect
        import installer_mapped_fresh_publication as mapped

        self.assertIs(inspect.signature(coordinator._FreshCoordinator._snapshot).parameters['content'].default, True)
        with self.mapped_unsealed() as (service, j, guard, attempt):
            login = service._login()
            with patch.object(mapped, '_projection', wraps=mapped._projection) as full:
                service._snapshot(attempt, login, guard)
                self.assertEqual((full.call_count, j.reverify.call_count), (1, 1))
                service._snapshot(attempt, login, guard, content=False)
                self.assertEqual((full.call_count, j.reverify.call_count), (1, 1))
                service._snapshot(attempt, login, guard, content=True)
                self.assertEqual((full.call_count, j.reverify.call_count), (2, 2))

    def test_light_and_full_snapshots_return_the_same_scope(self):
        import installer_mapped_fresh_publication as mapped

        with self.mapped_unsealed() as (service, j, guard, attempt):
            login = service._login()
            self.assertEqual(service._snapshot(attempt, login, guard, content=False),
                             service._snapshot(attempt, login, guard))
            light = mapped.committed_snapshot(service, finder_guard=guard, read_only=True, content=False)
            self.assertEqual(light, mapped.committed_snapshot(service, finder_guard=guard, read_only=True))
            self.assertEqual(light['result']['state'], 'committed')

    def test_check_with_fence_keeps_full_content(self):
        import installer_mapped_fresh_publication as mapped

        with self.mapped_unsealed() as (service, j, guard, attempt):
            requested = []
            snapshot = service._snapshot

            def observed(*args, **kwargs):
                requested.append(kwargs.get('content', True))
                return snapshot(*args, **kwargs)

            with (patch.object(service, '_snapshot', observed),
                  patch.object(mapped, '_projection', wraps=mapped._projection) as full):
                checked = service.inspect_finish(finder_guard=guard)
            self.assertEqual(requested, [True])
            self.assertEqual((full.call_count, j.reverify.call_count), (1, 1))
            self.assertEqual(checked, snapshot(attempt, service._login(), guard))


if __name__ == '__main__':
    unittest.main()
