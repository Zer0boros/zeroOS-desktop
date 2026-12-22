import contextlib
import io
import sys
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import launcher
from rollback_kit import inventory_digest


class PackagedHelpers(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.release = Path(temporary.name).resolve() / 'releases' / 'fixture'
        self.runtime = self.release / '.zeroos-runtime'
        self.runtime.mkdir(parents=True)
        self.rows = [dict(path='.', type='directory', mode=448, bytes=0)]
        self.helpers = {}
        for role in ('coding-recovery-observer', 'coding-build-gate', 'zeroos-volume-identity'):
            path = self.runtime / (role + '-' + 'b' * 64)
            path.write_bytes(role.encode())
            path.chmod(0o700)
            self.rows.append(dict(path=str(path.relative_to(self.release)), mode=448, type='file',
                                  bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
            self.helpers[role] = path
        self.proof = self.release.parent / 'fixture.inventory.json'
        self.write_inventory()

    def write_inventory(self):
        raw = json.dumps(dict(schema=1, files=self.rows, digest=inventory_digest(self.rows))).encode()
        self.proof.write_bytes(raw)
        self.pin = hashlib.sha256(raw).hexdigest()

    def bind(self):
        with mock.patch.object(launcher.subprocess, 'run', side_effect=AssertionError('compiler called')):
            return launcher.packaged_tool_environment(self.runtime, '/fixture/node', self.pin)

    def test_first_run_empty_catalog_requires_the_exact_release_inventory_row_and_bytes(self):
        member = 'shared/first-run-model-variants.json'
        file = self.release/member
        file.parent.mkdir()
        raw = (Path(launcher.__file__).resolve().parents[1]/member).read_bytes()
        self.assertEqual(raw, b'{"schema":1,"variants":[]}\n')
        file.write_bytes(raw)
        key = 'ZEROOS_RELEASE_MODEL_VARIANTS_SHA256'
        self.assertNotIn(key, self.bind())
        self.rows.append(dict(path=member, type='file', mode=file.stat().st_mode & 0o777,
                              bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest()))
        self.write_inventory()
        observed = self.bind()
        self.assertEqual(launcher.server_only_environment('api', observed).get(key), hashlib.sha256(raw).hexdigest())
        self.assertNotIn(key, launcher.server_only_environment('frontend', observed))
        file.write_bytes(raw.replace(b'[]', b'{}'))
        self.assertNotIn(key, self.bind())
        file.unlink()
        self.assertNotIn(key, self.bind())

    def test_verified_catalog_bytes_reach_only_the_api(self):
        import base64
        member = 'shared/first-run-model-variants.json'
        file = self.release/member
        file.parent.mkdir()
        raw = b'{"schema":1,"variants":[{"fixture":true}]}'
        file.write_bytes(raw)
        self.rows.append(dict(path=member, type='file', mode=file.stat().st_mode & 0o777,
                              bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest()))
        self.write_inventory()
        env = self.bind()
        key = 'ZEROOS_RELEASE_MODEL_VARIANTS_BYTES'
        self.assertEqual(base64.b64decode(launcher.server_only_environment('api',env)[key]),raw)
        self.assertNotIn(key,launcher.server_only_environment('frontend',env))
        file.write_bytes(raw+b' ')
        self.assertNotIn(key,self.bind())

    def test_personal_inventory_pin_is_bound_and_only_reaches_api(self):
        key = 'ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256'
        self.assertNotIn(key,self.bind())
        self.rows.append(dict(path='personal-access.json',type='file',mode=0o644,bytes=2,
                              sha256=hashlib.sha256(b'{}').hexdigest()))
        self.write_inventory()
        env = self.bind()
        self.assertEqual(launcher.server_only_environment('api',env)[key],self.pin)
        self.assertNotIn(key,launcher.server_only_environment('ui',env))
        self.proof.write_bytes(self.proof.read_bytes()+b' ')
        with self.assertRaises(launcher.PackagedHelpersDamaged):
            self.bind()

    def test_only_api_gets_complete_python_pins_from_the_controller_inventory(self):
        key = 'ZEROOS_RELEASE_OMLX_PYTHON_PINS'
        names = ('bin/python3.12','Python','Resources/Python.app/Contents/MacOS/Python')
        self.assertNotIn(key,self.bind())
        pins = []
        for name in names:
            digest = hashlib.sha256(name.encode()).hexdigest()
            pins.append(digest)
            self.rows.append(dict(path='runtime/python/Python.framework/Versions/3.12/'+name,
                                  type='file',mode=0o755,bytes=100,sha256=digest))
        self.write_inventory()
        env = self.bind()
        self.assertEqual(launcher.server_only_environment('api',env)[key], ','.join(pins))
        self.assertNotIn(key,launcher.server_only_environment('frontend',env))
        self.rows.pop()
        self.write_inventory()
        self.assertNotIn(key,self.bind())

    def test_all_three_bind_without_compiling(self):
        env = self.bind()
        for key, role in [('RECOVERY_OBSERVER','coding-recovery-observer'), ('BUILD_GATE','coding-build-gate'),
                          ('VOLUME_IDENTITY','zeroos-volume-identity')]:
            self.assertEqual(env['ZEROOS_'+key+'_PATH'], str(self.helpers[role]))
            self.assertEqual(env['ZEROOS_'+key+'_SHA256'], hashlib.sha256(self.helpers[role].read_bytes()).hexdigest())

    def test_missing_observer_refuses_without_creating_anything(self):
        self.helpers['coding-recovery-observer'].unlink()
        before = set(self.runtime.iterdir())
        with self.assertRaisesRegex(RuntimeError, 'reinstall'):
            self.bind()
        self.assertEqual(set(self.runtime.iterdir()), before)

    def test_modified_gate_and_linked_volume_are_omitted(self):
        self.helpers['coding-build-gate'].write_bytes(b'x' * len('coding-build-gate'))
        os.link(self.helpers['zeroos-volume-identity'], self.runtime / 'other')
        self.assertEqual(set(self.bind()), {'ZEROOS_RECOVERY_OBSERVER_PATH','ZEROOS_RECOVERY_OBSERVER_SHA256'})

    def test_substituted_inventory_refuses(self):
        self.proof.write_bytes(self.proof.read_bytes() + b' ')
        with self.assertRaisesRegex(RuntimeError, 'reinstall'):
            self.bind()

    def test_ambiguous_observer_refuses(self):
        self.rows.append(dict(self.rows[1], path=self.rows[1]['path'].replace('b'*64,'c'*64)))
        self.write_inventory()
        with self.assertRaisesRegex(RuntimeError, 'reinstall'):
            self.bind()


DAMAGED = 'The zeroOS installation is damaged. Please reinstall zeroOS.'
ROLES = ('coding-recovery-observer', 'coding-build-gate', 'zeroos-volume-identity')


def make_release(base, parent_name='releases', with_helpers=True, backend_manifest=False):
    root = (Path(base).resolve() / parent_name / 'fixture')
    (root / 'node_modules/tsx/dist').mkdir(parents=True)
    (root / 'node_modules/tsx/dist/loader.mjs').write_text('//fixture')
    runtime = root / '.zeroos-runtime'
    runtime.mkdir(mode=0o700)
    rows = [dict(path='.', type='directory', mode=0o700, bytes=0)]
    helpers = {}
    if with_helpers:
        for role in ROLES:
            p = runtime / (role + '-' + 'b' * 64)
            p.write_bytes(('#!/bin/sh\n# ' + role + '\n').encode())
            p.chmod(0o700)
            rows.append(dict(path=str(p.relative_to(root)), type='file', mode=0o700,
                             bytes=p.stat().st_size, sha256=hashlib.sha256(p.read_bytes()).hexdigest()))
            helpers[role] = p
    if backend_manifest:
        (root / 'backend-release.json').write_text('{}')
    raw = json.dumps(dict(schema=1, files=rows, digest=inventory_digest(rows))).encode()
    (root.parent / 'fixture.inventory.json').write_bytes(raw)
    return root, helpers, hashlib.sha256(raw).hexdigest()


class Run:
    def __init__(self, root):
        self.root, self.spawned, self.compiles, self.logs, self.dev_calls = root, [], [], [], []

    def main(self, profile, extra_env, intents=False):
        frontend = dict(helper=self.root / 'helper', manifest=self.root / 'frontend/manifest.json', digest='a' * 64)

        def popen(args, **kw):
            self.spawned.append((args, kw.get('env')))
            return mock.Mock(pid=70000 + len(self.spawned), stdout=io.BytesIO(b'fixture'), poll=mock.Mock(return_value=None))

        def compile_spy(args, *a, **kw):
            self.compiles.append(args)
            raise AssertionError('compiler or helper subprocess invoked: %r' % (args,))

        def handoff(*a, **kw):
            launcher.requested_exit = True
            return True

        def dev(name):
            def f(*a, **kw):
                self.dev_calls.append(name)
                return ('/dev/observer', 'c' * 64) if name == 'observer' else {}
            return f
        before = Path.cwd()
        patches = [mock.patch('pwd.getpwuid', return_value=mock.Mock(pw_dir=str(self.root.parent))),
                   mock.patch.object(launcher, 'ROOT', self.root), mock.patch.object(launcher, 'port_busy', return_value=False),
                   mock.patch.object(launcher, 'resolve_owned_node', return_value='/node'),
                   mock.patch.object(launcher, 'resolve_frontend', return_value=frontend),
                   mock.patch.object(launcher.subprocess, 'Popen', side_effect=popen),
                   mock.patch.object(launcher.subprocess, 'run', side_effect=compile_spy),
                   mock.patch.object(launcher, 'fixed_recovery_observer', side_effect=dev('observer')),
                   mock.patch.object(launcher, 'build_run_environment', side_effect=dev('gate')),
                   mock.patch.object(launcher, 'volume_identity_environment', side_effect=dev('volume')),
                   mock.patch.object(launcher, 'handoff_browser_when_ready', side_effect=handoff),
                   mock.patch.object(launcher, 'start_zeroos_once', return_value='starting'),
                   mock.patch.object(launcher, 'owned_api', return_value=True),
                   mock.patch.object(launcher, 'cleanup_owned_processes', return_value=True),
                   mock.patch.object(launcher.time, 'sleep'),
                   mock.patch.object(launcher, 'log', side_effect=lambda *a, **k: self.logs.append(' '.join(map(str, a)))),
                   mock.patch.dict(os.environ, extra_env)]
        if intents:
            r, w = os.pipe()
            publisher = launcher.ControllerStartupPublisher(w)
            patches += [mock.patch.object(launcher.sys, 'stdin', io.StringIO('')),
                        mock.patch.object(launcher.ControllerStartupPublisher, 'from_stderr', return_value=publisher),
                        mock.patch.object(launcher, 'request', return_value={'lifecycle': 'starting'})]
        try:
            with contextlib_stack(patches):
                launcher.requested_exit = False
                if intents:
                    return launcher.main(profile=profile, browser_handoff=False, start_zeroos=True, controller_intents=True)
                if profile == 'packaged-desktop':
                    return launcher.main(profile=profile, browser_handoff=False, start_zeroos=True)
                return launcher.main(profile=profile, browser_handoff=False)
        finally:
            if intents:
                publisher.close(); os.close(r)
            os.chdir(before); launcher.requested_exit = False; launcher.controller_output = False


def contextlib_stack(patches):
    import contextlib
    stack = contextlib.ExitStack()
    for p in patches:
        stack.enter_context(p)
    return stack


HOSTILE = {'ZEROOS_RECOVERY_OBSERVER_PATH': '/tmp/evil-observer', 'ZEROOS_RECOVERY_OBSERVER_SHA256': 'e' * 64,
           'ZEROOS_BUILD_GATE_PATH': '/tmp/evil-gate', 'ZEROOS_BUILD_GATE_SHA256': 'e' * 64,
           'ZEROOS_BUILD_NODE_PATH': '/tmp/evil-node', 'ZEROOS_VOLUME_IDENTITY_PATH': '/tmp/evil-volume',
           'ZEROOS_VOLUME_IDENTITY_SHA256': 'e' * 64, 'PATH': '/tmp/evil-bin:/usr/bin:/bin'}


class ReviewerO3(unittest.TestCase):
    def test_a_unpinned_packaged_controller_refuses_before_any_child_and_exit_is_not_clean_20(self):
        with tempfile.TemporaryDirectory() as t:
            root, _, _ = make_release(t)
            run = Run(root)
            env = dict(HOSTILE)
            os.environ.pop('ZEROOS_RELEASE_HELPER_INVENTORY_SHA256', None)
            code = run.main('packaged-desktop', env, intents=True)
            print('\n[A] unpinned packaged exit code =', code, '| spawned =', len(run.spawned), '| compiles =', len(run.compiles),
                  '| dev builder calls =', run.dev_calls, '| damaged message logged =', any(DAMAGED in l for l in run.logs))
            self.assertEqual(code, 21)
            self.assertEqual(run.spawned, []); self.assertEqual(run.compiles, []); self.assertEqual(run.dev_calls, [])
            self.assertTrue(any(DAMAGED in l for l in run.logs))

    def test_b_pinned_packaged_binds_only_release_helpers_against_hostile_environment(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            run = Run(root)
            code = run.main('packaged-desktop', dict(HOSTILE, ZEROOS_RELEASE_HELPER_INVENTORY_SHA256=pin))
            self.assertEqual(code, 0, run.logs)
            self.assertEqual(run.compiles, []); self.assertEqual(run.dev_calls, [])
            self.assertEqual(len(run.spawned), 2)
            for args, env in run.spawned:
                self.assertNotIn('ZEROOS_RELEASE_HELPER_INVENTORY_SHA256', env)
                self.assertEqual(env['ZEROOS_RECOVERY_OBSERVER_PATH'], str(helpers['coding-recovery-observer']))
                self.assertEqual(env['ZEROOS_BUILD_GATE_PATH'], str(helpers['coding-build-gate']))
                self.assertEqual(env['ZEROOS_VOLUME_IDENTITY_PATH'], str(helpers['zeroos-volume-identity']))
                self.assertEqual(env['ZEROOS_BUILD_NODE_PATH'], str(Path('/node').resolve()))
                for key in ('ZEROOS_RECOVERY_OBSERVER_PATH', 'ZEROOS_BUILD_GATE_PATH', 'ZEROOS_VOLUME_IDENTITY_PATH'):
                    self.assertTrue(env[key].startswith(str(root) + '/.zeroos-runtime/'), env[key])
            print('\n[B] pinned packaged: 2 children, all three helpers bound inside the release, hostile env overridden')

    def test_c_development_profile_inside_releases_takes_packaged_branch(self):
        with tempfile.TemporaryDirectory() as t:
            root, _, _ = make_release(t, parent_name='releases')
            run = Run(root)
            code = run.main('development', {})
            self.assertEqual(code, 1); self.assertEqual(run.dev_calls, []); self.assertEqual(run.compiles, [])
            self.assertTrue(any(DAMAGED in l for l in run.logs))
            print('\n[C] development profile in releases/: refused, no builder')

    def test_d_development_profile_with_backend_manifest_takes_packaged_branch(self):
        with tempfile.TemporaryDirectory() as t:
            root, _, _ = make_release(t, parent_name='checkout', backend_manifest=True)
            run = Run(root)
            code = run.main('development', {})
            self.assertEqual(code, 1); self.assertEqual(run.dev_calls, []); self.assertEqual(run.compiles, [])
            print('\n[D] development profile with backend-release.json: refused, no builder')

    def test_e_plain_source_checkout_development_keeps_explicit_dev_builder(self):
        with tempfile.TemporaryDirectory() as t:
            root, _, _ = make_release(t, parent_name='checkout', with_helpers=False)
            run = Run(root)
            code = run.main('development', {})
            self.assertEqual(code, 0, run.logs); self.assertEqual(run.dev_calls, ['observer', 'gate', 'volume'])
            print('\n[E] source checkout development: dev builder path used (expected, explicit dev path)')

    def test_f_packaged_backend_direct_cli_in_release_refuses(self):
        with tempfile.TemporaryDirectory() as t:
            root, _, pin = make_release(t)
            run = Run(root)
            code = run.main('packaged-backend', {})
            self.assertEqual(code, 1); self.assertEqual(run.spawned, []); self.assertEqual(run.compiles, [])
            print('\n[F] direct packaged-backend launch without native pin: refused, nothing spawned, nothing compiled')

    def test_j_helpers_on_path_and_in_cwd_are_never_selected(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            evil = Path(t).resolve() / 'evil-bin'; evil.mkdir()
            for role in ROLES:
                for name in (role, role + '-' + 'b' * 64):
                    p = evil / name; p.write_bytes(helpers[role].read_bytes()); p.chmod(0o700)
            run = Run(root)
            before = Path.cwd(); os.chdir(evil)
            try:
                code = run.main('packaged-desktop', dict(HOSTILE, PATH=str(evil) + ':/usr/bin:/bin',
                                                         ZEROOS_RELEASE_HELPER_INVENTORY_SHA256=pin))
            finally:
                os.chdir(before)
            self.assertEqual(code, 0, run.logs)
            for _, env in run.spawned:
                for key in ('ZEROOS_RECOVERY_OBSERVER_PATH', 'ZEROOS_BUILD_GATE_PATH', 'ZEROOS_VOLUME_IDENTITY_PATH'):
                    self.assertTrue(env[key].startswith(str(root) + '/.zeroos-runtime/'), env[key])
            print('\n[J] same-named helpers on PATH and in the current directory: ignored')

    def test_k_invalid_gate_and_volume_drop_hostile_bindings_without_builder(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            helpers['coding-build-gate'].write_bytes(b'x' * helpers['coding-build-gate'].stat().st_size)
            helpers['zeroos-volume-identity'].unlink()
            run = Run(root)
            code = run.main('packaged-desktop', dict(HOSTILE, ZEROOS_RELEASE_HELPER_INVENTORY_SHA256=pin))
            self.assertEqual(code, 0, run.logs)
            self.assertEqual(run.dev_calls, []); self.assertEqual(run.compiles, [])
            for _, env in run.spawned:
                for key in ('ZEROOS_BUILD_GATE_PATH', 'ZEROOS_BUILD_GATE_SHA256', 'ZEROOS_BUILD_NODE_PATH',
                            'ZEROOS_VOLUME_IDENTITY_PATH', 'ZEROOS_VOLUME_IDENTITY_SHA256'):
                    self.assertNotIn(key, env)
                self.assertEqual(env['ZEROOS_RECOVERY_OBSERVER_PATH'], str(helpers['coding-recovery-observer']))
            self.assertTrue(any('Build RUN unavailable' in l for l in run.logs))
            self.assertTrue(any('Restart-stable folder identity unavailable' in l for l in run.logs))
            print('\n[K] modified gate + missing volume helper: features off, hostile inherited bindings removed, no builder')

    def test_g_symlinked_helper_refuses_observer(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            outside = Path(t).resolve() / 'outside-observer'
            outside.write_bytes(helpers['coding-recovery-observer'].read_bytes()); outside.chmod(0o700)
            helpers['coding-recovery-observer'].unlink(); helpers['coding-recovery-observer'].symlink_to(outside)
            with self.assertRaisesRegex(RuntimeError, 'reinstall'):
                launcher.packaged_tool_environment(root / '.zeroos-runtime', '/node', pin)
            print('\n[G] symlinked observer pointing outside the release: refused')

    def test_h_group_writable_helper_and_wrong_owner_mode_refuse(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            helpers['coding-recovery-observer'].chmod(0o720)
            with self.assertRaisesRegex(RuntimeError, 'reinstall'):
                launcher.packaged_tool_environment(root / '.zeroos-runtime', '/node', pin)
            print('\n[H] group-writable observer: refused')

    def test_observer_executable_with_different_safe_mode_refuses(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            helpers['coding-recovery-observer'].chmod(0o500)
            with self.assertRaisesRegex(RuntimeError, 'reinstall'):
                launcher.packaged_tool_environment(root / '.zeroos-runtime', '/node', pin)

    def test_i_symlinked_inventory_refuses(self):
        with tempfile.TemporaryDirectory() as t:
            root, helpers, pin = make_release(t)
            proof = root.parent / 'fixture.inventory.json'
            moved = Path(t).resolve() / 'moved.inventory.json'
            proof.rename(moved); proof.symlink_to(moved)
            with self.assertRaisesRegex(RuntimeError, 'reinstall'):
                launcher.packaged_tool_environment(root / '.zeroos-runtime', '/node', pin)
            print('\n[I] symlinked inventory proof: refused')



if __name__ == '__main__':
    unittest.main()
