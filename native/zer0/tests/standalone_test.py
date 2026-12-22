"""Profile regression tests using disposable paths and synthetic children only."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
import launcher
from raw_log_retention import RawLogRetention, _validate_attempt_metadata, RawLogRetentionError
from frontend_resources import resource_inventory, verify_frontend, resolve_frontend
from startup_progress import StartupProgress, StartupPolicy

class StandaloneTests(unittest.TestCase):
    def test_closed_profiles_preserve_development_commands(self):
        dev = launcher.launch_commands('/fixture', '/node')
        self.assertEqual([role for role, _ in dev], ['api', 'ui'])
        self.assertIn('ui', dev[1][1])
        self.assertTrue(hasattr(launcher, 'launch_profile'), 'closed profile contract required')
        self.assertEqual(launcher.launch_profile('packaged-backend').roles, ('api',))
        self.assertEqual(launcher.launch_profile('packaged-backend').ports, (8787,))
        self.assertEqual(launcher.launch_profile('packaged-desktop').ports, (8787, 8080, 8090))
        with self.assertRaises(ValueError): launcher.launch_profile('custom')
        backend = launcher.launch_commands('/fixture', '/node', profile='packaged-backend')
        self.assertEqual(backend, (dev[0],))

    def test_api_only_handoff_never_probes_or_opens_ui(self):
        with mock.patch.object(launcher, 'wait_ready', return_value=True) as ready, mock.patch.object(launcher, 'ui_ready', side_effect=AssertionError('UI probe')), mock.patch.object(launcher, 'open_browser', side_effect=AssertionError('browser')):
            self.assertTrue(launcher.handoff_browser_when_ready([], Path('/fixture'), profile='packaged-backend'))
            self.assertEqual(ready.call_count, 1)

    def test_schema3_api_capture_has_no_fabricated_ui_collector_and_keeps_slots(self):
        with tempfile.TemporaryDirectory() as root:
            retention = RawLogRetention(Path(root))
            attempt = retention.begin(profile='packaged-backend')
            self.assertEqual(set(attempt.collectors), {'api'})
            self.assertEqual((attempt.directory/'ui.log').read_bytes(), b'')
            self.assertEqual(list((attempt.directory/'ui-tail').iterdir()), [])
            attempt.start_collector('api', io.BytesIO(b'API evidence'))
            settled = attempt.settle('success')
            self.assertTrue(settled.settled and settled.capture_complete)
            metadata = json.loads(attempt.metadata_path.read_text())
            self.assertEqual(metadata['schema'], 3)
            self.assertEqual(metadata['profile'], 'packaged-backend')
            self.assertEqual(metadata['rolesStarted'], ['api'])
            _validate_attempt_metadata(metadata, attempt.directory.name)
            retention._scan()
            metadata['profile']='development'
            with self.assertRaises(RawLogRetentionError): _validate_attempt_metadata(metadata, attempt.directory.name)

    def test_profile_preflight_never_touches_frontend_port_for_backend(self):
        for profile, expected in [('development',[8787,8080,8090]), ('packaged-backend',[8787]), ('packaged-desktop',[8787,8080,8090])]:
            with tempfile.TemporaryDirectory() as root:
                before=Path.cwd()
                try:
                    with mock.patch('pwd.getpwuid',return_value=mock.Mock(pw_dir=str(root))), mock.patch.object(launcher,'ROOT',Path(root)), mock.patch.object(launcher,'port_busy',return_value=False) as ports, mock.patch.object(launcher,'resolve_owned_node',side_effect=launcher.RuntimeProvisioningError('fixture refusal')), mock.patch.object(launcher.subprocess,'Popen',side_effect=AssertionError('spawn')), mock.patch.object(launcher,'log'):
                        self.assertEqual(launcher.main(profile=profile,browser_handoff=False),1)
                        self.assertEqual([call.args[0] for call in ports.call_args_list],expected)
                finally: os.chdir(before)

    def test_packaged_desktop_uses_same_native_helper_and_static_identity(self):
        frontend=dict(helper=Path('/fixture/native/frontend/zeroos-frontend'),manifest=Path('/fixture/frontend/manifest.json'),digest='a'*64)
        commands=launcher.launch_commands('/fixture','/node',profile='packaged-desktop',frontend=frontend)
        self.assertEqual(commands[1],('ui',[str(frontend['helper']),'--manifest',str(frontend['manifest']),'--digest','a'*64]))
        self.assertNotIn('vite',str(commands))
        with mock.patch.object(launcher,'wait_ready',return_value=True) as ready, mock.patch.object(launcher,'open_browser') as browser:
            self.assertTrue(launcher.handoff_browser_when_ready([],Path('/fixture'),profile='packaged-desktop',frontend=frontend))
            self.assertEqual(ready.call_count,2);browser.assert_called_once()

    def test_schema3_partial_failure_does_not_fabricate_success(self):
        for profile in ('development','packaged-backend','packaged-desktop'):
            with tempfile.TemporaryDirectory() as root:
                retention=RawLogRetention(Path(root));attempt=retention.begin(profile=profile)
                attempt.start_collector('api',io.BytesIO(b'api'))
                outcome='failed' if profile=='packaged-backend' else 'spawn_failed'
                result=attempt.settle(outcome)
                self.assertTrue(result.settled)
                metadata=json.loads(attempt.metadata_path.read_text())
                self.assertEqual(metadata['rolesStarted'],['api'])
                self.assertEqual(result.capture_complete,profile=='packaged-backend')
                _validate_attempt_metadata(metadata,attempt.directory.name)
                retention._scan()

    def test_api_only_progress_rejects_unexpected_ui_role(self):
        progress=StartupProgress('attempt-api','session',profile='packaged-backend')
        self.addCleanup(progress.close)
        with self.assertRaises(ValueError):progress.start('ui')

    def test_manifest_binds_exact_bytes_and_inventory(self):
        import hashlib
        with tempfile.TemporaryDirectory() as root:
            root=Path(root).resolve();data=b'<html>offline</html>'
            files={path:dict(sha256=hashlib.sha256(data).hexdigest(),size=len(data),mime='text/html; charset=utf-8') for path in ('index.html','zer0.html')}
            digest=hashlib.sha256(resource_inventory(files)).hexdigest()
            for path in files:(root/path).write_bytes(data)
            manifest=root/'manifest.json';manifest.write_text(json.dumps(dict(schema=1,protocol=1,digest=digest,files=files)))
            self.assertEqual(verify_frontend(manifest,digest)['digest'],digest)
            (root/'index.html').write_bytes(b'changed')
            with self.assertRaises(ValueError):verify_frontend(manifest,digest)
            (root/'index.html').write_bytes(data);(root/'extra.txt').write_bytes(b'extra')
            with self.assertRaises(ValueError):verify_frontend(manifest,digest)

    def test_all_profiles_spawn_only_expected_children_and_cleanup_retained_subset(self):
        frontend=dict(helper=Path('/fixture/native/frontend/zeroos-frontend'),manifest=Path('/fixture/frontend/manifest.json'),digest='a'*64)
        for profile in ('development','packaged-backend','packaged-desktop'):
            for fail_second in (False,True):
                with tempfile.TemporaryDirectory() as root:
                    root=Path(root);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('// fixture')
                    before=Path.cwd();children=[];commands=[];cleaned=[]
                    def spawn(args,**kwargs):
                        commands.append(args)
                        if fail_second and len(commands)==2:raise OSError('fixture second child failure')
                        child=mock.Mock(pid=70000+len(commands),stdout=io.BytesIO(b'fixture log'));child.poll.return_value=None;children.append(child);return child
                    def handoff(*args,**kwargs):launcher.requested_exit=True;return True
                    try:
                        with mock.patch('pwd.getpwuid',return_value=mock.Mock(pw_dir=str(root))), mock.patch.object(launcher,'ROOT',root), mock.patch.object(launcher,'port_busy',return_value=False), mock.patch.object(launcher,'resolve_owned_node',return_value='/node'), mock.patch.object(launcher,'packaged_tool_environment',return_value={'ZEROOS_RECOVERY_OBSERVER_PATH':'/fixture/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'a'*64}), mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/observer','b'*64)), mock.patch.object(launcher,'resolve_frontend',return_value=frontend), mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn), mock.patch.object(launcher,'handoff_browser_when_ready',side_effect=handoff), mock.patch.object(launcher,'cleanup_owned_processes',side_effect=lambda owned:cleaned.extend(owned) or True), mock.patch.object(launcher,'log'):
                            result=launcher.main(profile=profile,browser_handoff=False)
                        expected_roles=launcher.launch_profile(profile).roles
                        self.assertEqual(len(commands),len(expected_roles));self.assertEqual(cleaned,children)
                        metadata=json.loads(next((root/'.zeroos-runtime/raw-launch-attempts').glob('attempt-*/attempt.json')).read_text())
                        self.assertEqual(metadata['profile'],profile)
                        failure=fail_second and len(expected_roles)==2
                        self.assertEqual(result,1 if failure else 0)
                        self.assertEqual(metadata['outcome'],'spawn_failed' if failure else 'success')
                        self.assertEqual(metadata['rolesStarted'],['api'] if failure else list(expected_roles))
                    finally:launcher.requested_exit=False;os.chdir(before)

    def test_build_manifest_tool_freezes_dual_entries_without_release_assembly(self):
        import frontend_resources
        self.assertTrue(hasattr(frontend_resources,'write_manifest'),'build-time manifest writer required')
        with tempfile.TemporaryDirectory() as root:
            root=Path(root).resolve();(root/'index.html').write_bytes(b'index');(root/'zer0.html').write_bytes(b'zer0')
            manifest=frontend_resources.write_manifest(root)
            self.assertEqual(verify_frontend(root/'manifest.json',manifest['digest']),manifest)
            self.assertEqual(frontend_resources.write_manifest(root),manifest)

    def test_api_only_initial_write_failure_unwinds_descriptors_and_allows_retry(self):
        import raw_log_retention
        original=raw_log_retention._atomic_json
        for fail_at in (1,2):
            with self.subTest(fail_at=fail_at), tempfile.TemporaryDirectory() as root:
                retention=RawLogRetention(Path(root));calls=0
                def fail_write(*args,**kwargs):
                    nonlocal calls
                    calls+=1
                    if calls==fail_at:raise OSError('fixture I/O failure')
                    return original(*args,**kwargs)
                with mock.patch.object(raw_log_retention,'_atomic_json',side_effect=fail_write):
                    with self.assertRaises(RawLogRetentionError):retention.begin(profile='packaged-backend')
                self.assertEqual(list(retention.root.glob('attempt-*')),[],'only newly created expected entries cleaned')
                attempt=retention.begin(profile='packaged-backend')
                attempt.start_collector('api',io.BytesIO(b'retry evidence'))
                self.assertTrue(attempt.settle('success').capture_complete)

    def test_built_pdf_mjs_worker_has_explicit_javascript_mime(self):
        import frontend_resources
        with tempfile.TemporaryDirectory() as root:
            root=Path(root).resolve();(root/'index.html').write_bytes(b'index');(root/'zer0.html').write_bytes(b'zer0')
            worker=root/'assets/pdf.worker.min-fixture.mjs';worker.parent.mkdir();worker.write_bytes(b'export const worker = "fixture";')
            manifest=frontend_resources.write_manifest(root)
            self.assertEqual(manifest['files']['assets/pdf.worker.min-fixture.mjs']['mime'],'text/javascript; charset=utf-8')
            self.assertEqual(verify_frontend(root/'manifest.json',manifest['digest']),manifest)

    def test_schema1_2_still_require_two_roles(self):
        for schema in (1,2):
            metadata=dict(schema=schema,attempt='attempt-1-x',createdWallNs=1,state='settled',outcome='success',captureComplete=True,collectorFinalized=True,rolesStarted=['api','ui'])
            if schema==2: metadata['layout']='prefix-tail-segments-v1'
            # Use writer's exact historical layout constant.
            if schema==2:
                import raw_log_retention
                metadata['layout']=raw_log_retention._LAYOUT
            _validate_attempt_metadata(metadata,'attempt-1-x')
            metadata['rolesStarted']=['api']
            with self.assertRaises(RawLogRetentionError): _validate_attempt_metadata(metadata,'attempt-1-x')

    def test_native_progress_has_fixed_stage_and_clock(self):
        progress=StartupProgress('attempt-fixture','session',profile='packaged-desktop')
        self.addCleanup(progress.close)
        channel=progress.start('ui')
        child=mock.Mock(pid=12345);child.poll.return_value=None
        progress.attach('ui',child)
        self.assertEqual(progress.stages['ui'], ('native_entry','resources_verified','static_listening'))
        record=dict(v=1,attempt='attempt-fixture',binding=channel.binding,role='ui',pid=12345,parent_pid=os.getpid(),sequence=0,event='native_entry',clock_domain='swift.uptime:12345',monotonic_ns='1')
        self.assertTrue(progress.receive('ui',record))
        record.update(sequence=1,event='resources_verified',monotonic_ns='2',clock_domain='node.hrtime:12345')
        self.assertFalse(progress.receive('ui',record))

if __name__=='__main__': unittest.main()
