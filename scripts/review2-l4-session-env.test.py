"""REVIEW2 L4: the launcher session secret reaches only the zeroOS server ('api') child.
Reuses the N2 spawn-loop harness (real launcher.main, doubles only)."""
import importlib.util, sys, unittest
from pathlib import Path
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
spec = importlib.util.spec_from_file_location('n2_launcher_env', here / 'n2-launcher-env.test.py')
n2 = importlib.util.module_from_spec(spec); spec.loader.exec_module(n2)
import launcher

SECRET = 'ZEROOS_LAUNCHER_SESSION'


class SessionSecretScope(n2.ServerOnlyEnvironment):
    def test_server_child_gets_the_session_secret(self):
        for profile in ('packaged-desktop', 'packaged-backend', 'development'):
            self.assertEqual(self.launch(profile)['api'].get(SECRET), launcher.SESSION, profile)

    def test_no_other_launched_child_gets_the_session_secret(self):
        for profile in ('packaged-desktop', 'development'):
            envs = self.launch(profile)
            self.assertEqual([name for name, env in envs.items() if SECRET in env], ['api'], profile)


# Only this file's tests; the inherited N2 tests run in their own file.
for name in [n for n in dir(n2.ServerOnlyEnvironment) if n.startswith('test_')]:
    setattr(SessionSecretScope, name, None)

if __name__ == '__main__':
    unittest.main()
