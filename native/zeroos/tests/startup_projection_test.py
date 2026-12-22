"""Read-only native startup projection; owned synthetic pipes, no HTTP/app/services."""
import importlib.util
import json
import io
import tempfile
from unittest import mock
import os
from pathlib import Path
import sys
import time
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'scripts'))

class ProjectionTests(unittest.TestCase):
 def setUp(self):
  self.assertIsNotNone(importlib.util.find_spec('controller_startup'),'native bounded startup projection is absent')
  import controller_startup
  self.api=controller_startup
 def state(self,lifecycle='starting'):
  rows=[dict(name=n,state='ready',message='Verified '+n) for n in self.api.STAGES]
  rows.insert(6,dict(name='RAM Police',state='ready',message='Existing extra Supervisor stage'))
  rows[-3]['state']='running';rows[-2]['state']='optional';rows[-1]['state']='waiting'
  return dict(lifecycle=lifecycle,message='Checking AI runtime',bootStages=rows,sessionMarkerPath='/private/fixture',runtime={'credential':'fixture-do-not-export'},session='fixture-secret')
 def test_projection_uses_nine_real_names_and_no_private_fields(self):
  row=self.api.project(self.state(),1)
  self.assertEqual(set(row),{'schema','sequence','lifecycle','message','stages'})
  self.assertEqual([r['name'] for r in row['stages']],list(self.api.STAGES))
  self.assertEqual([r['state'] for r in row['stages']][-3:],['running','optional','waiting'])
  self.assertNotIn('fixture',json.dumps(row))
 def test_malformed_or_missing_stage_is_unavailable_and_recovers(self):
  for change in ['missing','duplicate','state','lifecycle']:
   state=self.state()
   if change=='missing':state['bootStages'].pop()
   if change=='duplicate':state['bootStages'].append(state['bootStages'][0])
   if change=='state':state['bootStages'][0]['state']='invented'
   if change=='lifecycle':state['lifecycle']='invented'
   row=self.api.project(state,2);self.assertIsNone(row['stages']);self.assertIsNone(row['lifecycle'])
  self.assertIsNotNone(self.api.project(self.state(),3)['stages'])
 def test_message_bytes_and_frame_are_bounded_with_explicit_truncation(self):
  state=self.state();state['bootStages'][0]['message']='界'*9000;state['message']='界'*9000
  row=self.api.project(state,1)
  self.assertIn('truncated',row['message']);self.assertIn('truncated',row['stages'][0]['message'])
  self.assertLessEqual(len((json.dumps(row,ensure_ascii=False,separators=(',',':'))+'\n').encode()),8192)
 def test_nonblocking_backpressure_and_broken_reader_never_fail_shutdown(self):
  r,w=os.pipe();os.set_blocking(w,False)
  publisher=self.api.ControllerStartupPublisher(w)
  try:
   while True:
    try:os.write(w,b'x'*4096)
    except BlockingIOError:break
   began=time.monotonic()
   for _ in range(1000):publisher.publish(self.state())
   self.assertLess(time.monotonic()-began,.5)
   os.close(r);r=None
   publisher.publish(self.state());publisher.publish(self.state())
  finally:
   if r is not None:os.close(r)
   publisher.close()
 def test_terminal_snapshot_sent_once_and_no_extra_poll(self):
  r,w=os.pipe();os.set_blocking(r,False);publisher=self.api.ControllerStartupPublisher(w)
  try:
   publisher.publish(self.state());publisher.publish(self.state('ready'));publisher.publish(self.state('ready'))
   lines=os.read(r,65536).splitlines();self.assertEqual(len(lines),2)
   self.assertEqual([json.loads(l)['lifecycle'] for l in lines],['starting','ready'])
  finally:os.close(r);publisher.close()
 def test_existing_authenticated_get_keeps_credential_in_launcher(self):
  import launcher
  response=mock.MagicMock();response.__enter__.return_value.read.return_value=b'{"lifecycle":"starting"}'
  with mock.patch.object(launcher.urllib.request,'urlopen',return_value=response) as opener:
   self.assertEqual(launcher.request('/lifecycle/status',limit=65536),{'lifecycle':'starting'})
  wire=opener.call_args.args[0]
  self.assertEqual(wire.get_method(),'GET');self.assertEqual(wire.get_header('X-zeroos-session'),launcher.SESSION)
  response.__enter__.return_value.read.assert_called_once_with(65537)
 def test_actual_controller_main_projects_existing_reads_without_extra_poll(self):
  import launcher
  with tempfile.TemporaryDirectory() as temporary:
   root=Path(temporary);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('//fixture')
   frontend=dict(helper=root/'helper',manifest=root/'frontend/manifest.json',digest='a'*64)
   states=[self.state(),self.state('ready'),dict(self.state('off'),shutdownCompletedAt='fixture-clean')]
   r,w=os.pipe();publisher=self.api.ControllerStartupPublisher(w);before=Path.cwd();calls=[]
   def request(*args,**kw):calls.append((args,kw));return states.pop(0)
   try:
    with mock.patch('pwd.getpwuid',return_value=mock.Mock(pw_dir=str(root))), mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/node'),mock.patch.object(launcher,'resolve_frontend',return_value=frontend),mock.patch.object(launcher,'packaged_tool_environment',return_value={'ZEROOS_RECOVERY_OBSERVER_PATH':'/fixture/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'a'*64}), mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/observer','b'*64)),mock.patch.object(launcher.subprocess,'Popen',side_effect=lambda *a,**kw:mock.Mock(pid=70000,stdout=io.BytesIO(b'fixture'),poll=mock.Mock(return_value=None))),mock.patch.object(launcher,'handoff_browser_when_ready',return_value=True),mock.patch.object(launcher,'start_zeroos_once',return_value='starting'),mock.patch.object(launcher,'owned_api',return_value=True),mock.patch.object(launcher,'request',side_effect=request),mock.patch.object(launcher,'cleanup_owned_processes',return_value=True),mock.patch.object(launcher.time,'sleep'),mock.patch.object(launcher,'log'),mock.patch.object(launcher.sys,'stdin',io.StringIO('')),mock.patch.object(launcher.ControllerStartupPublisher,'from_stderr',return_value=publisher):
     launcher.requested_exit=False
     self.assertEqual(launcher.main(profile='packaged-desktop',browser_handoff=False,start_zeroos=True,controller_intents=True),0)
    self.assertEqual(calls,[(('/lifecycle/status',),{'limit':65536})]*3)
    publisher.close();lines=os.read(r,65536).splitlines()
    self.assertEqual([json.loads(line)['lifecycle'] for line in lines],['starting','ready'])
   finally:
    publisher.close();os.close(r);os.chdir(before);launcher.requested_exit=False;launcher.controller_output=False
 def test_identity_projection_uses_one_fresh_owned_health_per_poll(self):
  import launcher
  for state in ['off','starting','ready','active','stopping','startup_failed','recovery']:
   health=dict(ok=True,service='zeroos-supervisor-api',launcherSessionValid=True,lifecycle=state,shutdownComplete=True)
   with mock.patch.object(launcher,'request',return_value=health) as read:
    value=launcher.poll_owned_lifecycle(browser_start=True,bounded=True)
   self.assertEqual(value,dict(lifecycle=state,shutdownComplete=state=='off'))
   read.assert_called_once_with('/health',timeout=1,limit=65536)
  for invalid in [{},dict(health,launcherSessionValid=False),dict(health,lifecycle='invented'),dict(health,service='foreign')]:
   with mock.patch.object(launcher,'request',return_value=invalid) as read:
    self.assertEqual(launcher.poll_owned_lifecycle(browser_start=True,bounded=True),{})
   self.assertEqual(read.call_count,1)
  with mock.patch.object(launcher,'request',return_value=dict(health,lifecycle='off',shutdownComplete=False)):
   self.assertFalse(launcher.poll_owned_lifecycle(browser_start=True,bounded=True)['shutdownComplete'])
 def test_full_status_pipe_does_not_hold_existing_shutdown_order_lock(self):
  from controller_intents import ControllerIntents,LauncherLifecycleOrder
  r,w=os.pipe();os.set_blocking(w,False);publisher=self.api.ControllerStartupPublisher(w)
  try:
   while True:
    try:os.write(w,b'x'*4096)
    except BlockingIOError:break
   publisher.publish(self.state())
   outgoing=io.StringIO();order=LauncherLifecycleOrder();stopped=[]
   intents=ControllerIntents(lambda *a,**kw:{'lifecycle':'stopping'},lambda:True,io.StringIO(''),outgoing,start_reader=False,order=order,shutdown_requested=lambda:stopped.append(True))
   began=time.monotonic();self.assertTrue(intents.handle({'nonce':'fixture','action':'shutdown','target':None}))
   self.assertLess(time.monotonic()-began,.2);self.assertEqual(stopped,[True]);self.assertTrue(order.shutdown_committed)
  finally:os.close(r);publisher.close()
if __name__=='__main__':unittest.main()
