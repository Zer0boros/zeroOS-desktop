"""205 apps-only Update: content-addressed AI runtime placement (gate 2026-12-06, lead decision A2).

Real mapped runtime packages from the offline assembly fixture, the real enrolled apps-only engine and
the real InstalledDriver runtime methods. Only process, app-selection and approval boundaries are doubles.

B4c (c), gate 2026-12-07: the driver's pair checks (verify_candidate, _assert_pair, verify_previous and
InstalledCutover._verify_previous_pair) are the real production methods here. Doubles that stay, and why:
the app-signature half of release_preflight.installed_release (the fixture has no signed apps; the
selected pair is the fixture's selector, its runtime half is the real reader's), the old pair's process
start probe (installer_startup.check_verified_startup), the Owner-data facts (identity selection), the
app moves of the publication, the process lifecycle (stop, assert_quiet, retire, the restricted
check) and the approval.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import runpy
import shutil
import tempfile
import unittest
from unittest.mock import Mock, patch
import uuid

import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
import installer_runtime_fresh_stage as stage
import native_installation as installation
from installer_cutover import SignedUpdateRequest
from installer_enrolled_cutover import layout

here = Path(__file__).parent
assembly = runpy.run_path(str(here/'installer-runtime-assembly.test.py'))
RELEASE = assembly['RELEASE']
KEY = b'k'*32
REFERENCE = '9'*64
HELPER = 'a'*64+':'+'b'*40


class Volume:
    """Identities in the production shape [volume UUID, file ID] on one disposable volume."""
    @staticmethod
    def identity(fd):
        return [17, os.fstat(fd).st_ino]

    @staticmethod
    def identity_at(path):
        try:
            return [17, Path(path).lstat().st_ino]
        except FileNotFoundError:
            return None


class Crash(BaseException):
    """A process loss: never handled by the engine's own recovery."""


class MappedSelectionTests(unittest.TestCase):
    def test_r5_a_fifo_at_the_slot_inventory_never_blocks_the_mapped_choice(self):
        # B4c review R5: the mapped-reader choice reads the slot inventory without blocking and only from a regular
        # file of this account; a FIFO (same user only) keeps the inline reader instead of hanging the installer.
        import threading
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-mapped-fifo-')
        self.addCleanup(scratch.cleanup)
        fifo = Path(scratch.name)/'release-inventory.json'
        os.mkfifo(fifo, 0o600)
        driver = type('Driver', (), {'_pair_slots': lambda self, manifest: ({'inventory': fifo}, '0'*64)})()
        result = []
        worker = threading.Thread(target=lambda: result.append(issuer.InstalledDriver._mapped(
            driver, {'runtimeInventorySha256': '0'*64})), daemon=True)
        worker.start()
        worker.join(5)
        blocked = worker.is_alive()
        if blocked:  # Unblock the reader so the test process can end, then fail.
            os.close(os.open(fifo, os.O_WRONLY | os.O_NONBLOCK))
            worker.join(10)
        self.assertFalse(blocked, 'the mapped choice blocked on a FIFO')
        self.assertEqual(result, [False])


class AppsRuntimeTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-apps-runtime-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.home = Path(scratch.name)
        self.addCleanup(assembly['restore_writable_directories'], self.home)
        self.applications = self.home/'Applications'
        self.data = self.home/'fixture-workspace/data'
        self.config = self.home/'fixture-workspace/.zeroos'
        self.support = self.home/installation.SUPPORT
        self.root = self.support/'installer-cutover'
        for path in (self.applications, self.data, self.config, self.root, self.support/'releases',
                     self.support/'runtimes'/'mlx'):
            path.mkdir(mode=0o700, parents=True)
        (self.support/'runtimes').chmod(0o700)
        (self.config/'config.json').write_bytes(b'{}')
        (self.data/'record').write_bytes(b'household')
        layout(self.root, create=True)
        self.volume = Volume()
        self.selection = {'data': str(self.data), 'config': str(self.config), 'zvid': [False, None]}
        # Three signed packages: A and B share one runtime digest, C has another.
        self.a = self.package()
        self.c = self.package(b'a later AI runtime module\n')
        self.prior = self.install(self.a, 'fixture-a')

    def package(self, change=None):
        workspace = assembly['BuildWorkspace'](self)
        if change is not None:
            workspace.modify_runtime_leaf(assembly['SITE']+'/changed.py', change)
        outcome = workspace.assemble()
        manifest = {'releaseID': RELEASE, 'runtimeInventorySha256': outcome['runtimeInventorySha256']}
        # B4c (b): the delivered app names the display-only targetVersion of the v4 scope.
        info = workspace.package/'zeroOS.app/Contents/Info.plist'
        info.parent.mkdir(parents=True, exist_ok=True)
        info.write_bytes(plistlib.dumps({'CFBundleShortVersionString': '1.2.0'}))
        return workspace.package, manifest, outcome['installedDigest']

    def install(self, package, name):
        """The installed prior release: a shell without the runtime and its placed digest folder."""
        root, manifest, digest = package
        mlx = self.support/'runtimes'/'mlx'
        if not (mlx/digest).exists():
            temporary = self.home/'stage-digest'
            temporary.mkdir(mode=0o700)
            fd = os.open(temporary, os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                stage._stage_digest(root, manifest, fd, 'e'*32, self.volume, self.volume.identity(fd))
            finally:
                os.close(fd)
            (temporary/digest).chmod(0o700)
            (temporary/digest).rename(mlx/digest)
            (mlx/digest).chmod(0o555)
            temporary.rmdir()
        temporary = self.home/'stage-shell'
        temporary.mkdir(mode=0o700)
        fd = os.open(temporary, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            stage._stage_shell(root, manifest, fd, self.volume, self.volume.identity(fd))
        finally:
            os.close(fd)
        (temporary/RELEASE).rename(self.support/'releases'/name)
        temporary.rmdir()
        shutil.copyfile(root/'release-inventory.json', self.support/'releases'/(name+'.inventory.json'))
        return {'releaseID': name, 'runtimeInventorySha256': manifest['runtimeInventorySha256']}

    def driver(self, package, *, prior=None):
        prior = self.prior if prior is None else prior
        root, manifest, _ = package
        incoming = {**manifest, 'fixture': 'incoming'}
        prior_sha = maintenance.digest(maintenance.canonical(prior))
        incoming_sha = maintenance.digest(maintenance.canonical(incoming))
        request = SignedUpdateRequest('recover', str(uuid.uuid4())+'.json', (root, incoming_sha, HELPER),
                                      (None, prior_sha, HELPER), schema=3)
        driver = issuer.InstalledDriver(request, self.home, self.applications, incoming, prior,
                                        self.selection, Mock(), KEY)
        driver.held = {'fixture-record-custody': object()}
        driver.use_enrolled_records(KEY, self.volume, REFERENCE)
        return driver

    def plan(self, driver):
        return maintenance.Plan(driver.tx, driver.old_hash, driver.new_hash, *[n*64 for n in '123456'], 0,
                                action='update-apps')

    def tree(self, digest):
        path = self.support/'runtimes'/'mlx'/digest
        return {str(item.relative_to(path)): (item.lstat().st_ino, None if item.is_dir() else item.read_bytes())
                for item in (path, *path.rglob('*'))}

    def installed_reader(self, home, applications, *, trusted=None, expected_signing=None, _mapped_verifier=None):
        """release_preflight.installed_release: the selected pair from the fixture's selector, its runtime half real.

        The app-signature and binding half needs signed apps the fixture does not have. The runtime half
        is the real reader's first step: the inline post-use reader (preflight_runtime, immutable_runtime)
        without a mapped verifier, the caller's mapped verifier otherwise.
        """
        from zeroos_doctor import preflight_runtime, proof_rows
        driver = self.current
        release = {driver.old_hash: driver.prior['releaseID'], driver.new_hash: driver.incoming['releaseID']}[self.selected]
        self.reads.append('mapped' if _mapped_verifier is not None else 'inline')
        base = Path(home)/installation.SUPPORT/'releases'
        runtime, proof = base/release, base/(release+'.inventory.json')
        raw = proof.read_bytes()
        if sha256(raw).hexdigest() != trusted['runtimeInventorySha256']:
            raise ValueError('Inventory anchor')
        if _mapped_verifier is None:
            preflight_runtime(runtime, proof_rows(raw))
            installation.immutable_runtime(runtime, proof)
        else:
            _mapped_verifier(runtime, proof)
        return {'status': 'PASS', 'releaseID': release}, {}, runtime

    def started_previous(self, runtime, manifest, **options):
        """The old pair's start probe (a process boundary): record it, start nothing."""
        driver = self.current
        self.assertEqual((Path(runtime), manifest), (driver.old_slots['runtime'], driver.prior))
        self.previous_checked = getattr(self, 'previous_checked', 0) + 1

    def engine(self, driver, *, fault=None, crash=None, publish=False, at=None):
        """The real enrolled apps-only engine; doubles only at the process, app-move and approval boundary.

        ``publish``: the app move also publishes the staged release shell into its slot and then runs the
        real candidate check, as the publication does. ``at``: (stage, effect) run right after that stage.
        """
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        from installer_maintenance_transport import persist_selected_door_stamp

        engine = EnrolledAppsOnlyCutover(driver, KEY, self.volume, REFERENCE)
        for target, value in (('installer_enrolled_cutover._data_store', {'return_value': 'fixture-store'}),
                              ('release_preflight.installed_release', {'side_effect': self.installed_reader}),
                              ('installer_startup.check_verified_startup', {'side_effect': self.started_previous})):
            double = patch(target, **value)
            double.start()
            self.addCleanup(double.stop)
        self.reads = getattr(self, 'reads', [])
        plan = self.plan(driver)
        self.selected = getattr(self, 'selected', driver.old_hash)

        class Restricted:
            def challenge(self, facts):
                return 'b'*64

            def open(self, attestation):
                if fault == 'open':
                    raise maintenance.CutoverRefusal('fixture restricted check refused')
                persist_selected_door_stamp(self.door, plan.transaction, self.stamp)
                return maintenance.digest(self.stamp)

        def start_closed(plan, stamp, door):
            restricted = Restricted()
            restricted.door, restricted.stamp = door, stamp
            return restricted

        def select(expected, target):
            self.assertEqual(self.selected, expected)
            self.selected = target
            if not publish:
                return
            if target == driver.new_hash:
                for role in ('runtime', 'inventory'):
                    if not os.path.lexists(driver.slots[role]):
                        driver.staged[role].rename(driver.slots[role])
                self.candidate_checked = getattr(self, 'candidate_checked', 0) + 1
                driver.verify_candidate()
            else:
                for role in ('runtime', 'inventory'):
                    if os.path.lexists(driver.slots[role]) and not os.path.lexists(driver.staged[role]):
                        driver.slots[role].rename(driver.staged[role])

        # Kept doubles (B4c c4): process lifecycle, the restricted check, Owner-data facts and the
        # approval. verify_previous, _verify_previous_pair, verify_candidate and _assert_pair are real.
        for name, value in (('check_apps_space', lambda plan: None), ('stop', lambda: None),
                            ('assert_quiet', lambda: True), ('start_closed', start_closed),
                            ('retire', lambda: True), ('witness', lambda: plan.witness),
                            ('facts', lambda **options: dict(plan.facts))):
            setattr(driver, name, value)
        for name, value in (('_active_release', lambda: self.selected), ('_select', select),
                            ('_verify_target', lambda target: None), ('_approve', lambda *args: 'a'*64),
                            ('_commit_publication', lambda: None),
                            ('_activate_committed', lambda restricted: True)):
            setattr(engine, name, value)
        if crash is not None or fault in maintenance.APPS_ONLY_FORWARD or at is not None:
            advance = engine._advance

            def crashing(record, stage, *args, **kwargs):
                advance(record, stage, *args, **kwargs)
                if at is not None and stage == at[0]:
                    at[1]()
                if stage == crash:
                    raise Crash(stage)
                if stage == fault and record['events'][-1] == fault and 'rollback-started' not in record['events']:
                    raise maintenance.CutoverRefusal('fixture failure at '+stage)
            engine._advance = crashing
        return engine, plan

    def update(self, package, **options):
        driver = self.driver(package)
        self.current = driver
        engine, plan = self.engine(driver, **options)
        return engine, plan, engine.run(plan, None, None)

    def scope(self, engine):
        from installer_production_issuer import _verified_scope
        return _verified_scope(maintenance.read_object(engine.history/(engine.driver.tx+'.scope')),
                               engine.driver.tx, engine.scope_key, allow_apps_only=True)

    def test_new_digest_is_staged_privately_then_placed_by_rename_in_its_journal_stage(self):
        _, _, digest_a = self.a
        _, _, digest_c = self.c
        before = self.tree(digest_a)
        engine, plan, result = self.update(self.c)
        self.assertEqual(result['state'], 'committed')
        runtime = self.scope(engine)['runtime']
        mlx = self.support/'runtimes'/'mlx'
        self.assertEqual(sorted(os.listdir(mlx)), sorted([digest_a, digest_c]))
        self.assertEqual(runtime['prior']['installedDigest'], digest_a)
        self.assertEqual(runtime['target']['installedDigest'], digest_c)
        # The scope recorded the private copy's file ID before the journal; the rename kept it.
        self.assertEqual(self.volume.identity_at(mlx/digest_c), [17, runtime['target']['digestFileID']])
        self.assertEqual(self.volume.identity_at(mlx), [17, runtime['target']['parentFileID']])
        events = maintenance.read_object(engine._path(plan.transaction))['events']
        self.assertEqual(events, list(maintenance.APPS_ONLY_FORWARD))
        self.assertLess(events.index('runtime-placed'), events.index('apps-swapping'))
        self.assertEqual(self.tree(digest_a), before)

    def test_target_copy_reuses_its_stream_verification_but_reuse_still_checks_the_package(self):
        import installer_apps_runtime as app_runtime
        import installer_runtime_package as reader

        package, manifest, digest = self.c
        with (patch.object(reader, '_check_tree', side_effect=AssertionError('redundant source scan')),
              patch.object(app_runtime, '_check_tree', wraps=app_runtime._check_tree) as readback):
            self.assertEqual(app_runtime.stage_target(self.support, package, manifest, uuid.uuid4().hex, self.volume), digest)
            readback.assert_called_once()
        original, original_manifest, existing = self.a
        leaf = original/'releases'/original_manifest['releaseID']/'ai-runtime'/assembly['INTERPRETER']
        data = leaf.read_bytes()
        mode = leaf.stat().st_mode & 0o777
        leaf.chmod(0o600)
        leaf.write_bytes(bytes([data[0] ^ 1]) + data[1:])
        leaf.chmod(mode)
        with self.assertRaises(maintenance.CutoverRefusal):
            app_runtime.stage_target(self.support, original, original_manifest, uuid.uuid4().hex, self.volume)
        self.assertTrue((self.support/'runtimes'/'mlx'/existing).is_dir())

    def test_same_digest_is_reused_after_its_bytes_match_and_nothing_is_copied(self):
        _, _, digest_a = self.a
        b = (self.a[0], {**self.a[1]}, digest_a)
        before = self.tree(digest_a)
        engine, _, result = self.update(b)
        self.assertEqual(result['state'], 'committed')
        runtime = self.scope(engine)['runtime']
        self.assertEqual({key: value for key, value in runtime['target'].items() if key != 'manifestSHA256'},
                         {key: value for key, value in runtime['prior'].items() if key != 'manifestSHA256'})
        self.assertEqual(os.listdir(self.support/'runtimes'/'mlx'), [digest_a])
        self.assertEqual(self.tree(digest_a), before)

    def test_a_tampered_reused_folder_is_refused_before_approval(self):
        _, _, digest_a = self.a
        b = (self.a[0], {**self.a[1]}, digest_a)
        path = self.support/'runtimes'/'mlx'/digest_a/assembly['INTERPRETER']
        path.parent.chmod(0o700)
        path.chmod(0o644)
        path.write_bytes(b'x'*len(assembly['INTERPRETER_BYTES']))
        path.chmod(0o555)
        driver = self.driver(b)
        self.current = driver
        engine, plan = self.engine(driver)
        approve = Mock(return_value='a'*64)
        engine._approve = approve
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.run(plan, None, None)
        approve.assert_not_called()
        self.assertEqual(list((self.root/'v2'/'maintenance-history').iterdir()), [])

    def test_rollback_after_the_move_keeps_both_digests_and_the_prior_release_starts(self):
        _, _, digest_a = self.a
        _, _, digest_c = self.c
        before = self.tree(digest_a)
        engine, plan, result = self.update(self.c, fault='open')
        self.assertEqual(result['state'], 'rolled-back')
        self.assertEqual(self.selected, plan.previous)
        # The target folder is never deleted mid-transaction; the prior placement is untouched.
        self.assertEqual(sorted(os.listdir(self.support/'runtimes'/'mlx')), sorted([digest_a, digest_c]))
        self.assertEqual(self.tree(digest_a), before)
        self.assertGreaterEqual(self.previous_checked, 1)
        self.assertFalse(engine.pending.exists())
        # A retry reuses the verified, already placed target.
        engine, _, result = self.update(self.c)
        self.assertEqual(result['state'], 'committed')
        self.assertEqual(sorted(os.listdir(self.support/'runtimes'/'mlx')), sorted([digest_a, digest_c]))

    def test_a_crash_at_each_runtime_stage_recovers_to_the_prior_release(self):
        _, _, digest_a = self.a
        _, _, digest_c = self.c
        before = self.tree(digest_a)
        for crash in ('quiet-verified', 'runtime-placing', 'runtime-placed', 'apps-swapping'):
            with self.subTest(crash=crash):
                self.selected = None
                driver = self.driver(self.c)
                self.current = driver
                engine, plan = self.engine(driver, crash=crash)
                self.selected = driver.old_hash
                with self.assertRaises(Crash):
                    engine.run(plan, None, None)
                self.assertTrue(engine.pending.exists())
                restarted, _ = self.engine(driver)
                result = restarted.recover(plan.transaction)
                self.assertEqual(result['state'], 'aborted' if crash != 'apps-swapping' else 'rolled-back')
                self.assertEqual(self.selected, plan.previous)
                self.assertFalse(restarted.pending.exists())
                self.assertEqual(self.tree(digest_a), before)
                names = set(os.listdir(self.support/'runtimes'/'mlx'))
                self.assertIn(digest_a, names)
                # Recovery never removes a runtime; repeating it changes nothing.
                again = restarted.recover(plan.transaction)
                self.assertEqual(again['state'], result['state'])
                self.assertEqual(set(os.listdir(self.support/'runtimes'/'mlx')), names)
        self.assertEqual(self.data.joinpath('record').read_bytes(), b'household')

    def test_a_crash_between_the_rename_and_its_journal_stage_recovers(self):
        import installer_apps_runtime as runtime

        _, _, digest_c = self.c
        driver = self.driver(self.c)
        self.current = driver
        engine, plan = self.engine(driver)
        place = runtime.place_target

        def crash_after_rename(*args):
            place(*args)
            raise Crash('after rename')
        with patch.object(runtime, 'place_target', side_effect=crash_after_rename):
            with self.assertRaises(Crash):
                engine.run(plan, None, None)
        self.assertTrue((self.support/'runtimes'/'mlx'/digest_c).exists())
        restarted, _ = self.engine(driver)
        self.assertEqual(restarted.recover(plan.transaction)['state'], 'aborted')
        self.assertTrue((self.support/'runtimes'/'mlx'/digest_c).exists())

    def test_production_route_no_longer_refuses_for_missing_placements(self):
        self.assertTrue(callable(getattr(issuer.InstalledDriver, 'apps_runtime_placements', None)))
        driver = self.driver(self.c)
        self.current = driver
        driver.stage_apps_runtime(self.volume)
        placements = driver.apps_runtime_placements(self.plan(driver))
        self.assertEqual(placements['prior']['manifestSHA256'], driver.old_hash)
        self.assertEqual(placements['target']['manifestSHA256'], driver.new_hash)

    def test_retention_keeps_prior_and_current_and_retires_a_superseded_runtime_after_the_next_success(self):
        import installer_retention as retention

        _, _, digest_a = self.a
        _, _, digest_c = self.c
        d = self.package(b'a third AI runtime module\n')
        _, _, digest_d = d
        first, _, result = self.update(self.c)
        self.assertEqual(result['state'], 'committed')
        view = retention.EnrolledHistory(first, KEY, self.volume, REFERENCE, self.applications, self.home)
        review = retention.review_history(view, ())
        self.assertIsNone(review.hold)
        # After A->C: A is the previous release and C the current one. Both stay.
        self.assertEqual([item for item in review.items if item.step == retention.AI_RUNTIME], [])
        # A rolled-back C->D attempt keeps its own runtime too.
        self.install(self.c, RELEASE)
        self.prior = first.driver.incoming
        failed, _, result = self.update(d, fault='open')
        self.assertEqual(result['state'], 'rolled-back')
        second, _, result = self.update(d)
        self.assertEqual(result['state'], 'committed')
        kept = {name: self.tree(name) for name in (digest_c, digest_d)}
        view = retention.EnrolledHistory(second, KEY, self.volume, REFERENCE, self.applications, self.home)
        review = retention.review_history(view, ())
        self.assertIsNone(review.hold)
        runtime = [item for item in review.items if item.step == retention.AI_RUNTIME]
        self.assertEqual([Path(item.path).name for item in runtime], [digest_a])
        # A pinned package keeps its runtime, as it keeps its apps.
        pinned = retention.review_history(view, (first.driver.old_hash,))
        self.assertEqual([item for item in pinned.items if item.step == retention.AI_RUNTIME], [])
        # The writer retires the read-only tree through its own quarantine.
        view.retention.mkdir(mode=0o700, exist_ok=True)
        body = {'schema': 1, 'phase': 'planned', 'retirement': 'f'*32, 'current': review.current, 'releases': [],
                'predictedBytes': review.predicted_bytes, 'observedFreeChange': 0,
                'items': [{'transaction': item.transaction, 'step': item.step, 'origin': item.path,
                           'identity': list(item.identity), 'kind': item.kind, 'bytes': item.bytes,
                           'quarantine': '%02d' % number, 'state': 'planned'} for number, item in enumerate(runtime)]}
        path = view.retention/('f'*32+'.json')
        retention._save(view, path, body, new=True)
        body = retention._drive(view, path, body, None, retention.Budget())
        self.assertEqual([item['state'] for item in body['items']], ['retired'])
        self.assertEqual(sorted(os.listdir(self.support/'runtimes'/'mlx')), sorted([digest_c, digest_d]))
        self.assertEqual({name: self.tree(name) for name in (digest_c, digest_d)}, kept)
        self.assertFalse((view.retention/'quarantine'/('f'*32)).exists())

    def test_retention_retires_the_runtime_of_an_older_failed_attempt_and_keeps_a_newer_one(self):
        # Review F3: A->C committed, C->D rolled back, C->E committed, then E->F rolled back.
        # D's runtime (an older failed attempt) and A's (superseded) retire; C, E and the newer F stay.
        import installer_retention as retention
        _, _, digest_a = self.a
        _, _, digest_c = self.c
        d, e, f = (self.package(text) for text in (b'runtime of D\n', b'runtime of E\n', b'runtime of F\n'))
        first, _, result = self.update(self.c)
        self.assertEqual(result['state'], 'committed')
        self.install(self.c, RELEASE)
        self.prior = first.driver.incoming
        failed, _, result = self.update(d, fault='open')
        self.assertEqual(result['state'], 'rolled-back')
        third, _, result = self.update(e)
        self.assertEqual(result['state'], 'committed')
        release = self.support/'releases'/RELEASE
        assembly['restore_writable_directories'](release)
        shutil.rmtree(release)
        self.install(e, RELEASE)
        self.prior = third.driver.incoming
        self.selected = third.driver.new_hash
        self.assertEqual(self.update(f, fault='open')[2]['state'], 'rolled-back')
        mlx = self.support/'runtimes'/'mlx'
        self.assertEqual(sorted(os.listdir(mlx)), sorted([digest_a, digest_c, d[2], e[2], f[2]]))
        view = retention.EnrolledHistory(third, KEY, self.volume, REFERENCE, self.applications, self.home)
        review = retention.review_history(view, ())
        self.assertIsNone(review.hold)
        runtime = [item for item in review.items if item.step == retention.AI_RUNTIME]
        self.assertEqual(sorted(Path(item.path).name for item in runtime), sorted([digest_a, d[2]]))
        # A pinned package still keeps its runtime.
        pinned = retention.review_history(view, (failed.driver.new_hash,))
        self.assertEqual([Path(item.path).name for item in pinned.items if item.step == retention.AI_RUNTIME],
                         [digest_a])
        # An attempt stopped after its scope record and before its journal keeps what it names.
        g = self.package(b'runtime of G\n')
        driver = self.driver(g)
        self.current = driver
        engine, plan = self.engine(driver)
        engine._place_approved = Mock(side_effect=Crash('after the scope record'))
        with self.assertRaises(Crash):
            engine.run(plan, None, None)
        self.assertTrue((engine.history/(plan.transaction+'.scope')).exists())
        os.rename(mlx/('.partial-'+driver.tx), mlx/g[2])
        review = retention.review_history(view, ())
        self.assertIsNone(review.hold)
        self.assertEqual(sorted(Path(item.path).name for item in review.items if item.step == retention.AI_RUNTIME),
                         sorted([digest_a, d[2]]))

    def test_a_tampered_digest_left_by_a_failed_attempt_is_refused_before_its_scope(self):
        # Review F5 (X3b): a reused digest that is not the prior's is byte-checked against the target pin.
        _, _, digest_c = self.c
        _, _, result = self.update(self.c, fault='open')
        self.assertEqual(result['state'], 'rolled-back')
        path = self.support/'runtimes'/'mlx'/digest_c/assembly['INTERPRETER']
        path.parent.chmod(0o700)
        path.chmod(0o644)
        path.write_bytes(b'x'*len(assembly['INTERPRETER_BYTES']))
        path.chmod(0o555)
        driver = self.driver(self.c)
        self.current = driver
        engine, plan = self.engine(driver)
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.run(plan, None, None)
        self.assertFalse((engine.history/(plan.transaction+'.scope')).exists())
        self.assertFalse(engine._path(plan.transaction).exists())

    def test_place_target_moves_only_the_folders_the_scope_named(self):
        # Review F5 (X5, X6, X7): the parent, the private copy and the placed folder must be the recorded ones.
        import installer_apps_runtime as runtime
        _, _, digest_c = self.c
        driver = self.driver(self.c)
        driver.stage_apps_runtime(self.volume)
        target = driver.apps_runtime_placements(self.plan(driver))['target']
        mlx = self.support/'runtimes'/'mlx'
        partial = mlx/('.partial-'+driver.tx)
        for change in ({'parentFileID': target['parentFileID']+1}, {'digestFileID': target['digestFileID']+1}):
            with self.subTest(change=change):
                with self.assertRaises(maintenance.CutoverRefusal):
                    runtime.place_target(self.support, {**target, **change}, driver.tx, self.volume)
                self.assertTrue(partial.is_dir())
                self.assertFalse(os.path.lexists(mlx/digest_c))
        runtime.place_target(self.support, target, driver.tx, self.volume)
        self.assertEqual(self.volume.identity_at(mlx/digest_c), [17, target['digestFileID']])
        # Idempotent for the recorded folder; a placed folder with another file ID is refused.
        runtime.place_target(self.support, target, driver.tx, self.volume)
        with self.assertRaises(maintenance.CutoverRefusal):
            runtime.place_target(self.support, {**target, 'digestFileID': target['digestFileID']+1}, driver.tx,
                                 self.volume)

    def superseded_runtime_retirement(self):
        """A->C then C->D committed: A's runtime is the superseded generation retention retires."""
        import installer_retention as retention
        d = self.package(b'a third AI runtime module\n')
        first, _, _ = self.update(self.c)
        self.install(self.c, RELEASE)
        self.prior = first.driver.incoming
        second, _, result = self.update(d)
        self.assertEqual(result['state'], 'committed')
        view = retention.EnrolledHistory(second, KEY, self.volume, REFERENCE, self.applications, self.home)
        review = retention.review_history(view, ())
        runtime = [item for item in review.items if item.step == retention.AI_RUNTIME]
        self.assertEqual([Path(item.path).name for item in runtime], [self.a[2]])
        view.retention.mkdir(mode=0o700, exist_ok=True)
        body = {'schema': 1, 'phase': 'planned', 'retirement': 'f'*32, 'current': review.current, 'releases': [],
                'predictedBytes': review.predicted_bytes, 'observedFreeChange': 0,
                'items': [{'transaction': item.transaction, 'step': item.step, 'origin': item.path,
                           'identity': list(item.identity), 'kind': item.kind, 'bytes': item.bytes,
                           'quarantine': '%02d' % number, 'state': 'planned'} for number, item in enumerate(runtime)]}
        path = view.retention/('f'*32+'.json')
        retention._save(view, path, body, new=True)
        return retention, view, path, body

    def assert_reusable(self, digest):
        import installer_apps_runtime as runtime
        mlx = self.support/'runtimes'/'mlx'
        self.assertEqual((mlx/digest).stat().st_mode & 0o777, 0o555)
        placement = runtime.target_placement(self.support, self.a[0], self.a[1], 'e'*64, self.driver(self.a).tx,
                                             self.volume)
        self.assertEqual(placement['installedDigest'], digest)

    def test_a_failed_custody_move_restores_the_read_only_runtime_and_its_reuse(self):
        # Review F2: the folder made writable for the move is read-only again when the move fails.
        import installer_retention_custody as custody
        retention, view, path, body = self.superseded_runtime_retirement()
        with patch.object(custody, '_rename_restore_exclusive', side_effect=OSError(5, 'fixture I/O error')):
            with self.assertRaises(retention.RetentionHold):
                retention._drive(view, path, body, None, retention.Budget())
        self.assert_reusable(self.a[2])

    def test_a_crash_between_the_write_access_and_the_move_is_made_read_only_on_resume(self):
        import installer_retention_custody as custody
        retention, view, path, body = self.superseded_runtime_retirement()

        class Crash(BaseException):
            pass
        with patch.object(custody, '_rename_restore_exclusive', side_effect=Crash()):
            with self.assertRaises(Crash):
                retention._drive(view, path, body, None, retention.Budget())
        self.assertEqual((self.support/'runtimes'/'mlx'/self.a[2]).stat().st_mode & 0o777, 0o755)
        [body] = retention.resume_retirements(view)
        self.assertEqual([item['state'] for item in body['items']], ['kept'])
        self.assert_reusable(self.a[2])

    def test_retention_never_lists_an_unknown_or_replaced_runtime_folder(self):
        import installer_retention as retention

        _, _, digest_a = self.a
        d = self.package(b'a third AI runtime module\n')
        first, _, _ = self.update(self.c)
        self.install(self.c, RELEASE)
        self.prior = first.driver.incoming
        second, _, _ = self.update(d)
        mlx = self.support/'runtimes'/'mlx'
        (mlx/('0'*64)).mkdir(mode=0o700)
        # Replace A's folder with a copy: same name and bytes, another file ID.
        (mlx/digest_a).chmod(0o700)
        shutil.copytree(mlx/digest_a, mlx/'copy', symlinks=True)
        assembly['restore_writable_directories'](mlx/digest_a)
        shutil.rmtree(mlx/digest_a)
        (mlx/'copy').rename(mlx/digest_a)
        view = retention.EnrolledHistory(second, KEY, self.volume, REFERENCE, self.applications, self.home)
        review = retention.review_history(view, ())
        self.assertEqual([item for item in review.items if item.step == retention.AI_RUNTIME], [])
        self.assertIn((first.driver.tx, retention.AI_RUNTIME, 'replaced or renamed'), review.kept)

    def test_apps_space_counts_the_private_runtime_copy(self):
        # B4a: the copied AI runtime (.partial-<tx> beside the placed digests) is part of the new generation.
        from types import SimpleNamespace
        driver = self.driver(self.c)
        for role, path in driver.staged.items():
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if role == 'inventory':
                path.write_bytes(b'{}')
            else:
                path.mkdir(mode=0o700)
                (path/'member').write_bytes(b'x'*5000)
        driver.stage_apps_runtime(self.volume)
        partial = self.support/'runtimes'/'mlx'/('.partial-'+driver.tx)
        self.assertTrue(partial.is_dir())
        staged = sum(issuer._allocated_bytes(path) for path in driver.staged.values())
        copy = issuer._allocated_bytes(partial)
        self.assertGreater(copy, 0)
        plan = self.plan(driver)
        with patch.object(issuer.shutil, 'disk_usage', return_value=SimpleNamespace(free=staged+copy-1)):
            with self.assertRaisesRegex(maintenance.CutoverRefusal, 'not enough space'):
                driver.check_apps_space(plan)
        with patch.object(issuer.shutil, 'disk_usage', return_value=SimpleNamespace(free=staged+copy)):
            driver.check_apps_space(plan)

    def test_settled_partials_are_retired_and_pending_or_substituted_ones_kept(self):
        # B4a: a .partial-<tx> left by a settled (terminal) attempt is retired. B4a-1(b): so is one with no
        # journal (no scope, or an abandoned preparation scope). Pending and substituted ones stay.
        from installer_apps_update import retire_settled_partials
        mlx = self.support/'runtimes'/'mlx'

        def aborted_attempt():
            driver = self.driver(self.c)
            self.current = driver
            engine, plan = self.engine(driver)
            driver.check_apps_space = Mock(side_effect=maintenance.CutoverRefusal('fixture: no space'))
            self.assertEqual(engine.run(plan, None, None)['state'], 'aborted')
            self.assertTrue((mlx/('.partial-'+driver.tx)).is_dir())
            return engine, driver.tx

        engine, settled = aborted_attempt()
        _, substituted = aborted_attempt()
        original = mlx/('.partial-'+substituted)
        original.rename(mlx/'.moved-partial')
        original.mkdir(mode=0o700)
        unknown = mlx/('.partial-'+'f'*32)
        unknown.mkdir(mode=0o700)
        (unknown/'copied').write_bytes(b'left by a copy interrupted before its scope')
        unknown.chmod(0o555)
        # A crash after the scope record and before the journal: an abandoned preparation.
        driver = self.driver(self.c)
        self.current = driver
        abandoned, plan = self.engine(driver)
        abandoned._place_approved = Mock(side_effect=Crash('before the journal'))
        with self.assertRaises(Crash):
            abandoned.run(plan, None, None)
        self.assertTrue((abandoned.history/(driver.tx+'.scope')).exists())
        self.assertFalse(abandoned._path(driver.tx).exists())
        prepared = '.partial-'+driver.tx
        self.assertIn(prepared, os.listdir(mlx))
        names = set(os.listdir(mlx))
        self.assertEqual(sorted(retire_settled_partials(abandoned, self.support, self.volume)),
                         sorted(['.partial-'+settled, unknown.name, prepared]))
        self.assertEqual(set(os.listdir(mlx)), names - {'.partial-'+settled, unknown.name, prepared})
        # An unsettled (crashed, pending) attempt keeps its partial; so does every other while it is pending.
        driver = self.driver(self.c)
        self.current = driver
        pending, plan = self.engine(driver, crash='space-checked')
        with self.assertRaises(Crash):
            pending.run(plan, None, None)
        stray = mlx/('.partial-'+'e'*32)
        stray.mkdir(mode=0o700)
        self.assertEqual(retire_settled_partials(pending, self.support, self.volume), [])
        for kept in ('.partial-'+substituted, '.partial-'+driver.tx):
            self.assertIn(kept, os.listdir(mlx))
        # Repeating it removes nothing more; the prior digest is untouched.
        self.assertEqual(retire_settled_partials(pending, self.support, self.volume), [])
        self.assertIn(self.a[2], os.listdir(mlx))

    def test_production_engine_recovers_every_apps_only_frontier_twice_and_the_reader_agrees(self):
        # B4a: the real InstalledDriver and enrolled apps-only engine, a process loss after each recorded
        # stage, recovery twice, then the apps-only outcome reader (installer_production_issuer).
        forward = maintenance.APPS_ONLY_FORWARD
        for crash in forward[1:]:
            with self.subTest(crash=crash):
                self.selected = None
                driver = self.driver(self.c)
                self.current = driver
                engine, plan = self.engine(driver, crash=crash)
                self.selected = driver.old_hash
                with self.assertRaises(Crash):
                    engine.run(plan, None, None)
                restarted, _ = self.engine(driver)
                result = restarted.recover(plan.transaction)
                if forward.index(crash) < forward.index('apps-swapping'):
                    expected, selected = ('aborted',), plan.previous
                elif forward.index(crash) <= forward.index('doors-opening'):
                    expected, selected = ('rolled-back',), plan.previous
                else:
                    expected, selected = ('committed', 'committed-offline'), plan.target
                self.assertIn(result['state'], expected)
                self.assertEqual(self.selected, selected)
                self.assertFalse(restarted.pending.exists())
                self.assertEqual(restarted.recover(plan.transaction)['state'], result['state'])
                outcome = issuer._apps_only_outcome(driver, KEY, self.volume, REFERENCE)
                self.assertEqual(outcome['state'], result['state'])
                self.assertEqual(outcome['transaction'], plan.transaction)
                self.assertEqual(self.data.joinpath('record').read_bytes(), b'household')

    def test_the_outcome_reader_reports_a_pending_attempt_as_recovery_required(self):
        driver = self.driver(self.c)
        self.current = driver
        engine, plan = self.engine(driver, crash='apps-swapped')
        with self.assertRaises(Crash):
            engine.run(plan, None, None)
        self.assertEqual(issuer._apps_only_outcome(driver, KEY, self.volume, REFERENCE)['state'], 'recovery-required')

    def test_the_outcome_reader_judges_abandoned_preparation_only_under_the_installation_lock(self):
        # B4a-4 (review finding 6): an issuer still preparing holds installation.lock; the reader must not
        # call its attempt "not started" then. The legacy branch takes the same read-only acquisition.
        import fcntl
        driver = self.driver(self.c)
        self.current = driver
        preparing, plan = self.engine(driver)
        preparing._place_approved = Mock(side_effect=Crash('before the journal'))
        with self.assertRaises(Crash):
            preparing.run(plan, None, None)
        self.assertTrue((preparing.history/(driver.tx+'.scope')).exists())
        self.assertFalse(preparing._path(driver.tx).exists())
        lock = self.support/'installation.lock'
        fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with self.assertRaises(BlockingIOError):
            issuer._apps_only_outcome(driver, KEY, self.volume, REFERENCE)
        # The outcome reader that already holds the primary lock passes its own description.
        driver.held = {lock: fd}
        self.assertEqual(issuer._apps_only_outcome(driver, KEY, self.volume, REFERENCE)['state'], 'not-started')
        fcntl.flock(fd, fcntl.LOCK_UN)
        driver.held = {'fixture-record-custody': object()}
        self.assertEqual(issuer._apps_only_outcome(driver, KEY, self.volume, REFERENCE)['state'], 'not-started')

    def test_approval_decline_leaves_no_runtime_copy(self):
        # Review F1: the decline really goes through _approve; before it only the source runtime is read.
        driver = self.driver(self.c)
        self.current = driver
        names = sorted(os.listdir(self.support/'runtimes'/'mlx'))
        engine, plan = self.engine(driver)
        engine._approve = Mock(side_effect=maintenance.CutoverRefusal('declined'))
        with self.assertRaisesRegex(maintenance.CutoverRefusal, '^declined$'):
            engine.run(plan, None, None)
        engine._approve.assert_called_once()
        self.assertEqual(sorted(os.listdir(self.support/'runtimes'/'mlx')), names)
        self.assertEqual(list((self.root/'v2'/'maintenance-history').iterdir()), [])

    def test_the_runtime_copy_starts_only_after_the_approval(self):
        driver = self.driver(self.c)
        self.current = driver
        order = []
        stage = driver.stage_apps_runtime

        def staging(*args, **kwargs):
            order.append('stage')
            return stage(*args, **kwargs)
        driver.stage_apps_runtime = staging
        engine, plan = self.engine(driver)
        engine._approve = lambda *args: order.append('approve') or 'a'*64
        self.assertEqual(engine.run(plan, None, None)['state'], 'committed')
        self.assertEqual(order, ['approve', 'stage'])

    def test_a_leftover_copy_of_the_same_transaction_without_a_scope_is_replaced(self):
        # Review F1(b): a copy left by a crash before the scope record is residue, never a refusal for good.
        _, _, digest_c = self.c
        driver = self.driver(self.c)
        self.current = driver
        driver.stage_apps_runtime(self.volume, residue=True)
        partial = self.support/'runtimes'/'mlx'/('.partial-'+driver.tx)
        mode = partial.stat().st_mode & 0o777
        partial.chmod(0o700)
        (partial/'extra').write_bytes(b'left by an interrupted copy')
        partial.chmod(mode)
        engine, plan = self.engine(driver)
        self.assertEqual(engine.run(plan, None, None)['state'], 'committed')
        self.assertEqual(sorted(os.listdir(self.support/'runtimes'/'mlx')), sorted([self.a[2], digest_c]))
        self.assertFalse((self.support/'runtimes'/'mlx'/digest_c/'extra').exists())

    def test_a_spent_transaction_name_never_removes_its_copy(self):
        # B4a-4 (review F1c): a scope record means the name is spent; the residue removal must not run.
        driver = self.driver(self.c)
        self.current = driver
        spent, plan = self.engine(driver)
        spent._place_approved = Mock(side_effect=Crash('before the journal'))
        with self.assertRaises(Crash):
            spent.run(plan, None, None)
        partial = self.support/'runtimes'/'mlx'/('.partial-'+driver.tx)
        before = partial.lstat().st_ino
        self.assertTrue((spent.history/(driver.tx+'.scope')).exists())
        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'already has a scope record'):
            spent._stage_runtime(plan)
        self.assertEqual(partial.lstat().st_ino, before)

    def test_only_an_apps_only_scope_names_the_runtime_that_is_placed(self):
        # B4a-4 (review X8): with a real v4 scope a driver that cannot place refuses; an ordinary (schema 1)
        # or missing-apps (schema 3) scope for the transaction refuses without placing anything.
        from installer_update_scope import EnrolledUpdateScope, _scope_mac, publish_missing_apps_scope
        driver = self.driver(self.c)
        self.current = driver
        crashed, plan = self.engine(driver)
        crashed._place_approved = Mock(side_effect=Crash('before the journal'))
        with self.assertRaises(Crash):
            crashed.run(plan, None, None)
        driver.place_apps_runtime = None
        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'could not be verified'):
            crashed._place_runtime(plan)
        other = self.driver(self.c)
        self.current = other
        engine, other_plan = self.engine(other)
        placed = []
        other.place_apps_runtime = placed.append
        scope = EnrolledUpdateScope(other_plan.transaction, tuple(other.request.incoming[1:]),
                                    tuple(other.request.previous[1:]), str(self.data), str(self.config),
                                    'update-apps-absent')
        publish_missing_apps_scope(engine.history, scope, engine.scope_key, self.volume,
                                   self.volume.identity_at(engine.history))
        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'could not be verified'):
            engine._place_runtime(other_plan)
        path = engine.history/(other_plan.transaction+'.scope')
        path.unlink()
        row = {'schema': 1, 'transaction': other_plan.transaction,
               'packages': [list(other.request.incoming[1:]), list(other.request.previous[1:])],
               'selected': {'data': str(self.data), 'config': str(self.config), 'zvid': [False, None]}}
        maintenance.place_record(path, {'body': row, 'mac': _scope_mac(engine.scope_key, row)})
        with self.assertRaisesRegex(maintenance.CutoverRefusal, 'could not be verified'):
            engine._place_runtime(other_plan)
        self.assertEqual(placed, [])

    def test_a_copy_tampered_after_staging_is_refused_before_the_scope_record(self):
        _, _, digest_c = self.c
        driver = self.driver(self.c)
        self.current = driver
        stage = driver.stage_apps_runtime

        def tamper(*args, **kwargs):
            stage(*args, **kwargs)
            partial = self.support/'runtimes'/'mlx'/('.partial-'+driver.tx)
            mode = partial.stat().st_mode & 0o777
            partial.chmod(0o700)
            (partial/'extra').write_bytes(b'unexpected')
            partial.chmod(mode)
        driver.stage_apps_runtime = tamper
        engine, plan = self.engine(driver)
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.run(plan, None, None)
        self.assertFalse((self.support/'runtimes'/'mlx'/digest_c).exists())
        self.assertFalse((engine.history/(plan.transaction+'.scope')).exists())

    # B4c (c), gate 2026-12-07 c1/c2: a mapped enrolled A->B update with the real production pair checks.

    def stage_shell(self, driver, package):
        """The approved staging of the target: its release shell (no AI runtime payload) and pinned inventory."""
        root, manifest, _ = package
        parent = driver.staged['runtime'].parent
        parent.mkdir(mode=0o700)
        fd = os.open(parent, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            stage._stage_shell(root, manifest, fd, self.volume, self.volume.identity(fd))
        finally:
            os.close(fd)
        shutil.copyfile(root/'release-inventory.json', driver.staged['inventory'])

    def mapped_attempt(self, package=None, **options):
        package = self.c if package is None else package
        self.selected = None
        driver = self.driver(package)
        self.current = driver
        self.stage_shell(driver, package)
        engine, plan = self.engine(driver, publish=True, **options)
        self.selected = driver.old_hash
        self.reads, self.previous_checked, self.candidate_checked = [], 0, 0
        return driver, engine, plan

    def clean_off(self):
        marker = self.config/'last-session.json'
        marker.write_text(json.dumps({'schemaVersion': 1, 'state': 'clean', 'sessionId': 'fixture',
                                      'cleanShutdownAt': '2026-12-07T00:00:00Z'}))
        return marker.read_bytes()

    def assert_clean_off_on(self, selected, marker):
        import restore_promotion
        with patch('qualification.configuration_directory', return_value=self.config):
            restore_promotion.require_clean_off(self.home)
        self.assertEqual((self.config/'last-session.json').read_bytes(), marker)
        self.assertEqual(self.selected, selected)
        self.assertNotIn('inline', self.reads)

    def tamper(self, digest):
        path = self.support/'runtimes'/'mlx'/digest/assembly['INTERPRETER']
        path.parent.chmod(0o700)
        path.chmod(0o644)
        path.write_bytes(b'x'*len(assembly['INTERPRETER_BYTES']))
        path.chmod(0o555)

    def test_mapped_update_commits_through_the_real_candidate_check(self):
        marker = self.clean_off()
        driver, engine, plan = self.mapped_attempt()
        self.assertEqual(engine.run(plan, None, None)['state'], 'committed')
        self.assertEqual(self.candidate_checked, 1)
        self.assertIn('mapped', self.reads)
        self.assertFalse(engine.pending.exists())
        self.assert_clean_off_on(plan.target, marker)
        self.assertNotIn('ai-runtime', os.listdir(driver.slots['runtime']))

    def test_mapped_failure_at_each_frontier_ends_at_clean_off_on_the_old_pair(self):
        marker = self.clean_off()
        forward = maintenance.APPS_ONLY_FORWARD
        for name in forward[1:forward.index('doors-opening')+1]:
            with self.subTest(stage=name):
                driver, engine, plan = self.mapped_attempt(fault=name)
                result = engine.run(plan, None, None)
                moved = forward.index(name) >= forward.index('apps-swapping')
                self.assertEqual(result['state'], 'rolled-back' if moved else 'aborted')
                self.assertFalse(engine.pending.exists())
                self.assert_clean_off_on(plan.previous, marker)
                self.assertFalse(os.path.lexists(driver.slots['runtime']))
                if name != 'space-checked':
                    self.assertIn('mapped', self.reads)
                    self.assertGreaterEqual(self.previous_checked, 1)
        self.assertEqual(self.data.joinpath('record').read_bytes(), b'household')

    def test_mapped_crash_at_each_frontier_recovers_to_clean_off_on_one_pair(self):
        marker = self.clean_off()
        forward = maintenance.APPS_ONLY_FORWARD
        for name in forward[1:]:
            with self.subTest(crash=name):
                driver, engine, plan = self.mapped_attempt(crash=name)
                with self.assertRaises(Crash):
                    engine.run(plan, None, None)
                restarted, _ = self.engine(driver, publish=True)
                result = restarted.recover(plan.transaction)
                if forward.index(name) < forward.index('apps-swapping'):
                    expected, selected = ('aborted',), plan.previous
                elif forward.index(name) <= forward.index('doors-opening'):
                    expected, selected = ('rolled-back',), plan.previous
                else:
                    expected, selected = ('committed', 'committed-offline'), plan.target
                self.assertIn(result['state'], expected)
                self.assertFalse(restarted.pending.exists())
                self.assert_clean_off_on(selected, marker)
                self.assertEqual(restarted.recover(plan.transaction)['state'], result['state'])
                if selected == plan.target:
                    # Leave the next attempt on the old pair, as a fresh A->C update.
                    self.selected = plan.previous
                    for role in ('runtime', 'inventory'):
                        driver.slots[role].rename(driver.staged[role])

    def test_a_tampered_mapped_candidate_is_refused_and_the_old_pair_restored(self):
        marker = self.clean_off()
        driver, engine, plan = self.mapped_attempt(at=('runtime-placed', lambda: self.tamper(self.c[2])))
        self.assertEqual(engine.run(plan, None, None)['state'], 'rolled-back')
        self.assertEqual(self.candidate_checked, 1)
        self.assert_clean_off_on(plan.previous, marker)
        self.assertFalse(os.path.lexists(driver.slots['runtime']))

    def test_a_tampered_previous_placement_is_never_reported_restored(self):
        driver, engine, plan = self.mapped_attempt(fault='old-stopped', at=('stopping', lambda: self.tamper(self.a[2])))
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.run(plan, None, None)
        self.assertTrue(engine.pending.exists())
        self.assertEqual(maintenance.read_object(engine._path(plan.transaction))['events'][-1], 'old-stopped')

    def test_the_approved_staging_copies_the_release_shell_without_the_runtime_payload(self):
        # B4c (c): the apps-only route stages the shell and its pinned inventory, never a full runtime copy.
        import installer_apps_runtime as runtime
        root, manifest, _ = self.c
        driver = self.driver(self.c)
        self.current = driver
        identity = runtime.stage_release_shell(self.support, root, driver.incoming, driver.staged['runtime'],
                                               driver.staged['inventory'], self.volume)
        stage_folder = driver.staged['runtime'].parent
        self.assertEqual(self.volume.identity_at(stage_folder), identity)
        self.assertEqual(sorted(os.listdir(stage_folder)), sorted([RELEASE, 'inventory.json']))
        self.assertNotIn('ai-runtime', os.listdir(driver.staged['runtime']))
        self.assertEqual(driver.staged['inventory'].read_bytes(), (root/'release-inventory.json').read_bytes())
        # The same shell the mapped Fresh writer stages, byte for byte.
        expected = self.home/'expected-shell'
        expected.mkdir(mode=0o700)
        fd = os.open(expected, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            stage._stage_shell(root, manifest, fd, self.volume, self.volume.identity(fd))
        finally:
            os.close(fd)
        def tree(path):
            return {str(item.relative_to(path)): (item.lstat().st_mode, None if item.is_dir() else item.read_bytes())
                    for item in path.rglob('*')}
        self.assertEqual(tree(driver.staged['runtime']), tree(expected/RELEASE))
        # A second staging of the same attempt refuses; discarding removes only this stage folder.
        with self.assertRaises(maintenance.CutoverRefusal):
            runtime.stage_release_shell(self.support, root, driver.incoming, driver.staged['runtime'],
                                        driver.staged['inventory'], self.volume)
        self.assertFalse(runtime.discard_stage(stage_folder, [17, 1], self.volume))
        self.assertTrue(stage_folder.exists())
        self.assertTrue(runtime.discard_stage(stage_folder, identity, self.volume))
        self.assertFalse(os.path.lexists(stage_folder))
        self.assertIn(self.a[2], os.listdir(self.support/'runtimes'/'mlx'))

    def test_a_package_without_a_runtime_descriptor_is_refused_and_leaves_no_stage(self):
        import installer_apps_runtime as runtime
        root, manifest, _ = self.c
        driver = self.driver(self.c)
        wrong = {**driver.incoming, 'runtimeInventorySha256': '0'*64}
        with self.assertRaises(maintenance.CutoverRefusal):
            runtime.stage_release_shell(self.support, root, wrong, driver.staged['runtime'],
                                        driver.staged['inventory'], self.volume)
        self.assertFalse(os.path.lexists(driver.staged['runtime'].parent))

if __name__ == '__main__':
    unittest.main()
