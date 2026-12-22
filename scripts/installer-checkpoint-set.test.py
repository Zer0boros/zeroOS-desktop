"""Mac checkpoint set fixtures. Files and sockets stay inside disposable roots."""
from contextlib import contextmanager
import fcntl
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import installer_checkpoint_set as checkpoints
from installer_checkpoint_set import CheckpointSet
from installer_checkpoint_walk import _Native


class PowerLoss(BaseException):
    pass


class _CheckpointFixture(unittest.TestCase):
    def setUp(self):
        self.new_root()

    def new_root(self):
        scratch=tempfile.TemporaryDirectory(prefix='zeroos-maintenance-test-',dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.root=Path(scratch.name)
        self.data,self.config=self.root/'data',self.root/'config'
        self.data.mkdir(mode=0o700);self.config.mkdir(mode=0o700)
        (self.data/'identity').mkdir(mode=0o700)
        (self.data/'identity/store.json').write_bytes(b'fixture-identity-and-pairing')
        (self.data/'.zeroos-maintenance-pending').write_text('synthetic transaction')
        (self.data/'book').write_bytes(b'old chats')
        (self.config/'preferences.json').write_bytes(b'owner configuration')
        self.values={'trust':hashlib.sha256(b'fake trust').hexdigest(),'vpn':hashlib.sha256(b'fake vpn').hexdigest()}
        self.cp=CheckpointSet(self.root,'test-transaction')

    def verify(self):
        self.assertEqual((self.data/'book').read_bytes(),b'old chats')
        self.assertEqual((self.data/'identity/store.json').read_bytes(),b'fixture-identity-and-pairing')
        self.assertEqual((self.config/'preferences.json').read_bytes(),b'owner configuration')
        self.assertEqual((self.data/'.zeroos-maintenance-pending').read_text(),'synthetic transaction')
        self.assertEqual(self.cp.verify_witness(lambda:self.values),self.values)

    def prepare(self,quiet=lambda: True):
        return self.cp.prepare(assert_quiet=quiet,read_witness=lambda:self.values,expected_witness=dict(self.values))

    def restore(self,quiet=lambda:True):
        return self.cp.restore(assert_quiet=quiet)

    def change(self):
        (self.data/'book').write_bytes(b'failed migration')
        (self.config/'preferences.json').write_bytes(b'failed config change')

    @staticmethod
    def tool(*args):
        return subprocess.run(args,check=True,capture_output=True,env={'PATH':'/usr/bin:/bin'}).stdout


@unittest.skipUnless(sys.platform=='darwin','Requires Darwin descriptor metadata and APFS fixtures')
class CheckpointTests(_CheckpointFixture):
    @contextmanager
    def macos_provenance(self, *, copied=True, source_changes=False, lost_xattr=False):
        # A real APFS copy with fixed fixture values for the kernel stamps,
        # which cannot be assigned reliably by the process running the test.
        original=_Native._xattrs
        operation=self.cp._operation('data')
        snapshot=operation/'snapshot'
        attribute=b'com.apple.provenance'.hex()
        source=(attribute,11,hashlib.sha256(b'source-mark').hexdigest())
        stage=(attribute,11,hashlib.sha256(b'staged-mark').hexdigest())
        unknown=(attribute,11,hashlib.sha256(b'unknown-tag').hexdigest())
        ordinary=(b'com.zeroos.fixture'.hex(),4,hashlib.sha256(b'test').hexdigest())
        root_reads=0
        copied_root=None
        state={'copied':copied}

        def attributes(native, fd):
            nonlocal root_reads,copied_root
            path=Path(os.fsdecode(fcntl.fcntl(fd,fcntl.F_GETPATH,bytes(1024)).split(b'\0',1)[0]))
            rows=[row for row in original(native,fd) if row[0]!=attribute]
            if path==snapshot:
                copied_root=os.fstat(fd).st_ino
            live=path==self.data or self.data in path.parents
            restored=live and self.data.stat().st_ino==copied_root
            if path==operation:
                rows.append(stage)
            elif path==snapshot or snapshot in path.parents or restored:
                if path not in (snapshot/'book',self.data/'book') or state['copied'] is not None:
                    rows.append(stage if state['copied'] else unknown)
            elif live:
                if path==self.data:
                    root_reads+=1
                if path!=self.data/'identity/store.json':
                    rows.append(unknown if source_changes and root_reads>1 else source)
                if lost_xattr and path==self.data/'book':
                    rows.append(ordinary)
            return sorted(rows)

        with patch.object(_Native,'_xattrs',attributes):
            yield state

    def test_native_provenance_reissue_keeps_an_exact_rollback_seal(self):
        with self.macos_provenance() as state:
            evidence=self.prepare()
            self.change()
            state['copied']=False
            with self.assertRaisesRegex(ValueError,'sealed checkpoint changed'):
                self.restore()
            self.assertEqual((self.data/'book').read_bytes(),b'failed migration')
            state['copied']=True
            self.assertEqual(self.restore(),evidence)
        self.verify()

    def test_provenance_comparison_refuses_unknown_stamp_and_ordinary_metadata_loss(self):
        for copied,lost_xattr in ((False,False),(None,False),(True,True)):
            with self.subTest(copied=copied, lost_xattr=lost_xattr):
                self.new_root()
                with self.macos_provenance(copied=copied,lost_xattr=lost_xattr):
                    with self.assertRaisesRegex(ValueError,'checkpoint copy differs'):
                        self.prepare()
                self.assertFalse(self.cp.receipt.exists())

    def test_provenance_comparison_does_not_accept_changes_to_the_stopped_source(self):
        with self.macos_provenance(source_changes=True):
            with self.assertRaisesRegex(ValueError,'stopped source changed'):
                self.prepare()
        self.assertFalse(self.cp.receipt.exists())

    def test_checkpoint_never_seals_a_replacement_after_the_snapshot_scan(self):
        scan=checkpoints._scan
        snapshot=self.cp._operation('data')/'snapshot'

        def replace_after_scan(tree, *args, **kwargs):
            result=scan(tree,*args,**kwargs)
            if tree==snapshot:
                tree.rename(tree.with_name('retained-snapshot'))
                tree.mkdir(mode=0o700)
                (tree/'book').write_bytes(b'unverified replacement')
            return result

        with patch.object(checkpoints,'_scan',side_effect=replace_after_scan):
            with self.assertRaisesRegex(ValueError,'checkpoint stage changed'):
                self.prepare()
        self.assertFalse(self.cp.receipt.exists())
        self.assertEqual((self.data/'book').read_bytes(),b'old chats')
        self.assertEqual((self.config/'preferences.json').read_bytes(),b'owner configuration')

    def test_checkpoint_binding_refuses_a_sealed_snapshot_directory_replacement(self):
        self.prepare()
        snapshot=self.cp._operation('data')/'snapshot'
        snapshot.rename(snapshot.with_name('retained-snapshot'))
        snapshot.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError,'unknown folder'):
            self.cp.binding()

    def test_apfs_copies_exact_links_flags_acl_and_xattrs_then_restores_both_roots(self):
        versioned=self.data/'book'
        aliases=self.data/'aliases';aliases.mkdir(mode=0o700)
        os.link(versioned,aliases/'shared')
        (aliases/'relative').symlink_to('../book')
        (aliases/'absolute').symlink_to(versioned)
        (aliases/'dangling').symlink_to('missing')
        (aliases/'loop').symlink_to('loop')
        outside=self.root/'outside';outside.write_text('scoped target')
        (aliases/'outside').symlink_to(outside)
        self.tool('/usr/bin/xattr','-w','com.zeroos.fixture','regular metadata',str(versioned))
        self.tool('/usr/bin/xattr','-s','-w','com.zeroos.fixture','link metadata',str(aliases/'dangling'))
        self.tool('/usr/bin/xattr','-w','com.zeroos.fixture','folder metadata',str(aliases))
        self.tool('/usr/bin/xattr','-w','com.apple.ResourceFork','fixture resource fork',str(versioned))
        self.tool('/bin/chmod','+a','everyone allow read',str(versioned))
        os.chflags(versioned,stat.UF_HIDDEN)
        os.chmod(versioned,0o640)
        folded=self.data/'folder-time';folded.mkdir()
        saved_ns=900_000_000_123_456_000
        os.utime(folded,ns=(saved_ns,saved_ns))
        os.utime(aliases/'dangling',ns=(saved_ns,saved_ns),follow_symlinks=False)
        os.mkfifo(self.data/'pipe')
        acl=self.tool('/bin/ls','-le',str(versioned)).splitlines()[1:]
        self.assertTrue(any(b'allow read' in line for line in acl))
        baseline=self.prepare()
        self.assertGreater(baseline['data']['cloned'],0)
        self.assertEqual(baseline['data']['hardlinks'],1)
        self.assertEqual(baseline['data']['excluded'],1)
        self.change()
        self.assertEqual(self.restore(),baseline)
        self.verify()
        self.assertEqual(versioned.stat().st_ino,(aliases/'shared').stat().st_ino)
        self.assertEqual(versioned.stat().st_nlink,2)
        self.assertEqual(stat.S_IMODE(versioned.stat().st_mode),0o640)
        self.assertEqual(versioned.stat().st_flags,stat.UF_HIDDEN)
        self.assertEqual(self.tool('/bin/ls','-le',str(versioned)).splitlines()[1:],acl)
        self.assertEqual(self.tool('/usr/bin/xattr','-p','com.zeroos.fixture',str(versioned)).strip(),b'regular metadata')
        self.assertEqual(self.tool('/usr/bin/xattr','-s','-p','com.zeroos.fixture',str(aliases/'dangling')).strip(),b'link metadata')
        self.assertEqual(self.tool('/usr/bin/xattr','-p','com.zeroos.fixture',str(aliases)).strip(),b'folder metadata')
        self.assertEqual(self.tool('/usr/bin/xattr','-p','com.apple.ResourceFork',str(versioned)).strip(),b'fixture resource fork')
        self.assertEqual(folded.stat().st_mtime_ns,saved_ns)
        self.assertEqual((aliases/'dangling').lstat().st_mtime_ns,saved_ns)
        self.assertEqual(os.readlink(aliases/'relative'),'../book')
        self.assertEqual(os.readlink(aliases/'absolute'),str(versioned))
        self.assertEqual(os.readlink(aliases/'dangling'),'missing')
        self.assertEqual(os.readlink(aliases/'loop'),'loop')
        self.assertEqual(os.readlink(aliases/'outside'),str(outside))
        self.assertEqual(outside.read_text(),'scoped target')
        self.assertFalse(os.path.lexists(self.data/'pipe'))
        for role in ('data','config'):
            self.assertTrue((self.cp._operation(role)/'failed').is_dir())

    def test_recovery_replays_after_each_of_four_renames(self):
        for number in range(1,5):
            with self.subTest(after_rename=number):
                self.new_root()
                before=self.prepare()
                self.change()
                move=checkpoints._move
                steps=[]

                def interrupted(*args,**kwargs):
                    move(*args,**kwargs);steps.append(args[0])
                    if len(steps)==number:
                        raise PowerLoss()

                with patch.object(checkpoints,'_move',side_effect=interrupted),self.assertRaises(PowerLoss):
                    self.restore()
                self.cp=CheckpointSet(self.root,'test-transaction')
                self.assertEqual(self.restore(),before)
                self.assertEqual(self.restore(),before)
                self.verify()
                self.assertEqual((self.cp._operation('data')/'failed/book').read_bytes(),b'failed migration')
                self.assertEqual((self.cp._operation('config')/'failed/preferences.json').read_bytes(),b'failed config change')

    def test_spools_are_removed_after_success_or_failure(self):
        self.prepare();self.change();self.restore()
        for role in ('data','config'):
            operation=self.cp._operation(role)
            self.assertEqual(list(operation.rglob('*.db')),[])
            self.assertEqual(list(operation.glob('checkpoint-spool-*')),[])
            self.assertTrue((operation/'manifest/00000000.ndjson').is_file())
        self.new_root()
        with patch('installer_checkpoint_walk._walk',side_effect=OSError('controlled scan failure')), \
                self.assertRaisesRegex(OSError,'controlled scan failure'):
            self.prepare()
        operation=self.cp._operation('data')
        self.assertEqual(list(operation.rglob('*.db')),[])
        self.assertEqual(list(operation.glob('checkpoint-spool-*')),[])
        self.assertFalse(self.cp.receipt.exists())

    def test_spool_cleanup_never_removes_substituted_directory_or_database(self):
        for item in ('directory','database'):
            with self.subTest(item=item):
                self.new_root()
                operation=self.cp._operation('data')
                changed=[]

                def substitute(*_):
                    [stage]=operation.glob('checkpoint-spool-*')
                    if item=='directory':
                        stage.rename(operation/'retained')
                        stage.mkdir(mode=0o700)
                        unknown=stage/'unexpected'
                    else:
                        (stage/'scan.db').rename(stage/'retained')
                        unknown=stage/'scan.db'
                    unknown.write_bytes(b'unknown bytes')
                    changed.append(unknown)
                    raise OSError('controlled spool substitution')

                with patch('installer_checkpoint_walk._walk',side_effect=substitute), \
                        self.assertRaisesRegex(OSError,'controlled spool substitution'):
                    self.prepare()
                self.assertEqual(changed[0].read_bytes(),b'unknown bytes')
                self.assertFalse(self.cp.receipt.exists())

    def test_busy_selected_roots_block_both_seal_and_swaps(self):
        with self.assertRaisesRegex(ValueError,'roots are busy'):
            self.prepare(lambda:False)
        self.assertFalse(self.cp.receipt.exists())
        self.prepare();self.change()
        observed=[]

        def busy():
            observed.append(True)
            return len(observed)<2

        with self.assertRaisesRegex(ValueError,'roots are busy'):
            self.restore(busy)
        self.assertEqual((self.data/'book').read_bytes(),b'failed migration')
        self.assertEqual(self.restore()['data']['excluded'],0)
        self.verify()

    def test_replaced_configuration_or_tampered_manifest_refuses_before_data_swap(self):
        self.prepare();self.change()
        unknown=self.root/'unknown-config';self.config.rename(unknown)
        self.config.mkdir(mode=0o700)
        with self.assertRaisesRegex(ValueError,'unknown folder'):
            self.restore()
        self.assertEqual((self.data/'book').read_bytes(),b'failed migration')
        self.config.rmdir();unknown.rename(self.config)
        artifact=self.cp._operation('config')/'manifest/00000000.ndjson'
        artifact.write_text('altered manifest\n')
        with self.assertRaisesRegex(ValueError,'manifest segment changed'):
            self.restore()
        self.assertEqual((self.data/'book').read_bytes(),b'failed migration')

    def test_unexpected_special_node_in_snapshot_refuses_before_rename(self):
        self.prepare();self.change()
        snapshot=self.cp._operation('config')/'snapshot'
        times=snapshot.stat()
        os.mkfifo(snapshot/'unknown-pipe')
        os.utime(snapshot,ns=(times.st_atime_ns,times.st_mtime_ns))
        with self.assertRaisesRegex(ValueError,'unexpected special filesystem object'):
            self.restore()
        self.assertEqual((self.data/'book').read_bytes(),b'failed migration')
        self.assertEqual((self.config/'preferences.json').read_bytes(),b'failed config change')

    def test_witness_reports_changes_without_writing_trust_or_vpn(self):
        self.prepare();self.change()
        self.values['vpn']='b'*64
        with self.assertRaises(checkpoints.WitnessRefusal) as observed:
            self.cp.verify_witness(lambda:self.values)
        self.assertEqual(observed.exception.warnings,('vpn-changed',))
        self.restore()
        self.assertEqual((self.data/'book').read_bytes(),b'old chats')
        self.assertEqual((self.config/'preferences.json').read_bytes(),b'owner configuration')
        self.assertEqual(self.values['vpn'],'b'*64)
        with self.assertRaises(checkpoints.WitnessRefusal) as invalid:
            self.cp.verify_witness(lambda:{**self.values,'other':'c'*64})
        self.assertEqual(invalid.exception.warnings,('witness-unavailable',))

    def test_external_hardlink_refuses_without_switching_active_roots(self):
        outside=self.root/'unmanaged';os.link(self.data/'book',outside)
        with self.assertRaisesRegex(ValueError,'hardlink reaches outside'):
            self.prepare()
        self.assertFalse(self.cp.receipt.exists())
        self.assertEqual(outside.read_bytes(),b'old chats')
        self.assertEqual((self.config/'preferences.json').read_bytes(),b'owner configuration')

    def test_scope_rejects_links_as_root_escapes_and_overlapping_roots(self):
        outside=self.root/'outside';outside.symlink_to('/private/tmp')
        with self.assertRaisesRegex(ValueError,'real selected locations'):
            CheckpointSet(self.root,'test-transaction',data=outside/'outside-dir')
        with self.assertRaisesRegex(ValueError,'overlap'):
            CheckpointSet(self.root,'test-transaction',data=self.config)
        with self.assertRaisesRegex(ValueError,'test root'):
            CheckpointSet(Path('/private/tmp'),'test-transaction')


@unittest.skipUnless(sys.platform=='darwin','Requires Darwin volumes and metadata')
class ScaleAndVolumeTests(_CheckpointFixture):
    # Select only these two opt-in methods explicitly. The routine-safe wrapper
    # uses CheckpointTests to avoid large IO and mounting a private disk image.
    def test_more_than_the_previous_entry_cap_with_segmented_manifest(self):
        many=self.data/'many';many.mkdir()
        for index in range(65_537):
            (many/f'{index:05d}').touch()
        proof=self.prepare()
        self.assertGreater(proof['data']['entries'],65_536)
        self.assertGreater(len(list((self.cp._operation('data')/'manifest').glob('*.ndjson'))),32)
        self.change();self.restore();self.verify()
        with os.scandir(self.data/'many') as entries:
            self.assertEqual(sum(1 for entry in entries),65_537)

    def test_independent_apfs_and_hfs_volumes_use_their_own_snapshot_parents(self):
        for filesystem in ('APFS','HFS+'):
            with self.subTest(filesystem=filesystem):
                self.new_root()
                mount=self.root/'mount';mount.mkdir(mode=0o700)
                image=self.root/'fixture.dmg'
                self.tool('/usr/bin/hdiutil','create','-size','96m','-fs',filesystem,'-volname','zeroOS-test',str(image))
                self.tool('/usr/bin/hdiutil','attach','-mountpoint',str(mount),'-nobrowse','-noautoopen','-owners','on',str(image))
                try:
                    external=mount/'external';external.mkdir(mode=0o700)
                    (external/'book').write_bytes(b'other volume')
                    checkpoint=CheckpointSet(self.root,'separate-volume',data=external)
                    result=checkpoint.prepare(assert_quiet=lambda:True,read_witness=lambda:self.values,expected_witness=self.values)
                    self.assertNotEqual(external.stat().st_dev,self.config.stat().st_dev)
                    self.assertEqual((checkpoint._operation('data')/'snapshot').stat().st_dev,external.stat().st_dev)
                    if filesystem=='APFS':
                        self.assertEqual(result['data']['cloned'],1)
                    else:
                        self.assertEqual(result['data']['copied'],1)
                    (external/'book').write_bytes(b'changed')
                    (self.config/'preferences.json').write_bytes(b'changed config')
                    checkpoint.restore(assert_quiet=lambda:True)
                    self.assertEqual((external/'book').read_bytes(),b'other volume')
                    self.assertEqual((self.config/'preferences.json').read_bytes(),b'owner configuration')
                finally:
                    self.tool('/usr/bin/hdiutil','detach',str(mount))


if __name__=='__main__':
    unittest.main()
