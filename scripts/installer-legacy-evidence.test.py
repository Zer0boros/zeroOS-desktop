"""Exercise historical receipt binding with a disposable software layout."""
from contextlib import nullcontext
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
import uuid
from unittest.mock import patch

import installer_legacy_evidence as evidence

import installer_apply as application
import installer_transaction as pub
import native_installation as native
from installer_legacy_evidence import observe_legacy_artifacts, read_legacy_artifact_hashes


def store(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    pub._write(path, value)


class LegacyEvidence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir='/private/tmp')
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        support = home/native.SUPPORT
        root = support/'installer-cutover'
        apps = home/'Applications'
        for path in (root/'checkpoints', support/'releases', support/'installer-history', apps):
            path.mkdir(mode=0o700, parents=True)
        root.chmod(0o700)
        self.driver = SimpleNamespace(home=home, applications=apps, root=root, data=home/'data', config=home/'config',
                                      require_custody=nullcontext,old_hash='a'*64)
        for path in (self.driver.data, self.driver.config):
            path.mkdir(mode=0o700)
        self.maintenance = {}
        self.tx0, self.tx1, self.aborted = [uuid.uuid4() for _ in range(3)]
        self.dev = root.stat().st_dev + 21
        self.scope = {'data':str(self.driver.data),'config':str(self.driver.config),'zvid':[False,None]}
        pair = self.app(self.tx0, 'baseline', None)
        self.app(self.tx1,'step_one',pair)
        self.checkpoint(self.tx1)
        self.maintenance[self.aborted.hex] = {'journal': {'events':['approved','checkpoint-pending','aborted'],
            'root':[self.dev,root.stat().st_ino],'plan':{'previous':'b'*64,'target':'c'*64},
            'checkpoint':None}, 'scope':{'selected':self.scope}}
        (root/'checkpoints'/self.aborted.hex).mkdir(mode=0o700)

    def app(self, tx, release, prior_pair):
        d = self.driver
        slots = native.targets(d.applications,d.home,release)
        staged = native.staging_slots(d.root.parent,d.applications,release,str(tx))
        kept = staged['controller'].parent/'previous'
        kept.mkdir(mode=0o700, parents=True)
        ids = {}
        for role,name in zip(application.APPS_TO_RETAIN,native.APPS):
            if prior_pair is None:
                (kept/name).mkdir()
            else:
                slots[role].rename(kept/name)
            slots[role].mkdir()
            ids['retain-'+role] = [self.dev,(kept/name).stat().st_ino]
            ids['publish-'+role] = [self.dev,slots[role].stat().st_ino]
        slots['runtime'].mkdir()
        slots['inventory'].write_text('fixture')
        for role in ('runtime','inventory'):
            ids['publish-'+role] = [self.dev,slots[role].stat().st_ino]
        packages = [['a'*64, 'f'*64+':'+'e'*40], ['b'*64,'f'*64+':'+'e'*40]]
        anchors = [*packages,os.getuid(),tx.hex,self.scope]
        moves = application._moves(slots,staged,slots,publish_zvid=False,retain_zvid=False)
        app = dict(version=2,steps=[m.step for m in moves],identities=[ids[m.step] for m in moves],
                   binding=pub._bound(moves,anchors),intent=len(moves),undone=0,state='committed',failure=None)
        store(d.root.parent/'installer-history'/(str(tx)+'.json'),app)
        if prior_pair is not None:
            self.maintenance[tx.hex] = {'scope':{'packages':packages,'selected':self.scope},
                'journal':{'events':['approved','committed'],'scope':{},'root':[self.dev,d.root.stat().st_ino],
                           'plan':{'previous':'b'*64,'target':'a'*64}}}
        return ids

    def checkpoint(self, tx):
        d = self.driver
        j = self.maintenance[tx.hex]['journal']
        slots = {}
        for i,(role,live) in enumerate((('data',d.data),('config',d.config))):
            label = lambda path: sha256(os.fsencode(path)).hexdigest()
            op = live.parent/f'.zeroos-maintenance-{tx.hex}-{role}'
            ids = [[self.dev, 1000+10*i+n] for n in range(4)]
            slot = dict(zip(('parentID','operationID','originalID','snapshotID'),ids))
            j['scope'][role] = slot['originalID']
            slots[role] = dict(slot,live=label(live),operation=label(op),state='sealed',
                proof=dict(digest='a'*64,manifest='b'*64,entries=1,excluded=0,cloned=0,copied=1,hardlinks=0))
        record = dict(schema=1,transaction=tx.hex,root=j['root'],witness={'trust':'d'*64,'vpn':'e'*64},slots=slots)
        store(d.root/'checkpoints'/tx.hex/'receipt.json',record)
        stripped = {k:v for k,v in record.items() if k!='slots'}
        stripped['slots'] = {r:{k:v for k,v in s.items() if k!='state'} for r,s in slots.items()}
        j['checkpoint'] = sha256(json.dumps(stripped,sort_keys=True,separators=(',',':')).encode()).hexdigest()

    def test_observed_settled_chain_and_empty_aborted_checkpoint(self):
        result = observe_legacy_artifacts(self.driver,self.maintenance)
        self.assertEqual(result, read_legacy_artifact_hashes(self.driver))
        self.assertEqual(set(result['apps']),{self.tx0.hex,self.tx1.hex})
        self.assertEqual(result['checkpoints'][self.aborted.hex],None)

    def test_installed_original_must_be_the_one_in_latest_receipt(self):
        path = self.driver.root.parent/'installer-history'/(str(self.tx1)+'.json')
        row = pub._record(path)
        row['identities'][row['steps'].index('publish-controller')][1] += 5000
        store(path,row)
        with self.assertRaises(ValueError):
            observe_legacy_artifacts(self.driver,self.maintenance)

    def test_post_enrollment_recheck_uses_only_sealed_metadata(self):
        before = read_legacy_artifact_hashes(self.driver)
        self.driver.applications.rename(self.driver.applications.with_name('retired-apps'))
        self.assertEqual(read_legacy_artifact_hashes(self.driver),before)
        path = self.driver.root.parent/'installer-history'/(str(self.tx0)+'.json')
        path.write_bytes(path.read_bytes()+b' ')
        self.assertNotEqual(read_legacy_artifact_hashes(self.driver),before)

    def test_replacing_an_already_read_receipt_during_the_scan_refuses(self):
        path = self.driver.root.parent/'installer-history'/(str(self.tx1)+'.json')
        original = evidence.read_file
        def read_and_replace(subject,size):
            raw = original(subject,size)
            if subject.name == 'receipt.json':
                store(path,pub._record(path))
            return raw
        with patch.object(evidence,'read_file',side_effect=read_and_replace), self.assertRaises(ValueError):
            read_legacy_artifact_hashes(self.driver)

    def test_enrollment_checks_the_volume_of_an_empty_checkpoint_directory(self):
        empty = self.driver.root/'checkpoints'/self.aborted.hex
        class Volume:
            def identity_at(self,path):
                if path == empty:
                    raise ValueError('Outside the verified system Data volume')
                return [1,path.lstat().st_ino]
        with patch.object(evidence,'system_data_volume',return_value=nullcontext(Volume())):
            with self.assertRaisesRegex(ValueError,'Outside the verified'):
                observe_legacy_artifacts(self.driver,self.maintenance)

    def test_changed_app_binding_refuses(self):
        path = self.driver.root.parent/'installer-history'/(str(self.tx1)+'.json')
        row = pub._record(path)
        row['binding'] = 'c'*64
        store(path,row)
        with self.assertRaises(ValueError):
            observe_legacy_artifacts(self.driver,self.maintenance)

    def test_checkpoint_with_changed_proof_or_settlement_refuses(self):
        path = self.driver.root/'checkpoints'/self.tx1.hex/'receipt.json'
        row = json.loads(path.read_bytes())
        for field,value in (('state','restored'),('proof',{})):
            with self.subTest(field=field):
                slot = row['slots']['data']
                before = slot[field]
                slot[field] = value
                store(path,row)
                with self.assertRaises(ValueError):
                    observe_legacy_artifacts(self.driver,self.maintenance)
                slot[field] = before

    def test_unrelated_app_receipt_or_partial_aborted_checkpoint_refuses(self):
        path = self.driver.root/'checkpoints'/self.aborted.hex/'unaccounted'
        path.write_bytes(b'x')
        with self.assertRaises(ValueError):
            read_legacy_artifact_hashes(self.driver)
        path.unlink()
        source = self.driver.root.parent/'installer-history'/(str(self.tx0)+'.json')
        store(source.parent/(str(uuid.uuid4())+'.json'),pub._record(source))
        with self.assertRaises(ValueError):
            observe_legacy_artifacts(self.driver,self.maintenance)


if __name__ == '__main__':
    unittest.main()
