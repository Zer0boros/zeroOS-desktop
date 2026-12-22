"""Exercise the real closure path with synthetic inputs; never build, sign or launch an app."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('qualification_packager',Path(__file__).with_name('qualification-package.py'))
package=importlib.util.module_from_spec(spec);spec.loader.exec_module(package)
HELPER=Path('runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper')

class InventoryReached(Exception):pass

class ArchiveClosureTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='next6-package-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.source=self.root/'source';self.source.mkdir()
        self.node=self.root/'node';self.node.write_bytes(b'synthetic-node')
        self.python=self.root/'python';self.python.mkdir()
        self.deps=self.root/'dependencies';self.deps.mkdir()
        self.output=self.root/'output'
        def source(name,content):
            p=self.source/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(content);return p
        source('runtime-manifest.json',json.dumps({'sha256':package.sha(self.node)}))
        source('package-lock.json',json.dumps({'packages':{}}))
        source('native/zer0/FrontendServer.swift','synthetic')
        source('native/zer0/FrontendServiceMain.swift','synthetic')
        source('server/native/coding-check-helper.c','synthetic')
        self.helper=source(HELPER,'synthetic-pinned-helper');self.helper.chmod(0o755)
        source('server/archiveEngine.lock.json',json.dumps({'version':'3.8.9','architecture':'arm64','helperSha256':package.sha(self.helper)}))
        self.inventory=None

    def run_closure(self,**inputs):
        real_inventory=package.write_release_inventory
        def inventory(root,destination):
            real_inventory(root,destination)
            self.inventory=json.loads(destination.read_text())
            raise InventoryReached()
        def git(args,**kwargs):
            if args[1]=='status':return b''
            return ('a' if args[-1]=='HEAD' else 'b')*40+'\n'
        def build(args,**kwargs):
            if args[0] in ('/usr/bin/xcrun','/usr/bin/clang'):
                Path(args[-1]).write_bytes(b'synthetic-compiled-output')
            else:
                frontend=Path(kwargs['env']['ZEROOS_VALIDATE_SAFE_BUILD_OUTDIR']);frontend.mkdir();(frontend/'index.html').write_text('synthetic')
        with patch.object(package,'ROOT',self.source),patch.object(package,'PYTHON_PINS',{}),patch.object(package.subprocess,'check_output',side_effect=git),patch.object(package.subprocess,'run',side_effect=build),patch.object(package,'write_manifest',return_value={'digest':'c'*64}),patch.object(package,'write_release_inventory',side_effect=inventory):
            package.build(self.output,self.node,self.python,self.deps,build_version='70000',**inputs)

    def test_helper_is_in_real_closure_before_inventory(self):
        with self.assertRaises(InventoryReached):self.run_closure()
        packaged=self.output/'closure/release'/HELPER
        self.assertTrue(packaged.is_file(),'required archive backend missing from qualified runtime')
        self.assertFalse(packaged.is_symlink())
        self.assertEqual(packaged.read_bytes(),self.helper.read_bytes())
        self.assertTrue(packaged.stat().st_mode & 0o111)
        self.assertIn(str(HELPER),(self.output/'closure/release-inventory.json').read_text())

    def test_explicit_existing_helper_input_uses_the_same_pin_and_inventory(self):
        external=self.root/'existing-helper';self.helper.rename(external)
        with self.assertRaises(InventoryReached):self.run_closure(archive_helper=external)
        self.assertEqual((self.output/'closure/release'/HELPER).read_bytes(),external.read_bytes())
        self.assertIn(str(HELPER),(self.output/'closure/release-inventory.json').read_text())

    def test_missing_changed_symlink_and_nonexecutable_inputs_refuse_before_output(self):
        original=self.helper.read_bytes()
        for kind in ('missing','changed','symlink','nonexecutable'):
            with self.subTest(kind=kind):
                self.output=self.root/('output-'+kind)
                if self.helper.exists() or self.helper.is_symlink():self.helper.unlink()
                if kind=='symlink':
                    target=self.root/'target';target.write_bytes(original);self.helper.symlink_to(target)
                elif kind!='missing':self.helper.write_bytes(b'changed' if kind=='changed' else original);self.helper.chmod(0o600 if kind=='nonexecutable' else 0o755)
                with self.assertRaises((ValueError,OSError)):self.run_closure()
                self.assertFalse(self.output.exists(),'invalid input must refuse before staging a closure')

if __name__=='__main__':unittest.main()
