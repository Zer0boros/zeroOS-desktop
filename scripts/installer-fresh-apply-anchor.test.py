"""Private Fresh publication and recovery using a disposable package and injected authority."""
from contextlib import ExitStack
import hashlib
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch, Mock

import installer_apply as apply
import installer_fresh as fresh
import installer_transaction as tx
import login_binding

fixtures = runpy.run_path(str(Path(__file__).with_name('installer-transaction.test.py')))
Fixture = fixtures['Fixture']


class FixtureVolume(fixtures['FreshPublicationVolume']):
    def mount_identity(self):
        return self.identity_at(self.root)


class AnchoredFreshApplyTest(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.fixture = f = Fixture(self.stack, previous=False)
        self.volume_uuid = 0xa2e1f3a5b24a4721b766a57e92b34449
        self.volume = FixtureVolume(self.volume_uuid, f.root)
        self.receipt_name = '2809f86a-9628-4c79-8abc-09a517c11454.json'
        f.support.chmod(0o700)
        (f.support/'releases').rmdir()
        self.workspace = f.home/'zeroos-qualification'
        self.workspace.mkdir()
        self.config = self.workspace/'config.json'
        self.config.write_text('original selected configuration')
        self.selected = apply._selection_anchor
        self.selected.side_effect = lambda *a, **k: [
            hashlib.sha256(self.config.read_bytes()).hexdigest(), self.volume.identity_at(self.config),
            self.volume.identity_at(self.workspace), 'a'*64, None,
        ]
        manifest_bytes = b'{"fixture":true}\n'
        f.incoming = (f.incoming[0], hashlib.sha256(manifest_bytes).hexdigest(), 'b'*64+':'+'c'*40)
        self.manifest = f.packages[f.incoming[0]]
        login = login_binding.expected_record(
            {'uid': f.home.stat().st_uid, 'username':'fixture', 'home':str(f.home)}, self.workspace.name)
        first = fresh.begin_unified_attempt(
            f.home, f.support, f.incoming, login, manifest_bytes, 'd'*64, 'e'*32, self.volume_uuid)
        self.started = fresh.advance_unified_attempt(f.support, first, 'started')
        self.reverify = Mock(return_value=True)
        self.approve = Mock(return_value=True)

    def pin(self):
        f = self.fixture
        anchor = apply.observe_fresh_apply_anchor(
            f.home, f.apps, f.incoming, self.manifest, self.volume, self.volume_uuid, self.receipt_name)
        rows = [{'path':'.', 'type':'directory', 'identity':self.volume.identity_at(self.workspace),
                 'size':0, 'sha256':None}]
        return fresh.advance_unified_attempt(f.support, self.started, 'inventory-recorded', rows, apply_anchor=anchor)

    def publish(self, attempt, receipt_name=None, volume=None):
        f = self.fixture
        return apply.apply_fresh_anchored(
            f.home, f.apps, f.incoming, new_receipt_name=self.receipt_name if receipt_name is None else receipt_name,
            attempt=attempt, volume=self.volume if volume is None else volume, reverify_payload=self.reverify)

    def recover(self, attempt, *, app_only=False, volume=None):
        f = self.fixture
        return apply.recover_fresh_anchored(
            f.home, f.apps, f.incoming, receipt=self.receipt_name, attempt=attempt,
            volume=self.volume if volume is None else volume,
            verify_approval=self.approve, app_only=app_only)

    def assert_preflight_refusal(self, attempt, **options):
        with patch.object(apply, '_private_history', wraps=apply._private_history) as history:
            with patch.object(apply.installer, 'stage_installation') as stage:
                with self.assertRaises((ValueError, OSError)):
                    self.publish(attempt, **options)
        history.assert_not_called()
        stage.assert_not_called()

    def test_exact_published_receipt_uses_issuer_name_and_durable_scope(self):
        f = self.fixture
        attempt = self.pin()
        self.assertEqual(attempt['applyAnchor']['parents']['history'], None)
        self.assertEqual(attempt['applyAnchor']['parents']['releases'], None)
        path = self.publish(attempt)
        self.assertEqual(path, f.support/'installer-history'/self.receipt_name)
        self.assertEqual(tx.report(path)['state'], 'committed')
        staged = apply.installer.staging_slots(f.support, f.apps, 'new', path.stem)
        moves = apply._moves(f.new_slots, staged, None, publish_zvid=False, retain_zvid=False)
        parents = tx._fresh_publication_scope(path, moves, self.volume, self.volume_uuid)
        anchor = [f.incoming[1:], None, f.home.stat().st_uid, attempt['applyAnchor']]
        self.assertEqual(tx._record(path)['binding'], tx._bound(moves, tx._fresh_anchors(anchor, parents)))
        self.reverify.assert_called_once()

    def test_publication_requires_the_same_verified_parent_map_as_preparation(self):
        f = self.fixture
        attempt = self.pin()
        observe = tx._fresh_publication_scope
        observations = 0

        def observe_changed_parent(*args):
            nonlocal observations
            parents = observe(*args)
            observations += 1
            if observations > 1:
                volume, file_id = parents[f.apps]
                parents[f.apps] = [volume, file_id + 1]
            return parents

        with (patch.object(tx, '_fresh_publication_scope', side_effect=observe_changed_parent),
              patch.object(tx, 'publish') as publish,
              self.assertRaises(apply.RecordedFailure) as error):
            self.publish(attempt)
        publish.assert_not_called()
        self.assertEqual(tx.report(error.exception.path)['state'], 'prepared')

    def test_forward_receipt_pin_comes_from_its_own_initial_write(self):
        f = self.fixture
        attempt = self.pin()
        begin = tx.begin
        replacement = []

        def observe_replaced_receipt(path, *args, **kwargs):
            begin(path, *args, **kwargs)
            original_file_id = path.stat().st_ino
            duplicate = path.with_suffix('.fixture')
            raw = path.read_bytes()
            duplicate.write_bytes(raw)
            duplicate.chmod(0o600)
            duplicate.replace(path)
            self.assertNotEqual(path.stat().st_ino, original_file_id)
            replacement.append((raw, path.stat().st_ino))

        with (patch.object(tx, 'begin', side_effect=observe_replaced_receipt),
              self.assertRaises(apply.RecordedFailure) as error):
            self.publish(attempt)

        path = error.exception.path
        self.assertEqual([(path.read_bytes(), path.stat().st_ino)], replacement)
        self.assertEqual(tx.report(path)['state'], 'prepared')
        self.assertFalse(any(f.new_slots[role].exists() for role in ('inventory','runtime','viewer','controller')))
        f.checked.assert_not_called()

    def test_approval_scope_must_survive_handoff_before_staging_or_history(self):
        self.assert_preflight_refusal(self.started)
        attempt = self.pin()
        self.assert_preflight_refusal(attempt, receipt_name='wrong.json')
        self.assert_preflight_refusal(attempt, receipt_name='2809f86a-9628-4c79-8abc-09a517c11455.json')
        self.assert_preflight_refusal(attempt, volume=FixtureVolume(self.volume_uuid+1, self.fixture.root))
        self.config.write_text('changed selection')
        self.assert_preflight_refusal(attempt)
        self.assertFalse((self.fixture.support/'installer-history').exists())

    def test_scoped_fresh_refuses_optional_app_before_a_receipt(self):
        f = self.fixture
        attempt = self.pin()
        with patch.object(apply, '_open_package', return_value=dict(self.manifest, zVid={'fixture': True})):
            with self.assertRaisesRegex(ValueError, 'cannot publish an optional app'):
                self.publish(attempt)
        self.assertFalse((f.support/'installer-history').exists())

    def test_null_parent_no_longer_absent_or_required_parent_replaced(self):
        f = self.fixture
        attempt = self.pin()
        history = f.support/'installer-history'
        for path in (history, f.support/'releases'):
            with self.subTest(path=path):
                path.mkdir(mode=0o700)
                self.assert_preflight_refusal(attempt)
                path.rmdir()
        history.symlink_to(f.root/'absent')
        self.assert_preflight_refusal(attempt)
        self.assertTrue(history.is_symlink())
        history.unlink()
        f.apps.rename(f.root/'saved-applications')
        f.apps.mkdir()
        self.assert_preflight_refusal(attempt)
        self.assertFalse(history.exists())

    def test_changed_selection_uses_only_app_only_original_fence(self):
        f = self.fixture
        attempt = self.pin()
        f.checked.side_effect = lambda *a: self.config.write_text('new selected data')
        with self.assertRaises(apply.RecordedFailure) as error:
            self.publish(attempt)
        receipt = error.exception.path
        before = receipt.read_bytes()
        self.assertEqual(tx.report(receipt)['state'], 'rollback-incomplete')
        with self.assertRaises(ValueError):
            self.recover(attempt)
        self.assertEqual(receipt.read_bytes(), before)
        self.approve.return_value = False
        with self.assertRaises(ValueError):
            self.recover(attempt, app_only=True)
        self.assertEqual(receipt.read_bytes(), before)
        self.approve.return_value = True
        self.selected.side_effect = AssertionError('App-only recovery reread the changed selection.')
        self.recover(attempt, app_only=True)
        settled = receipt.read_bytes()
        self.recover(attempt, app_only=True)
        self.assertEqual(receipt.read_bytes(), settled)
        self.assertEqual(tx.report(receipt)['state'], 'apps-restored')
        self.assertEqual(self.config.read_text(), 'new selected data')
        self.assertTrue(f.new_slots['runtime'].exists())
        self.assertTrue(f.new_slots['inventory'].exists())
        self.assertFalse(any(f.new_slots[role].exists() for role in ('viewer','controller')))

    def test_pending_recovery_after_interruption_uses_same_fence_without_new_attempt(self):
        f = self.fixture
        attempt = self.pin()
        interrupted = fixtures['Interrupted']
        with patch.object(tx, 'publish_closed', side_effect=interrupted):
            with self.assertRaises(interrupted):
                self.publish(attempt)
        path = f.support/'installer-history'/self.receipt_name
        before = path.read_bytes()
        with self.assertRaises(ValueError):
            self.recover(self.started)
        with self.assertRaises(ValueError):
            self.recover(attempt, volume=FixtureVolume(self.volume_uuid+1, f.root))
        self.assertEqual(path.read_bytes(), before)
        self.recover(attempt)
        settled = path.read_bytes()
        self.recover(attempt)
        self.assertEqual(path.read_bytes(), settled)
        self.assertEqual(tx.report(path)['state'], 'rolled-back')
        self.approve.assert_called()

    def remounted_device(self, path):
        observe = tx._identity
        original = observe(path)
        retained = self.volume.identity_at(path)

        def shifted_identity(candidate):
            identity = observe(candidate)
            return [identity[0] + 431, identity[1]] if identity is not None else None

        self.assertNotEqual(shifted_identity(path)[0], original[0])
        self.assertEqual(shifted_identity(path)[1], retained[1])
        self.assertEqual(retained[0], self.volume_uuid)
        return patch.object(tx, '_identity', side_effect=shifted_identity)

    def test_pending_entry_recovers_the_same_slots_after_device_renumbering(self):
        f = self.fixture
        attempt = self.pin()
        inventory = f.new_slots['inventory']
        rename = tx._FreshPendingPublication.rename
        interrupted = fixtures['Interrupted']

        def interrupt_after_inventory(records, source, destination, expected):
            rename(records, source, destination, expected)
            if destination == inventory:
                raise interrupted

        with patch.object(tx._FreshPendingPublication, 'rename', interrupt_after_inventory):
            with self.assertRaises(interrupted):
                self.publish(attempt)

        path = f.support/'installer-history'/self.receipt_name
        before = tx._record(path)
        self.assertEqual((before['state'], before['intent']), ('publishing', 1))
        staged = apply.installer.staging_slots(f.support, f.apps, 'new', path.stem)
        observed = self.volume.identity_at(inventory)
        with self.remounted_device(inventory):
            result = self.recover(attempt)
        after = tx._record(path)
        self.assertEqual(result['state'], 'rolled-back')
        self.assertEqual(after['identities'], before['identities'])
        self.assertEqual(after['binding'], before['binding'])
        self.assertEqual(self.volume.identity_at(staged['inventory']), observed)
        self.assertTrue(all(not f.new_slots[role].exists() for role in apply.ORDER))

    def test_app_only_entry_restores_the_original_pair_after_device_renumbering(self):
        f = self.fixture
        attempt = self.pin()
        f.checked.side_effect = lambda *a: self.config.write_text('new selected data')
        with self.assertRaises(apply.RecordedFailure) as error:
            self.publish(attempt)
        path = error.exception.path
        before = tx._record(path)
        self.assertEqual((before['state'], before['failure']), ('rollback-incomplete', 'selection-changed'))
        observed = {role:self.volume.identity_at(f.new_slots[role]) for role in apply.ORDER}
        with self.remounted_device(f.new_slots['controller']):
            result = self.recover(attempt, app_only=True)
        self.assertEqual(result['state'], 'apps-restored')
        self.assertEqual(tx._record(path)['identities'], before['identities'])
        self.assertEqual(self.config.read_text(), 'new selected data')
        staged = apply.installer.staging_slots(f.support, f.apps, 'new', path.stem)
        for role in apply.APPS_TO_RETAIN:
            self.assertEqual(self.volume.identity_at(staged[role]), observed[role])
            self.assertFalse(f.new_slots[role].exists())
        for role in ('runtime', 'inventory'):
            self.assertEqual(self.volume.identity_at(f.new_slots[role]), observed[role])

if __name__ == '__main__':
    unittest.main()
