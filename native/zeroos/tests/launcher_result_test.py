"""Owned startup result: real launcher flow, synthetic children/files only."""
import io, os, sys, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
import launcher, raw_log_retention

class LauncherResultTests(unittest.TestCase):
 def attempt(self, *, cleanup=True, scenario='failure', native=True, settlement=None):
  before=Path.cwd(); children=[]; outcomes=[]
  original_settle=raw_log_retention.RawLogAttempt.settle
  def settle(attempt,outcome):
   outcomes.append(outcome); result=original_settle(attempt,outcome)
   return result if settlement is None else SimpleNamespace(settled=settlement[0],capture_complete=settlement[1])
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary); (root/'node_modules/tsx/dist').mkdir(parents=True)
   (root/'node_modules/tsx/dist/loader.mjs').write_text('// synthetic')
   def spawn(*args,**kwargs):
    if scenario=='partial' and children: raise OSError('synthetic spawn refusal')
    child=mock.Mock(pid=71000+len(children),stdout=io.BytesIO(b'fixture\n'))
    child.poll.return_value=None;children.append(child);return child
   def handoff(*args,**kwargs):
    if scenario=='post': return True
    if scenario=='cancel': launcher.requested_exit=True
    raise RuntimeError('synthetic readiness refusal')
   try:
    with mock.patch.object(raw_log_retention.RawLogAttempt,'settle',settle),mock.patch('pwd.getpwuid',return_value=SimpleNamespace(pw_dir=str(root/'synthetic-home'))),mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/synthetic/node'),mock.patch.object(launcher,'resolve_frontend',return_value={'helper':root/'helper','manifest':root/'manifest','digest':'a'*64}),mock.patch.object(launcher,'packaged_tool_environment',return_value={'ZEROOS_RECOVERY_OBSERVER_PATH':'/synthetic/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'b'*64}) as tools,mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn),mock.patch.object(launcher,'ControllerIntents',return_value=SimpleNamespace(deadline=None)),mock.patch.object(launcher.ControllerStartupPublisher,'from_stderr',return_value=None),mock.patch.object(launcher,'handoff_browser_when_ready',side_effect=handoff),mock.patch.object(launcher,'start_zeroos_once',side_effect=RuntimeError('synthetic post-handoff failure')),mock.patch.object(launcher,'cleanup_owned_processes',side_effect=(cleanup if isinstance(cleanup,Exception) else None),return_value=cleanup) as clean,mock.patch.object(launcher,'open_browser',side_effect=AssertionError('no browser')),mock.patch.object(launcher,'log') as logs:
     code=launcher.main(profile='packaged-desktop',browser_handoff=False,start_zeroos=True,controller_intents=native)
     tools.assert_called_once_with(root/'.zeroos-runtime','/synthetic/node',None)
     self.assertTrue(children, str(logs.call_args_list))
     clean.assert_called_once_with(children)
     self.assertNotIn('success',outcomes)
     return code
   finally: launcher.requested_exit=False;launcher.controller_output=False;os.chdir(before)
 def test_clean_failed_start_has_distinct_nonzero_result(self):
  self.assertEqual(self.attempt(),20)
 def test_missing_cleanup_proof_keeps_generic_failure(self):
  for result in [False,None,1]:
   with self.subTest(result=result):self.assertEqual(self.attempt(cleanup=result),1)
 def test_partial_cancelled_post_handoff_and_legacy_remain_generic(self):
  for scenario in ['partial','cancel','post']:
   with self.subTest(scenario=scenario):self.assertEqual(self.attempt(scenario=scenario),1)
  self.assertEqual(self.attempt(native=False),1)
 def test_incomplete_finalization_never_certifies_result(self):
  for settlement in [(False,True),(True,False),(False,False)]:
   with self.subTest(settlement=settlement):self.assertEqual(self.attempt(settlement=settlement),1)
 def test_cleanup_exception_does_not_emit_reserved_result(self):
  with self.assertRaisesRegex(RuntimeError,'synthetic cleanup failure'):
   self.attempt(cleanup=RuntimeError('synthetic cleanup failure'))

if __name__=='__main__':unittest.main(verbosity=2)
