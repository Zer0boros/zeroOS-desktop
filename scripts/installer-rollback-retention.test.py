"""Read-only software-retention history tests with privately owned synthetic journals."""
import hashlib
from pathlib import Path
import tempfile
import unittest

import installer_maintenance_engine as maintenance
from installer_retained_pairs import review_retained_pairs
from installer_enrollment import seal_path
from unittest.mock import patch


def pin(name):
    return hashlib.sha256(name.encode()).hexdigest()


class RetainedPairs(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name).resolve()
        self.engine = maintenance.Cutover(self.root, None, None, receipt_key=b'fixture-only'.ljust(32, b'.'))
        self.engine.history.mkdir(mode=0o700)
        self.serial = 0

    def update(self, previous, target, *, events=maintenance.FORWARD, reason='handoff', action='update',
               release_directory=4):
        self.serial += 1
        transaction = f'{1000-self.serial:032x}'  # Opposite of update order.
        common = (pin('fact'),) * 6
        plan = maintenance.Plan(transaction, pin(previous), pin(target), *common, 0, action,
                                None if action == 'update' else pin('evidence'))
        approval, stamp = pin('approval'), pin('stamp')
        identity = maintenance.private_directory(self.root)
        row = dict(schema=1, approval=approval, stamp=stamp, plan=plan.__dict__, root=identity,
                   scope=dict(data=[1,2], config=[1,3], releases=[1,release_directory]), events=list(events), reason=reason,
                   checkpoint=pin('checkpoint') if 'checkpointed' in events else None)
        row['binding'] = maintenance.digest(maintenance.canonical([row['plan'], identity, approval, stamp]))
        row['mac'] = self.engine._journal_mac(row)
        maintenance.place_record(self.engine._path(transaction), row)
        # The lineage reader treats sidecar names only as signs of potentially incomplete work.
        # Only the signed issuer can bind their contents to an actual package and retained app slot.
        maintenance.place_record(self.engine.history/(transaction+'.scope'), {'fixture':1})
        return transaction

    def review(self, transaction, current, protected=()):
        return review_retained_pairs(self.engine, transaction, pin(current), protected)

    def test_enrolled_or_partial_namespace_never_inspects_or_returns_legacy_candidates(self):
        previous=self.update('a','b')
        current=self.update('b','c')
        self.assertEqual(self.review(current,'c').inspect_transactions,(previous,))
        namespace=self.root/'v2'
        seal=seal_path(self.root)
        for marker,kind in [(namespace,'directory'),(namespace,'dangling-link'),(seal,'file')]:
            with self.subTest(marker=marker.name,kind=kind):
                if kind=='directory':marker.mkdir()
                elif kind=='dangling-link':marker.symlink_to(self.root/'missing')
                else:marker.write_bytes(b'untrusted')
                with patch.object(self.engine,'_read',side_effect=AssertionError('legacy journal read')):
                    result=self.review(current,'c')
                    self.assertIsNotNone(result.hold)
                    self.assertIsNone(result.predecessor_transaction)
                    self.assertFalse(result.inspect_transactions)
                if kind=='directory':marker.rmdir()
                else:marker.unlink()
        real_stat=Path.lstat
        def unavailable(path):
            if path==seal:raise PermissionError('Synthetic unreadable marker')
            return real_stat(path)
        with patch.object(Path,'lstat',unavailable),patch.object(self.engine,'_read',side_effect=AssertionError('legacy journal read')):
            self.assertTrue(self.review(current,'c').hold)
        read=self.engine._read
        def concurrent(transaction):
            namespace.mkdir(exist_ok=True)
            return read(transaction)
        with patch.object(self.engine,'_read',concurrent):
            self.assertTrue(self.review(current,'c').hold)
        namespace.rmdir()
        self.engine.journal_schema=2
        with patch.object(self.engine,'_read',side_effect=AssertionError('enrolled history read')):
            self.assertTrue(self.review(current,'c').hold)

    def test_linear_history_preserves_live_predecessor_and_owner_pins(self):
        a = self.update('a','b')
        b = self.update('b','c')
        current = self.update('c','d')
        self.assertEqual(self.review(current,'d').inspect_transactions, (b,a))
        result = self.review(current,'d',{pin('b')})
        self.assertEqual(result.predecessor_transaction, current)
        self.assertEqual(result.inspect_transactions, (a,))
        self.assertIsNone(result.hold)

    def test_active_identity_and_holds_are_required(self):
        self.update('a','b')
        current = self.update('b','c')
        for receipt, target, holds in [(current,'a',()),('0'*32,'c',()),(current,'c',None)]:
            result = self.review(receipt,target,holds)
            self.assertTrue(result.hold)
            self.assertEqual(result.inspect_transactions, ())

    def test_incomplete_or_uncertain_transactions_hold_the_entire_review(self):
        current = self.update('a','b')
        self.update('b','c',events=maintenance.FORWARD[:1],reason=None)
        self.assertTrue(self.review(current,'b').hold)

    def test_failed_transaction_protects_base_and_attempted_package(self):
        self.update('a','b')
        b = self.update('b','c')
        current = self.update('c','d')
        self.update('a','elsewhere',events=('approved','aborted'),reason='interrupted')
        self.assertEqual(self.review(current,'d').inspect_transactions, (b,))

    def test_ambiguous_or_disconnected_histories_hold(self):
        current = self.update('a','b')
        for previous, target in [('a','fork'),('other','b'),('b','a'),('other','detached')]:
            extra = self.update(previous,target)
            self.assertTrue(self.review(current,'b').hold)
            for suffix in ('.scope','.json'):
                (self.engine.history/(extra+suffix)).unlink()

    def test_pending_or_unmatched_sidecar_and_foreign_entries_hold(self):
        current = self.update('a','b')
        for path in [self.engine.pending, self.engine.history/('f'*32+'.scope'),
                     self.engine.history/'manual-notes']:
            path.write_text('preserve')
            self.assertTrue(self.review(current,'b').hold)
            self.assertEqual(path.read_text(),'preserve')
            path.unlink()
        (self.engine.history/(current+'.scope')).unlink()
        self.assertTrue(self.review(current,'b').hold)

    def test_tampering_and_non_update_commits_hold(self):
        current = self.update('a','b')
        manual = self.update('b','c',action='rollback')
        self.assertTrue(self.review(current,'b').hold)
        for suffix in ('.scope','.json'):
            (self.engine.history/(manual+suffix)).unlink()
        path = self.engine._path(current)
        before = path.read_bytes()
        path.write_bytes(before.replace(b'handoff',b'recovery'))
        self.assertTrue(self.review(current,'b').hold)
        self.assertEqual(path.read_bytes(),before.replace(b'handoff',b'recovery'))

    def test_newest_or_old_commit_with_activation_hold_is_preserved(self):
        self.update('a','b',reason='activation')
        current = self.update('b','c')
        self.assertTrue(self.review(current,'c').hold)

    def test_commit_before_issuer_handoff_is_preserved(self):
        self.update('a','b')
        current = self.update('b','c',reason=None)
        self.assertEqual(self.review(current,'c').hold,'unverified-update')

    def test_replaced_release_directory_or_linked_sidecar_holds(self):
        self.update('a','b')
        current = self.update('b','c',release_directory=5)
        self.assertEqual(self.review(current,'c').hold,'selection-changed')
        scope = self.engine.history/(current+'.scope')
        scope.unlink()
        scope.symlink_to(self.root/'unopened')
        self.assertEqual(self.review(current,'c').hold,'unverified-history')


if __name__ == '__main__':
    unittest.main()
