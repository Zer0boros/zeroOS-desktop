"""RB3 phone (the lead's call, AppArchitect, 21:57 CET): dedicated unit tests for the schema-3 check in
release_preflight.installed_release (Q6, dcfc235): the runtime's pinned identity-build.json must be exactly the shipped
profile's identity, and a difference refuses BEFORE post-use release verification runs.

Synthetic topology only (the release-preflight.test.py InstalledTests fixture, reused without re-running its tests).
Never inspects installed apps, ~/.zeroos or any Owner root.
"""
import hashlib,importlib.util,json,os,unittest
from pathlib import Path
from unittest import mock
import desktop_release as release

_spec=importlib.util.spec_from_file_location('release_preflight_fixtures',Path(__file__).with_name('release-preflight.test.py'))
_fixtures=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(_fixtures)
# The fixture's own test methods are disabled here; they keep running in release-preflight.test.py.
Fixture=type('Fixture',(_fixtures.InstalledTests,),{n:None for n in dir(_fixtures.InstalledTests) if n.startswith('test_')})

WORKSPACE='zeroos-qualification'
DIFFERS='Installed Identity policy differs from profile'

class InstalledReleaseSchema3Tests(Fixture):
 def schema3(self,on_disk=None,*,marker=True):
  """Make the synthetic release a schema-3 production package. on_disk is what identity-build.json pins (default: the profile's)."""
  self.policy={'schema':1,'mode':'production-required','scope':'production','account':'synthetic','uid':os.getuid(),
               'home':str(self.parent/'home'),'namespace':None,'workspace':WORKSPACE}
  closure=self.root/'qualified-input-inventory.json';closure.write_text('{}')
  self.profile.update(schema=3,identity=self.policy,qualifiedInventorySha256=release.sha(closure),frontendHelperSha256=release.sha(self.root/'assets/helper'))
  backend=json.loads((self.root/'backend-release.json').read_text())
  if marker:
   raw=json.dumps(self.policy if on_disk is None else on_disk).encode();(self.root/'identity-build.json').write_bytes(raw)
   backend['identityPolicySha256']=hashlib.sha256(raw).hexdigest()
  (self.root/'backend-release.json').write_text(json.dumps(backend))
  return self.install_fixture()

 def refuses_before_verification(self,home,apps,message=DIFFERS):
  import release_preflight as p
  with mock.patch.object(p.desktop_release,'verify_release',side_effect=AssertionError('post-use verification reached')) as verify:
   with self.assertRaisesRegex(ValueError,message):p.installed_release(home,apps)
  verify.assert_not_called()

 def test_positive_matching_identity_passes_actual_verification(self):
  import release_preflight as p
  home,apps=self.schema3()
  calls=[]
  real=p.desktop_release.verify_release
  with mock.patch.object(p.desktop_release,'verify_release',side_effect=lambda *a,**k:calls.append(1) or real(*a,**k)):
   result,verified,runtime=p.installed_release(home,apps)
  self.assertEqual(result['status'],'PASS');self.assertEqual(result['releaseID'],'synthetic-release');self.assertEqual(calls,[1])
  self.assertEqual(runtime,self.root)
  self.assertFalse((home/'.zeroos').exists(),'installed_release never creates or reads ~/.zeroos')

 def test_negative_other_workspace_refuses_before_verification(self):
  home,apps=self.schema3({**self.policy_template(),'workspace':'zeroos-other'})
  self.refuses_before_verification(home,apps)

 def test_negative_account_uid_or_home_differ_refuse(self):
  for change in ({'account':'other'},{'uid':os.getuid()+1},{'home':'/synthetic-other-home'}):
   with self.subTest(change=change):
    self.setUp_again()
    home,apps=self.schema3({**self.policy_template(),**change})
    self.refuses_before_verification(home,apps)

 def test_negative_preview_policy_on_disk_refuses(self):
  preview={k:v for k,v in self.policy_template().items() if k!='workspace'}
  preview.update(scope='preview',namespace='zeroos-p2-preview-synthetic')
  home,apps=self.schema3(preview)
  self.refuses_before_verification(home,apps)

 def test_negative_unpinned_identity_refuses(self):
  # No identity-build.json and no identityPolicySha256: the runtime pins no policy, which is not the profile's identity.
  home,apps=self.schema3(marker=False)
  self.refuses_before_verification(home,apps)

 def test_negative_marker_bytes_changed_refuse(self):
  home,apps=self.schema3()
  # Equal JSON value, different bytes: the pinned digest no longer matches (identity_selection.policy refuses).
  (self.root/'identity-build.json').write_text(json.dumps(self.policy,indent=1))
  import release_preflight as p
  with mock.patch.object(p.desktop_release,'verify_release',side_effect=AssertionError('post-use verification reached')) as verify:
   with self.assertRaises(ValueError):p.installed_release(home,apps)
  verify.assert_not_called()

 # helpers
 def policy_template(self):
  return {'schema':1,'mode':'production-required','scope':'production','account':'synthetic','uid':os.getuid(),
          'home':str(self.parent/'home'),'namespace':None,'workspace':WORKSPACE}
 def setUp_again(self):
  self.doCleanups();self.setUp()

if __name__=='__main__':unittest.main()
