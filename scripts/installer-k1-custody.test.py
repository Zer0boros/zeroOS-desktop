"""K1 qualification custody only. These fixtures never call Security or Keychain."""
from contextlib import contextmanager
from hashlib import sha256
import errno
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import installer_fixture_scope as scope
import installer_k1_custody as k1
from installer_issuer_runtime import ISSUER_APP, issuer_entry
from installer_maintenance_engine import canonical, place_record, read_object


def k1_identity(root):
    with k1.system_data_volume() as volume:
        return volume.identity_at(root)

def digest(raw):
    return sha256(raw).hexdigest()


class FixtureCustodyTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-k1-synthetic-')
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name).resolve()
        account = patch.object(scope.pwd, 'getpwuid', return_value=SimpleNamespace(pw_dir=str(home)))
        account.start()
        self.addCleanup(account.stop)
        support = home/scope.OWNER_LAB_DIRECTORY
        support.mkdir(mode=0o700,parents=True)
        self.root = support/'zeroos-maintenance-test-0123456789abcdef'
        self.root.mkdir(mode=0o700)
        place_record(self.root/scope.OWNER_LAB_MARKER, {'schema':2})
        self.result = support/('k1-results-'+self.root.name+'.json')
        self.positive = b'fixture verified production suffix'
        self.negative = b'fixture verified changed suffix'
        self.pair = {}
        for folder, raw in (('authority',self.positive),('k1-spare',self.negative)):
            p = self.root/folder
            p.mkdir(mode=0o700)
            binary = issuer_entry(p)
            binary.parent.mkdir(parents=True)
            binary.write_bytes(raw)
            self.pair[folder] = binary
        self.calls = []
        self.cleanup_count = 0

    def verify(self, path, raw):
        self.calls.append((path, raw))
        if path.read_bytes() != raw:
            raise ValueError('bad fixture signature or profile')

    def clean(self, entry):
        self.assertEqual(entry,self.pair['authority'])
        self.assertEqual(entry.read_bytes(), self.positive)
        self.assertEqual(self.calls[-1], (entry,self.positive))
        self.cleanup_count += 1
        return {'cleanup':'done'}

    def invoke(self, action, cleanup=None):
        return k1.custody(self.root, action,
            positive_sha=digest(self.positive), negative_sha=digest(self.negative),
            verify_positive=lambda p:self.verify(p,self.positive),
            verify_negative=lambda p:self.verify(p,self.negative),
            cleanup=cleanup or self.clean)

    def test_n116_pending_is_durable_before_the_cleanup_callback(self):
        def observe_pending(entry):
            self.assertTrue(self.result.is_file(), 'cleanup callback ran before a durable pending result')
            pending = read_object(self.result)
            self.assertEqual(pending['schema'], 2)
            self.assertEqual(pending['cleanup'], 'pending')
            self.assertEqual(pending['runIdentity'][1], self.root.stat().st_ino)
            return self.clean(entry)
        self.invoke('cleanup', observe_pending)
        self.assertEqual(read_object(self.result)['cleanup'], 'done')

    def test_n116_interrupted_cleanup_refuses_earlier_phase_and_retries_once(self):
        class Interrupted(Exception):
            pass
        self.invoke('negative')
        def lose_ack(entry):
            self.clean(entry)
            raise Interrupted('synthetic acknowledgement lost')
        with self.assertRaises(Interrupted):
            self.invoke('cleanup', lose_ack)
        self.assertTrue(self.result.is_file(), 'the acknowledgement loss erased cleanup authority')
        self.assertEqual(read_object(self.result)['cleanup'], 'pending')
        with self.assertRaises(ValueError):
            self.invoke('negative')
        self.invoke('cleanup')
        done = self.result.read_bytes()
        self.assertEqual(read_object(self.result)['cleanup'], 'done')
        self.invoke('cleanup')
        self.assertEqual(self.result.read_bytes(), done)
        self.assertEqual(self.cleanup_count, 2)

    def test_n116_done_reopens_without_calling_the_cleanup_callback(self):
        self.invoke('cleanup')
        state = self.result.read_bytes()
        self.invoke('cleanup')
        self.assertEqual(self.result.read_bytes(), state)
        self.assertEqual(self.cleanup_count, 1, 'done result retried item cleanup')

    def test_n116_prefix_before_pending_can_resume_and_foreign_bytes_hold(self):
        real_rename = k1._rename_restore_exclusive
        def lose_publish(*_args):
            raise InterruptedError('synthetic interruption before pending rename')
        with patch.object(k1, '_rename_restore_exclusive', side_effect=lose_publish):
            with self.assertRaises(InterruptedError):
                self.invoke('cleanup')
        partial = self.root/'.k1-cleanup.partial'
        expected = partial.read_bytes()
        self.assertEqual(expected, canonical(self.receipt() | {'cleanup':'pending'}))
        self.assertFalse(self.result.exists())
        self.assertEqual(self.cleanup_count, 0)
        partial.write_bytes(b'foreign fixture')
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(partial.read_bytes(), b'foreign fixture')
        partial.write_bytes(expected[:19])
        # Successful replay must use the exclusive publisher after the exact-prefix unlink.
        with patch.object(k1, '_rename_restore_exclusive', wraps=real_rename) as rename:
            self.invoke('cleanup')
            rename.assert_called_once()
        self.assertFalse(partial.exists())
        self.assertEqual(self.cleanup_count, 1)

    def test_n116_unknown_link_mode_and_replaced_partial_are_preserved(self):
        partial = self.root/'.k1-cleanup.partial'
        other = self.root/'foreign'
        other.write_bytes(b'')
        other.chmod(0o600)
        partial.symlink_to(other)
        with self.assertRaises((ValueError, OSError)):
            self.invoke('cleanup')
        self.assertTrue(partial.is_symlink())
        partial.unlink()
        os.link(other, partial)
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(other.stat().st_nlink, 2)
        partial.unlink()
        partial.write_bytes(b'')
        partial.chmod(0o644)
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(partial.stat().st_mode & 0o777, 0o644)
        partial.chmod(0o600)
        unlink = os.unlink
        kept = self.root/'held-original'
        def substitute(name, *, dir_fd=None):
            self.assertEqual(name, partial.name)
            self.assertIsInstance(dir_fd, int)
            partial.rename(kept)
            partial.write_bytes(b'')
            partial.chmod(0o600)
            unlink(name, dir_fd=dir_fd)
        with patch.object(k1.os, 'unlink', side_effect=substitute):
            with self.assertRaises(ValueError):
                self.invoke('cleanup')
        self.assertTrue(kept.is_file())
        self.assertEqual(self.cleanup_count, 0)
        self.assertFalse(self.result.exists())

    def test_n118_last_window_pending_substitution_holds_on_reopen(self):
        exchange = k1._exchange_names
        previous = self.root/'held-pending'
        def substitute(source, source_name, target, target_name):
            if source_name == '.k1-cleanup.partial':
                self.result.rename(previous)
                place_record(self.result, self.receipt() | {'cleanup':'pending'})
            exchange(source, source_name, target, target_name)
        with patch.object(k1, '_exchange_names', side_effect=substitute):
            with self.assertRaisesRegex(ValueError,'cleanup result could not be verified'):
                self.invoke('cleanup')
        partial = self.root/'.k1-cleanup.partial'
        self.assertEqual(read_object(partial), read_object(previous))
        self.assertNotEqual(partial.stat().st_ino, previous.stat().st_ino)
        settlement = self.root/'.k1-cleanup-settlement.json'
        self.assertEqual(read_object(settlement),{'schema':1,'state':'refusal'})
        with self.assertRaisesRegex(ValueError,'cleanup result could not be verified'):
            self.invoke('cleanup')
        self.assertTrue(partial.is_file())

    def test_n118_exchange_and_settlement_interruptions_resume_exact_pending(self):
        class PowerLoss(BaseException):
            pass
        exchange = k1._exchange_names
        write = k1._write_settlement
        def lose_after_exchange(source, source_name, target, target_name):
            exchange(source, source_name, target, target_name)
            if source_name == '.k1-cleanup.partial':
                raise PowerLoss()
        def lose_after_settlement(*args):
            write(*args)
            raise PowerLoss()
        with patch.object(k1, '_exchange_names', side_effect=lose_after_exchange), self.assertRaises(PowerLoss):
            self.invoke('cleanup')
        partial = self.root/'.k1-cleanup.partial'
        self.assertTrue(partial.is_file())
        with patch.object(k1, '_write_settlement', side_effect=lose_after_settlement), self.assertRaises(PowerLoss):
            self.invoke('cleanup')
        self.assertTrue(partial.is_file())
        self.invoke('cleanup')
        self.assertFalse(partial.exists())
        self.assert_done()
        k1.assert_no_pending_k1(self.root)
        self.assertEqual(self.cleanup_count, 1)

    def test_n118_missing_displaced_without_completion_holds(self):
        class PowerLoss(BaseException):
            pass
        exchange = k1._exchange_names
        def lose_after_exchange(*args):
            exchange(*args)
            if args[1] == '.k1-cleanup.partial':
                raise PowerLoss()
        with patch.object(k1, '_exchange_names', side_effect=lose_after_exchange), self.assertRaises(PowerLoss):
            self.invoke('cleanup')
        (self.root/'.k1-cleanup.partial').unlink()
        with self.assertRaisesRegex(ValueError,'cleanup result could not be verified'):
            self.invoke('cleanup')
        with self.assertRaises(ValueError):
            k1.assert_no_pending_k1(self.root)
        self.assertEqual(self.cleanup_count, 1)

    def test_n118_failed_exchange_never_replaces_pending(self):
        exchange = k1._exchange_names
        def unavailable(*args):
            if args[1] == '.k1-cleanup.partial':
                raise OSError('synthetic unsupported exchange')
            return exchange(*args)
        with patch.object(k1, '_exchange_names', side_effect=unavailable):
            with self.assertRaisesRegex(ValueError,'cleanup result could not be verified'):
                self.invoke('cleanup')
        self.assertEqual(read_object(self.result)['cleanup'],'pending')
        scratch = self.root/'.k1-cleanup.partial'
        self.assertTrue(scratch.is_file())
        with self.assertRaisesRegex(ValueError,'cleanup result could not be verified'):
            self.invoke('cleanup')
        self.assertTrue(scratch.is_file())

    def test_n116_durable_identity_refuses_other_volume_or_replaced_run(self):
        place_record(self.result, self.receipt() | {'cleanup':'pending'})
        original = self.result.read_bytes()
        with k1.system_data_volume() as observed:
            class OtherVolume:
                def identity(_, fd):
                    uuid, node = observed.identity(fd)
                    return [uuid ^ 1, node]
                def identity_at(_, path):
                    uuid, node = observed.identity_at(path)
                    return [uuid ^ 1, node]

            @contextmanager
            def wrong_volume():
                yield OtherVolume()
            with patch.object(k1, 'system_data_volume', wrong_volume), self.assertRaises(ValueError):
                self.invoke('cleanup')
        old = self.root.with_name('run-preserved')
        self.root.rename(old)
        self.root.mkdir(mode=0o700)
        place_record(self.root/scope.OWNER_LAB_MARKER, {'schema':2})
        for name in ('authority','k1-spare'):
            (old/name).rename(self.root/name)
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(self.result.read_bytes(), original)
        self.assertEqual(self.cleanup_count, 0)

    def test_n116_shared_parent_diagnostics_never_consume_prior_results(self):
        orphan = self.root.parent/'.k1-result-historical'
        place_record(orphan, {'legacy':'synthetic'})
        earlier = self.root.parent/'k1-results-unrelated.json'
        place_record(earlier, {'cleanup':'pending'})
        expected = tuple((item.name, 'file', item.stat().st_size, item.stat().st_mtime_ns) for item in (orphan, earlier))
        before = tuple(item.read_bytes() for item in (orphan, earlier))
        self.assertEqual(self.invoke('cleanup')['heldParentEntries'], expected)
        self.assertEqual(tuple(item.read_bytes() for item in (orphan, earlier)), before)

    def test_n119_d2_every_kept_parent_entry_type_is_listed(self):
        parent = self.root.parent
        place_record(parent/'k1-results-unrelated.json', {'cleanup':'pending'})
        (parent/'older-run-folder').mkdir(mode=0o700)
        (parent/'pointer').symlink_to(self.root/'authority')
        os.mkfifo(parent/'channel', 0o600)
        before = {item.name: item.lstat() for item in parent.iterdir()}
        listed = self.invoke('cleanup')['heldParentEntries']
        kinds = {name: kind for name, kind, _, _ in listed}
        self.assertEqual(kinds, {'k1-results-unrelated.json':'file', 'older-run-folder':'directory',
                                 'pointer':'symlink', 'channel':'fifo'})
        for name, kind, size, mtime in listed:
            self.assertEqual((size, mtime), (before[name].st_size, before[name].st_mtime_ns))
        # The run's own result and run folder are never listed as kept evidence.
        self.assertNotIn(self.result.name, kinds)
        self.assertNotIn(self.root.name, kinds)
        self.assertTrue((parent/'pointer').is_symlink() and (parent/'older-run-folder').is_dir())

    def test_n119_d1_transient_error_on_settled_replay_keeps_completion(self):
        self.invoke('cleanup')
        settlement = self.root/'.k1-cleanup-settlement.json'
        before = (settlement.read_bytes(), settlement.stat().st_ino)
        k1.assert_no_pending_k1(self.root)
        real = k1._held_record
        def flaky(stack, directory, name, volume, **options):
            if name == '.k1-cleanup-settlement.json' and not options.get('writable'):
                raise OSError(errno.EIO, 'synthetic transient read error')
            return real(stack, directory, name, volume, **options)
        with patch.object(k1, '_held_record', flaky), self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual((settlement.read_bytes(), settlement.stat().st_ino), before)
        self.assertIn(b'"completion"', before[0])
        # The completion evidence still verifies, so generic cleanup is not held.
        k1.assert_no_pending_k1(self.root)
        self.assertEqual(self.cleanup_count, 1)

    def test_n119_d1_existing_refusal_or_torn_settlement_is_never_rewritten(self):
        settlement = self.root/'.k1-cleanup-settlement.json'
        for raw in (b'{"schema":1,"state":"refusal"}', b'{"schema":1,"sta'):
            with self.subTest(raw=raw):
                if settlement.exists():
                    settlement.unlink()
                settlement.write_bytes(raw)
                settlement.chmod(0o600)
                inode = settlement.stat().st_ino
                with self.assertRaises(ValueError):
                    self.invoke('cleanup')
                self.assertEqual((settlement.read_bytes(), settlement.stat().st_ino), (raw, inode))
                self.assertEqual(self.cleanup_count, 0)

    def test_n119_t1_refusal_replay_has_no_cleanup_effect_on_the_pending_path(self):
        exchange = k1._exchange_names
        def unavailable(*args):
            if args[1] == '.k1-cleanup.partial':
                raise OSError('synthetic exchange failure')
            return exchange(*args)
        with patch.object(k1, '_exchange_names', unavailable), self.assertRaises(ValueError):
            self.invoke('cleanup')
        partial = self.root/'.k1-cleanup.partial'
        settlement = self.root/'.k1-cleanup-settlement.json'
        observed = (partial.stat().st_ino, partial.read_bytes(), settlement.read_bytes(),
                    self.result.read_bytes(), self.cleanup_count)
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual((partial.stat().st_ino, partial.read_bytes(), settlement.read_bytes(),
                          self.result.read_bytes(), self.cleanup_count), observed)

    def test_n119_t2_same_bytes_done_substituted_after_exchange_refuses(self):
        exchange = k1._exchange_names
        def substitute(*args):
            exchange(*args)
            if args[1] == '.k1-cleanup.partial':
                raw = self.result.read_bytes()
                self.result.unlink()
                self.result.write_bytes(raw)
                self.result.chmod(0o600)
        with patch.object(k1, '_exchange_names', substitute), self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertNotIn(b'"completion"', (self.root/'.k1-cleanup-settlement.json').read_bytes())
        with self.assertRaises(ValueError):
            k1.assert_no_pending_k1(self.root)

    def test_negative_is_guarded_while_positive_remains_in_the_same_run(self):
        previous = self.pair['authority'].stat().st_ino
        self.invoke('negative')
        self.assertEqual(self.pair['authority'].read_bytes(), self.negative)
        self.assertEqual(self.pair['k1-spare'].stat().st_ino, previous)
        self.assertEqual(self.cleanup_count, 0)
        self.invoke('negative')
        self.assertEqual(self.pair['k1-spare'].stat().st_ino, previous)

    def test_cleanup_reverifies_restored_build_and_records_before_removal(self):
        self.invoke('negative')
        self.invoke('cleanup')
        self.assertEqual(self.pair['authority'].read_bytes(), self.positive)
        self.assertEqual(self.pair['k1-spare'].read_bytes(), self.negative)
        self.assert_done()
        self.assertEqual(self.cleanup_count,1)
        self.invoke('cleanup')
        self.assertEqual(self.cleanup_count,1)

    def assert_done(self):
        actual = read_object(self.result)
        proof = actual.pop('pending')
        self.assertEqual(actual, self.receipt())
        self.assertEqual(proof['sha256'], digest(canonical(actual | {'cleanup':'pending'})))
        self.assertEqual(len(proof['identity']), 2)
        return read_object(self.result)

    def receipt(self):
        return {'schema':2,'run':self.root.name,'cleanup':'done',
                'runIdentity': k1_identity(self.root),
                'productionSHA256':digest(self.positive), 'changedSuffixSHA256':digest(self.negative)}

    def _prove_interruption_after_bundle_exchange(self, action):
        if action == 'cleanup':
            self.invoke('negative')
        swap = k1._exchange
        def interrupt(*args):
            swap(*args)
            raise InterruptedError('fixture interruption')
        with patch.object(k1,'_exchange',side_effect=interrupt), self.assertRaises(InterruptedError):
            self.invoke(action)
        if action == 'negative':
            self.assertFalse(self.result.exists())
        else:
            self.assertEqual(read_object(self.result)['cleanup'],'pending')
        self.invoke('cleanup')
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)

    def test_interrupted_negative_exchange_retains_both_bundles(self):
        self._prove_interruption_after_bundle_exchange('negative')

    def test_interrupted_cleanup_exchange_retains_both_bundles(self):
        self._prove_interruption_after_bundle_exchange('cleanup')

    def test_unmatched_spare_is_preserved_and_no_cleanup_occurs(self):
        self.invoke('negative')
        self.pair['k1-spare'].write_bytes(b'unknown')
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(self.pair['authority'].read_bytes(),self.negative)
        self.assertEqual(self.pair['k1-spare'].read_bytes(),b'unknown')
        self.assertEqual(self.cleanup_count,0)

    def test_invalid_prior_result_holds_and_no_item_or_bundle_changes(self):
        place_record(self.result,self.receipt() | {'run':'different'})
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(self.cleanup_count,0)
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)

    def test_negative_cannot_be_reactivated_after_cleanup(self):
        self.invoke('cleanup')
        with self.assertRaises(ValueError):
            self.invoke('negative')
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)

    def test_failed_cleanup_acknowledgement_keeps_run_and_omits_result(self):
        self.invoke('negative')
        with self.assertRaises(ValueError):
            self.invoke('cleanup',lambda entry: {'cleanup':'pending'})
        self.assertEqual(read_object(self.result)['cleanup'],'pending')
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)
        self.invoke('cleanup')
        self.assertEqual(self.cleanup_count,1)

    def test_durable_result_survives_run_removal_and_interrupted_publication(self):
        class Interrupted(Exception):
            pass

        with patch.object(k1, '_exchange_names', side_effect=Interrupted):
            with self.assertRaises(Interrupted):
                self.invoke('cleanup')
        self.assertEqual(read_object(self.result)['cleanup'],'pending')
        self.assertTrue(self.root.is_dir())
        self.invoke('cleanup')
        self.assertEqual(self.cleanup_count, 2)
        expected = self.assert_done()
        self.root.rename(self.root.with_name('retired-synthetic-run'))
        self.assertEqual(read_object(self.result),expected)

    def test_spare_from_a_different_run_is_refused(self):
        spare=self.root/'k1-spare'
        original=spare.with_name('other-fixture')
        spare.rename(original)
        spare.symlink_to(original)
        with self.assertRaises(ValueError):
            self.invoke('negative')
        self.assertEqual(issuer_entry(original).read_bytes(),self.negative)
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)

    def test_run_outside_qualification_parent_is_refused_before_lock_or_exchange(self):
        outside = self.root.parent.parent/self.root.name
        self.root.rename(outside)
        self.root = outside
        with self.assertRaises(ValueError):
            self.invoke('negative')
        self.assertFalse((outside/'maintenance.lock').exists())
        self.assertEqual(issuer_entry(outside/'authority').read_bytes(), self.positive)
        self.assertEqual(issuer_entry(outside/'k1-spare').read_bytes(), self.negative)

    def test_missing_or_wrong_marker_refuses_before_exchange(self):
        marker = self.root/scope.OWNER_LAB_MARKER
        marker.unlink()
        with self.assertRaises(FileNotFoundError):
            self.invoke('negative')
        place_record(marker, {'schema': 1})
        with self.assertRaises(ValueError):
            self.invoke('negative')
        self.assertEqual(self.pair['authority'].read_bytes(), self.positive)
        self.assertEqual(self.pair['k1-spare'].read_bytes(), self.negative)

    def test_either_issuer_bundle_symlink_is_preserved_and_refused(self):
        for folder in self.pair:
            with self.subTest(folder=folder):
                slot = self.root/folder/ISSUER_APP
                target = self.root.parent/(folder+'-external-fixture')
                slot.rename(target)
                slot.symlink_to(target, target_is_directory=True)
                with self.assertRaises(ValueError):
                    self.invoke('negative')
                self.assertEqual(slot.readlink(), target)
                self.assertEqual(self.pair['authority'].read_bytes(), self.positive)
                self.assertEqual(self.pair['k1-spare'].read_bytes(), self.negative)
                slot.unlink()
                target.rename(slot)
        self.assertFalse(self.result.exists())

    def test_unperformed_exchange_is_detected_before_success(self):
        with patch.object(k1, '_exchange', return_value=None) as exchange, self.assertRaises(ValueError):
            self.invoke('negative')
        exchange.assert_called_once()
        self.assertEqual(self.pair['authority'].read_bytes(), self.positive)
        self.assertEqual(self.pair['k1-spare'].read_bytes(), self.negative)
        self.assertEqual(self.cleanup_count, 0)
        self.assertFalse(self.result.exists())

    def test_cleanup_that_changes_active_build_cannot_publish_its_receipt(self):
        def changed(entry):
            acknowledgement = self.clean(entry)
            entry.write_bytes(self.negative)
            return acknowledgement
        with self.assertRaises(ValueError):
            self.invoke('cleanup', changed)
        self.assertEqual(self.cleanup_count, 1)
        self.assertEqual(read_object(self.result)['cleanup'],'pending')

    def test_equal_slot_roles_refuse_before_cleanup_or_receipt(self):
        self.pair['k1-spare'].write_bytes(self.positive)
        with self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(self.cleanup_count, 0)
        self.assertFalse(self.result.exists())

    def test_slot_folder_replaced_after_open_is_refused(self):
        spare = self.root/'k1-spare'
        original = self.root/'moved-spare'
        verify = self.verify

        def replace_parent(path, raw):
            verify(path, raw)
            if path == self.pair['authority'] and not original.exists():
                spare.rename(original)
                spare.mkdir(mode=0o700)
                # The bundle itself is the original; only the folder differs from
                # the held descriptor. Keep both names comparable during the check.
                (original/ISSUER_APP).rename(spare/ISSUER_APP)
                (original/ISSUER_APP).mkdir()

        with patch.object(self, 'verify', side_effect=replace_parent), self.assertRaises(ValueError):
            self.invoke('cleanup')
        self.assertEqual(self.cleanup_count, 0)
        self.assertFalse(self.result.exists())

    def test_equivalent_signing_hashes_and_failed_verification_never_exchange(self):
        for positive, negative, verifier in ((self.positive,self.positive,lambda p:None),
                                            (self.positive,self.negative,lambda p:self.verify(p,b'wrong'))):
            with self.subTest(negative=negative), self.assertRaises(ValueError):
                k1.custody(self.root,'negative', positive_sha=digest(positive),negative_sha=digest(negative),
                           verify_positive=verifier,verify_negative=lambda p:None,cleanup=self.clean)
        self.assertEqual(self.pair['authority'].read_bytes(),self.positive)
        self.assertEqual(self.cleanup_count,0)


if __name__ == '__main__':
    unittest.main()
