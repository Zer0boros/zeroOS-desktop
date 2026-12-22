"""Explicit genuine signed package + synthetic HOME fixtures; never real installation."""
import fcntl
import json
import os
from pathlib import Path
import sys
import shutil
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'scripts'))
import native_installation as installer

@unittest.skipUnless(os.environ.get('ZEROOS_MATCHED_FIXTURE') and os.environ.get('ZEROOS_OLD_CONTROLLER'),'explicit current/old signed native fixtures required')
class ControllerBindingTests(unittest.TestCase):
    def test_missing_controller_build_inventory_refuses_before_copying(self):
        pair=Path(os.environ['ZEROOS_MATCHED_FIXTURE']).resolve(strict=True)
        manifest=pair/'paired-build-manifest.json';original=manifest.read_bytes()
        try:
            binding=json.loads(original);binding.pop('controllerFiles',None)
            installer.write(manifest,binding);pin=installer.sha(manifest)
            with tempfile.TemporaryDirectory(prefix='missing-controller-binding-') as temporary:
                with patch.object(installer.shutil,'copytree',side_effect=AssertionError('Unqualified controller reached copying')):
                    with self.assertRaisesRegex(installer.InstallationError,'Controller.*inventory'):
                        installer.prepare(pair,ROOT/'scripts/release-profiles/zeroos-run54-20261010.json',ROOT/'scripts/installation-profiles/application-support-run55-20261010.json',Path(temporary)/'output',matched_manifest_sha=pin)
                self.assertFalse((Path(temporary)/'output').exists())
        finally:manifest.write_bytes(original)

    def test_old_signed_controller_refuses_before_copying(self):
        from rollback_kit import inventory
        pair=Path(os.environ['ZEROOS_MATCHED_FIXTURE']).resolve(strict=True)
        manifest=pair/'paired-build-manifest.json';original=manifest.read_bytes()
        binding=json.loads(original)
        # Trusted build evidence is captured BEFORE substituting the old app.
        binding['controllerFiles']=inventory(pair/'zeroOS.app')
        installer.write(manifest,binding);pin=installer.sha(manifest)
        with tempfile.TemporaryDirectory(prefix='controller-binding-') as temporary:
            saved=Path(temporary)/'current.app';(pair/'zeroOS.app').rename(saved)
            try:
                shutil.copytree(os.environ['ZEROOS_OLD_CONTROLLER'],pair/'zeroOS.app')
                with patch.object(installer.shutil,'copytree',side_effect=AssertionError('Unqualified controller reached copying')):
                    with self.assertRaisesRegex((installer.InstallationError,ValueError),'[Cc]ontroller.*inventory'):
                        installer.prepare(pair,ROOT/'scripts/release-profiles/zeroos-run54-20261010.json',ROOT/'scripts/installation-profiles/application-support-run55-20261010.json',Path(temporary)/'output',matched_manifest_sha=pin)
                self.assertFalse((Path(temporary)/'output').exists())
            finally:
                shutil.rmtree(pair/'zeroOS.app');saved.rename(pair/'zeroOS.app');manifest.write_bytes(original)

@unittest.skipUnless(os.environ.get('ZEROOS_INSTALLATION_FIXTURE'),'explicit disposable signed fixture required')
class InstallationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.package=Path(os.environ['ZEROOS_INSTALLATION_FIXTURE']).resolve(strict=True)
        cls.pin=installer.sha(cls.package/'installation-package.json')
        cls.identity=os.environ.get('ZEROOS_KEY_HELPER_IDENTITY')  # required for helper-era fixtures (R3)
        cls.value=installer.verify_package(cls.package,cls.pin,cls.identity)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='native-install-test-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve();self.home=self.root/'synthetic-home';self.apps=self.root/'Applications'
        self.home.mkdir();self.apps.mkdir()
        self.slots=installer.targets(self.apps,self.home,self.value['releaseID'])

    def apply(self):return installer.install(self.package,self.pin,self.apps,self.home,confirm_off=True,expected_helper=self.identity)
    def roll_back(self,receipt):return installer.rollback(self.package,self.pin,receipt,self.apps,self.home,confirm_off=True)

    def test_complete_install_and_archival_rollback_preserve_old_releases_and_logs(self):
        old=self.home/installer.SUPPORT/'releases/older-release';old.mkdir(parents=True);marker=old/'preserve.txt';marker.write_text('old immutable marker')
        canonical=self.home/'ZeroOS';canonical.mkdir();personal=canonical/'owner-fixture.txt';personal.write_text('canonical unchanged')
        receipt=self.apply()
        self.assertTrue(all(p.exists() for p in self.slots.values()))
        self.assertEqual(json.loads(receipt.read_text())['published'],['inventory','runtime','viewer','controller'])
        logs=self.slots['runtime']/'.zeroos-runtime';(logs/'owner-test.log').write_text('opaque operational fixture')
        self.assertEqual(logs.stat().st_uid,os.getuid())
        archive=self.roll_back(receipt)
        self.assertFalse(any(p.exists() for p in self.slots.values()))
        self.assertEqual((archive/'runtime/.zeroos-runtime/owner-test.log').read_text(),'opaque operational fixture')
        self.assertEqual(marker.read_text(),'old immutable marker');self.assertEqual(personal.read_text(),'canonical unchanged')
        self.assertEqual(json.loads(receipt.read_text())['state'],'rolled_back')
        self.assertEqual(self.roll_back(receipt),archive)

    def test_each_existing_target_refuses_before_any_app_publication(self):
        for name in ['runtime','inventory','viewer','controller']:
            with self.subTest(name=name):
                target=self.slots[name];target.parent.mkdir(parents=True,exist_ok=True);target.write_text('existing')
                with self.assertRaises(installer.InstallationError):self.apply()
                self.assertEqual(target.read_text(),'existing')
                self.assertFalse(any(p.exists() for key,p in self.slots.items() if key!=name))
                target.unlink()

    def test_owner_off_confirmation_required(self):
        with self.assertRaises(installer.InstallationError):installer.install(self.package,self.pin,self.apps,self.home)
        self.assertFalse((self.home/installer.SUPPORT).exists())

    def test_missing_wrong_and_tampered_helper_refuse_without_destinations(self):
        helper=self.package/'releases'/self.value['releaseID']/'scripts/controller_startup.py';original=helper.read_bytes()
        for mode in ['missing','wrong','tampered']:
            try:
                if mode=='missing':helper.unlink()
                else:helper.write_bytes(b'wrong helper' if mode=='wrong' else original+b'\n# changed\n')
                with self.assertRaises((installer.InstallationError,ValueError,OSError)):self.apply()
                self.assertFalse((self.home/installer.SUPPORT).exists())
            finally:helper.write_bytes(original)

    def test_manifest_tamper_rejects_independent_pin(self):
        file=self.package/'installation-package.json';original=file.read_bytes()
        try:
            file.write_bytes(original+b' ')
            with self.assertRaises(installer.InstallationError):self.apply()
            self.assertFalse((self.home/installer.SUPPORT).exists())
        finally:file.write_bytes(original)

    def test_symlink_home_and_destination_refuse(self):
        alias=self.root/'home-alias';alias.symlink_to(self.home,target_is_directory=True)
        with self.assertRaises(installer.InstallationError):installer.install(self.package,self.pin,self.apps,alias,confirm_off=True,expected_helper=self.identity)
        self.slots['viewer'].symlink_to(self.root/'missing-app')
        with self.assertRaises(installer.InstallationError):self.apply()
        self.assertTrue(self.slots['viewer'].is_symlink())

    def test_interrupted_publication_cannot_publish_controller_and_explicit_rollback_preserves_stages(self):
        rename=installer.os.rename
        def interrupted(source,target):
            if Path(target)==self.slots['viewer']:raise OSError('Injected publication failure')
            return rename(source,target)
        with patch.object(installer.os,'rename',interrupted):
            with self.assertRaises(installer.InstallationError):self.apply()
        self.assertFalse(self.slots['controller'].exists())
        receipt=next((self.home/installer.SUPPORT).glob('installation-*.json'))
        self.assertEqual(json.loads(receipt.read_text())['state'],'interrupted')
        with self.assertRaises(installer.InstallationError):self.apply()
        archive=self.roll_back(receipt)
        self.assertTrue(all((archive/name).exists() for name in self.slots))
        self.assertFalse(any(p.exists() for p in self.slots.values()))

    def test_active_existing_runtime_flock_refuses_rollback_without_moving_apps(self):
        receipt=self.apply();lock=self.slots['runtime']/'.zeroos-runtime/launcher.lock'
        with lock.open('a') as handle:
            fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(installer.InstallationError):self.roll_back(receipt)
            self.assertTrue(all(p.exists() for p in self.slots.values()))
        self.roll_back(receipt)

    def test_replaced_target_and_unexpected_personal_content_refuse_rollback(self):
        receipt=self.apply();personal=self.slots['runtime']/'private-owner-fixture.txt';personal.write_text('must stay')
        with self.assertRaises(installer.InstallationError):self.roll_back(receipt)
        self.assertEqual(personal.read_text(),'must stay');self.assertTrue(self.slots['controller'].exists())
        personal.unlink()
        target=self.slots['controller'];saved=self.root/'saved-controller';target.rename(saved);target.mkdir()
        with self.assertRaises(installer.InstallationError):self.roll_back(receipt)
        self.assertTrue(saved.exists());self.assertTrue(target.exists())

if __name__=='__main__':unittest.main()
