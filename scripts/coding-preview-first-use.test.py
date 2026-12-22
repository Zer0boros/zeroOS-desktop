import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import identity_setup
import preview_identity


class FirstUse(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.namespace = self.home / preview_identity.CODING.namespace
        self.config = self.namespace / '.zeroos'
        self.root = self.namespace / 'data'
        self.config.mkdir(parents=True, mode=0o700)
        self.root.mkdir(mode=0o700)
        self.selection = {'scope': 'preview', 'namespace': preview_identity.CODING.namespace, 'home': str(self.home),
                          'workspaceParent': str(self.namespace), 'uid': os.getuid(),
                          'configurationDirectory': str(self.config), 'root': str(self.root)}
        (self.config / 'config.json').write_text(json.dumps({'dataRoot': str(self.root), 'layoutVersion': 1}))
        (self.root / '.zeroos-root').touch()
        (self.root / '.zeroos-root.json').write_text(json.dumps(
            {'product': 'zeroOS', 'layoutVersion': 1, 'createdAt': '2026-11-26T12:00:00.000Z'}))
        for name in ('conversations', 'library', 'projects', 'biovault', 'memory', 'assets', 'models',
                     'coding', 'continuity', 'deployment', 'knowledge', 'permissions'):
            (self.root / name).mkdir()
        (self.root/'conversations/admin.json').write_text(json.dumps({'schemaVersion':1,'revision':0,'access':'admin','currentId':'','conversations':[],'savedAt':0}))
        (self.root/'memory/memories.json').write_text(json.dumps({'schemaVersion':1,'memories':[],'savedAt':0}))
        self.assertFalse((self.config / 'last-session.json').exists())

    def observe(self):
        return identity_setup.setup_lifecycle(self.selection, 'initialize-local-identity')

    def test_late_approval_keeps_both_fresh_reader_checks_and_deadline(self):
        def exercise(selection):
            now=[200.0]
            checks=[]
            def read(release,digest,**options):
                # Deterministic budget model; measured full-package timings are recorded separately.
                parallel=options.get('parallel_files',False)
                now[0]+=5 if parallel else 38
                checks.append(parallel)
                return {'reader':'same'}
            class Channel:
                def send(self,offer):self.offer=offer
                def receive(self,deadline):
                    now[0]+=100
                    return {'action':'apply','digest':self.offer['digest'],'nonce':self.offer['binding']['nonce']}
                def live(self,deadline):
                    if now[0]>=deadline:raise ValueError('Approval expired')
            action='initialize-local-identity'
            target={'action':action,'checkpoint':'synthetic','reader':{'reader':'same'}}
            def describe():
                identity_setup.setup_reader(selection,action,'release','digest')
                return {**target,'verifiedCheckpoint':{'readerInventorySha256':'digest'}}
            effect=[]
            def publish(binding):
                identity_setup.verify_bound_frontier(binding,'release')
                effect.append(True)
            with mock.patch.object(identity_setup.rp,'verify_reader_release',side_effect=read), \
                    mock.patch.object(identity_setup.selection,'select',return_value=selection), \
                    mock.patch.object(identity_setup,'observation',return_value=target), \
                    mock.patch.object(identity_setup.time,'monotonic',side_effect=lambda:now[0]), \
                    mock.patch.object(identity_setup.time,'time',side_effect=lambda:now[0]):
                if identity_setup.coding_first_use(selection):
                    identity_setup.confirm(Channel(),describe,publish,clock=lambda:now[0],wall=lambda:now[0])
                else:
                    with self.assertRaisesRegex(ValueError,'expired'):
                        identity_setup.confirm(Channel(),describe,publish,clock=lambda:now[0],wall=lambda:now[0])
            return effect,checks
        self.assertEqual(exercise(self.selection),([True],[True,True,True]))
        self.assertEqual(exercise(dict(self.selection,namespace='other')),([],[False,False]))
        with mock.patch.object(identity_setup.rp,'verify_reader_release') as verify:
            identity_setup.setup_reader(self.selection,'change-data-root','release','digest')
            verify.assert_called_once_with('release','digest')

    def test_invalid_directory_refuses_before_any_payload_opens(self):
        import native_installation as installer
        tree=self.home/'runtime-tree'
        tree.mkdir()
        (tree/'drifted').write_bytes(b'wrong entry type')
        proof=self.home/'tree.inventory.json'
        proof.write_text(json.dumps({'files':[
            {'path':'drifted','type':'directory','mode':(tree/'drifted').stat().st_mode&0o777},
            {'path':'drifted/child','type':'file','mode':0o600,'sha256':'0'*64},
        ]}))
        with mock.patch.object(installer,'verify_runtime_file_groups') as reads:
            with self.assertRaisesRegex(installer.InstallationError,'directory changed'):
                installer.immutable_runtime(tree,proof,parallel_files=True)
            reads.assert_not_called()

    def test_parallel_inventory_refuses_the_same_drift_and_never_reuses_hashes(self):
        import hashlib
        import native_installation as installer
        tree=self.home/'runtime-tree'
        tree.mkdir(mode=0o700)
        file=tree/'payload'
        file.write_bytes(b'initial payload')
        file.chmod(0o600)
        link=tree/'link'
        link.symlink_to('payload')
        directory=tree/'listed'
        directory.mkdir(mode=0o700)
        rows=[{'path':'payload','type':'file','mode':0o600,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()},
              {'path':'link','type':'symlink','mode':link.lstat().st_mode&0o7777,'target':'payload'},
              {'path':'listed','type':'directory','mode':0o700}]
        proof=self.home/'runtime.inventory.json'
        proof.write_text(json.dumps({'files':rows}))
        def verify(bad=False):
            for parallel in (False,True):
                if bad:
                    with self.assertRaises((OSError,installer.InstallationError)):
                        installer.immutable_runtime(tree,proof,parallel_files=parallel)
                else:installer.immutable_runtime(tree,proof,parallel_files=parallel)
        verify()
        file.write_bytes(b'changed payload')
        verify(True)
        file.write_bytes(b'initial payload')
        file.chmod(0o640)
        verify(True)
        file.chmod(0o600)
        file.unlink()
        verify(True)
        file.mkdir(mode=0o600)
        verify(True)
        file.rmdir()
        file.write_bytes(b'initial payload')
        file.chmod(0o600)
        link.unlink()
        link.symlink_to('listed')
        verify(True)
        link.unlink()
        link.symlink_to('payload')
        (tree/'untracked').touch()
        verify(True)
        (tree/'untracked').unlink()
        operational=tree/'.zeroos-runtime'
        operational.mkdir(mode=0o700)
        rows.append({'path':'.zeroos-runtime','type':'directory','mode':0o700})
        proof.write_text(json.dumps({'files':rows}))
        (operational/'launcher.log').touch()
        verify()

    def test_first_user_slot_is_separate_from_previous_development_and_production(self):
        old = preview_identity.CODING
        new = preview_identity.FIRST_USER
        self.assertEqual(new.build, '6920901')
        self.assertNotEqual(new.build, '69209')
        self.assertNotEqual(old.namespace, new.namespace)
        self.assertTrue(set(old.apps.values()).isdisjoint(new.apps.values()))
        self.assertNotEqual(old.helper, new.helper)
        base = Path(__file__).resolve().parents[1]
        helper = preview_identity.swift_bytes(base, 'native/zer0-key-helper/KeyHelperPolicy.swift', new)
        self.assertIn(('local.zeroos.zer0.pairing.' + new.marker).encode(), helper)
        self.assertNotIn(old.marker.encode(), helper)
        profile = {'schema':3, 'buildVersion':new.build, 'identity':{'scope':'preview', 'namespace':new.namespace}}
        self.assertEqual(preview_identity.package_slot(profile), new)
        for mixed in (dict(profile,buildVersion=old.build),dict(profile,personalAccess={}),
                      dict(profile,identity={'scope':'production','namespace':new.namespace})):
            with self.assertRaises(ValueError): preview_identity.package_slot(mixed)
        self.assertTrue(identity_setup.coding_first_use(profile['identity']))
        with self.assertRaises(ValueError):
            identity_setup.require_blank_coding_root(dict(self.selection,namespace=new.namespace))

    def test_new_build_has_fresh_local_credential_slot(self):
        self.assertEqual(preview_identity.CODING.marker, 'preview20261126outcome')
        self.assertEqual(preview_identity.CODING.build, '6911706')
        with self.assertRaises(ValueError):
            preview_identity.package_slot({'schema':3,'buildVersion':'6911705','identity':{
                'scope':'preview','namespace':'zeroos-p2-preview-20261126apply'}})
        with self.assertRaises(ValueError):
            preview_identity.package_slot({'schema':3,'buildVersion':'6911704','identity':{
                'scope':'preview','namespace':'zeroos-p2-preview-20261126coding'}})

    def test_compiler_inputs_and_source_pins_are_disjoint(self):
        base=Path(__file__).resolve().parents[1]
        legacy=preview_identity.LEGACY
        coding=preview_identity.CODING
        for name in preview_identity.CODING_INPUTS:
            with self.subTest(name=name):
                original=(base/name).read_bytes()
                self.assertEqual(preview_identity.swift_bytes(base,name,legacy),original)
                compiled=preview_identity.swift_bytes(base,name,coding)
                self.assertNotIn(legacy.marker.encode(),compiled)
                self.assertIn(coding.marker.encode(),compiled)
        compiled=preview_identity.swift_bytes(base,'native/zer0-key-helper/KeyHelperPolicy.swift',coding).decode()
        self.assertIn('zer0-'+coding.marker+'-v1',compiled)
        self.assertIn('local.zeroos.zer0.pairing.'+coding.marker+'.v3',compiled)
        self.assertNotEqual(preview_identity.source_hashes(base,legacy),preview_identity.source_hashes(base,coding))
        for slot in (legacy,coding):
            policy={'schema':3,'buildVersion':slot.build,'identity':{'scope':'preview','namespace':slot.namespace}}
            self.assertEqual(preview_identity.package_slot(policy),slot)
            with self.assertRaises(ValueError):
                preview_identity.package_slot(dict(policy,buildVersion=(legacy if slot==coding else coding).build))
            if slot==coding:
                for flag in ('personalPreview','personalAccess'):
                    with self.assertRaises(ValueError):preview_identity.package_slot(dict(policy,**{flag:{}}))
            else:self.assertEqual(preview_identity.package_slot(dict(policy,personalPreview={})),legacy)

    def test_checkpoint_refusal_precedes_inventory_reads(self):
        import restore_promotion
        outside=self.home/'unexpected'
        request={'action':'initialize-local-identity','checkpoint':str(outside)}
        with mock.patch.object(restore_promotion,'tree_inventory') as inventory:
            with self.assertRaises(ValueError):identity_setup.observation(self.selection,request,{})
            inventory.assert_not_called()
        cp=self.namespace/'first-use-checkpoint'
        cp.mkdir()
        target=self.home/'unrelated'
        target.touch()
        (cp/'MANIFEST.sha256').symlink_to(target)
        with self.assertRaises(ValueError):identity_setup.coding_checkpoint(self.selection,str(cp))

    def test_changed_empty_stores_refuse(self):
        path=self.root/'memory/memories.json'
        for replacement in ({'schemaVersion':True,'memories':[],'savedAt':0},
                            {'schemaVersion':1,'memories':[{}],'savedAt':0}):
            path.write_text(json.dumps(replacement))
            with self.assertRaises(ValueError):self.observe()

    def test_preparation_never_reuses_partial_or_linked_workspace(self):
        spec=importlib.util.spec_from_file_location('coding_preview_preparer',Path(__file__).with_name('prepare-coding-preview.py'))
        preparer=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(preparer)
        acct={'uid':os.getuid(),'home':str(self.home),'username':'fixture'}
        with mock.patch.object(preparer.qualification,'actual_account',return_value=acct), mock.patch.object(preparer,'checked_pair') as verify:
            with self.assertRaises(ValueError):preparer.prepare(self.home/'absent-pair',self.home/'profile')
            verify.assert_not_called()
            saved=self.home/'old'
            self.namespace.rename(saved)
            self.namespace.symlink_to(saved)
            with self.assertRaises(ValueError):preparer.prepare(self.home/'absent-pair',self.home/'profile')
            self.assertTrue((saved/'data/.zeroos-root').exists())
            verify.assert_not_called()
            self.namespace.unlink()
            verify.side_effect=ValueError('signature refused')
            with self.assertRaises(ValueError):preparer.prepare(self.home/'absent-pair',self.home/'profile')
            self.assertFalse(os.path.lexists(self.namespace))

    def test_only_blank_plain_preview_can_observe_marker_absence(self):
        self.assertEqual(self.observe(), {'kind': 'coding-preview-first-use', 'markerAbsent': True})
        for name in ('unknown', 'identity', 'runtime'):
            (self.root / name).mkdir()
            with self.assertRaises(ValueError):
                self.observe()
            (self.root / name).rmdir()
        (self.root / 'projects' / 'previous.txt').touch()
        with self.assertRaises(ValueError):
            self.observe()

    def test_existing_or_linked_configuration_refuses_marker_free_setup(self):
        config = self.config / 'config.json'
        original = config.read_bytes()
        config.write_text(json.dumps({'dataRoot': str(self.root), 'layoutVersion': 1, 'existing': True}))
        with self.assertRaises(ValueError):
            self.observe()
        config.unlink()
        backup = self.home / 'original.json'
        backup.write_bytes(original)
        config.symlink_to(backup)
        with self.assertRaises(ValueError):
            self.observe()

    def test_other_namespaces_and_other_operations_refuse(self):
        with self.assertRaises(ValueError):
            identity_setup.setup_lifecycle(dict(self.selection, namespace='another-preview'), 'initialize-local-identity')
        with self.assertRaises(ValueError):
            identity_setup.setup_lifecycle(self.selection, 'change-data-root')


if __name__ == '__main__':
    unittest.main()
