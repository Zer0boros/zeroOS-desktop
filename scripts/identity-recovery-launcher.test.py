"""Pure owner-injected launcher tests: no real HTTP, process, HOME or installed app."""
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher

class RecoveryStop(unittest.TestCase):
    def test_held_lifecycle_status_cannot_prevent_owned_safety_stop(self):
        calls = []
        now = [0]
        stopped = [False]
        def request(path, method='GET', **_kw):
            calls.append((path, method))
            if path == '/lifecycle/status': return {}  # real guard denies launcher-only Admin read
            if path == '/health': return {'service': 'zeroos-supervisor-api', 'launcherSessionValid': True, 'lifecycle': 'off' if stopped[0] else 'ready', 'shutdownComplete': stopped[0]}
            if path == '/lifecycle/stop' and method == 'POST': stopped[0] = True; return {'lifecycle': 'stopping'}
            self.fail(path)
        def sleep(_delay): now[0] += 1
        with patch.object(launcher, 'request', request), patch.object(launcher, 'owned_api', lambda: True), patch.object(launcher.time, 'monotonic', lambda: now[0]), patch.object(launcher.time, 'sleep', sleep), patch.object(launcher, 'log'), patch.object(launcher, 'capture_event'):
            self.assertTrue(launcher.graceful_stop(deadline=3))
        self.assertEqual(calls.count(('/lifecycle/stop', 'POST')), 1)

    def test_wrong_or_unowned_service_never_receives_stop_or_confirms_off(self):
        for owned,health in [(False,{'service':'zeroos-supervisor-api','launcherSessionValid':True,'lifecycle':'off'}),(True,{'service':'other','launcherSessionValid':True,'lifecycle':'off'}),(True,{'service':'zeroos-supervisor-api','launcherSessionValid':False,'lifecycle':'off'}),(True,{'service':'zeroos-supervisor-api','launcherSessionValid':'true','lifecycle':'off'}),(True,{})]:
            with self.subTest(owned=owned,health=health):
                calls=[];now=[0]
                def request(path,method='GET',**_kw):calls.append((path,method));return health if path=='/health' else {}
                def sleep(_):now[0]+=1
                with patch.object(launcher,'request',request),patch.object(launcher,'owned_api',lambda:owned),patch.object(launcher.time,'monotonic',lambda:now[0]),patch.object(launcher.time,'sleep',sleep),patch.object(launcher,'log'),patch.object(launcher,'capture_event'):
                    self.assertFalse(launcher.graceful_stop(deadline=3))
                self.assertFalse(any(method=='POST' for _,method in calls))
    def test_owned_stop_ack_without_off_is_not_success(self):
        calls=[];now=[0]
        def request(path,method='GET',**_kw):
            calls.append((path,method))
            if path=='/health':return {'service':'zeroos-supervisor-api','launcherSessionValid':True,'lifecycle':'ready'}
            if method=='POST':return {'lifecycle':'stopping'}
            return {}
        def sleep(_):now[0]+=1
        with patch.object(launcher,'request',request),patch.object(launcher,'owned_api',lambda:True),patch.object(launcher.time,'monotonic',lambda:now[0]),patch.object(launcher.time,'sleep',sleep),patch.object(launcher,'log'),patch.object(launcher,'capture_event'):
            self.assertFalse(launcher.graceful_stop(deadline=3))
        self.assertEqual(calls.count(('/lifecycle/stop','POST')),1)

if __name__ == '__main__': unittest.main()
