"""Synthetic release topology/report fixtures; never inspect installed or Owner roots."""
import hashlib,json,os,tempfile,unittest,subprocess,sys
from pathlib import Path
from unittest import mock
import desktop_release as release
from rollback_kit import inventory,inventory_digest

class VerificationTests(unittest.TestCase):
 def setUp(self):
  t=tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR','/private/tmp'));self.addCleanup(t.cleanup);self.parent=Path(t.name);self.root=self.parent/'release';self.root.mkdir()
  for n in ['.zeroos-runtime','scripts','assets','server']:(self.root/n).mkdir()
  for n in ['scripts/launcher.py','scripts/controller_intents.py','.zeroos-runtime/protected-helper','assets/helper','server/mlx_worker.py']:(self.root/n).write_text('sealed '+n)
  (self.root/'.zeroos-runtime/protected-helper').chmod(0o700)
  hashes={n:release.sha(self.root/n) for n in ['scripts/launcher.py','scripts/controller_intents.py']}
  self.profile=dict(schema=1,releaseID='synthetic-release',productCommit='1'*40,productTree='2'*40,frontendDigest='3'*64,launcherSha256=hashes['scripts/launcher.py'],controllerIntentsSha256=hashes['scripts/controller_intents.py'],productInventorySha256=release.source_inventory_digest(hashes),buildVersion='123')
  (self.root/'backend-release.json').write_text(json.dumps(dict(schema=1,releaseID='synthetic-release',pythonVersion='3.9.6',pythonSha256='4'*64,launcherSha256=self.profile['launcherSha256'])))
  (self.root/'product-source-inventory.json').write_text(json.dumps(hashes));self.proof=self.parent/'inventory.json';self.seal()
  self.frontend=dict(digest=self.profile['frontendDigest'],helper=self.root/'assets/helper')
  # Existing owned-runtime/frontend resolver tests cover the unchanged external pins.
  patches=[mock.patch.object(release,'PYTHON_PINS',{'runtime/python/Python3.framework/Versions/3.9/bin/python3.9':'4'*64}),mock.patch.object(release,'HELPER_SHA',release.sha(self.root/'assets/helper')),mock.patch.object(release,'sha',side_effect=lambda p:'4'*64 if str(p).endswith('bin/python3.9') else hashlib.sha256(Path(p).read_bytes()).hexdigest()),mock.patch.object(release,'resolve_owned_node',return_value='synthetic-node'),mock.patch.object(release,'resolve_frontend',side_effect=lambda _:self.frontend)]
  for p in patches:p.start();self.addCleanup(p.stop)
 def seal(self):
  rows=inventory(self.root);self.proof.write_text(json.dumps(dict(schema=1,files=rows,digest=inventory_digest(rows))))
 def verify(self):return release.verify_release(self.root,self.proof,profile=self.profile,context='post-use')
 def logs(self):
  r=self.root/'.zeroos-runtime'
  for n in ['launcher.lock','startup-timing.log','api-startup.log']:(r/n).write_text('opaque')
  raw=r/'raw-launch-attempts';raw.mkdir(mode=0o700);(raw/'latest.json').write_text('{}');(raw/'latest.json').chmod(0o600)
  a=raw/'attempt-1234-test_token';a.mkdir(mode=0o700)
  for n in ['api.log','ui.log','attempt.json']:(a/n).write_text('opaque');(a/n).chmod(0o600)
  for n in ['api-tail','ui-tail']:(a/n).mkdir(mode=0o700)
  (a/'api-tail/00000000000000000123.raw').write_text('opaque');(a/'api-tail/00000000000000000123.raw').chmod(0o600)
 def fresh_product(self):
  package=self.parent.resolve()
  (package/'releases').mkdir()
  self.root=self.root.rename(package/'releases'/self.profile['releaseID'])
  self.frontend['helper']=self.root/'assets/helper'
  self.proof=package/'release-inventory.json'
  leaf='server/mlx_worker.py'
  hashes={leaf:release.sha(self.root/leaf)}
  (self.root/'product-source-inventory.json').write_text(json.dumps(hashes))
  self.profile['productInventorySha256']=release.source_inventory_digest(hashes)
  self.seal()
  fd=os.open(package,os.O_RDONLY|os.O_DIRECTORY)
  self.addCleanup(os.close,fd)
  return fd,self.root/leaf
 def test_read_only_fresh_profile_reuses_only_the_measured_file_digest(self):
  fd,leaf=self.fresh_product()
  original=Path.open
  observed=[]
  def counted(path,*args,**kwargs):
   if path==leaf:observed.append(path)
   return original(path,*args,**kwargs)
  with mock.patch.object(Path,'open',counted),mock.patch.object(os,'fstatvfs',return_value=mock.Mock(f_flag=os.ST_RDONLY)):
   release.verify_release(self.root,self.proof,profile=self.profile,_fresh_package_fd=fd)
   self.assertEqual(observed,[leaf])
   observed.clear()
   release.verify_release(self.root,self.proof,profile=self.profile)
   self.assertEqual(observed,[leaf,leaf])
 def test_read_only_fresh_profile_refuses_changed_bytes_even_with_new_inventory(self):
  fd,leaf=self.fresh_product()
  leaf.write_bytes(b'wrong bytes')
  with mock.patch.object(os,'fstatvfs',return_value=mock.Mock(f_flag=os.ST_RDONLY)):
   with self.assertRaisesRegex(ValueError,'inventory mismatch'):
    release.verify_release(self.root,self.proof,profile=self.profile,_fresh_package_fd=fd)
   self.seal()
   with self.assertRaisesRegex(ValueError,'Packaged product source changed'):
    release.verify_release(self.root,self.proof,profile=self.profile,_fresh_package_fd=fd)
   leaf.unlink()
   leaf.symlink_to('../scripts/launcher.py')
   self.seal()
   with self.assertRaisesRegex(ValueError,'Packaged product source changed'):
    release.verify_release(self.root,self.proof,profile=self.profile,_fresh_package_fd=fd)
 def test_read_only_fresh_profile_refuses_wrong_folder_or_writable_mount(self):
  fd,leaf=self.fresh_product()
  other=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY)
  self.addCleanup(os.close,other)
  for selected,flag in ((other,os.ST_RDONLY),(fd,0)):
   with self.subTest(fd=selected),mock.patch.object(os,'fstatvfs',return_value=mock.Mock(f_flag=flag)),self.assertRaises(ValueError):
    release.verify_release(self.root,self.proof,profile=self.profile,_fresh_package_fd=selected)

 def test_reply_package_binding_survives_actual_release_verification(self):
  import personal_preview as pp
  policy={'schema':1,'mode':'production-required','scope':'preview','account':'synthetic','uid':os.getuid(),'home':str(self.parent),'namespace':'zeroos-p2-preview-synthetic'}
  self.profile.update(schema=3,identity=policy,personalPreview={'schema':1,'address':'127.0.0.1','personalReplies':True},frontendHelperSha256=release.sha(self.root/'assets/helper'))
  assets=self.root/'personal-dist';assets.mkdir()
  for name in pp.ASSETS:(assets/name).write_text('synthetic '+name)
  marker={**self.profile['personalPreview'],**{k:self.profile[k] for k in ('productCommit','productTree','productInventorySha256')},'assets':{name:pp.sha(assets/name) for name in pp.ASSETS}}
  (self.root/'personal-preview.json').write_text(json.dumps(marker))
  caddy=self.root/'.zeroos-runtime/personal-caddy';caddy.write_text('synthetic caddy')
  closure=self.root/'qualified-input-inventory.json';closure.write_text('{}');self.profile['qualifiedInventorySha256']=release.sha(closure)
  profiles=self.root/'scripts/release-profiles';profiles.mkdir();(profiles/(self.profile['releaseID']+'.json')).write_text(json.dumps(self.profile))
  backend=json.loads((self.root/'backend-release.json').read_text());backend.update(identityPolicySha256='5'*64,personalPreviewSha256=pp.sha(self.root/'personal-preview.json'));(self.root/'backend-release.json').write_text(json.dumps(backend))
  self.seal()
  with mock.patch.object(pp,'CADDY_SHA',pp.sha(caddy)),mock.patch('identity_selection.policy',return_value=policy):
   self.assertEqual(release.verify_release(self.root,self.proof,profile=self.profile)['releaseID'],self.profile['releaseID'],'literal capability must survive actual package/profile comparison')
   self.profile['personalPreview']={'schema':1,'address':'127.0.0.1'}
   with self.assertRaisesRegex(ValueError,'Personal package binding changed'):release.verify_release(self.root,self.proof,profile=self.profile)
 def test_strict_default_post_use_classification_and_no_log_reads(self):
  self.assertEqual(release.verify_release(self.root,self.proof,profile=self.profile)['releaseID'],'synthetic-release');self.logs()
  with self.assertRaises(ValueError):release.verify_release(self.root,self.proof,profile=self.profile)
  original=Path.read_bytes
  def guard(p):
   if 'raw-launch-attempts' in p.parts or p.name in ['startup-timing.log','api-startup.log','launcher.lock']:raise AssertionError('raw artifact read')
   return original(p)
  with mock.patch.object(Path,'read_bytes',guard):result=self.verify()
  self.assertEqual(result['verificationContext'],'post-use');self.assertEqual(result['immutableEntries'],'PASS');self.assertGreater(result['operationalArtifacts']['.zeroos-runtime'],0)
 def test_existing_doctor_does_not_accept_arbitrary_runtime_additions(self):
  import zeroos_doctor
  (self.root/'.zeroos-runtime/arbitrary.log').write_text('unrecognized')
  rows=zeroos_doctor.proof_rows(self.proof.read_bytes())
  with self.assertRaises(ValueError):zeroos_doctor.preflight_runtime(self.root,rows)
 def test_protected_runtime_helper_bytes_and_modes(self):
  p=self.root/'.zeroos-runtime/protected-helper';p.write_text('changed')
  with self.assertRaises(ValueError):self.verify()
  p.write_text('sealed .zeroos-runtime/protected-helper');p.chmod(0o600)
  with self.assertRaises(ValueError):self.verify()
 def test_unknown_additions_and_arbitrary_logs_refuse(self):
  for n in ['.zeroos-runtime/anything.log','.zeroos-runtime/helper-new','assets/arbitrary.log','.zeroos-runtime/raw-launch-attempts/evil','server/__pycache__/not_shipped.cpython-39.pyc']:
   p=self.root/n;p.parent.mkdir(parents=True,exist_ok=True);p.write_text('x')
   with self.assertRaises(ValueError,msg=n):self.verify()
   p.unlink()
   # Remove only synthetic empty parents created in this iteration.
   while p.parent not in [self.root,self.root/'.zeroos-runtime',self.root/'server',self.root/'assets']:
    p=p.parent;p.rmdir()
 def test_added_links_fifo_executable_and_wrong_directory_type_refuse(self):
  p=self.root/'.zeroos-runtime/launcher.lock';p.symlink_to('../assets/helper')
  with self.assertRaises(ValueError):self.verify()
  p.unlink();os.link(self.root/'assets/helper',p)
  with self.assertRaises(ValueError):self.verify()
  p.unlink();os.mkfifo(p)
  with self.assertRaises(ValueError):self.verify()
  p.unlink();p.write_text('x');p.chmod(0o700)
  with self.assertRaises(ValueError):self.verify()
  p.unlink();(self.root/'.zeroos-runtime/raw-launch-attempts').write_text('wrong type')
  with self.assertRaises(ValueError):self.verify()
 def test_manifest_digest_duplicates_and_identity_refuse(self):
  value=json.loads(self.proof.read_text());value['files'][0]['mode']^=1;self.proof.write_text(json.dumps(value))
  with self.assertRaises(ValueError):self.verify()
  self.seal();value=json.loads(self.proof.read_text());value['files'].append(value['files'][0]);value['digest']=inventory_digest(value['files']);self.proof.write_text(json.dumps(value))
  with self.assertRaises(ValueError):self.verify()
  self.seal()
  with self.assertRaises(ValueError):release.verify_release(self.root,self.proof,profile=dict(self.profile,releaseID='wrong'),context='post-use')
  self.frontend['digest']='9'*64
  with self.assertRaises(ValueError):self.verify()
 def test_startup_and_python_cache_grammar(self):
  c=self.root/'.zeroos-runtime/startup-captures/attempt-abcdefgh';c.mkdir(parents=True,mode=0o700);(c/'launcher.jsonl').write_text('opaque')
  cache=self.root/'server/__pycache__';cache.mkdir();(cache/'mlx_worker.cpython-39.pyc').write_bytes(b'cache');self.verify()
  (c/'other.jsonl').write_text('x')
  with self.assertRaises(ValueError):self.verify()

class ReportTests(unittest.TestCase):
 def test_deterministic_source_ahead_clean_off_unknown_backup(self):
  import release_preflight as p
  facts=dict(observed_at='2026-10-18T00:00:00Z',source={'commit':'a'*40,'tree':'b'*40,'relationship':'ahead'},installed={'releaseID':'test','buildVersion':'1','frontendDigest':'f'*64},immutable={'status':'PASS'},operational={'status':'PASS'},off={'status':'PASS'},backup={'status':'BLOCKED','code':'RUNTIME_UNKNOWN'})
  a=p.report(**facts);self.assertEqual(a,p.report(**facts));self.assertEqual(a['releaseReady'],'BLOCKED');self.assertIn('backupEligibility',a['knownBlockers']);self.assertEqual(a['immutableEntries']['status'],'PASS')
 def test_unknown_prerequisites_are_never_ready(self):
  import release_preflight as p
  a=p.report(observed_at='time',source={},installed={},immutable={'status':'PASS'},operational={'status':'PASS'},off={'status':'PASS'},backup={'status':'UNKNOWN'})
  self.assertEqual(a['releaseReady'],'BLOCKED');self.assertIn('freshBackupRestoreProof',a['knownBlockers']);self.assertIn('modelAdmission',a['knownBlockers'])
 def test_cli_conflicting_modes_refuse(self):
  r=subprocess.run([sys.executable,'-B',str(Path(__file__).with_name('zeroos_doctor.py')),'--profile','installed','--release-preflight','--history'],capture_output=True,text=True);self.assertEqual(r.returncode,2)

class InstalledTests(VerificationTests):
 def install_fixture(self):
  import shutil,plistlib
  import release_preflight as p
  (self.root/'scripts/release-profiles').mkdir()
  (self.root/'scripts/release-profiles/synthetic-release.json').write_text(json.dumps(self.profile))
  (self.root/'scripts/controller_startup.py').write_text('# shipped startup')
  self.seal()
  home=self.parent/'home';base=home/'Library/Application Support/zeroOS/releases';base.mkdir(parents=True)
  new=base/'synthetic-release';self.root.rename(new);self.root=new
  self.frontend['helper']=self.root/'assets/helper'
  proof=base/'synthetic-release.inventory.json';shutil.copyfile(self.proof,proof);self.proof=proof
  apps=self.parent/'Applications';apps.mkdir()
  binding=dict(schema=2,layout='application-support',releaseID='synthetic-release',frontendDigest=self.profile['frontendDigest'],runtimeInventorySha256=release.sha(proof),backendManifestSha256=release.sha(new/'backend-release.json'),controllerIntentsSha256=release.sha(new/'scripts/controller_intents.py'),controllerStartupSha256=release.sha(new/'scripts/controller_startup.py'))
  for name,identifier,resource,value in [('zeroOS.app','local.zeroos.controller.development','zeroos-controller.json',binding),('ZER0.app','local.zeroos.zer0.development','zer0-release.json',dict(schema=2,releaseID='synthetic-release',frontendDigest=self.profile['frontendDigest']))]:
   app=apps/name;(app/'Contents/Resources').mkdir(parents=True)
   (app/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=identifier,CFBundlePackageType='APPL',CFBundleVersion='123')))
   (app/'Contents/Resources'/resource).write_text(json.dumps(value))
  patch=mock.patch.object(p.bundle_signing,'verify_app');patch.start();self.addCleanup(patch.stop)
  return home,apps
 def test_full_pair_binding_report_has_no_canonical_content_reads(self):
  import release_preflight as p
  home,apps=self.install_fixture();self.logs()
  (home/'ZeroOS').mkdir();(home/'ZeroOS/private-sentinel').write_text('forbidden')
  with mock.patch.object(p,'observe_off',return_value=dict(status='PASS')),mock.patch.object(p,'source_identity',return_value=dict(status='PASS',commit='a'*40,tree='b'*40,relationship='ahead')):
   result=p.inspect_release_preflight(home=home,applications=apps,observed_at='fixed')
  self.assertEqual(result['installed']['status'],'PASS',result);self.assertEqual(result['immutableEntries']['status'],'PASS');self.assertEqual(result['releaseReady'],'BLOCKED');self.assertEqual(result['backupEligibility']['status'],'UNKNOWN')
 def official_package_fixture(self):
  from rollback_kit import inventory
  import installer_signing_trust as trust
  home,apps=self.install_fixture()
  identifiers={
   'zeroOS.app':'local.zeroos.controller.development',
   'ZER0.app':'local.zeroos.zer0.development',
   'helper':'local.zeroos.fixture.helper',
   'issuer':'local.zeroos.installer.entry',
   'carrier':'local.zeroos.update-delivery',
   'outer':'local.zeroos.installer.delivery',
  }
  manifest={'schema':3,'signing':{'schema':2,'kind':'developer-id','team':'FIXTUREABC',
            'identifiers':identifiers,'entitlementProfile':'a'*64},
            'apps':{name:inventory(apps/name) for name in ('zeroOS.app','ZER0.app')},
            'releaseProfile':self.profile,'runtimeInventorySha256':release.sha(self.proof)}
  expected=trust.read_manifest_signing({'schema':3,'signing':{**manifest['signing'],'entitlementProfile':'b'*64}})
  return home,apps,manifest,expected

 def test_official_package_verifies_each_installed_app_under_its_role(self):
  import installer_signing_trust as trust
  import release_preflight as preflight
  home,apps,manifest,expected=self.official_package_fixture()
  candidate=trust.read_manifest_signing(manifest)
  with mock.patch.object(trust,'verify_official_artifact') as verify:
   result,_,runtime=preflight.installed_release(home,apps,trusted=manifest,expected_signing=expected)
  self.assertEqual((result['status'],runtime),('PASS',self.root))
  self.assertEqual(verify.call_args_list,[
   mock.call(expected,candidate,'zeroOS.app',apps/'zeroOS.app'),
   mock.call(expected,candidate,'ZER0.app',apps/'ZER0.app'),
  ])
  preflight.bundle_signing.verify_app.assert_not_called()

 def test_official_claim_cannot_supply_its_own_trust_or_fall_back(self):
  from dataclasses import replace
  import installer_signing_trust as trust
  import release_preflight as preflight
  home,apps,manifest,expected=self.official_package_fixture()
  self_manifest={**manifest,'signing':{
   'schema':2,'kind':'self','selfSigner':'ad-hoc',
   'identifiers':{role:identifier+'.self' for role,identifier in manifest['signing']['identifiers'].items()},
   'entitlementProfile':manifest['signing']['entitlementProfile'],
  }}
  self_expected=trust.read_manifest_signing(self_manifest)
  for descriptor,package in (
   (None,manifest),
   (None,{**manifest,'schema':2}),
   (self_expected,self_manifest),
   (replace(expected,team='OTHERTEAMX'),manifest),
   (expected,{**manifest,'localSigning':{}}),
   (expected,{**manifest,'schema':2}),
   (expected,None),
   (expected,{'schema':1,'releaseProfile':self.profile}),
  ):
   with self.subTest(descriptor=descriptor,schema=package and package.get('schema')), \
        mock.patch.object(preflight,'real_path',side_effect=AssertionError('app inspected before signer admission')), \
        mock.patch.object(trust,'verify_official_artifact') as verify:
    with self.assertRaises(ValueError):
     preflight.installed_release(home,apps,trusted=package,expected_signing=descriptor)
    verify.assert_not_called()
  preflight.bundle_signing.verify_app.assert_not_called()

 def test_official_role_refusal_does_not_use_default_verifier(self):
  import installer_signing_trust as trust
  import release_preflight as preflight
  home,apps,manifest,expected=self.official_package_fixture()
  with mock.patch.object(trust,'verify_official_artifact',side_effect=trust.SigningTrustError('invalid official role')), \
       self.assertRaisesRegex(ValueError,'invalid official role'):
   preflight.installed_release(home,apps,trusted=manifest,expected_signing=expected)
  preflight.bundle_signing.verify_app.assert_not_called()

 def test_legacy_pair_does_not_import_official_trust_from_frozen_closure(self):
  import release_preflight as preflight
  home,apps=self.install_fixture()
  with mock.patch.dict(sys.modules,{'installer_signing_trust':None}):
   observed,_,_=preflight.installed_release(home,apps)
  self.assertEqual(observed['status'],'PASS')

 def test_mismatched_app_inventory_anchor_rejects(self):
  import release_preflight as p
  home,apps=self.install_fixture();self.proof.write_text(self.proof.read_text()+' ')
  with self.assertRaises(ValueError):p.installed_release(home,apps)
 def test_mismatched_viewer_and_build_reject(self):
  import release_preflight as p
  import plistlib
  home,apps=self.install_fixture();binding=apps/'ZER0.app/Contents/Resources/zer0-release.json';old=binding.read_text();binding.write_text(json.dumps(dict(schema=2,releaseID='wrong',frontendDigest='3'*64)))
  with self.assertRaises(ValueError):p.installed_release(home,apps)
  binding.write_text(old);info=apps/'ZER0.app/Contents/Info.plist';v=plistlib.loads(info.read_bytes());v['CFBundleVersion']='999';info.write_bytes(plistlib.dumps(v))
  with self.assertRaises(ValueError):p.installed_release(home,apps)
 def test_off_owner_refusal_stays_in_structured_report(self):
  import release_preflight as p
  import restore_promotion
  home,apps=self.install_fixture()
  with mock.patch.object(p,'observe_off',side_effect=restore_promotion.PromotionError('fixture missing marker or held lock')),mock.patch.object(p,'source_identity',return_value=dict(status='PASS')):
   result=p.inspect_release_preflight(home=home,applications=apps,observed_at='fixed')
  self.assertEqual(result['authoritativeOFF']['status'],'UNKNOWN');self.assertEqual(result['releaseReady'],'BLOCKED');self.assertIn('authoritativeOFF',result['knownBlockers'])
 def test_signature_failure_is_not_integrity_pass(self):
  import release_preflight as p
  home,apps=self.install_fixture()
  with mock.patch.object(p.bundle_signing,'verify_app',side_effect=subprocess.CalledProcessError(1,'signature')),mock.patch.object(p,'observe_off',return_value=dict(status='PASS')),mock.patch.object(p,'source_identity',return_value=dict(status='PASS')):
   result=p.inspect_release_preflight(home=home,applications=apps,observed_at='fixed')
  self.assertEqual(result['installed']['status'],'FAIL');self.assertNotEqual(result['immutableEntries']['status'],'PASS');self.assertEqual(result['releaseReady'],'BLOCKED')

class SelectionTests(unittest.TestCase):
 def test_failed_install_or_trust_never_reads_a_configuration(self):
  import release_preflight as p
  for failure in ['installed','package']:
   with mock.patch.object(p,'installed_release',side_effect=ValueError('invalid')) as installed, mock.patch.object(p.native_installation,'verify_package',side_effect=ValueError('untrusted')),mock.patch.object(p,'observe_off',side_effect=AssertionError('Wrong configuration read')),mock.patch.object(p,'source_identity',return_value=dict(status='PASS')):
    kwargs=dict(package=Path('/synthetic/package'),package_sha='a'*64,expected_helper='b'*64+':'+'c'*40) if failure=='package' else {}
    result=p.inspect_release_preflight(home='/synthetic/home',applications='/synthetic/apps',**kwargs)
   self.assertEqual(result['authoritativeOFF']['code'],'VERIFIED_CONFIGURATION_UNAVAILABLE')
   self.assertEqual(result['installed']['status'],'FAIL')
   if failure=='package':installed.assert_not_called()
 def test_scoped_qualification_selection_and_failed_selection_never_fall_back(self):
  import release_preflight as p
  import qualification as q
  before=q._selected
  try:
   q._selected={'previous':'must restore'}
   verified=dict(entries=2,inventoryDigest='a'*64,operationalArtifacts={})
   for fail in [False,True]:
    calls=[]
    def select(runtime):
     self.assertEqual(runtime,Path('/synthetic/runtime'));self.assertIsNone(q._selected)
     if fail:raise ValueError('binding mismatch')
     q._selected=dict(home='/synthetic/home',configurationDirectory='/synthetic/home/qualification/.zeroos');return q._selected
    def observe(home):
     calls.append(q.configuration_directory(home));return dict(status='PASS')
    with mock.patch.object(p.native_installation,'verify_package',return_value={'releaseProfile':{'qualification':{'schema':2}}}) as package,mock.patch.object(p,'installed_release',return_value=(dict(status='PASS'),verified,Path('/synthetic/runtime'))),mock.patch.object(q,'policy',return_value={'schema':2}),mock.patch.object(q,'select',side_effect=select),mock.patch.object(p,'observe_off',side_effect=observe),mock.patch.object(p,'source_identity',return_value=dict(status='PASS')):
     result=p.inspect_release_preflight(home='/synthetic/home',applications='/synthetic/apps',package='/synthetic/package',package_sha='a'*64,expected_helper='helper')
    package.assert_called_once_with('/synthetic/package','a'*64,'helper')
    self.assertEqual(calls,[] if fail else [Path('/synthetic/home/qualification/.zeroos')])
    self.assertEqual(result['authoritativeOFF']['status'],'UNKNOWN' if fail else 'PASS')
    self.assertEqual(q._selected,{'previous':'must restore'})
    self.assertEqual(result['freshBackupRestoreProof']['status'],'UNKNOWN')
  finally:q._selected=before
 def test_required_qualification_missing_or_changed_never_observes_ordinary(self):
  import release_preflight as p
  import qualification as q
  expected={'schema':2,'account':'fixture','uid':501,'home':'/synthetic/home'}
  verified=dict(entries=2,inventoryDigest='a'*64,operationalArtifacts={})
  for policies,selected in [([None],None),([expected,None],None),([expected,dict(expected,uid=502)],{'home':'/synthetic/home'})]:
   with mock.patch.object(p.native_installation,'verify_package',return_value={'releaseProfile':{'qualification':expected}}),mock.patch.object(p,'installed_release',return_value=(dict(status='PASS'),verified,Path('/synthetic/runtime'))),mock.patch.object(q,'policy',side_effect=policies),mock.patch.object(q,'select',return_value=selected),mock.patch.object(p,'observe_off',side_effect=AssertionError('ordinary fallback forbidden')) as observe,mock.patch.object(p,'source_identity',return_value=dict(status='PASS')):
    result=p.inspect_release_preflight(home='/synthetic/home',applications='/synthetic/apps',package='/synthetic/package',package_sha='a'*64)
   observe.assert_not_called();self.assertEqual(result['authoritativeOFF']['status'],'UNKNOWN')
 def test_content_listener_alone_prevents_off(self):
  import release_preflight as p
  import doctor_ready
  ports=[]
  def listener(port):
   ports.append(port)
   if port!=8090:raise doctor_ready.ObservationError('LISTENER_ABSENT')
   return {'listener':'synthetic'}
  with mock.patch.object(p.restore_promotion,'require_clean_off',return_value={'cleanShutdownAt':'synthetic','sha256':'a'*64}),mock.patch.object(doctor_ready,'observe_listener',side_effect=listener):
   result=p.observe_off(Path('/synthetic/home'))
  self.assertEqual(ports,[8787,8080,8090]);self.assertEqual(result['code'],'SERVICE_LISTENER_PRESENT')

if __name__=='__main__':unittest.main()
