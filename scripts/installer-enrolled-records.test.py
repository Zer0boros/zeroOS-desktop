"""Qualify the production checkpoint and publication record owners on disposable APFS."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import secrets
import sys
import tempfile
import unittest
import uuid

import installer_checkpoint_set as checkpoints
import installer_transaction as publication
from installer_cutover import InstalledPublication
from installer_volume_identity import _opened_volume

Images = runpy.run_path(str(Path(__file__).with_name('installer-external-root.test.py')))['Images']


def file(path, contents):
    path.write_bytes(contents)
    path.chmod(0o600)


class EnrolledRecordTests(unittest.TestCase):
    def test_authenticated_replay_in_new_mount_and_scope_refusals(self):
        tx = uuid.uuid4().hex
        key = secrets.token_bytes(32)
        enrollment = hashlib.sha256(b'synthetic enrollment').hexdigest()
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            first, spare = (Images(Path(folder)) for _ in range(2))
            primary, reserve = first.create(), spare.create()
            with first.attach(primary) as location, _opened_volume(first.mount) as volume:
                support = location/'Application Support'/'zeroOS'
                root = support/'installer-cutover'
                root.mkdir(parents=True,mode=0o700)
                for directory in (root/'v2',root/'v2'/'publications',location/'data',location/'config',
                                  location/'apps',location/'stage',location/'previous'):
                    directory.mkdir(mode=0o700)
                data,config = location/'data', location/'config'
                file(data/'message',b'original');file(config/'prefs',b'original settings')
                for name in ('viewer','controller'):
                    (location/'apps'/name).mkdir(mode=0o700)
                    file(location/'apps'/name/'version',b'old')
                moves = [publication.Move('retain-'+role, location/'apps'/role, location/'previous'/role)
                         for role in ('controller','viewer')]
                for role in ('inventory','runtime','viewer','controller'):
                    slot=location/'stage'/role
                    if role=='inventory':
                        file(slot,b'incoming inventory')
                    else:
                        slot.mkdir(mode=0o700)
                        file(slot/'version',b'new')
                    moves.append(publication.Move('publish-'+role, slot, location/'apps'/role))
                def owners(observer, *, secret=key, seal=enrollment):
                    records=publication.EnrolledReceipts(root,tx,secret,seal,observer)
                    cp=checkpoints.CheckpointSet.for_installed_selection(support,tx,data=data,configuration=config,records=records)
                    def candidate():
                        self.assertEqual((location/'apps'/'viewer'/'version').read_bytes(),b'new')
                    def previous_apps():
                        self.assertEqual((view.owned_originals()['retain-viewer']/'version').read_bytes(),b'old')
                    view=InstalledPublication(records.publication_path,moves,['old','new',tx],
                        candidate,previous_apps,records=records.publication(moves))
                    return records,cp,view
                records,cp,view=owners(volume)
                witness={'trust':'a'*64,'vpn':'b'*64}
                cp.prepare(assert_quiet=lambda:True,read_witness=lambda:witness,expected_witness=witness)
                sealed=cp.binding()
                self.assertEqual(sealed,checkpoints.checkpoint_binding_digest(cp._load()))
                view.begin()
                view.publish_closed()
                self.assertEqual(view.report()['state'],'checking-startup')
                saved=[p.read_bytes() for p in (cp.receipt,records.publication_path)]
                file(data/'message',b'new'); file(config/'prefs',b'new settings')
                old_device=root.stat().st_dev
            with spare.attach(reserve),first.attach(primary) as location,_opened_volume(first.mount) as volume:
                self.assertNotEqual(old_device,root.stat().st_dev)
                records,cp,view=owners(volume)
                self.assertFalse((root/'checkpoints'/tx/'receipt.json').exists())
                with self.assertRaises(ValueError):
                    publication.report(records.publication_path)
                for options in ({'secret':secrets.token_bytes(32)}, {'seal':'b'*64}):
                    _,wrong_checkpoint,wrong_view=owners(volume,**options)
                    with self.assertRaises(ValueError):
                        wrong_checkpoint.binding()
                    with self.assertRaises(ValueError):
                        wrong_view.report()
                for path, wrong in ((cp.receipt, saved[1]), (records.publication_path,saved[0])):
                    prior=path.read_bytes()
                    file(path,wrong)
                    with self.assertRaises(ValueError):
                        cp.binding() if path==cp.receipt else view.report()
                    file(path,prior)
                for path,operation in ((cp.receipt,cp.binding),(records.publication_path,view.report)):
                    prior=path.read_bytes(); envelope=json.loads(prior)
                    envelope['body']['state']='rolled-back'
                    file(path,json.dumps(envelope).encode())
                    with self.assertRaises(ValueError):
                        operation()
                    file(path,prior)
                self.assertEqual(cp.binding(),sealed)
                view.reverse()
                self.assertEqual(view.report()['state'],'rolled-back')
                cp.restore(assert_quiet=lambda:True)
                self.assertEqual((data/'message').read_bytes(),b'original')
                self.assertEqual((config/'prefs').read_bytes(),b'original settings')
                self.assertEqual((location/'apps'/'viewer'/'version').read_bytes(),b'old')
                self.assertEqual(cp.binding(),sealed)
            self.assertFalse(os.path.lexists(first.mount) or os.path.lexists(spare.mount))
        print('PASS: enrolled checkpoint and publication recovered after APFS remount.', flush=True)
        print('PASS: wrong issuer, enrollment, receipt purpose and changed bytes refused.', flush=True)


if __name__=='__main__':
    if sys.argv[1:] != ['--qualify-enrolled-records']:
        raise SystemExit('Use the explicit disposable enrolled-records qualification.')
    unittest.main(argv=[sys.argv[0]], verbosity=2)
