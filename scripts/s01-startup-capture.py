#!/usr/bin/env python3
"""Non-listening capture qualification. All writes use temporary roots."""
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('launcher_capture_test', ROOT/'scripts/launcher.py')
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)

class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='zeroos-s01-test-')
        self.root = Path(self.tmp.name)
        self.old_cwd = Path.cwd()
        launcher.requested_exit = False

    def tearDown(self):
        os.chdir(self.old_cwd)
        launcher.requested_exit = False
        if hasattr(launcher, 'capture'):
            launcher.capture = None
        self.tmp.cleanup()

    def setup_attempt(self):
        (self.root/'node_modules/tsx/dist').mkdir(parents=True, exist_ok=True)
        (self.root/'node_modules/tsx/dist/loader.mjs').write_text('// sentinel')
        calls = []
        class Child:
            def __init__(self, pid): self.pid = pid; self.stdout = io.BytesIO()
            def poll(self): return None
        def spawn(args, **kw):
            calls.append((args, kw))
            return Child(45000+len(calls))
        def stop(*args):
            launcher.requested_exit = True
            return False
        with mock.patch.object(launcher, 'ROOT', self.root), \
             mock.patch.dict(os.environ, {'ZEROOS_STARTUP_CAPTURE':'1'}), \
             mock.patch.object(launcher, 'port_busy', return_value=False), \
             mock.patch.object(launcher, 'resolve_owned_node', return_value=shutil.which('node')), \
             mock.patch.object(launcher, 'fixed_recovery_observer', return_value=('/synthetic/observer', 'a'*64)), \
             mock.patch.object(launcher.subprocess, 'Popen', side_effect=spawn), \
             mock.patch.object(launcher, 'handoff_browser_when_ready', side_effect=stop), \
             mock.patch.object(launcher, 'cleanup_owned_processes', return_value=True):
            self.assertEqual(launcher.main(), 0)
        launcher.requested_exit = False
        return calls

    def test_capture_retains_distinct_private_attempts_and_separates_streams(self):
        first = self.setup_attempt()
        first_trace = Path(first[0][1]['env']['ZEROOS_STARTUP_TRACE_PATH'])
        self.assertEqual(first[0][1]['stdout'], subprocess.PIPE)
        self.assertTrue(first_trace.parent.is_dir())
        sentinel = first_trace.parent/'preserved'
        sentinel.write_text('old attempt')
        second = self.setup_attempt()
        second_trace = Path(second[0][1]['env']['ZEROOS_STARTUP_TRACE_PATH'])
        self.assertNotEqual(first_trace.parent, second_trace.parent)
        self.assertEqual(sentinel.read_text(), 'old attempt')
        self.assertEqual(first_trace.parent.stat().st_mode & 0o777, 0o700)
        for path in first_trace.parent.glob('*.jsonl'):
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_preload_precedes_loader_and_entry_by_executed_sentinels(self):
        calls = self.setup_attempt()
        for index, (args, kw) in enumerate(calls):
            role = ['api','ui'][index]
            self.assertIn('--require',args,'capture must add synchronous preload before entry')
            fixture = self.root/role
            (fixture/'scripts').mkdir(parents=True)
            (fixture/'server').mkdir()
            (fixture/'node_modules/vite/bin').mkdir(parents=True)
            (fixture/'package.json').write_text('{"type":"module"}')
            for name in ['startup-entry.mjs','startupTrace.mjs','startup-preload.cjs']:
                shutil.copyfile(ROOT/'scripts'/name, fixture/'scripts'/name)
            trace = Path(kw['env']['ZEROOS_STARTUP_TRACE_PATH'])
            # The loader sentinel observes bytes already written by the real preload.
            sentinel = fixture/'loader.mjs'
            sentinel.write_text("import fs from 'node:fs';\nconst rows=fs.readFileSync(process.env.ZEROOS_STARTUP_TRACE_PATH,'utf8').trim().split('\\n').map(JSON.parse);\nif(rows[0].event!=='js_preload') throw Error('preload did not execute first');\nfs.writeFileSync(new URL('./loader-seen',import.meta.url),'yes');\n")
            target = "import { startupMark } from '../scripts/startupTrace.mjs'; startupMark('application_module_body'); process.stdout.write('X'.repeat(500)+'\\n');"
            (fixture/'server/index.ts').write_text(target)
            (fixture/'node_modules/vite/bin/vite.js').write_text("import { startupMark } from '../../../scripts/startupTrace.mjs'; startupMark('vite_config_resolved'); process.stdout.write('X'.repeat(500)+'\\n');")
            command = [str(a).replace(str(self.root/'scripts'), str(fixture/'scripts')) for a in args]
            if role == 'api':
                offset = command.index('--import')
                command[offset+1] = str(ROOT/'node_modules/tsx/dist/loader.mjs')
                command[offset:offset] = ['--import',str(sentinel)]
            else:
                offset = command.index(str(fixture/'scripts/startup-entry.mjs'))
                command[offset:offset] = ['--import',str(sentinel)]
            env = {k:v for k,v in kw['env'].items() if k.startswith('ZEROOS_STARTUP_')}
            env['PATH'] = os.environ['PATH']
            env['TMPDIR'] = str(fixture)
            env['TSX_DISABLE_CACHE'] = '1'
            env['SECRET_SENTINEL'] = 'must-not-appear'
            with (fixture/'stdout.log').open('w') as stdout:
                result = subprocess.run(command,cwd=fixture,env=env,stdout=stdout,stderr=subprocess.PIPE,timeout=10)
            self.assertEqual(result.returncode,0,result.stderr)
            rows = [json.loads(line) for line in trace.read_text().splitlines()]
            self.assertEqual(rows[0]['event'],'js_preload')
            self.assertTrue(rows[0]['runtime_version'].startswith('v'))
            self.assertEqual(rows[-1]['event'],'child_exit')
            self.assertEqual(rows[-1]['exit_code'],0)
            self.assertEqual([r['sequence'] for r in rows],list(range(len(rows))))
            self.assertEqual([r['event'] for r in rows].count('js_preload'),1)
            self.assertTrue((fixture/'loader-seen').exists())
            self.assertIn('node_entry',[r['event'] for r in rows])
            self.assertNotIn('must-not-appear',trace.read_text())
            self.assertNotIn('XXXXX',trace.read_text())
            self.assertEqual({r['role'] for r in rows},{role})
            self.assertEqual(len({r['pid'] for r in rows}),1)
            self.assertEqual(len({r['clock_domain'] for r in rows}),1)
            self.assertTrue(all(r['elapsed_ms'] >= 0 for r in rows))

    def test_capture_schema_rejects_content_and_bounds_events(self):
        capture = launcher.StartupCapture(self.root)
        capture.event('unknown-secret-event', secret='owner-content')
        capture.event('check_end', phase='api', result='not_ready', headers={'secret':'x'},
                      response='owner-content', duration_ms=1.5, peer_pid=45000)
        for _ in range(3000): capture.event('check_begin', phase='api')
        rows = [json.loads(line) for line in capture.path.read_text().splitlines()]
        self.assertEqual(len(rows),2048)
        self.assertEqual(rows[-1]['event'],'trace_limit')
        self.assertNotIn('owner-content',capture.path.read_text())
        self.assertNotIn('secret',capture.path.read_text())
        self.assertLess(capture.path.stat().st_size,1024*1024)
        allowed = {'schema','attempt','role','pid','event','sequence','wall_epoch_ns',
                   'clock_domain','monotonic_ns','elapsed_ms','runtime_version',
                   'phase','result','duration_ms','peer_pid'}
        self.assertTrue(all(set(row) <= allowed for row in rows))
        self.assertEqual([r['sequence'] for r in rows],list(range(2048)))

    def test_missing_trace_writes_preserve_readiness_and_cleanup(self):
        capture = launcher.StartupCapture(self.root)
        launcher.capture = capture
        capture.path.unlink()
        capture.path.mkdir()  # deterministic write failure, even with elevated permissions
        now = [0.0]
        def sleep(seconds): now[0] += seconds
        class Child:
            pid = 45001
            def poll(self): return None
        child = Child()
        with mock.patch.object(launcher.time,'monotonic',side_effect=lambda:now[0]), \
             mock.patch.object(launcher.time,'sleep',side_effect=sleep), \
             mock.patch.object(launcher,'owned_api',side_effect=lambda:now[0]>=0.4), \
             mock.patch.object(launcher,'ui_ready',return_value=True), \
             mock.patch.object(launcher,'open_browser') as browser:
            self.assertTrue(launcher.handoff_browser_when_ready([child],self.root))
            self.assertEqual(now[0],0.4)
            browser.assert_called_once()
        self.assertTrue(capture.disabled)
        with mock.patch.object(launcher,'graceful_stop',return_value=True), \
             mock.patch.object(launcher,'terminate_groups') as terminate:
            self.assertTrue(launcher.cleanup_owned_processes([child]))
            terminate.assert_called_once_with([child])

    def test_capture_checks_keep_one_deadline_and_cadence(self):
        launcher.capture = launcher.StartupCapture(self.root)
        now = [0.0]
        def sleep(seconds): now[0] += seconds
        class Child:
            pid = 45001
            def poll(self): return None
        with mock.patch.object(launcher.time,'monotonic',side_effect=lambda:now[0]), \
             mock.patch.object(launcher.time,'monotonic_ns',side_effect=lambda:int(now[0]*1e9)), \
             mock.patch.object(launcher.time,'sleep',side_effect=sleep), \
             mock.patch.object(launcher,'STARTUP_TIMEOUT',0.6), \
             mock.patch.object(launcher,'owned_api',side_effect=lambda:now[0]>=0.4), \
             mock.patch.object(launcher,'ui_ready',return_value=False), \
             mock.patch.object(launcher,'open_browser') as browser:
            with self.assertRaisesRegex(RuntimeError,'UI readiness timed out'):
                launcher.handoff_browser_when_ready([Child()],self.root)
        self.assertAlmostEqual(now[0],0.6)
        browser.assert_not_called()
        rows = [json.loads(line) for line in launcher.capture.path.read_text().splitlines()]
        self.assertEqual([r['deadline_mono_ns'] for r in rows if r['event']=='readiness_start'],[600000000])
        self.assertEqual([r['result'] for r in rows if r['event']=='check_end'],['not_ready','not_ready','ready','not_ready'])
        self.assertEqual(rows[-1]['event'],'readiness_timeout')
        self.assertEqual(rows[-1]['phase'],'ui')

    def test_child_trace_failure_and_limit_are_nonfatal_and_do_not_log_content(self):
        for failure in (True,False):
            trace = self.root/('unwritable' if failure else 'bounded.jsonl')
            if failure: trace.mkdir()
            code = self.root/'child.cjs'
            code.write_text("const {startupMark}=require("+json.dumps(str(ROOT/'scripts/startup-preload.cjs'))+"); for(let i=0;i<3000;i++) startupMark('node_entry','secret'); startupMark('owner-content'); process.stdout.write('alive');")
            env = dict(PATH=os.environ['PATH'],ZEROOS_STARTUP_CAPTURE='1',ZEROOS_STARTUP_ATTEMPT='attempt-synthetic',
                       ZEROOS_STARTUP_ROLE='api',ZEROOS_STARTUP_TRACE_PATH=str(trace),SECRET_SENTINEL='owner-content')
            result = subprocess.run([shutil.which('node'),'--require',str(ROOT/'scripts/startup-preload.cjs'),str(code)],env=env,capture_output=True,timeout=10)
            self.assertEqual(result.returncode,0)
            self.assertEqual(result.stdout,b'alive')
            if failure:
                self.assertIn(b'capture incomplete',result.stderr)
            else:
                rows = [json.loads(line) for line in trace.read_text().splitlines()]
                self.assertEqual(len(rows),2048)
                self.assertEqual(rows[-1]['event'],'trace_limit')
                self.assertNotIn('secret',trace.read_text())
                self.assertNotIn('owner-content',trace.read_text())
                self.assertNotIn('child_exit',[r['event'] for r in rows])

    def test_off_by_default_and_capture_directory_failure_leave_spawn_order_intact(self):
        (self.root/'node_modules/tsx/dist').mkdir(parents=True)
        (self.root/'node_modules/tsx/dist/loader.mjs').write_text('// stub')
        for enabled in ('0','1'):
            calls=[]
            class Child:
                pid=46000
                def __init__(self): self.stdout=io.BytesIO()
                def poll(self): return None
            def spawn(args,**kwargs): calls.append((args,kwargs)); return Child()
            def stop(*args): launcher.requested_exit=True; return False
            launcher.requested_exit=False
            with mock.patch.object(launcher,'ROOT',self.root), \
                 mock.patch.dict(os.environ,{'ZEROOS_STARTUP_CAPTURE':enabled}), \
                 mock.patch.object(launcher,'StartupCapture',side_effect=OSError('synthetic')), \
                 mock.patch.object(launcher,'port_busy',return_value=False), \
                 mock.patch.object(launcher,'resolve_owned_node',return_value='/synthetic/node'), \
                 mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/synthetic/observer','a'*64)), \
                 mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn), \
                 mock.patch.object(launcher,'handoff_browser_when_ready',side_effect=stop), \
                 mock.patch.object(launcher,'cleanup_owned_processes',return_value=True):
                self.assertEqual(launcher.main(),0)
            self.assertEqual(calls[0][0][-1],'api')
            self.assertIn('ui',calls[1][0])
            for args,kw in calls:
                self.assertIn('--require',args)
                self.assertEqual(len(kw['pass_fds']),1)
                self.assertNotIn('ZEROOS_STARTUP_CAPTURE',kw['env'])
                self.assertEqual(kw['stdout'],subprocess.PIPE)

    def test_child_trace_failure_with_closed_stderr_still_exits_normally(self):
        trace = self.root/'unwritable'
        trace.mkdir()
        # Initialize both pipe streams before closing fd2; Node24 lazy stdout
        # initialization after closing an already initialized stderr aborts in Node itself.
        code = "void process.stdout; void process.stderr; require('node:fs').closeSync(2); require("+json.dumps(str(ROOT/'scripts/startup-preload.cjs'))+"); process.stdout.write('alive');"
        env = dict(PATH=os.environ['PATH'],ZEROOS_STARTUP_CAPTURE='1',ZEROOS_STARTUP_ATTEMPT='attempt-failure',
                   ZEROOS_STARTUP_ROLE='api',ZEROOS_STARTUP_TRACE_PATH=str(trace))
        result = subprocess.run([shutil.which('node'),'-e',code],env=env,capture_output=True,timeout=10)
        self.assertEqual(result.stdout,b'alive')
        self.assertEqual(result.returncode,0)

    def test_default_vite_bundle_and_reevaluation_share_process_writer(self):
        # Regression: local CJS code bundled by Vite must share native --require
        # state, including its failed/limited latch and exit registration.
        driver = r"""
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const [root, vite, mode] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const helper = path.join(root, 'scripts/startup-preload.cjs');
const trace = process.env.ZEROOS_STARTUP_TRACE_PATH;
const native = require(helper);
const originalListeners = process.listenerCount('exit');
require(helper);
await import(pathToFileURL(path.join(root, 'scripts/startupTrace.mjs')));
await import(pathToFileURL(path.join(root, 'scripts/startupTrace.mjs')));
if (process.listenerCount('exit') !== originalListeners) throw Error('native control');
native.startupMark('node_entry');
if (mode.endsWith('failure')) {
  fs.unlinkSync(trace); fs.mkdirSync(trace);
  native.startupMark('node_entry'); fs.rmdirSync(trace);
}
let other = native;
let before = process.listenerCount('exit');
let dependencies = [];
if (mode.startsWith('vite')) {
  const { loadConfigFromFile } = await import(pathToFileURL(vite));
  before = process.listenerCount('exit');
  const loaded = await loadConfigFromFile({command:'serve',mode:'development'}, path.join(root,'vite.config.ts'), root, 'silent');
  other = {startupMark:loaded.config.probeMark}; dependencies=loaded.dependencies;
} else if (mode.startsWith('wrapper')) {
  const copy={exports:{}};
  new Function('require','module','exports',fs.readFileSync(helper,'utf8'))(require,copy,copy.exports);
  other=copy.exports;
}
const after = process.listenerCount('exit');
for(let i=0;i<(mode.endsWith('bound')?3000:1);i++) native.startupMark('node_entry');
for(let i=0;i<(mode.endsWith('bound')?3000:1);i++) other.startupMark('vite_config_resolved','SECRET_SENTINEL');
fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({before,after,dependencies}));
"""
        for mode in ('native','vite-normal','vite-bound','vite-failure','wrapper-normal','wrapper-bound','wrapper-failure','vite-off','wrapper-off'):
            with self.subTest(mode=mode):
                fixture = (self.root/mode).resolve()
                (fixture/'scripts').mkdir(parents=True)
                (fixture/'node_modules').mkdir()
                (fixture/'tmp').mkdir()
                (fixture/'package.json').write_text('{"type":"module"}')
                for name in ('startup-preload.cjs','startupTrace.mjs'):
                    shutil.copyfile(ROOT/'scripts'/name,fixture/'scripts'/name)
                (fixture/'vite.config.ts').write_text("import { startupMark } from './scripts/startupTrace.mjs'; startupMark('vite_config_resolved'); export default {probeMark:startupMark};")
                (fixture/'driver.mjs').write_text(driver)
                trace = fixture/'trace.jsonl'
                env = dict(PATH=os.environ['PATH'],TMPDIR=str(fixture/'tmp'),ZEROOS_STARTUP_CAPTURE='0' if mode.endswith('off') else '1',
                           ZEROOS_STARTUP_ATTEMPT='attempt-writer',ZEROOS_STARTUP_ROLE='ui',ZEROOS_STARTUP_TRACE_PATH=str(trace),OWNER_CONTENT='SECRET_SENTINEL')
                command = [shutil.which('node'),'--require',str(fixture/'scripts/startup-preload.cjs'),str(fixture/'driver.mjs'),str(fixture),str(ROOT/'node_modules/vite/dist/node/index.js'),mode]
                result = subprocess.run(command,cwd=fixture,env=env,capture_output=True,timeout=15)
                self.assertEqual(result.returncode,0,result.stderr)
                metadata = json.loads((fixture/'result.json').read_text())
                self.assertEqual(metadata['before'],metadata['after'],'no second exit registration')
                if mode.startswith('vite'):
                    self.assertIn(str(fixture/'scripts/startup-preload.cjs'),metadata['dependencies'])
                    self.assertIn(str(fixture/'scripts/startupTrace.mjs'),metadata['dependencies'])
                if mode.endswith('off'):
                    if trace.exists(): self.assertNotIn('js_preload',trace.read_text())
                    continue
                if mode.endswith('failure'):
                    self.assertFalse(trace.exists(),'failure latch must survive bundled evaluation')
                    continue
                rows = [json.loads(line) for line in trace.read_text().splitlines()]
                self.assertEqual(sum(r['event']=='js_preload' for r in rows),1)
                self.assertEqual([r['sequence'] for r in rows],list(range(len(rows))))
                self.assertEqual(len({int(r['monotonic_ns'])-round(r['elapsed_ms']*1e6) for r in rows}),1)
                self.assertEqual(len({(r['attempt'],r['role'],r['pid'],r['clock_domain']) for r in rows}),1)
                self.assertNotIn('SECRET_SENTINEL',trace.read_text())
                if mode.endswith('bound'):
                    self.assertEqual(len(rows),2048)
                    self.assertEqual(rows[-1]['event'],'trace_limit')
                else:
                    self.assertEqual(sum(r['event']=='child_exit' for r in rows),1)

if __name__ == '__main__':
    unittest.main(verbosity=2)
