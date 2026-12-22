"""Synthetic public-certificate/code-signing boundaries; NEVER uses a real keychain.

The OS command boundary is substituted. These tests prove package logic, not
certificate creation, actual signing or WebKit/native persistence.
"""
import copy
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import importlib.util
import native_installation as install
import key_helper_pin
from rollback_kit import inventory
_spec = importlib.util.spec_from_file_location('key_helper_pin_fixture', Path(__file__).with_name('key-helper-pin.test.py'))
helper_fixture = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(helper_fixture)

CERT = b'synthetic-public-certificate-bytes-not-an-X509-identity'
SHA1 = hashlib.sha1(CERT).hexdigest()
SHA256 = hashlib.sha256(CERT).hexdigest()
IDS = {'zeroOS.app': 'local.zeroos.controller.p2qualification',
       'ZER0.app': 'local.zeroos.zer0.p2qualification'}


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='local-signing-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.release = self.root/'releases/synthetic'
        (self.release/'scripts').mkdir(parents=True)
        for n in ['backend-release.json', 'scripts/controller_intents.py', 'scripts/controller_startup.py']:
            (self.release/n).write_text('{}')
        (self.root/'release-inventory.json').write_text('{}')
        self.profile = dict(schema=2, releaseID='synthetic', productCommit='1'*40, productTree='2'*40,
            frontendDigest='a'*64, launcherSha256='a'*64, controllerIntentsSha256='a'*64,
            productInventorySha256='a'*64, buildVersion='69004', qualifiedInventorySha256='a'*64,
            frontendHelperSha256='a'*64, qualification={'schema':2,'account':'synthetic','uid':123,'home':'/synthetic'})
        self.config = dict(schema=2, layout='application-support', releaseID='synthetic',
            frontendDigest='a'*64, backendManifestSha256=install.sha(self.release/'backend-release.json'),
            runtimeInventorySha256=install.sha(self.root/'release-inventory.json'),
            controllerIntentsSha256=install.sha(self.release/'scripts/controller_intents.py'),
            controllerStartupSha256=install.sha(self.release/'scripts/controller_startup.py'))
        for app, identifier in IDS.items():
            resources=self.root/app/'Contents/Resources'; resources.mkdir(parents=True)
            (resources.parent/'Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':identifier,
                'CFBundleVersion':'69004','ZeroOSQualification':self.profile['qualification']}))
        install.write(self.root/'zeroOS.app/Contents/Resources/zeroos-controller.json', self.config)
        install.write(self.root/'ZER0.app/Contents/Resources/zer0-release.json',
                      {'schema':2,'releaseID':'synthetic','frontendDigest':'a'*64})
        # Fake pre-signed helper bytes + fake pin; nothing is signed or executed.
        self.helper_bytes=helper_fixture.synthetic_helper()
        self.helper_pin=dict(helper_fixture.fake_pin(self.helper_bytes),certificateSHA1=SHA1,designatedRequirement=key_helper_pin.requirement(SHA1))
        helper_fixture.install_helper(self.root/'ZER0.app',self.helper_bytes)
        self.value=dict(schema=2,layout='application-support',releaseID='synthetic',frontendDigest='a'*64,
            releaseProfile=self.profile,installationProfile={'layout':'application-support','frontendDigest':'a'*64,
                'controllerReleaseSourceSha256':'b'*64}, runtimeInventorySha256=install.sha(self.root/'release-inventory.json'),
            apps={app:inventory(self.root/app) for app in IDS},matchedManifestSha256='c'*64,
            sourceBinding={'controllerSourceHashes':{'native/zeroos/ControllerRelease.swift':'b'*64}},
            localSigning={'schema':1,'certificateSHA1':SHA1,'certificateSHA256':SHA256,'applications':IDS},
            keyHelper=self.helper_pin)

    def platform(self, commands=None, zer0_flags='0x10000(runtime)'):
        # Only external release qualification and OS signature operations are replaced.
        # The real package parser, inventories, IDs, pins and DR/certificate checks run.
        def platform(cmd, **kwargs):
            if commands is not None: commands.append(cmd)
            if cmd[:3]==['/usr/bin/codesign','-d','--verbose=2']:
                self.assertEqual(Path(cmd[-1]).name,'ZER0.app')
                return subprocess.CompletedProcess(cmd,0,'','Identifier=x\nCodeDirectory v=20500 size=900 flags='+zer0_flags+' hashes=20+7 location=embedded\n')
            extract=[a for a in cmd if a.startswith('--extract-certificates=')]
            if extract:
                Path(extract[0].split('=',1)[1]+'0').write_bytes(CERT)
                return subprocess.CompletedProcess(cmd,0,'','')
            if '-r-' in cmd:
                app=Path(cmd[-1]).name
                dr=f'identifier "{IDS[app]}" and certificate leaf = H"{SHA1}"'
                return subprocess.CompletedProcess(cmd,0,'','# designated => '+dr+'\n')
            if cmd[:2]==['/usr/bin/codesign','--verify']:
                return subprocess.CompletedProcess(cmd,0,'','')
            raise AssertionError('Unexpected external command: '+repr(cmd))
        return platform

    GOOD=object()
    def verify(self, value=None, commands=None, zer0_flags='0x10000(runtime)', expected_helper=GOOD, **options):
        value=self.value if value is None else value
        if expected_helper is self.GOOD:
            expected_helper=self.helper_pin['sha256']+':'+self.helper_pin['cdhash'] if 'keyHelper' in value else None
        install.write(self.root/'installation-package.json',value)
        with patch('desktop_release.verify_release', return_value={}), patch('subprocess.run',side_effect=self.platform(commands,zer0_flags)):
            return install.verify_package(self.root,install.sha(self.root/'installation-package.json'),expected_helper,**options)

    def test_helper_era_package_requires_out_of_band_identity(self):
        # R3: a helper-era package is refused on the verify/install path without --key-helper-identity.
        with self.assertRaisesRegex(install.InstallationError,'requires --key-helper-identity'):self.verify(expected_helper=None)
        # Only the packager self-check / rollback path may skip it, and the package pin is still verified there.
        self.assertEqual(self.verify(expected_helper=None,require_helper_identity=False)['keyHelper'],self.helper_pin)
        source=(Path(__file__).with_name('native_installation.py')).read_text()
        self.assertIn('require_helper_identity=not args.rollback_receipt',source)
        self.assertEqual(source.count('require_helper_identity=False'),2)  # prepare self-check + rollback only

    def test_helper_era_local_package_requires_hardened_zer0(self):
        commands=[];self.verify(commands=commands)
        self.assertIn(['/usr/bin/codesign','-d','--verbose=2',str(self.root/'ZER0.app')],commands)
        for flags in ['0x0(none)','0x2(adhoc)','0x20002(adhoc,linker-signed)','0x10002(adhoc,runtime)']:
            with self.subTest(flags=flags),self.assertRaisesRegex(install.InstallationError,'hardened'):self.verify(zer0_flags=flags)

    def test_out_of_band_helper_identity_is_compared(self):
        good=self.helper_pin['sha256']+':'+self.helper_pin['cdhash']
        self.assertEqual(self.verify(expected_helper=good)['keyHelper'],self.helper_pin)
        with self.assertRaisesRegex(install.InstallationError,'out-of-band'):self.verify(expected_helper='0'*64+':'+self.helper_pin['cdhash'])
        # Legacy (pre-helper) packages keep legacy behaviour and cannot be matched to a helper.
        value=copy.deepcopy(self.value);del value['keyHelper'];helper=self.root/'ZER0.app'/key_helper_pin.HELPER_RELATIVE
        helper.unlink();helper.parent.rmdir();value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        commands=[];self.assertNotIn('keyHelper',self.verify(value,commands))
        self.assertFalse(any(c[:3]==['/usr/bin/codesign','-d','--verbose=2'] for c in commands))  # legacy ZER0 not re-judged for hardening
        with self.assertRaisesRegex(install.InstallationError,'Pre-helper'):self.verify(value,expected_helper=good)

    def test_signed_qualification_package_accepts_pinned_final_identity(self):
        self.assertEqual(self.verify()['schema'],2)

    def test_wrong_certificate_or_unknown_descriptor_refuses(self):
        for change in [{'certificateSHA256':'0'*64},{'unexpected':'field'}, {'certificateSHA1':'0'*40}]:
            value=copy.deepcopy(self.value);value['localSigning'].update(change)
            with self.subTest(change=change),self.assertRaises(ValueError): self.verify(value)

    def test_signed_mode_cannot_be_laundered_as_legacy_or_unbound(self):
        for change in [{'schema':1},{'localSigning':None}]:
            value=copy.deepcopy(self.value);value.update(change)
            with self.subTest(change=change),self.assertRaises(ValueError):self.verify(value)

    def test_wrong_app_identifier_and_changed_resource_refuse(self):
        info=self.root/'ZER0.app/Contents/Info.plist';original=info.read_bytes()
        value=plistlib.loads(original);value['CFBundleIdentifier']='local.zeroos.zer0.development'
        info.write_bytes(plistlib.dumps(value));self.value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        with self.assertRaises(ValueError):self.verify()
        info.write_bytes(original);self.value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        (self.root/'ZER0.app/Contents/Resources/unexpected').write_text('changed')
        with self.assertRaises(ValueError):self.verify()

    def test_legacy_package_retains_legacy_identifiers_and_no_certificate_commands(self):
        value=copy.deepcopy(self.value);value['schema']=1;del value['localSigning']
        for app,identifier in zip(install.APPS,install.IDENTIFIERS):
            p=self.root/app/'Contents/Info.plist';info=plistlib.loads(p.read_bytes());info['CFBundleIdentifier']=identifier
            p.write_bytes(plistlib.dumps(info));value['apps'][app]=inventory(self.root/app)
        commands=[];self.assertEqual(self.verify(value,commands)['schema'],1)
        self.assertTrue(all(c[:3]==['/usr/bin/codesign','--verify','--strict'] for c in commands))

    def test_nested_helper_must_match_package_pin(self):
        helper=self.root/'ZER0.app'/key_helper_pin.HELPER_RELATIVE
        commands=[];self.verify(commands=commands)
        self.assertIn(['/usr/bin/codesign','--verify','--strict','-R='+self.helper_pin['designatedRequirement'],str(helper)],commands)
        # Re-signed/rebuilt helper (new bytes) refuses even when the app inventory is updated to match.
        helper.write_bytes(helper_fixture.synthetic_helper(salt=b'rebuilt'));self.value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        with self.assertRaisesRegex(install.InstallationError,'Key helper'):self.verify()
        helper.write_bytes(self.helper_bytes);self.value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        for change in [{'cdhash':'0'*40},{'certificateSHA1':'0'*40,'designatedRequirement':key_helper_pin.requirement('0'*40)},{'identifier':'other'}]:
            value=copy.deepcopy(self.value);value['keyHelper'].update(change)
            with self.subTest(change=change),self.assertRaises(ValueError):self.verify(value)
        # A helper-bearing package cannot drop its pin; a pre-helper package carries no helper.
        value=copy.deepcopy(self.value);del value['keyHelper']
        with self.assertRaisesRegex(install.InstallationError,'Unpinned helper'):self.verify(value)
        helper.unlink();helper.parent.rmdir();value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        self.assertNotIn('keyHelper',self.verify(value))
        value=copy.deepcopy(self.value);value['apps']['ZER0.app']=inventory(self.root/'ZER0.app')
        with self.assertRaisesRegex(install.InstallationError,'Helpers'):self.verify(value)

    def test_explicit_deployment_manifest_and_source_binding(self):
        installer=self.release/'scripts/native_installation.py';installer.write_text('synthetic installer source')
        value=copy.deepcopy(self.value)
        value['sourceBinding'].update(productCommit='1'*40,productTree='2'*40)
        value['installationProfile'].update(schema=2,baseCommit='1'*40,baseTree='2'*40,
            installationToolSha256=install.sha(installer),deployment={'kind':'current-account-retained','applications':'/Applications'})
        self.assertEqual(self.verify(value)['installationProfile'],value['installationProfile'])
        for field,replacement in [('baseCommit','3'*40),('baseTree','4'*40),('installationToolSha256','0'*64),('schema',1),('deployment',{'kind':'current-account-retained','applications':'/other'})]:
            invalid=copy.deepcopy(value);invalid['installationProfile'][field]=replacement
            with self.subTest(field=field),self.assertRaises(install.InstallationError):self.verify(invalid)
        # The independently supplied package hash rejects a changed destination before any OS command.
        install.write(self.root/'installation-package.json',value);expected=install.sha(self.root/'installation-package.json')
        value['installationProfile']['deployment']['applications']='/other';install.write(self.root/'installation-package.json',value)
        with patch('subprocess.run') as external,self.assertRaisesRegex(install.InstallationError,'Independent package SHA differs'):
            install.verify_package(self.root,expected)
        external.assert_not_called()

    def test_nonobject_package_refuses(self):
        with self.assertRaises(install.InstallationError):self.verify([])

    def test_converter_signs_only_fresh_copies_and_inventories_final_bytes(self):
        import local_signing as s
        for app,identifier in zip(install.APPS,install.IDENTIFIERS):
            p=self.root/app/'Contents/Info.plist';info=plistlib.loads(p.read_bytes())
            info['CFBundleIdentifier']=identifier;p.write_bytes(plistlib.dumps(info))
        before={app:inventory(self.root/app) for app in install.APPS}
        binding={'controllerFiles':before['zeroOS.app'], 'productSourceCommit':'1'*40,
                 'productSourceTree':'2'*40, 'controllerSourceHashes':{
                     'native/zeroos/ControllerRelease.swift':install.sha(install.ROOT/'native/zeroos/ControllerRelease.swift')}}
        install.write(self.root/'paired-build-manifest.json',binding)
        install.write(self.root/'profile.json',self.profile)
        layout={'schema':1,'layout':'application-support','baseCommit':'1'*40,'baseTree':'2'*40,
                'frontendDigest':'a'*64,'controllerReleaseSourceSha256':binding['controllerSourceHashes']['native/zeroos/ControllerRelease.swift'],
                'installationToolSha256':install.sha(install.__file__)}
        install.write(self.root/'layout.json',layout)
        output=self.root/'converted';calls=[]
        def seal(app,name):
            self.assertTrue(app.is_relative_to(output))
            self.assertEqual(plistlib.loads((app/'Contents/Info.plist').read_bytes())['CFBundleIdentifier'],IDS[name])
            (app/'Contents/Resources/synthetic-signature').write_text('final signed fixture')
            calls.append(name)
        signer=SimpleNamespace(public=s.descriptor(SHA256,SHA1),seal=seal)
        commands=[]
        # Predecessor builder/platform checks are already separately qualified;
        # exercise real converter copy/config/layout/source-binding/final inventory here.
        builder=SimpleNamespace(verify_matched_pair=lambda pair,profile:None)
        spec=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda module:None))
        with patch('importlib.util.spec_from_file_location',return_value=spec), \
                patch('importlib.util.module_from_spec',return_value=builder), \
                patch('desktop_release.verify_release',return_value={}), \
                patch('subprocess.run',side_effect=self.platform(commands)), \
                patch('key_helper_pin.committed_pin',return_value=self.helper_pin), \
                patch('bundle_signing.seal_app',side_effect=AssertionError('no ad-hoc fallback')):
            install.prepare(self.root,self.root/'profile.json',self.root/'layout.json',output,
                matched_manifest_sha=install.sha(self.root/'paired-build-manifest.json'),local_signer=signer)
        self.assertEqual(calls,list(install.APPS))
        self.assertEqual(before,{app:inventory(self.root/app) for app in install.APPS})
        value=json.loads((output/'installation-package.json').read_text())
        self.assertEqual(value['schema'],2)
        self.assertEqual(value['localSigning'],signer.public)
        self.assertEqual(value['apps'],{app:inventory(output/app) for app in install.APPS})
        # Pinned helper copied byte-for-byte, re-verified after the parent seal, recorded in the manifest.
        self.assertEqual(value['keyHelper'],self.helper_pin)
        self.assertEqual((output/'ZER0.app'/key_helper_pin.HELPER_RELATIVE).read_bytes(),self.helper_bytes)
        self.assertIn(['/usr/bin/codesign','--verify','--strict','-R='+self.helper_pin['designatedRequirement'],str(output/'ZER0.app'/key_helper_pin.HELPER_RELATIVE)],commands)
        self.assertFalse(any('--sign' in c for c in commands))

    def test_converter_refuses_helper_differing_from_committed_pin(self):
        import local_signing as s
        (self.root/'ZER0.app'/key_helper_pin.HELPER_RELATIVE).write_bytes(helper_fixture.synthetic_helper(salt=b'other'))
        for app,identifier in zip(install.APPS,install.IDENTIFIERS):
            p=self.root/app/'Contents/Info.plist';info=plistlib.loads(p.read_bytes())
            info['CFBundleIdentifier']=identifier;p.write_bytes(plistlib.dumps(info))
        binding={'controllerFiles':inventory(self.root/'zeroOS.app'),'productSourceCommit':'1'*40,'productSourceTree':'2'*40,
                 'controllerSourceHashes':{'native/zeroos/ControllerRelease.swift':install.sha(install.ROOT/'native/zeroos/ControllerRelease.swift')}}
        install.write(self.root/'paired-build-manifest.json',binding);install.write(self.root/'profile.json',self.profile)
        install.write(self.root/'layout.json',{'schema':1,'layout':'application-support','baseCommit':'1'*40,'baseTree':'2'*40,'frontendDigest':'a'*64,
            'controllerReleaseSourceSha256':binding['controllerSourceHashes']['native/zeroos/ControllerRelease.swift'],'installationToolSha256':install.sha(install.__file__)})
        signer=SimpleNamespace(public=s.descriptor(SHA256,SHA1),seal=lambda app,name:self.fail('must refuse before sealing'))
        builder=SimpleNamespace(verify_matched_pair=lambda pair,profile:None)
        spec=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda module:None))
        with patch('importlib.util.spec_from_file_location',return_value=spec), patch('importlib.util.module_from_spec',return_value=builder), \
                patch('desktop_release.verify_release',return_value={}), patch('subprocess.run',side_effect=self.platform()), \
                patch('key_helper_pin.committed_pin',return_value=self.helper_pin):
            with self.assertRaisesRegex(ValueError,'Key helper'):
                install.prepare(self.root,self.root/'profile.json',self.root/'layout.json',self.root/'converted',
                    matched_manifest_sha=install.sha(self.root/'paired-build-manifest.json'),local_signer=signer)
        self.assertFalse((self.root/'converted').exists())


class SigningTests(unittest.TestCase):
    def test_public_input_purpose_pin_and_private_store_metadata(self):
        import local_signing as s
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve();cert=home/'Downloads'/s.CERTIFICATE_NAME
            keychain=home/'Library/Keychains'/s.KEYCHAIN_NAME
            cert.parent.mkdir();keychain.parent.mkdir(parents=True)
            cert.write_bytes(CERT);keychain.write_bytes(b'not a real keychain');keychain.chmod(0o600)
            text='Issuer: CN=test\nSubject: CN=test\nPublic-Key: (2048 bit)\nSignature Algorithm: sha256WithRSAEncryption\nDigital Signature\nCode Signing\nCA:FALSE\n'
            account={'uid':os.getuid(),'home':str(home)}
            def platform(cmd,**kwargs):
                self.assertEqual(cmd[:2],['/usr/bin/openssl','x509'])
                return subprocess.CompletedProcess(cmd,0,text,'')
            with patch('qualification.actual_account',return_value=account),patch('subprocess.run',side_effect=platform):
                signer=s.LocalSigner(SHA256);self.assertEqual(signer.public,s.descriptor(SHA256,SHA1))
                with self.assertRaisesRegex(ValueError,'pin'):s.LocalSigner('0'*64)
                text=text.replace('Code Signing','Server Authentication')
                with self.assertRaisesRegex(ValueError,'purpose'):s.LocalSigner(SHA256)
                keychain.chmod(0o644)
                with self.assertRaisesRegex(ValueError,'private'):signer.recheck()
                keychain.chmod(0o600);cert.rename(cert.with_suffix('.saved'));cert.symlink_to(cert.with_suffix('.saved'))
                with self.assertRaisesRegex(ValueError,'canonical'):signer.recheck()

    def test_weak_designated_requirement_refuses_even_with_expected_certificate(self):
        import local_signing as s
        with tempfile.TemporaryDirectory() as tmp:
            def platform(cmd,**kwargs):
                if '-r-' in cmd:return subprocess.CompletedProcess(cmd,0,'','# designated => identifier "local.zeroos.zer0.p2qualification"\n')
                return subprocess.CompletedProcess(cmd,0,'','')
            with patch('subprocess.run',side_effect=platform),self.assertRaisesRegex(ValueError,'requirement'):
                s.verify_signed(Path(tmp)/'ZER0.app','ZER0.app',s.descriptor(SHA256,SHA1))

    def test_invalid_descriptor_has_no_os_effect(self):
        import local_signing as s
        for value in [None,{},s.descriptor(SHA256,SHA1)|{'schema':True},
                      s.descriptor(SHA256,SHA1)|{'applications':{'ZER0.app':'untrusted'}}]:
            with patch('subprocess.run',side_effect=AssertionError('must refuse before OS')):
                with self.assertRaises(ValueError):s.validate(value)

    def test_local_signing_never_mints_production_identifiers_and_hardens_only_zer0(self):
        import local_signing as s
        self.assertEqual(set(s.APPLICATIONS.values()),{'local.zeroos.controller.p2qualification','local.zeroos.zer0.p2qualification'})
        self.assertFalse(any(i.endswith('.development') for i in s.APPLICATIONS.values()))
        self.assertEqual(set(s.HARDENED),{'ZER0.app'})
        self.assertEqual(s.hardened_entitlements('ZER0.app'),s.HARDENED['ZER0.app'])
        signer=object.__new__(s.LocalSigner);signer.public=s.descriptor(SHA256,SHA1);signer.keychain=Path('/synthetic/approved.keychain-db')
        for app,hardened in [('ZER0.app',True),('zeroOS.app',False)]:
            with patch.object(signer,'recheck'),patch('subprocess.run',side_effect=subprocess.CalledProcessError(1,'codesign')) as run:
                with self.assertRaises(subprocess.CalledProcessError):signer.seal(Path('/synthetic')/app,app)
                cmd=run.call_args.args[0]
                self.assertEqual('--options' in cmd,hardened)
                if hardened:
                    self.assertEqual(cmd[cmd.index('--options')+1],'runtime')
                    self.assertEqual(cmd[cmd.index('--entitlements')+1],str(s.HARDENED['ZER0.app']))
        def flags(text):
            return patch('subprocess.run',return_value=subprocess.CompletedProcess([],0,'','CodeDirectory v=20500 size=9 flags='+text+' hashes=1+1\n'))
        with flags('0x10000(runtime)'):s.verify_hardened(Path('/synthetic/ZER0.app'))
        for bad in ['0x0(none)','0x10002(adhoc,runtime)','0x2(adhoc)']:
            with self.subTest(bad=bad),flags(bad),self.assertRaisesRegex(ValueError,'hardened'):s.verify_hardened(Path('/synthetic/ZER0.app'))

    def test_signing_failure_never_falls_back_to_adhoc(self):
        import local_signing as s
        signer=object.__new__(s.LocalSigner);signer.public=s.descriptor(SHA256,SHA1)
        signer.keychain=Path('/synthetic/approved.keychain-db')
        with patch.object(signer,'recheck'),patch('subprocess.run',side_effect=subprocess.CalledProcessError(1,'codesign')) as run:
            with self.assertRaises(subprocess.CalledProcessError):signer.seal(Path('/synthetic/ZER0.app'),'ZER0.app')
            self.assertEqual(run.call_count,1)
            cmd=run.call_args.args[0]
            self.assertEqual(cmd[cmd.index('--sign')+1],SHA1)
            self.assertIn('--timestamp=none',cmd)
            self.assertEqual(cmd[cmd.index('--keychain')+1],'/synthetic/approved.keychain-db')
            self.assertNotIn('-',cmd)


if __name__=='__main__':unittest.main(verbosity=2)
