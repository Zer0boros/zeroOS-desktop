"""Two distinct enrolled update transactions across actual APFS remounts, synthetic services only."""
from pathlib import Path
import hashlib
import json
import os
import runpy
import secrets
import sys
import tempfile
import unittest
import uuid

from types import SimpleNamespace
import installer_maintenance_engine as maintenance
import installer_transaction as publication
from installer_production_issuer import InstalledDriver, _authenticated_context
from installer_enrolled_cutover import EnrolledCutover, derived_key, layout
from installer_enrollment import _tag, seal_path, verify_starting_selection
from installer_update_policy import supported_scoped_transition
from installer_volume_identity import _opened_volume, system_data_volume
from qualification import configuration_directory

SCRIPTS = Path(__file__).resolve().parent
Images = runpy.run_path(str(SCRIPTS/'installer-external-root.test.py'))['Images']
test_driver = runpy.run_path(str(SCRIPTS/'installer-maintenance-engine.test.py'))
ROLES = ('inventory', 'runtime', 'viewer', 'controller')


def software_hash(generation):
    return hashlib.sha256(('synthetic software package '+generation).encode()).hexdigest()


def install_object(path, role, generation):
    if role != 'inventory':
        path.mkdir(mode=0o700)
        path = path/'version'
    path.write_text(generation+' '+role)
    path.chmod(0o600)


def verify_object(path, role, generation):
    if role != 'inventory':
        path = path/'version'
    if path.read_text() != generation+' '+role:
        raise ValueError('The synthetic application payload differs from its selected release.')


def setup(home, generation='A'):
    support = home/'Library'/'Application Support'/'zeroOS'
    root = support/'installer-cutover'
    root.mkdir(parents=True,mode=0o700)
    for directory in (home/'data', configuration_directory(home), home/'stage', home/'retained',
                      home/'apps', home/'releases'):
        directory.mkdir(parents=True,mode=0o700)
    for role in ('viewer','controller'):
        install_object(home/'apps'/role,role,generation)
    (home/'data'/'message').write_bytes(b'synthetic work')
    (configuration_directory(home)/'prefs').write_bytes(b'synthetic preferences')
    return root


class GenerationDriver(test_driver['Driver']):
    """Supply known synthetic package bytes, simulated live services and real installer storage."""
    def __init__(self, home, tx, old, new):
        super().__init__(home/'Library'/'Application Support'/'zeroOS'/'installer-cutover')
        self.home, self.tx = home, tx
        self.data, self.config = home/'data', configuration_directory(home)
        self.old_hash, self.new_hash = software_hash(old), software_hash(new)
        self.old_generation, self.new_generation = old, new
        self.incoming = {'releaseID': new}
        helper='1'*64+':'+'2'*40
        self.request=SimpleNamespace(incoming=(None,self.new_hash,helper),previous=(None,self.old_hash,helper),
                                     receipt=str(uuid.UUID(hex=tx))+'.json')
        self.stage, self.prior = home/'stage'/tx, home/'retained'/tx
        self.slots = {role:(home/'apps'/role if role in ('viewer','controller')
                            else home/'releases'/(new+'-'+role)) for role in ROLES}
        self.moves = [publication.Move('retain-'+role,home/'apps'/role,self.prior/role) for role in ('controller','viewer')]
        self.moves.extend(publication.Move('publish-'+role,self.stage/role,self.slots[role]) for role in ROLES)
        self.anchors = [tx,self.old_hash,self.new_hash]

    def stage_candidate(self):
        self.stage.mkdir(mode=0o700)
        self.prior.mkdir(mode=0o700)
        for role in ROLES:
            install_object(self.stage/role,role,self.new_generation)

    def selected_package(self):
        selected = InstalledDriver.selected_package(self)
        if selected == self.new_hash:
            self.verify_candidate()
        else:
            for role in ('viewer','controller'):
                verify_object(self.home/'apps'/role,role,self.old_generation)
        return selected

    def verify_offer(self, target):
        if target != self.new_hash:
            raise ValueError('Unexpected fixture candidate.')
        for role in ROLES:
            verify_object(self.stage/role,role,self.new_generation)

    def verify_candidate(self):
        for role in ROLES:
            verify_object(self.slots[role],role,self.new_generation)

    def verify_retained(self):
        originals = self.app_publication.owned_originals()
        for role in ('viewer','controller'):
            verify_object(originals['retain-'+role],role,self.old_generation)

    def _assert_pair(self, prior):
        if prior != self.prior:
            raise ValueError('Wrong previous fixture package.')
        for role in ('viewer', 'controller'):
            verify_object(self.slots[role], role, self.old_generation)

    def verify_previous(self, plan):
        self.assert_quiet()
        if self.selected_package() != plan.previous:
            raise ValueError('The restored test pair differs from the verified previous package.')

    def check_previous_start(self):
        self.assert_quiet()
        return ()

    def require_custody(self):
        return maintenance.installer_lock(self.root)

    checkpoint = InstalledDriver.checkpoint

    def migrate(self, plan):
        if (plan.previous,plan.target)!=(self.old_hash,self.new_hash):
            raise ValueError('Unrecognized synthetic transition.')
        (self.data/'message').write_text('saved with '+self.new_generation)
        (self.config/'prefs').write_text('selected '+self.new_generation)

    def start_closed(self, plan, stamp):
        service=super().start_closed(plan,stamp)
        self.stamp_path=self.data/('.zeroos-maintenance-door-'+plan.transaction)
        return service

    def release(self):
        if not self.running or not self.allowed:
            raise ValueError('Synthetic service was not ready.')

    def retire(self):
        super().retire()
        (self.config/'last-session.json').write_text(json.dumps({'schemaVersion':1,'state':'clean'}))
        return True


class Consent:
    def __init__(self, plan):
        self.plan=plan
        self.calls=0

    def confirm(self, plan):
        if plan!=self.plan or self.calls:
            raise ValueError('Unexpected confirmation for a disposable update.')
        self.calls+=1
        return hashlib.sha256(maintenance.canonical(['disposable acceptance',plan.__dict__])).hexdigest()


def fixture_plan(driver):
    return maintenance.Plan(driver.tx,driver.old_hash,driver.new_hash,*[digit*64 for digit in '1234ab'],100)


def operation(driver, key, volume, reference):
    InstalledDriver.use_enrolled_records(driver,key,volume,reference)
    _authenticated_context(driver.root/'v2',driver.request,derived_key(key,volume,driver.root,reference,'scope'),
                           {'data':str(driver.data),'config':str(driver.config),'zvid':[False,None]})
    return EnrolledCutover(driver,key,volume,reference)


def enrolled_baseline(root, home, key, volume, generation='A'):
    """Seed an already-enrolled installation using the genuine envelope codec and synthetic key."""
    selected={'maintenance':root, 'data':home/'data','config':configuration_directory(home),
              'releases':home/'releases','applications':home/'apps'}
    body={'format':2,'installed':software_hash(generation),'archive':maintenance.digest(b'synthetic archive'),
          'folders':{name:volume.identity_at(path) for name,path in selected.items()}}
    reference=maintenance.digest(maintenance.canonical(body))
    signed={'enrollment':body,'approval':maintenance.digest(b'synthetic attended enrollment')}
    seal=seal_path(root)
    seal.parent.mkdir(mode=0o700)
    maintenance.place_record(seal,{'body':signed,'mac':_tag(key,signed)})
    return reference


class FailedMigration(GenerationDriver):
    def migrate(self, plan):
        super().migrate(plan)
        raise ValueError('Synthetic candidate failure after publishing its files.')


class RepeatedUpdateTests(unittest.TestCase):
    def test_direct_69200_to_69202_recovery_and_next_transaction(self):
        predecessor = {'buildVersion': '69200', 'productCommit': '21c37e4a03fba749d72d6b9c8f30320e19365e81',
                       'productTree': 'c2923f2a715f8018a86410b715abca10e8cafc74'}
        self.assertTrue(supported_scoped_transition(predecessor, {'buildVersion': '69202'}))

        class PowerLoss(BaseException):
            pass

        class InterruptedJump(GenerationDriver):
            def migrate(self, plan):
                super().migrate(plan)  # Both selected stores now differ from their 69200 contents.
                raise PowerLoss()

        key = secrets.token_bytes(32)
        with tempfile.TemporaryDirectory(prefix='zeroos-enrolled-direct-', dir='/private/tmp') as folder, \
                system_data_volume() as volume:
            home = Path(folder)
            root = setup(home, '69200')
            layout(root, create=True)
            reference = enrolled_baseline(root, home, key, volume, '69200')
            old_apps = {home / 'apps' / role: volume.identity_at(home / 'apps' / role)
                        for role in ('viewer', 'controller')}
            interrupted = InterruptedJump(home, uuid.uuid4().hex, '69200', '69202')
            original = {interrupted.data / 'message': b'synthetic work',
                        interrupted.config / 'prefs': b'synthetic preferences'}
            preserved = {interrupted.data / 'user-file': b'throwaway saved content',
                         interrupted.config / 'user-setting': b'throwaway chosen setting'}
            for path, value in preserved.items():
                path.write_bytes(value)

            interrupted.stage_candidate()
            engine = operation(interrupted, key, volume, reference)
            verify_starting_selection(engine, key, volume, reference)
            plan = fixture_plan(interrupted)
            with self.assertRaises(PowerLoss):
                engine.run(plan, None, Consent(plan))
            self.assertEqual(engine.report(interrupted.tx)['state'], 'apps-swapped')
            interrupted.verify_candidate()
            for path, value in original.items():
                self.assertNotEqual(path.read_bytes(), value)

            # Reconstruct the engine from the original authenticated scope after simulated process loss.
            recovery = GenerationDriver(home, interrupted.tx, '69200', '69202')
            recovery.old_running = False
            InstalledDriver.use_enrolled_records(recovery, key, volume, reference)
            engine = EnrolledCutover(recovery, key, volume, reference)
            self.assertEqual(engine.recover()['state'], 'rolled-back')
            self.assertEqual(recovery.selected_package(), software_hash('69200'))
            for path, identity in old_apps.items():
                self.assertEqual(volume.identity_at(path), identity)
                verify_object(path, path.name, '69200')
            for path, value in {**original, **preserved}.items():
                self.assertEqual(path.read_bytes(), value)

            # The following synthetic package exercises journal continuity only. It grants no future edge.
            for previous, target in [('69200', '69202'), ('69202', 'future-fixture')]:
                driver = GenerationDriver(home, uuid.uuid4().hex, previous, target)
                driver.stage_candidate()
                engine = operation(driver, key, volume, reference)
                verify_starting_selection(engine, key, volume, reference)
                self.assertEqual(driver.selected_package(), software_hash(previous))
                plan = fixture_plan(driver)
                self.assertEqual(engine.run(plan, None, Consent(plan))['state'], 'committed')
                engine.assert_normal_start_allowed()
                self.assertEqual(driver.selected_package(), software_hash(target))
                driver.verify_retained()
                self.assertEqual(engine.report(interrupted.tx)['state'], 'rolled-back')
                for path, value in preserved.items():
                    self.assertEqual(path.read_bytes(), value)

    def test_two_normal_updates_across_remounts(self):
        key=secrets.token_bytes(32)
        tx1,tx2=uuid.uuid4().hex,uuid.uuid4().hex
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-',dir='/private/tmp') as folder:
            first,guard1,guard2=(Images(Path(folder)) for _ in range(3))
            original,reserve1,reserve2=first.create(),guard1.create(),guard2.create()
            with first.attach(original) as home, _opened_volume(first.mount) as volume:
                root=setup(home)
                layout(root,create=True)
                selected=[root,home/'data',configuration_directory(home),home/'releases',home/'apps']
                original_ids=[volume.identity_at(path) for path in selected]
                first_device=root.stat().st_dev
                # This test starts at an enrolled installation. Initial acceptance of legacy
                # evidence, native consent and the protected signing key have separate tests.
                reference=enrolled_baseline(root,home,key,volume)
            with guard1.attach(reserve1) as wrong_home:
                with first.attach(original) as home, _opened_volume(first.mount) as volume:
                    self.assertEqual([volume.identity_at(path) for path in selected],original_ids)
                    second_device=root.stat().st_dev
                    self.assertNotEqual(first_device,second_device)
                    driver=GenerationDriver(home,tx1,'A','B')
                    driver.stage_candidate()
                    engine=operation(driver,key,volume,reference)
                    verify_starting_selection(engine,key,volume,reference)
                    plan=fixture_plan(driver)
                    consent=Consent(plan)
                    self.assertEqual(engine.run(plan,None,consent)['state'],'committed')
                    self.assertEqual(consent.calls,1)
                    self.assertEqual(engine._read(tx1)[0]['reason'],'handoff')
                    driver.verify_candidate()
                    driver.verify_retained()
                    first_receipts={path.relative_to(root):path.read_bytes() for path in
                                    (engine._path(tx1),engine._path(tx1).with_suffix('.scope'),
                                     driver.checkpoint(root,tx1).receipt,driver.receipt)}
                with _opened_volume(guard1.mount) as volume:
                    wrong=setup(wrong_home)
                    layout(wrong,create=True)
                    journal=Path('v2/maintenance-history')/(tx1+'.json')
                    target=wrong/journal
                    target.write_bytes(first_receipts[journal])
                    target.chmod(0o600)
                    tested=GenerationDriver(wrong_home,tx2,'B','C')
                    wrong_engine=operation(tested,key,volume,reference)
                    with self.assertRaises(ValueError):
                        wrong_engine.assert_normal_start_allowed()
                    self.assertEqual(target.read_bytes(),first_receipts[journal])
                with guard2.attach(reserve2), first.attach(original) as home, _opened_volume(first.mount) as volume:
                    self.assertEqual(len({first_device,second_device,root.stat().st_dev}),3)
                    self.assertEqual([volume.identity_at(path) for path in selected],original_ids)
                    failed=FailedMigration(home,uuid.uuid4().hex,'B','failed')
                    failed.stage_candidate()
                    reversing=operation(failed,key,volume,reference)
                    verify_starting_selection(reversing,key,volume,reference)
                    bad_plan=fixture_plan(failed)
                    self.assertEqual(reversing.run(bad_plan,None,Consent(bad_plan))['state'],'rolled-back')
                    proof=failed.checkpoint(root,failed.tx)._load()
                    for name,path in (('data',failed.data),('config',failed.config)):
                        self.assertEqual(proof['slots'][name]['state'],'restored')
                        self.assertEqual(volume.identity_at(path),proof['slots'][name]['snapshotID'])
                        self.assertNotEqual(volume.identity_at(path),proof['slots'][name]['originalID'])
                    driver=GenerationDriver(home,tx2,'B','C')
                    driver.stage_candidate()
                    engine=operation(driver,key,volume,reference)
                    plan=fixture_plan(driver)
                    verify_starting_selection(engine,key,volume,reference)
                    # The restored directory identity is legitimate. A different inode with the
                    # same pathname is not, even if the selected software still matches.
                    kept=home/'original-restored-data'
                    driver.data.rename(kept)
                    driver.data.mkdir(mode=0o700)
                    with self.assertRaises(maintenance.CutoverRefusal):
                        verify_starting_selection(engine,key,volume,reference)
                    self.assertFalse(engine._path(tx2).exists() or driver.receipt.exists())
                    driver.data.rmdir()
                    kept.rename(driver.data)
                    verify_starting_selection(engine,key,volume,reference)
                    # Unknown incomplete prior transaction must stop normal admission before approval.
                    unrecognized=engine._path(uuid.uuid4().hex)
                    maintenance.place_record(unrecognized,{'unrecognized':True})
                    consent=Consent(plan)
                    with self.assertRaises(ValueError):
                        engine.run(plan,None,consent)
                    self.assertEqual(consent.calls,0)
                    self.assertFalse(engine._path(tx2).exists() or driver.receipt.exists() or engine.pending.exists())
                    unrecognized.unlink()
                    self.assertEqual(engine.run(plan,None,consent)['state'],'committed')
                    self.assertEqual(consent.calls,1)
                    engine.assert_normal_start_allowed()
                    self.assertEqual(engine.report(tx1)['state'],'committed')
                    self.assertEqual(engine.report(tx2)['state'],'committed')
                    self.assertFalse(engine.pending.exists() or (driver.data/maintenance.MARKER).exists())
                    self.assertEqual((driver.data/'message').read_text(),'saved with C')
                    self.assertEqual((driver.config/'prefs').read_text(),'selected C')
                    driver.verify_candidate()
                    driver.verify_retained()
                    for role in ('controller','viewer'):
                        verify_object(home/'retained'/tx1/role,role,'A')
                        verify_object(home/'retained'/tx2/role,role,'B')
                    self.assertTrue(all((root/rel).read_bytes() == data for rel,data in first_receipts.items()))
            self.assertFalse(any(os.path.lexists(image.mount) for image in (first,guard1,guard2)))
        print('PASS: two ordinary enrolled updates committed across two APFS remounts.',flush=True)
        print('PASS: authenticated rollback admitted the next update and a replaced selected folder refused.',flush=True)
        print('PASS: first receipts retained, invalid history stopped before consent and foreign volume refused.',flush=True)


if __name__=='__main__':
    if sys.argv[1:]!=['--qualify-enrolled-updates']:
        raise SystemExit('Use the explicit disposable enrolled-update qualification.')
    unittest.main(argv=[sys.argv[0]],verbosity=2)
