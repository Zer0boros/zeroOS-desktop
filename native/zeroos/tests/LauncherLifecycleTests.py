"""Existing launcher lifecycle qualification using injected I/O/time/children only."""
import io,os,sys,tempfile,unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'scripts'))
import launcher
class LifecycleTests(unittest.TestCase):
 def test_opt_in_flag_refuses_other_profiles_without_main(self):
  for args in [['--start-zeroos'],['--profile','development','--start-zeroos'],['--profile','packaged-backend','--start-zeroos']]:
   with mock.patch.object(launcher,'main',side_effect=AssertionError('unexpected main')):
    with self.assertRaises(SystemExit) as stopped:launcher.cli(args)
    self.assertEqual(stopped.exception.code,2)
 def test_packaged_handoff_requires_both_owned_api_and_frontend_identity(self):
  for owned,matching in [(False,True),(True,False),(True,True)]:
   reads=[]
   def request(*args,**kw):reads.append('api');return {'ok':True,'service':'zeroos-supervisor-api','launcherSessionValid':owned}
   def frontend(*a,**kw):reads.append('frontend');return matching
   with mock.patch.object(launcher,'request',side_effect=request),mock.patch.object(launcher,'frontend_ready',side_effect=frontend),mock.patch.object(launcher,'wait_ready',side_effect=lambda check,*a,**kw:check()),mock.patch.object(launcher,'capture_event'),mock.patch.object(launcher.subprocess,'Popen',side_effect=AssertionError('browser/service execution')):
    self.assertEqual(launcher.handoff_browser_when_ready([],Path('/fixture'),browser_handoff=False,profile='packaged-desktop',frontend={}),owned and matching)
   self.assertEqual(reads,['api','frontend'] if owned else ['api'])
 def test_graceful_stop_waits_for_verified_off_and_preserves_recovery(self):
  for first in ['starting','ready','active','recovery','startup_failed']:
   states=iter([first,'stopping','off']);requests=[]
   def request(path,method='GET',**kw):
    requests.append((path,method))
    # The owned /health carries the completed-stop proof once the requested stop reached OFF (REVIEW2 H1).
    if path=='/health':return {'service':'zeroos-supervisor-api','launcherSessionValid':True,'lifecycle':'off','shutdownComplete':True}
    return {'lifecycle':'stopping'} if method=='POST' else {'lifecycle':next(states)}
   with mock.patch.object(launcher,'owned_api',return_value=True),mock.patch.object(launcher,'request',side_effect=request),mock.patch.object(launcher.time,'sleep'):
    self.assertTrue(launcher.graceful_stop())
   self.assertEqual(requests.count(('/lifecycle/stop','POST')),1)
   self.assertEqual(requests[-2:],[('/lifecycle/status','GET'),('/health','GET')])
 def test_unknown_timeout_and_dead_api_are_not_verified_off(self):
  with mock.patch.object(launcher,'owned_api',return_value=True),mock.patch.object(launcher,'request',return_value={}) as request,mock.patch.object(launcher.time,'monotonic',side_effect=[0,0,90]),mock.patch.object(launcher.time,'sleep'),mock.patch.object(launcher,'log'),mock.patch.object(launcher,'capture_event'):
   self.assertFalse(launcher.graceful_stop());self.assertEqual(request.call_count,1)
  child=mock.Mock();child.poll.return_value=1
  with mock.patch.object(launcher,'request',side_effect=AssertionError('dead API cannot prove OFF')):self.assertFalse(launcher.graceful_stop(child))
 def test_unexpected_owned_child_exit_preserves_cleanup_and_failure(self):
  with tempfile.TemporaryDirectory() as t:
   root=Path(t);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('// fixture');before=Path.cwd();children=[];cleaned=[];started=[]
   def spawn(*a,**kw):
    child=mock.Mock(pid=70000+len(children),stdout=io.BytesIO(b'fixture'));child.poll.return_value=None;children.append(child);return child
   def requested_start():
    started.append('once');children[-1].poll.return_value=1;return 'starting'
   try:
    with mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/node'),mock.patch.object(launcher,'resolve_frontend',return_value={'helper':root/'helper','manifest':root/'manifest','digest':'a'*64}),mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/observer','b'*64)),mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn),mock.patch.object(launcher,'handoff_browser_when_ready',return_value=True),mock.patch.object(launcher,'start_zeroos_once',side_effect=requested_start),mock.patch.object(launcher,'cleanup_owned_processes',side_effect=lambda owned:cleaned.extend(owned) or True),mock.patch.object(launcher,'log'):
     self.assertEqual(launcher.main(profile='packaged-desktop',browser_handoff=False,start_zeroos=True),1)
    self.assertEqual(len(children),2);self.assertEqual(started,['once']);self.assertEqual(cleaned,children)
   finally:launcher.requested_exit=False;os.chdir(before)
if __name__=='__main__':unittest.main()
