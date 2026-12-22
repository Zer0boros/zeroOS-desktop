import pathlib,sys,unittest,os
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
import desktop_release as d
class Profiles(unittest.TestCase):
 def test_required_profile_is_closed_and_does_not_change_qualification(self):
  p={'schema':3,'releaseID':'synthetic-required','productCommit':'a'*40,'productTree':'b'*40,'frontendDigest':'c'*64,'launcherSha256':'d'*64,'controllerIntentsSha256':'e'*64,'productInventorySha256':'f'*64,'buildVersion':'69118','qualifiedInventorySha256':'1'*64,'frontendHelperSha256':'2'*64,'identity':{'schema':1,'mode':'production-required','scope':'preview','account':'synthetic','uid':os.getuid(),'home':'/synthetic','namespace':'zeroos-p2-preview-test'}}
  self.assertEqual(d.validate_profile(p),p)
  selected={**p,'personalPreview':{'schema':1,'address':'127.0.0.1'}}
  self.assertEqual(d.validate_profile(selected),selected)
  self.assertEqual(d.native_identity_policy(selected['identity']),d.native_identity_policy(p['identity']))
  with self.assertRaises(ValueError):d.validate_profile({**selected,'identity':{**p['identity'],'scope':'production','namespace':None}})
  with self.assertRaises(ValueError):d.validate_profile({**p,'identity':{**p['identity'],'namespace':'../escape'}})
  with self.assertRaises(ValueError):d.validate_profile({**p,'qualification':{}})
 def test_production_policy_round_trips_property_list_without_null(self):
  import plistlib
  # B1 (FROZEN v2): production carries identity.workspace; it reaches the native property list unchanged.
  p={'schema':1,'mode':'production-required','scope':'production','account':'synthetic','uid':os.getuid(),'home':'/synthetic','namespace':None,'workspace':'zeroos-qualification'}
  native=d.native_identity_policy(p)
  self.assertEqual(plistlib.loads(plistlib.dumps(native)),native);self.assertEqual(native['namespace'],'');self.assertEqual(native['workspace'],'zeroos-qualification')
  with self.assertRaises(ValueError):d.native_identity_policy({k:v for k,v in p.items() if k!='workspace'})
if __name__=='__main__':unittest.main()
