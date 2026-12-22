import hashlib,json,os,pathlib,sys,tempfile,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
import personal_preview as pp
from unittest import mock

class PreviewTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=pathlib.Path(self.tmp.name).resolve()
  self.identity={'scope':'preview'};self.profile={'schema':1,'address':'127.0.0.1'}
 def test_closed_profile(self):
  self.assertEqual(pp.validate(self.profile,self.identity),self.profile)
  for value in ({}, {**self.profile,'enabled':True},{**self.profile,'address':'0.0.0.0'},{**self.profile,'address':'8.8.8.8'}):
   with self.assertRaises(ValueError):pp.validate(value,self.identity)
  with self.assertRaises(ValueError):pp.validate(self.profile,{'scope':'production'})
 def test_reply_profile_preserves_the_existing_compiled_native_tuple(self):
  import preview_identity as native
  value={'schema':3,'buildVersion':'6911703','identity':{'scope':'preview','namespace':'zeroos-p2-preview-20261031rb3'},'personalPreview':{**self.profile,'personalReplies':True}}
  self.assertEqual(native.validate_profile(value),value)
  self.assertEqual(pp.validate(value['personalPreview'],value['identity']),value['personalPreview'])
  for field,bad in [('buildVersion','6911704'),('identity',{'scope':'preview','namespace':'zeroos-p2-preview-20261025b'})]:
   with self.assertRaises(ValueError):native.validate_profile({**value,field:bad})
 def fixture(self):
  assets=self.root/'personal-dist';assets.mkdir();hashes={}
  for name in ('index.html','personal.js','personal.css'):
   (assets/name).write_text('synthetic '+name);hashes[name]=pp.sha(assets/name)
  inv={'server/index.ts':'a'*64};(self.root/'product-source-inventory.json').write_text(json.dumps(inv))
  marker={**self.profile,'productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':pp.inventory_digest(inv),'assets':hashes}
  (self.root/'personal-preview.json').write_text(json.dumps(marker))
  backend={'personalPreviewSha256':pp.sha(self.root/'personal-preview.json')}
  return marker,backend
 def test_absent_and_unbound_refuse_without_enabling(self):
  self.assertIsNone(pp.select(self.root,self.identity,{}))
  marker,backend=self.fixture()
  with self.assertRaises(ValueError):pp.select(self.root,self.identity,{})
  selected=pp.select(self.root,self.identity,backend)
  self.assertEqual(selected['address'],'127.0.0.1');self.assertEqual(selected['markerSha256'],backend['personalPreviewSha256'])
 def test_reply_capability_is_literal_and_selected_by_package_only(self):
  self.assertEqual(pp.validate({**self.profile,'personalReplies':True},self.identity)['personalReplies'],True)
  for value in (False,1,'true',None,{},[]):
   with self.assertRaises(ValueError):pp.validate({**self.profile,'personalReplies':value},self.identity)
  with self.assertRaises(ValueError):pp.validate({**self.profile,'personalReplies':True},{'scope':'production'})
  self.profile['personalReplies']=True
  marker,backend=self.fixture()
  self.assertIs(pp.select(self.root,self.identity,backend)['personalReplies'],True)
  marker['personalReplies']=False;(self.root/'personal-preview.json').write_text(json.dumps(marker))
  with self.assertRaises(ValueError):pp.select(self.root,self.identity,backend)
  backend['personalPreviewSha256']=pp.sha(self.root/'personal-preview.json')
  with self.assertRaises(ValueError):pp.select(self.root,self.identity,backend)
 def test_asset_inventory_and_profile_drift_refuse(self):
  marker,backend=self.fixture()
  with self.assertRaises(ValueError):pp.select(self.root,{'scope':'production'},backend)
  (self.root/'personal-dist/personal.js').write_text('changed')
  with self.assertRaises(ValueError):pp.select(self.root,self.identity,backend)
 def test_source_binding_drift_refuses(self):
  marker,backend=self.fixture();(self.root/'product-source-inventory.json').write_text('{}')
  with self.assertRaises(ValueError):pp.select(self.root,self.identity,backend)
 def test_real_packaging_unit_pins_binary_and_binds_bundled_assets(self):
  self.profile['personalReplies']=True
  binary=self.root/'input-caddy';binary.write_text('synthetic binary');(self.root/'.zeroos-runtime').mkdir()
  profile={'schema':3,'identity':self.identity,'personalPreview':self.profile,'productCommit':'b'*40,'productTree':'c'*40,'productInventorySha256':'d'*64}
  with self.assertRaises(ValueError):pp.assemble(self.root,profile,binary,mock.Mock())
  self.assertFalse((self.root/'personal-preview.json').exists())
  def bundle():
   (self.root/'personal-dist').mkdir()
   for name in pp.ASSETS:(self.root/'personal-dist'/name).write_text('synthetic '+name)
  with mock.patch.object(pp,'CADDY_SHA',pp.sha(binary)):
   pp.assemble(self.root,profile,binary,bundle)
  self.assertEqual((self.root/'.zeroos-runtime/personal-caddy').read_bytes(),binary.read_bytes())
  marker=json.loads((self.root/'personal-preview.json').read_text());self.assertEqual(marker['productCommit'],profile['productCommit']);self.assertIs(marker['personalReplies'],True)
  self.assertEqual(marker['assets'],{n:pp.sha(self.root/'personal-dist'/n) for n in pp.ASSETS})
 def test_installer_refuses_preview_before_packaging_or_verification_effects(self):
  import native_installation as ni
  pair=self.root/'pair';pair.mkdir();manifest=pair/'paired-build-manifest.json';manifest.write_text('{}')
  profile={'schema':3,'releaseID':'synthetic-preview','productCommit':'a'*40,'productTree':'b'*40,'frontendDigest':'a'*64,'launcherSha256':'d'*64,'controllerIntentsSha256':'e'*64,'productInventorySha256':'f'*64,'buildVersion':'69118','qualifiedInventorySha256':'1'*64,'frontendHelperSha256':'2'*64,'identity':{'schema':1,'mode':'production-required','scope':'preview','account':'synthetic','uid':os.getuid(),'home':'/synthetic','namespace':'zeroos-p2-preview-test'},'personalPreview':self.profile}
  import desktop_release
  self.assertEqual(desktop_release.validate_profile(profile),profile)
  with mock.patch('desktop_release.load_profile',return_value=profile),mock.patch.object(ni,'layout_profile',side_effect=AssertionError('must refuse before layout')):
   with self.assertRaisesRegex(ni.InstallationError,'Personal preview is never installed'):
    ni.prepare(pair,'unused','unused',self.root/'output',matched_manifest_sha=ni.sha(manifest))
  self.assertFalse((self.root/'output').exists())
  value=dict(schema=1,layout='application-support',releaseID='synthetic-preview',frontendDigest='a'*64,releaseProfile=profile,installationProfile={},runtimeInventorySha256='b'*64,apps={app:{} for app in ni.APPS},matchedManifestSha256='c'*64,sourceBinding={})
  manifest=pair/'installation-package.json';manifest.write_text(json.dumps(value))
  original_regular=ni.regular
  def verify_boundary(file):
   if pathlib.Path(file).name=='release-inventory.json':raise AssertionError('preview must refuse before release inventory verification')
   return original_regular(file)
  with mock.patch.object(ni,'regular',side_effect=verify_boundary):
   with self.assertRaisesRegex(ni.InstallationError,'Personal preview is never installed'):
    ni.verify_package(pair,ni.sha(manifest))
 def test_packaging_and_runtime_caddy_pin_are_identical(self):
  source=(pathlib.Path(__file__).resolve().parent.parent/'server/privateTransport.ts').read_text()
  self.assertIn("CADDY_MAC_ARM64_SHA256='"+pp.CADDY_SHA+"'",source)

if __name__=='__main__':unittest.main()
