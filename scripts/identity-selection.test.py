import importlib.util,json,os,pathlib,tempfile,unittest,sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
class SelectionTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.base=pathlib.Path(self.temp.name).resolve();self.home=self.base/'home';self.home.mkdir();self.release=self.base/'release';self.release.mkdir();self.account={'uid':os.getuid(),'username':'synthetic','home':str(self.home)}
 def module(self):
  p=pathlib.Path(__file__).with_name('identity_selection.py');self.assertTrue(p.exists(),'required production selection is missing');spec=importlib.util.spec_from_file_location('identity_selection',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
 def policy(self,scope='preview'):
  m=self.module();v={'schema':1,'mode':'production-required','scope':scope,'account':self.account['username'],'uid':self.account['uid'],'home':self.account['home'],'namespace':'zeroos-p2-preview-test' if scope=='preview' else None};raw=json.dumps(v).encode();(self.release/'identity-build.json').write_bytes(raw);import hashlib
  (self.release/'backend-release.json').write_text(json.dumps({'identityPolicySha256':hashlib.sha256(raw).hexdigest()}));return m,v
 def fixture(self,scope='preview'):
  m,p=self.policy(scope);base=self.home/p['namespace'] if scope=='preview' else self.home;base.mkdir(exist_ok=True);config=base/'.zeroos';config.mkdir();root=base/'data';root.mkdir();(config/'config.json').write_text(json.dumps({'dataRoot':str(root),'layoutVersion':1}));return m,base,config,root
 def test_preview_uses_current_account_and_never_normal_config(self):
  m,base,config,root=self.fixture();(self.home/'.zeroos').mkdir();(self.home/'.zeroos/config.json').write_text('canonical sentinel, must not read')
  selected=m.select(self.release,account=self.account);self.assertEqual(selected['root'],str(root));self.assertEqual(selected['configurationDirectory'],str(config));self.assertEqual(selected['mode'],'production-required');self.assertFalse((root/'identity').exists())
 def test_missing_required_marker_never_disables(self):
  m,p=self.policy();(self.release/'identity-build.json').unlink()
  with self.assertRaises(ValueError):m.select(self.release,account=self.account)
 def test_missing_config_never_defaults(self):
  m,base,config,root=self.fixture();(config/'config.json').unlink()
  with self.assertRaises((ValueError,OSError)):m.select(self.release,account=self.account)
 def test_preview_cannot_select_canonical_root(self):
  m,base,config,root=self.fixture();(config/'config.json').write_text(json.dumps({'dataRoot':str(self.home/'ZeroOS'),'layoutVersion':1}))
  with self.assertRaises(ValueError):m.select(self.release,account=self.account)
 def test_account_and_symlink_drift_refuse(self):
  m,base,config,root=self.fixture()
  with self.assertRaises(ValueError):m.select(self.release,account={**self.account,'username':'other'})
  (config/'config.json').rename(config/'saved');(config/'config.json').symlink_to(config/'saved')
  with self.assertRaises(ValueError):m.select(self.release,account=self.account)
 def test_explicit_legacy_and_qualification_are_distinct(self):
  m=self.module();self.assertEqual(m.select(self.release,account=self.account)['mode'],'legacy-disabled')
  (self.release/'identity-build.json').write_text('{}')
  with self.assertRaises(ValueError):m.select(self.release,account=self.account)
 def test_verified_personal_profile_flows_through_real_selector(self):
  import personal_preview as pp
  m,base,config,root=self.fixture();assets=self.release/'personal-dist';assets.mkdir()
  for name in pp.ASSETS:(assets/name).write_text('synthetic '+name)
  inventory={'server/index.ts':'a'*64};(self.release/'product-source-inventory.json').write_text(json.dumps(inventory))
  profile={'schema':1,'address':'127.0.0.1','productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':pp.inventory_digest(inventory),'assets':{n:pp.sha(assets/n) for n in pp.ASSETS}}
  marker=self.release/'personal-preview.json';marker.write_text(json.dumps(profile))
  backend=json.loads((self.release/'backend-release.json').read_text());backend['personalPreviewSha256']=pp.sha(marker);(self.release/'backend-release.json').write_text(json.dumps(backend))
  selected=m.select(self.release,account=self.account)
  self.assertEqual(selected['personalPreview']['markerSha256'],backend['personalPreviewSha256']);self.assertEqual(selected['personalPreview']['release'],str(self.release))
  self.assertFalse((root/'identity').exists(),'selection must never initialize')
  self.assertEqual(m.select_stopped_recovery(self.release,account=self.account)['personalPreview'],selected['personalPreview'])
  marker.write_text('{}')
  with self.assertRaises(ValueError):m.select(self.release,account=self.account)
 def test_interrupted_layout_fence_is_only_available_to_stopped_recovery(self):
  m,base,config,root=self.fixture()
  (config/'config.json').write_text(json.dumps({'dataRoot':str(root),'layoutVersion':2}))
  with self.assertRaises((ValueError,OSError)):m.select(self.release,account=self.account)
  selected=m.select_stopped_recovery(self.release,account=self.account)
  self.assertEqual(selected['root'],str(root));self.assertEqual(selected['configurationDirectory'],str(config))
  with self.assertRaises(ValueError):m.select_stopped_recovery(self.release,account={**self.account,'username':'other'})
  (config/'config.json').write_text(json.dumps({'dataRoot':str(self.home/'canonical'),'layoutVersion':2}))
  with self.assertRaises(ValueError):m.select_stopped_recovery(self.release,account=self.account)
if __name__=='__main__':unittest.main()
