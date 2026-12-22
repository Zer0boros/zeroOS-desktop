"""Disposable integration of maintenance, data/configuration checkpoints and app publication."""

from contextlib import contextmanager
import hmac
import json
import os
from pathlib import Path
import runpy
import secrets
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

import installer_checkpoint_set as checkpoints
import installer_maintenance_engine as maintenance
import installer_transaction as publication
from installer_cutover import InstalledPublication
from installer_production_issuer import InstalledCutover, InstalledDriver


SCRIPTS = Path(__file__).parent
app = runpy.run_path(str(SCRIPTS/'installer-publication-remount.test.py'))
engine_fixture = runpy.run_path(str(SCRIPTS/'installer-maintenance-engine.test.py'))
PRIVATE_DIR = maintenance.private_directory
SLOT_ID = checkpoints._identity
SLOT_WALK = checkpoints.walk
WRITE = checkpoints._write
CHECKPOINT_FORMAT = 'zeroos-integrated-checkpoint-fixture/2'


class ScopedCheckpoint(checkpoints.CheckpointSet):
    def __init__(self, driver, transaction):
        self.driver = driver
        self._configure(driver.root, transaction, driver.data, driver.config, installed=False)
        self.history = driver.root/'epoch-checkpoints'/transaction
        self.receipt = self.history/'receipt.json'

    def _decode_record(self, raw):
        return self.driver.checkpoint_body(json.loads(raw))


class FixtureDriver(engine_fixture['Driver']):
    """Grant, services and package contents are synthetic. Checkpoint and slot operations are real."""
    def __init__(self, base, moves, transaction, keys, volume):
        super().__init__(base)
        self.data, self.config = base/'data', base/'config'
        self.volume = volume
        self.old_hash = maintenance.digest(b'previous fixture package')
        self.new_hash = maintenance.digest(b'incoming fixture package')
        self.incoming = {'releaseID': 'synthetic'}
        self.move_receipt = app['SealedReceipt'](base, transaction, keys['publication'])
        self.receipt = self.move_receipt.path
        self.checkpoint_key = keys['checkpoint']
        self.transaction = transaction.hex
        self.moves = moves
        self.anchors = [self.old_hash, self.new_hash, self.transaction]
        self.app_publication = InstalledPublication(self.receipt, moves, self.anchors,
                                                   self.verify_candidate, self.verify_retained)

    def require_custody(self):
        return maintenance.installer_lock(self.root)

    def checkpoint(self, root, transaction):
        if root != self.root or transaction != self.transaction:
            raise ValueError('Unknown fixture transaction.')
        return ScopedCheckpoint(self, transaction)

    def checkpoint_signature(self, body):
        payload = [CHECKPOINT_FORMAT, self.transaction, self.volume.observe(self.root), body]
        return hmac.digest(self.checkpoint_key, app['encoded'](payload), 'sha256').hex()

    def checkpoint_body(self, envelope):
        if (not isinstance(envelope, dict) or set(envelope) != {'format', 'body', 'mac'}
                or envelope['format'] != CHECKPOINT_FORMAT or not isinstance(envelope['mac'], str)
                or not hmac.compare_digest(envelope['mac'], self.checkpoint_signature(envelope['body']))):
            raise ValueError('The checkpoint was not authenticated for this fixture scope.')
        return envelope['body']

    def save_checkpoint(self, path, body):
        expected = self.root/'epoch-checkpoints'/self.transaction/'receipt.json'
        if path != expected:
            raise ValueError('Unexpected checkpoint write.')
        WRITE(path, {'format': CHECKPOINT_FORMAT, 'body': body, 'mac': self.checkpoint_signature(body)})

    def selected_package(self):
        return InstalledDriver.selected_package(self)

    def verify_offer(self, offer):
        if offer != self.new_hash:
            raise ValueError('Unrecognized fixture offer.')

    def verify_candidate(self):
        for role in ('viewer', 'controller'):
            if (self.root/'live'/role/'marker').read_text() != 'publish-'+role:
                raise ValueError('The published synthetic app is incorrect.')

    def verify_retained(self):
        retained = publication.owned_originals(self.receipt, self.moves, anchors=self.anchors)
        if set(retained) != {'retain-controller', 'retain-viewer'}:
            raise ValueError('The synthetic previous app set is incomplete.')
        for name, slot in retained.items():
            if (slot/'marker').read_text() != name:
                raise ValueError('The synthetic retained app bytes changed.')

    def verify_previous(self, plan):
        if plan.previous != self.selected_package():
            raise ValueError('The synthetic previous pair has not been selected.')
        for role in ('viewer', 'controller'):
            if (self.root/'live'/role/'marker').read_text() != 'retain-'+role:
                raise ValueError('The previous synthetic app was not restored.')

    def check_previous_start(self):
        # No service or installed application is launched in this proof.
        return ()


class FixtureCutover(InstalledCutover):
    journal_schema = 2
    marker_scope = 'disposable-integrated-cutover/2'

    def __init__(self, driver, key):
        super().__init__(driver, key)
        self.history = driver.root/'epoch-maintenance'

    def _verify_previous_pair(self, plan):
        # The fixture verifies the two physical marker files without starting a service.
        self.driver.verify_previous(plan)

    def _journal_mac(self, record):
        body = {name: value for name, value in record.items() if name != 'mac'}
        return hmac.digest(self.receipt_key, b'zeroos-fixture-maintenance-v2\0'+maintenance.canonical(body),
                           'sha256').hex()

    def _directory_scope(self):
        return {'data': maintenance.private_directory(self.driver.data),
                'config': maintenance.private_directory(self.driver.config), 'releases': self._release_scope()}

    def _release_scope(self):
        return maintenance.private_directory(self.root/'live')


def closed_scope(base, path):
    if (path != base and base not in path.parents) or path.resolve(strict=True) != path:
        raise ValueError('A fixture path left the selected private root.')


@contextmanager
def composition(mount, base, moves, transaction, keys):
    # The already qualified app fixture verifies the generated image path and bounds every publication slot.
    receipt = app['SealedReceipt'](base, transaction, keys['publication'])
    with receipt.opened(moves):
        fd = os.open(mount, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            volume = app['OpenVolume'](fd)
            device = os.fstat(fd).st_dev
            driver = FixtureDriver(base, moves, transaction, keys, volume)

            def durable_directory(path):
                closed_scope(base, path)
                prior = PRIVATE_DIR(path)
                stable = volume.observe(path)
                if prior != [device, stable[1]]:
                    raise ValueError('The opened maintenance directory changed.')
                return stable

            def checkpoint_id(path, *, private=False):
                closed_scope(base, path)
                observed = SLOT_ID(path, private=private)
                stable = volume.observe(path)
                if observed != stable:
                    raise ValueError('The selected checkpoint directory changed.')
                return stable

            def stat_id(item):
                if item.st_dev != device:
                    raise ValueError('A fixture object is on another disk.')
                return [volume.uuid, item.st_ino]

            def walk(tree, *, identities=None, **kwargs):
                # Keep the real walker's descriptor checks and transient IDs on this mount.
                current = {}
                for role, selected in (identities or {}).items():
                    if selected is not None:
                        if selected[0] != volume.uuid:
                            raise ValueError('The checkpoint walk belongs to a different volume.')
                        current[role] = [device, selected[1]]
                return SLOT_WALK(tree, identities=current, **kwargs)

            with (patch.object(maintenance, 'private_directory', durable_directory),
                  patch.multiple(checkpoints, _identity=checkpoint_id, _stat_id=stat_id,
                                 _write=driver.save_checkpoint, walk=walk)):
                yield FixtureCutover(driver, keys['journal']), driver
        finally:
            os.close(fd)


class FixtureConsent:
    def __init__(self, approved_plan, nonce):
        self.approved = approved_plan
        self.nonce = nonce

    def confirm(self, plan):
        if self.approved != plan:
            raise ValueError('Only this isolated fixture plan is authorized.')
        return hmac.digest(self.nonce, b'fixture-approval\0'+maintenance.canonical(plan.__dict__), 'sha256').hex()


class CombinedRemountTests(unittest.TestCase):
    def test_fresh_three_record_recovery(self):
        if os.getuid() == 0 or sys.platform != 'darwin':
            self.fail('This opt-in fixture requires non-root macOS.')
        transaction = uuid.uuid4()
        keys = {name: secrets.token_bytes(32) for name in ('journal', 'checkpoint', 'publication', 'consent')}
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            primary, spare = (app['Images'](Path(folder)) for _ in range(2))
            chosen, other = primary.create(), spare.create()
            with primary.attach(chosen) as data:
                base, moves = app['fixture_layout'](data, True)
                base.chmod(0o700)
                for directory in ('data', 'config'):
                    (base/directory).mkdir(mode=0o700)
                engine_fixture['file'](base/'data'/'message', b'original data')
                engine_fixture['file'](base/'config'/'prefs', b'original settings')
                originals = [move.source.stat().st_ino for move in moves]
                with composition(primary.mount, base, moves, transaction, keys) as (engine, driver):
                    plan = maintenance.Plan(transaction.hex, driver.old_hash, driver.new_hash,
                                            *[digit*64 for digit in '1234ab'], 100)
                    driver.fault = 'migration-crash'
                    with self.assertRaises(engine_fixture['Interrupted']):
                        engine.run(plan, None, FixtureConsent(plan, keys['consent']))
                    self.assertEqual(engine.report(transaction.hex)['state'], 'apps-swapped')
                    self.assertTrue(engine.pending.is_file() and (driver.data/maintenance.MARKER).is_file())
                    driver.verify_candidate()
                    self.assertEqual((driver.data/'message').read_bytes(), b'candidate migration')
                    self.assertEqual((driver.config/'prefs').read_bytes(), b'new config')
                    journal_path = engine._path(transaction.hex)
                    checkpoint_path = driver.checkpoint(base, transaction.hex).receipt
                    originals_cp = checkpoint_path.read_bytes()
                    original_journal = journal_path.read_bytes()
                    previous_device = base.stat().st_dev
                    dataset = json.loads(original_journal)
                    self.assertEqual(dataset['schema'], 2)
                    self.assertEqual(dataset['root'], driver.volume.observe(base))
                    self.assertEqual(set(dataset['scope']), {'data', 'config', 'releases'})
            with spare.attach(other), primary.attach(chosen) as data:
                base, moves = app['fixture_layout'](data, False)
                self.assertNotEqual(base.stat().st_dev, previous_device)
                with composition(primary.mount, base, moves, transaction, keys) as (engine, driver):
                    def assert_failed_work_preserved():
                        driver.verify_candidate()
                        self.assertEqual((driver.data/'message').read_bytes(), b'candidate migration')
                        self.assertEqual((driver.config/'prefs').read_bytes(), b'new config')
                        self.assertTrue(engine.pending.is_file() and (driver.data/maintenance.MARKER).is_file())

                    # Legacy readers retain their strict format checks.
                    with patch.object(engine, 'journal_schema', 1), self.assertRaises(ValueError):
                        engine._read(transaction.hex)
                    checkpoint = driver.checkpoint(base, transaction.hex)
                    with patch.object(checkpoint, '_decode_record', json.loads), self.assertRaises(ValueError):
                        checkpoint._load()
                    for edition in ('tampered', 'legacy'):
                        changed = json.loads(original_journal)
                        if edition == 'legacy':
                            changed['schema'] = 1
                        else:
                            changed['scope']['data'][1] += 1
                        WRITE(journal_path, changed)
                        with self.assertRaises(ValueError):
                            engine.recover(transaction.hex)
                        assert_failed_work_preserved()
                    journal_path.write_bytes(original_journal)
                    for edition in ('tampered', 'legacy'):
                        changed = json.loads(originals_cp)
                        if edition == 'legacy':
                            changed = changed['body']
                        else:
                            changed['body']['slots']['config']['originalID'][1] += 1
                        WRITE(checkpoint_path, changed)
                        with self.assertRaises(ValueError):
                            engine.recover(transaction.hex)
                        assert_failed_work_preserved()
                    checkpoint_path.write_bytes(originals_cp)
                    result = engine.recover(transaction.hex)
                    self.assertEqual(result['state'], 'rolled-back')
                    self.assertEqual(result['events'][-5:],
                                     ['rollback-started','data-restored','apps-restored','old-verified','rolled-back'])
                    self.assertEqual((driver.data/'message').read_bytes(), b'original data')
                    self.assertEqual((driver.config/'prefs').read_bytes(), b'original settings')
                    sealed_slots = checkpoint._load()['slots']
                    for role, location in (('data', driver.data), ('config', driver.config)):
                        self.assertEqual(sealed_slots[role]['state'], 'restored')
                        self.assertEqual(driver.volume.observe(location), sealed_slots[role]['snapshotID'])
                        self.assertEqual(driver.volume.observe(checkpoint._operation(role)/'failed'),
                                         sealed_slots[role]['originalID'])
                    self.assertEqual((checkpoint._operation('data')/'failed'/'message').read_bytes(), b'candidate migration')
                    self.assertEqual((checkpoint._operation('config')/'failed'/'prefs').read_bytes(), b'new config')
                    self.assertEqual([move.source.stat().st_ino for move in moves], originals)
                    driver.verify_previous(plan)
                    self.assertEqual(publication.report(driver.receipt)['reversed'], 6)
                    self.assertFalse(os.path.lexists(engine.pending) or os.path.lexists(driver.data/maintenance.MARKER))
                    sealed = [path.read_bytes() for path in (journal_path, checkpoint_path, driver.receipt)]
                    with patch.object(publication, 'rename_excl', side_effect=AssertionError('repeat publication')):
                        self.assertEqual(engine.recover(transaction.hex), result)
                    self.assertEqual(sealed, [path.read_bytes() for path in (journal_path, checkpoint_path, driver.receipt)])
            self.assertFalse(os.path.lexists(primary.mount) or os.path.lexists(spare.mount))
        print('PASS: remounted journal recovered both selected stores and six publication moves.', flush=True)
        print('PASS: authenticated refusals kept both stores and apps intact.', flush=True)


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-integrated-remount']:
        raise SystemExit('Run only the explicitly selected integrated APFS qualification.')
    unittest.main(argv=[sys.argv[0], '-v'])
