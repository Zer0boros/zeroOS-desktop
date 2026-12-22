"""69169 N2 (option c): the launcher sets ZEROOS_P3_REMOVE_TAILNET_NODE=1 for the zeroOS server child only.
Drives the real launcher.main spawn loop with doubles; no real process, lock owner, port or network."""
import contextlib, io, os, sys, tempfile, types, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher, identity_selection, qualification

KEY = 'ZEROOS_P3_REMOVE_TAILNET_NODE'


class Channel:
    write_fd = -1
    def environment(self, env): return dict(env)


class Startup:
    def __init__(self, *a, **k): self.cleanup_result = None
    def start(self, name): return Channel()
    def attach(self, name, child): pass
    def guard(self): pass
    def latch(self, *a): pass
    def close(self): pass
    def summary(self): return {}


class ServerOnlyEnvironment(unittest.TestCase):
    def launch(self, profile='packaged-desktop', constant=None, inherited=None, interpreter=None):
        temp = tempfile.TemporaryDirectory(prefix='n2-launcher-'); self.addCleanup(temp.cleanup)
        release = Path(temp.name).resolve(); (release / 'node_modules/tsx/dist').mkdir(parents=True)
        (release / 'node_modules/tsx/dist/loader.mjs').write_text('// synthetic')
        spawned = []
        def popen(args, env=None, **kwargs):
            spawned.append((args[0], dict(env)))
            return types.SimpleNamespace(pid=40000 + len(spawned), stdout=io.BytesIO(b''))
        def ready(*a, **k):
            launcher.requested_exit = True
            return False
        raw = types.SimpleNamespace(directory=release / 'attempt-synthetic', diagnostic_hint=lambda: 'synthetic',
                                    start_collector=lambda *a: None,
                                    settle=lambda outcome: types.SimpleNamespace(settled=True, capture_complete=True))
        commands = [('api', ['api-child']), ('ui', ['ui-child'])] if profile != 'packaged-backend' else [('api', ['api-child'])]
        patches = [(launcher, 'ROOT', release), (identity_selection, 'select', lambda _: {'mode': 'legacy-disabled'}),
                   (qualification, 'require_free_ports', lambda: None), (launcher, 'layer_one_scope', lambda _: (release, release)),
                   (launcher, 'hold_layer_one_locks', lambda *a, **k: (0, interpreter)), (launcher, 'port_busy', lambda _: False),
                   (launcher, 'resolve_owned_node', lambda _: '/synthetic/node'), (launcher, 'resolve_frontend', lambda _: None),
                   (launcher, 'packaged_tool_environment', lambda *args: {'ZEROOS_RECOVERY_OBSERVER_PATH':'/synthetic/observer','ZEROOS_RECOVERY_OBSERVER_SHA256':'a'*64}),
                   (launcher, 'fixed_recovery_observer', lambda _: ('/synthetic/observer', 'a' * 64)),
                   (launcher, 'build_run_environment', lambda *a: {}), (launcher, 'volume_identity_environment', lambda *a: {}),
                   (launcher, 'RawLogRetention', lambda _: types.SimpleNamespace(begin=lambda **k: raw)),
                   (launcher, 'launch_commands', lambda *a, **k: commands), (launcher, 'StartupProgress', Startup),
                   (launcher, 'handoff_browser_when_ready', ready), (launcher, 'cleanup_owned_processes', lambda *a, **k: True),
                   (launcher, 'log', lambda *a, **k: None), (launcher.subprocess, 'Popen', popen)]
        if constant is not None:
            patches.append((launcher, 'P3_REMOVE_TAILNET_NODE_DEFAULT', constant))
        before = dict(os.environ)
        old_cwd = Path.cwd(); launcher.requested_exit = False
        try:
            with contextlib.ExitStack() as stack:
                for target, name, value in patches:
                    stack.enter_context(mock.patch.object(target, name, value))
                stack.enter_context(mock.patch.dict(os.environ, {launcher.RELEASE_MLX_PYTHON: '/ambient/python'}))
                before = dict(os.environ)
                if inherited is not None:
                    stack.enter_context(mock.patch.dict(os.environ, {KEY: inherited}))
                    before = dict(os.environ)
                launcher.main(browser_handoff=False, profile=profile)
                self.assertEqual(dict(os.environ), before, "the launcher's own environment is never changed")
        finally:
            os.chdir(old_cwd); launcher.requested_exit = False
        self.assertNotIn(KEY, os.environ)
        self.assertEqual([name for name, _ in spawned], [args[0] for _, args in commands], 'every launched child was observed')
        return {name.split('-')[0]: env for name, env in spawned}

    def test_only_the_api_receives_the_verified_mlx_interpreter(self):
        key = launcher.RELEASE_MLX_PYTHON
        for interpreter in (None, Path('/verified/mlx/python')):
            with self.subTest(interpreter=interpreter):
                envs = self.launch(interpreter=interpreter)
                self.assertEqual(envs['api'].get(key), str(interpreter) if interpreter else None)
                self.assertNotIn(key, envs['ui'])

    def test_server_child_gets_the_flag(self):
        for profile in ('packaged-desktop', 'packaged-backend', 'development'):
            envs = self.launch(profile)
            self.assertEqual(envs['api'].get(KEY), '1', profile + ': the zeroOS server child runs with N2 on')

    def test_no_other_launched_child_gets_it(self):
        for profile in ('packaged-desktop', 'development'):
            envs = self.launch(profile)
            self.assertEqual([name for name, env in envs.items() if KEY in env], ['api'], profile)

    def test_launcher_environment_is_unchanged(self):
        self.assertNotIn(KEY, os.environ)
        self.launch()
        self.assertNotIn(KEY, os.environ)

    def test_constant_false_sets_nothing(self):
        envs = self.launch(constant=False)
        self.assertEqual([name for name, env in envs.items() if KEY in env], [], 'off: the flag is absent everywhere')

    def test_the_constant_wins_over_an_inherited_operator_value(self):
        envs = self.launch(constant=False, inherited='1')
        self.assertEqual([name for name, env in envs.items() if KEY in env], [], 'off wins: an inherited value never reaches a child')
        envs = self.launch(inherited='0')
        self.assertEqual(envs['api'][KEY], '1'); self.assertNotIn(KEY, envs['ui'])

    def test_one_obvious_constant_defaults_on(self):
        self.assertIs(launcher.P3_REMOVE_TAILNET_NODE_DEFAULT, True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
