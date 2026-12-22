"""Authenticated Update history for floor admission, on disposable canonical Setup roots."""
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch
import uuid

import installer_enrolled_cutover as cutover
import installer_enrollment as enrollment
import installer_floor_history as history
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer


FIXTURE = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-delivery.test.py')))
KEY = b'k'*32


class FloorHistoryTests(unittest.TestCase):
    def setUp(self):
        self.fx = FIXTURE['EnrolledDeliveryTests']()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()
        self.setup = self.fx.setup
        self.volume = self.fx.volume

    @contextmanager
    def driver(self, prior):
        selected = issuer._ordinary_selected(self.setup.old.old_slots['runtime']
            if prior == self.setup.prior else FIXTURE['installation'].targets(self.setup.applications,
                                                      self.fx.home, prior['releaseID'])['runtime'])
        scope = {'data': selected['root'], 'config': selected['configurationDirectory'], 'zvid': [False, None]}
        request = replace(self.setup.request, receipt=str(uuid.uuid4())+'.json',
            previous=(None, issuer.digest(issuer.canonical(prior)), prior['keyHelper']['sha256']+':'+prior['keyHelper']['cdhash']))
        driver = issuer.InstalledDriver(request, self.fx.home, self.setup.applications, self.setup.incoming,
                                        prior, scope, self.fx.authority, KEY, expected_signing=FIXTURE['EXPECTED_LINE'])
        paths = issuer.installation_lock_paths(self.setup.support, driver.config, driver.data)
        with issuer.lock_descriptions(paths, create_missing=False) as held:
            driver.held = held
            yield driver

    def observe(self, prior):
        with self.driver(prior) as driver:
            seal, _ = enrollment.read_enrollment(driver.root, KEY, self.volume)
            return history.floor_history(driver, self.volume, KEY, self.setup.reference, seal)

    def commit(self, prior=None, number=125):
        # The existing publication fixture signs a synthetic journal. Supply the real
        # checkpoint binding before it signs, just as the runner does at 'checkpointed'.
        sign = cutover.EnrolledCutover._journal_mac
        def sign_prepared(engine, row):
            if 'mac' not in row:
                plan = maintenance.Plan(**row['plan'])
                checkpoint = engine.driver.checkpoint(engine.root, plan.transaction)
                checkpoint.prepare(assert_quiet=lambda: None, read_witness=lambda: plan.witness,
                                   expected_witness=plan.witness)
                row['checkpoint'] = checkpoint.binding(originals=row['scope'])
            return sign(engine, row)
        with patch.object(cutover.EnrolledCutover, '_journal_mac', sign_prepared):
            request, _, incoming, stamp = self.fx.committed_fixture(prior=prior, release_id='next-'+str(number), build=str(number))
        return uuid.UUID(request.receipt[:-5]).hex, incoming, stamp

    def test_fresh_no_namespace_or_empty_namespace_is_read_only(self):
        no_store = self.observe(self.setup.prior)
        self.assertEqual(no_store.committed, ())
        self.assertEqual(no_store.tip, self.setup.old.old_hash)
        self.assertFalse((self.setup.root/'v2').exists())
        cutover.layout(self.setup.root, create=True)
        self.assertNotEqual(no_store, self.observe(self.setup.prior))
        self.assertEqual(self.observe(self.setup.prior), self.observe(self.setup.prior))

    def test_several_rollback_and_abort_attempts_then_two_commits(self):
        request, _, target = self.fx.brand_new_reopen()
        ids = []
        for rollback in (True, False, True):
            req = replace(request, receipt=str(uuid.uuid4())+'.json')
            result = self.fx.interrupted_settlement(req, target, rollback=rollback)
            ids.append(uuid.UUID(req.receipt[:-5]).hex)
            self.assertEqual(result['state'], 'rolled-back' if rollback else 'aborted')
        first, one, _ = self.commit()
        second, two, _ = self.commit(prior=one, number=126)
        result = self.observe(two)
        self.assertEqual(result, self.observe(two))
        self.assertEqual(result.committed, (first, second))
        rows = result.by_tx()
        self.assertEqual(set(rows), {*ids, first, second})
        self.assertTrue(all(rows[tx].prior_commit is None for tx in (*ids, first)))
        self.assertEqual(rows[second].prior_commit, first)
        self.assertFalse(any(rows[tx].reached_checks_passed for tx in ids))
        self.assertTrue(all(rows[tx].reached_checks_passed for tx in (first, second)))
        self.assertEqual(rows[ids[0]].end_data, rows[ids[1]].start_data)
        self.assertNotEqual(rows[ids[0]].start_data, rows[ids[0]].end_data)
        self.assertEqual(hash(result), hash(self.observe(two)))

    def test_rollback_refresh_with_no_floor_advance_in_either_direction(self):
        state = ('package-A', (1, 2), (1, 3))
        same = history.FloorAttempt('a', 'rolled-back', state[0], 'package-B', 'binding',
                                    state[1], state[2], state[1], state[2], True)
        newer = replace(same, tx='b', state='committed')
        changed = replace(same, tx='c', end_data=(1, 4), end_config=(1, 5))
        end = ('package-B', changed.end_data, changed.end_config)
        commit = replace(newer, start_data=end[1], start_config=end[2], end_data=end[1], end_config=end[2])
        result = history._chain(state, end, (commit, same, changed, replace(same, tx='d')), ())
        self.assertEqual(result.committed, ('b',))
        self.assertTrue(all(row.prior_commit is None for row in result.attempts))

    def test_competing_or_unreachable_selection_edges_refuse(self):
        start = ('package-A', (1, 2), (1, 3))
        row = history.FloorAttempt('a', 'committed', start[0], 'package-B', 'binding',
                                   start[1], start[2], start[1], start[2], True)
        end = (row.target, row.end_data, row.end_config)
        for other in (replace(row, tx='b'), replace(row, tx='c', previous='elsewhere'),
                      replace(row, tx='d', state='aborted', start_data=(1, 4)),
                      replace(row, tx='e', previous=row.target, target=row.previous)):
            with self.subTest(other=other.tx), self.assertRaises(maintenance.CutoverRefusal):
                history._chain(start, end, (row, other), ())

    def test_pending_marker_first_claim_holds(self):
        _, incoming, _ = self.commit()
        marker = self.setup.root/'pending.json'
        maintenance.place_record(marker, {'state': 'unverified'})
        with self.assertRaises(maintenance.CutoverRefusal):
            self.observe(incoming)
        self.assertTrue(marker.exists())

    def test_authenticated_checkpoint_from_another_transaction_refuses(self):
        first, one, _ = self.commit()
        second, two, _ = self.commit(prior=one, number=126)
        folder = self.setup.root/'v2/checkpoints'
        (folder/second/'receipt.json').write_bytes((folder/first/'receipt.json').read_bytes())
        with self.assertRaises(ValueError):
            self.observe(two)

    def test_orphan_checkpoint_before_an_early_abort_refuses(self):
        request, _, target = self.fx.brand_new_reopen()
        result = self.fx.interrupted_settlement(request, target, rollback=False)
        self.assertEqual(result['state'], 'aborted')
        (self.setup.root/'v2/checkpoints'/result['transaction']).mkdir(mode=0o700)
        with self.assertRaises(maintenance.CutoverRefusal):
            self.observe(self.setup.prior)

    def test_terminal_abort_after_checkpoint_receipt_but_before_journal_advance(self):
        request, _, target = self.fx.brand_new_reopen()
        result = self.fx.interrupted_settlement(request, target, rollback=False)
        self.assertEqual(result['state'], 'aborted')
        tx = result['transaction']
        with self.driver(self.setup.prior) as driver:
            engine = cutover.EnrolledCutover(driver, KEY, self.volume, self.setup.reference)
            row, plan = engine._read(tx)
            # Restore the signed journal frontier around the real prepare operation.
            events = list(maintenance.FORWARD)
            row['events'] = events[:events.index('checkpoint-pending')+1] + ['aborted']
            row['reason'] = 'checkpoint'
            row['mac'] = engine._journal_mac(row)
            maintenance.replace_record(engine._path(tx), row)
            records = history.EnrolledReceipts(engine.root, tx, KEY, self.setup.reference, self.volume)
            checkpoint = history.CheckpointSet.for_installed_selection(self.setup.support, tx, data=driver.data,
                                                                      configuration=driver.config, records=records)
            checkpoint.prepare(assert_quiet=lambda: None, read_witness=lambda: plan.witness,
                               expected_witness=plan.witness)
            self.assertIsNone(row['checkpoint'])
        observed = self.observe(self.setup.prior)
        self.assertEqual(observed.committed, ())
        self.assertEqual(observed.by_tx()[tx].state, 'aborted')
        self.assertFalse(observed.by_tx()[tx].reached_checks_passed)

    def test_stamp_on_reversible_terminal_attempt_refuses(self):
        request, _, target = self.fx.brand_new_reopen()
        result = self.fx.interrupted_settlement(request, target, rollback=True)
        tx = result['transaction']
        with self.driver(self.setup.prior) as driver:
            engine = cutover.EnrolledCutover(driver, KEY, self.volume, self.setup.reference)
            row, plan = engine._read(tx)
            stamp = {'transaction': tx, 'release': 'unused', 'token': '9'*64}
            row['stamp'] = maintenance.digest(maintenance.canonical(stamp))
            row['binding'] = maintenance.digest(maintenance.canonical([row['plan'], row['root'],
                                                                      row['approval'], row['stamp']]))
            row['mac'] = engine._journal_mac(row)
            maintenance.replace_record(engine._path(tx), row)
            maintenance.place_record(engine._stamp_path(plan), stamp)
        with self.assertRaises(maintenance.CutoverRefusal):
            self.observe(self.setup.prior)

    def test_scope_and_publication_are_verified_before_selecting(self):
        tx, incoming, _ = self.commit()
        folder = self.setup.root/'v2'
        pub = folder/'publications'/(str(uuid.UUID(hex=tx))+'.json')
        for path in (folder/'maintenance-history'/(tx+'.scope'), pub):
            original = path.read_bytes()
            with self.subTest(path=path.name):
                path.write_bytes(b'{}')
                with self.assertRaises(ValueError):
                    self.observe(incoming)
                path.write_bytes(original)

    def test_last_window_record_replacement_refuses(self):
        tx, incoming, _ = self.commit()
        path = self.setup.root/'v2/maintenance-history'/(tx+'.scope')
        authentic = history._terminal
        def observed(*args):
            row = authentic(*args)
            changed = path.with_suffix('.copy')
            maintenance.place_record(changed, maintenance.read_object(path))
            changed.replace(path)
            return row
        with patch.object(history, '_terminal', observed), self.assertRaises(maintenance.CutoverRefusal):
            self.observe(incoming)

    def test_missing_covered_checkpoint_refuses(self):
        tx, incoming, _ = self.commit()
        (self.setup.root/'v2/checkpoints'/tx/'receipt.json').unlink()
        with self.assertRaises((ValueError, OSError)):
            self.observe(incoming)

    def test_missing_stamp_refuses(self):
        _, incoming, stamp = self.commit()
        stamp.unlink()
        with self.assertRaises((ValueError, OSError)):
            self.observe(incoming)

    def test_identical_journal_bytes_with_changed_identity_change_evidence(self):
        tx, incoming, _ = self.commit()
        old = self.observe(incoming)
        journal = self.setup.root/'v2/maintenance-history'/(tx+'.json')
        scratch = journal.with_suffix('.copy')
        maintenance.place_record(scratch, maintenance.read_object(journal))
        scratch.replace(journal)
        new = self.observe(incoming)
        self.assertEqual(old.committed, new.committed)
        self.assertNotEqual(old.evidence, new.evidence)


if __name__ == '__main__':
    unittest.main()
