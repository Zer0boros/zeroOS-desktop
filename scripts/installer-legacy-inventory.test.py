"""Offline, read-only qualification of the maintenance-history input to enrollment."""

from contextlib import contextmanager
import hashlib
import hmac
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import installer_maintenance_engine as journal
from installer_production_issuer import InstalledCutover
from installer_legacy_inventory import observe_terminal_history


HELPER = '1' * 64 + ':' + '2' * 40


class FixtureDriver:
    def __init__(self, base):
        self.root = base / 'cutover'
        self.data, self.config = base / 'data', base / 'config'
        self.slots = {'runtime': base / 'releases' / 'fixture'}
        self.held = True
        self.request = SimpleNamespace(previous=(None, 'c' * 64, HELPER))
        self.checkpoint = None
        for path in (self.root, self.data, self.config, self.slots['runtime'].parent):
            path.mkdir(mode=0o700)

    @contextmanager
    def require_custody(self):
        if not self.held:
            raise ValueError('Installer custody is required.')
        yield


class LegacyInventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.driver = FixtureDriver(Path(self.temp.name).resolve())
        self.key = os.urandom(32)
        self.engine = InstalledCutover(self.driver, self.key)
        self.engine.history.mkdir(mode=0o700)
        self.expected = self.engine._directory_scope()
        for pair in self.expected.values():
            pair[0] += 1
        self.root = journal.private_directory(self.driver.root)
        self.root[0] += 1
        self.tx = '1' * 32
        self.add(self.tx, 'a' * 64, 'b' * 64)
        self.add('2' * 32, 'b' * 64, 'c' * 64)
        self.add('3' * 32, 'a' * 64, 'e' * 64, ['approved', 'aborted'])

    def add(self, tx, previous, target, events=None):
        plan = journal.Plan(tx, previous, target, *[k * 64 for k in '123456'], 0)
        stamp = '7' * 64
        approval = journal.digest(journal.canonical(plan.__dict__))
        row = {'schema': 1, 'approval': approval, 'root': self.root, 'scope': self.expected,
               'plan': plan.__dict__, 'events': list(journal.FORWARD) if events is None else events,
               'reason': 'handoff' if events is None else 'interrupted', 'stamp': stamp,
               'checkpoint': '8' * 64 if events is None else None}
        row['binding'] = journal.digest(journal.canonical([row['plan'], row['root'], approval, stamp]))
        row['mac'] = self.engine._journal_mac(row)
        journal.place_record(self.engine._path(tx), row)
        body = {'schema': 1, 'transaction': tx, 'packages': [[target, HELPER], [previous, HELPER]],
                'selected': {'data': str(self.driver.data), 'config': str(self.driver.config), 'zvid': [False, None]}}
        self.scope(tx, body, new=True)

    def scope(self, tx, body, new=False):
        mac = hmac.digest(self.key, b'installed-scope\0' + journal.canonical(body), 'sha256').hex()
        path = self.engine.history / (tx + '.scope')
        (journal.place_record if new else journal.replace_record)(path, {'body': body, 'mac': mac})

    def observe(self, target='c'):
        return observe_terminal_history(self.engine, target * 64)

    def test_remounted_chain_includes_hashes_of_original_warningless_v1_bytes(self):
        before = {p.name: p.read_bytes() for p in self.engine.history.iterdir()}
        receipt = self.observe().digests
        self.assertEqual(receipt[self.tx]['journal'], hashlib.sha256(before[self.tx + '.json']).hexdigest())
        self.assertEqual(receipt[self.tx]['scope'], hashlib.sha256(before[self.tx + '.scope']).hexdigest())
        self.assertEqual(receipt[self.tx]['state'], 'committed')
        self.assertEqual(receipt['3' * 32]['state'], 'aborted')
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.engine.history.iterdir()})

    def test_live_admission_and_named_recovery_remain_strict(self):
        with self.assertRaisesRegex(journal.CutoverRefusal, 'different scope'):
            self.engine.assert_normal_start_allowed()
        with self.assertRaisesRegex(journal.CutoverRefusal, 'different scope'):
            self.engine._read(self.tx)

    def test_visible_unfinished_and_forged_records_refuse(self):
        path = self.engine._path(self.tx)
        row = journal.read_object(path)
        row['mac'] = '0' * 64
        journal.replace_record(path, row)
        with self.assertRaises(ValueError):
            self.observe()
        row['events'] = ['approved']
        row['reason'], row['checkpoint'] = None, None
        row['mac'] = self.engine._journal_mac(row)
        journal.replace_record(path, row)
        with self.assertRaises(ValueError):
            self.observe()

    def test_scope_must_authenticate_and_match_journal_and_selection(self):
        path = self.engine.history / (self.tx + '.scope')
        envelope = journal.read_object(path)
        journal.replace_record(path, {**envelope, 'mac': '0' * 64})
        with self.assertRaises(ValueError):
            self.observe()
        body = envelope['body']
        body['packages'][0][0] = 'f' * 64
        self.scope(self.tx, body)
        with self.assertRaises(ValueError):
            self.observe()
        body['packages'][0][0] = 'b' * 64
        body['selected']['data'] = str(self.driver.config)
        self.scope(self.tx, body)
        with self.assertRaises(ValueError):
            self.observe()

    def test_competing_chain_and_wrong_predecessor_refuse(self):
        with self.assertRaises(ValueError):
            self.observe('f')
        self.add('4' * 32, 'a' * 64, 'd' * 64)
        with self.assertRaises(ValueError):
            self.observe()

    def test_aborted_attempt_outside_chain_and_orphaned_scope_refuse(self):
        self.add('4' * 32, 'f' * 64, 'e' * 64, ['approved', 'aborted'])
        with self.assertRaises(ValueError):
            self.observe()
        self.engine._path('4' * 32).unlink()
        with self.assertRaises(ValueError):
            self.observe()

    def test_foreign_or_missing_file_and_pending_markers_refuse(self):
        path = self.engine.history / 'extra'
        path.write_bytes(b'unrecognized')
        with self.assertRaises(ValueError):
            self.observe()
        path.unlink()
        for path in (self.engine.pending, self.driver.data / journal.MARKER):
            journal.place_record(path, {})
            with self.assertRaises(ValueError):
                self.observe()
            path.unlink()
        (self.engine.history / (self.tx + '.scope')).unlink()
        with self.assertRaises(ValueError):
            self.observe()

    def test_replaced_inode_and_inconsistent_recorded_device_refuse(self):
        path = self.engine._path(self.tx)
        original = journal.read_object(path)
        for changed in ([self.root[0], self.root[1] + 1], [self.root[0] + 1, self.root[1]]):
            row = {**original, 'root': changed}
            row['binding'] = journal.digest(journal.canonical([row['plan'], changed, row['approval'], row['stamp']]))
            row['mac'] = self.engine._journal_mac(row)
            journal.replace_record(path, row)
            with self.assertRaises(ValueError):
                self.observe()

    def test_issuer_custody_and_unchanged_pending_state_are_required(self):
        self.driver.held = False
        with self.assertRaisesRegex(ValueError, 'custody'):
            self.observe()
        self.driver.held = True
        original = self.engine._authenticated_journal
        def intervene(tx, row):
            if not self.engine.pending.exists():
                journal.place_record(self.engine.pending, {})
            return original(tx, row)
        with patch.object(self.engine, '_authenticated_journal', side_effect=intervene):
            with self.assertRaises(ValueError):
                self.observe()

    def test_stored_helper_must_match_the_verified_predecessor_package(self):
        path = self.engine.history / (self.tx + '.scope')
        body = journal.read_object(path)['body']
        body['packages'][1][1] = '9' * 64 + ':' + '8' * 40
        self.scope(self.tx, body)
        with self.assertRaises(ValueError):
            self.observe()

    def test_known_signed_process_records_are_bound_and_covered(self):
        path = self.engine.history / (self.tx + '.api')
        body = {'group': 778, 'uid': os.getuid(), 'start': [3, 7], 'executable': '/fixture/api'}
        mac = hmac.digest(self.key, b'installed-process\0' + journal.canonical([self.tx, 'api', body]), 'sha256').hex()
        journal.place_record(path, {'body': body, 'mac': mac})
        self.assertEqual(self.observe().digests[self.tx]['api'], hashlib.sha256(path.read_bytes()).hexdigest())
        journal.replace_record(path, {'body': body, 'mac': 'f' * 64})
        with self.assertRaises(ValueError):
            self.observe()


if __name__ == '__main__':
    unittest.main()
