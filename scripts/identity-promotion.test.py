"""Opt-in: actual offline promoter and Identity reopen on disposable roots only."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest
import restore_promotion as rp
import backup_inventory
spec = importlib.util.spec_from_file_location('legacy', Path(__file__).with_name('restore-promotion.test.py'))
legacy = importlib.util.module_from_spec(spec); spec.loader.exec_module(legacy)
ROOT = Path(__file__).resolve().parents[1]

def node(mode, directory, fault=None):
    args = [os.environ['ZEROOS_TEST_OWNED_NODE'], '--import', str(ROOT/'node_modules/tsx/dist/loader.mjs'), str(ROOT/'scripts/identity-recovery-probe.ts'), mode, str(directory)]
    if fault: args.append(fault)
    result = subprocess.run(args, cwd=ROOT, env={'PATH':'/usr/bin:/bin','HOME':os.environ['TMPDIR'],'TMPDIR':os.environ['TMPDIR'],'TSX_DISABLE_CACHE':'1'}, check=True, capture_output=True,text=True)
    return json.loads(result.stdout.strip().splitlines()[-1])

class IdentityPromotionTests(legacy.PromotionFixture):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # Run53: positive Identity recovery must use the actual evidence-aware reader.
        # The original Run56 reader is now a negative case in the checkpoint matrix.
        cls.reader = ROOT
        source=cls.base/'checkpoint-identity'/'ZeroOS'
        shutil.copytree(cls.base/'checkpoint-plain'/'ZeroOS', source)
        node('init',source/'identity')
        cls.backups['identity']=cls.make_backup(source,cls.base/'backup-identity')
        cls.source_hashes={name:rp.sha(cls.reader/name) for name in ['scripts/backup-zeroos-data.sh','scripts/verify-zeroos-data-backup.sh','scripts/restore-zeroos-data.sh','server/backupCapture.ts','server/restoreQualification.ts','server/identity.ts','runtime/node/bin/node']}
    def run_promote(self,variant='identity',**kw):
        def source_reader(reader,digest):
            self.assertEqual(reader,self.reader)
            for name,sha in self.source_hashes.items():self.assertEqual(rp.sha(reader/name),sha)
            return {'path':str(reader),'releaseID':'synthetic-current-source','productCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'inventorySha256':digest}
        # Existing source-reader seam: actual script/qualification/locks/renames.
        # Installed matched-package qualification remains explicitly outside scope.
        return super().run_promote(variant,verify_reader=source_reader,**kw)
    def assert_protected(self):
        self.assertEqual((self.home/'.zeroos/config.json').read_bytes(),self.config_bytes)
        retained=list(self.home.glob('ZeroOS.retained-*'))
        original=retained[0] if retained else self.live
        self.assertEqual(rp.identity(original),self.before_identity)
        sealed=bool(retained) and not os.lstat(original).st_mode & 0o222  # C08-Q17: a completed copy is sealed read-only
        self.assertEqual(rp.tree_inventory(original)['digest'],rp.read_only_inventory(self.before['rows'])['digest'] if sealed else self.before['digest'])
    def test_actual_fault_publication_recover_reopen(self):
        points=['identity-before-replace','identity-after-replace','identity-before-dir-fsync','identity-durable','before-rename-live','after-rename-live','renamed-live','before-rename-staging','after-rename-staging','renamed-staging']
        for point in points:
            with self.subTest(point=point):
                self.setUp()
                def crash(at):
                    if at==point:raise legacy.Crash(at)
                with self.assertRaises(legacy.Crash):self.run_promote(fault=crash)
                records=self.journals();self.assertEqual(len(records),1);record=records[0]
                # Explicit existing recovery, not a new rollback/retry path.
                result=rp.recover(live=self.live,operation_id=record['operationId'],home=self.home,ports=self.ports)
                self.assert_protected()
                if result['state']=='completed':
                    before=(self.live/'identity/store.json').read_bytes()
                    for fault in ['before','after']:
                        copy=self.base/('open-'+point+'-'+fault);shutil.copytree(self.live/'identity',copy)
                        rejected=node('open',copy,fault);self.assertTrue(rejected['injected']);self.assertNotEqual(rejected['state'],'ready')
                        first=node('open',copy);second=node('open',copy)
                        self.assertTrue(first.get('held'));self.assertEqual(first['epoch'],second['epoch']);self.assertTrue(second.get('held'))
                    self.assertEqual((self.live/'identity/store.json').read_bytes(),before,'Python never writes canonical Identity')
                else:self.assertIn(result['state'],['abandoned','rolled_back'])
                print(json.dumps({'fault':point,'recovered':result['state'],'protected':True}),flush=True)
    def test_success_and_wrong_operation_before_publish(self):
        record=self.run_promote();self.assert_protected();self.assertEqual(record['state'],'completed')
        first=node('open',self.live/'identity');second=node('open',self.live/'identity');self.assertTrue(first['held']);self.assertEqual(first['epoch'],second['epoch'])
        self.setUp()
        def tamper(at):
            if at=='staged':
                record=self.journals()[0];p=Path(record['staging']['path'])/'identity'/rp.IDENTITY_EVIDENCE
                value=json.loads(p.read_text());value['operationId']='00000000-0000-4000-8000-000000000099';p.write_text(json.dumps(value))
        with self.assertRaises(rp.PromotionError):self.run_promote(fault=tamper)
        self.assert_live_untouched()

    def test_missing_malformed_mismatched_and_legacy_orchestration(self):
        for variant in ['missing','malformed','store','epoch','boolean','header']:
            with self.subTest(variant=variant):
                self.setUp()
                # Current capture already refuses malformed Identity. Mutate an otherwise
                # inventoried disposable archive to exercise the restore reader itself.
                backup=self.base/('backup-bad-'+variant);shutil.copytree(self.backups['identity'],backup)
                source=backup/'ZeroOS'
                marker=source/'identity'/rp.IDENTITY_EVIDENCE;value=json.loads(marker.read_text())
                if variant=='missing':marker.unlink()
                elif variant=='malformed':marker.write_text('{')
                elif variant=='header':(source/'identity/store.json').unlink()
                else:
                    value.update({'storeId':'wrong'} if variant=='store' else {'epoch':2} if variant=='epoch' else {'schemaVersion':True});marker.write_text(json.dumps(value))
                (backup/'MANIFEST.sha256').unlink()
                backup_inventory.create_manifest(backup)
                self.backups[variant]=backup
                with self.assertRaises(rp.PromotionError):self.run_promote(variant)
                self.assert_live_untouched()
        self.setUp();result=self.run_promote('plain');self.assertEqual(result['state'],'completed');self.assertFalse((self.live/'identity').exists());self.assert_protected()

if __name__=='__main__':unittest.main()
