"""Run19 pure bounded caller tests: no sockets, services or real roots."""
import sys,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent))
import launcher
class StartupSelection(unittest.TestCase):
 def test_only_explicit_disabled_allows_legacy_start(self):
  for value in [{},None,[],{'ok':True},{'ok':True,'data':{'state':'disabled'}},{'ok':True,'data':{'status':'unavailable','state':'unreadable'}},{'ok':False,'data':{'status':'unavailable','state':'disabled'}}]:
   with self.subTest(value=value),patch.object(launcher,'request',return_value=value):self.assertFalse(launcher.identity_explicitly_disabled())
  with patch.object(launcher,'request',return_value={'ok':True,'data':{'status':'unavailable','state':'disabled'}}):self.assertTrue(launcher.identity_explicitly_disabled())
 def test_summary_requires_positive_ownership_and_known_lifecycle(self):
  good={'ok':True,'service':'zeroos-supervisor-api','launcherSessionValid':True,'lifecycle':'ready','runtime':{'loaded':True},'shutdownCompletedAt':123,'bootStages':[]}
  for change in [{'ok':False},{'service':'foreign'},{'launcherSessionValid':False},{'launcherSessionValid':'true'},{'lifecycle':'invented'},{'lifecycle':None},{'lifecycle':[] }]:
   with self.subTest(change=change),patch.object(launcher,'request',return_value={**good,**change}):self.assertEqual(launcher.owned_lifecycle_summary(),{})
  with patch.object(launcher,'request',return_value=good):self.assertEqual(launcher.owned_lifecycle_summary(),{'lifecycle':'ready','shutdownComplete':False})
 def test_only_exact_owned_marked_off_is_shutdown_complete(self):
  for lifecycle in ['off','ready','recovery','stopping']:
   for marker in [None,False,True,'true',1]:
    health={'ok':True,'service':'zeroos-supervisor-api','launcherSessionValid':True,'lifecycle':lifecycle,'shutdownComplete':marker}
    with self.subTest(lifecycle=lifecycle,marker=marker),patch.object(launcher,'request',return_value=health):
     self.assertEqual(launcher.owned_lifecycle_summary()['shutdownComplete'],lifecycle=='off' and marker is True)
 def test_summary_never_fabricates_native_detailed_stages(self):
  from controller_startup import project
  for lifecycle in ['off','starting','ready','active','recovery']:
   result=project({'lifecycle':lifecycle},1)
   self.assertIsNone(result['stages']);self.assertIsNone(result['lifecycle'])
if __name__=='__main__':unittest.main()
