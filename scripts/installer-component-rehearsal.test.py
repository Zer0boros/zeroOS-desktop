"""Durable replacement with fake signed bundles under one private temp directory."""
from contextlib import contextmanager
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installer_component_rehearsal as rehearsal
from rollback_kit import inventory, inventory_digest


class Interrupted(BaseException):
    pass


def identity(app):
    return [app.stat().st_dev,app.stat().st_ino]


@contextmanager
def fixture():
    with tempfile.TemporaryDirectory(prefix='zeroos-component-rehearsal-',dir='/private/tmp') as scratch:
        root=Path(scratch).resolve()
        for name in ('installed','candidate','previous'):
            (root/name).mkdir(mode=0o700)
        previous=root/'installed/oMLX.app'
        candidate=root/'candidate/oMLX.app'
        previous.mkdir()
        candidate.mkdir()
        (previous/'bundle').write_bytes(b'prior approved app')
        (candidate/'bundle').write_bytes(b'candidate approved app')
        checks=[inventory_digest(inventory(app)) for app in (previous,candidate)]
        yield rehearsal.OmlxRehearsal(root,*checks),[identity(previous),identity(candidate)]


class ComponentRehearsalTests(unittest.TestCase):
    def assert_originals(self, runner, ids):
        live, staged, previous=runner.slots
        self.assertEqual([identity(live),identity(staged)],ids)
        self.assertFalse(previous.exists())
        self.assertEqual((live/'bundle').read_bytes(),b'prior approved app')

    def test_nonrehearsal_path_never_enables_writer(self):
        with tempfile.TemporaryDirectory(dir='/private/tmp') as folder:
            path = Path(folder).resolve()
            for name in ('installed','candidate','previous'):
                (path/name).mkdir(mode=0o700)
            with self.assertRaisesRegex(ValueError,'disposable component rehearsal'):
                rehearsal.OmlxRehearsal(path,'a'*64,'b'*64)
            self.assertFalse((path/'component-test.lock').exists())

    def test_approved_candidate_only_commits_after_probe_and_retains_old_bundle(self):
        with fixture() as (operation,original):
            live, staged, prior=operation.slots
            def check(slot):
                self.assertEqual(slot,live)
                self.assertEqual((slot/'bundle').read_bytes(),b'candidate approved app')
                receipt=json.loads(operation.receipt.read_bytes())
                self.assertEqual(receipt['state'],'probing')
                return True
            self.assertEqual(operation.run(check),{'state':'committed','failure':False})
            self.assertEqual([identity(prior),identity(live)],original)
            self.assertFalse(staged.exists())
            with self.assertRaisesRegex(ValueError,'already committed'):
                operation.recover()

    def test_rejected_probe_returns_both_exact_original_inode_identities(self):
        with fixture() as (operation,original):
            with self.assertRaisesRegex(ValueError,'did not commit'):
                operation.run(lambda _live: False)
            self.assert_originals(operation,original)
            self.assertEqual(operation.recover(),{'state':'rolled-back','failure':True})
            self.assert_originals(operation,original)

    def test_interruption_before_and_after_each_rename_recovers_once(self):
        for move in (1,2):
            for after in (False,True):
                with self.subTest(move=move,after=after), fixture() as (operation,original):
                    actual=rehearsal._rename
                    calls=0
                    def crash(source,dest,expected):
                        nonlocal calls
                        calls+=1
                        if calls == move and not after:
                            raise Interrupted()
                        actual(source,dest,expected)
                        if calls == move and after:
                            raise Interrupted()
                    with patch.object(rehearsal,'_rename',side_effect=crash), self.assertRaises(Interrupted):
                        operation.run(lambda _live: True)
                    reloaded=rehearsal.OmlxRehearsal(operation.root,*operation.expected)
                    self.assertEqual(reloaded.recover(),{'state':'rolled-back','failure':True})
                    self.assert_originals(operation,original)
                    self.assertEqual(reloaded.recover(),{'state':'rolled-back','failure':True})

    def test_interruption_mid_reverse_resumes_without_repeating_retirement(self):
        with fixture() as (operation,original):
            actual=rehearsal._rename
            calls=0
            def crash(source,dest,expected):
                nonlocal calls
                calls+=1
                actual(source,dest,expected)
                if calls == 3:
                    raise Interrupted()
            with patch.object(rehearsal,'_rename',side_effect=crash), self.assertRaises(Interrupted):
                operation.run(lambda _live: False)
            self.assertEqual(operation.recover(),{'state':'rolled-back','failure':True})
            self.assert_originals(operation,original)

    def test_foreign_live_slot_preserved_after_interruption(self):
        with fixture() as (operation,original):
            actual=rehearsal._rename
            def crash(source,dest,expected):
                actual(source,dest,expected)
                raise Interrupted()
            with patch.object(rehearsal,'_rename',side_effect=crash), self.assertRaises(Interrupted):
                operation.run(lambda _live: True)
            live, staged, prior=operation.slots
            live.mkdir()
            (live/'foreign').write_bytes(b'another application')
            with self.assertRaisesRegex(ValueError,'outside the recorded'):
                operation.recover()
            self.assertEqual((live/'foreign').read_bytes(),b'another application')
            self.assertEqual([identity(prior),identity(staged)],original)

    def test_live_probe_drift_retains_prior_and_does_not_overwrite_foreign_bytes(self):
        with fixture() as (operation,original):
            live,_,prior=operation.slots
            def drift(slot):
                (slot/'bundle').write_bytes(b'changed during probe')
                return True
            with self.assertRaisesRegex(ValueError,'approved inventory'):
                operation.run(drift)
            self.assertEqual((live/'bundle').read_bytes(),b'changed during probe')
            self.assertEqual(identity(prior),original[0])
            self.assertEqual(json.loads(operation.receipt.read_bytes())['state'],'probing')

    def test_concurrent_lock_and_changed_owner_receipt_refuse_mutation(self):
        with fixture() as (operation,original):
            with operation._locked(), self.assertRaises(BlockingIOError):
                operation.run(lambda _live: True)
            self.assert_originals(operation,original)
            with self.assertRaises(ValueError):
                operation.run(lambda _live: False)
            drifted=rehearsal.OmlxRehearsal(operation.root,operation.expected[0],'a'*64)
            with self.assertRaisesRegex(ValueError,'receipt could not be verified'):
                drifted.recover()
            self.assert_originals(operation,original)


if __name__=='__main__':
    unittest.main()
