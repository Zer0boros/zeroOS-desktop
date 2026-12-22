"""One-shot Start uses existing launcher ownership/session; no real HTTP/processes."""
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
import launcher

class StartTests(unittest.TestCase):
    def test_opt_in_only_and_correct_profile(self):
        with mock.patch.object(launcher, 'main', return_value=0) as main:
            launcher.cli(['--profile','packaged-desktop','--no-browser'])
            main.assert_called_once_with(browser_handoff=False,profile='packaged-desktop')
        with mock.patch.object(launcher, 'main', return_value=0) as main:
            launcher.cli(['--profile','packaged-desktop','--no-browser','--start-zeroos'])
            main.assert_called_once_with(browser_handoff=False,profile='packaged-desktop',start_zeroos=True)

    def test_owned_identity_then_exactly_one_authenticated_request(self):
        self.assertTrue(hasattr(launcher,'start_zeroos_once'),'one-shot Start is absent')
        for owned,reply in [(False,{'lifecycle':'starting'}),(True,{}),(True,{'lifecycle':'startup_failed'}),(True,{'lifecycle':'recovery'})]:
            with mock.patch.object(launcher,'owned_api',return_value=owned), mock.patch.object(launcher,'request',return_value=reply) as request:
                with self.assertRaises(RuntimeError):launcher.start_zeroos_once()
                self.assertEqual(request.call_count,1 if owned else 0)
        for lifecycle in ['starting','ready','active']:
            events=[]
            with mock.patch.object(launcher,'owned_api',side_effect=lambda **kw:events.append('owned') or True), mock.patch.object(launcher,'request',side_effect=lambda *a,**kw:events.append((a,kw)) or {'lifecycle':lifecycle}):
                self.assertEqual(launcher.start_zeroos_once(),lifecycle)
            self.assertEqual(events,['owned',(('/lifecycle/start','POST'),{'timeout':3,'limit':65536})])

    def test_existing_request_keeps_private_session_header(self):
        response=mock.MagicMock();response.__enter__.return_value.read.return_value=b'{"lifecycle":"starting"}'
        with mock.patch.object(launcher.urllib.request,'urlopen',return_value=response) as opener:
            self.assertEqual(launcher.request('/lifecycle/start','POST',timeout=3,limit=65536),{'lifecycle':'starting'})
        request=opener.call_args.args[0]
        self.assertEqual(request.full_url,'http://127.0.0.1:8787/lifecycle/start')
        self.assertEqual(request.get_method(),'POST')
        self.assertEqual(request.get_header('X-zeroos-session'),launcher.SESSION)

    def test_real_packaged_main_orders_handoff_start_and_browser_shutdown_cleanup(self):
        self.assertTrue(hasattr(launcher,'start_zeroos_once'),'one-shot Start is absent')
        for opted,handoff,refused in [(False,True,False),(True,True,False),(True,False,False),(True,True,True)]:
            with tempfile.TemporaryDirectory() as temporary:
                root=Path(temporary);(root/'node_modules/tsx/dist').mkdir(parents=True);(root/'node_modules/tsx/dist/loader.mjs').write_text('// fixture')
                before=Path.cwd();events=[];children=[]
                frontend=dict(helper=root/'helper',manifest=root/'frontend/manifest.json',digest='a'*64)
                def spawn(args,**kw):
                    events.append(('spawn',args));child=mock.Mock(pid=70000+len(children),stdout=io.BytesIO(b'fixture'));child.poll.return_value=None;children.append(child);return child
                def handoff_call(*a,**kw):
                    events.append('handoff')
                    if not handoff:launcher.requested_exit=True
                    return handoff
                def start():
                    events.append('start')
                    if refused:raise RuntimeError('Start refused by actual admission fixture')
                    return 'starting'
                try:
                    with mock.patch('pwd.getpwuid',return_value=mock.Mock(pw_dir=str(root))), mock.patch.object(launcher,'ROOT',root),mock.patch.object(launcher,'port_busy',return_value=False),mock.patch.object(launcher,'resolve_owned_node',return_value='/node'),mock.patch.object(launcher,'resolve_frontend',return_value=frontend),mock.patch.object(launcher,'packaged_tool_environment',return_value={'ZEROOS_RECOVERY_OBSERVER_PATH':'/fixture/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'a'*64}), mock.patch.object(launcher,'fixed_recovery_observer',return_value=('/observer','b'*64)),mock.patch.object(launcher.subprocess,'Popen',side_effect=spawn),mock.patch.object(launcher,'handoff_browser_when_ready',side_effect=handoff_call),mock.patch.object(launcher,'start_zeroos_once',side_effect=start),mock.patch.object(launcher,'owned_api',return_value=True),mock.patch.object(launcher,'request',return_value={'lifecycle':'off','shutdownCompletedAt':1}),mock.patch.object(launcher,'cleanup_owned_processes',side_effect=lambda own:events.append(('cleanup',list(own))) or True),mock.patch.object(launcher,'log'):
                        self.assertEqual(launcher.main(profile='packaged-desktop',browser_handoff=False,start_zeroos=opted),1 if refused else 0)
                    self.assertEqual(len(children),2)
                    self.assertEqual(events.count('start'),int(opted and handoff))
                    if opted and handoff:self.assertLess(events.index('handoff'),events.index('start'))
                    self.assertEqual(events[-1],('cleanup',children))
                    self.assertNotIn('vite',str(events))
                finally:launcher.requested_exit=False;os.chdir(before)

if __name__=='__main__':unittest.main()
