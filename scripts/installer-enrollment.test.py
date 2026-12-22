"""One-login enrollment binds the existing approval to the verified archive."""
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch

import installer_enrollment as enrollment
import installer_maintenance_engine as journal

# Use independently scoped storage; no account, mount, Keychain or app is accessed.
legacy = runpy.run_path(str(Path(__file__).with_name('installer-legacy-inventory.test.py')))


class Volume:
    def identity_at(self, path):
        return [987, path.stat().st_ino]


class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        self.fixture = legacy['LegacyInventoryTests']()
        self.fixture.setUp()
        self.addCleanup(self.fixture.temp.cleanup)
        self.engine = self.fixture.engine
        self.driver = self.fixture.driver
        self.driver.old_hash, self.driver.new_hash = 'c' * 64, 'd' * 64
        self.driver.prior = {}
        self.driver._assert_pair = lambda prior: self.assertIs(prior, self.driver.prior)
        self.driver.stop = lambda: None
        self.driver.old_slots = self.driver.slots
        self.driver.applications = self.driver.root.parent / 'apps'
        self.driver.applications.mkdir(mode=0o700)
        self.volume = Volume()
        self.plan = journal.Plan('4' * 32, self.driver.old_hash, self.driver.new_hash, *[s*64 for s in '123456'], 0)
        self.artifacts = {'apps': {'5'*32: '6'*64}, 'checkpoints': {}}
        self.fake = patch.dict(sys.modules, {
            'installer_legacy_evidence': type('Auxiliary', (), {
                'observe_legacy_artifacts': lambda driver, records: self.artifacts,
                'read_legacy_artifact_hashes': lambda driver: self.artifacts,
            })
        })
        self.fake.start()
        self.addCleanup(self.fake.stop)

    def approved(self):
        observed = enrollment.observe_enrollment(self.engine, self.volume)
        reference = journal.digest(journal.canonical(observed))
        proposal = enrollment.EnrollmentApproval(self.plan.__dict__, reference)
        return observed, reference, journal.digest(journal.canonical(proposal.__dict__))

    def test_one_normal_confirmation_binds_seal_and_old_records_survive(self):
        original = {p.name: p.read_bytes() for p in self.engine.history.iterdir()}
        observed, reference, approved = self.approved()
        self.assertFalse(enrollment.seal_path(self.driver.root).exists())
        result = enrollment.publish_enrollment(self.engine, self.volume, observed, self.plan, approved)
        self.assertEqual(result, reference)
        self.assertEqual(enrollment.verified_enrollment(self.engine, self.volume), reference)
        for filename, data in original.items():
            self.assertEqual((self.engine.history / filename).read_bytes(), data)
        with self.assertRaises(ValueError):
            self.engine.assert_normal_start_allowed()

    def test_changed_observation_or_unbound_approval_writes_nothing(self):
        observed, _, approved = self.approved()
        with self.assertRaises(ValueError):
            enrollment.publish_enrollment(self.engine, self.volume, observed, self.plan,
                                          journal.digest(journal.canonical(self.plan.__dict__)))
        self.artifacts['apps']['5'*32] = '7'*64
        with self.assertRaises(ValueError):
            enrollment.publish_enrollment(self.engine, self.volume, observed, self.plan, approved)
        self.assertFalse(enrollment.seal_path(self.driver.root).exists())

    def test_durable_seal_can_be_read_after_interruption_and_refuses_changed_authority(self):
        observed, reference, approved = self.approved()
        enrollment.publish_enrollment(self.engine, self.volume, observed, self.plan, approved)
        # A subsequent recovery can run with v2-owned selected inodes.
        self.driver.data.rename(self.driver.data.with_name('previous-data'))
        self.driver.data.mkdir(mode=0o700)
        self.assertEqual(enrollment.verified_enrollment(self.engine, self.volume), reference)
        with self.assertRaises(ValueError):
            enrollment.read_enrollment(self.driver.root, b'x'*32, self.volume)
        with patch.object(self.volume,'identity_at',return_value=[54321, self.driver.root.stat().st_ino]):
            with self.assertRaises(ValueError):
                enrollment.read_enrollment(self.driver.root,self.engine.receipt_key,self.volume)
        retained = self.engine._path(self.fixture.tx)
        retained.rename(self.engine.history/'unknown')
        with self.assertRaises(ValueError):
            enrollment.verified_enrollment(self.engine,self.volume)

    def test_missing_seal_with_visible_new_state_refuses(self):
        (self.driver.root/'v2').mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.approved()



class FreshEnrollmentTests(unittest.TestCase):
    def setUp(self):
        import contextlib
        import os
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import Mock

        import installer_transaction as tx
        import native_installation as installer

        folder = tempfile.TemporaryDirectory(prefix='zeroos-fresh-enrollment-')
        self.addCleanup(folder.cleanup)
        home = Path(folder.name).resolve()
        applications = home/'apps'
        applications.mkdir()
        support = home/installer.SUPPORT
        history, stage = (support/name for name in ('installer-history', 'stage'))
        for path in (history, stage, support/'releases'):
            path.mkdir(mode=0o700, parents=True)
        targets = installer.targets(applications, home, 'fresh-fixture')
        self.moves = [tx.Move(step, stage/step, targets[step.removeprefix('publish-')]) for step in tx.STEPS[2:]]
        for move in self.moves:
            if move.step == 'publish-inventory':
                move.source.write_text('inventory')
            else:
                move.source.mkdir(mode=0o700)
        self.receipt = history/'18fc050d-4645-4efa-bcf3-4f4d94cfec91.json'
        tx.begin(self.receipt, self.moves, anchors=['synthetic installation'])
        tx.publish_closed(self.receipt, self.moves, anchors=['synthetic installation'])
        tx.commit_checked(self.receipt, self.moves, anchors=['synthetic installation'])
        self.receipt_bytes = self.receipt.read_bytes()
        self.root = support/'installer-cutover'
        data, config = home/'data', home/'config'
        data.mkdir(mode=0o700)
        config.mkdir(mode=0o700)
        self.lock_held = True

        @contextlib.contextmanager
        def custody():
            if not self.lock_held:
                raise ValueError('Installation lock was not held')
            yield

        self.driver = SimpleNamespace(home=home, applications=applications, data=data, config=config, root=self.root,
                                      old_slots=targets, old_hash='e'*64, require_custody=custody)

        class FreshVolume:
            def identity_at(inner, path):
                try:
                    return [987, path.lstat().st_ino]
                except FileNotFoundError:
                    return None

        self.volume = FreshVolume()
        self.manifest = {'releaseID': 'fresh-fixture'}
        self.manifest_bytes = journal.canonical(self.manifest)
        self.driver.old_hash = journal.digest(self.manifest_bytes)
        selected = {'mode':'production-required', 'scope':'production', 'uid':os.getuid(),
                    'root':str(data), 'configurationDirectory':str(config)}
        observe_selection = patch('installer_production_issuer._ordinary_selected', return_value=selected)
        self.installed_selection = observe_selection.start()
        self.addCleanup(observe_selection.stop)
        self.check_attempt = Mock()
        self.authority = Mock()
        self.authority.receipt_key.side_effect = lambda *, create: (self.assertTrue(self.lock_held), b'k'*32)[1]
        self.verify_pair = patch('release_preflight.installed_release', return_value=(
            {'status': 'PASS', 'releaseID': self.manifest['releaseID']}, {}, targets['runtime']))
        self.installed_release = self.verify_pair.start()
        self.addCleanup(self.verify_pair.stop)

    def publish(self, *, action='install', receipt=None, volume_uuid=987, confirmation='a'*64):
        return enrollment.publish_fresh_enrollment(
            self.driver, self.volume, manifest=self.manifest, manifest_bytes=self.manifest_bytes,
            receipt=self.receipt if receipt is None else receipt,
            action=action, confirmation=confirmation, volume_uuid=volume_uuid,
            check_attempt=self.check_attempt, authority=self.authority)

    def test_committed_fresh_receipt_is_pinned_by_unchanged_readers(self):
        import hashlib
        import uuid

        reference = self.publish()
        body, _ = enrollment.read_enrollment(self.root, b'k'*32, self.volume)
        self.assertEqual(reference, journal.digest(journal.canonical(body)))
        self.assertEqual(body['installed'], self.driver.old_hash)
        archive = {'apps': {uuid.UUID(self.receipt.stem).hex: hashlib.sha256(self.receipt_bytes).hexdigest()},
                   'checkpoints': {}}
        self.assertEqual(body['archive'], enrollment._archive_digest({}, archive))
        self.assertEqual(self.receipt.read_bytes(), self.receipt_bytes)
        self.authority.receipt_key.assert_called_once_with(create=True)
        self.assertEqual(set(x.name for x in self.root.iterdir()), {'maintenance-history', 'checkpoints'})
        self.installed_release.assert_called_once_with(self.driver.home, self.driver.applications, trusted=self.manifest)

    def test_authentic_finish_reuses_the_existing_seal_and_read_only_key(self):
        reference = self.publish()
        path = enrollment.seal_path(self.root)
        prior = path.read_bytes()
        self.authority.reset_mock()
        (self.driver.data/'changed-after-first-open').touch()
        self.assertEqual(self.publish(action='finish', confirmation='b'*64), reference)
        self.assertEqual(path.read_bytes(), prior)
        self.authority.receipt_key.assert_called_once_with(create=False)

    def test_wrong_volume_or_unverified_installed_pair_creates_nothing(self):
        with self.assertRaises(ValueError):
            self.publish(volume_uuid=988)
        self.installed_release.return_value = ({'status': 'FAIL'}, {}, None)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_extra_receipt_or_replaced_slot_creates_nothing(self):
        duplicate = self.receipt.with_name('cd3400ec-0212-422b-9a4f-da6980bebd0b.json')
        duplicate.write_bytes(self.receipt_bytes)
        duplicate.chmod(0o600)
        with self.assertRaises(ValueError):
            self.publish()
        duplicate.unlink()
        inventory = self.moves[0].destination
        inventory.rename(inventory.with_suffix('.preserved'))
        inventory.write_text('inventory')
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.assertEqual(self.receipt.read_bytes(), self.receipt_bytes)
        self.authority.receipt_key.assert_not_called()

    def test_wrong_attended_action_invalid_approval_or_unheld_lock_writes_nothing(self):
        for options in ({'action': 'remove'}, {'confirmation': 'not-a-digest'}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.publish(**options)
        self.check_attempt.side_effect = ValueError('Mismatched attempt')
        with self.assertRaisesRegex(ValueError, 'Mismatched attempt'):
            self.publish()
        self.lock_held = False
        with self.assertRaisesRegex(ValueError, 'Installation lock'):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_after_install_receipt_retains_its_old_device_value(self):
        import installer_transaction as tx

        receipt = tx._record(self.receipt)
        for identity in receipt['identities']:
            identity[0] += 431
        tx._write(self.receipt, receipt)
        historical = self.receipt.read_bytes()
        reference = self.publish(action='finish')
        self.assertEqual(len(reference), 64)
        self.assertEqual(self.receipt.read_bytes(), historical)
        self.authority.receipt_key.assert_called_once_with(create=True)

    def test_bad_directory_permissions_or_pending_publication_refuses_before_key(self):
        import installer_transaction as tx

        self.root.mkdir(mode=0o700)
        history = self.root/'maintenance-history'
        history.mkdir(mode=0o755)
        history.chmod(0o755)
        with self.assertRaises(ValueError):
            self.publish()
        history.chmod(0o700)
        receipt = tx._record(self.receipt)
        receipt['state'] = 'checking-startup'
        tx._write(self.receipt, receipt)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.authority.receipt_key.assert_not_called()

    def test_archive_replacement_during_key_operation_does_not_publish_a_seal(self):
        def replace_history(*, create):
            self.assertTrue(create)
            history = self.root/'maintenance-history'
            history.rename(history.with_name('before-key-history'))
            history.mkdir(mode=0o700)
            return b'k'*32

        self.authority.receipt_key.side_effect = replace_history
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.assertTrue((self.root/'before-key-history').exists())
        self.assertEqual(self.receipt.read_bytes(), self.receipt_bytes)


    def test_derived_manifest_digest_and_signed_manifest_body_must_match(self):
        independent = self.driver.old_hash
        self.driver.old_hash = 'b'*64
        with self.assertRaises(ValueError):
            self.publish()
        self.driver.old_hash = independent
        self.manifest['extra'] = 'synthetic change'
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_folders_must_match_the_installed_runtime_selection(self):
        held = self.driver.data
        self.driver.data = held.with_name('arbitrary-owned-folder')
        self.driver.data.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_workspace_selection_changed_during_key_operation_is_refused(self):
        def return_key_after_selection_change(*, create):
            self.assertTrue(create)
            selected = self.installed_selection.return_value
            self.installed_selection.return_value = dict(selected, root=str(self.driver.data.parent))
            return b'k'*32

        self.authority.receipt_key.side_effect = return_key_after_selection_change
        with self.assertRaisesRegex(enrollment.CutoverRefusal, 'different workspace selection'):
            self.publish()
        self.authority.receipt_key.assert_called_once_with(create=True)
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.assertEqual(self.receipt.read_bytes(), self.receipt_bytes)

    def test_publication_slot_replaced_while_checking_pair_refuses_before_key(self):
        original = self.installed_release.return_value

        def verify(*_args, **_kwargs):
            published = self.moves[0].destination
            prior = published.with_name('preserved-inventory')
            published.rename(prior)
            published.write_bytes(prior.read_bytes())
            return original

        self.installed_release.side_effect = verify
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_receipt_slot_with_foreign_uid_is_refused_before_key(self):
        import os

        slot = self.moves[-1].destination
        stat_path = Path.lstat

        def foreign_uid(path):
            found = stat_path(path)
            if path != slot:
                return found
            values = list(found)
            values[4] = os.getuid() + 1
            return os.stat_result(values)

        with patch.object(Path, 'lstat', foreign_uid), self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(self.root.exists())
        self.authority.receipt_key.assert_not_called()

    def test_install_with_existing_authentic_seal_refuses_without_lookup(self):
        self.publish()
        path = enrollment.seal_path(self.root)
        prior = path.read_bytes()
        self.authority.reset_mock()
        with self.assertRaisesRegex(ValueError, 'already has a record'):
            self.publish()
        self.assertEqual(path.read_bytes(), prior)
        self.authority.receipt_key.assert_not_called()

    def test_final_attempt_recheck_refuses_without_publishing_a_seal(self):
        self.check_attempt.side_effect = [None, None, None, ValueError('Final attempt changed')]
        with self.assertRaisesRegex(ValueError, 'Final attempt changed'):
            self.publish()
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.assertEqual(self.check_attempt.call_count, 4)
        self.authority.receipt_key.assert_called_once_with(create=True)

    def test_incomplete_legacy_archive_refuses_before_key(self):
        with patch('installer_legacy_evidence.read_legacy_artifact_hashes',
                   return_value={'apps':{}, 'checkpoints':{}}), self.assertRaises(ValueError):
            self.publish()
        self.assertFalse(enrollment.seal_path(self.root).exists())
        self.authority.receipt_key.assert_not_called()

    def test_torn_or_foreign_state_is_never_replaced(self):
        self.root.mkdir(mode=0o700)
        unexpected = self.root/'v2'
        unexpected.mkdir(mode=0o700)
        with self.assertRaises(ValueError):
            self.publish(action='finish')
        self.assertTrue(unexpected.exists())
        self.authority.receipt_key.assert_not_called()
        unexpected.rmdir()
        for name in ('maintenance-history', 'checkpoints'):
            (self.root/name).mkdir(mode=0o700)
        path = enrollment.seal_path(self.root)
        path.write_text('{"partial":')
        path.chmod(0o600)
        before = path.read_bytes()
        with self.assertRaises(ValueError):
            self.publish(action='finish')
        self.assertEqual(path.read_bytes(), before)
        self.authority.receipt_key.assert_called_once_with(create=False)


if __name__ == '__main__':
    unittest.main()
