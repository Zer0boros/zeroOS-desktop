"""Fresh S8 storage on disposable roots. The issuer result is injected."""
from dataclasses import replace
from hashlib import sha256
import os
import hmac
from installer_enrolled_cutover import derived_key
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
import uuid

import installer_enrollment as enrollment
import installer_fresh_engine_floor as store
from installer_maintenance_engine import canonical, digest, place_record
import installer_engine_floor as codec

HERE = Path(__file__).parent
KEY = bytes(range(32))
TEAM = 'T' * 10
ISSUER = {'role':'issuer', 'identifier':'local.zeroos.installer.entry', 'team':TEAM,
          'engine':2, 'executableSHA256':digest(b'synthetic issuer')}
NEXT = {**ISSUER, 'engine':3, 'executableSHA256':digest(b'synthetic recoverer')}
TX = '1' * 32


class FreshStoreTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.support = Path(temporary.name).resolve()
        self.root = self.support/'installer-cutover'
        self.root.mkdir(mode=0o700)
        (self.root/'maintenance-history').mkdir(mode=0o700)
        fixture = runpy.run_path(str(HERE/'installer-transaction.test.py'))
        self.volume = fixture['FreshPublicationVolume'](11, self.support)
        self.receipt = str(uuid.UUID('2'*32))+'.json'
        receipt_digest = digest(b'committed synthetic slots')
        folders = {role:self.volume.identity_at(self.root) for role in
                   ('maintenance','data','config','releases','applications')}
        self.body = {'format':2, 'installed':digest(b'fixture manifest'), 'folders':folders,
                     'archive':enrollment._archive_digest({}, {'apps':{'2'*32:receipt_digest}, 'checkpoints':{}})}
        self.proof = store.FreshProof(TX, self.receipt, receipt_digest, self.body['installed'],
                                      digest(canonical(self.body)), tuple(folders['maintenance']), TEAM)
        self.writer = ISSUER
        self.service = store.FreshFloor(self.root, self.volume, KEY, self.observe, lambda:dict(ISSUER),
                                       lambda:dict(self.writer))

    def observe(self):
        return self.proof

    def seal(self, body=None):
        envelope = {'enrollment':self.body if body is None else body, 'approval':digest(b'approval')}
        place_record(enrollment.seal_path(self.root), {'body':envelope, 'mac':enrollment._tag(KEY, envelope)})

    @property
    def witness(self):
        return self.support/store.WITNESSES/(TX+'.json')

    @property
    def floor(self):
        return self.support/store.FLOOR

    def _service(self, original, running):
        return store.FreshFloor(self.root, self.volume, KEY, self.observe, lambda: dict(original), lambda: dict(running))

    def test_review_1_lower_running_issuer_cannot_write_first_floor(self):
        """M5 property: original witnessed engine 3, running Finish engine 2 -> refuse BEFORE any floor file."""
        self._service(NEXT, NEXT).prepare()
        self.seal()
        with self.assertRaises((ValueError, OSError)):
            self._service(NEXT, ISSUER).settle()
        self.assertFalse(self.floor.exists())
        self.assertEqual([p.name for p in self.support.iterdir() if p.name.startswith(store.FLOOR)], [])

    def test_review_2_authenticated_floor_with_other_settledBy_is_held(self):
        """M6 property: a correctly MACed floor for this enrollment/root but another witness digest is held, unchanged."""
        self.service.prepare(); self.seal()
        body = {'format':1, 'root':list(self.proof.cutover), 'enrollment':self.proof.enrollment,
                'settledBy':digest(b'another witness'), 'writer':dict(ISSUER), 'floor':2}
        k = derived_key(KEY, self.volume, self.root, self.proof.enrollment, 'engine-floor-v1')
        raw = canonical({'body':body, 'mac':hmac.digest(k, canonical(body), 'sha256').hex()})
        codec.read_floor(raw, KEY, self.volume, self.root, self.proof.enrollment, expected_team=TEAM)  # authentic
        fd = os.open(self.floor, os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600); os.write(fd, raw); os.close(fd)
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertEqual(self.floor.read_bytes(), raw)

    def test_review_3_unsafe_or_foreign_floor_scratch_holds(self):
        """M11 property: floor-namespace scratch that is a symlink or names another nonce holds; left untouched."""
        self.service.prepare(); self.seal()
        for name, make in ((store.FLOOR+'.'+self.proof.nonce+'.tmp-'+'a'*32, 'symlink'),
                           (store.FLOOR+'.'+'3'*32+'.tmp-'+'b'*32, 'file')):
            path = self.support/name
            if make == 'symlink': path.symlink_to(self.root)
            else: path.write_bytes(b'x'); path.chmod(0o600)
            with self.assertRaises((ValueError, OSError)):
                self.service.settle()
            self.assertFalse(self.floor.exists())
            self.assertTrue(os.path.lexists(path))
            path.unlink()

    def test_review_4_seal_archive_must_name_the_proof_receipt(self):
        """M17 property: seal body == proof.enrollment but its archive names another receipt digest -> held."""
        import installer_enrollment as enrollment
        other = {**self.body, 'archive': enrollment._archive_digest({}, {'apps':{'2'*32:digest(b'other')}, 'checkpoints':{}})}
        self.proof = replace(self.proof, enrollment=digest(canonical(other)))
        self.body = other
        self.service.prepare(); self.seal()
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertFalse(self.floor.exists())

    def test_parent_fsync_follows_each_publication(self):
        real_sync = os.fsync
        real_rename = store._rename_restore_exclusive
        events = []
        def synced(fd):
            real_sync(fd)
            events.append(('sync', os.fstat(fd).st_ino))
        def published(src, staged, dst, name):
            real_rename(src, staged, dst, name)
            events.append(('publish', os.fstat(dst).st_ino))
        with patch.object(os, 'fsync', synced), patch.object(store, '_rename_restore_exclusive', published):
            self.service.prepare()
            self.seal()
            self.service.settle()
        publications = [i for i, event in enumerate(events) if event[0] == 'publish']
        self.assertEqual(len(publications), 2)
        for i in publications:
            self.assertEqual(events[i+1], ('sync', events[i][1]))

    def test_newer_finish_uses_the_authenticated_original_without_its_binary(self):
        self.service.prepare()
        raw = self.witness.read_bytes()
        def missing_original():
            self.fail('Finish tried to reopen the previous issuer executable')
        finish = store.FreshFloor(self.root, self.volume, KEY, self.observe, missing_original, lambda:dict(NEXT))
        finish.prepare()
        self.seal()
        self.assertEqual(finish.settle(), ISSUER['engine'])
        self.assertEqual(self.witness.read_bytes(), raw)
        row = codec.read_floor(self.floor.read_bytes(), KEY, self.volume, self.root,
                              self.proof.enrollment, expected_team=TEAM)
        self.assertEqual(row['writer'], NEXT)
        self.assertEqual(row['floor'], ISSUER['engine'])

    def test_existing_floor_must_equal_the_exact_witness_minimum(self):
        original = {**ISSUER, 'engine':3}
        writer = {**NEXT, 'engine':4}
        service = self._service(original, writer)
        service.prepare()
        self.seal()
        service.settle()
        floor_body = codec.read_floor(self.floor.read_bytes(), KEY, self.volume, self.root,
                                     self.proof.enrollment, expected_team=TEAM)
        signing_key = derived_key(KEY, self.volume, self.root, self.proof.enrollment, 'engine-floor-v1')
        for other in (2, 4):
            with self.subTest(floor=other):
                body = {**floor_body, 'floor':other}
                raw = canonical({'body':body, 'mac':hmac.digest(signing_key, canonical(body), 'sha256').hex()})
                self.floor.write_bytes(raw)
                with self.assertRaises((ValueError, OSError)):
                    service.settle()
                self.assertEqual(self.floor.read_bytes(), raw)

    def test_witness_with_corrupted_mac_refuses_before_floor_creation(self):
        import json
        self.service.prepare()
        self.seal()
        record = json.loads(self.witness.read_bytes())
        record['body']['issuer']['executableSHA256'] = '8'*64
        raw = canonical(record)
        self.witness.write_bytes(raw)
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertFalse(self.floor.exists())
        self.assertEqual(self.witness.read_bytes(), raw)

    def test_prepare_seal_settle_and_retry_without_replacing_files(self):
        self.service.prepare()
        witness_stat = self.witness.stat()
        self.service.prepare()
        self.assertTrue(os.path.samestat(witness_stat, self.witness.stat()))
        self.assertFalse(self.floor.exists())
        self.seal()
        self.writer = NEXT
        self.assertEqual(self.service.settle(), 2)
        floor_stat = self.floor.stat()
        body = codec.read_floor(self.floor.read_bytes(), KEY, self.volume, self.root,
                                self.proof.enrollment, expected_team=TEAM)
        self.assertEqual(body['writer'], NEXT)
        self.assertEqual(body['settledBy'], digest(self.witness.read_bytes()))
        self.assertEqual(self.service.settle(), 2)
        self.assertTrue(os.path.samestat(floor_stat, self.floor.stat()))
        self.assertTrue(os.path.samestat(witness_stat, self.witness.stat()))

    def test_seal_first_without_a_witness_is_held(self):
        self.seal()
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        with self.assertRaises((ValueError, OSError)):
            self.service.prepare()
        self.assertFalse(self.witness.exists())
        self.assertFalse(self.floor.exists())

    def test_seal_absent_or_mismatched_cannot_publish_floor(self):
        self.service.prepare()
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.seal({**self.body, 'archive': digest(b'different committed receipt')})
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertFalse(self.floor.exists())

    def test_a_witness_of_another_attempt_or_receipt_is_preserved(self):
        self.service.prepare()
        original = self.witness.read_bytes()
        self.proof = replace(self.proof, receipt_digest=digest(b'other receipt'))
        with self.assertRaises((ValueError, OSError)):
            self.service.prepare()
        self.proof = replace(self.proof, nonce='3'*32)
        with self.assertRaises((ValueError, OSError)):
            self.service.prepare()
        self.assertEqual(self.witness.read_bytes(), original)
        self.assertEqual(list(self.witness.parent.iterdir()), [self.witness])

    def test_interruption_during_witness_write_is_inert_and_can_resume(self):
        with patch.object(store, '_rename_restore_exclusive', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service.prepare()
        scratch, = self.witness.parent.iterdir()
        self.assertRegex(scratch.name, '^'+TX+r'\.tmp-[a-f0-9]{32}$')
        scratch.write_bytes(b'part')
        self.service.prepare()
        self.assertEqual(scratch.read_bytes(), b'part')
        self.assertTrue(self.witness.exists())
        self.assertFalse(self.floor.exists())

    def test_interrupted_initial_floor_write_retries_only_with_seal_and_witness(self):
        self.service.prepare()
        self.seal()
        with patch.object(store, '_rename_restore_exclusive', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.service.settle()
        self.assertFalse(self.floor.exists())
        self.assertEqual(self.service.settle(), 2)

    def test_replaced_cutover_root_refuses_before_creating_evidence(self):
        self.root.rename(self.support/'stopped-old-root')
        self.root.mkdir(mode=0o700)
        with self.assertRaises((ValueError, OSError)):
            self.service.prepare()
        self.assertFalse(self.witness.parent.exists())

    def test_unsafe_witness_scratch_remains_untouched(self):
        self.witness.parent.mkdir(mode=0o700)
        scratch = self.witness.parent/(TX+'.tmp-'+'a'*32)
        scratch.symlink_to(self.root)
        with self.assertRaises((ValueError, OSError)):
            self.service.prepare()
        self.assertTrue(scratch.is_symlink())
        self.assertFalse(self.witness.exists())

    def test_lower_recoverer_cannot_reopen_an_already_raised_floor(self):
        original = self._service(NEXT, NEXT)
        original.prepare()
        self.seal()
        self.assertEqual(original.settle(), 3)
        raw = self.floor.read_bytes()
        with self.assertRaises((ValueError, OSError)):
            self._service(NEXT, ISSUER).settle()
        self.assertEqual(self.floor.read_bytes(), raw)

    def test_malformed_final_floor_or_witness_is_preserved(self):
        self.service.prepare()
        self.seal()
        self.floor.write_bytes(b'bad')
        self.floor.chmod(0o600)
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertEqual(self.floor.read_bytes(), b'bad')
        self.witness.write_bytes(b'bad witness')
        with self.assertRaises((ValueError, OSError)):
            self.service.settle()
        self.assertEqual(self.witness.read_bytes(), b'bad witness')

    def test_equal_floor_replacement_during_readback_is_held(self):
        self.service.prepare()
        self.seal()
        self.service.settle()
        original = self.floor.read_bytes()
        read = store.read_file
        replaced = []
        def swap_after_disk_read(path, limit):
            raw = read(path, limit)
            if path == self.floor and not replaced:
                copy = self.floor.with_suffix('.copy')
                copy.write_bytes(raw)
                copy.chmod(0o600)
                copy.replace(self.floor)
                replaced.append(True)
            return raw
        with patch.object(store, 'read_file', side_effect=swap_after_disk_read):
            with self.assertRaises((ValueError, OSError)):
                self.service.settle()
        self.assertEqual(replaced, [True])
        self.assertEqual(self.floor.read_bytes(), original)

    def test_published_witness_and_floor_keep_their_own_written_file_identity(self):
        publish = store._publish
        def replace_new_file(parent, fd, name, prefix, raw, check):
            result = publish(parent, fd, name, prefix, raw, check)
            path = parent/name
            copy = path.with_suffix('.fixture')
            copy.write_bytes(raw)
            copy.chmod(0o600)
            copy.replace(path)
            return result
        with patch.object(store, '_publish', side_effect=replace_new_file):
            with self.assertRaises((ValueError, OSError)):
                self.service.prepare()
        self.service.prepare()
        self.seal()
        with patch.object(store, '_publish', side_effect=replace_new_file):
            with self.assertRaises((ValueError, OSError)):
                self.service.settle()



class JoinedFreshProof(unittest.TestCase):
    def test_real_setup_and_identity_enroll_and_settle_before_fence_clear(self):
        # The existing coordinator harness supplies package/OS trust stand-ins,
        # real Setup layout, real Identity selector, publication and enrollment.
        # The coordinator now owns the S8 call points (L153); this observes their order.
        harness = runpy.run_path(str(HERE/'installer-fresh-coordinator.test.py'))
        case = harness['FreshCoordinatorTests']()
        self.addCleanup(case.doCleanups)
        case.setUp()
        fresh = harness['fresh']
        coordinator = case.service()
        key = case.authority.receipt_key.return_value
        original_place, original_verify = enrollment.place_record, enrollment.verify_empty_start
        original_prepare, original_settle = store.FreshFloor.prepare, store.FreshFloor.settle
        original_clear = fresh.clear_unified_attempt
        order = []

        def prepare(floor):
            self.assertTrue(coordinator.driver.held)
            self.assertFalse(enrollment.seal_path(coordinator.driver.root).exists())
            original_prepare(floor)
            order.append('witness')

        def place(path, value):
            original_place(path, value)
            order.append('seal')

        def verify(engine, volume, body):
            original_verify(engine, volume, body)
            order.append('verified')

        def settle(floor):
            self.assertTrue(coordinator.driver.held)
            result = original_settle(floor)
            self.assertTrue(case.fence.exists())
            order.append('floor')
            return result

        def clear(*args, **kwargs):
            order.append('clear')
            return original_clear(*args, **kwargs)

        with patch.object(enrollment, 'place_record', side_effect=place), patch.object(
                enrollment, 'verify_empty_start', side_effect=verify), patch.object(
                store.FreshFloor, 'prepare', prepare), patch.object(store.FreshFloor, 'settle', settle), patch.object(
                fresh, 'clear_unified_attempt', side_effect=clear):
            receipt = coordinator.install(case.token)
        # The second settle is the read-only re-verification before the fence clears.
        self.assertEqual(order, ['witness', 'seal', 'verified', 'floor', 'floor', 'clear'])
        self.assertEqual(harness['tx'].report(receipt)['state'], 'committed')
        self.assertTrue((case.support/store.FLOOR).is_file())
        self.assertFalse(case.fence.exists())
        sealed = enrollment.read_enrollment(coordinator.driver.root, key, case.volume)[0]
        self.assertEqual(sealed['format'], 2)
        row = codec.read_floor((case.support/store.FLOOR).read_bytes(), key, case.volume, coordinator.driver.root,
                               digest(canonical(sealed)), expected_team=case.issuer['team'])
        witness, = (case.support/store.WITNESSES).iterdir()
        self.assertEqual(row['settledBy'], digest(witness.read_bytes()))
        self.assertEqual(row['floor'], case.issuer['engine'])


if __name__ == '__main__':
    unittest.main()
