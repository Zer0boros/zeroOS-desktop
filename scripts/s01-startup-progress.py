#!/usr/bin/env python3
"""S01 regressions: fake clocks, private pipes and disposable Node fixtures only."""
import importlib.util
import io
import itertools
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('s01_launcher', ROOT / 'scripts/launcher.py')
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
try:
    import startup_progress as progress
except ModuleNotFoundError:
    progress = None

API = ('js_preload', 'node_entry', 'tsx_loader_ready', 'application_import_begin',
       'application_module_body', 'server_composition_begin', 'server_composition_ready',
       'listen_begin', 'control_plane_listening')
UI = ('js_preload', 'node_entry', 'vite_cli_import_begin', 'vite_config_resolved',
      'vite_configure_server', 'vite_dev_server_listening')
GOOD = {'ok': True, 'service': 'zeroos-supervisor-api', 'launcherSessionValid': True}

def communicate_fixture(proc):
    # Bound fixture lifetime and always reap only the exact process we created.
    try:
        return proc.communicate(timeout=10)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate(timeout=5)


class Child:
    def __init__(self, pid=7001):
        self.pid, self.code, self.stdout = pid, None, io.BytesIO(b'synthetic raw evidence\n')
    def poll(self): return self.code

class StateTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(progress, 'reviewed startup-progress mechanism is absent')
        self.now = 0.0
        self.policy = progress.StartupPolicy(3, 3, 2, 2, 5)
        self.s = progress.StartupProgress('attempt-synthetic', 'private-session', self.policy, clock=lambda: self.now)
        self.addCleanup(self.s.close)
        self.channel = self.s.start('api')
        self.child = Child()
        self.s.attach('api', self.child)
    def frame(self, index=0, role='api', **edits):
        c = self.s.channels[role]
        d = dict(v=1, attempt='attempt-synthetic', binding=c.binding, role=role,
                 pid=c.child.pid, parent_pid=os.getpid(), sequence=index,
                 event=(API if role=='api' else UI)[index], clock_domain=f'node.hrtime:{c.child.pid}',
                 monotonic_ns=str(100+index))
        d.update(edits)
        return d
    def send(self, index=0, **edits):return self.s.receive('api', self.frame(index, **edits))
    def failure(self, reason):
        with self.assertRaises(progress.StartupFailure) as caught:self.s.guard()
        self.assertEqual(caught.exception.reason, reason)
    def test_01_fast_owned_endpoint_without_milestones(self):
        self.now=.5;self.s.endpoint('api', True);self.s.complete()
        self.assertEqual(self.s.state,'HANDOFF_COMPLETE')
    def test_02_silence_and_alive_do_not_advance(self):
        self.now=2;self.s.guard();self.assertEqual(self.channel.deadline,3)
        self.assertEqual(self.channel.sequence,-1);self.now=3;self.failure('PRE_ENTRY_EXCEEDED')
    def test_03_first_milestone_enters_structured(self):
        self.now=.5;self.assertTrue(self.send());self.assertEqual(self.channel.phase,'STRUCTURED')
        self.assertEqual(self.channel.deadline,2.5)
    def test_04_only_next_stage_refreshes_local_deadline(self):
        self.now=.5;self.send();self.now=1.5;self.send(1)
        self.assertEqual(self.channel.deadline,3.5);self.assertEqual(self.s.hard,5)
    def test_05_duplicate_even_new_sequence_no_refresh(self):
        self.now=.5;self.send();self.now=1;self.assertFalse(self.send(0,sequence=1))
        self.assertEqual(self.channel.deadline,2.5)
    def test_06_stale_wrong_attempt_no_refresh(self):
        self.now=.5;self.send();self.now=1
        self.assertFalse(self.send());self.assertFalse(self.send(1,attempt='old'))
        self.assertEqual(self.channel.deadline,2.5)
    def test_07_failed_health_does_not_refresh(self):
        self.now=2;self.s.endpoint('api',False);self.assertEqual(self.channel.deadline,3)
        self.now=3;self.failure('PRE_ENTRY_EXCEEDED')
    def test_08_pid_alive_does_not_refresh(self):
        self.now=2;self.s.guard();self.assertEqual(self.channel.phase,'PRE_ENTRY')
        self.assertEqual(self.channel.deadline,3)
    def test_09_progress_crosses_30_synthetic_seconds(self):
        self.s.close();self.now=0
        self.s=progress.StartupProgress('attempt-synthetic','private-session',progress.StartupPolicy(40,40,20,20,60),clock=lambda:self.now)
        self.addCleanup(self.s.close);self.channel=self.s.start('api');self.s.attach('api',self.child)
        self.now=20;self.send();self.now=35;self.send(1);self.s.endpoint('api',True);self.s.complete()
        self.assertEqual(self.s.state,'HANDOFF_COMPLETE');self.assertEqual(self.s.hard,60)
    def test_10_no_advance_expires(self):
        self.now=.5;self.send();self.now=2.5;self.failure('NO_STAGE_ADVANCE')
    def test_11_hard_ceiling_never_extended(self):
        for i,t in enumerate((.5,1.5,2.5,3.5,4.5)):
            self.now=t;self.send(i);self.assertEqual(self.s.hard,5)
        self.now=5;self.failure('ABSOLUTE_CEILING')
    def test_12_late_endpoint_cannot_revive_failure(self):
        self.now=3;self.failure('PRE_ENTRY_EXCEEDED');self.now=4
        with self.assertRaises(progress.StartupFailure):self.s.endpoint('api',True)
        self.assertEqual(self.s.state,'FAILED')
    def test_13_all_stages_never_establish_readiness(self):
        for i in range(9):self.send(i)
        self.assertEqual(self.channel.phase,'STRUCTURED')
        self.assertFalse(self.s.complete());self.s.endpoint('api',True);self.assertTrue(self.s.complete())
    def test_14_exit_preempts_endpoint(self):
        self.child.code=17;self.failure('CHILD_EXIT')
    def test_15_close_idempotent_and_terminal(self):
        self.now=3;self.failure('PRE_ENTRY_EXCEEDED');self.s.close();self.s.close()
        self.assertEqual(self.s.reason,'PRE_ENTRY_EXCEEDED');self.assertIsNone(self.channel.read_fd)
        with self.assertRaises(progress.StartupFailure):self.send()
    def test_16_health_ownership_validation_preserved(self):
        for response in ({},dict(GOOD,ok=1),dict(GOOD,launcherSessionValid=False),dict(GOOD,service='other')):
            with mock.patch.object(launcher,'request',return_value=response):self.assertFalse(launcher.owned_api())
        with mock.patch.object(launcher,'request',return_value=GOOD):self.assertTrue(launcher.owned_api())
    def test_17_wrong_child_role_binding_schema(self):
        self.now=.5;self.send()
        for edits in ({'pid':999},{'parent_pid':999},{'binding':'old-session'},{'role':'ui'},
                      {'v':True},{'sequence':True},{'event':'noise'},{'monotonic_ns':'NaN'},{'clock_domain':'wall'}):
            self.assertFalse(self.s.receive('api',dict(self.frame(1),**edits)))
            self.assertEqual(self.channel.deadline,2.5)
    def test_18_old_parent_observation_is_stale(self):
        self.now=2.5;self.assertFalse(self.s.receive('api',self.frame(),observed=0))
        self.assertEqual(self.channel.phase,'PRE_ENTRY')
    def test_19_original_observation_not_consumption_time(self):
        self.now=.5;self.send();self.now=1.5
        self.assertTrue(self.s.receive('api',self.frame(1),observed=1));self.assertEqual(self.channel.deadline,3)
    def test_20_queued_record_cannot_reopen_deadline(self):
        self.now=.5;self.send();self.now=2.5
        with self.assertRaises(progress.StartupFailure):self.s.receive('api',self.frame(1),observed=1)
        self.assertEqual(self.s.reason,'NO_STAGE_ADVANCE')
    def test_21_exact_deadline_cannot_accept_ready(self):
        self.now=3
        with self.assertRaises(progress.StartupFailure):self.s.endpoint('api',True)
        self.assertEqual(self.s.reason,'PRE_ENTRY_EXCEEDED')
    def test_22_probe_completion_after_deadline_rejected(self):
        self.now=.5;self.s.guard();self.now=3
        with self.assertRaises(progress.StartupFailure):self.s.endpoint('api',True)
    def test_23_listen_without_endpoint_distinct(self):
        for i in range(9):self.send(i)
        self.now=2;self.failure('ENDPOINT_NOT_READY_AFTER_LISTEN')
    def test_24_cleanup_outcome_does_not_replace_cause(self):
        self.now=3;self.failure('PRE_ENTRY_EXCEEDED');self.s.cleanup_result=False
        self.s.close();self.assertEqual(self.s.reason,'PRE_ENTRY_EXCEEDED')
    def test_25_ui_progress_does_not_refresh_api(self):
        self.s.start('ui');self.s.attach('ui',Child(7002));self.now=2
        self.s.receive('ui',self.frame(role='ui'));self.now=3;self.failure('PRE_ENTRY_EXCEEDED')
        self.assertEqual(self.s.failed_role,'api')
    def test_26_early_ui_ready_does_not_block_later_api(self):
        self.s.start('ui');self.s.attach('ui',Child(7002));self.now=.25;self.s.endpoint('ui',True)
        self.now=.5;self.send();self.now=1.5;self.send(1);self.now=2.8;self.send(2)
        self.s.endpoint('api',True);self.assertTrue(self.s.complete())
    def test_27_ready_api_does_not_remove_ui_deadline(self):
        self.s.start('ui');self.s.attach('ui',Child(7002));self.s.endpoint('api',True)
        self.now=3;self.failure('PRE_ENTRY_EXCEEDED');self.assertEqual(self.s.failed_role,'ui')
    def test_28_ready_child_exit_still_fails(self):
        self.s.endpoint('api',True);self.child.code=0;self.failure('CHILD_EXIT')
    def test_29_missing_channel_no_fake_progress(self):
        self.channel.close();self.now=3;self.failure('PRE_ENTRY_EXCEEDED')
    def test_30_invalid_and_unknown_bytes_no_refresh(self):
        for data in (b'bad\n',b'{"v":1,"v":1}\n',b'[]\n'):
            self.channel.feed(data,self.now)
        self.assertEqual(self.channel.deadline,3);self.assertEqual(self.channel.sequence,-1)
    def test_31_skips_and_clock_regression_rejected(self):
        self.assertFalse(self.send(2));self.send();self.assertFalse(self.send(1,monotonic_ns='1'))
        self.assertEqual(self.channel.sequence,0)
    def test_32_handoff_requires_both_final_checks(self):
        self.s.start('ui');self.s.attach('ui',Child(7002))
        calls=[]
        def api(**kw):calls.append('api');return calls.count('api')==1
        with mock.patch.object(launcher,'owned_api',side_effect=api),mock.patch.object(launcher,'ui_ready',return_value=True),mock.patch.object(launcher,'open_browser') as browser:
            with self.assertRaises(progress.StartupFailure) as caught:
                launcher.handoff_browser_when_ready([self.child,self.s.channels['ui'].child],Path('/unused'),startup=self.s)
        self.assertEqual(caught.exception.reason,'ENDPOINT_RECHECK_FAILED');browser.assert_not_called()
    def test_33_silence_allowed_only_by_preentry_bound(self):
        self.now=2;self.s.guard();self.assertEqual(self.channel.sequence,-1)
        self.now=2.5;self.send();self.s.endpoint('api',True);self.s.complete()
    def test_34_all_finite_role_orders(self):
        self.s.start('ui');self.s.attach('ui',Child(7002))
        for role,stages in (('api',API),('ui',UI)):
            for i in range(len(stages)):self.assertTrue(self.s.receive(role,self.frame(i,role)))
            self.s.endpoint(role,True)
        self.assertTrue(self.s.complete());self.assertFalse(self.s.complete())
    def test_35_partial_truncated_oversize_frames(self):
        self.channel.feed(b'{"v":',self.now);self.assertEqual(self.channel.sequence,-1)
        self.channel.eof();self.assertIn('CHANNEL_FAULT',self.channel.rejections)
        self.assertIsNone(self.channel.read_fd)
    def test_36_bounded_histories_preserve_hard_ceiling_and_failure(self):
        self.s.close()
        for actions in itertools.product(('advance','duplicate','health_fail','alive','noise'),repeat=5):
            self.now=0;self.s=progress.StartupProgress('attempt-synthetic','private-session',progress.StartupPolicy(2,2,1,1,3),clock=lambda:self.now)
            try:
                c=self.s.start('api');self.s.attach('api',Child());previous=None
                for j,action in enumerate(actions):
                    self.now=3*(j+1)/5
                    try:
                        if action=='advance':self.send(c.sequence+1)
                        elif action=='duplicate':self.send()
                        elif action=='health_fail':self.s.endpoint('api',False)
                        elif action=='alive':self.s.guard()
                        else:c.feed(b'bad\n',self.now)
                    except progress.StartupFailure:pass
                    self.assertEqual(self.s.hard,3)
                    if previous:self.assertEqual(self.s.reason,previous)
                    previous=self.s.reason
                self.assertEqual(self.s.state,'FAILED')
            finally:self.s.close()
    def test_invalid_policy_never_arms(self):
        for values in ((0,3,2,2,5),(3,3,5,2,5),(3,3,2,2,float('inf')),(True,3,2,2,5)):
            with self.assertRaises(ValueError):progress.StartupPolicy(*values)
    def test_spawn_time_not_reset_after_delay(self):
        self.now=5;self.failure('ABSOLUTE_CEILING')
        with self.assertRaises(progress.StartupFailure):self.s.start('ui')
        self.assertNotIn('ui',self.s.channels)
    def test_channel_oversize_is_bounded_and_disables(self):
        self.channel.feed(b'x'*513,self.now)
        self.assertIsNone(self.channel.read_fd);self.assertEqual(self.channel.sequence,-1)
    def test_receive_future_or_pre_spawn_stamp_rejected(self):
        for stamp in (-1,1):self.assertFalse(self.s.receive('api',self.frame(),observed=stamp))
    def test_unarmed_policy_does_not_acquire_test_durations(self):
        self.s.close();self.s=progress.StartupProgress('attempt-synthetic','session',clock=lambda:self.now)
        self.addCleanup(self.s.close);c=self.s.start('api');self.s.attach('api',Child())
        self.now=100000;self.s.guard();self.assertIsNone(self.s.hard);self.assertIsNone(c.deadline)

class PipeTests(unittest.TestCase):
    def node(self,role='api',code='',capture=False,fill=False,close_reader=False):
        self.assertIsNotNone(progress,'private startup channel is absent')
        s=progress.StartupProgress('attempt-fixture','secret-session')
        self.addCleanup(s.close);c=s.start(role)
        env=c.environment(dict(os.environ, ZEROOS_STARTUP_PROGRESS_BINDING='inherited-stale'))
        self.assertNotIn('secret-session',json.dumps(env))
        if fill:
            try:
                while True:os.write(c.write_fd,b'x'*512)
            except BlockingIOError:pass
        if close_reader:os.close(c.read_fd);c.read_fd=None
        proc=subprocess.Popen([shutil.which('node'),'--require',str(ROOT/'scripts/startup-preload.cjs'),'-e',code],env=env,
                              pass_fds=(c.write_fd,),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        s.attach(role,proc)
        out,err=communicate_fixture(proc)
        self.assertEqual(proc.returncode,0,err.decode())
        return s,c,out,err
    def test_ordinary_preload_and_trace_emit_ordered_records(self):
        s,c,out,_=self.node(code="import('"+(ROOT/'scripts/startupTrace.mjs').as_uri()+"').then(m=>{m.startupMark('node_entry');m.startupMark('tsx_loader_ready');console.log('done')})")
        # Child exit intentionally bypassed here: inspect transport bytes, not readiness.
        data=os.read(c.read_fd,8192);rows=[json.loads(line) for line in data.splitlines()]
        self.assertEqual([r['event'] for r in rows],['js_preload','node_entry','tsx_loader_ready'])
        self.assertEqual([r['sequence'] for r in rows],[0,1,2]);self.assertEqual(out,b'done\n')
        self.assertTrue(all(r['pid']==c.child.pid and r['binding']==c.binding for r in rows))
    def test_writer_backpressure_cannot_block_startup(self):
        _,_,out,_=self.node(fill=True,code="console.log('startup continued')")
        self.assertEqual(out,b'startup continued\n')
    def test_broken_reader_cannot_crash_or_block_child(self):
        _,_,out,_=self.node(close_reader=True,code="console.log('startup continued')")
        self.assertEqual(out,b'startup continued\n')
    def test_singleton_survives_environment_removal_and_re_evaluation(self):
        helper=repr(str(ROOT/'scripts/startup-preload.cjs'))
        code=f"const fs=require('fs');const Module=require('module');const h={helper};const first=require(h);if(Object.keys(process.env).some(k=>k.startsWith('ZEROOS_STARTUP_PROGRESS_')))throw Error('capability environment leaked');const again=new Module(h,module);again.filename=h;again.paths=module.paths;again._compile(fs.readFileSync(h,'utf8'),h);again.exports.startupMark('node_entry');first.startupMark('node_entry');again.exports.startupMark('tsx_loader_ready');"
        _,c,_,_=self.node(code=code)
        rows=[json.loads(line) for line in os.read(c.read_fd,8192).splitlines()]
        self.assertEqual([r['event'] for r in rows],['js_preload','node_entry','tsx_loader_ready'])
    def test_default_node_descendant_has_no_writer_capability(self):
        # The original descriptor number is read before the mandatory preload via parent fixture substitution.
        self.assertIsNotNone(progress)
        s=progress.StartupProgress('attempt-fixture','session');self.addCleanup(s.close);c=s.start('api')
        identity=os.fstat(c.write_fd)
        childcode=f"try{{const s=require('fs').fstatSync({c.write_fd});process.exit(s.dev==={identity.st_dev}&&s.ino==={identity.st_ino}?9:0)}}catch{{process.exit(0)}}"
        code="const cp=require('child_process');let r=cp.spawnSync(process.execPath,['-e',"+json.dumps(childcode)+"],{stdio:['ignore','pipe','pipe']});if(r.status!==0)throw Error('descriptor leaked');"
        proc=subprocess.Popen([shutil.which('node'),'--require',str(ROOT/'scripts/startup-preload.cjs'),'-e',code],env=c.environment(os.environ),pass_fds=(c.write_fd,),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        s.attach('api',proc);out,err=communicate_fixture(proc);self.assertEqual(proc.returncode,0,err)
    def test_partial_frames_reassemble_once_and_eof_is_terminal(self):
        self.assertIsNotNone(progress)
        s=progress.StartupProgress('attempt-synthetic','session');self.addCleanup(s.close);c=s.start('api');writer=os.dup(c.write_fd)
        s.attach('api',Child());self.addCleanup(os.close,writer)
        row=dict(v=1,attempt='attempt-synthetic',binding=c.binding,role='api',pid=7001,parent_pid=os.getpid(),sequence=0,event='js_preload',clock_domain='node.hrtime:7001',monotonic_ns='1')
        raw=json.dumps(row).encode()+b'\n';os.write(writer,raw[:17]);s.drain();self.assertEqual(c.sequence,-1)
        os.write(writer,raw[17:]);s.drain();self.assertEqual(c.sequence,0)

    def test_final_writer_stage_closes_capability_without_child_exit(self):
        helper=json.dumps(str(ROOT/'scripts/startup-preload.cjs'))
        code='const h=require('+helper+');'+''.join('h.startupMark('+json.dumps(e)+');' for e in API[1:])
        _,c,_,_=self.node(code=code)
        data=os.read(c.read_fd,8192);rows=[json.loads(x) for x in data.splitlines()]
        self.assertEqual([r['event'] for r in rows],list(API));self.assertEqual(os.read(c.read_fd,1),b'')
    def test_capture_failure_does_not_disable_progress(self):
        self.assertIsNotNone(progress)
        s=progress.StartupProgress('attempt-fixture','session');self.addCleanup(s.close);c=s.start('ui')
        env=c.environment(os.environ);env.update(ZEROOS_STARTUP_CAPTURE='1',ZEROOS_STARTUP_ATTEMPT='attempt-diagnostics',ZEROOS_STARTUP_ROLE='ui',ZEROOS_STARTUP_TRACE_PATH='/nonexistent-s01-fixture/trace')
        code="import("+json.dumps((ROOT/'scripts/startupTrace.mjs').as_uri())+").then(m=>{m.startupMark('node_entry');m.startupMark('vite_cli_import_begin')})"
        proc=subprocess.Popen([shutil.which('node'),'--require',str(ROOT/'scripts/startup-preload.cjs'),'-e',code],env=env,pass_fds=(c.write_fd,),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        s.attach('ui',proc);_,err=communicate_fixture(proc)
        self.assertEqual(proc.returncode,0,err);self.assertIn(b'capture incomplete',err)
        rows=[json.loads(x) for x in os.read(c.read_fd,8192).splitlines()]
        self.assertEqual([r['event'] for r in rows],['js_preload','node_entry','vite_cli_import_begin'])

    def test_ordinary_vite_bundle_reuses_private_writer(self):
        with tempfile.TemporaryDirectory(prefix='s01-progress-vite-') as d:
            root=Path(d);(root/'node_modules').mkdir();(root/'package.json').write_text('{"type":"module"}')
            for name in ('startupTrace.mjs','startup-preload.cjs'):shutil.copyfile(ROOT/'scripts'/name,root/name)
            (root/'vite.config.ts').write_text("import {startupMark} from './startupTrace.mjs'; startupMark('vite_config_resolved'); export default {};")
            code="(async()=>{const m=await import("+json.dumps((ROOT/'scripts/startupTrace.mjs').as_uri())+");m.startupMark('node_entry');m.startupMark('vite_cli_import_begin');const v=await import("+json.dumps((ROOT/'node_modules/vite/dist/node/index.js').as_uri())+");await v.loadConfigFromFile({command:'serve',mode:'development'},"+json.dumps(str(root/'vite.config.ts'))+","+json.dumps(str(root))+",'silent');m.startupMark('vite_configure_server');m.startupMark('vite_dev_server_listening')})()"
            _,c,_,err=self.node(role='ui',code=code)
            rows=[json.loads(line) for line in os.read(c.read_fd,8192).splitlines()]
            self.assertEqual([r['event'] for r in rows],list(UI),err)
            self.assertEqual([r['sequence'] for r in rows],list(range(6)))
    def test_partial_write_disables_writer_without_retry(self):
        helper=json.dumps(str(ROOT/'scripts/startup-preload.cjs'))
        code="const fs=require('fs');const h=require("+helper+");const original=fs.writeSync;fs.writeSync=()=>1;h.startupMark('node_entry');fs.writeSync=original;h.startupMark('tsx_loader_ready');console.log('continued')"
        _,c,out,_=self.node(code=code)
        rows=[json.loads(line) for line in os.read(c.read_fd,8192).splitlines()]
        self.assertEqual([r['event'] for r in rows],['js_preload']);self.assertEqual(out,b'continued\n')

class LauncherIntegrationTests(unittest.TestCase):
    def test_main_ordinary_launch_installs_private_preload_and_keeps_policy_unarmed(self):
        old=Path.cwd();calls=[];seen=[];launcher.requested_exit=False
        with tempfile.TemporaryDirectory(prefix='s01-launcher-') as d:
            root=Path(d);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('// fixture')
            def spawn(args,**kw):calls.append((args,kw));return Child(7100+len(calls))
            def handoff(*args,**kwargs):
                seen.append(args[3] if len(args)>3 else kwargs.get('startup'));launcher.requested_exit=True;return False
            try:
                with mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/fixture/node'),mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/synthetic/observer','a'*64)),mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn),mock.patch.object(launcher,'handoff_browser_when_ready',side_effect=handoff),mock.patch.object(launcher,'cleanup_owned_processes',return_value=True),mock.patch.object(launcher,'log'):
                    launcher.main()
            finally:os.chdir(old);launcher.requested_exit=False
            self.assertEqual(len(calls),2)
            for index,(args,kw) in enumerate(calls):
                self.assertIn('--require',args,'ordinary launch lacks first trusted preload')
                self.assertEqual(len(kw.get('pass_fds',())),1,'only intended writer may be inherited')
                # REVIEW2 L4: the API (first) validates the session secret; the frontend child never receives it.
                self.assertEqual(kw['env'].get('ZEROOS_LAUNCHER_SESSION'),launcher.SESSION if index==0 else None)
                self.assertTrue(kw['start_new_session']);self.assertEqual(kw['stdout'],subprocess.PIPE)
            self.assertIsNotNone(seen[0]);self.assertIsNone(seen[0].policy)
            for c in seen[0].channels.values():self.assertIsNone(c.read_fd);self.assertIsNone(c.write_fd)

    def test_armed_failure_preserves_raw_bytes_and_cleanup_cause(self):
        self.assertIsNotNone(progress)
        old=Path.cwd();launcher.requested_exit=False;clock=[0];summaries=[];made=[]
        class Immediate:
            def __init__(self,check,timeout):
                import threading
                self.done=threading.Event();self.done.set();self.ready=check(timeout=timeout)
        with tempfile.TemporaryDirectory(prefix='s01-failure-') as d:
            root=Path(d);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('// fixture')
            def spawn(*args,**kw):made.append(Child(8000+len(made)));return made[-1]
            def output(message,*args,**kw):
                if str(message).startswith('Startup progress outcome: '):summaries.append(json.loads(message.split(': ',1)[1]))
            try:
                with mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/fixture/node'),mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/synthetic/observer','a'*64)),mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn),mock.patch.object(launcher,'owned_api',return_value=False),mock.patch.object(launcher,'ui_ready',return_value=True),mock.patch.object(launcher,'EndpointProbe',Immediate),mock.patch.object(launcher.time,'monotonic',side_effect=lambda:clock[0]),mock.patch.object(launcher.time,'sleep',side_effect=lambda n:clock.__setitem__(0,clock[0]+n)),mock.patch.object(launcher,'cleanup_owned_processes',return_value=False) as cleanup,mock.patch.object(launcher,'open_browser') as browser,mock.patch.object(launcher,'log',side_effect=output):
                    self.assertEqual(launcher.main(startup_policy=progress.StartupPolicy(3,3,2,2,5)),1)
                cleanup.assert_called_once_with(made);browser.assert_not_called()
                paths=list((root/'.zeroos-runtime/raw-launch-attempts').glob('attempt-*/attempt.json'))
                self.assertEqual(len(paths),1);meta=json.loads(paths[0].read_text())
                self.assertEqual(meta['outcome'],'failed');self.assertTrue(meta['captureComplete'])
                retained=b''.join((paths[0].parent/f'{role}.log').read_bytes() for role in ('api','ui'))
                self.assertIn(b'synthetic raw evidence\n',retained)
                self.assertEqual(summaries[0]['reason'],'PRE_ENTRY_EXCEEDED');self.assertFalse(summaries[0]['cleanup_confirmed'])
            finally:os.chdir(old);launcher.requested_exit=False
    def test_pending_endpoint_cannot_block_ceiling_or_revive_handoff(self):
        self.assertIsNotNone(progress)
        import threading
        clock=[0];s=progress.StartupProgress('attempt-test','session',progress.StartupPolicy(3,3,2,2,5),clock=lambda:clock[0]);self.addCleanup(s.close)
        for role,pid in (('api',9001),('ui',9002)):s.start(role);s.attach(role,Child(pid))
        release=threading.Event();entered=threading.Event();self.addCleanup(release.set)
        def blocked(**kw):entered.set();release.wait(2);return True
        with mock.patch.object(launcher,'owned_api',side_effect=blocked),mock.patch.object(launcher,'ui_ready',return_value=True),mock.patch.object(launcher.time,'sleep',side_effect=lambda n:clock.__setitem__(0,clock[0]+n)),mock.patch.object(launcher,'open_browser') as browser:
            with self.assertRaises(progress.StartupFailure):launcher.handoff_browser_when_ready([c.child for c in s.channels.values()],Path('/unused'),startup=s)
            release.set();browser.assert_not_called()
        self.assertEqual(s.reason,'PRE_ENTRY_EXCEEDED');self.assertLessEqual(clock[0],3)
    def test_armed_fast_handoff_rechecks_and_opens_exactly_once(self):
        self.assertIsNotNone(progress)
        import threading
        class Immediate:
            def __init__(self,check,timeout):self.done=threading.Event();self.done.set();self.ready=check(timeout=timeout)
        s=progress.StartupProgress('attempt-test','session',progress.StartupPolicy(3,3,2,2,5),clock=lambda:0);self.addCleanup(s.close)
        for role,pid in (('api',9001),('ui',9002)):s.start(role);s.attach(role,Child(pid))
        with mock.patch.object(launcher,'owned_api',return_value=True) as api,mock.patch.object(launcher,'ui_ready',return_value=True) as ui,mock.patch.object(launcher,'open_browser') as browser,mock.patch.object(launcher,'mark'):
            self.assertTrue(launcher.handoff_browser_when_ready([],Path('/unused'),startup=s,probe_factory=Immediate))
            self.assertFalse(launcher.handoff_browser_when_ready([],Path('/unused'),startup=s,probe_factory=Immediate))
            self.assertEqual(api.call_count,2);self.assertEqual(ui.call_count,2);browser.assert_called_once()
        self.assertEqual(s.state,'HANDOFF_COMPLETE');self.assertTrue(all(c.read_fd is None for c in s.channels.values()))

if __name__=='__main__':unittest.main(verbosity=2)
