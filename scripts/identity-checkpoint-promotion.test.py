"""Run53 opt-in real current reader/promoter, disposable roots only; no installed reader claim."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tarfile
import io
import unittest
from unittest.mock import patch
import backup_inventory
import restore_promotion as rp

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('fixtures', ROOT/'scripts/restore-promotion.test.py')
fixtures = importlib.util.module_from_spec(spec); spec.loader.exec_module(fixtures)

class CheckpointPromotion(fixtures.PromotionFixture):
    @classmethod
    def setUpClass(cls):
        cls.base = Path(tempfile.mkdtemp(prefix='identity-checkpoint-', dir=os.environ['TMPDIR'])).resolve()
        assert str(cls.base).startswith('/private/tmp/')
        cls.reader = ROOT
        cls.backups = {}
        original_run=subprocess.run
        def logged_run(*args,**kwargs):
            result=original_run(*args,**kwargs)
            command=args[0] if args else kwargs['args']
            if isinstance(command,list) and any('scripts/' in str(a) for a in command):
                print(json.dumps({'underlying_command':[str(a) for a in command], 'exit':result.returncode,
                    'stdout':result.stdout if isinstance(result.stdout,str) else None,
                    'stderr':result.stderr if isinstance(result.stderr,str) else None}),flush=True)
            return result
        cls.process_logging=patch.object(subprocess,'run',side_effect=logged_run)
        cls.process_logging.start();cls.addClassCleanup(cls.process_logging.stop)
        source = cls.base/'checkpoint-plain'/'ZeroOS'
        fixtures.checkpoint_root(source)
        # Current reader-supported content, deliberately unsupported by old Run56 gate.
        for access in ['user','admin']:
            p=source/f'conversations/{access}.json';v=json.loads(p.read_text());v['schemaVersion']=6;p.write_text(json.dumps(v))
        fixtures.write(source/'projects/index.json',json.dumps({'schemaVersion':4,'revision':1,'projects':[],'savedAt':1}))
        env=dict(os.environ,HOME=str(cls.base/'init-home'))
        command=[os.environ['ZEROOS_TEST_OWNED_NODE'],'--import','tsx',str(ROOT/'scripts/identity-recovery-probe.ts'),'init',str(source/'identity')]
        result=subprocess.run(command,cwd=ROOT,env=env,capture_output=True,text=True)
        print(json.dumps({'command':command,'exit':result.returncode,'stdout':result.stdout,'stderr':result.stderr}),flush=True);assert result.returncode==0
        p=source/'identity/store.json';store=json.loads(p.read_text());store['accounts'][1].update(lifecycle='blocked',reason='Checkpoint restriction',hold={'kind':'recovery','reason':'Prior security hold','since':'2026-10-19T00:00:00.000Z'});p.write_text(json.dumps(store)+'\n')
        for area in ['library','biovault','memory','conversations']:
            fixtures.write(source/area/'checkpoint-sentinel.txt','checkpoint '+area+'\n')
        cls.backups['plain']=cls.make_backup(source,cls.base/'backup-current')
        cls.reader_hashes={n:rp.sha(ROOT/n) for n in ['server/identity.ts','server/restoreQualification.ts','scripts/restore-zeroos-data.sh','scripts/verify-zeroos-data-backup.sh','scripts/backup_inventory.py','runtime/node/bin/node']}

    def run_promote(self,variant='plain',**kwargs):
        def source_reader(reader,digest):
            self.assertEqual(reader,ROOT)
            for n,h in self.reader_hashes.items():self.assertEqual(rp.sha(ROOT/n),h)
            return {'path':str(ROOT),'releaseID':'synthetic-current-source','productCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'inventorySha256':digest}
        kwargs.setdefault('verify_reader',source_reader)
        return super().run_promote(variant,**kwargs)

    def test_current_supported_checkpoint_completes_and_preserves_root(self):
        try: record=self.run_promote()
        except rp.PromotionError as error:
            self.assert_live_untouched()  # RED proves Run44's refusal happened after publication.
            raise AssertionError('Supported current checkpoint refused: '+str(error)) from error
        self.assertEqual(record['state'],'completed')
        retained=Path(record['retained']['path'])
        self.assertEqual(rp.identity(retained),self.before_identity)
        self.assertEqual(rp.retained_fingerprint(record),self.before['digest'])  # C08-Q17: sealed read-only, original fingerprint
        self.assertEqual((self.live/'conversations/sentinel.txt').read_text(),'checkpoint\n')
        self.assertEqual((retained/'conversations/sentinel.txt').read_text(),'forward\n')
        for area in ['library','biovault','memory','conversations']:
            self.assertEqual((self.live/area/'checkpoint-sentinel.txt').read_text(),'checkpoint '+area+'\n')
        self.assertEqual((self.home/'.zeroos/config.json').read_bytes(),self.config_bytes)
        print(json.dumps({'state':record['state'],'retained':True,'no_merge':True}),flush=True)

    def changed_backup(self, label, change):
        backup=self.base/('altered-'+label+'-'+self.home.name)
        shutil.copytree(self.backups['plain'],backup)
        change(backup/'ZeroOS')
        (backup/'MANIFEST.sha256').unlink()  # Own disposable fixture only.
        backup_inventory.create_manifest(backup)
        self.backups[label]=backup
        return backup

    def test_current_approvals_require_acknowledgement_without_permission_writes(self):
        def change(root):
            loc={'version':1,'id':'location','tenure':'tenure','operationId':'operation','kind':'exact-project',
                 'directory':{'path':str(self.base/'project'),'dev':1,'ino':2},
                 'dataRoot':{'path':str(root),'dev':1,'ino':3},'revision':1,'grantedAt':1,'revokedAt':None}
            pe={'schemaVersion':7,'variant':1,'revision':1,'principal':'local-owner','savedAt':1,'grants':[],
                'managedAreas':[],'autoSaveConsents':[],'scopedLocations':[loc],'scopedBindings':[]}
            area={'id':'area_'+'1'*64,'path':str(self.base/'managed'),'dev':1,'ino':4,'dataRoot':loc['dataRoot'],
                  'limits':{'budgetBytes':1024,'freeFloorBytes':0,'maxLocations':1},'revision':1,'grantedAt':1,'revokedAt':None}
            pe['managedAreas']=[area]
            pe['autoSaveConsents']=[{'version':1,'id':'asc_00000000-0000-4000-8000-000000000053','operationId':'op','scope':'managed-area-folders',
                'area':{k:area[k] for k in ['id','revision','path','dev','ino']},'dataRoot':loc['dataRoot'],'issuedAt':1,'issuedAtRevision':1,
                'excludedProjects':[],'revokedAt':None,'revocationReason':None}]
            pe['scopedBindings']=[{'version':1,'id':'binding','projectId':'project','locationId':'location','tenure':'tenure',
                'repository':{'path':loc['directory']['path'],'device':1,'inode':2,'commonPath':loc['directory']['path']+'/.git','commonDevice':1,'commonInode':5},
                'branch':'main','scope':{'version':1,'kind':'repository-tree'},'revision':1,'grantedAt':1,'revokedAt':None}]
            pe['scopedSave']={'version':1,'consents':[{'version':1,'id':'ssc_00000000-0000-4000-8000-000000000053','operationId':'op',
                'locationId':'location','tenure':'tenure','dataRoot':loc['dataRoot'],'policy':'scoped-local-versions','issuedAt':1,'issuedAtRevision':1,'revokedAt':None}]}
            fixtures.write(root/'permissions/store.json',json.dumps(pe))
        backup=self.changed_backup('current-approval',change)
        with self.assertRaises(rp.PromotionError) as error:self.run_promote('current-approval')
        self.assertIn('scoped-location',str(error.exception));self.assert_live_untouched()
        record=self.run_promote('current-approval',acknowledged_approvals=5)
        self.assertEqual(record['activeApprovals'],5)
        self.assertEqual({r['type'] for r in record['activeApprovalList']},{'managed-area','automatic-save','scoped-location','scoped-binding','scoped-save'})
        self.assertEqual((self.live/'permissions/store.json').read_bytes(),(backup/'ZeroOS/permissions/store.json').read_bytes())

    def test_malformed_unsupported_and_unprotected_inputs_refuse_before_effect(self):
        cases=['content-version','identity-malformed','identity-mismatch','identity-missing','unprotected','rejected','retired']
        for label in cases:
            with self.subTest(label=label):
                self.setUp()
                def change(root):
                    if label=='content-version':fixtures.write(root/'coding/store.json',json.dumps({'schemaVersion':6,'contentVersion':99,'projects':[],'tasks':[],'savedAt':1}));return
                    if label=='identity-missing':(root/'identity/store.json').unlink();return
                    p=root/'identity/store.json'
                    v=json.loads(p.read_text())
                    if label=='identity-malformed':v['accounts']=[]
                    elif label in ['rejected','retired']:v['accounts'][1]['lifecycle']=label
                    else:
                        p=root/'identity/restore-promotion.json';v=json.loads(p.read_text())
                        if label=='identity-mismatch':v['storeId']='wrong-store'
                        else:v.update(operationId=None,epoch=0)
                    p.write_text(json.dumps(v))
                self.changed_backup(label,change)
                with self.assertRaises(rp.PromotionError):self.run_promote(label)
                self.assert_live_untouched();self.assertFalse(list(self.home.glob('ZeroOS.retained-*')))
                print(json.dumps({'negative':label,'before_effect_refusal':True}),flush=True)

    def test_missing_backup_corrupt_inventory_dirty_path_owner_and_reader_refuse(self):
        for label in ['missing','inventory','dirty','path','owner','reader']:
            with self.subTest(label=label):
                self.setUp();kwargs={}
                if label=='missing':kwargs['backup']=self.base/'absent'
                if label=='inventory':
                    b=self.base/('corrupt-'+self.home.name);shutil.copytree(self.backups['plain'],b);(b/'ZeroOS/conversations/sentinel.txt').write_text('corrupt');self.backups[label]=b
                if label=='dirty':fixtures.write(self.home/'.zeroos/last-session.json','{"schemaVersion":1,"state":"dirty"}')
                if label=='path':kwargs['live']=self.home/'unrelated'
                if label=='reader':kwargs['verify_reader']=lambda *_:rp.refuse('unverified reader')
                uid=os.getuid()
                with patch.object(rp.os,'getuid',return_value=uid+1 if label=='owner' else uid):
                    with self.assertRaises(rp.PromotionError):self.run_promote(label if label=='inventory' else 'plain',**kwargs)
                self.assert_live_untouched();print(json.dumps({'negative':label,'before_effect_refusal':True}),flush=True)

    def test_reader_without_identity_contract_refuses_before_effect(self):
        original=rp.run_reader
        def legacy_receipt(*args):
            out=original(*args)
            if args[1]=='restore-zeroos-data.sh':
                receipt=Path(rp.reader_report(out)['temporary'])/'RESTORE-QUALIFICATION.json'
                value=json.loads(receipt.read_text());value.pop('offlinePromotion',None);receipt.write_text(json.dumps(value))
            return out
        with patch.object(rp,'run_reader',side_effect=legacy_receipt):
            with self.assertRaisesRegex(rp.PromotionError,'reader'):self.run_promote()
        self.assert_live_untouched()

    def test_process_exit_frontiers_recover_prior_or_completed_checkpoint(self):
        expected={'prepared':'abandoned','qualified':'abandoned','identity-before-replace':'abandoned',
                  'identity-after-replace':'abandoned','identity-before-dir-fsync':'abandoned','staged':'abandoned',
                  'before-rename-live':'abandoned','after-rename-live':'rolled_back','renamed-live':'rolled_back',
                  'before-rename-staging':'rolled_back','after-rename-staging':'completed','renamed-staging':'completed'}
        for point,state in expected.items():
            with self.subTest(point=point):
                self.setUp();pid=os.fork()
                if pid==0:
                    try:
                        self.run_promote(fault=lambda at:os._exit(73) if at==point else None)
                    except BaseException:os._exit(74)
                    os._exit(75)
                _,status=os.waitpid(pid,0);code=os.waitstatus_to_exitcode(status);self.assertEqual(code,73)
                record=self.journals()[0]
                result=rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=self.ports)
                self.assertEqual(result['state'],state)
                original=Path(result['retained']['path']) if state=='completed' else self.live
                self.assertEqual(rp.tree_inventory(original)['digest'],self.before['digest'])
                self.assertTrue(rp.journal_path(self.home/('.zeroos-promotion-'+record['operationId'])).is_file())
                if state=='completed':
                    command=[os.environ['ZEROOS_TEST_OWNED_NODE'],'--import','tsx',str(ROOT/'scripts/identity-recovery-probe.ts'),'open',str(self.live/'identity')]
                    opened=subprocess.run(command,cwd=ROOT,capture_output=True,text=True)
                    self.assertEqual(opened.returncode,0,opened.stderr);self.assertTrue(json.loads(opened.stdout)['held'])
                    account=json.loads((self.live/'identity/store.json').read_text())['accounts'][1]
                    self.assertEqual(account['lifecycle'],'blocked');self.assertEqual(account['hold']['reason'],'Prior security hold')
                print(json.dumps({'frontier':point,'child_exit':code,'recovered':state,'prior_preserved':True}),flush=True)

    def test_fsync_rename_failure_and_ambiguous_bytes_never_claim_success(self):
        for label in ['rename','fsync','ambiguous']:
            with self.subTest(label=label):
                self.setUp();original=rp.fsync_dir;failed=False
                def fsync(directory):
                    nonlocal failed
                    if label=='fsync' and not self.live.exists() and not failed:
                        failed=True;raise OSError('injected parent fsync failure')
                    return original(directory)
                def fault(point):
                    if label=='ambiguous' and point=='after-rename-staging':
                        (self.live/'conversations/sentinel.txt').write_text('changed after publication')
                        raise fixtures.Crash('interrupt with ambiguous bytes')
                with patch.object(rp,'fsync_dir',side_effect=fsync):
                    if label=='rename':
                        with patch.object(rp,'rename_excl',side_effect=OSError('injected rename failure')):
                            with self.assertRaises(OSError):self.run_promote()
                    else:
                        with self.assertRaises((OSError,fixtures.Crash)):self.run_promote(fault=fault)
                record=self.journals()[0]
                if label=='ambiguous':
                    with self.assertRaisesRegex(rp.PromotionError,'bytes'):rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=self.ports)
                    self.assertEqual(rp.tree_inventory(Path(record['retained']['path']))['digest'],self.before['digest'])
                else:
                    recovered=rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=self.ports)
                    self.assertIn(recovered['state'],['abandoned','rolled_back']);self.assert_live_untouched()
                print(json.dumps({'failure':label,'no_fabricated_success':True}),flush=True)

    def test_old_reader_cannot_promote_identity_even_with_legacy_content(self):
        old=self.base/'old-reader';old.mkdir()
        archive=subprocess.check_output(['git','archive','--format=tar',fixtures.RUN56_COMMIT],cwd=ROOT)
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:tar.extractall(old)
        (old/'node_modules').symlink_to((ROOT/'node_modules').resolve())
        node=old/'runtime/node/bin/node';node.parent.mkdir(parents=True);shutil.copy2(os.environ['ZEROOS_TEST_OWNED_NODE'],node)
        def change(root):
            for access in ['user','admin']:
                p=root/f'conversations/{access}.json';v=json.loads(p.read_text());v['schemaVersion']=1;p.write_text(json.dumps(v))
            fixtures.write(root/'projects/index.json',json.dumps({'schemaVersion':1,'projects':[],'savedAt':1}))
        self.changed_backup('old-compatible-content',change)
        with self.assertRaisesRegex(rp.PromotionError,'reader'):
            self.run_promote('old-compatible-content',reader=old,verify_reader=lambda reader,digest:{'path':str(reader),'releaseID':'synthetic-run56-source','productCommit':fixtures.RUN56_COMMIT,'inventorySha256':digest})
        self.assert_live_untouched()

    def test_semantic_bytes_cannot_change_after_qualification_before_publication(self):
        for point in ['qualified','staged']:
            with self.subTest(point=point):
                self.setUp()
                def tamper(at):
                    if at==point:
                        record=self.journals()[0];staged=Path(record['staging']['path'])
                        (staged/'conversations/admin.json').write_text('{"schemaVersion":999}')
                with self.assertRaises(rp.PromotionError):self.run_promote(fault=tamper)
                self.assert_live_untouched()

if __name__=='__main__':unittest.main()
