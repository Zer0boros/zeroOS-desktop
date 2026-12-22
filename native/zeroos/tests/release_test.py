"""Immutable paired assembler/signature qualification; never launch apps/services."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[3]
def module(name):
    path=ROOT/'scripts'/f'{name}.py'
    assert path.is_file(),f'{name} implementation absent'
    spec=importlib.util.spec_from_file_location(name,path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value

class ReleaseTests(unittest.TestCase):
    def test_missing_unqualified_input_cannot_create_release(self):
        builder=module('desktop_release')
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);dest=root/'release'
            with self.assertRaises((OSError,ValueError)):
                builder.assemble_release(ROOT,root/'missing',root/'frontend',dest,'zeroos-run25-fixture')
            self.assertFalse(dest.exists())

    def test_signing_seals_an_app_and_refuses_resource_tampering(self):
        signing=module('bundle_signing')
        with tempfile.TemporaryDirectory() as t:
            app=Path(t)/'Fixture.app';(app/'Contents/MacOS').mkdir(parents=True);(app/'Contents/Resources').mkdir()
            import plistlib
            (app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':'local.zeroos.fixture','CFBundleExecutable':'fixture','CFBundlePackageType':'APPL'}))
            source=Path(t)/'fixture.swift';source.write_text('print("fixture")')
            subprocess.run(['/usr/bin/xcrun','swiftc',str(source),'-o',str(app/'Contents/MacOS/fixture')],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            resource=app/'Contents/Resources/config.json';resource.write_text('{}')
            signing.seal_app(app)
            self.assertTrue((app/'Contents/_CodeSignature/CodeResources').is_file())
            resource.write_text('{"changed":true}')
            with self.assertRaises(subprocess.CalledProcessError):signing.verify_app(app)

    @unittest.skipUnless(os.environ.get('ZEROOS_TEST_PAIR'),'assembled candidate is supplied during actual release qualification')
    def test_actual_release_relocation_and_exact_pairing(self):
        builder=module('desktop_release');pair=Path(os.environ['ZEROOS_TEST_PAIR']);manifest=json.loads((pair/'paired-build-manifest.json').read_text())
        release=pair/'releases'/manifest['releaseID'];proof=pair/'release-inventory.json'
        result=builder.verify_release(release,proof)
        self.assertEqual(result['frontendDigest'],'1378dd55b68a156238d3c46b70b375a8c42c4cd761c26cedb1074593db2e17e6')
        with tempfile.TemporaryDirectory() as t:
            copied=Path(t)/'relocated';shutil.copytree(pair,copied,symlinks=True)
            self.assertEqual(builder.verify_release(copied/'releases'/manifest['releaseID'],copied/'release-inventory.json'),result)
            launcher=copied/'releases'/manifest['releaseID']/'scripts/launcher.py';launcher.write_bytes(launcher.read_bytes()+b'\n# corrupt\n')
            with self.assertRaises(ValueError):builder.verify_release(copied/'releases'/manifest['releaseID'],copied/'release-inventory.json')

if __name__=='__main__':unittest.main()
