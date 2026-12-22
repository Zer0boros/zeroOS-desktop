"""Synthetic exact-path restore faults. No owner data, disks, or network."""
from copy import deepcopy
import base64
import json
import os
import runpy
from pathlib import Path
import tempfile
import unittest

from external_data_root import PENDING_JOURNAL, assert_no_pending
from offline_recovery import encoded
from private_connection import configuration
from portable_restore_journal import observe_tree, prepare_selectors, read_fixed, run_transition
import restore_promotion as recovery


class Interrupted(Exception):
    pass


old_reader_path=os.environ.get('ZEROOS_PORTABLE_TEST_OLD_CONFIG_READER')
prior_configuration=runpy.run_path(old_reader_path)['configuration'] if old_reader_path else None


class Publication(unittest.TestCase):
    operation = '61234567-1234-4567-a123-123456789abc'

    def fixture(self, temporary, *, same_selector=False, with_custody=True):
        base = Path(temporary).resolve()
        workspace = base / 'workspace'
        config = workspace / '.zeroos'
        live = workspace / 'data'
        stage = workspace / ('.zeroos-portable-stage-' + self.operation)
        source = config / ('.portable-custody-' + self.operation) / '.zeroos-p3'
        slot = workspace / '.zeroos-p3'
        archive = base / 'owner-synthetic.zeroosbackup'
        for directory in (config, live, stage, source) if with_custody else (config, live, stage):
            directory.mkdir(parents=True)
        archive.write_bytes(b'synthetic sealed source')
        (live / 'previous').write_bytes(b'retain previous root')
        (stage / 'verified').write_bytes(b'verified portable root')
        if with_custody:
            (source / 'server').write_bytes(b'same synthetic service identity')
        previous = encoded({'dataRoot':str(live),'layoutVersion':2})
        next_selector = previous if same_selector else previous + b'\n'
        file = config / 'config.json'
        file.write_bytes(previous)
        record = {'version':1,'operation':self.operation,'state':'verified','reader':{},
                  'archive':str(archive),'archiveSha256':recovery.sha(archive),
                  'previous':base64.b64encode(previous).decode(),'next':base64.b64encode(next_selector).decode(),
                  'live':str(live),'stage':str(stage),'parentIdentity':recovery.identity(workspace),
                  'configIdentity':recovery.identity(file),
                  'selectors':prepare_selectors(config,self.operation,previous,next_selector),
                  'environment':{'kind':'clean','markerSha256':'a'*64,'originalRoot':str(live),'originalTree':observe_tree(live)},
                  'previousTree':observe_tree(live),'stagedTree':observe_tree(stage),
                  'custody':[{'source':str(source),'destination':str(slot),'tree':observe_tree(source),'reuse':False,'previous':None,'parentIdentity':recovery.identity(slot.parent),'retentionParentIdentity':None}] if with_custody else []}
        return workspace, config, live, stage, source, slot, archive, record

    def test_selected_model_library_stays_separate_across_portable_adoption(self):
        for same in (True, False):
            with self.subTest(same_selector=same), tempfile.TemporaryDirectory() as temporary:
                workspace, config, live, stage, _, _, _, record = self.fixture(temporary, same_selector=same)
                source = stage/'model-library.json'
                source.write_text('{"version":9,"document":"ordinary data"}')
                record['stagedTree'] = observe_tree(stage)
                library = config/'model-library.json'
                saved = json.dumps({'version': 1, 'folders': [], 'approvals': [], 'overrides': [],
                                    'assignments': {'chat': None, 'research': None, 'coding': None},
                                    'autoPick': same}).encode()
                library.write_bytes(saved)
                before = library.stat()
                self.assertEqual(run_transition(config, workspace, record), 'completed')
                self.assertEqual((live/'model-library.json').read_text(), '{"version":9,"document":"ordinary data"}')
                self.assertEqual(library.read_bytes(), saved)
                self.assertTrue(os.path.samestat(before, library.stat()))

    def test_fault_after_each_durable_state_preserves_previous_or_finishes(self):
        for same_config in (False, True):
            for state in ('verified','config-fenced','publishing','custody-published','root-published','config-replaced','config-published','completed'):
                with self.subTest(state=state,same_config=same_config), tempfile.TemporaryDirectory() as temporary:
                    workspace, config, live, stage, source, slot, archive, record = self.fixture(temporary,same_selector=same_config)
                    def fail(label):
                        if label == state:
                            raise Interrupted()
                    with self.assertRaises(Interrupted):
                        run_transition(config,workspace,record,fault=fail)
                    journal = config / PENDING_JOURNAL
                    with self.assertRaisesRegex(ValueError,'incomplete'):
                        assert_no_pending(config)
                    value=json.loads(read_fixed(config/'config.json',16384))
                    readers=[configuration]+([prior_configuration] if prior_configuration else [])
                    if state in ('config-fenced','publishing','custody-published','root-published'):
                        for reader in readers:
                            with self.assertRaises(ValueError):reader(value)
                    else:
                        for reader in readers:reader(value)
                    retained = live.with_name('.zeroos-portable-retained-' + self.operation)
                    actual = run_transition(config,workspace,json.loads(read_fixed(journal)),recover=True)
                    expect_complete = state in ('config-replaced','config-published','completed')
                    self.assertEqual(actual,'completed' if expect_complete else 'rolled_back')
                    self.assertEqual((live / ('verified' if expect_complete else 'previous')).read_bytes(),
                                     b'verified portable root' if expect_complete else b'retain previous root')
                    self.assertEqual(slot.exists(),expect_complete)
                    self.assertEqual(retained.exists(),expect_complete)
                    self.assertEqual(source.exists(),not expect_complete)
                    self.assertEqual(stage.exists(),not expect_complete)
                    self.assertEqual(archive.read_bytes(),b'synthetic sealed source')
                    self.assertFalse(journal.exists())

    def test_configured_same_mac_provider_path_rebind_requires_retained_publication(self):
        from portable_restore import prepare_publication
        with tempfile.TemporaryDirectory() as temporary:
            workspace, config, _, _, _, _, archive, record = self.fixture(temporary)
            key='a'*64
            source=config/('.portable-custody-'+self.operation)/'.zeroos-p3-provider'/key
            target=workspace/'.zeroos-p3-provider'/key
            for directory in (source,target): directory.mkdir(parents=True)
            (source/'credentials.json').write_bytes(b'same token, new path fingerprint')
            (target/'credentials.json').write_bytes(b'same token, old path fingerprint')
            with self.assertRaisesRegex(ValueError, 'Existing destination service custody differs'):
                prepare_publication([(source,target)],workspace)
            result=prepare_publication([(source,target)],workspace,verified_rebind={str(target):observe_tree(target)})
            self.assertEqual(result[0]['previous'],observe_tree(target))
            self.assertFalse(result[0]['reuse'])
            self.assertEqual((target/'credentials.json').read_bytes(),b'same token, old path fingerprint')
            self.assertEqual(archive.read_bytes(),b'synthetic sealed source')

    def test_verified_provider_rebind_recovers_either_side_of_both_renames(self):
        from portable_restore import prepare_publication
        for cutoff in ('provider-original-retained','provider-rebound-published','config-published'):
            with self.subTest(cutoff=cutoff),tempfile.TemporaryDirectory() as temporary:
                workspace,config,live,stage,_,_,archive,record=self.fixture(temporary, with_custody=False)
                key='b'*64
                source=config/('.portable-custody-'+self.operation)/'.zeroos-p3-provider'/key
                target=workspace/'.zeroos-p3-provider'/key
                from portable_creation import directory_record, discard_private, facts, record as creation_record, transfer
                from portable_restore_journal import exclusive_file
                storage = source.parents[1]
                receipt = creation_record(directory_record(storage)['id'])
                namespace = source.parent.name
                receipt['entries'][namespace] = directory_record(source.parent)
                receipt['entries'][namespace+'/'+key] = directory_record(source)
                receipt['entries'][namespace+'/'+key+'/credentials.json'] = facts(exclusive_file(source/'credentials.json', b'qualified future provider'))
                target.mkdir(parents=True)
                (target/'credentials.json').write_bytes(b'original provider')
                kept=config/('.portable-retained-provider-'+self.operation)
                record['custody']=prepare_publication([(source,target)],workspace,verified_rebind={str(target):observe_tree(target)})
                def fail(label):
                    if label==cutoff:raise Interrupted()
                with self.assertRaises(Interrupted):run_transition(config,workspace,record,fault=fail)
                journal=config/PENDING_JOURNAL
                outcome=run_transition(config,workspace,json.loads(read_fixed(journal)),recover=True)
                completed=cutoff=='config-published'
                self.assertEqual(outcome,'completed' if completed else 'rolled_back')
                self.assertEqual((target/'credentials.json').read_bytes(),b'qualified future provider' if completed else b'original provider')
                if completed:
                    transfer(receipt, namespace+'/'+key)
                    sentinel = storage/'foreign'
                    sentinel.write_bytes(b'unrelated')
                    self.assertFalse(discard_private(storage,receipt))
                    self.assertEqual(sentinel.read_bytes(),b'unrelated')
                    sentinel.unlink()
                    self.assertTrue(discard_private(storage,receipt))
                    self.assertFalse(storage.exists())
                    self.assertEqual((kept/'credentials.json').read_bytes(),b'original provider')
                else:self.assertEqual((source/'credentials.json').read_bytes(),b'qualified future provider')
                self.assertEqual(archive.read_bytes(),b'synthetic sealed source')

    def test_substituted_root_or_config_refuses_and_never_deletes(self):
        for what in ('root','config'):
            with self.subTest(what=what), tempfile.TemporaryDirectory() as temporary:
                workspace, config, live, stage, _, slot, archive, record = self.fixture(temporary)
                def fail(label):
                    if label=='root-published':
                        raise Interrupted()
                with self.assertRaises(Interrupted):
                    run_transition(config,workspace,record,fault=fail)
                if what=='root':
                    replacement = live.with_name('unrelated')
                    live.rename(replacement)
                    live.mkdir()
                    (live/'private').write_bytes(b'not owned by restore')
                else:
                    file=config/'config.json'
                    file.rename(config/'prior-original')
                    file.write_bytes(base64.b64decode(record['previous']))
                journal=config/PENDING_JOURNAL
                with self.assertRaises(ValueError):
                    run_transition(config,workspace,json.loads(read_fixed(journal)),recover=True)
                self.assertTrue(journal.exists())
                self.assertTrue(slot.exists())
                self.assertEqual(archive.read_bytes(),b'synthetic sealed source')
                if what=='root':
                    self.assertEqual((live/'private').read_bytes(),b'not owned by restore')
                    self.assertTrue((replacement/'verified').is_file())


if __name__=='__main__':
    unittest.main()
