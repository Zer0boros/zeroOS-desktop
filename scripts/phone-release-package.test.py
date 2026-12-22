"""RB3 phone production package step (scripts/phone-release-package.py): guards and an unsigned stub-signer happy path.

Synthetic inputs only: no keychain, certificate, codesign, Swift build, network or home. The happy path runs the REAL
native_installation.prepare and verify_package over a synthetic matched pair (fixture from local-signing.test.py); only
the Mac-only builder (build_matched), the signer and the external codesign/verify_release calls are replaced, exactly as
local-signing.test.py does for prepare."""
import contextlib,hashlib,importlib.util,io,json,plistlib,shutil,tempfile,unittest,uuid
import os
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import desktop_release as dr
import native_installation as install
import key_helper_pin
import installer_zvid
from installed_controller_handoff import cutover_binding
from installer_issuer_runtime import FRAMEWORK, ISSUER_INFO, ISSUER_PROFILE, ISSUER_RUNTIME, VERSION, issuer_entry
import local_signing
from rollback_kit import inventory

def load(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file));module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
pkg=load('phone_release_package','phone-release-package.py')
fixture=load('local_signing_fixture','local-signing.test.py')
ROOT=Path(__file__).resolve().parents[1]
CADDY=b'synthetic caddy bytes'
CADDY_SHA=hashlib.sha256(CADDY).hexdigest()

def profile(release='synthetic',scope='production',schema=3):
    if scope=='production':
        identity={'schema':2,'mode':'production-required','scope':scope,'binding':'login-record-v1','namespace':None,'workspace':'zeroos-qualification'}
    else:
        identity={'schema':1,'mode':'production-required','scope':scope,'account':'synthetic','uid':501,'home':'/synthetic/home','namespace':'zeroos-p2-preview-synthetic'}
    value={'schema':schema,'releaseID':release,'productCommit':'1'*40,'productTree':'2'*40,'frontendDigest':'a'*64,'launcherSha256':'a'*64,
           'controllerIntentsSha256':'a'*64,'productInventorySha256':'a'*64,'buildVersion':'69119','qualifiedInventorySha256':'a'*64,'frontendHelperSha256':'a'*64}
    if schema==2:value['qualification']={'schema':2,'account':'synthetic','uid':501,'home':'/synthetic/home'}
    else:value['identity']=identity
    return dr.validate_profile(value)

class Base(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory(prefix='phone-release-package-');self.addCleanup(t.cleanup);self.top=Path(t.name).resolve()
        self.caddy=self.top/'caddy';self.caddy.write_bytes(CADDY)
        self.profile_path=self.top/'profile.json';dr.write_json(self.profile_path,profile())
        self.qualified=self.top/'closure/release';self.qualified.mkdir(parents=True)
        self.out=self.top/'out-pkg';self.signers=[]
        patches=[patch.object(pkg.personal_preview,'CADDY_SHA',CADDY_SHA),patch.object(pkg,'LocalSigner',side_effect=self.signer)]
        for p in patches:p.start();self.addCleanup(p.stop)
    def signer(self,cert):
        self.signers.append(cert);import local_signing as s
        return SimpleNamespace(public=s.descriptor(fixture.SHA256,fixture.SHA1),seal=self.seal)
    def seal(self,app,name):(app/'Contents/Resources/synthetic-signature').write_text('stub seal')
    def args(self,**overrides):
        v={'--qualified':str(self.qualified),'--release-profile':str(self.profile_path),'--output':str(self.out),'--caddy':str(self.caddy),
           '--release-id':'synthetic','--cert-sha256':fixture.SHA256};v.update(overrides)
        return [x for k,val in v.items() if val is not None for x in (k,val)]
    def run_main(self,argv):
        out,err=io.StringIO(),io.StringIO();code=0
        with contextlib.redirect_stdout(out),contextlib.redirect_stderr(err):
            try:pkg.main(argv)
            except SystemExit as e:code=e.code
        return code,out.getvalue(),err.getvalue()
    def refused(self,argv,message):
        with patch.object(pkg,'load_builder',side_effect=AssertionError('must refuse before building')):
            code,out,err=self.run_main(argv)
        self.assertEqual(code,1,err);self.assertEqual(out,'');self.assertIn('Production package refused: '+message,err)
        return err

class Guards(Base):
    def test_existing_output_refuses(self):
        self.out.mkdir();self.refused(self.args(),'Fresh <OUT-PKG> required: output already exists');self.assertEqual(list(self.out.iterdir()),[])
    def test_schema2_profile_refuses(self):
        dr.write_json(self.profile_path,profile(schema=2));self.refused(self.args(),'Schema-3 release profile required, not schema 2')
    def test_schema3_preview_scope_refuses(self):
        dr.write_json(self.profile_path,profile(scope='preview'));self.refused(self.args(),'Production-scope release profile required')
    def test_mac_update_grant_requires_exact_previous_inputs_and_new_issuer(self):
        self.refused(self.args(**{'--update-from':str(self.top/'previous')}), 'A Mac update authorization requires')
    def test_no_workspace_binding_refuses(self):
        # Fix 8: a schema-3 production profile with no workspace binding (no ~/zeroos-qualification) is refused, clearly, before building.
        for bad in ('missing',None,'','zeroos','.zeroos','zeroos-p2-preview-x'):
            with self.subTest(bad=bad):
                p=profile()
                if bad=='missing':del p['identity']['workspace']
                else:p['identity']['workspace']=bad
                dr.write_json(self.profile_path,p);self.refused(self.args(),pkg.NO_BINDING_REFUSAL)
    def test_binding_constant_names_the_qualification_workspace(self):
        self.assertIn('~/zeroos-qualification',pkg.NO_BINDING_REFUSAL);self.assertIn('Nothing was built',pkg.NO_BINDING_REFUSAL)
    def test_bound_profile_passes_and_its_identity_build_json_binds_the_workspace(self):
        # Fix 8 positive (the lead's call, AppArchitect 09:52 CET): a profile naming the workspace passes the guard, and the
        # identity-build.json the release writes from it (desktop_release.py:170 writer, sha pin as :188) is selected by the
        # REAL identity_selection.select into <home>/zeroos-qualification/.zeroos, never ~/.zeroos.
        import os,identity_selection as sel
        home=self.top/'home';home.mkdir();(home/'.zeroos').mkdir();(home/'.zeroos/config.json').write_text('canonical sentinel, must not read')
        account={'uid':os.getuid(),'username':'synthetic','home':str(home)}
        from login_binding import create, expected_record
        from native_installation import installation_lock
        p=dr.validate_profile(profile())
        with installation_lock(home, os.getuid()):
            create(expected_record(account, p['identity']['workspace']))
        dr.write_json(self.profile_path,p);self.assertIsNone(pkg.no_binding(self.profile_path))
        release=self.top/'release';release.mkdir();dr.write_json(release/'identity-build.json',p['identity'])
        dr.write_json(release/'backend-release.json',{'identityPolicySha256':dr.sha(release/'identity-build.json')})
        base=home/'zeroos-qualification';config=base/'.zeroos';root=base/'data';config.mkdir(parents=True);root.mkdir()
        (config/'config.json').write_text(json.dumps({'dataRoot':str(root),'layoutVersion':1}))
        selected=sel.select(release,account=account)
        self.assertEqual((selected['mode'],selected['configurationDirectory'],selected['root']),('production-required',str(config),str(root)))
        self.assertEqual(sel.policy(release)['workspace'],'zeroos-qualification')
        dr.write_json(release/'identity-build.json',{**p['identity'],'workspace':'zeroos-other'})
        with self.assertRaises(ValueError):sel.select(release,account=account)  # the pin refuses a changed binding
    def test_missing_caddy_refuses(self):self.refused(self.args(**{'--caddy':None}),'Pinned Personal Caddy input required (--caddy)')
    def test_wrong_caddy_sha_refuses(self):
        self.caddy.write_bytes(b'other caddy');self.refused(self.args(),'Exact pinned Personal Caddy input required')
    def test_missing_release_id_refuses(self):self.refused(self.args(**{'--release-id':None}),'Explicit --release-id required')
    def test_release_id_must_equal_profile(self):self.refused(self.args(**{'--release-id':'other'}),'Release ID differs from the release profile')
    def test_missing_cert_sha256_refuses(self):
        self.refused(self.args(**{'--cert-sha256':None}),'Independent --cert-sha256 required (local signing)');self.assertEqual(self.signers,[])
    def test_output_inside_repository_refuses_by_build_matched_check(self):
        inside=ROOT/('.phone-release-package-test-'+uuid.uuid4().hex)
        self.addCleanup(lambda:shutil.rmtree(inside,ignore_errors=True))
        code,out,err=self.run_main(self.args(**{'--output':str(inside)}))  # REAL builder: build-paired.py:182 refuses first
        self.assertEqual(code,1,err);self.assertIn('Production package refused: Fresh external output required',err);self.assertFalse(inside.exists())

class Pin(unittest.TestCase):
    def test_caddy_pin_is_personal_preview_pin(self):
        self.assertIs(pkg.personal_preview,sys.modules['personal_preview'])
        self.assertEqual(pkg.personal_preview.CADDY_SHA,'0d746e47f39d9706883b3633bf419feb25973e6caaa8eabbf5b44421d59e3973')

class UpdateSourceHistory(Base):
    def setUp(self):
        super().setUp()
        self.repo = self.top / 'engineering'
        self.repo.mkdir()
        self.git('init', '-q', '--template=', '-b', 'main')
        self.base = self.checkpoint('common source')
        self.previous = self.checkpoint('shipped updater fix')
        self.descendant = self.checkpoint('new feature with fix')
        self.git('switch', '-q', '-c', 'stale', self.base['productCommit'])
        self.stale = self.checkpoint('new feature without fix')
        # An identical tree on independent histories must still be refused.
        self.assertEqual(self.stale['productTree'], self.descendant['productTree'])

    def git(self, *args):
        return subprocess.check_output(['/usr/bin/git', '-c', 'user.name=Fixture',
            '-c', 'user.email=fixture@zeroos.invalid', *args], cwd=self.repo,
            env={'PATH':'/usr/bin:/bin','HOME':str(self.top),'GIT_CONFIG_GLOBAL':os.devnull,
                 'GIT_CONFIG_NOSYSTEM':'1'}, text=True, stderr=subprocess.PIPE).strip()

    def checkpoint(self, label):
        self.git('commit', '-q', '--allow-empty', '-m', label)
        return {'productCommit':self.git('rev-parse','HEAD'), 'productTree':self.git('rev-parse','HEAD^{tree}')}

    def attempt(self, previous, target, source=None):
        prior = {**profile(), **previous, 'buildVersion':'69194'}
        dr.write_json(self.profile_path, {**profile(), **target, 'buildVersion':'69195'})
        signed = {'releaseProfile':prior, 'localSigning':local_signing.descriptor(fixture.SHA256,fixture.SHA1),
                  'keyHelper':{'sha256':'8'*64, 'cdhash':'9'*40}}
        with patch.object(pkg, 'ROOT', source or self.repo), patch.object(pkg, 'verify_package', return_value=signed), \
             patch('key_helper_pin.committed_pin', return_value=signed['keyHelper']), \
             patch.object(pkg, 'load_builder', side_effect=AssertionError('reached pair builder')):
            return self.run_main(self.args() + ['--build-installer-entry',
                '--issuer-keychain-entitlements',str(self.top/'entitlements'),
                '--issuer-provisioning-profile',str(self.top/'profile'), '--issuer-certificate-sha1','b'*40,
                '--update-from',str(self.top/'prior'),'--update-from-sha','7'*64,
                '--update-from-key-helper','8'*64+':'+'9'*40])

    def test_signed_update_refuses_a_divergent_or_older_product_commit_and_accepts_a_descendant(self):
        for target in (self.stale, self.base):
            with self.subTest(target=target['productCommit']):
                code, _, error = self.attempt(self.previous, target)
                self.assertEqual(code, 1)
                self.assertIn('does not descend from the signed predecessor', error)
                self.assertFalse(self.out.exists())
        self.git('merge', '--no-ff', '-m', 'integrate the released history', 'main')
        merged = {'productCommit':self.git('rev-parse','HEAD'), 'productTree':self.git('rev-parse','HEAD^{tree}')}
        for target in (self.descendant, merged):
            with self.assertRaisesRegex(AssertionError, 'reached pair builder'):
                self.attempt(self.previous, target)

    def test_signed_update_checks_both_trees_and_requires_the_packaging_checkout(self):
        nested = self.repo/'flat-export'
        nested.mkdir()
        for earlier, later, where in (
            ({**self.previous, 'productTree':'0'*40}, self.descendant, self.repo),
            (self.previous, {**self.descendant,'productTree':'0'*40}, self.repo),
            ({**self.previous, 'productCommit':'0'*40}, self.descendant, self.repo),
            (self.previous, self.descendant, nested),
        ):
            with self.subTest(earlier=earlier, later=later, where=where):
                code, _, error = self.attempt(earlier, later, where)
                self.assertEqual(code, 1)
                self.assertIn('update source history', error)
                self.assertFalse(self.out.exists())

    def test_locally_rewritten_parents_cannot_make_a_stale_update_admissible(self):
        self.git('replace', '--graft', self.stale['productCommit'], self.previous['productCommit'])
        code, _, error = self.attempt(self.previous, self.stale)
        self.assertEqual(code, 1)
        self.assertIn('does not descend', error)
        self.git('replace', '-d', self.stale['productCommit'])
        graft = self.repo/'.git/info/grafts'
        graft.parent.mkdir(exist_ok=True)
        graft.write_text(self.stale['productCommit'] + ' ' + self.previous['productCommit'] + '\n')
        code, _, error = self.attempt(self.previous, self.stale)
        self.assertEqual(code, 1)
        self.assertIn('unmodified Git parent records', error)

    def test_a_shallow_boundary_cannot_substitute_for_the_missing_parent_proof(self):
        (self.repo/'.git/shallow').write_text(self.descendant['productCommit']+'\n')
        code, _, error = self.attempt(self.previous, self.descendant)
        self.assertEqual(code, 1)
        self.assertIn('available Git history', error)

class HappyPath(Base):
    def test_stub_signer_packages_and_prints_manifest_sha(self):
        self.check_package(zvid=None)

    def test_pinned_zvid_is_copied_and_bound_without_resigning(self):
        zvid = self.top/installer_zvid.ZVID_APP
        zvid.mkdir()
        (zvid/'fixture').write_bytes(b'pinned fixture bytes')
        (zvid/'inside').symlink_to('fixture')
        checks = []
        def verify(bundle):
            self.assertEqual(inventory(bundle), inventory(zvid))
            checks.append(Path(bundle))
            return installer_zvid.ZVID_PIN
        with patch.object(installer_zvid, 'verify_zvid_bundle', side_effect=verify), \
             patch.object(install, 'verify_zvid_bundle', side_effect=verify):
            self.check_package(zvid=zvid)
        package = self.out/'package'
        self.assertEqual(checks, [zvid, zvid, package/zvid.name])
        self.assertEqual(json.loads((package/'installation-package.json').read_text())['zVid'], installer_zvid.ZVID_PIN)
        self.assertEqual(inventory(package/zvid.name), inventory(zvid))

    def test_prepare_pins_release_description_from_both_issuer_copies(self):
        from installer_release_description import DESCRIPTION_MEMBER
        from installer_update_policy import _encoded, _target

        entry = issuer_entry(self.top/'issuer')
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b'synthetic signed issuer')
        entry.chmod(0o700)
        bundle = entry.parents[2]
        (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        (bundle/ISSUER_RUNTIME).mkdir(parents=True)
        (bundle/ISSUER_RUNTIME/'Python3').write_bytes(b'synthetic interpreter')
        cdhash = 'e'*40
        dr.write_json(self.profile_path, {**profile(), 'buildVersion': '69204'})
        prepare = install.prepare

        def prepare_fixture(pair, profile_path, layout, destination, **options):
            release = dr.load_profile(profile_path)
            row = {
                'format': 'zeroos-release-description', 'version': 1, 'engine': 1, 'steps': [],
                'target': _target(release, install.sha(pair/'release-inventory.json'),
                                  options['matched_manifest_sha']),
                'appsPayloadSha256': '4'*64,
                'starts': [{'manifestSHA256': '7'*64, 'buildVersion': '69203',
                            'productCommit': '8'*40, 'productTree': '9'*40,
                            'manifest': 'mac', 'adapter': 'local-69203-v1'}],
            }
            raw = _encoded(row)
            mirror = bundle/'Contents/Resources'/DESCRIPTION_MEMBER
            mirror.write_bytes(raw)
            return prepare(pair, profile_path, layout, destination, sealed_members={DESCRIPTION_MEMBER: raw},
                           **options)

        with (patch.object(pkg, 'prepare', side_effect=prepare_fixture),
              patch('installer_issuer_profile.verify_profiled_issuer', return_value='3'*64),
              patch('installer_issuer_runtime.verified_framework', side_effect=lambda release: release/FRAMEWORK),
              patch('installer_issuer_runtime.native_files', side_effect=lambda framework: {
                  'Python3': ('', framework/VERSION/'Python3')}),
              patch('installer_app_payload.apps_payload_sha256', return_value='4'*64)):
            value = self.check_package(zvid=None, issuer=entry, issuer_cdhash=cdhash, release_build='69204')
        mirror = self.out/'package'/bundle.name/'Contents/Resources'/DESCRIPTION_MEMBER
        self.assertEqual(value['releaseDescriptionSHA256'], install.sha(mirror))
        self.assertNotIn('activationGrantSHA256', value)

    def test_prebuilt_issuer_keeps_source_and_controller_bindings(self):
        entry = issuer_entry(self.top/'issuer')
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b'synthetic signed issuer')
        entry.chmod(0o700)
        bundle = entry.parents[2]
        (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        (bundle/ISSUER_PROFILE).write_bytes(b'synthetic Apple profile')
        (bundle/ISSUER_RUNTIME).mkdir(parents=True)
        (bundle/ISSUER_RUNTIME/'Python3').write_bytes(b'synthetic interpreter')
        cdhash = 'e'*40
        profile_pin = install.sha(bundle/ISSUER_PROFILE)
        profile_checks = []

        def verify_profile(actual_entry, expected=None):
            pin = install.sha(actual_entry.parents[2]/ISSUER_PROFILE)
            self.assertEqual(pin, profile_pin)
            if expected is not None:
                self.assertEqual(pin, expected)
            profile_checks.append((actual_entry, expected))
            return pin

        with patch('installer_issuer_profile.verify_profiled_issuer',side_effect=verify_profile), \
                patch('installer_issuer_runtime.verified_framework',side_effect=lambda release:release/FRAMEWORK), \
                patch('installer_issuer_runtime.native_files',side_effect=lambda framework:{'Python3':('',framework/VERSION/'Python3')}):
            value = self.check_package(zvid=None, issuer=entry, issuer_cdhash=cdhash)
        packaged = self.out/'package'
        paired = json.loads((self.out/'pair/paired-build-manifest.json').read_text())
        self.assertEqual(value['sourceBinding'], {'productCommit':paired['productSourceCommit'],
            'productTree':paired['productSourceTree'],'controllerSourceHashes':paired['controllerSourceHashes']})
        controller = packaged/'zeroOS.app'
        binding = {'schema':1,'releaseID':'synthetic','inventorySHA256':value['runtimeInventorySha256'],
            'frontendDigest':'a'*64,'issuerCDHash':cdhash,'qualification':False}
        self.assertEqual((controller/'Contents/Resources/zeroos-cutover.json').read_bytes(),install.encoded(binding))
        self.assertEqual(cutover_binding(controller),binding)
        self.assertEqual(value['cutover'], {'issuerCDHash':cdhash,'issuerSHA256':install.sha(entry),
            'issuerProfileSHA256':profile_pin})
        self.assertEqual(profile_checks,[(entry,None),(entry,None),(issuer_entry(packaged),profile_pin)])

    def test_production_builder_copies_and_verifies_scoped_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69194'}, '69195')

    def test_production_builder_prepares_the_69195_followup_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69195',
            'productCommit':'a744b402171e1694ade8d1fc3deb290bc84d74ac',
            'productTree':'da8840a3cde1544720fb24a6b70321c892d81de2'}, '69196')

    def test_production_builder_prepares_the_69196_followup_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69196',
            'productCommit':'819cf64a8a95bdd57ab221124920756817aee7d3',
            'productTree':'dfdcde63454f3854846a1572fbdcb067ff1db381'}, '69197')

    def test_production_builder_prepares_the_69197_followup_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69197',
            'productCommit':'0cea5ff46cbb96c59ba156c51677063ad6716974',
            'productTree':'f2d9c929913312356fbd3f026de3e3fe59f74507'}, '69198')

    def test_production_builder_prepares_the_69198_followup_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69198',
            'productCommit':'1b6f5fdc1cdf3bde4ef9e13339daeeac84f05676',
            'productTree':'0ae78d02352c11fa274842acc447b221319604eb'}, '69199')

    def test_production_builder_prepares_the_69199_followup_grant(self):
        self._check_scoped_grant_package({'buildVersion':'69199',
            'productCommit':'15060003b5092ab073db74e75c9318c55e7eb981',
            'productTree':'899bb5fde55244e0efdcdbbaa9f0d5dec5aaafdf'}, '69200')

    def _check_scoped_grant_package(self, previous_profile, target_build):
        output_issuer=issuer_entry(self.out)
        with patch('installer_issuer_profile.verify_profiled_issuer',return_value='3'*64), \
                patch('installer_issuer_runtime.verified_framework',side_effect=lambda release:release/FRAMEWORK), \
                patch('installer_issuer_runtime.native_files',side_effect=lambda framework:{'Python3':('',framework/VERSION/'Python3')}), \
                patch('installer_app_payload.apps_payload_sha256',return_value='4'*64), \
                patch('installer_update_policy.mac_binding',return_value='5'*64), \
                patch('release_profile_mint.verify_update_source_history') as lineage:
            value=self.check_package(zvid=None,issuer=output_issuer,issuer_cdhash='e'*40,
                                     previous_profile=previous_profile,target_build=target_build)
        lineage.assert_called_once()
        source, previous, target = lineage.call_args.args
        self.assertEqual((source,previous['buildVersion'],target['buildVersion']), (ROOT,previous_profile['buildVersion'],target_build))
        self.assertIn('activationGrantSHA256',value)

    def check_package(self, *, zvid, issuer=None, issuer_cdhash=None, previous_profile=None, target_build=None,
                      release_build=None):
        fx=fixture.PackageTests('test_nonobject_package_refuses');fx.setUp();self.addCleanup(fx.doCleanups)
        p=profile();identity=p['identity'];pair_src=fx.root
        scoped=previous_profile is not None
        if scoped or release_build is not None:
            p['buildVersion']=target_build if scoped else release_build
            dr.write_json(self.profile_path,p)
        (pair_src/'releases/synthetic/scripts/native_installation.py').write_bytes((ROOT/'scripts/native_installation.py').read_bytes())
        if issuer is not None:
            library = fx.release/FRAMEWORK/VERSION/'Python3'
            library.parent.mkdir(parents=True)
            library.write_bytes(b'synthetic interpreter')
        for app,legacy in zip(install.APPS,install.IDENTIFIERS):
            (pair_src/app/'Contents/Info.plist').write_bytes(plistlib.dumps({'CFBundleIdentifier':legacy,'CFBundleVersion':p['buildVersion'],'ZeroOSIdentity':dr.native_identity_policy(identity)}))
        built=[]
        def build_matched(qualified,output,profile_path,cache,*,personal_caddy):
            built.append((Path(qualified),Path(output),Path(profile_path),Path(personal_caddy)))
            shutil.copytree(pair_src,output,symlinks=True)
            install.write(output/'paired-build-manifest.json',{'controllerFiles':inventory(output/'zeroOS.app'),'productSourceCommit':'1'*40,'productSourceTree':'2'*40,
                'controllerSourceHashes':{'native/zeroos/ControllerRelease.swift':install.sha(ROOT/'native/zeroos/ControllerRelease.swift')}})
            return output
        grant_resource=None
        def build_issuer(source,release,identifier,entry,signer,*,entitlements,provisioning_profile,activation_grant):
            from installer_update_policy import grant_path
            nonlocal grant_resource
            self.assertTrue(scoped)
            self.assertEqual(entry,issuer)
            entry.parent.mkdir(parents=True)
            entry.write_bytes(b'synthetic signed issuer')
            entry.chmod(0o700)
            bundle=entry.parents[2]
            (bundle/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
            (bundle/ISSUER_RUNTIME).mkdir(parents=True)
            (bundle/ISSUER_RUNTIME/'Python3').write_bytes(b'synthetic interpreter')
            grant_resource=grant_path(self.out)
            grant_resource.write_bytes(activation_grant)
            return issuer_cdhash
        builder=SimpleNamespace(verify_matched_pair=lambda pair,profile:None,build=build_issuer)
        spec=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda module:None))
        commands=[]
        app_platform = fx.platform(commands)

        def platform(command, **kwargs):
            if command[:5] == ['/usr/bin/codesign','--display','--verbose=4','--arch','arm64']:
                self.assertIsNotNone(issuer)
                self.assertIn(Path(command[-1]),(issuer.parents[2],issuer_entry(self.out/'package').parents[2]))
                return SimpleNamespace(stderr=f'CDHash={issuer_cdhash}\n'.encode())
            return app_platform(command, **kwargs)

        with patch.object(pkg,'load_builder',return_value=SimpleNamespace(build_matched=build_matched)), \
                patch('importlib.util.spec_from_file_location',return_value=spec),patch('importlib.util.module_from_spec',return_value=builder), \
                patch('desktop_release.verify_release',return_value={}),patch('subprocess.run',side_effect=platform), \
                patch('key_helper_pin.committed_pin',return_value=fx.helper_pin),patch('bundle_signing.seal_app',side_effect=AssertionError('no ad-hoc fallback')):
            if scoped:
                prior={'releaseProfile':{**p,**previous_profile},'keyHelper':fx.helper_pin,
                       'localSigning':local_signing.descriptor(fixture.SHA256,fixture.SHA1)}
                anchor=(self.top/'prior','7'*64,'8'*64+':'+'9'*40)
                with patch.object(pkg,'verify_package',return_value=prior) as verify_prior:
                    _,destination,manifest_pin=pkg.package(self.qualified,self.profile_path,self.out,caddy=self.caddy,
                        release_id='synthetic',cert_sha256=fixture.SHA256,build_installer_entry=True,
                        issuer_keychain_entitlements=self.top/'fixture-entitlements',
                        issuer_provisioning_profile=self.top/'fixture-profile',issuer_certificate_sha1='b'*40,update_from=anchor)
                verify_prior.assert_called_once_with(*anchor)
                self.assertEqual(destination,self.out/'package')
                out=json.dumps({'releaseID':'synthetic','productCommit':'1'*40})+'\n'+json.dumps({'package':str(destination),'packageSHA256':manifest_pin})
                code,err=0,''
                from installer_update_policy import grant_path
                mirror=grant_path(destination)
                self.assertEqual(mirror.read_bytes(),grant_resource.read_bytes())
                self.assertEqual(install.verify_package(destination,manifest_pin,require_helper_identity=False)['activationGrantSHA256'],install.sha(mirror))
                mirror.unlink()
                with self.assertRaisesRegex(install.InstallationError,'Missing Mac update authorization'):
                    install.verify_package(destination,manifest_pin,require_helper_identity=False)
                mirror.write_bytes(grant_resource.read_bytes())
                row=json.loads(mirror.read_bytes());row['machineDigest']='6'*64
                mirror.write_bytes(json.dumps(row,sort_keys=True,separators=(',',':')).encode())
                with self.assertRaisesRegex(install.InstallationError,'authorization differs'):
                    install.verify_package(destination,manifest_pin,require_helper_identity=False)
                mirror.write_bytes(grant_resource.read_bytes())
            else:
                code,out,err=self.run_main(self.args(**{'--zvid-app':str(zvid) if zvid else None,
                    '--installer-entry':str(issuer) if issuer else None,'--installer-cdhash':issuer_cdhash}))
        if code != 0:
            self.assertFalse((self.out/'package/installation-package.json').exists())
        self.assertEqual(code,0,err);self.assertEqual(self.signers,[fixture.SHA256])
        self.assertEqual(built,[(self.qualified,self.out/'pair',self.profile_path,self.caddy)])
        manifest=self.out/'package/installation-package.json'
        lines=out.splitlines();self.assertEqual(len(lines),2,out)
        self.assertEqual(json.loads(lines[0]),{'releaseID':'synthetic','productCommit':'1'*40})
        self.assertEqual(json.loads(lines[1]),{'package':str(self.out/'package'),'packageSHA256':hashlib.sha256(manifest.read_bytes()).hexdigest()})
        value=json.loads(manifest.read_text())
        self.assertEqual((value['schema'],value['releaseID'],value['releaseProfile']),(2,'synthetic',p))
        self.assertEqual(value['localSigning']['applications'],fixture.IDS)
        layout=json.loads((self.out/'installation-profile.json').read_text())
        self.assertEqual(layout,value['installationProfile'])
        self.assertEqual(layout,{'schema':2,'layout':'application-support','baseCommit':'1'*40,'baseTree':'2'*40,'frontendDigest':'a'*64,
            'controllerReleaseSourceSha256':install.sha(ROOT/'native/zeroos/ControllerRelease.swift'),'installationToolSha256':install.sha(ROOT/'scripts/native_installation.py'),
            'deployment':{'kind':'current-account-retained','applications':'/Applications'}})
        self.assertEqual(install.deployment_destination(layout,p,value['localSigning']),Path('/Applications'))
        for app in install.APPS:self.assertEqual((self.out/'package'/app/'Contents/Resources/synthetic-signature').read_text(),'stub seal')
        self.assertFalse(any('--sign' in c for c in commands))
        return value

if __name__=='__main__':
    unittest.main()
