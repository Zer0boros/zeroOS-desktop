"""Enrolled post-success housekeeping with synthetic sealed slots; never capture or restore personal data."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import shutil
import unittest
import uuid
from unittest.mock import patch

import installer_maintenance_engine as maintenance
import installer_checkpoint_expiry as expiry
import installer_release_payloads as payloads
import installer_production_issuer as issuer
import installer_transaction as publication
from installer_checkpoint_set import CheckpointSet
from installer_checkpoint_walk import walk
from installer_cutover import SignedUpdateRequest
import native_installation as native
from rollback_kit import inventory


def sha(data):
    return hashlib.sha256(data).hexdigest()


from installer_retention import EnrolledHistory, _write_register
from installer_enrollment import _tag, seal_path, verify_starting_selection
from installer_enrolled_cutover import EnrolledCutover, derived_key, layout
from installer_volume_identity import system_data_volume
from contextlib import ExitStack

class ProspectiveExpiry(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.home = self.base/'account'
        self.apps = self.base/'Applications'
        self.support = self.home/native.SUPPORT
        self.root = self.support/'installer-cutover'
        self.data = self.home/'synthetic-data'
        self.config = self.home/'synthetic-config'
        self.packages = {}
        self.manifests = {}
        self.key = os.urandom(32)
        self.selection = dict(data=str(self.data),config=str(self.config),zvid=[False,None])
        for folder in (self.root,self.support/'installer-history',self.support/'releases',
                       self.root/'maintenance-history',self.root/'checkpoints',self.apps,self.data,self.config):
            folder.mkdir(mode=0o700,parents=True,exist_ok=True)
        stack=ExitStack();self.addCleanup(stack.close)
        self.volume=stack.enter_context(system_data_volume())
        layout(self.root,create=True)
        folders={'maintenance':self.root,'data':self.data,'config':self.config,
                 'applications':self.apps,'releases':self.support/'releases'}
        enrollment={'format':2,'installed':sha(b'1'),'archive':sha(b'fixture legacy'),
                    'folders':{key:self.volume.identity_at(folder) for key,folder in folders.items()}}
        signed={'enrollment':enrollment,'approval':sha(b'fixture attended consent')}
        seal=seal_path(self.root)
        seal.parent.mkdir(mode=0o700,exist_ok=True)
        maintenance.place_record(seal,{'body':signed,'mac':_tag(self.key,signed)})
        self.reference=sha(maintenance.canonical(enrollment))
        for name in ('1','2','3','4','5'):
            package = self.home/'kept-packages'/('package-'+name)
            for leaf in native.APPS:
                app=package/leaf
                app.mkdir(mode=0o700,parents=True)
                (app/'fixture').write_text(name+leaf)
            digest=sha(name.encode())
            self.packages[digest]=(package,digest,sha((name+'-helper').encode())+':'+('1'*40))
            slots=native.targets(self.apps,self.home,name)
            slots['runtime'].mkdir(mode=0o700)
            for folder in payloads.TREES:
                path = slots['runtime']/folder
                path.mkdir()
                (path/'reader').write_text(name)
            slots['inventory'].write_text(json.dumps({'files':inventory(slots['runtime'])}))
            shutil.copytree(slots['runtime'],package/'release')
            shutil.copyfile(slots['inventory'],package/'inventory.json')
            self.manifests[digest]={'releaseID':name,'runtimeInventorySha256':native.sha(slots['inventory']),
                'apps':{app:inventory(package/app) for app in native.APPS},'localSigning':{'fixture':True}}
        self.drivers=[]
        # OS package signatures and process-off observation use fixture equivalents. The issuer still checks
        # publication custody, bundle inventories, authenticated scopes/journals, and both real throwaway trees.
        def open_package(entry):
            if self.packages[entry[1]]!=entry:raise ValueError('package unavailable')
            name=self.manifests[entry[1]]['releaseID']
            package,_,_=entry
            manifest=self.manifests[entry[1]]
            if (any(inventory(package/app)!=expected for app,expected in manifest['apps'].items()) or
                    native.sha(package/'inventory.json')!=manifest['runtimeInventorySha256']):
                raise ValueError('Signed fixture package contents changed')
            native.immutable_runtime(package/'release',package/'inventory.json')
            return manifest
        self.addCleanup(patch.stopall)
        patch.object(issuer.installer_apply,'_open_package',side_effect=open_package).start()
        patch('local_signing.verify_signed',return_value=None).start()
        patch.object(issuer.InstalledDriver,'verify_candidate',side_effect=self.verify_live).start()

        original_verify=EnrolledHistory.verify
        def verify_fixture(view, step, path):
            if step in ('retain-controller','retain-viewer'):
                app = 'zeroOS.app' if step == 'retain-controller' else 'ZER0.app'
                assert any(inventory(path) == package['apps'][app] for package in self.manifests.values())
                return
            return original_verify(view, step, path)
        patch.object(EnrolledHistory,'verify',verify_fixture).start()
        patch.object(issuer.InstalledDriver,'assert_quiet',return_value=True).start()
        self.advance('1', '2', seed=True)
        # Software retention predates the prospective data policy. Register the first software
        # generation through its existing writer without classifying this legacy private pair.
        payloads.after_commit(self.view)

    def advance(self, before, after, seed=False):
        self.update(before, after)
        self.view=EnrolledHistory(self.engine,self.key,self.volume,self.reference,self.apps,self.home)
        if seed:
            self.view.retention.mkdir(mode=0o700)
            self.register={'schema':1,'version':1,'enrollment':self.reference,'initializedBy':self.current.tx,
                           'pinned':[sha(b'1')],'holds':[]}
            _write_register(self.view,self.register)
        return self.current

    def housekeeping(self, fault=None):
        d=self.current
        result={'state':'committed','reason':'handoff','stamped':True,'transaction':d.tx}
        if fault is not None:
            summary=payloads.after_commit(self.view,completed=result,fault=fault)
        else:
            summary=payloads.post_success(self.engine,self.key,self.volume,self.reference,self.apps,self.home,result)
        self.assertIn('checkpointRetention',summary,summary)
        return summary['checkpointRetention']

    def operations(self,driver):
        cp=driver.checkpoint(self.root,driver.tx)
        return [cp._operation(role) for role in ('data','config')]

    def intact(self, driver):
        self.assertTrue(all((p/'snapshot'/'value').is_file() and not (p/expiry.PARKED).exists() for p in self.operations(driver)))

    def gone(self, driver):
        self.assertTrue(all(p.is_dir() and (p/'manifest').is_dir() and not (p/'snapshot').exists()
                            and not (p/expiry.PARKED).exists() for p in self.operations(driver)))

    def verify_live(self):
        for app in native.APPS:
            if inventory(self.apps/app)!=self.current.incoming['apps'][app]:raise ValueError('live pair changed')

    def update(self,before,after):
        prior=sha(before.encode()); target=sha(after.encode())
        tx=uuid.UUID(int=int(before))
        req=SignedUpdateRequest('update',str(tx)+'.json',self.packages[target],self.packages[prior])
        selected=issuer._authenticated_context(layout(self.root),req,derived_key(self.key,self.volume,self.root,self.reference,'scope'),self.selection)
        driver=issuer.InstalledDriver(req,self.home,self.apps,self.manifests[target],self.manifests[prior],selected,None,self.key)
        driver.held=('synthetic-custody',)
        driver.use_enrolled_records(self.key,self.volume,self.reference)
        engine=EnrolledCutover(driver,self.key,self.volume,self.reference)
        verify_starting_selection(engine,self.key,self.volume,self.reference)
        self.drivers.append(driver)
        for role,app in [('controller','zeroOS.app'),('viewer','ZER0.app')]:
            if not driver.slots[role].exists():shutil.copytree(self.packages[prior][0]/app,driver.slots[role])
            shutil.copytree(self.packages[target][0]/app,driver.staged[role])
        driver.staged['runtime'].parent.mkdir(parents=True)
        for role in ('runtime','inventory'):driver.slots[role].rename(driver.staged[role])
        driver.retained.mkdir(mode=0o700)
        publication.begin(driver.receipt,driver.moves,anchors=driver.anchors,records=driver.records.publication(driver.moves))
        publication.publish_closed(driver.receipt,driver.moves,anchors=driver.anchors,records=driver.records.publication(driver.moves))
        publication.commit_checked(driver.receipt,driver.moves,anchors=driver.anchors,records=driver.records.publication(driver.moves))
        cp=driver.checkpoint(self.root,driver.tx)
        cp.history.mkdir(mode=0o700)
        sealed={}
        witness={'trust':sha(b'trust'),'vpn':sha(b'vpn')}
        for role,live in cp.locations.items():
            operation=cp._operation(role)
            snapshot=operation/'snapshot';manifest=operation/'manifest'
            operation.mkdir(mode=0o700);snapshot.mkdir(mode=0o700);manifest.mkdir(mode=0o700)
            (snapshot/'value').write_text(before+role)
            sub=snapshot/'nested';sub.mkdir();(sub/'second').write_text('unique subset '+before+role)
            with tempfile.TemporaryDirectory(dir=self.base) as scratch:
                proof=walk(snapshot,scratch=Path(scratch),manifest=manifest)
            sealed[role]={'live':cp._label(live),'operation':cp._label(operation),
                'parentID':cp.storage.identity(live.parent),'operationID':cp.storage.identity(operation),'originalID':cp.storage.identity(live),
                'snapshotID':cp.storage.identity(snapshot),'proof':proof,'state':'sealed'}
        cp.storage.write(cp.receipt,dict(schema=1,transaction=driver.tx,root=cp.root_id,witness=witness,slots=sealed))
        scope=engine._directory_scope()
        plan=maintenance.Plan(driver.tx,prior,target,*([sha(b'facts')]*6),0)
        approval=sha(b'approval');stamp=os.urandom(32);stamp_pin=sha(stamp)
        maintenance.place_record(engine._path(driver.tx),self.journal(engine,plan,scope,cp,approval,stamp_pin))
        engine._stamp_path(plan).write_bytes(stamp)
        engine._stamp_path(plan).chmod(0o600)
        if before=='1':self.older=driver
        self.current=driver;self.engine=engine

    def journal(self,engine,plan,scope,cp,approval,stamp):
        row=dict(schema=engine.journal_schema,approval=approval,stamp=stamp,plan=plan.__dict__,root=cp.root_id,
                 scope=scope,events=list(maintenance.FORWARD),reason='handoff',checkpoint=cp.binding(originals=scope))
        row['binding']=maintenance.digest(maintenance.canonical([row['plan'],cp.root_id,approval,stamp]))
        row['mac']=engine._journal_mac(row)
        return row


    def test_existing_checkpoint_inventory_requires_the_exact_saved_bytes(self):
        folder = self.base/'inventory-reuse'
        folder.mkdir(mode=0o700)
        sets = {role: {'.': {'bytes': 1}} for role in expiry.ROLES}
        pin = expiry._save_inventory(None, folder, sets)
        file = folder/('inventory-'+pin)
        raw = file.read_bytes()
        file.write_bytes(b'?'*len(raw))
        with self.assertRaisesRegex(expiry.RetentionHold, 'checkpoint-inventory-changed'):
            expiry._save_inventory(None, folder, sets)
        self.assertEqual(file.read_bytes(), b'?'*len(raw))

    def test_prospective_pair_retires_both_old_roles_with_latest_and_historical_pairs_intact(self):
        with patch.object(CheckpointSet,'prepare',side_effect=AssertionError('no backup')), patch.object(CheckpointSet,'restore',side_effect=AssertionError('no restore')):
            historic=self.current
            B=self.advance('2','3');self.assertEqual(self.housekeeping()['retiredPairs'],0)
            C=self.advance('3','4');r=self.housekeeping()
            self.assertEqual(r,{'retiredPairs':1,'held':[],'latestKept':True})
            self.gone(B);self.intact(C);self.intact(historic)
            D=self.advance('4','5');self.assertEqual(self.housekeeping()['retiredPairs'],1)
            self.gone(B);self.gone(C);self.intact(D);self.intact(historic)
            for expired in (B,C):
                job=self.root/'prospective-checkpoint-retention-v1'/expired.tx
                self.assertEqual(set(os.listdir(job)),{'birth.json','intent.json'})
            print('PASS: both obsolete marked snapshot roles and their quarantines are absent, latest and historical pairs are intact, and the next enrolled handoff succeeded.')

    def test_latest_apps_and_checkpoint_survive_until_next_verified_handoff(self):
        def recovery_set(driver):
            roots = [driver.retained / app for app in native.APPS]
            roots.extend(path / 'snapshot' for path in self.operations(driver))
            return [(self.volume.identity_at(folder), inventory(folder)) for folder in roots]

        previous = self.advance('2', '3')
        protected = recovery_set(previous)
        self.assertEqual(self.housekeeping()['retiredPairs'], 0)
        self.assertEqual(recovery_set(previous), protected)

        successor = self.advance('3', '4')
        newer_set = recovery_set(successor)
        row, plan = self.engine._read(successor.tx)
        result = dict(state='committed', reason='handoff', stamped=True, transaction=successor.tx)
        def attempt():
            return payloads.post_success(self.engine, self.key, self.volume, self.reference,
                                         self.apps, self.home, result)

        # Even a successful-looking result cannot outrank the real pending marker or missing open stamp.
        maintenance.place_record(self.engine.pending, self.engine._marker(row))
        self.assertIn('hold', attempt())
        self.assertEqual(recovery_set(previous), protected)
        self.engine.pending.unlink()
        stamp = self.engine._stamp_path(plan)
        saved = stamp.with_suffix('.fixture')
        stamp.rename(saved)
        self.assertIn('hold', attempt())
        self.assertEqual(recovery_set(previous), protected)
        saved.rename(stamp)

        self.assertEqual(self.housekeeping()['retiredPairs'], 1)
        self.gone(previous)
        self.assertEqual(recovery_set(successor), newer_set)

    def test_manual_hold_old_content_replacement_and_latest_damage(self):
        B=self.advance('2','3');self.housekeeping()
        C=self.advance('3','4')
        self.register['holds']=[sha(b'2')];_write_register(self.view,self.register)
        self.assertEqual(self.housekeeping()['retiredPairs'],0); self.intact(B)
        self.assertTrue((self.operations(C)[1]/'snapshot'/'value').is_file())
        # A separate temporary source supports removal of the hold only in this negative-control fixture.
        self.register['holds']=[];_write_register(self.view,self.register)
        latest=self.operations(C)[1]/'snapshot'/'value';latest.write_text('4config')
        self.assertEqual(self.housekeeping()['retiredPairs'],0);self.intact(B)


    def test_partial_quarantine_and_changed_surviving_bytes(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        class Interrupt(BaseException): pass
        def interrupt(tag):
            if tag=='removed-entry': raise Interrupt()
        with self.assertRaises(Interrupt):self.housekeeping(interrupt)
        files=[p/expiry.PARKED/'value' for p in self.operations(B)]
        changed=next(p for p in files if p.exists())
        before=changed.read_bytes();changed.write_bytes(b'X'*len(before))
        r=self.housekeeping()
        self.assertEqual(r['retiredPairs'],0);self.assertEqual(changed.read_bytes(),b'X'*len(before));self.intact(C)

    def test_crash_after_each_role_moves_and_after_first_role_is_gone(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        class Interrupt(BaseException): pass
        for phase in ('parked-data','parked-config','purge','starting-data','removed-data','starting-config','removed-config'):
            def stop(tag):
                if tag==phase: raise Interrupt()
            with self.assertRaises(Interrupt):self.housekeeping(stop)
            self.intact(C)
        self.assertEqual(self.housekeeping()['retiredPairs'],1);self.gone(B);self.intact(C)

    def test_replayed_parked_names_are_flushed_before_advancing(self):
        B=self.advance('2','3');self.housekeeping();self.advance('3','4')
        config=self.operations(B)[1]
        original=os.fsync
        class Interrupt(BaseException): pass
        def fail_park_flush(fd):
            if os.path.samestat(os.fstat(fd),config.stat()) and (config/expiry.PARKED).is_dir():
                raise Interrupt()
            return original(fd)
        with patch.object(os,'fsync',side_effect=fail_park_flush), self.assertRaises(Interrupt):
            self.housekeeping()
        job=self.root/'prospective-checkpoint-retention-v1'/B.tx
        self.assertEqual(expiry._read(self.view,job/'intent.json')['phase'],'park')
        observations=[]
        def register_flush(fd):
            if os.path.samestat(os.fstat(fd),config.stat()) and (config/expiry.PARKED).is_dir():
                observations.append(expiry._read(self.view,job/'intent.json')['phase'])
            return original(fd)
        with patch.object(os,'fsync',side_effect=register_flush):
            self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.assertIn('park',observations)

    def test_frozen_modules_are_in_the_shipped_signed_issuer(self):
        import ast,base64,io,runpy,zipfile
        scripts=Path(__file__).resolve().parent
        package=runpy.run_path(str(scripts/'installer-entry-build.py'))['_payload'](scripts.parent,qualification=False)
        content=next(line[5:] for line in package.splitlines() if line.startswith('DATA='))
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(ast.literal_eval(content)))) as archive:
            for name in ('installer_checkpoint_retire_files','installer_checkpoint_expiry','installer_release_payloads'):
                self.assertEqual(archive.read(name+'.py'),(scripts/(name+'.py')).read_bytes())
            issuer=archive.read('installer_production_issuer.py')
            self.assertIn(b'from installer_release_payloads import post_success',issuer)
    def test_old_package_change_holds_matching_private_pair_until_software_is_retired(self):
        B=self.advance('2','3');self.housekeeping()
        C=self.advance('3','4')
        file=self.packages[sha(b'2')][0]/'release'/'runtime'/'reader'
        before=file.read_bytes()
        file.write_bytes(b'X'*len(before))
        result=self.housekeeping()
        self.intact(B);self.intact(C)
        self.assertEqual(result['retiredPairs'],0)
        file.write_bytes(before)
        self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.gone(B);self.intact(C)

    def test_missing_package_after_prior_terminal_software_receipt_holds_until_it_returns(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        class Interrupt(BaseException): pass
        def halt(stage):
            if stage=='retire-complete': raise Interrupt()
        with self.assertRaises(Interrupt):self.housekeeping(halt)
        software=self.view.retention/'used-releases'/self.older.tx
        self.assertEqual(payloads.verify_record(self.view,software/payloads.RETIRED_RECORD)['phase'],'retired')
        self.intact(B)
        packaged=self.packages[sha(b'2')][0]
        parked=packaged.with_name('unavailable-for-now')
        packaged.rename(parked)
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        self.intact(B);self.intact(C)
        parked.rename(packaged)
        self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.gone(B);self.intact(C)

    def test_changed_package_between_parking_and_purge_preserves_all_private_bytes(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        file=self.packages[sha(b'2')][0]/'release'/'runtime'/'reader'
        original=file.read_bytes()
        def change_after_parking(stage):
            if stage=='purge':
                file.write_bytes(b'x'*len(original))
        result=self.housekeeping(change_after_parking)
        self.assertEqual(result['retiredPairs'],0)
        for op in self.operations(B):
            self.assertTrue((op/expiry.PARKED/'value').is_file())
            self.assertTrue((op/expiry.PARKED/'nested'/'second').is_file())
        file.write_bytes(original)
        self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.gone(B);self.intact(C)

    def test_incomplete_or_unrelated_software_receipt_cannot_retire_private_pair(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        class Interrupt(BaseException): pass
        def halt(stage):
            if stage=='retire-moved': raise Interrupt()
        with self.assertRaises(Interrupt):self.housekeeping(halt)
        software=self.view.retention/'used-releases'/self.older.tx
        self.assertEqual(payloads.verify_record(self.view,software/payloads.RETIRED_RECORD)['phase'],'deleting')
        self.intact(B);self.intact(C)
        # Finish only the first writer and obtain a second authentic terminal receipt.
        payloads.after_commit(self.view)
        # Give C its own birth marker before advancing. An interrupted hook alone cannot issue one.
        self.register['holds']=[sha(b'2')];_write_register(self.view,self.register)
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        self.register['holds']=[];_write_register(self.view,self.register)
        self.advance('4','5')
        payloads.after_commit(self.view)
        first=software/payloads.RETIRED_RECORD
        other=self.view.retention/'used-releases'/B.tx/payloads.RETIRED_RECORD
        first_bytes=first.read_bytes()
        first.write_bytes(other.read_bytes())
        result=dict(state='committed',reason='handoff',stamped=True,transaction=self.current.tx)
        held=payloads.post_success(self.engine,self.key,self.volume,self.reference,self.apps,self.home,result)
        self.assertTrue('hold' in held or held.get('checkpointRetention',{}).get('held'))
        self.intact(B)
        first.write_bytes(first_bytes)
        self.assertEqual(self.housekeeping()['retiredPairs'],2)
        self.gone(B);self.gone(C);self.intact(self.current)

    def test_absent_final_slot_after_failed_flush_is_refreshed_before_done(self):
        B=self.advance('2','3');self.housekeeping();self.advance('3','4')
        config=self.operations(B)[1]
        original=os.fsync
        class Interrupt(BaseException): pass
        def fail_directory(fd):
            if os.path.samestat(os.fstat(fd),config.stat()) and set(os.listdir(fd))=={'manifest'}:
                raise Interrupt()
            return original(fd)
        with patch.object(os,'fsync',side_effect=fail_directory), self.assertRaises(Interrupt):
            self.housekeeping()
        job=self.root/'prospective-checkpoint-retention-v1'/B.tx
        self.assertEqual(expiry._read(self.view,job/'intent.json')['phase'],'purge')
        observed=[]
        def register_flush(fd):
            if os.path.samestat(os.fstat(fd),config.stat()):
                observed.append(expiry._read(self.view,job/'intent.json')['phase'])
            return original(fd)
        with patch.object(os,'fsync',side_effect=register_flush):
            self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.assertIn('purge',observed)
        self.assertEqual(expiry._read(self.view,job/'intent.json')['phase'],'done')

    def test_unstarted_role_absence_cannot_count_or_remove_survivors(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        class Interrupt(BaseException): pass
        def cut(stage):
            if stage=='purge': raise Interrupt()
        with self.assertRaises(Interrupt):self.housekeeping(cut)
        old_data,old_config=self.operations(B)
        (old_config/expiry.PARKED).rename(old_config/'outside-intent')
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        self.assertTrue((old_config/'outside-intent'/'value').is_file())
        self.assertTrue((old_data/expiry.PARKED/'value').is_file())
        self.intact(C)

    def test_equal_size_old_change_and_replacement_stop_before_any_park(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        data,config=self.operations(B)
        changed=data/'snapshot'/'value'
        old_stat=changed.stat()
        original=changed.read_bytes()
        changed.write_bytes(b'X'*len(original))
        self.assertEqual(self.housekeeping()['retiredPairs'],0);self.intact(B);self.intact(C)
        self.assertEqual(changed.read_bytes(),b'X'*len(original))
        changed.write_bytes(original)
        os.utime(changed,ns=(old_stat.st_atime_ns,old_stat.st_mtime_ns))
        (config/'snapshot').rename(self.base/'displaced-role')
        (config/'snapshot').mkdir(mode=0o700)
        (config/'snapshot'/'value').write_bytes(b'unrelated-test-sentinel')
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        self.assertTrue((data/'snapshot'/'value').is_file())
        self.assertEqual((config/'snapshot'/'value').read_bytes(),b'unrelated-test-sentinel')
        self.assertTrue((self.base/'displaced-role'/'value').is_file())

    def test_legacy_unknown_and_explicit_hold_override_only_their_set(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        self.register['holds']=[sha(b'2')];_write_register(self.view,self.register)
        self.housekeeping();D=self.advance('4','5')
        self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.gone(C);self.intact(B);self.intact(D);self.intact(self.older)

    def test_stale_result_cannot_create_or_retire_any_checkpoint(self):
        B=self.advance('2','3')
        for state,reason,stamped,tx in [('committed','handoff',True,self.older.tx),
                                       ('rolled-back','recovery',True,B.tx),
                                       ('committed','handoff',False,B.tx)]:
            result=dict(state=state,reason=reason,stamped=stamped,transaction=tx)
            output=payloads.post_success(self.engine,self.key,self.volume,self.reference,self.apps,self.home,result)
            self.assertEqual(output,{'hold':'update-not-committed'})
            self.assertFalse((self.root/'prospective-checkpoint-retention-v1').exists())
        self.intact(B);self.intact(self.older)

    def test_copied_marker_is_untrusted_and_old_receipts_remain_identical(self):
        B=self.advance('2','3');self.housekeeping();C=self.advance('3','4')
        cp=B.checkpoint(self.root,B.tx)
        history_before=[p.read_bytes() for p in [cp.receipt,self.engine._path(B.tx),B.receipt]]
        top=self.root/'prospective-checkpoint-retention-v1'
        self.register['holds']=[sha(b'2')];_write_register(self.view,self.register)
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        true_birth=top/B.tx/'birth.json'
        original=true_birth.read_bytes()
        true_birth.write_bytes((top/C.tx/'birth.json').read_bytes())
        self.register['holds']=[];_write_register(self.view,self.register)
        self.assertEqual(self.housekeeping()['retiredPairs'],0)
        self.intact(B);self.intact(C)
        true_birth.write_bytes(original)
        self.assertEqual(self.housekeeping()['retiredPairs'],1)
        self.gone(B);self.intact(C);self.intact(self.older)
        self.assertEqual([p.read_bytes() for p in [cp.receipt,self.engine._path(B.tx),B.receipt]],history_before)

if __name__=='__main__':
    unittest.main()
