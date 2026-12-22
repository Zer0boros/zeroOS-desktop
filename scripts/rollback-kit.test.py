"""Qualification helper regressions. No installed app or Owner data."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import subprocess
import unittest
from unittest import mock
import rollback_kit as kit
from rollback_kit import inventory, inventory_digest, verify_kit, seal_kit, RollbackKitError

class InventoryTests(unittest.TestCase):
    def test_complete_entries_content_mode_and_symlink(self):
        root=Path(tempfile.mkdtemp(prefix='inventory-',dir=os.environ['TMPDIR']))
        (root/'dir').mkdir();(root/'dir/file').write_bytes(b'abc');(root/'link').symlink_to('dir/file')
        entries=inventory(root)
        self.assertEqual(len(entries),4)
        self.assertEqual(next(e for e in entries if e['path']=='dir/file')['sha256'],hashlib.sha256(b'abc').hexdigest())
        self.assertEqual(next(e for e in entries if e['path']=='link')['target'],'dir/file')
        self.assertEqual(inventory_digest(entries),inventory_digest(inventory(root)))
        (root/'dir/file').write_bytes(b'abd');self.assertNotEqual(inventory_digest(entries),inventory_digest(inventory(root)))
    def test_external_link_is_not_a_closed_dependency(self):
        root=Path(tempfile.mkdtemp(prefix='inventory-',dir=os.environ['TMPDIR']));(root/'external').symlink_to('/usr/bin')
        with self.assertRaisesRegex(RollbackKitError,'LINK_OUTSIDE_KIT'):inventory(root)
    def test_exact_record_hash_required_before_component_reads(self):
        root=Path(tempfile.mkdtemp(prefix='record-',dir=os.environ['TMPDIR']));(root/'rollback-set.json').write_text('{}')
        with self.assertRaisesRegex(RollbackKitError,'RECORD_HASH_MISMATCH'):verify_kit(root,'0'*64)
    def test_running_marker_refuses_without_publishing_a_record(self):
        root=Path(tempfile.mkdtemp(prefix='seal-',dir=os.environ['TMPDIR']));(root/'checkpoint').mkdir()
        (root/'checkpoint/last-session.json').write_text('{"schemaVersion":1,"state":"running"}')
        with self.assertRaisesRegex(RollbackKitError,'MARKER_NOT_CLEAN'):seal_kit(root)
        self.assertFalse((root/'rollback-set.json').exists())
    def test_schema1_refuses_before_component_reads(self):
        root=Path(tempfile.mkdtemp(prefix='schema-',dir=os.environ['TMPDIR']));data=b'{"schema":1,"kind":"matched-rollback-kit"}';(root/'rollback-set.json').write_bytes(data)
        with self.assertRaisesRegex(RollbackKitError,'RECORD_SCHEMA_INVALID'):verify_kit(root,hashlib.sha256(data).hexdigest())
    def test_platform_binds_os_build_and_extra_absence(self):
        value=kit.platform_tuple();self.assertIn('BuildVersion',value);self.assertEqual(value['ProductVersionExtra'],{'present':False,'value':None})
    def test_git_tree_is_derived_from_bytes_modes_and_links(self):
        root=Path(tempfile.mkdtemp(prefix='git-tree-',dir=os.environ['TMPDIR']));(root/'file').write_bytes(b'abc');(root/'dir').mkdir();(root/'dir/link').symlink_to('../file')
        first=kit.git_tree(root);(root/'file').write_bytes(b'abd');self.assertNotEqual(kit.git_tree(root),first);(root/'file').write_bytes(b'abc');(root/'file').chmod(0o755);self.assertNotEqual(kit.git_tree(root),first);(root/'file').chmod(0o644);(root/'dir/link').unlink();(root/'dir/link').symlink_to('other');self.assertNotEqual(kit.git_tree(root),first)
    def test_git_non_execute_permission_bits_are_not_git_mode(self):
        root=Path(tempfile.mkdtemp(prefix='git-mode-',dir=os.environ['TMPDIR']));p=root/'file';p.write_bytes(b'abc');p.chmod(0o644);first=kit.git_tree(root);p.chmod(0o664);self.assertEqual(kit.git_tree(root),first)
    def test_version_extra_presence_is_bound_even_when_empty(self):
        with mock.patch.object(kit.plistlib,'loads',return_value={'ProductVersionExtra':''}):
            self.assertEqual(kit.platform_tuple()['ProductVersionExtra'],{'present':True,'value':''})
class GitModeOracleTests(unittest.TestCase):
    def git_oracle(self, root):
        repo=Path(tempfile.mkdtemp(prefix='git-oracle-',dir=os.environ['TMPDIR']))
        env={'PATH':'/usr/bin:/bin','HOME':str(repo),'TMPDIR':os.environ['TMPDIR'],
             'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','LC_ALL':'C'}
        subprocess.run(['/usr/bin/git','init','--bare','--quiet',str(repo)],check=True,env=env)
        args=['/usr/bin/git','--git-dir='+str(repo),'--work-tree='+str(root),
              '-c','core.filemode=true','-c','core.autocrlf=false',
              '-c','core.attributesfile=/dev/null','-c','core.excludesfile=/dev/null']
        subprocess.run(args+['add','--force','--all'],check=True,env=env)
        tree=subprocess.check_output(args+['write-tree'],text=True,env=env).strip()
        rows=subprocess.check_output(args+['ls-tree','-r','-z',tree],env=env)
        modes={row.split(b'\t',1)[1].decode():row.split(b' ',1)[0].decode()
               for row in rows.split(b'\0') if row}
        return tree,modes
    def test_regular_modes_match_real_git_owner_execute_rule(self):
        root=Path(tempfile.mkdtemp(prefix='git-owner-mode-',dir=os.environ['TMPDIR']))
        p=root/'file';p.write_bytes(b'same regular-file bytes\n')
        for mode,expected in [(0o644,'100644'),(0o664,'100644'),(0o674,'100644'),
                              (0o654,'100644'),(0o645,'100644'),(0o744,'100755'),
                              (0o755,'100755'),(0o700,'100755')]:
            with self.subTest(mode=oct(mode)):
                p.chmod(mode);tree,modes=self.git_oracle(root);actual=kit.git_tree(root)
                print(json.dumps({'kind':'R24_GIT_MODE_ORACLE','mode':oct(mode),
                                  'gitMode':modes['file'],'gitTree':tree,'helperTree':actual,
                                  'matches':actual==tree}),flush=True)
                self.assertEqual(modes['file'],expected)
                self.assertEqual(actual,tree)
    def test_real_git_symlink_and_tree_ordering_unchanged(self):
        root=Path(tempfile.mkdtemp(prefix='git-order-',dir=os.environ['TMPDIR']))
        for name in ['a.b','a-b','a0','file','é']:(root/name).write_bytes(b'abc')
        for name in ['a','ab']:(root/name).mkdir();(root/name/'child').write_bytes(b'abc')
        (root/'link').symlink_to('file');tree,modes=self.git_oracle(root)
        self.assertEqual(modes['link'],'120000');self.assertEqual(kit.git_tree(root),tree)
    def test_posix_mode_drift_refuses_even_with_equal_git_tree(self):
        root=Path(tempfile.mkdtemp(prefix='git-inventory-mode-',dir=os.environ['TMPDIR']))
        (root/'code').mkdir();p=root/'code/file';p.write_bytes(b'abc');p.chmod(0o644)
        binding=kit.tree_binding(root,'code');before,_=self.git_oracle(root/'code')
        p.chmod(0o664);after,_=self.git_oracle(root/'code')
        self.assertEqual(before,after);self.assertEqual(kit.git_tree(root/'code'),before)
        with self.assertRaisesRegex(RollbackKitError,'CODE_ENTRY_MISMATCH'):
            kit.verify_tree(root,binding,'CODE')

if __name__=='__main__':unittest.main()
