"""Native complete-framework staging/relocation; engineering CLT is input only."""
import json,os,shutil,tempfile,unittest
from pathlib import Path
import rollback_python as py
import rollback_kit as kit

class PythonRuntimeTests(unittest.TestCase):
    def test_complete_copy_isolated_identity_relocation_and_guard(self):
        root=Path(tempfile.mkdtemp(prefix='python-kit-',dir=os.environ['TMPDIR']))
        source=Path(os.environ['ZEROOS_PYTHON_SOURCE'])
        provenance=py.stage_python(root,source)
        binding=py.python_binding(root)
        self.assertEqual(provenance['sourceEntries'],provenance['copiedSourceEntries'])
        self.assertGreater(binding['entries'],1800)
        self.assertGreater(binding['nativeClosure']['machOFiles'],70)
        first=py.identity(root,extra={'PYTHONHOME':'/unavailable/python','PYTHONPATH':'/unavailable/python','PYTHONUSERBASE':'/unavailable/python','__PYVENV_LAUNCHER__':'/unavailable/python'})
        self.assertTrue(first['isolated']);self.assertTrue(first['noUserSite'])
        self.assertTrue(first['executable'].startswith(str(root)))
        self.assertFalse(any('CommandLineTools' in p for p in first['path']+first['images']+list(first['moduleFiles'].values())))
        moved=root.with_name(root.name+'-relocated');root.rename(moved)
        self.assertEqual(py.python_binding(moved),binding)
        self.assertEqual(py.verify_python(moved,binding),str(moved/py.ENTRY))
        second=py.identity(moved);self.assertTrue(second['prefix'].startswith(str(moved)))
        path=moved/'runtime/python/Python3.framework/Versions/3.9/lib/python3.9/json/encoder.py';data=path.read_bytes();path.write_bytes(data+b'\n# negative fixture\n')
        with self.assertRaisesRegex(kit.RollbackKitError,'PYTHON_ENTRY_MISMATCH'):py.verify_python(moved,binding)
        path.write_bytes(data);py.verify_python(moved,binding)
    def test_native_dependency_cannot_escape(self):
        root=Path(tempfile.mkdtemp(prefix='native-',dir=os.environ['TMPDIR']))
        with self.assertRaisesRegex(kit.RollbackKitError,'PYTHON_NATIVE_OUTSIDE_RUNTIME'):
            py.resolve_dependency('/Library/Developer/CommandLineTools/lib/unbound.dylib',root/'module.so',root/'Python',[],root)
    def test_environment_is_explicit_and_python_first(self):
        root=Path(tempfile.mkdtemp(prefix='environment-',dir=os.environ['TMPDIR']))
        value=py.workload_environment(root,root/'home',root/'tmp')
        self.assertEqual(value['PATH'].split(':')[:2],[str(root/'runtime/python/bin'),str(root/'runtime/node/bin')])
        self.assertNotIn('PYTHONPATH',value);self.assertNotIn('PYTHONHOME',value);self.assertNotIn('DEVELOPER_DIR',value)
if __name__=='__main__':unittest.main()
