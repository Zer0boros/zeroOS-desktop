"""First Update admission on a settled Fresh installation in a disposable canonical workspace."""
import hmac
import json
from pathlib import Path
import runpy
import unittest

from installer_enrolled_cutover import derived_key, layout
from installer_initial_floor import initial_settled_floor
import installer_fresh_engine_floor as fresh
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
from installer_issuer_runtime import ISSUER_ID
from installer_signing_trust import read_manifest_signing


class InitialFloorTests(unittest.TestCase):
    def setUp(self):
        # This private copy of the enrolled fixture uses the public issuer role in both
        # manifests and the independently supplied fixture line. No signatures are made.
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-delivery.test.py')))
        fixture['ROLE_IDS']['issuer'] = ISSUER_ID
        self.line = read_manifest_signing({'schema':3, 'signing':fixture['SIGNING']})
        fixture['EnrolledDeliveryTests'].setUp.__globals__['EXPECTED_LINE'] = self.line
        self.fixture_module = fixture
        self.fixture = fixture['EnrolledDeliveryTests']()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()

    def _freshly_finished(self):
        from installer_enrollment import seal_path
        from installer_legacy_evidence import read_legacy_artifact_hashes
        from installer_issuer_runtime import ISSUER_ID
        setup = self.fixture.setup
        key = b'k'*32
        volume = self.fixture.volume
        incoming, _, _ = setup.release('first-update', '125')
        delivery, prior = self.fixture.delivery(setup.prior, keep=False, target=incoming)
        start = delivery.start(prior).previous
        receipt = self.fixture_module['installer_finder'].receipt_for(delivery.package, start, 0)
        request = self.fixture_module['SignedUpdateRequest']('update', receipt, delivery.package, start, schema=3)
        scope = {'config':str(setup.old.config), 'data':str(setup.old.data), 'zvid':[False,None]}
        driver = issuer.InstalledDriver(request, setup.home, setup.applications, incoming, setup.prior,
                                       scope, self.fixture.authority, key, expected_signing=self.line)
        paths = issuer.installation_lock_paths(setup.support, driver.config, driver.data)
        custody = issuer.lock_descriptions(paths, create_missing=False)
        driver.held = custody.__enter__()
        self.addCleanup(custody.__exit__, None, None, None)
        original = dict(identifier=ISSUER_ID, role='issuer', team='FIXTUREABC', engine=2, executableSHA256='a'*64)
        current = {**original, 'engine':3, 'executableSHA256':incoming['cutover']['issuerSHA256']}
        seal = seal_path(driver.root)
        saved = seal.read_bytes()
        seal.unlink()
        [(receipt_id, pin)] = read_legacy_artifact_hashes(driver)['apps'].items()
        proof = fresh.FreshProof('9'*32,str(fresh.uuid.UUID(hex=receipt_id))+'.json',pin,prior,
                                 setup.reference,tuple(volume.identity_at(driver.root)),original['team'])
        store = fresh.FreshFloor(driver.root, volume, key, lambda:proof, lambda:original, lambda:current)
        store.prepare()
        maintenance.place_record(seal,json.loads(saved))
        store.settle()
        return driver, volume, key, setup.reference, current

    def test_first_update_reads_fresh_floor_with_newer_finish(self):
        from installer_initial_floor import initial_settled_floor
        driver, volume, key, reference, current = self._freshly_finished()
        setup = self.fixture.setup
        before = self.fixture_module['FIXTURES']['EnrolledHistoryTests'].snapshot(setup)
        found = initial_settled_floor(driver, volume, key, reference, lambda:current)
        self.assertEqual(found,maintenance.digest((setup.support/fresh.FLOOR).read_bytes()))
        self.assertEqual(self.fixture_module['FIXTURES']['EnrolledHistoryTests'].snapshot(setup),before)
        self.assertFalse((driver.root/'v2').exists())

    def test_first_update_never_repairs_missing_floor_or_ignores_fresh_fence(self):
        from installer_initial_floor import initial_settled_floor
        from installer_fresh import FRESH_ATTEMPT
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        fence = support/FRESH_ATTEMPT
        maintenance.place_record(fence,{'test':'unfinished'})
        with self.assertRaises((ValueError,OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda:current)
        fence.unlink()
        (support/fresh.FLOOR).unlink()
        with self.assertRaises((ValueError,OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda:current)
        self.assertFalse((support/fresh.FLOOR).exists())

    def test_first_update_requires_the_official_issuer_role_on_the_selected_line(self):
        from dataclasses import replace
        from installer_initial_floor import initial_settled_floor
        driver, volume, key, reference, current = self._freshly_finished()
        line = driver.expected_signing
        mismatched = tuple((role, 'invalid.other' if role == 'issuer' else ident)
                           for role, ident in line.identifiers)
        for descriptor in (replace(line, kind='self'), replace(line, identifiers=mismatched)):
            with self.subTest(kind=descriptor.kind):
                driver.expected_signing = descriptor
                with self.assertRaises((ValueError, OSError)):
                    initial_settled_floor(driver, volume, key, reference, lambda:current)

    def test_first_update_wrong_receipt_binding_and_extra_witness_refuse(self):
        from installer_initial_floor import initial_settled_floor
        from installer_enrolled_cutover import derived_key
        driver, volume, key, reference, current = self._freshly_finished()
        folder = driver.root.parent/fresh.WITNESSES
        member, = folder.iterdir()
        other = folder/('8'*32+'.json')
        other.write_bytes(member.read_bytes())
        with self.assertRaises((ValueError,OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda:current)
        other.unlink()
        env = json.loads(member.read_bytes())
        env['body']['settlement']['receiptSHA256'] = '8'*64
        witness_key = derived_key(key,volume,driver.root,reference,'engine-witness-v1')
        env['mac'] = hmac.digest(witness_key,maintenance.canonical(env['body']),'sha256').hex()
        maintenance.replace_record(member,env)
        path = driver.root.parent/fresh.FLOOR
        saved = json.loads(path.read_bytes())
        saved['body']['settledBy'] = maintenance.digest(member.read_bytes())
        signing_key = derived_key(key,volume,driver.root,reference,'engine-floor-v1')
        saved['mac'] = hmac.digest(signing_key,maintenance.canonical(saved['body']),'sha256').hex()
        maintenance.replace_record(path,saved)
        with self.assertRaises((ValueError,OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda:current)


    def _tree(self, root):
        out = {}
        for p in sorted(root.rglob('*')):
            st = p.lstat()
            out[p.relative_to(root)] = (st.st_ino, st.st_mode, st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns,
                           p.read_bytes() if p.is_file() and not p.is_symlink() else None)
        return out

    def _resign(self, path, purpose, key, volume, root, reference, **updates):
        env = json.loads(path.read_bytes())
        env['body'].update(updates)
        k = derived_key(key, volume, root, reference, purpose)
        env['mac'] = hmac.digest(k, maintenance.canonical(env['body']), 'sha256').hex()
        maintenance.replace_record(path, env)
        return path.read_bytes()

    def test_read_only_over_whole_home(self):
        driver, volume, key, reference, current = self._freshly_finished()
        home = self.fixture.setup.home
        before = self._tree(home)
        initial_settled_floor(driver, volume, key, reference, lambda: current)
        self.assertEqual(self._tree(home), before)

    def test_issuer_below_witnessed_engine_refuses(self):
        """A genuine engine-4 witness and floor admit engine 4, and refuse engine 3."""
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        member, = (support/fresh.WITNESSES).iterdir()
        env = json.loads(member.read_bytes())
        issuer = {**env['body']['issuer'], 'engine':4}
        raw = self._resign(member, 'engine-witness-v1', key, volume, driver.root, reference, issuer=issuer)
        self._resign(support/fresh.FLOOR, 'engine-floor-v1', key, volume, driver.root, reference,
                     settledBy=maintenance.digest(raw), floor=4, writer={**issuer})
        self.assertEqual(initial_settled_floor(driver, volume, key, reference, lambda: {**current, 'engine':4}),
                         maintenance.digest((support/fresh.FLOOR).read_bytes()))  # sanity: equal engine admits
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)  # engine 3 < floor 4

    def test_fresh_floor_not_equal_to_witness_engine_refuses(self):
        """Authentic floor settled by the Fresh witness but value 3 (witness 2): raised floor is not the Fresh rule."""
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        self._resign(support/fresh.FLOOR, 'engine-floor-v1', key, volume, driver.root, reference, floor=3)
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_any_update_history_in_v2_refuses(self):
        """A complete v2 namespace holding any entry (here an aborted-attempt-like file) -> refuse; empty v2 admits."""
        driver, volume, key, reference, current = self._freshly_finished()
        base = layout(driver.root, create=True)
        initial_settled_floor(driver, volume, key, reference, lambda: current)  # empty complete v2 still admits
        journal = base/'maintenance-history'/('1'*32+'.json')
        maintenance.place_record(journal, {})
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_floor_settled_by_another_witness_refuses(self):
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        self._resign(support/fresh.FLOOR, 'engine-floor-v1', key, volume, driver.root, reference, settledBy='6'*64)
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_witness_for_other_target_refuses(self):
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        member, = (support/fresh.WITNESSES).iterdir()
        raw = self._resign(member, 'engine-witness-v1', key, volume, driver.root, reference, target='d'*64)
        self._resign(support/fresh.FLOOR, 'engine-floor-v1', key, volume, driver.root, reference, settledBy=maintenance.digest(raw))
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_foreign_floor_scratch_or_witness_scratch_refuses(self):
        """Closed stores: unsafe witness-folder entry or another nonce's floor scratch -> refuse."""
        driver, volume, key, reference, current = self._freshly_finished()
        support = driver.root.parent
        scratch = support/(fresh.FLOOR+'.'+'e'*32+'.tmp-'+'0'*32)
        scratch.touch(mode=0o600)
        scratch.write_bytes(b'x')
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)
        scratch.unlink()
        witness_scratch = support/fresh.WITNESSES/('9'*32+'.tmp-'+'0'*32)
        witness_scratch.symlink_to(support/fresh.FLOOR)
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_cutover_marker_present_refuses(self):
        driver, volume, key, reference, current = self._freshly_finished()
        marker = driver.data/maintenance.MARKER
        maintenance.place_record(marker, {'scope':'probe', 'transaction':'1'*32, 'binding':'2'*64})
        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, lambda: current)

    def test_equal_floor_replaced_during_issuer_observation_refuses(self):
        driver, volume, key, reference, current = self._freshly_finished()
        floor = driver.root.parent/fresh.FLOOR
        original = floor.read_bytes()
        original_identity = volume.identity_at(floor)

        def observe_issuer():
            maintenance.replace_record(floor, json.loads(original))
            self.assertEqual(floor.read_bytes(), original)
            self.assertNotEqual(volume.identity_at(floor), original_identity)
            return current

        with self.assertRaises((ValueError, OSError)):
            initial_settled_floor(driver, volume, key, reference, observe_issuer)


if __name__ == '__main__':
    unittest.main()
