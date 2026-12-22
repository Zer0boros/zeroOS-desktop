"""X1: prove the enrolled Update checkpoint on the real disposable Setup workspace."""
from contextlib import ExitStack
from copy import deepcopy
from dataclasses import replace
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
import launcher
from unittest.mock import patch

from installer_checkpoint_set import checkpoint_binding_digest
import installer_enrolled_cutover as cutover
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
import installed_controller_handoff as locks
import release_preflight
import restore_promotion


HISTORY = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-history.test.py')))
MODEL_FILE = 'model-library.json'
OLD_MODEL = (b'{ "version":1,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,'
             b'"research":null},"overrides":[],"autoPick":false }\n')
FORWARD_MODEL = (b'{"version":2,"folders":[],"approvals":[],"assignments":{"chat":null,"coding":null,'
                 b'"research":null,"vision":null,"image":null},"overrides":[],"autoPick":false}\n')
OLD_DATA = b'fixture data before update\n'
FORWARD_DATA = b'fixture data changed after the checkpoint\n'


class FixtureInterruption(Exception):
    """Interrupt the disposable attempt at the app publication boundary."""


def contents(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def packaged_reader(runtime, config, *, newer=False):
    """Read only the disposable selection, using the exact package's Node and dependencies."""
    code = """
        import assert from 'node:assert/strict';
        import {createModelLibrary} from './server/modelLibrary.ts';
        const library = createModelLibrary({configurationDirectory: () => process.argv[1]});
        if (process.argv[2] === 'newer') {
            assert.throws(() => library.getModelAssignments(), /Model settings could not be read safely/);
        } else {
            assert.deepEqual(library.getModelAssignments(), {chat:null, coding:null, research:null});
        }
    """
    with tempfile.TemporaryDirectory() as work:
        environment = {'HOME': work, 'TMPDIR': work, 'PATH': '/usr/bin:/bin', 'TSX_DISABLE_CACHE': '1'}
        policy = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath (param "TMP")))'
        subprocess.run(['/usr/bin/sandbox-exec', '-D', 'TMP='+str(Path(work).resolve()), '-p', policy,
                        str(runtime/'runtime/node/bin/node'), '--import', 'tsx', '--input-type=module',
                        '-e', code, str(config), 'newer' if newer else 'original'],
                       cwd=runtime, env=environment, timeout=30, check=True)


class MatchedCheckpointTests(unittest.TestCase):
    signed_runtime = None

    def setUp(self):
        fixture = HISTORY['CanonicalEnrolledHistoryTests']()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.fixture = fixture

    def assert_previous_reader_opens(self, config):
        if self.signed_runtime is not None:
            return packaged_reader(self.signed_runtime, config)
        script = """
            import assert from 'node:assert/strict';
            import {createModelLibrary} from './server/modelLibrary.ts';
            const library = createModelLibrary({configurationDirectory: () => process.argv[1]});
            assert.deepEqual(library.getModelAssignments(), {chat:null, coding:null, research:null});
        """
        subprocess.run(['node', '--import', 'tsx', '--input-type=module', '-e', script, str(config)],
                       check=True, cwd=Path(__file__).resolve().parents[1], timeout=30)

    def assert_launch_fenced(self, fixture, runtime):
        # Exercise the actual packaged start path with the engine's own marker.
        # Neither the prior reader nor a backend may run against the forward config.
        with ExitStack() as stack:
            stack.callback(os.chdir, Path.cwd())
            stack.enter_context(patch.object(launcher,'ROOT',runtime))
            stack.enter_context(patch('pwd.getpwuid',return_value=SimpleNamespace(
                pw_name='fixture',pw_dir=str(fixture.home))))
            stack.enter_context(patch.object(launcher,'controller_output',False))
            stack.enter_context(patch.object(launcher,'session_marker_path',None))
            log = stack.enter_context(patch.object(launcher,'log'))
            spawn = stack.enter_context(patch.object(launcher.subprocess,'Popen',side_effect=AssertionError('early spawn')))
            request = stack.enter_context(patch.object(launcher,'request',side_effect=AssertionError('early request')))
            # B4c (b2), gate 2026-12-07: over pending.json the launcher exits 22 with its own message.
            self.assertEqual(launcher.cli(['--profile','packaged-desktop','--no-browser','--start-zeroos']),
                             launcher.UPDATE_INTERRUPTED_EXIT)
            log.assert_any_call(launcher.UPDATE_INTERRUPTED)
            spawn.assert_not_called()
            request.assert_not_called()

    def prove(self, prior_model):
        fixture = self.fixture
        old = fixture.old
        data = old.data/'x1-disposable-content'
        data.write_bytes(OLD_DATA)
        model = old.config/MODEL_FILE
        if prior_model is not None:
            model.write_bytes(prior_model)
        self.assertEqual(contents(model), prior_model)
        self.assert_previous_reader_opens(old.config)
        previous_paths = (old.old_slots['controller'], old.old_slots['viewer'])
        previous_ids = tuple(path.stat().st_ino for path in previous_paths)
        previous_settings = (old.config/'config.json').read_bytes()

        request = replace(fixture.request, action='update')
        authority, volume = fixture.fresh.authority, fixture.fresh.volume
        observed = []
        fenced = []
        paths = locks.installation_lock_paths(fixture.support, old.config, old.data)
        with locks.lock_descriptions(paths, create_missing=False) as held, ExitStack() as stack:
            key = authority.receipt_key(create=False)
            selection = issuer._ordinary_selected(old.old_slots['runtime'])
            self.assertEqual((selection['root'], selection['configurationDirectory']), (str(old.data), str(old.config)))
            scope = {'data': selection['root'], 'config': selection['configurationDirectory'], 'zvid': [False, None]}
            driver = issuer.InstalledDriver(request, fixture.home, old.applications, fixture.incoming,
                                            fixture.prior, scope, authority, key)
            driver.held = held
            stores = cutover.layout(fixture.root, create=True)
            scope_key = cutover.derived_key(key, volume, fixture.root, fixture.reference, 'scope')
            issuer._authenticated_context(stores, request, scope_key, scope)
            driver.use_enrolled_records(key, volume, fixture.reference)
            driver.staged['runtime'].mkdir(parents=True, mode=0o700)
            engine = cutover.EnrolledCutover(driver, key, volume, fixture.reference)
            witness = {'trust': 'a'*64, 'vpn': 'b'*64}
            plan = maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, migration_bytes=0,
                                    **driver.facts(previous=True, include_witness=False), **witness)
            authority.confirm.side_effect = lambda value: maintenance.digest(maintenance.canonical(value.__dict__))

            def interrupt(previous, target):
                row, recorded = engine._read(driver.tx)
                checkpoint = engine._bound_checkpoint(row, recorded)
                copied = checkpoint._operation('config')/'snapshot'/MODEL_FILE
                segments = checkpoint._operation('config')/'manifest'
                rows = [json.loads(line) for segment in sorted(segments.glob('*.ndjson'))
                        for line in segment.read_bytes().splitlines()]
                observed.append((previous, target, recorded, row, checkpoint._load(), contents(copied),
                                 [item for item in rows if item[0] == os.fsencode(MODEL_FILE).hex()],
                                 tuple(path.stat().st_ino for path in previous_paths)))
                model.write_bytes(FORWARD_MODEL)
                data.write_bytes(FORWARD_DATA)
                self.assertEqual(json.loads(model.read_bytes())['version'], 2)
                self.assert_launch_fenced(fixture, old.old_slots['runtime'])
                fenced.append(True)
                raise FixtureInterruption()

            def verify_previous(_):
                self.assertEqual(contents(model), prior_model)
                self.assertEqual(data.read_bytes(), OLD_DATA)
                self.assert_previous_reader_opens(old.config)
                before, _, runtime = release_preflight.installed_release(
                    fixture.home, old.applications, trusted=fixture.prior)
                self.assertEqual((before['status'], runtime), ('PASS', old.old_slots['runtime']))

            stack.enter_context(patch.object(driver, 'verify_offer'))
            stack.enter_context(patch.object(driver, 'stop', side_effect=lambda: restore_promotion.require_clean_off(fixture.home)))
            stack.enter_context(patch.object(driver, 'assert_quiet', return_value=True))
            stack.enter_context(patch.object(driver, 'witness', return_value=witness))
            stack.enter_context(patch.object(driver, 'retire', return_value=True))
            previous_api = stack.enter_context(patch('installer_previous_api.check_previous_api'))
            stack.enter_context(patch.object(driver, 'verify_previous', side_effect=verify_previous))
            stack.enter_context(patch.object(engine, '_select', side_effect=interrupt))
            result = engine.run(plan, None, authority)
            self.assertEqual(result['state'], 'rolled-back', result)
            previous_api.assert_called_once_with(driver.old_slots['runtime'], driver.data, driver.config, driver.home)
            self.assertEqual(fenced, [True], 'the real launch was fenced before the intentional interruption')
            self.assertEqual(len(observed), 1)
            previous, target, recorded, at_swap, sealed, snapshot_model, model_rows, app_ids = observed[0]
            self.assertEqual((previous, target, recorded), (request.previous[1], request.incoming[1], plan))
            self.assertEqual(app_ids, previous_ids)
            self.assertEqual(at_swap['events'], list(maintenance.FORWARD[:8]))
            self.assertEqual(at_swap['checkpoint'], checkpoint_binding_digest(sealed))
            changed = deepcopy(sealed)
            changed['slots']['config']['proof']['manifest'] = '0'*64
            self.assertNotEqual(at_swap['checkpoint'], checkpoint_binding_digest(changed))
            self.assertEqual((sealed['transaction'], sealed['slots']['config']['originalID']),
                             (driver.tx, at_swap['scope']['config']))
            self.assertEqual(snapshot_model, prior_model)
            if prior_model is None:
                self.assertEqual(model_rows, [])
            else:
                self.assertEqual(len(model_rows), 1)
                _, kind, file_proof = model_rows[0]
                self.assertEqual((kind, file_proof[1], file_proof[2]),
                                 ('file', len(prior_model), maintenance.digest(prior_model)))

            settled, settled_plan = engine._read(driver.tx)
            checkpoint = engine._bound_checkpoint(settled, settled_plan)
            self.assertEqual(settled['events'][-5:], list(maintenance.REVERSE))
            self.assertEqual(settled['checkpoint'], at_swap['checkpoint'])
            self.assertEqual(contents(model), prior_model)
            self.assertEqual((old.config/'config.json').read_bytes(), previous_settings)
            self.assertEqual(data.read_bytes(), OLD_DATA)
            self.assertEqual((checkpoint._operation('config')/'failed'/MODEL_FILE).read_bytes(), FORWARD_MODEL)
            self.assertEqual((checkpoint._operation('data')/'failed'/data.name).read_bytes(), FORWARD_DATA)
            self.assertEqual(previous_ids, tuple(path.stat().st_ino for path in previous_paths))

    def test_exact_model_library_bytes_are_sealed_before_swap_and_restored(self):
        self.prove(OLD_MODEL)

    def test_model_library_absence_is_sealed_before_swap_and_restored(self):
        self.prove(None)


class UpdateInterruptedReaderGuardTests(unittest.TestCase):
    """B4c (b6), gate 2026-12-07 §5 (iv) and F2: the 205-A reader parts for an interrupted Update.

    The launcher's refusal over pending.json, its exit code 22, the app's own message for that code and the
    lexists-only reader are reviewed before 205-A is signed; this guard keeps them as the gate states them.
    """
    TEXT = 'zeroOS cannot start because an installation or update did not finish. zeroOS cannot repair this yet. Your data is safe. See the zeroOS FAQ on GitHub.'

    def test_launcher_text_exit_code_and_the_apps_message_are_the_gates(self):
        import re
        self.assertEqual((launcher.UPDATE_INTERRUPTED, launcher.UPDATE_INTERRUPTED_EXIT), (self.TEXT, 22))
        host = (Path(__file__).resolve().parents[1]/'native/zeroos/ControllerHost.swift').read_text()
        self.assertIn('static let updateInterruptedMessage="%s"' % self.TEXT, host)
        self.assertRegex(host, r'launcher\.exitCode==22 \{phase = \.startupFailedClean;message=Self\.updateInterruptedMessage\}')
        # Exit 1 keeps today's text for every other refusal; no other code maps to the new message.
        self.assertEqual(len(re.findall(r'updateInterruptedMessage', host)), 2)

    def test_the_reader_only_sees_that_pending_json_exists_and_other_refusals_keep_exit_one(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-b6-guard-', dir='/private/tmp') as scratch:
            home = Path(scratch)
            support = home/launcher.SUPPORT
            config = home/'config'
            for folder in (support/'installer-cutover', config):
                folder.mkdir(mode=0o700, parents=True)
            own = open(home/'own.lock', 'w')
            self.addCleanup(own.close)
            pending = support/'installer-cutover'/'pending.json'
            pending.write_bytes(b'not a record')
            pending.chmod(0o000)  # Never opened: lexists only, no journal, no key.
            try:
                with (ExitStack() as stack,
                      patch('installer_maintenance_engine.read_object', side_effect=AssertionError('record read')),
                      patch('installer_maintenance_engine.assert_no_cutover_marker',
                            side_effect=AssertionError('marker reader reached'))):
                    with self.assertRaises(launcher.UpdateInterrupted) as refused:
                        launcher.hold_layer_one_locks(stack, home=home, configuration=config, own_lock=own)
                self.assertEqual(str(refused.exception), self.TEXT)
            finally:
                pending.chmod(0o600)
                pending.unlink()
            # The data marker keeps today's refusal (exit 1, not 22).
            data = home/'data'
            data.mkdir(mode=0o700)
            (data/maintenance.MARKER).write_bytes(b'{}')
            with ExitStack() as stack:
                with self.assertRaises(launcher.LayerOneRefusal) as refused:
                    launcher.hold_layer_one_locks(stack, home=home, configuration=config, own_lock=own, data=data)
            self.assertNotIsInstance(refused.exception, launcher.UpdateInterrupted)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--qualify-signed-69203':
        from hashlib import sha256
        from installer_69203_start_copy import PRIVATE_69203_SHA256
        from native_installation import verify_package
        if len(sys.argv) != 4:
            raise SystemExit('Expected retained 69203 package and separately pinned 69202 manifest paths.')
        package, anchor = map(Path, sys.argv[2:])
        raw = anchor.read_bytes()
        if sha256(raw).hexdigest() != 'bc14af49ddbc462de19e56a4033a48d30351d9b7f374f06f66005e12457378bc':
            raise SystemExit('Wrong helper identity source.')
        pin = json.loads(raw)['keyHelper']
        release = verify_package(package, PRIVATE_69203_SHA256, pin['sha256']+':'+pin['cdhash'])
        if release['releaseProfile']['buildVersion'] != '69203':
            raise SystemExit('Wrong predecessor.')
        runtime = package/'releases'/release['releaseID']
        MatchedCheckpointTests.signed_runtime = runtime
        with tempfile.TemporaryDirectory() as config:
            store = Path(config)/MODEL_FILE
            store.write_bytes(FORWARD_MODEL)
            previous = store.stat()
            packaged_reader(runtime, store.parent, newer=True)
            assert store.read_bytes() == FORWARD_MODEL and os.path.samestat(previous, store.stat())
        print('Pinned 69203 signed package verified. Packaged reader refused v2 and kept the file.')
        del sys.argv[1:]
    unittest.main()
