"""Authenticated Update floor evidence at the two forward durability boundaries."""
import json
import hmac
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch
import installer_update_engine_floor as floor
from installer_engine_floor import read_witness, read_floor
import installer_fresh_engine_floor as fresh

import installer_enrolled_cutover as cutover
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer

DELIVERY = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-delivery.test.py')))


class UpdateFloorTests(unittest.TestCase):
    def setUp(self):
        self.fixture = DELIVERY['EnrolledDeliveryTests']()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()

    def attempt(self, **options):
        engines = []
        constructor = cutover.EnrolledCutover
        def create(*args):
            engine = constructor(*args)
            engines.append(engine)
            return engine
        with patch.object(cutover, 'EnrolledCutover', side_effect=create):
            _, _, self.incoming, _ = self.fixture.committed_fixture(**options)
        engine = engines[-1]
        driver = engine.driver
        locks = issuer.installation_lock_paths(driver.root.parent, driver.config, driver.data)
        custody = issuer.lock_descriptions(locks, create_missing=False)
        driver.held = custody.__enter__()
        def release():
            if driver.held:
                driver.held = None
                custody.__exit__(None, None, None)
        self.release_attempt = release
        self.addCleanup(release)
        return engine

    def markers(self, engine):
        row, _ = engine._read(engine.driver.tx)
        for path in (engine.pending, engine.data/maintenance.MARKER):
            maintenance.place_record(path, engine._marker(row))
        return row

    def active_storage(self):
        import installer_update_engine_floor as floor
        from installer_enrolled_cutover import derived_key
        from installer_issuer_runtime import ISSUER_ID
        engine = self.attempt()
        row = self.markers(engine)
        driver = engine.driver
        key = b'k'*32
        team = 'FIXTUREABC'
        reference = self.fixture.setup.reference
        identity = {'identifier':ISSUER_ID, 'role':'issuer', 'team':team,
                    'executableSHA256':'a'*64, 'engine':3}
        support = engine.root.parent
        (support/fresh.WITNESSES).mkdir(mode=0o700)
        prior = {'format':1, 'root':engine._root_identity(), 'enrollment':reference,
                 'settledBy':'1'*64, 'writer':{**identity, 'engine':2}, 'floor':2}
        signing_key = derived_key(key, engine.volume, engine.root, reference, 'engine-floor-v1')
        maintenance.place_record(support/fresh.FLOOR, {'body':prior, 'mac':hmac.digest(
            signing_key, maintenance.canonical(prior), 'sha256').hex()})
        before = (support/fresh.FLOOR).read_bytes()
        service = floor.UpdateFloor(engine, key, reference, team, lambda:dict(identity),
                                    lambda:maintenance.digest(before))

        return service, self.rewind_fixture_to_checked(engine, row)

    def rewind_fixture_to_checked(self, engine, row):
        driver = engine.driver
        path = engine._path(driver.tx)
        records = driver.app_publication.records
        publication = records.read(driver.receipt)
        stamp = engine._stamp_path(engine._read(driver.tx)[1])
        stamp_raw = stamp.read_bytes()
        stamp.unlink()
        partial = {**row, 'events':row['events'][:row['events'].index('checks-passed')+1], 'reason':None}
        partial['mac'] = engine._journal_mac(partial)
        maintenance.replace_record(path, partial)
        records.write(driver.receipt, {**publication, 'state':'checking-startup'})
        def commit():
            maintenance.place_record(stamp, json.loads(stamp_raw))
            records.write(driver.receipt, publication)
            maintenance.replace_record(path, row)
        return commit

    def _put(self, path, raw):
        tmp = path.with_name(path.name+'.probe'); tmp.write_bytes(raw); tmp.chmod(0o600); tmp.replace(path)

    def _journal(self, engine, tx, events, reason='keep'):
        row, _ = engine._read(tx)
        new = {**row, 'events':events}
        if reason != 'keep': new['reason'] = reason
        new['mac'] = engine._journal_mac(new)
        maintenance.replace_record(engine._path(tx), new)
        engine._read(tx)
        return row

    def _scratch(self, service, tx, data=b'{', name_tail=None):
        path = service.support/(fresh.FLOOR+'.'+tx+'.tmp-'+('c'*32 if name_tail is None else name_tail))
        path.write_bytes(data); path.chmod(0o600); return path

    def _first_update_done(self, service, commit):
        service.prepare(); commit(); self.assertEqual(service.settle(), 3)
        first = self.incoming; tx1 = service.tx
        row, _ = service.engine._read(tx1); service.engine._clear(row); self.release_attempt()
        return first, tx1

    def _second(self, service, first):
        engine = self.attempt(prior=first, release_id='next-generation', build='126')
        prior_digest = maintenance.digest((service.support/fresh.FLOOR).read_bytes())
        later = floor.UpdateFloor(engine, service.key, service.enrollment, service.team, service.issuer, lambda:prior_digest)
        finish = self.rewind_fixture_to_checked(engine, self.markers(engine))
        return later, finish

    def test_V2_scratch_of_unfinished_update_holds(self):
        """tx1 witness authentic but its journal rewritten to a non-terminal frontier -> second Update holds."""
        service, commit = self.active_storage()
        first, tx1 = self._first_update_done(service, commit)
        self._scratch(service, tx1)
        later, finish = self._second(service, first)
        row1, _ = later.engine._read(tx1)
        self._journal(later.engine, tx1, row1['events'][:row1['events'].index('checks-passed')+1], reason=None)
        with self.assertRaises((ValueError, OSError)):
            later.prepare()
        self.assertFalse((service.support/fresh.WITNESSES/(later.tx+'.json')).exists())

    def test_V4_fresh_scratch_while_fresh_fence_present_holds(self):
        from installer_fresh import FRESH_ATTEMPT
        service, _ = self.active_storage()
        self._finished_fresh_scratch(service)
        fence = service.support/FRESH_ATTEMPT; fence.write_bytes(b'{}'); fence.chmod(0o600)
        with self.assertRaises((ValueError, OSError)):
            service.prepare()

    def test_V5_unsafe_or_misnamed_scratch_of_finished_tx_holds(self):
        """Finished tx1, but scratch is a symlink, hard-linked, 0644, oversized, or has a non-grammar name -> hold."""
        service, commit = self.active_storage()
        first, tx1 = self._first_update_done(service, commit)
        later, finish = self._second(service, first)
        cases = []
        p = service.support/(fresh.FLOOR+'.'+tx1+'.tmp-'+'d'*32); p.symlink_to(service.support/fresh.FLOOR); cases.append(p)
        p = self._scratch(service, tx1, b'x', 'e'*32); os.link(p, service.support/'probe-hardlink'); cases.append(p)
        p = self._scratch(service, tx1, b'x', 'f'*32); p.chmod(0o644); cases.append(p)
        p = self._scratch(service, tx1, b'x'*9000, '1'*32); cases.append(p)
        p = self._scratch(service, tx1, b'x', '2'*32+'.extra'); cases.append(p)
        p = self._scratch(service, tx1.upper(), b'x', '3'*32); cases.append(p)
        for path in cases:
            with self.subTest(name=path.name):
                saved = {q: q for q in cases if q != path}
                for q in saved:
                    q.rename(service.support/('probe-aside-'+q.name))
                try:
                    with self.assertRaises((ValueError, OSError)):
                        later.prepare()
                finally:
                    for q in saved:
                        (service.support/('probe-aside-'+q.name)).rename(q)
        self.assertFalse((service.support/fresh.WITNESSES/(later.tx+'.json')).exists())

    def test_V8_fresh_witness_with_other_receipt_holds(self):
        """Fresh-kind owner whose receipt digest is not the sealed archive's receipt -> hold."""
        import uuid
        service, _ = self.active_storage()
        nonce = uuid.uuid4().hex
        body = {**service._common(), 'kind':'fresh', 'transaction':nonce, 'target':service.engine.driver.old_hash,
                'settlement':{'nonce':nonce, 'receiptSHA256':maintenance.digest(b'another receipt')},
                'issuer':service.issuer(), 'priorFloor':None}
        member = service.support/fresh.WITNESSES/(nonce+'.json')
        member.write_bytes(service._signed('engine-witness-v1', read_witness, body)); member.chmod(0o600)
        self._scratch(service, nonce)
        with self.assertRaises((ValueError, OSError)):
            service.prepare()

    def test_V9_update_witness_with_wrong_binding_holds(self):
        """Finished tx1 journal, but tx1 witness re-signed with another journalBinding -> scratch owner not proven."""
        service, commit = self.active_storage()
        first, tx1 = self._first_update_done(service, commit)
        member = service.support/fresh.WITNESSES/(tx1+'.json')
        _, _, body = service._record(member, read_witness)
        body['settlement'] = {'journalBinding':'b'*64}
        self._put(member, service._signed('engine-witness-v1', read_witness, body))
        self._scratch(service, tx1)
        later, finish = self._second(service, first)
        with self.assertRaises((ValueError, OSError)):
            later.prepare()

    def test_witness_before_doors_and_floor_only_after_signed_forward_commit(self):
        service, commit = self.active_storage()
        floor_path = service.support/fresh.FLOOR
        before = floor_path.read_bytes()
        service.prepare()
        service.prepare()
        witness = (service.support/fresh.WITNESSES/(service.tx+'.json')).read_bytes()
        with self.assertRaises((ValueError, OSError)):
            service.settle()
        self.assertEqual(floor_path.read_bytes(), before)
        commit()
        self.assertEqual(service.settle(), 3)
        info = floor_path.stat()
        body = read_floor(floor_path.read_bytes(), service.key, service.engine.volume,
                          service.engine.root, service.enrollment, expected_team=service.team)
        self.assertEqual(body['settledBy'], maintenance.digest(witness))
        self.assertEqual(service.settle(), 3)
        self.assertTrue(os.path.samestat(info, floor_path.stat()))

    def test_missing_prior_floor_is_never_bootstrapped(self):
        service, _ = self.active_storage()
        (service.support/fresh.FLOOR).unlink()
        with self.assertRaises((ValueError, OSError)):
            service.prepare()
        self.assertEqual(list((service.support/fresh.WITNESSES).iterdir()), [])

    def test_witness_bound_to_independent_prior_lineage(self):
        service, _ = self.active_storage()
        service.previous_floor_digest = lambda:'d'*64
        with self.assertRaises(maintenance.CutoverRefusal):
            service.prepare()
        self.assertEqual(list((service.support/fresh.WITNESSES).iterdir()), [])

    def test_recovery_requires_witnessed_minimum_and_exact_prior(self):
        service, commit = self.active_storage()
        service.prepare()
        before = (service.support/fresh.FLOOR).read_bytes()
        commit()
        original = service.issuer()
        service.issuer = lambda:{**original, 'engine':2}
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        service.issuer = lambda:original
        service.previous_floor_digest = lambda:'f'*64
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        self.assertEqual((service.support/fresh.FLOOR).read_bytes(), before)

    def test_newer_update_recovery_records_actual_writer_and_preserves_witness(self):
        service, commit = self.active_storage()
        service.prepare()
        path = service.support/fresh.WITNESSES/(service.tx+'.json')
        raw = path.read_bytes()
        commit()
        writer = {**service.issuer(), 'engine':4, 'executableSHA256':'b'*64}
        service.issuer = lambda:writer
        self.assertEqual(service.settle(), 4)
        body = read_floor((service.support/fresh.FLOOR).read_bytes(), service.key,
                          service.engine.volume, service.engine.root, service.enrollment,
                          expected_team=service.team)
        self.assertEqual(body['writer'], writer)
        self.assertEqual(body['floor'], writer['engine'])
        self.assertEqual(path.read_bytes(), raw)

    def test_interrupted_floor_sync_reopens_the_matching_final_record(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        floor_path = service.support/fresh.FLOOR
        old = floor_path.read_bytes()
        sync = os.fsync
        def fail_after_rename(fd):
            if floor_path.read_bytes() != old:
                raise InterruptedError('disposable directory sync interruption')
            sync(fd)
        with patch.object(os, 'fsync', side_effect=fail_after_rename):
            with self.assertRaises(InterruptedError):
                service.settle()
        self.assertEqual(service.settle(), 3)

    def test_partial_marker_clear_resumes_only_after_own_floor_is_durable(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        marker = service.engine.data/maintenance.MARKER
        raw = marker.read_bytes()
        marker.unlink()
        with self.assertRaises((ValueError, OSError)):
            service.settle()
        maintenance.place_record(marker, json.loads(raw))
        service.settle()
        before = (service.support/fresh.FLOOR).stat()
        marker.unlink()
        self.assertEqual(service.settle(), 3)
        self.assertTrue(os.path.samestat(before, (service.support/fresh.FLOOR).stat()))

    def _finished_fresh_scratch(self, service):
        import uuid
        from installer_legacy_evidence import read_legacy_artifact_hashes
        from installer_engine_floor import read_witness
        prior = service.engine.driver.old_hash
        artifacts = read_legacy_artifact_hashes(service.engine.driver)
        self.assertEqual(len(artifacts['apps']), 1)
        receipt_digest = next(iter(artifacts['apps'].values()))
        nonce = uuid.uuid4().hex
        witness = {**service._common(), 'kind':'fresh', 'transaction':nonce, 'target':prior,
                   'settlement':{'nonce':nonce,'receiptSHA256':receipt_digest},
                   'issuer':service.issuer(), 'priorFloor':None}
        raw = service._signed('engine-witness-v1', read_witness, witness)
        member = service.support/fresh.WITNESSES/(nonce+'.json')
        member.write_bytes(raw)
        member.chmod(0o600)
        path = service.support/(fresh.FLOOR+'.'+nonce+'.tmp-'+'a'*32)
        path.write_bytes(b'{')
        path.chmod(0o600)
        return path

    def test_safely_owned_scratch_from_finished_fresh_remains_inert(self):
        service, commit = self.active_storage()
        scratch = self._finished_fresh_scratch(service)
        service.prepare()
        commit()
        self.assertEqual(service.settle(), 3)
        self.assertEqual(scratch.read_bytes(), b'{')

    def test_interrupted_prior_update_scratch_allows_the_next_authenticated_update(self):
        import installer_update_engine_floor as floor
        service, commit = self.active_storage()
        service.prepare()
        commit()
        original = os.replace
        def interrupted(src, dst, **kw):
            if dst == fresh.FLOOR:
                raise InterruptedError('disposable loss before floor replacement')
            return original(src, dst, **kw)
        with patch.object(os, 'replace', side_effect=interrupted):
            with self.assertRaises(InterruptedError):
                service.settle()
        service.settle()
        leftovers = list(service.support.glob(fresh.FLOOR+'.*.tmp-*'))
        self.assertEqual(len(leftovers), 1)
        raw = leftovers[0].read_bytes()
        first = self.incoming
        row, _ = service.engine._read(service.tx)
        service.engine._clear(row)
        self.release_attempt()
        engine = self.attempt(prior=first, release_id='next-generation', build='126')
        prior_digest = maintenance.digest((service.support/fresh.FLOOR).read_bytes())
        later = floor.UpdateFloor(engine, service.key, service.enrollment, service.team,
                                  service.issuer, lambda:prior_digest)
        finish = self.rewind_fixture_to_checked(engine, self.markers(engine))
        later.prepare()
        finish()
        self.assertEqual(later.settle(), 3)
        self.assertEqual(leftovers[0].read_bytes(), raw)

    def test_scratch_with_unverified_owner_or_transaction_holds(self):
        service, _ = self.active_storage()
        scratch = self._finished_fresh_scratch(service)
        scratch.chmod(0o644)
        with self.assertRaises((ValueError, OSError)):
            service.prepare()
        scratch.chmod(0o600)
        scratch.rename(service.support/(fresh.FLOOR+'.'+'a'*32+'.tmp-'+'b'*32))
        with self.assertRaises((ValueError, OSError)):
            service.prepare()

    def _write_floor(self, service, **updates):
        path = service.support/fresh.FLOOR
        _, _, body = service._record(path, read_floor)
        raw = service._signed('engine-floor-v1', read_floor, {**body, **updates})
        path.write_bytes(raw)
        return raw

    def test_doors_open_with_matching_stamp_is_still_before_settlement(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        engine = service.engine
        row, plan = engine._read(service.tx)
        self.assertTrue(engine._has_stamp(row, plan))
        row['events'] = row['events'][:row['events'].index('doors-open')+1]
        row['reason'] = None
        row['mac'] = engine._journal_mac(row)
        maintenance.replace_record(engine._path(service.tx), row)
        old = (service.support/fresh.FLOOR).read_bytes()
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        self.assertEqual((service.support/fresh.FLOOR).read_bytes(), old)

    def test_local_issuer_below_authenticated_prior_floor_cannot_prepare(self):
        service, _ = self.active_storage()
        writer = {**service.issuer(), 'engine':4}
        raw = self._write_floor(service, writer=writer, floor=4)
        service.previous_floor_digest = lambda:maintenance.digest(raw)
        with self.assertRaises(maintenance.CutoverRefusal):
            service.prepare()
        self.assertFalse((service.support/fresh.WITNESSES/(service.tx+'.json')).exists())

    def test_changed_authenticated_prior_holds_even_with_stale_callback(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        raw = self._write_floor(service, settledBy='6'*64)
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        self.assertEqual((service.support/fresh.FLOOR).read_bytes(), raw)

    def test_matching_completion_requires_exact_writer_floor(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        service.settle()
        raw = self._write_floor(service, writer={**service.issuer(), 'engine':4})
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        self.assertEqual((service.support/fresh.FLOOR).read_bytes(), raw)

    def test_final_readback_requires_the_file_id_of_this_write(self):
        service, commit = self.active_storage()
        service.prepare()
        commit()
        observe = service._record
        def changed(path, reader):
            identity, raw, body = observe(path, reader)
            if path.name == fresh.FLOOR and body['floor'] == 3:
                return [identity[0], identity[1]+1], raw, body
            return identity, raw, body
        with patch.object(service, '_record', side_effect=changed):
            with self.assertRaises(maintenance.CutoverRefusal):
                service.settle()
        self.assertTrue(service.engine.pending.exists())

    def test_rollback_frontier_does_not_change_the_prior_floor(self):
        service, _ = self.active_storage()
        service.prepare()
        row, _ = service.engine._read(service.tx)
        row['events'] += ['rollback-started', 'data-restored', 'apps-restored', 'old-verified', 'rolled-back']
        row['reason'] = 'interrupted'
        row['mac'] = service.engine._journal_mac(row)
        maintenance.replace_record(service.engine._path(service.tx), row)
        before = (service.support/fresh.FLOOR).read_bytes()
        with self.assertRaises(maintenance.CutoverRefusal):
            service.settle()
        self.assertEqual((service.support/fresh.FLOOR).read_bytes(), before)

    def test_committed_target_with_both_markers_proves_the_exact_witness_binding(self):
        import installer_update_engine_floor as floor
        engine = self.attempt()
        row = self.markers(engine)
        self.assertEqual(floor.forward_proof(engine, committed=True), row['binding'])

    def test_missing_open_stamp_holds_before_floor_settlement(self):
        import installer_update_engine_floor as floor
        engine = self.attempt(write_stamp=False)
        self.markers(engine)
        with self.assertRaises(maintenance.CutoverRefusal):
            floor.forward_proof(engine, committed=True)

    def test_settled_or_foreign_marker_cannot_authorize_a_new_floor_write(self):
        import installer_update_engine_floor as floor
        engine = self.attempt()
        with self.assertRaises((ValueError, OSError)):
            floor.forward_proof(engine, committed=True)
        self.markers(engine)
        maintenance.replace_record(engine.pending, {'scope':'other'})
        with self.assertRaises(maintenance.CutoverRefusal):
            floor.forward_proof(engine, committed=True)


if __name__ == '__main__':
    unittest.main()
