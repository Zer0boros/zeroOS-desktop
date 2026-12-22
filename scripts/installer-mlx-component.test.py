"""Safe journal fixtures. No wheel execution, models, or installed runtime."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import installer_component_retention as retention
import installer_mlx_component as mlx
from installer_component_artifacts import Artifact, ComponentPin, _mlx


class Interrupted(BaseException):
    pass


class MlxComponentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-component-test-mlx-',dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.legacy = self.root/'runtime/mlx/bin/python'
        self.legacy.parent.mkdir(parents=True)
        self.legacy.write_bytes(b'existing temporary interpreter')
        self.assertEqual(mlx.selected_python(self.root),self.legacy)
        base = patch.object(mlx, '_base', return_value=Path('/unused/system-python'))
        builder = patch.object(mlx, '_build', side_effect=self.build)
        base.start()
        builder.start()
        self.addCleanup(base.stop)
        self.addCleanup(builder.stop)

    def wheels(self, version):
        stage = Path(tempfile.mkdtemp(prefix='verified-wheels-',dir=self.root))
        name = 'mlx-'+version+'-py3-none-any.whl'
        data = b'synthetic wheel content '+version.encode()
        (stage/name).write_bytes(data)
        pin = ComponentPin('mlx',version,(Artifact(name,hashlib.sha256(data).hexdigest(),len(data)),),
                           '3.12.14','0'*64,(('mlx',version),))
        return stage,pin

    @staticmethod
    def build(candidate,scratch,stage,pin):
        interpreter = candidate/'bin/python'
        interpreter.parent.mkdir()
        interpreter.write_text('synthetic interpreter '+pin.version)
        interpreter.chmod(0o700)

    def update(self, version):
        stage,pin = self.wheels(version)
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'updated')
        return stage,pin,mlx.selected_python(self.root)

    def test_core_pin_is_the_complete_supported_package_manifest(self):
        path = Path.cwd()/'server/mlx-offline-component.json'
        pin = _mlx(json.loads(path.read_text()))
        self.assertEqual(len(pin.artifacts),38)
        self.assertEqual(dict(pin.wheel_versions)['mlx'],'0.32.4')
        self.assertEqual(dict(pin.wheel_versions)['mlx-lm'],'0.32.2')
        self.assertEqual(dict(pin.wheel_versions)['packaging'],'26.3')
        self.assertEqual(dict(pin.wheel_versions)['idna'],'3.20')

    def test_install_verify_repeat_and_refuse_recovery_after_commit(self):
        stage,pin,current = self.update('0.32.4')
        self.assertEqual(current.relative_to(self.root).as_posix(),'runtimes/mlx/0.32.4/bin/python')
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'already-current')
        with self.assertRaisesRegex(ValueError,'already committed'):
            mlx.prepare_recovery(self.root,pin)
        self.assertEqual(mlx.selected_python(self.root),current)
        self.assertEqual(self.legacy.read_bytes(),b'existing temporary interpreter')

    def test_interrupted_first_install_restores_legacy(self):
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.selected_python(self.root),self.legacy)
        self.assertEqual(self.legacy.read_bytes(),b'existing temporary interpreter')
        kept = list(self.root.glob('runtimes/mlx/.build-*/retained-candidate/bin/python'))
        self.assertEqual(len(kept),1)
        self.assertEqual(kept[0].read_text(),'synthetic interpreter 0.32.4')

    def test_selection_switch_waits_for_probe_and_yields_previous_version_on_failure(self):
        _,_,previous = self.update('0.32.3')
        stage,pin = self.wheels('0.32.4')

        def failed_probe(candidate,scratch,stage,pin):
            self.assertEqual(mlx.selected_python(self.root),previous)
            self.build(candidate,scratch,stage,pin)
            raise ValueError('simulated probe failure')

        with patch.object(mlx,'_build',side_effect=failed_probe), self.assertRaisesRegex(ValueError,'probe failure'):
            mlx.prepare(self.root,stage,pin).apply()
        self.assertEqual(mlx.selected_python(self.root),previous)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.selected_python(self.root),previous)

    def interrupt_after_select(self, stage, pin):
        select = mlx._select

        def interrupted(directory, expected, desired):
            select(directory,expected,desired)
            raise Interrupted()

        with patch.object(mlx,'_select',side_effect=interrupted), self.assertRaises(Interrupted):
            mlx.prepare(self.root,stage,pin).apply()

    def test_interrupted_after_selector_publication_restores_previous(self):
        _,_,previous = self.update('0.32.3')
        self.assertTrue(mlx.prove_previous(self.root))
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertFalse(mlx.prove_previous(self.root))
        with self.assertRaisesRegex(ValueError,'approved receipt'):
            mlx.selected_python(self.root)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.selected_python(self.root),previous)
        self.assertTrue(mlx.prove_previous(self.root))

    def test_recovered_version_can_retry_and_keeps_the_exact_receipt(self):
        _,_,previous = self.update('0.32.3')
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        directory = self.root/'runtimes/mlx'
        journal = directory/'update-0.32.4.json'
        original = journal.read_bytes()
        history = directory/('.build-'+json.loads(original)['operation'])
        pending = mlx.prepare(self.root,stage,pin)
        self.assertEqual(journal.read_bytes(),original)
        self.assertEqual(pending.apply(),'updated')
        self.assertEqual((history/'rolled-back-receipt.json').read_bytes(),original)
        self.assertTrue((history/'retained-candidate/bin/python').is_file())
        self.assertTrue(previous.is_file())
        self.assertEqual(mlx.selected_python(self.root),directory/'0.32.4/bin/python')

    def archived_rollbacks(self, count, version='0.32.4'):
        directory = self.root/'runtimes/mlx'
        stage,pin = self.wheels(version)
        archived = []
        for _ in range(count):
            self.interrupt_after_select(stage,pin)
            self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
            raw = (directory/('update-'+version+'.json')).read_bytes()
            history = directory/('.build-'+json.loads(raw)['operation'])
            archived.append((history,raw))
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'updated')
        return archived

    def test_pruning_keeps_newest_archive_and_exact_receipts(self):
        _,_,previous = self.update('0.32.3')
        all_copies = self.archived_rollbacks(3)
        self.assertEqual(mlx.prune_retained(self.root),2)
        for index,(history,raw) in enumerate(all_copies):
            self.assertEqual((history/'retained-candidate').exists(),index==2)
            self.assertEqual((history/'rolled-back-receipt.json').read_bytes(),raw)
        self.assertEqual(mlx.prune_retained(self.root),0)
        self.assertEqual(previous.read_text(),'synthetic interpreter 0.32.3')
        self.assertEqual(mlx.selected_python(self.root).read_text(),'synthetic interpreter 0.32.4')

    def test_committing_a_different_version_archives_obsolete_rollbacks(self):
        _,_,previous = self.update('0.32.3')
        directory = self.root/'runtimes/mlx'
        failures = []
        for version in ('0.32.4','0.32.5','0.32.8'):
            stage,pin = self.wheels(version)
            self.interrupt_after_select(stage,pin)
            self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
            journal = directory/('update-'+version+'.json')
            raw = journal.read_bytes()
            parent = directory/('.build-'+json.loads(raw)['operation'])
            failures.append((journal,parent,raw))
        self.assertEqual(mlx.prune_retained(self.root),0)
        self.assertTrue(all(journal.is_file() for journal,_,_ in failures))
        _,_,current = self.update('0.32.6')
        self.assertEqual(mlx.prune_retained(self.root),1)
        for index,(journal,parent,raw) in enumerate(failures[:2]):
            self.assertFalse(journal.exists())
            self.assertEqual((parent/'rolled-back-receipt.json').read_bytes(),raw)
            self.assertEqual((parent/'retained-candidate').exists(),index==1)
        journal,parent,raw = failures[2]
        self.assertEqual(journal.read_bytes(),raw)
        self.assertTrue((parent/'retained-candidate').is_dir())
        self.assertEqual(mlx.selected_python(self.root),current)
        self.assertEqual(previous.read_text(),'synthetic interpreter 0.32.3')

    def test_pruning_keeps_newer_rollback_even_if_an_older_version_is_archived_late(self):
        self.update('0.32.3')
        directory = self.root/'runtimes/mlx'
        created = []
        for version in ('0.32.4','0.32.8','0.32.8'):
            stage,pin = self.wheels(version)
            self.interrupt_after_select(stage,pin)
            self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
            raw = (directory/('update-'+version+'.json')).read_bytes()
            parent = directory/('.build-'+json.loads(raw)['operation'])
            created.append((parent,raw))
        self.update('0.32.6')
        self.assertEqual(mlx.prune_retained(self.root),1)
        for index,(parent,raw) in enumerate(created[:2]):
            self.assertEqual((parent/'retained-candidate').exists(),index==1)
            self.assertEqual((parent/'rolled-back-receipt.json').read_bytes(),raw)
        self.assertTrue((created[2][0]/'retained-candidate').is_dir())

    def test_archive_registration_failure_preserves_the_normal_recovery_receipt(self):
        _,_,previous = self.update('0.32.3')
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        journal = self.root/'runtimes/mlx/update-0.32.4.json'
        raw = journal.read_bytes()
        original = journal.lstat()
        archive = journal.parent/('.build-'+json.loads(raw)['operation'])/'rolled-back-receipt.json'
        with patch.object(mlx,'bind_archive',side_effect=OSError('fixture registration failure')):
            with self.assertRaisesRegex(OSError,'fixture registration failure'):
                mlx.prepare(self.root,stage,pin).apply()
        self.assertEqual(journal.read_bytes(),raw)
        self.assertTrue(os.path.samestat(journal.lstat(),original))
        self.assertFalse(archive.exists())
        self.assertEqual(mlx.selected_python(self.root),previous)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'updated')
        self.assertEqual(archive.read_bytes(),raw)

    def test_archive_registration_can_resume_before_the_receipt_move(self):
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        journal = self.root/'runtimes/mlx/update-0.32.4.json'
        raw = journal.read_bytes()
        seal = self.root/'.mlx-retention'/(json.loads(raw)['operation']+'.json')
        move = mlx._rename

        def interrupt_archive(source,destination,expected):
            if source == journal:
                raise Interrupted()
            move(source,destination,expected)

        with patch.object(mlx,'_rename',side_effect=interrupt_archive), self.assertRaises(Interrupted):
            mlx.prepare(self.root,stage,pin).apply()
        original = seal.read_bytes()
        self.assertEqual(journal.read_bytes(),raw)
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'updated')
        self.assertEqual(seal.read_bytes(),original)

    def test_pruning_ignores_receipt_times_and_uses_durable_rollback_order(self):
        copies = self.archived_rollbacks(3)
        for index,(parent,raw) in enumerate(copies):
            stamp = (4-index) * 1_000_000_000_000
            os.utime(parent/'rolled-back-receipt.json',ns=(stamp,stamp))
            self.assertEqual(json.loads(raw)['rollbackOrder'],index+1)
        self.assertEqual(mlx.prune_retained(self.root),2)
        self.assertEqual([bool((parent/'retained-candidate').exists()) for parent,_ in copies],[False,False,True])

    def test_legacy_recovery_is_readable_and_keeps_the_unordered_archive(self):
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        journal = self.root/'runtimes/mlx/update-0.32.4.json'
        legacy = json.loads(journal.read_text())
        legacy.update(schema=1)
        legacy.pop('rollbackOrder',None)
        legacy_raw = json.dumps(legacy).encode()
        journal.write_bytes(legacy_raw)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.prepare(self.root,stage,pin).apply(),'updated')
        legacy_archive = journal.parent/('.build-'+legacy['operation'])
        newer = self.archived_rollbacks(2,'0.32.5')
        self.assertEqual(mlx.prune_retained(self.root),1)
        self.assertTrue((legacy_archive/'retained-candidate').is_dir())
        self.assertEqual((legacy_archive/'rolled-back-receipt.json').read_bytes(),legacy_raw)
        self.assertFalse((newer[0][0]/'retained-candidate').exists())
        self.assertTrue((newer[1][0]/'retained-candidate').is_dir())

    def test_pruning_registration_has_no_lifetime_entry_cap(self):
        seal_directory = self.root/'.mlx-retention'
        seal_directory.mkdir(mode=0o700)
        for index in range(4097):
            (seal_directory/('owner-keeps-'+str(index))).touch(mode=0o600)
        copies = self.archived_rollbacks(2)
        self.assertEqual(mlx.prune_retained(self.root),1)
        self.assertFalse((copies[0][0]/'retained-candidate').exists())
        self.assertTrue((copies[1][0]/'retained-candidate').is_dir())
        self.assertEqual(len(list(seal_directory.iterdir())),4098)

    def test_pruning_finishes_sidecar_cleanup_after_payload_removal(self):
        copies = self.archived_rollbacks(3)
        seals = self.root/'.mlx-retention'
        with patch.object(retention,'_remove_certificate',side_effect=Interrupted):
            with self.assertRaises(Interrupted):
                mlx.prune_retained(self.root)
        self.assertFalse((copies[1][0]/'retained-candidate').exists())
        self.assertEqual(len(list(seals.iterdir())),3)
        self.assertEqual(mlx.prune_retained(self.root),1)
        self.assertEqual(len(list(seals.iterdir())),1)
        self.assertTrue((copies[2][0]/'retained-candidate').is_dir())
        for parent,raw in copies:
            self.assertEqual((parent/'rolled-back-receipt.json').read_bytes(),raw)

    def test_pruning_preserves_a_substituted_sidecar_after_payload_removal(self):
        copies = self.archived_rollbacks(2)
        seals = self.root/'.mlx-retention'
        retired = seals/(copies[0][0].name[len('.build-'):]+'.json')
        original_remove = retention._remove_certificate

        def substitute_then_remove(directory,directory_id,operation,stamp):
            swap = seals/'unknown'
            swap.write_bytes(retired.read_bytes())
            swap.chmod(0o600)
            swap.replace(retired)
            original_remove(directory,directory_id,operation,stamp)

        with patch.object(retention,'_remove_certificate',side_effect=substitute_then_remove):
            self.assertEqual(mlx.prune_retained(self.root),1)
        self.assertTrue(retired.is_file())
        self.assertFalse((copies[0][0]/'retained-candidate').exists())
        self.assertTrue((copies[1][0]/'retained-candidate').is_dir())

    def test_pruning_preserves_unsealed_replaced_and_pending_entries(self):
        copies = self.archived_rollbacks(5)
        legacy,replaced,changed,replaced_receipt,newest = [folder for folder,_ in copies]
        (self.root/'.mlx-retention'/(legacy.name[len('.build-'):]+'.json')).unlink()
        replaced_payload = replaced/'retained-candidate'
        replaced_payload.rename(replaced/'original-candidate')
        replaced_payload.mkdir(mode=0o700)
        (replaced_payload/'unknown').write_bytes(b'preserve')
        changed_file = changed/'retained-candidate/bin/python'
        same_bytes = changed_file.with_name('same-bytes')
        same_bytes.write_bytes(changed_file.read_bytes())
        same_bytes.chmod(0o700)
        os.replace(same_bytes,changed_file)
        receipt = replaced_receipt/'rolled-back-receipt.json'
        identical = receipt.with_name('identical')
        identical.write_bytes(receipt.read_bytes())
        identical.chmod(0o600)
        os.replace(identical,receipt)
        stage,pin = self.wheels('0.32.5')
        self.interrupt_after_select(stage,pin)
        self.assertEqual(mlx.prune_retained(self.root),0)
        self.assertEqual(mlx.prepare_recovery(self.root,pin).apply(),'recovered')
        self.assertEqual(mlx.prune_retained(self.root),0)
        self.assertEqual((replaced_payload/'unknown').read_bytes(),b'preserve')
        for folder,_ in copies:
            self.assertTrue((folder/'retained-candidate').is_dir())

    def test_pruning_resumes_intact_quarantine(self):
        copies = self.archived_rollbacks(3)
        older = copies[1][0]
        oldest = copies[0][0]
        with patch.object(retention,'_remove',side_effect=Interrupted):
            with self.assertRaises(Interrupted):
                mlx.prune_retained(self.root)
        self.assertFalse((older/'retained-candidate').exists())
        self.assertTrue((older/'.pruning-retained-candidate/bin/python').is_file())
        self.assertEqual(mlx.prune_retained(self.root),2)
        self.assertFalse((older/'.pruning-retained-candidate').exists())
        self.assertFalse((oldest/'retained-candidate').exists())

    def test_altered_ready_candidate_blocks_recovery_without_moving_any_slot(self):
        _,_,previous = self.update('0.32.3')
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        candidate = self.root/'runtimes/mlx/0.32.4/bin/python'
        candidate.write_text('changed candidate')
        with self.assertRaisesRegex(ValueError,'changed before recovery'):
            mlx.prepare_recovery(self.root,pin).apply()
        self.assertEqual(candidate.read_text(),'changed candidate')
        self.assertEqual(previous.read_text(),'synthetic interpreter 0.32.3')
        self.assertEqual((self.root/'runtimes/mlx/current').readlink().as_posix(),'0.32.4')

    def test_prior_runtime_tamper_blocks_recovery_and_preserves_current(self):
        _,_,previous = self.update('0.32.3')
        stage,pin = self.wheels('0.32.4')
        self.interrupt_after_select(stage,pin)
        previous.write_text('unknown old runtime')
        with self.assertRaisesRegex(ValueError,'approved receipt'):
            mlx.prepare_recovery(self.root,pin).apply()
        self.assertEqual((self.root/'runtimes/mlx/current').readlink().as_posix(),'0.32.4')
        self.assertEqual(previous.read_text(),'unknown old runtime')

    def test_stage_tamper_between_native_approval_and_application_refuses(self):
        stage,pin = self.wheels('0.32.4')
        pending = mlx.prepare(self.root,stage,pin)
        (stage/pin.artifacts[0].name).write_bytes(b'x' * pin.artifacts[0].size)
        with self.assertRaisesRegex(ValueError,'wheel changed'):
            pending.apply()
        self.assertEqual(mlx.selected_python(self.root),self.legacy)

    def test_downgrade_refused_and_unknown_selector_preserved(self):
        _,_,current = self.update('0.32.4')
        stage,pin = self.wheels('0.32.3')
        with self.assertRaisesRegex(ValueError,'newer MLX runtime'):
            mlx.prepare(self.root,stage,pin)
        self.assertEqual(mlx.selected_python(self.root),current)
        link = (self.root/'runtimes/mlx/current')
        link.unlink()
        link.write_text('unexpected file')
        with self.assertRaisesRegex(ValueError,'unknown object'):
            mlx.prepare(self.root,stage,pin)
        self.assertEqual(link.read_text(),'unexpected file')


if __name__=='__main__':
    unittest.main()
