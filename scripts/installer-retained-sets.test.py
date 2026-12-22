"""Complete-set inspection using synthetic, existing slots. No capture, restore or cleanup."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
import uuid
from unittest.mock import patch

import installer_maintenance_engine as maintenance
import installer_retained_sets as retention
import installer_production_issuer as issuer
import installer_transaction as publication
from installer_checkpoint_set import CheckpointSet, _identity
from installer_checkpoint_walk import walk
from installer_cutover import SignedUpdateRequest
import native_installation as native
from rollback_kit import inventory


def sha(data):
    return hashlib.sha256(data).hexdigest()


class CompleteSets(unittest.TestCase):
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
        for name in ('1','2','3'):
            package = self.base/('package-'+name)
            for leaf in native.APPS:
                app=package/leaf
                app.mkdir(mode=0o700,parents=True)
                (app/'fixture').write_text(name+leaf)
            digest=sha(name.encode())
            self.packages[digest]=(package,digest,sha((name+'-helper').encode())+':'+('1'*40))
            slots=native.targets(self.apps,self.home,name)
            slots['runtime'].mkdir(mode=0o700)
            (slots['runtime']/'reader').write_text(name)
            slots['inventory'].write_text(json.dumps({'files':inventory(slots['runtime'])}))
            self.manifests[digest]={'releaseID':name,'runtimeInventorySha256':native.sha(slots['inventory']),
                'apps':{app:inventory(package/app) for app in native.APPS},'localSigning':{'fixture':True}}
        for name in ('1','2'):
            self.update(name,str(int(name)+1))
        # Only package signature/manifest loading is substituted. The production retained-bundle inventory,
        # publication binding, signed scope, journal, checkpoint manifests and snapshot walks still run.
        def open_package(entry):
            if self.packages[entry[1]]!=entry:raise ValueError('package unavailable')
            return self.manifests[entry[1]]
        self.addCleanup(patch.stopall)
        patch.object(issuer.installer_apply,'_open_package',side_effect=open_package).start()
        patch('local_signing.verify_signed',return_value=None).start()
        patch.object(issuer.InstalledDriver,'verify_candidate',side_effect=self.verify_live).start()

    def verify_live(self):
        for app in native.APPS:
            if inventory(self.apps/app)!=self.current.incoming['apps'][app]:raise ValueError('live pair changed')

    def update(self,before,after):
        prior=sha(before.encode()); target=sha(after.encode())
        tx=uuid.UUID(int=int(before))
        req=SignedUpdateRequest('update',str(tx)+'.json',self.packages[target],self.packages[prior])
        selected=issuer._authenticated_context(self.root,req,self.key,self.selection)
        driver=issuer.InstalledDriver(req,self.home,self.apps,self.manifests[target],self.manifests[prior],selected,None,self.key)
        driver.held=('synthetic-custody',)
        engine=issuer.InstalledCutover(driver,self.key)
        import shutil
        for role,app in [('controller','zeroOS.app'),('viewer','ZER0.app')]:
            if not driver.slots[role].exists():shutil.copytree(self.packages[prior][0]/app,driver.slots[role])
            shutil.copytree(self.packages[target][0]/app,driver.staged[role])
        driver.staged['runtime'].parent.mkdir(parents=True)
        for role in ('runtime','inventory'):driver.slots[role].rename(driver.staged[role])
        driver.retained.mkdir(mode=0o700)
        publication.begin(driver.receipt,driver.moves,anchors=driver.anchors)
        publication.publish_closed(driver.receipt,driver.moves,anchors=driver.anchors)
        publication.commit_checked(driver.receipt,driver.moves,anchors=driver.anchors)
        cp=driver.checkpoint(self.root,driver.tx)
        cp.history.mkdir(mode=0o700)
        sealed={}
        witness={'trust':sha(b'trust'),'vpn':sha(b'vpn')}
        for role,live in cp.locations.items():
            operation=cp._operation(role)
            snapshot=operation/'snapshot';manifest=operation/'manifest'
            operation.mkdir(mode=0o700);snapshot.mkdir(mode=0o700);manifest.mkdir(mode=0o700)
            (snapshot/'value').write_text(before+role)
            with tempfile.TemporaryDirectory(dir=self.base) as scratch:
                proof=walk(snapshot,scratch=Path(scratch),manifest=manifest)
            sealed[role]={'live':cp._label(live),'operation':cp._label(operation),
                'parentID':_identity(live.parent),'operationID':_identity(operation),'originalID':_identity(live),
                'snapshotID':_identity(snapshot),'proof':proof,'state':'sealed'}
        publication._write(cp.receipt,dict(schema=1,transaction=driver.tx,root=cp.root_id,witness=witness,slots=sealed))
        scope=engine._directory_scope()
        plan=maintenance.Plan(driver.tx,prior,target,*([sha(b'facts')]*6),0)
        approval=sha(b'approval');stamp=os.urandom(32);stamp_pin=sha(stamp)
        maintenance.place_record(engine._path(driver.tx),self.journal(engine,plan,scope,cp,approval,stamp_pin))
        engine._stamp_path(plan).write_bytes(stamp)
        engine._stamp_path(plan).chmod(0o600)
        if before=='1':self.older=driver
        self.current=driver;self.engine=engine

    def journal(self,engine,plan,scope,cp,approval,stamp):
        row=dict(schema=1,approval=approval,stamp=stamp,plan=plan.__dict__,root=cp.root_id,
                 scope=scope,events=list(maintenance.FORWARD),reason='handoff',checkpoint=cp.binding(originals=scope))
        row['binding']=maintenance.digest(maintenance.canonical([row['plan'],cp.root_id,approval,stamp]))
        row['mac']=engine._journal_mac(row)
        return row

    def review(self,holds=()):
        return retention.review_retained_sets(self.engine,self.packages,holds)

    def test_enrolled_storage_holds_before_reading_an_app_or_snapshot(self):
        (self.root/'v2').mkdir(mode=0o700)
        with patch.object(issuer.InstalledDriver,'verify_candidate',side_effect=AssertionError('app inspection')), \
                patch.object(CheckpointSet,'_load',side_effect=AssertionError('checkpoint inspection')):
            result=self.review()
        self.assertTrue(result.hold)
        self.assertIsNone(result.kept_transaction)
        self.assertFalse(result.superseded_transactions)

    def test_complete_chain_keeps_latest_and_returns_only_verified_older_sets(self):
        result=self.review()
        self.assertIsNone(result.hold)
        self.assertEqual(result.kept_transaction,self.current.tx)
        self.assertEqual(result.superseded_transactions,(self.older.tx,))
        self.assertEqual(self.review({self.older.old_hash}).superseded_transactions,())

    def test_missing_newest_settings_leaves_every_older_set_held(self):
        snapshot=self.current.checkpoint(self.root,self.current.tx)._operation('config')/'snapshot'
        snapshot.rename(snapshot.with_name('preserved'))
        self.assertTrue(self.review().hold)
        self.assertEqual(self.review().superseded_transactions,())

    def test_altered_older_data_holds(self):
        snapshot=self.older.checkpoint(self.root,self.older.tx)._operation('data')/'snapshot/value'
        snapshot.write_text('changed')
        self.assertTrue(self.review().hold)

    def test_changed_retained_pair_holds(self):
        (self.older.retained/'zeroOS.app/fixture').write_text('changed')
        self.assertTrue(self.review().hold)

    def test_identical_replacement_of_the_current_app_is_not_the_recorded_publication(self):
        import shutil
        live=self.apps/'zeroOS.app'
        original=self.base/'preserved-original'
        live.rename(original)
        shutil.copytree(original,live)
        self.verify_live()
        self.assertTrue(self.review().hold)

    def test_signed_scope_and_package_pins_must_agree(self):
        path=self.root/'maintenance-history'/(self.older.tx+'.scope')
        value=maintenance.read_object(path)
        value['body']['selected']['data']=str(self.root/'foreign')
        publication._write(path,value)
        self.assertTrue(self.review().hold)

    def test_manual_or_partial_checkpoint_content_holds(self):
        op=self.current.checkpoint(self.root,self.current.tx)._operation('data')
        (op/'failed').mkdir()
        self.assertTrue(self.review().hold)
        (op/'failed').rmdir()
        (op/'manifest'/'manual').write_text('keep')
        self.assertTrue(self.review().hold)

    def test_unknown_software_file_is_refused_before_the_bundle_payload_is_read(self):
        (self.current.retained/'zeroOS.app'/'manual').write_text('leave alone')
        with patch.object(issuer.InstalledDriver,'verify_retained',side_effect=AssertionError('unexpected payload read')):
            self.assertTrue(self.review().hold)

    def test_manifest_tamper_or_unrecorded_runtime_bytes_hold(self):
        cp=self.current.checkpoint(self.root,self.current.tx)
        signature=cp._operation('config')/'manifest/00000000.sha256'
        before=signature.read_bytes()
        signature.write_bytes(b'0'*64+b'\n')
        self.assertTrue(self.review().hold)
        signature.write_bytes(before)
        (self.older.old_slots['runtime']/'reader').write_text('damaged reader')
        self.assertTrue(self.review().hold)

    def test_restoring_state_and_unavailable_packages_cannot_be_complete(self):
        old_package=self.packages.pop(self.older.old_hash)
        self.assertTrue(self.review().hold)
        self.packages[self.older.old_hash]=old_package
        cp=self.older.checkpoint(self.root,self.older.tx)
        record=cp._load()
        record['slots']['data']['state']='restoring'
        publication._write(cp.receipt,record)
        self.assertTrue(self.review().hold)

    def test_quiet_inspection_writes_only_to_separate_scratch(self):
        import installer_checkpoint_set as checkpoints
        c=self.current.checkpoint(self.root,self.current.tx)
        when=lambda path:(path.lstat().st_ino,path.lstat().st_mtime_ns)
        protected=(self.data,self.config,self.root,c.history,c._operation('data'),c._operation('config'))
        before={p:when(p) for p in protected}
        original=checkpoints._scan
        visited=[]
        def observe(tree,scratch,**options):
            self.assertEqual(tree.name,'snapshot')
            self.assertFalse(any(p==scratch or p in scratch.parents for p in protected))
            visited.append((tree,scratch))
            return original(tree,scratch,**options)
        with patch.object(checkpoints,'_scan',side_effect=observe), patch.object(CheckpointSet,'prepare',side_effect=AssertionError), \
                patch.object(CheckpointSet,'restore',side_effect=AssertionError):
            self.assertIsNone(self.review().hold)
        self.assertEqual(len(visited),4)
        self.assertTrue(all(not scratch.exists() for _,scratch in visited))
        self.assertEqual({p:when(p) for p in protected},before)

    def test_issuer_stamp_pending_and_custody_are_required(self):
        self.current.held=None
        self.assertTrue(self.review().hold)
        self.current.held=('fixture',)
        pending=self.data/maintenance.MARKER
        pending.touch()
        self.assertTrue(self.review().hold)
        pending.unlink()
        _,plan=self.engine._read(self.current.tx)
        self.engine._stamp_path(plan).unlink()
        self.assertTrue(self.review().hold)

    def test_unrelated_incomplete_or_unreadable_application_journal_holds_without_marker(self):
        extra=self.current.receipt.with_name(str(uuid.uuid4())+'.json')
        record=publication._record(self.current.receipt)
        publication._write(extra,{**record,'state':'prepared','intent':0})
        self.assertFalse(self.engine.pending.exists())
        self.assertTrue(self.review().hold)
        extra.write_text('invalid receipt')
        self.assertTrue(self.review().hold)

    def test_application_history_is_checked_again_after_snapshot_inspection(self):
        extra=self.current.receipt.with_name(str(uuid.uuid4())+'.json')
        original=retention._verify_legacy_checkpoint
        def inspect(checkpoint,*args):
            original(checkpoint,*args)
            if checkpoint.transaction==self.older.tx:
                record=publication._record(self.current.receipt)
                publication._write(extra,{**record,'state':'prepared','intent':0})
        with patch.object(retention,'_verify_legacy_checkpoint',inspect):
            self.assertTrue(self.review().hold)


if __name__=='__main__':unittest.main()
