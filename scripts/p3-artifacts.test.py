"""Disposable package provenance; no toolchain, signing, services or installed data."""
import hashlib,json,os,tempfile,unittest,contextlib,importlib.util,ast
from unittest import mock
from pathlib import Path
import desktop_release as release
class Artifacts(unittest.TestCase):
 def setUp(self):
  t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.base=Path(t.name).resolve();self.source=self.base/'source';self.inputs=self.base/'inputs';self.output=self.base/'out';(self.source/'server').mkdir(parents=True);self.inputs.mkdir();self.output.mkdir()
  self.pins={}
  for name in ('p3-peer-query','zeroos-p3','zeroos-p3-setup'):
   p=self.inputs/name;p.write_bytes(('synthetic '+name).encode());p.chmod(0o700);self.pins[name]=release.sha(p)
  self.metadata=self.source/'server/p3ArtifactPins.json';self.metadata.write_text(json.dumps(self.pins));self.hashes={'server/p3ArtifactPins.json':release.sha(self.metadata)};self.anchor=release.source_inventory_digest(self.hashes)
 def test_optional_enrollment_artifact(self):
  name='zeroos-p3-enroll';binary=self.inputs/name;binary.write_bytes(b'synthetic enrollment artifact');binary.chmod(0o700);self.pins[name]=release.sha(binary)
  self.metadata.write_text(json.dumps(self.pins));self.hashes[release.P3_METADATA]=release.sha(self.metadata);self.anchor=release.source_inventory_digest(self.hashes)
  self.assertEqual(self.copy(),self.pins);self.assertEqual((self.output/name).read_bytes(),binary.read_bytes())
  binary.write_bytes(b'changed')
  with self.assertRaises(ValueError):release.verify_p3_artifacts(self.source,self.hashes,self.anchor,self.inputs)
 def copy(self):return release.assemble_p3_artifacts(self.source,self.hashes,self.anchor,self.inputs,self.output)
 def test_exact_copy_and_verification(self):
  self.copy();self.assertEqual(sorted(p.name for p in self.output.iterdir()),sorted(self.pins))
  for n,h in self.pins.items():self.assertEqual(release.sha(self.output/n),h);self.assertEqual((self.output/n).stat().st_mode&0o777,0o700)
  self.assertEqual(release.verify_p3_artifacts(self.source,self.hashes,self.anchor,self.output),self.pins)
 def test_old_absence_and_unselected_input(self):
  self.metadata.unlink();anchor=release.source_inventory_digest({})
  self.assertIsNone(release.assemble_p3_artifacts(self.source,{},anchor,None,self.output))
  with self.assertRaises(ValueError):release.assemble_p3_artifacts(self.source,{},anchor,self.inputs,self.output)
 def test_changed_metadata_and_self_rehash_refuse(self):
  self.metadata.write_text(json.dumps({**self.pins,'zeroos-p3':'a'*64}))
  with self.assertRaises(ValueError):self.copy()
  self.hashes={'server/p3ArtifactPins.json':release.sha(self.metadata)}
  with self.assertRaises(ValueError):self.copy()
  self.assertEqual(list(self.output.iterdir()),[])
 def test_binary_substitution_and_unsafe_custody_refuse_before_copy(self):
  for mode in ('changed','writable','symlink','hardlink'):
   with self.subTest(mode=mode):
    p=self.inputs/'zeroos-p3';original=p.read_bytes()
    if mode=='changed':p.write_bytes(b'changed')
    if mode=='writable':p.chmod(0o722)
    if mode=='symlink':p.rename(p.with_suffix('.real'));p.symlink_to(p.with_suffix('.real'))
    if mode=='hardlink':os.link(p,p.with_suffix('.link'))
    with self.assertRaises(ValueError):self.copy()
    self.assertEqual(list(self.output.iterdir()),[])
    if mode=='symlink':p.unlink();p.with_suffix('.real').rename(p)
    if mode=='hardlink':p.with_suffix('.link').unlink()
    p.write_bytes(original);p.chmod(0o700)
 def test_closed_names_even_when_trusted_inventory_binds_metadata(self):
  self.metadata.write_text(json.dumps({**self.pins,'../../escape':'a'*64}));self.hashes={'server/p3ArtifactPins.json':release.sha(self.metadata)};self.anchor=release.source_inventory_digest(self.hashes)
  with self.assertRaises(ValueError):self.copy()
 def test_published_binary_drift_refuses(self):
  self.copy();(self.output/'zeroos-p3').write_bytes(b'changed')
  with self.assertRaises(ValueError):release.verify_p3_artifacts(self.source,self.hashes,self.anchor,self.output)

 def test_actual_assembler_selection_and_old_inventory(self):
  for selected,metadata,enrollment in ((False,True,False),(True,False,False),(True,True,False),(True,True,True)):
   with self.subTest(selected=selected,metadata=metadata,enrollment=enrollment):
    self.exercise_assembler(selected,metadata,enrollment)

 def test_personal_builder_wiring_for_preview_and_access(self):
  for kind in ('personalPreview','personalAccess'):
   with self.subTest(kind=kind):
    self.exercise_assembler(True,True,False,kind,wiring=True)

 def exercise_assembler(self,selected,metadata,enrollment,kind='personalPreview',*,wiring=False):
  base=self.base/(str(selected)+str(metadata)+str(enrollment)+kind);source=base/'source';qualified=base/'closure/release';frontend=base/'frontend';destination=base/'assembled'
  for d in (source,qualified,frontend):d.mkdir(parents=True)
  paths=['scripts/desktop_release.py','scripts/bundle_signing.py','scripts/launcher.py','scripts/controller_intents.py','package-lock.json','runtime-manifest.json','native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift','server/native/coding-check-helper.c','scripts/release-profiles/synthetic.json']
  for n in paths:
   f=source/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_text('synthetic '+n)
  for n in ['package-lock.json','runtime-manifest.json','native/zer0/FrontendServer.swift','native/zer0/FrontendServiceMain.swift']:
   f=qualified/n;f.parent.mkdir(parents=True,exist_ok=True);f.write_bytes((source/n).read_bytes())
  for n in ['runtime','node_modules','.zeroos-runtime']:(qualified/n).mkdir()
  observer='coding-recovery-observer-'+release.sha(source/'server/native/coding-check-helper.c');(qualified/'.zeroos-runtime'/observer).write_text('fixture observer')
  helper=qualified/'native/frontend/zeroos-frontend';helper.parent.mkdir(parents=True);helper.write_text('fixture frontend');(qualified.parent/'release-inventory.json').write_text('{}')
  hashes={n:release.sha(source/n) for n in ['scripts/launcher.py','scripts/controller_intents.py']}
  pins=dict(self.pins)
  if enrollment:
   binary=self.inputs/'zeroos-p3-enroll';binary.write_text('synthetic enrollment artifact');binary.chmod(0o700);pins[binary.name]=release.sha(binary)
  if metadata:
   (source/'server/p3ArtifactPins.json').write_text(json.dumps(pins));paths.append('server/p3ArtifactPins.json');hashes['server/p3ArtifactPins.json']=release.sha(source/'server/p3ArtifactPins.json')
  profile=dict(schema=3,releaseID='fixture',productCommit='1'*40,productTree='2'*40,frontendDigest='3'*64,launcherSha256=hashes['scripts/launcher.py'],controllerIntentsSha256=hashes['scripts/controller_intents.py'],productInventorySha256=release.source_inventory_digest(hashes),buildVersion='123',qualifiedInventorySha256='4'*64,frontendHelperSha256='5'*64,identity={'schema':1,'mode':'production-required','scope':'preview','account':'synthetic','uid':os.getuid(),'home':str(base),'namespace':'zeroos-p2-preview-synthetic'})
  if selected:profile[kind]={'schema':1,'address':'127.0.0.1'}
  if kind=='personalAccess':
   profile['identity']=dict(schema=2,mode='production-required',scope='production',
                            binding='login-record-v1',namespace=None,workspace='zeroos-qualification')
  caddy=None
  if wiring:
   (qualified/'node_modules/measured.js').write_bytes(b'qualified fixture')
   caddy=base/'caddy'
   caddy.write_bytes(b'qualification caddy')
  def emit_assets(*args):
   out=destination/'personal-dist';out.mkdir()
   for name in ('index.html','personal.js','personal.css'):(out/name).write_bytes(b'asset')

  def personal(release_root,*unused):(Path(release_root)/'personal-preview.json').write_text('{}')
  with contextlib.ExitStack() as stack:
   for patch in [mock.patch.object(release,'verify_product_source',return_value=hashes),mock.patch.object(release,'verify_qualified',return_value=qualified),mock.patch.object(release,'verify_frontend',return_value={'digest':'3'*64}),mock.patch.object(release,'resolve_owned_node'),mock.patch.object(release,'resolve_frontend'),mock.patch.object(release,'compile_build_gate',return_value={}),mock.patch.object(release,'compile_volume_identity',return_value={}),mock.patch.object(release.subprocess,'check_output',return_value='\0'.join(paths)+'\0')]:stack.enter_context(patch)
   if wiring:
    build=stack.enter_context(mock.patch.object(release,'build_personal_assets',side_effect=emit_assets))
    stack.enter_context(mock.patch('personal_preview.CADDY_SHA',release.sha(caddy)))
   else:
    stack.enter_context(mock.patch('personal_preview.assemble',side_effect=personal))
   release.assemble_release(source,qualified,frontend,destination,'fixture',profile=profile,personal_caddy=caddy,p3_artifacts=self.inputs if selected and metadata else None)
   if wiring:
    build.assert_called_once_with(source,destination,profile['productCommit'],release.inventory(qualified/'node_modules',qualified))
  for name in pins:self.assertEqual((destination/'.zeroos-runtime'/name).exists(),selected and metadata)

 def test_matched_builder_preflight_and_forwarding(self):
  file=Path(__file__).resolve().parents[1]/'native/zeroos/build-paired.py';spec=importlib.util.spec_from_file_location('p3_matched_fixture',file);builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
  profile={'schema':3,'personalAccess':{},'productInventorySha256':self.anchor}
  with mock.patch.object(builder,'ROOT',self.source),mock.patch.object(builder,'load_profile',return_value=profile),mock.patch.object(builder,'verify_product_source',return_value=self.hashes),mock.patch.object(builder,'verify_qualified',side_effect=RuntimeError('qualified-boundary')) as qualified,mock.patch.object(builder.preview_identity,'selected',return_value=False):
   with self.assertRaisesRegex(ValueError,'Qualified P3 binaries required'):builder.build_matched('unused',self.base/'never-created','unused')
   qualified.assert_not_called()
   with self.assertRaisesRegex(RuntimeError,'qualified-boundary'):builder.build_matched('unused',self.base/'never-created','unused',p3_artifacts=self.inputs)
  self.assertFalse((self.base/'never-created').exists())
  tree=ast.parse(file.read_text());function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='build_matched');call=next(n for n in ast.walk(function) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='assemble_release')
  self.assertTrue(any(k.arg=='p3_artifacts' and isinstance(k.value,ast.Name) and k.value.id=='p3_artifacts' for k in call.keywords))


def module(name,file):
 spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
phone=module('p3_phone_caller_fixture','phone-release-package.test.py')
class PhoneCaller(phone.Base):
 def test_explicit_artifact_directory_reaches_existing_builder(self):
  seen=[]
  def builder(*args,**kwargs):seen.append(kwargs);raise ValueError('synthetic builder boundary')
  with mock.patch.object(phone.pkg,'load_builder',return_value=phone.SimpleNamespace(build_matched=builder)):
   code,out,err=self.run_main(self.args(**{'--p3-artifacts':str(self.top/'artifacts')}))
  self.assertEqual(code,1);self.assertIn('synthetic builder boundary',err);self.assertEqual(out,'');self.assertEqual(seen,[{'personal_caddy':self.caddy,'p3_artifacts':self.top/'artifacts'}])


preflight=module('p3_release_verifier_fixture','release-preflight.test.py')
VerificationFixture=type('VerificationFixture',(preflight.VerificationTests,),{n:None for n in dir(preflight.VerificationTests) if n.startswith('test_')})
class ActualVerifier(VerificationFixture):
 def test_source_pins_reached_by_actual_release_verifier(self):
  pins={}
  for name in (*release.P3_NAMES,'zeroos-p3-enroll'):
   p=self.root/'.zeroos-runtime'/name;p.write_text('synthetic '+name);p.chmod(0o700);pins[name]=release.sha(p)
  metadata=self.root/'server/p3ArtifactPins.json';metadata.write_text(json.dumps(pins));inventory_file=self.root/'product-source-inventory.json';hashes=json.loads(inventory_file.read_text());hashes[release.P3_METADATA]=release.sha(metadata);inventory_file.write_text(json.dumps(hashes));self.profile['productInventorySha256']=release.source_inventory_digest(hashes)
  self.seal();self.assertEqual(self.verify()['releaseID'],self.profile['releaseID'])
  preflight.VerificationTests.test_reply_package_binding_survives_actual_release_verification(self)
  (self.root/'.zeroos-runtime/zeroos-p3').write_text('changed');self.seal()
  with self.assertRaisesRegex(ValueError,'P3 executable pin mismatch'):release.verify_release(self.root,self.proof,profile=self.profile)

if __name__=='__main__':unittest.main()
