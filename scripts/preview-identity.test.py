import importlib.util,json,pathlib,plistlib,sys,tempfile,types,unittest
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import preview_identity as p
import key_helper_pin as frozen
ROOT=pathlib.Path(__file__).resolve().parents[1]
class PreviewTests(unittest.TestCase):
 def test_closed_profile(self):
  good={'schema':3,'buildVersion':'6911703','identity':{'scope':'preview','namespace':p.NAMESPACE}}
  self.assertEqual(p.validate_profile(good),good)
  for bad in [dict(good,buildVersion='6911701'),dict(good,identity={'scope':'preview','namespace':'zeroos-p2-preview-20261024a'}),dict(good,buildVersion='69118'),dict(good,identity={'scope':'production','namespace':p.NAMESPACE}),dict(good,identity={'scope':'preview','namespace':'zeroos-qualification'})]:
   with self.assertRaises(ValueError):p.validate_profile(bad)
 def test_previous_preview_refused(self):
  self.assertEqual(p.MARKER,'preview20261031rb3')
  self.assertEqual(p.NAMESPACE,'zeroos-p2-preview-20261031rb3')
  self.assertEqual(p.SERVICE,'local.zeroos.zer0.pairing.preview20261031rb3.v3')
  self.assertEqual(p.ACCOUNT,'zer0-preview20261031rb3-v1')
  for identifier in ['local.zeroos.zer0.preview20261024a','local.zeroos.controller.preview20261024a','local.zeroos.zer0.keyhelper.preview20261024a']:
   with self.assertRaises(ValueError):p.requirement(identifier)
  with self.assertRaises(ValueError):p.validate_profile({'schema':3,'buildVersion':'6911701','identity':{'scope':'preview','namespace':'zeroos-p2-preview-20261024a'}})
 def test_used_preview_refused_independently(self):
  good={'schema':3,'buildVersion':'6911703','identity':{'scope':'preview','namespace':'zeroos-p2-preview-20261031rb3'}}
  self.assertEqual(p.validate_profile(good),good)
  for bad in [dict(good,buildVersion='6911702'),dict(good,identity={'scope':'preview','namespace':'zeroos-p2-preview-20261025b'})]:
   with self.subTest(profile=bad),self.assertRaises(ValueError):p.validate_profile(bad)
  for identifier in ['local.zeroos.zer0.preview20261025b','local.zeroos.controller.preview20261025b','local.zeroos.zer0.keyhelper.preview20261025b']:
   with self.subTest(identifier=identifier),self.assertRaises(ValueError):p.requirement(identifier)
 def test_swift_bindings_match_packaging(self):
  import re
  profile=(ROOT/'native/zer0/PreviewProfile.swift').read_text()
  for field,value in {'namespace':p.NAMESPACE,'marker':p.MARKER,'viewer':p.APPS['ZER0.app'],'controller':p.APPS['zeroOS.app'],'helper':p.HELPER,'certificate':p.CERT}.items():
   self.assertIn(value,re.findall(r'static let '+field+r' = "([^"\n]+)"',profile),field)
  self.assertEqual(re.findall(r'CFBundleVersion.*?([0-9]{7})',profile),[p.BUILD,p.BUILD])
  helper=(ROOT/'native/zer0-key-helper/KeyHelperPolicy.swift').read_text()
  for field,value in {'helperIdentifier':p.HELPER,'service':p.SERVICE,'certificateSHA1':p.CERT}.items():
   self.assertIn(value,re.findall(r'static let '+field+r' = "([^"\n]+)"',helper),field)
  self.assertIn((p.APPS['ZER0.app'],p.ACCOUNT),re.findall(r'\("([^"]+)", "([^"]+)", true\)',helper))
  self.assertEqual(re.findall(r'CFBundleVersion.*?([0-9]{7})',helper),[p.BUILD])
  # Pin the actual requirement lines, including exact operator and terminating quote.
  requirement=r'info [CFBundleVersion] = \"'+p.BUILD+r'\"'
  client_line=next(line.strip() for line in profile.splitlines() if line.strip().startswith('let text='))
  helper_line=next(line.strip() for line in helper.splitlines() if line.strip().startswith('return "identifier') and 'CFBundleVersion' in line)
  self.assertIn(requirement,client_line,'client exact build requirement')
  self.assertIn(requirement,helper_line,'helper exact build requirement')
  self.assertIn(r'info [ZeroOSPreviewIdentity] = \"'+p.MARKER+r'\"',helper_line,'helper exact marker requirement')
  browser=(ROOT/'native/zeroos/PreviewBrowserProfile.swift').read_text()
  marker_line=next(line.strip() for line in browser.splitlines() if line.strip().startswith('let expected='))
  self.assertEqual(marker_line,r'let expected=Data("{\"profile\":\"'+p.MARKER+r'\",\"version\":1}\n".utf8)','browser complete marker bytes')
 def test_distinct_identities(self):
  from local_signing import APPLICATIONS
  self.assertFalse(set(p.APPS.values()) & set(APPLICATIONS.values()))
  self.assertNotEqual(p.HELPER,frozen.IDENTIFIER)
  with self.assertRaises(ValueError):p.requirement(frozen.IDENTIFIER)
  with self.assertRaises(ValueError):p.bundle_info({'CFBundleVersion':'6911703'},'ZER0.app')
 def test_helper_profile_drift_refuses_before_signature(self):
  with tempfile.TemporaryDirectory() as tmp:
   artifact=pathlib.Path(tmp)
   binary=artifact/'zer0-key-helper';binary.write_bytes(b'synthetic');binary.chmod(0o700)
   for marker in ['preview20261025b','preview20261026p5','preview20261030rb']:
    (artifact/'preview-helper.json').write_text(json.dumps({'schema':1,'profile':marker,'sha256':p.digest(binary),'cdhash':'b'*40,'sourceHashes':p.source_hashes(ROOT)}))
    with self.subTest(marker=marker),patch.object(frozen,'code_signature',side_effect=AssertionError('signature must not run')),self.assertRaisesRegex(ValueError,'source/profile differs'):
     p.helper_info(artifact,ROOT)
 def test_bundle_build_refusal_with_complete_pin(self):
  pin={'profile':p.MARKER,'cdhash':'a'*40}
  for name in p.APPS:
   for build in ['69117','6911702','6911704',6911703,'6911703 ']:
    with self.subTest(app=name,build=build),self.assertRaisesRegex(ValueError,'bundle profile mismatch'):
     p.bundle_info({'CFBundleVersion':build},name,pin)
   self.assertEqual(p.bundle_info({'CFBundleVersion':p.BUILD},name,pin)['CFBundleIdentifier'],p.APPS[name])
 def test_seal_target_drift_refuses_before_signer(self):
  with tempfile.TemporaryDirectory() as tmp:
   pair=pathlib.Path(tmp).resolve()
   manifest={'releaseProfile':{'schema':3,'buildVersion':p.BUILD,'identity':{'scope':'preview','namespace':p.NAMESPACE}},'previewHelper':{'profile':p.MARKER,'sourceHashes':p.source_hashes(ROOT)}}
   (pair/'paired-build-manifest.json').write_text(json.dumps(manifest))
   infos={name:{'CFBundleIdentifier':identifier,'CFBundleVersion':p.BUILD,'ZeroOSPreviewIdentity':p.MARKER,'ZeroOSIdentity':{'scope':'preview','namespace':p.NAMESPACE}} for name,identifier in p.APPS.items()}
   def write_infos():
    for name,info in infos.items():
     contents=pair/name/'Contents';contents.mkdir(parents=True,exist_ok=True);(contents/'Info.plist').write_bytes(plistlib.dumps(info))
   signer=types.SimpleNamespace(public={'certificateSHA1':p.CERT},recheck=lambda:(_ for _ in ()).throw(AssertionError('SIGNER FRONTIER')))
   write_infos()
   with patch.object(p,'verify_embedded'),patch.object(p.subprocess,'run',side_effect=AssertionError('subprocess forbidden')):
    with self.assertRaisesRegex(AssertionError,'SIGNER FRONTIER'):p.seal_pair(pair,signer)
    for name in p.APPS:
     for field,value,error in [('CFBundleIdentifier','local.zeroos.zer0.preview20261025b','non-preview signing target'),('CFBundleVersion','6911702','non-preview signing target'),('ZeroOSPreviewIdentity','preview20261025b','non-preview signing target'),('ZeroOSIdentity',{'scope':'preview','namespace':'zeroos-p2-preview-20261025b'},'Preview storage differs'),('ZeroOSIdentity',{'scope':'production','namespace':p.NAMESPACE},'Preview storage differs')]:
      original=infos[name][field];infos[name][field]=value;write_infos()
      with self.subTest(app=name,field=field,value=value),self.assertRaisesRegex(ValueError,error):p.seal_pair(pair,signer)
      infos[name][field]=original;write_infos()
 def test_frozen_pin(self):
  pin=frozen.committed_pin(ROOT)
  self.assertEqual(pin['sha256'],'2b8a68124c7bbabddca68c81ce9168c1617c0f907b3b6158a6658b88fa23511e')
  self.assertEqual(pin['cdhash'],'4f7ad16859fd7a2d79b97ab749cd90d3d268ca00')
 def test_artifact_binding_and_wrong_helper(self):
  with tempfile.TemporaryDirectory()as tmp:
   root=pathlib.Path(tmp);binary=root/'zer0-key-helper';binary.write_bytes(b'synthetic signed bytes');binary.chmod(0o700)
   pin={'schema':1,'profile':p.MARKER,'sha256':p.digest(binary),'cdhash':'a'*40,'sourceHashes':p.source_hashes(ROOT)}
   proof=root/'preview-helper.json';proof.write_text(json.dumps(pin))
   with patch.object(frozen,'code_signature',return_value={'identifier':p.HELPER,'cdhash':'a'*40,'flags':65536}):
    self.assertEqual(p.helper_info(root,ROOT,verify_signature=False),pin)
    pin['sourceHashes']={};proof.write_text(json.dumps(pin))
    with self.assertRaises(ValueError):p.helper_info(root,ROOT,verify_signature=False)
   pin['sourceHashes']=p.source_hashes(ROOT);proof.write_text(json.dumps(pin))
   with patch.object(frozen,'code_signature',return_value={'identifier':frozen.IDENTIFIER,'cdhash':'a'*40,'flags':65536}):
    with self.assertRaises(ValueError):p.helper_info(root,ROOT,verify_signature=False)
 def test_real_builder_refuses_missing_preview_helper_before_assembly(self):
  spec=importlib.util.spec_from_file_location('builder',ROOT/'native/zeroos/build-paired.py');b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)
  profile={'schema':3,'buildVersion':'6911703','identity':{'scope':'preview','namespace':p.NAMESPACE}}
  with patch.object(b,'load_profile',return_value=profile),patch.object(b,'verify_product_source',side_effect=AssertionError('must refuse before assembly')):
   with self.assertRaisesRegex(ValueError,'separately signed'):b.build_matched('/unused','/private/tmp/not-created-preview','/unused')
   with self.assertRaisesRegex(ValueError,'forbidden'):
    with patch.object(b,'load_profile',return_value={'schema':2}):b.build_matched('/unused','/unused','/unused',preview_helper='/unused')
 def test_strict_designated_requirement_passes_and_weak_refuses(self):
  import subprocess
  strong='designated => '+p.requirement(p.HELPER)+'\n'
  for text,accepted in [(strong,True),('designated => anchor trusted\n',False),('',False)]:
   with patch.object(p.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'',text)):
    if accepted:p.verify_requirement('/synthetic/helper',p.HELPER)
    else:
     with self.assertRaises(ValueError):p.verify_requirement('/synthetic/helper',p.HELPER)
 def test_weak_helper_designated_requirement_refuses(self):
  import subprocess
  with tempfile.TemporaryDirectory()as tmp:
   root=pathlib.Path(tmp);binary=root/'zer0-key-helper';binary.write_bytes(b'synthetic signed bytes');binary.chmod(0o700)
   pin={'schema':1,'profile':p.MARKER,'sha256':p.digest(binary),'cdhash':'a'*40,'sourceHashes':p.source_hashes(ROOT)}
   (root/'preview-helper.json').write_text(json.dumps(pin))
   with patch.object(frozen,'code_signature',return_value={'identifier':p.HELPER,'cdhash':'a'*40,'flags':65536}),patch.object(p.subprocess,'run',return_value=subprocess.CompletedProcess([],0,'','designated => anchor trusted\n')):
    with self.assertRaisesRegex(ValueError,'designated requirement'):p.helper_info(root,ROOT)
 def test_actual_postseal_dispatch_uses_only_selected_verifier(self):
  import ast,types
  tree=ast.parse((ROOT/'native/zeroos/build-paired.py').read_text())
  # build_matched's app-building portion (shared with the stage-4 frozen-release path) holds the post-seal branch.
  function=next(n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name=='_matched_apps')
  # Execute the exact production post-seal branch, not a copied implementation.
  branch=next(n for n in ast.walk(function)if isinstance(n,ast.If)and isinstance(n.test,ast.Name)and n.test.id=='preview'and 'verify_embedded' in ast.unparse(n)and 'verify_app_helper' in ast.unparse(n))
  code=compile(ast.fix_missing_locations(ast.Module(body=[branch],type_ignores=[])),'actual-build-postseal','exec')
  for mode in [False,True]:
   calls=[]
   scope={'preview':mode,'preview_pin':'preview-pin','output':pathlib.Path('/synthetic'),'ROOT':ROOT,
    'preview_identity':types.SimpleNamespace(verify_embedded=lambda app,pin:calls.append(('preview',pin))),
    'key_helper_pin':types.SimpleNamespace(committed_pin=lambda root:'installed-pin',verify_app_helper=lambda app,pin,**kw:calls.append(('installed',pin)))}
   exec(code,scope)
   self.assertEqual(calls,[('preview','preview-pin')]if mode else [('installed','installed-pin')])
if __name__=='__main__':unittest.main()
