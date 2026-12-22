"""Default retirement of obsolete enrolled update payloads on disposable production-layout histories.

Synthetic keys, payloads and services only. Routine cases use private folders on the system Data volume;
`--qualify-retention-remount` repeats the decisive flow on real disposable APFS images across remounts.
"""
from pathlib import Path
import errno
import hashlib
import json
import os
import runpy
import secrets
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

import installer_apply
import installer_maintenance_engine as maintenance
import installer_retention as retention
import native_installation as installer
from installer_enrollment import verify_starting_selection
from installer_volume_identity import _opened_volume, system_data_volume

SCRIPTS = Path(__file__).resolve().parent
updates = runpy.run_path(str(SCRIPTS/'installer-enrolled-updates.test.py'))
GenerationDriver, Consent, fixture_plan, operation = (updates[name] for name in
                                                      ('GenerationDriver', 'Consent', 'fixture_plan', 'operation'))
enrolled_baseline, software_hash, install_object, verify_object, base_setup = (
    updates[name] for name in ('enrolled_baseline', 'software_hash', 'install_object', 'verify_object', 'setup'))
Images = updates['Images']
ROLES = ('inventory', 'runtime', 'viewer', 'controller')
APP = {'viewer': 'ZER0.app', 'controller': 'zeroOS.app'}
STEP_ROLE = {'retain-controller': 'controller', 'retain-viewer': 'viewer',
             'publish-runtime': 'runtime', 'publish-inventory': 'inventory'}


class Interrupted(BaseException):
    """A process loss at a recorded frontier; nothing below the fault runs."""


def setup(home):
    root = base_setup(home)
    applications = home/'Applications'
    applications.mkdir(mode=0o700)
    releases = home/installer.SUPPORT/'releases'
    releases.mkdir(mode=0o700)
    for role in ('viewer', 'controller'):
        install_object(applications/APP[role], role, 'A')
    install_object(releases/'A', 'runtime', 'A')
    install_object(releases/'A.inventory.json', 'inventory', 'A')
    return root


class LayoutDriver(GenerationDriver):
    """The production Applications/support/release slots and move plan, with synthetic payload bytes."""

    def __init__(self, home, tx, old, new):
        super().__init__(home, tx, old, new)
        self.applications = home/'Applications'
        support = home/installer.SUPPORT
        self.slots = installer.targets(self.applications, home, new)
        self.staged = installer.staging_slots(support, self.applications, new, str(uuid.UUID(hex=tx)))
        self.retained = self.staged['controller'].parent/'previous'
        self.moves = installer_apply._moves(self.slots, self.staged, installer.targets(self.applications, home, old),
                                            publish_zvid=False, retain_zvid=False)
        selected = {'data': str(self.data), 'config': str(self.config), 'zvid': [False, None]}
        self.anchors = [list(self.request.incoming[1:]), list(self.request.previous[1:]), os.getuid(), tx, selected]

    def stage_candidate(self):
        for folder in (self.staged['controller'].parent, self.staged['runtime'].parent, self.retained):
            folder.mkdir(mode=0o700)
        for role in ROLES:
            install_object(self.staged[role], role, self.new_generation)

    def selected_package(self):
        from installer_production_issuer import InstalledDriver
        selected = InstalledDriver.selected_package(self)
        if selected == self.new_hash:
            self.verify_candidate()
        else:
            for role in ('viewer', 'controller'):
                verify_object(self.applications/APP[role], role, self.old_generation)
        return selected

    def verify_offer(self, target):
        if target != self.new_hash:
            raise ValueError('Unexpected fixture candidate.')
        for role in ROLES:
            verify_object(self.staged[role], role, self.new_generation)


class FailedLayout(LayoutDriver):
    def migrate(self, plan):
        super().migrate(plan)
        raise ValueError('Synthetic candidate failure after publishing its files.')


class FixtureHistory(retention.EnrolledHistory):
    """Exact synthetic content check in place of the signed bundle and runtime-inventory verifiers."""

    def verify(self, step, path):
        role = STEP_ROLE[step]
        if role == 'inventory':
            text = Path(path).read_text()
        else:
            names = sorted(os.listdir(path))
            if role == 'runtime' and '.zeroos-runtime' in names:
                names.remove('.zeroos-runtime')  # exempt, as immutable_runtime exempts operational records
            if names != ['version']:
                raise ValueError('Unrecognized synthetic payload.')
            text = (Path(path)/'version').read_text()
        if not text.endswith(' '+role) or len(text.split()) != 2:
            raise ValueError('Unrecognized synthetic payload.')


class History:
    """One disposable enrolled installation advanced through synthetic generations."""

    def __init__(self, home, volume):
        self.home, self.volume = home, volume
        self.key = secrets.token_bytes(32)
        self.root = setup(home)
        from installer_enrolled_cutover import layout
        layout(self.root, create=True)
        self.reference = enrolled_baseline(self.root, home, self.key, volume)
        self.drivers = []
        self.engine = None

    def update(self, old, new, driver_type=LayoutDriver, expect='committed', housekeeping=False):
        driver = driver_type(self.home, uuid.uuid4().hex, old, new)
        driver.stage_candidate()
        engine = operation(driver, self.key, self.volume, self.reference)
        verify_starting_selection(engine, self.key, self.volume, self.reference)
        plan = fixture_plan(driver)
        result = engine.run(plan, None, Consent(plan))
        assert result['state'] == expect, result
        self.drivers.append(driver)
        if expect == 'committed':
            assert result['reason'] == 'handoff' and result['stamped'] is True
            self.engine, self.driver, self.result = engine, driver, result
            if housekeeping:
                # What the signed issuer does after its handoff, with the exact synthetic content verifier.
                return retention.retire_obsolete(self.view())
        return result

    def view(self, volume=None):
        return FixtureHistory(self.engine, self.key, volume or self.volume, self.reference,
                              self.home/'Applications', self.home)

    def sealed_records(self):
        """Every byte the next update or recovery authenticates, plus all receipts, stamps and snapshots."""
        found = {}
        for base in (self.root/'v2', self.root/'maintenance-history', self.root.parent/'installer-history'):
            if base.exists():
                for path in sorted(base.rglob('*')):
                    found[str(path)] = path.read_bytes() if path.is_file() else 'dir'
        for driver in self.drivers:
            for path in (driver.data/('.zeroos-maintenance-door-'+driver.tx),
                         driver.data.parent/('.zeroos-maintenance-'+driver.tx+'-data'),
                         driver.config.parent/('.zeroos-maintenance-'+driver.tx+'-config')):
                if path.exists():
                    found[str(path)] = path.read_bytes() if path.is_file() else sorted(
                        str(p.relative_to(path)) for p in path.rglob('*'))
        return found


def build(home, volume, generations=('A', 'B', 'C', 'D'), fresh=True):
    """fresh: the register starts at the first enrolled update; otherwise cleanup begins on existing history."""
    history = History(home, volume)
    for number, (old, new) in enumerate(zip(generations, generations[1:])):
        summary = history.update(old, new, housekeeping=fresh and number == 0)
        if fresh and number == 0:
            assert summary['register'] == 'initialized' and summary['pinned'] == 1, summary
    return history


def as_apps_only(history):
    """Re-seal each committed generation as the 205 apps-only Update records it (review R2).

    A v4 scope with its runtime placements, the apps-only journal grammar and the control-storage stamp.
    The publication and its binding stay the real ones: InstalledDriver binds them with its
    {data, config, zvid} selection, as an apps-only run does.
    """
    from installer_update_scope import _scope_mac

    engine = history.engine
    for driver in history.drivers:
        tx = driver.tx
        path = engine.history/(tx+'.scope')
        body = maintenance.read_object(path)['body']
        (target, _), (prior, _) = body['packages']

        def placement(pin):
            return {'manifestSHA256': pin, 'inventorySHA256': '5'*64,
                    'installedDigest': hashlib.sha256(pin.encode()).hexdigest(),
                    'volumeUUID': 17, 'parentFileID': 3, 'digestFileID': 4}

        body = {**body, 'schema': 4, 'action': 'update-apps', 'targetVersion': '1.2.0',
                'runtime': {'prior': placement(prior), 'target': placement(target)},
                'selected': {**body['selected'], 'dataIdentity': history.volume.identity_at(driver.data),
                             'dataStore': 'fixture-store', 'configSha256': '8'*64}}
        maintenance.replace_record(path, {'body': body, 'mac': _scope_mac(engine.scope_key, body)})
        journal = engine._path(tx)
        row = maintenance.read_object(journal)
        plan = maintenance.Plan(**{**row['plan'], 'action': 'update-apps', 'migration_bytes': 0})
        row = {**row, 'plan': plan.__dict__, 'events': list(maintenance.APPS_ONLY_FORWARD), 'checkpoint': None}
        row['binding'] = maintenance.digest(maintenance.canonical([row['plan'], row['root'], row['approval'],
                                                                   row['stamp']]))
        row['mac'] = engine._journal_mac(row)
        maintenance.replace_record(journal, row)
        door = engine._stamp_path(plan)
        door.parent.mkdir(mode=0o700, exist_ok=True)
        (driver.data/door.name).rename(door)


def preserved(before, after):
    return all(after.get(key) == value for key, value in before.items())


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='zeroos-retention-test-', dir='/private/tmp')
        self.home = Path(self.temporary.name)
        self.volume_context = system_data_volume()
        self.volume = self.volume_context.__enter__()

    def tearDown(self):
        self.volume_context.__exit__(None, None, None)
        self.temporary.cleanup()

    def releases(self, home=None):
        return sorted(os.listdir((home or self.home)/installer.SUPPORT/'releases'))

    def release_set(self, *names):
        return sorted(name+suffix for name in names for suffix in ('', '.inventory.json'))


class RegisterTests(Fixture):
    def test_existing_enrollment_pins_every_earlier_set_then_cleans_newer_generations(self):
        history = build(self.home, self.volume, fresh=False)
        with self.assertRaises(retention.RetentionHold) as caught:
            retention.retire_obsolete(history.view(), dry_run=True)
        self.assertEqual(caught.exception.reason, 'retention-register-unset')
        before = (self.releases(), history.sealed_records())
        summary = retention.post_success(history.engine, history.key, self.volume, history.reference,
                                         self.home/'Applications', self.home, history.result)
        self.assertEqual((summary['register'], summary['pinned'], summary['candidates']), ('initialized', 3, 0))
        self.assertEqual((self.releases(), history.sealed_records()), before)
        register = retention.read_register(history.view())
        self.assertEqual(register['pinned'], sorted(software_hash(name) for name in 'ABC'))
        self.assertEqual((register['holds'], register['version'], register['initializedBy']),
                         ([], 1, history.driver.tx))
        # The next update has nothing newer than the pinned sets to retire.
        self.assertEqual(history.update('D', 'E', housekeeping=True)['candidates'], 0)
        # The one after retires D, the first generation installed after cleanup began.
        summary = history.update('E', 'F', housekeeping=True)
        self.assertEqual((summary['hold'], summary['retired']), (None, 4))
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C', 'E', 'F'))
        self.assertTrue(preserved(before[1], history.sealed_records()))

    def test_register_is_issuer_authenticated_bound_and_additive(self):
        history = build(self.home, self.volume)
        path = history.root/'retention'/'register.json'
        original = path.read_bytes()
        before = (self.releases(), history.sealed_records())
        forged = maintenance.read_object(path)
        forged['body']['pinned'] = []
        path.unlink()
        maintenance.place_record(path, forged)
        with self.assertRaises(retention.RetentionHold) as caught:
            retention.retire_obsolete(history.view())
        self.assertEqual(caught.exception.reason, 'retention-register-unverified')
        # A well-formed register made without the issuer's derived key does not authenticate either.
        other = FixtureHistory(history.engine, secrets.token_bytes(32), self.volume, history.reference,
                               self.home/'Applications', self.home)
        path.unlink()
        retention._write_register(other, {**forged['body'], 'pinned': []})
        self.assertEqual(retention.post_success(history.engine, history.key, self.volume, history.reference,
                                                self.home/'Applications', self.home, history.result),
                         {'hold': 'retention-register-unverified'})
        self.assertEqual((self.releases(), history.sealed_records()), before)
        path.unlink()
        path.write_bytes(original)
        path.chmod(0o600)
        with self.assertRaises(retention.RetentionHold) as caught:
            retention.initialize_register(history.view())
        self.assertEqual(caught.exception.reason, 'retention-register-exists')
        held = retention.add_holds(history.view(), [software_hash('B')])
        self.assertEqual((held['version'], held['holds']), (2, [software_hash('B')]))
        self.assertEqual(retention.add_holds(history.view(), [software_hash('B')]), held)
        review = retention.review_history(history.view(), held['pinned'], held['holds'])
        self.assertEqual(review.items, ())


class PlanningTests(Fixture):
    def test_dry_run_lists_exactly_the_obsolete_installer_owned_payloads(self):
        history = build(self.home, self.volume)
        tx1, tx2, tx3 = (driver.tx for driver in history.drivers)
        register = retention.read_register(history.view())
        review = retention.review_history(history.view(), register['pinned'])
        self.assertIsNone(review.hold)
        self.assertEqual(review.current, tx3)
        self.assertEqual(sorted((item.transaction, item.step) for item in review.items), sorted([
            (tx2, 'retain-controller'), (tx2, 'retain-viewer'), (tx1, 'publish-runtime'), (tx1, 'publish-inventory')]))
        self.assertIn((tx1, 'retain-controller', 'pinned when cleanup began'), review.kept)
        self.assertIn((tx2, 'publish-runtime', 'previous release kept for manual recovery'), review.kept)
        self.assertIn((tx3, '*', 'current update'), review.kept)
        self.assertIn(('*', 'checkpoints', 'data and settings snapshots are owner-data copies outside default retention'),
                      review.kept)
        self.assertEqual(dict(review.releases), {tx1: 'B', tx2: 'C'})
        self.assertEqual(review.predicted_bytes, sum(retention._tree(item.path, item.kind) for item in review.items))
        summary = retention.retire_obsolete(history.view(), dry_run=True)
        self.assertEqual((summary['candidates'], summary['predictedBytes']), (4, review.predicted_bytes))
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C', 'D'))

    def test_apps_only_generations_are_retired_through_their_bound_publications(self):
        """Review R2: a v4 scope's selection has more keys than the publication binds; A-B-C-D still retires."""
        history = build(self.home, self.volume)
        as_apps_only(history)
        tx1, tx2, tx3 = (driver.tx for driver in history.drivers)
        self.assertEqual(retention._scope(history.engine, tx1)['schema'], 4)
        review = retention.review_history(history.view(), retention.read_register(history.view())['pinned'])
        self.assertIsNone(review.hold)
        self.assertEqual(review.current, tx3)
        self.assertNotIn((tx1, '*', 'publication-unmatched'), review.kept)
        self.assertEqual(sorted((item.transaction, item.step) for item in review.items), sorted([
            (tx2, 'retain-controller'), (tx2, 'retain-viewer'), (tx1, 'publish-runtime'), (tx1, 'publish-inventory')]))
        self.assertEqual(dict(review.releases), {tx1: 'B', tx2: 'C'})

    def test_holds_and_rolled_back_outcomes_protect_their_packages(self):
        history = build(self.home, self.volume, ('A', 'B', 'C'))
        history.update('C', 'X', FailedLayout, expect='rolled-back')
        history.update('C', 'D')
        history.update('D', 'E')
        tx1, tx2, tx4 = history.drivers[0].tx, history.drivers[1].tx, history.drivers[3].tx
        register = retention.read_register(history.view())
        review = retention.review_history(history.view(), register['pinned'])
        self.assertEqual(sorted((item.transaction, item.step) for item in review.items), sorted([
            (tx2, 'retain-controller'), (tx2, 'retain-viewer'), (tx1, 'publish-runtime'), (tx1, 'publish-inventory')]))
        kept = {(tx, step): reason for tx, step, reason in review.kept}
        self.assertEqual(kept[(tx4, 'retain-controller')], 'kept for a rolled-back or aborted update')
        self.assertEqual(kept[(tx2, 'publish-runtime')], 'kept for a rolled-back or aborted update')
        self.assertEqual(kept[(tx2, 'publish-inventory')], 'kept with its runtime')
        self.assertEqual(kept[(tx1, 'retain-viewer')], 'pinned when cleanup began')
        held = retention.add_holds(history.view(), [software_hash('B')])
        review = retention.review_history(history.view(), held['pinned'], held['holds'])
        self.assertEqual(review.items, ())
        kept = {(tx, step): reason for tx, step, reason in review.kept}
        self.assertEqual((kept[(tx2, 'retain-controller')], kept[(tx1, 'publish-runtime')]), ('held package',)*2)

    def test_lookalike_replaced_altered_and_linked_payloads_stay(self):
        history = build(self.home, self.volume)
        tx1, tx2 = history.drivers[0].tx, history.drivers[1].tx
        retained2 = history.drivers[1].retained
        # Same name, different inode: a lookalike is never adopted.
        (retained2/'zeroOS.app').rename(self.home/'moved-zeroOS.app')
        install_object(retained2/'zeroOS.app', 'controller', 'B')
        # A hard link to a file inside the other retained app.
        os.link(retained2/'ZER0.app'/'version', self.home/'linked-version')
        # An unexpected file inside an owned release.
        (self.home/installer.SUPPORT/'releases'/'B'/'notes.txt').write_text('owner note')
        review = retention.review_history(history.view(), retention.read_register(history.view())['pinned'])
        kept = {(tx, step): reason for tx, step, reason in review.kept}
        self.assertEqual(kept[(tx2, 'retain-controller')], 'replaced or renamed')
        self.assertEqual(kept[(tx2, 'retain-viewer')], 'unverified content')
        self.assertEqual(kept[(tx1, 'publish-runtime')], 'unverified content')
        self.assertEqual(kept[(tx1, 'publish-inventory')], 'kept with its runtime')
        self.assertEqual(review.items, ())
        self.assertEqual(retention.retire_obsolete(history.view())['candidates'], 0)
        self.assertTrue((retained2/'zeroOS.app').exists() and (self.home/'moved-zeroOS.app').exists())
        self.assertTrue((self.home/installer.SUPPORT/'releases'/'B'/'notes.txt').exists())
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C', 'D'))

    def test_unsettled_history_replaced_folders_or_lock_contention_defers(self):
        history = build(self.home, self.volume)
        pinned = retention.read_register(history.view())['pinned']
        before = history.sealed_records()
        maintenance.place_record(history.root/'pending.json', {'synthetic': 'pending'})
        self.assertEqual(retention.retire_obsolete(history.view())['hold'], 'unverified-history')
        (history.root/'pending.json').unlink()
        stamp = history.driver.data/('.zeroos-maintenance-door-'+history.driver.tx)
        stamp.rename(self.home/'stamp-aside')
        self.assertEqual(retention.review_history(history.view(), pinned).hold, 'current-handoff-unconfirmed')
        (self.home/'stamp-aside').rename(stamp)
        releases = self.home/installer.SUPPORT/'releases'
        releases.rename(self.home/'releases-aside')
        releases.mkdir(mode=0o700)
        self.assertEqual(retention.review_history(history.view(), pinned).hold, 'selection-changed')
        releases.rmdir()
        (self.home/'releases-aside').rename(releases)
        with maintenance.installer_lock(history.root):
            with self.assertRaises(OSError):
                retention.retire_obsolete(history.view())
        self.assertEqual(history.sealed_records(), before)
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C', 'D'))


class WriterTests(Fixture):
    def test_retirement_holds_before_rename_when_the_payload_identity_is_unavailable(self):
        import ctypes
        from unittest.mock import Mock, patch

        history = build(self.home, self.volume)
        view = history.view()
        sealed = history.sealed_records()
        move = retention._rename_excl
        identify = view.volume.identity
        kernel = Mock()
        for rename in (kernel.renamex_np, kernel.renameatx_np, kernel.renameat2):
            rename.side_effect = AssertionError('payload rename requested without verified identity')
        unavailable = []
        def observe_move(origin, target, *authority, **options):
            if target.parent.parent != view.retention/'quarantine':
                return move(origin, target, *authority, **options)
            source = origin.lstat()
            def identify_held(fd):
                if os.path.samestat(source, os.fstat(fd)):
                    unavailable.append(origin)
                    raise ValueError('fixture cannot observe this payload identity')
                return identify(fd)
            # Both macOS rename entry points terminate in the recorder during this move.
            with (patch.object(view.volume, 'identity', side_effect=identify_held),
                  patch.object(ctypes, 'CDLL', return_value=kernel),
                  patch.object(retention, '_LIBC', kernel, create=True)):
                return move(origin, target, *authority, **options)

        with (patch.object(retention, '_rename_excl', side_effect=observe_move),
              self.assertRaisesRegex(retention.RetentionHold, 'retention-volume-unverified')):
            retention.retire_obsolete(view)
        [(job, record)] = retention._records(view)
        first = retention._load(view, record)['items'][0]
        origin = Path(first['origin'])
        self.assertEqual(unavailable, [origin])
        self.assertEqual(kernel.method_calls, [])
        self.assertEqual(first['state'], 'planned')
        self.assertEqual(view.volume.identity_at(origin), first['identity'])
        self.assertFalse((view.retention/'quarantine'/job/first['quarantine']).exists())
        self.assertEqual(history.sealed_records(), sealed)

    def _pause_retirement(self, frontier):
        history = build(self.home, self.volume)
        view = history.view()
        def stop(reached):
            if reached == frontier:
                raise Interrupted(reached)
        with self.assertRaises(Interrupted):
            retention.retire_obsolete(view, fault=stop)
        [(job, record)] = retention._records(view)
        return history, view, record, view.retention/'quarantine'/job

    def test_normal_quarantine_supplies_the_authenticated_volume_and_object(self):
        history = build(self.home, self.volume)
        view = history.view()
        observed = []
        move = retention._rename_excl
        def record_move(origin, target, *authority, **options):
            if target.parent.parent != view.retention/'quarantine':
                return move(origin, target, *authority, **options)
            observed.append((origin, target, authority, options))
            raise Interrupted('recorded before move')
        with patch.object(retention, '_rename_excl', side_effect=record_move), self.assertRaises(Interrupted):
            retention.retire_obsolete(view)
        [(job, record)] = retention._records(view)
        first = retention._load(view, record)['items'][0]
        origin = Path(first['origin'])
        parked = view.retention/'quarantine'/job/first['quarantine']
        self.assertEqual(observed, [(origin, parked, (view.volume, first['identity']), {})])
        self.assertTrue(origin.exists())
        self.assertFalse(parked.exists())

    def test_custody_os_failures_have_specific_holds(self):
        import installer_retention_custody as custody
        origin, target = self.home/'eligible', self.home/'parked'
        origin.write_bytes(b'eligible')
        expected = self.volume.identity_at(origin)
        for code, reason in ((errno.EXDEV, 'retention-volume-changed'), (errno.ENOENT, 'retention-leaf-changed'),
                             (errno.EEXIST, 'retention-destination-occupied'), (errno.EIO, 'retention-filesystem-unverified')):
            with (self.subTest(code=code), patch.object(custody, '_rename_restore_exclusive',
                                                        side_effect=OSError(code, os.strerror(code))),
                  self.assertRaisesRegex(retention.RetentionHold, reason)):
                custody.move(origin, target, self.volume, expected)
        with custody.open_parent(self.home) as parent:
            with self.assertRaisesRegex(retention.RetentionHold, 'retention-leaf-changed'):
                with custody.held_leaf(parent, 'missing'):
                    self.fail('unexpected open')
        self.assertEqual(origin.read_bytes(), b'eligible')
        self.assertFalse(target.exists())

    def test_resume_records_the_specific_location_error_without_rewriting_the_update(self):
        history, view, record, _ = self._pause_retirement('intent')
        observed = self.volume.identity_at
        original = Path(retention._load(view, record)['items'][0]['origin'])
        def unreadable(path):
            if path == original:
                raise OSError(errno.ELOOP, 'unavailable identity')
            return observed(path)
        with patch.object(self.volume, 'identity_at', side_effect=unreadable):
            outcome = retention.post_success(history.engine, history.key, self.volume, history.reference,
                                             history.home/'Applications', history.home, history.result)
        self.assertEqual(outcome, {'hold':'retention-leaf-changed'})
        self.assertEqual(retention._load(view, view.retention/'last.json')['hold'], outcome['hold'])
        self.assertTrue(original.exists())
        self.assertEqual(history.engine.report(history.driver.tx)['state'], 'committed')

    def test_unavailable_locations_hold_and_resume_confirms_the_parked_identity(self):
        history, view, record, folder = self._pause_retirement('renamed-0')
        first = retention._load(view, record)['items'][0]
        origin, parked = Path(first['origin']), folder/first['quarantine']
        observation = self.volume.identity_at
        with (patch.object(self.volume, 'identity_at', side_effect=lambda path: None if path == parked else observation(path)),
              patch.object(retention, '_rename_excl') as move, patch.object(retention, '_remove') as remove):
            with self.assertRaisesRegex(retention.RetentionHold, 'retention-location-unverified'):
                retention.retire_obsolete(view)
            move.assert_not_called()
            remove.assert_not_called()
        unexpected_id = [first['identity'][0], first['identity'][1]+1]
        with (patch.object(self.volume, 'identity_at', side_effect=lambda path: unexpected_id if path == parked else observation(path)),
              patch.object(retention, '_rename_excl', side_effect=AssertionError('unexpected move')) as move):
            with self.assertRaisesRegex(retention.RetentionHold, 'retention-quarantine-ambiguous'):
                retention.retire_obsolete(view)
            move.assert_not_called()
        self.assertFalse(origin.exists())
        self.assertEqual(observation(parked), first['identity'])
        def read_move(source, target, volume, expected, **options):
            self.assertEqual((source, target, volume, expected, options),
                             (origin, parked, self.volume, first['identity'], {'moved': True}))
            raise Interrupted('resume custody')
        with patch.object(retention, '_rename_excl', side_effect=read_move) as move, self.assertRaises(Interrupted):
            retention.retire_obsolete(view)
        move.assert_called_once()
        self.assertFalse(origin.exists())
        self.assertEqual(observation(parked), first['identity'])
        self.assertEqual(retention._load(view, record)['items'][0]['state'], 'planned')

    def test_quarantine_policy_checks_parent_name_and_leaf_id_before_removal(self):
        history, view, record, folder = self._pause_retirement('quarantined')
        first = retention._load(view, record)['items'][0]
        parked = folder/first['quarantine']
        folder_stat = folder.stat()
        events = []
        check_name, identify = retention.check_name, retention.identity
        def name(parent, leaf, fd):
            check_name(parent, leaf, fd)
            if leaf == folder.name and os.path.samestat(folder_stat, os.fstat(fd)):
                events.append('folder bound')
        def unavailable(volume, fd):
            result = identify(volume, fd)
            if result == first['identity']:
                events.append('leaf checked')
                return [result[0], result[1]+1]
            return result
        with (patch.object(retention, 'check_name', side_effect=name), patch.object(retention, 'identity', side_effect=unavailable),
              patch.object(retention, '_remove', side_effect=AssertionError('unexpected removal')) as remove,
              patch.object(retention, '_rename_excl', side_effect=AssertionError('unexpected move')) as move):
            with self.assertRaisesRegex(retention.RetentionHold, 'retention-quarantine-ambiguous'):
                retention.retire_obsolete(view)
            remove.assert_not_called()
            move.assert_not_called()
        self.assertEqual(events, ['folder bound', 'leaf checked'])
        self.assertEqual(self.volume.identity_at(parked), first['identity'])
        self.assertEqual(retention._load(view, record)['phase'], 'quarantined')

    def test_ordinary_move_checks_the_parked_name_before_and_after_both_barriers(self):
        import installer_retention_custody as custody
        old, new = self.home/'old', self.home/'new'
        old.write_bytes(b'eligible')
        check, sync = custody.check_name, custody.sync_parent
        events = []
        def name(parent, leaf, fd):
            check(parent, leaf, fd)
            if leaf == new.name:
                events.append('named')
        def barrier(fd):
            sync(fd)
            events.append('sync')
        with patch.object(custody, 'check_name', side_effect=name), patch.object(custody, 'sync_parent', side_effect=barrier):
            custody.move(old, new, self.volume, self.volume.identity_at(old))
        self.assertEqual(events, ['named', 'sync', 'sync', 'named'])
        self.assertEqual(new.read_bytes(), b'eligible')

    def test_record_replacement_and_leaf_observations_use_the_open_directory(self):
        import installer_retention_custody as custody
        path = self.home/'record'
        path.write_bytes(b'old')
        old = path.stat()
        def record_replace(src, target, **descriptors):
            self.assertEqual(target, path.name)
            self.assertEqual(Path(src).name, src)
            first, second = descriptors['src_dir_fd'], descriptors['dst_dir_fd']
            self.assertTrue(os.path.samestat(self.home.stat(), os.fstat(first)))
            self.assertEqual(first, second)
            raise Interrupted('record replacement')
        with patch.object(os, 'replace', side_effect=record_replace), self.assertRaises(Interrupted):
            custody.write_bytes(path, b'new', replace=True)
        self.assertTrue(os.path.samestat(old, path.stat()))
        with custody.open_parent(self.home) as parent, custody.held_leaf(parent, path.name) as fd:
            with patch.object(os.path, 'samestat', return_value=False), self.assertRaisesRegex(retention.RetentionHold, 'retention-leaf-changed'):
                custody.check_name(parent, path.name, fd)
        second = self.home/'alias'
        os.link(path, second)
        with custody.open_parent(self.home) as parent, self.assertRaisesRegex(retention.RetentionHold, 'retention-leaf-unverified'):
            with custody.held_leaf(parent, path.name):
                self.fail('linked regular file accepted')

    def test_parent_verifier_refuses_link_components_and_changed_observation(self):
        import installer_retention_custody as custody
        from unittest.mock import patch
        parent = self.home/'parent'
        child = parent/'child'
        child.mkdir(parents=True)
        alias = self.home/'alias'
        alias.symlink_to(parent, target_is_directory=True)
        for directory in (alias, alias/'child'):
            with self.assertRaises(retention.RetentionHold):
                with custody.open_parent(directory):
                    self.fail('link component was accepted')
        with custody.open_parent(child) as held:
            with patch.object(custody.os.path, 'samestat', return_value=False), self.assertRaises(retention.RetentionHold):
                custody.check_parent(child, held)

    def test_replacement_and_inventory_removal_require_the_original_held_leaf(self):
        import installer_retention_custody as custody
        original = self.home/'record'
        original.write_bytes(b'old')
        other = self.home/'other'
        other.write_bytes(b'other')
        with self.assertRaises(retention.RetentionHold):
            custody.remove_inventory(original, self.volume, self.volume.identity_at(other),
                                     hashlib.sha256(b'old').hexdigest(), 64)
        self.assertEqual(original.read_bytes(), b'old')
        with self.assertRaises(retention.RetentionHold):
            custody.remove_inventory(original, self.volume, self.volume.identity_at(original), '0'*64, 64)
        self.assertEqual(original.read_bytes(), b'old')
        custody.write_bytes(original, b'new', replace=True)
        self.assertEqual(original.read_bytes(), b'new')
        custody.remove_inventory(original, self.volume, self.volume.identity_at(original),
                                 hashlib.sha256(b'new').hexdigest(), 64)
        self.assertFalse(original.exists())

    def test_wrong_volume_and_unsupported_source_hold_before_mutation(self):
        from unittest.mock import patch
        old, new = self.home/'source', self.home/'target'
        old.write_bytes(b'eligible')
        original = self.volume.identity_at(old)
        with patch.object(self.volume, 'identity', side_effect=ValueError('unknown volume')):
            with self.assertRaisesRegex(retention.RetentionHold, 'retention-volume-unverified'):
                retention._rename_excl(old, new, self.volume, original)
        linked = self.home/'linked-leaf'
        linked.symlink_to(old)
        with self.assertRaisesRegex(retention.RetentionHold, 'retention-leaf-unverified'):
            retention._rename_excl(linked, new, self.volume, original)
        self.assertFalse(new.exists())
        self.assertEqual(old.read_bytes(), b'eligible')

    def test_lost_parent_proof_after_move_stays_held_until_a_verified_resume(self):
        import installer_retention_custody as custody
        from unittest.mock import patch
        old, new = self.home/'source', self.home/'target'
        old.write_bytes(b'eligible')
        original = self.volume.identity_at(old)
        observe = custody.check_parent
        def checked(path, fd):
            if new.exists():
                raise retention.RetentionHold('retention-parent-changed')
            observe(path, fd)
        with patch.object(custody, 'check_parent', checked), self.assertRaises(retention.RetentionHold):
            retention._rename_excl(old, new, self.volume, original)
        self.assertFalse(old.exists())
        self.assertEqual(new.read_bytes(), b'eligible')
        retention._rename_excl(old, new, self.volume, original, moved=True)
        self.assertEqual(self.volume.identity_at(new), original)

    def test_move_requires_the_authenticated_source_identity_and_exclusive_destination(self):
        old, new = self.home/'source', self.home/'target'
        old.write_bytes(b'eligible')
        new.write_bytes(b'keep')
        wrong = self.volume.identity_at(new)
        original = self.volume.identity_at(old)
        with self.assertRaises((ValueError, retention.RetentionHold, OSError)):
            retention._rename_excl(old, self.home/'unused', self.volume, wrong)
        self.assertEqual(old.read_bytes(), b'eligible')
        with self.assertRaises((ValueError, retention.RetentionHold, OSError)):
            retention._rename_excl(old, new, self.volume, original)
        self.assertEqual(new.read_bytes(), b'keep')

    def test_verified_move_and_resume_sync_the_original_open_parent_directories(self):
        from unittest.mock import patch
        source, target = self.home/'from', self.home/'to'
        source.mkdir()
        target.mkdir()
        old, new = source/'leaf', target/'leaf'
        old.write_bytes(b'eligible')
        identity = self.volume.identity_at(old)
        parents = [source.stat().st_ino, target.stat().st_ino]
        sync = os.fsync
        for resumed in (False, True):
            seen = []
            def barrier(fd):
                seen.append(os.fstat(fd).st_ino)
                sync(fd)
            with patch.object(os, 'fsync', barrier):
                retention._rename_excl(old, new, self.volume, identity, moved=resumed)
            self.assertEqual(seen, parents)
            self.assertEqual(self.volume.identity_at(new), identity)

    def test_retire_preserves_history_and_admits_the_next_updates(self):
        history = build(self.home, self.volume)
        tx1, tx2, tx3 = (driver.tx for driver in history.drivers)
        before = history.sealed_records()
        predicted = retention.review_history(history.view(), retention.read_register(history.view())['pinned']).predicted_bytes
        summary = retention.retire_obsolete(history.view())
        self.assertEqual((summary['hold'], summary['retired'], summary['predictedRetiredBytes']), (None, 4, predicted))
        self.assertIsInstance(summary['observedFreeChange'], int)
        self.assertEqual(self.releases(), self.release_set('A', 'C', 'D'))
        self.assertTrue(history.drivers[1].retained.is_dir() and not any(history.drivers[1].retained.iterdir()))
        for role in ('viewer', 'controller'):
            verify_object(history.drivers[0].retained/APP[role], role, 'A')
            verify_object(history.drivers[2].retained/APP[role], role, 'C')
            verify_object(self.home/'Applications'/APP[role], role, 'D')
        for driver in history.drivers:
            self.assertTrue(driver.staged['runtime'].parent.is_dir() and driver.staged['controller'].parent.is_dir())
        self.assertEqual(history.sealed_records(), before)
        self.assertEqual([history.engine.report(tx)['state'] for tx in (tx1, tx2, tx3)], ['committed']*3)
        self.assertEqual(history.driver.app_publication.report()['state'], 'committed')
        self.assertFalse(os.listdir(history.root/'retention'/'quarantine'))
        again = retention.retire_obsolete(history.view())
        self.assertEqual((again['hold'], again['candidates']), (None, 0))
        # Ordinary verified consecutive updates now clean their own superseded generation, with no file edits.
        self.assertEqual(history.update('D', 'E', housekeeping=True)['retired'], 4)
        self.assertEqual(self.releases(), self.release_set('A', 'D', 'E'))
        self.assertEqual(history.update('E', 'F', housekeeping=True)['retired'], 4)
        self.assertEqual(self.releases(), self.release_set('A', 'E', 'F'))
        history.engine.assert_normal_start_allowed()
        self.assertTrue(preserved(before, history.sealed_records()))

    def test_every_interruption_frontier_settles_on_retry(self):
        frontiers = ('intent', 'renamed-0', 'moved-0', 'moved-3', 'quarantined', 'deleted-0', 'retired-0',
                     'retired-3', 'complete')
        for frontier in frontiers:
            with self.subTest(frontier=frontier), tempfile.TemporaryDirectory(
                    prefix='zeroos-retention-test-', dir='/private/tmp') as folder:
                history = build(Path(folder), self.volume)
                before = history.sealed_records()

                def fault(reached):
                    if reached == frontier:
                        raise Interrupted(reached)
                with self.assertRaises(Interrupted):
                    retention.retire_obsolete(history.view(), fault=fault)
                retention.retire_obsolete(history.view())
                final = retention.retire_obsolete(history.view())
                self.assertEqual((final['hold'], final['candidates']), (None, 0))
                self.assertEqual(self.releases(Path(folder)), self.release_set('A', 'C', 'D'))
                self.assertEqual(history.sealed_records(), before)
                self.assertFalse(os.listdir(history.root/'retention'/'quarantine'))
                for _, path in retention._records(history.view()):
                    self.assertEqual(retention._load(history.view(), path)['phase'], 'complete')
                history.engine.assert_normal_start_allowed()

    def test_forged_or_foreign_retention_state_holds_without_deleting(self):
        history = build(self.home, self.volume)

        def stop(reached):
            if reached == 'quarantined':
                raise Interrupted(reached)
        with self.assertRaises(Interrupted):
            retention.retire_obsolete(history.view(), fault=stop)
        (record_id, path), = retention._records(history.view())
        quarantine = history.root/'retention'/'quarantine'/record_id
        (quarantine/'99').write_text('foreign')
        with self.assertRaises(retention.RetentionHold) as caught:
            retention.retire_obsolete(history.view())
        self.assertEqual(caught.exception.reason, 'retention-quarantine-ambiguous')
        (quarantine/'99').unlink()
        forged = maintenance.read_object(path)
        forged['body']['items'][0]['origin'] = str(self.home/'data')
        path.unlink()
        maintenance.place_record(path, forged)
        with self.assertRaises(retention.RetentionHold) as caught:
            retention.retire_obsolete(history.view())
        self.assertEqual(caught.exception.reason, 'retention-record-unverified')
        self.assertTrue((self.home/'data'/'message').exists())

    def test_cleanup_failure_never_changes_the_committed_update(self):
        history = build(self.home, self.volume, ('A', 'B', 'C'))
        report = history.engine.report(history.driver.tx)
        original = retention.retire_obsolete

        def broken(view, **_):
            raise RuntimeError('synthetic housekeeping failure')
        retention.retire_obsolete = broken
        try:
            outcome = retention.post_success(history.engine, history.key, self.volume, history.reference,
                                             self.home/'Applications', self.home, history.result)
        finally:
            retention.retire_obsolete = original
        self.assertEqual(outcome, {'hold': 'retention-failed'})
        self.assertEqual(history.engine.report(history.driver.tx), report)
        self.assertEqual(retention.post_success(history.engine, history.key, self.volume, history.reference,
                                                self.home/'Applications', self.home,
                                                {**history.result, 'reason': 'activation'}),
                         {'hold': 'update-not-committed'})
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C'))


class RobustnessTests(Fixture):
    def stop_at_quarantine(self, history):
        def stop(reached):
            if reached == 'quarantined':
                raise Interrupted(reached)
        with self.assertRaises(Interrupted):
            retention.retire_obsolete(history.view(), fault=stop)
        (record_id, path), = retention._records(history.view())
        return history.root/'retention'/'quarantine'/record_id, path

    def test_only_objects_published_by_an_earlier_enrolled_update_are_retired(self):
        history = build(self.home, self.volume)
        tx1 = history.drivers[0].tx
        review = retention.review_history(history.view(), frozenset())
        kept = {(tx, step): reason for tx, step, reason in review.kept}
        for step in ('retain-controller', 'retain-viewer'):
            self.assertEqual(kept[(tx1, step)], 'not published by an earlier enrolled update')
        self.assertFalse(any(item.transaction == tx1 and item.step.startswith('retain-') for item in review.items))

    def test_runtime_with_operational_records_stays_and_a_lone_launcher_lock_does_not(self):
        history = build(self.home, self.volume)
        tx1 = history.drivers[0].tx
        records = self.home/installer.SUPPORT/'releases'/'B'/'.zeroos-runtime'
        records.mkdir(mode=0o700)
        (records/'launcher.lock').write_bytes(b'')
        (records/'raw-launch-attempts').mkdir(mode=0o700)
        (records/'raw-launch-attempts'/'attempt.log').write_text('synthetic launch log')
        pinned = retention.read_register(history.view())['pinned']
        kept = {(tx, step): reason for tx, step, reason in retention.review_history(history.view(), pinned).kept}
        self.assertEqual(kept[(tx1, 'publish-runtime')], 'operational records present')
        self.assertEqual(kept[(tx1, 'publish-inventory')], 'kept with its runtime')
        self.assertEqual(retention.retire_obsolete(history.view())['retired'], 2)
        self.assertTrue((records/'raw-launch-attempts'/'attempt.log').exists())
        (records/'raw-launch-attempts'/'attempt.log').unlink()
        (records/'raw-launch-attempts').rmdir()
        self.assertEqual(retention.retire_obsolete(history.view())['retired'], 2)
        self.assertEqual(self.releases(), self.release_set('A', 'C', 'D'))

    def test_item_cap_and_time_budget_defer_the_rest_to_the_next_run(self):
        history = build(self.home, self.volume)
        exhausted = retention.retire_obsolete(history.view(), budget=retention.Budget(0))
        self.assertEqual(exhausted['candidates'], 0)
        self.assertIn('deferred to the next update', [entry[2] for entry in exhausted['kept']])
        original = retention.MAX_ITEMS
        retention.MAX_ITEMS = 2
        try:
            first = retention.retire_obsolete(history.view())
            second = retention.retire_obsolete(history.view())
        finally:
            retention.MAX_ITEMS = original
        self.assertEqual((first['retired'], second['retired']), (2, 2))
        self.assertIn('deferred to the next update', [entry[2] for entry in first['kept']])
        self.assertEqual(self.releases(), self.release_set('A', 'C', 'D'))

    def test_interrupted_scratch_finder_metadata_and_bounded_records(self):
        history = build(self.home, self.volume)
        folder = history.root/'retention'
        scratch = folder/(secrets.token_hex(16)+'.json.tmp-'+secrets.token_hex(16))
        scratch.write_text('{"partial')
        scratch.chmod(0o600)
        (folder/'.DS_Store').write_bytes(b'finder')
        quarantine, path = self.stop_at_quarantine(history)
        (quarantine/'.DS_Store').write_bytes(b'finder')
        self.assertEqual(retention.retire_obsolete(history.view())['hold'], None)
        self.assertFalse(scratch.exists() or quarantine.exists())
        self.assertEqual(self.releases(), self.release_set('A', 'C', 'D'))
        body = retention._load(history.view(), path)
        self.assertNotIn('kept', body)
        self.assertEqual({tx for tx, _ in body['releases']}, {item['transaction'] for item in body['items']})
        self.assertLess(path.stat().st_size, 8192)

    def test_partly_removed_tree_completes_on_retry(self):
        history = build(self.home, self.volume)
        quarantine, _ = self.stop_at_quarantine(history)
        directories = [entry for entry in sorted(quarantine.iterdir()) if entry.is_dir()]
        # A process loss inside the descriptor-relative walk leaves a partly removed owned tree.
        (directories[0]/'version').unlink()
        retention.retire_obsolete(history.view())
        self.assertFalse(quarantine.exists())
        self.assertEqual(self.releases(), self.release_set('A', 'C', 'D'))


class ProductionVerifierTests(Fixture):
    def production(self, history):
        return retention.EnrolledHistory(history.engine, history.key, self.volume, history.reference,
                                         self.home/'Applications', self.home)

    def test_signed_verifiers_refuse_unsigned_synthetic_payloads(self):
        history = build(self.home, self.volume)
        tx1, tx2 = history.drivers[0].tx, history.drivers[1].tx
        review = retention.review_history(self.production(history),
                                          retention.read_register(self.production(history))['pinned'])
        kept = {(tx, step): reason for tx, step, reason in review.kept}
        self.assertEqual(review.items, ())
        self.assertEqual((kept[(tx2, 'retain-controller')], kept[(tx1, 'publish-runtime')]), ('unverified content',)*2)
        summary = retention.post_success(history.engine, history.key, self.volume, history.reference,
                                         self.home/'Applications', self.home, history.result)
        self.assertEqual((summary['hold'], summary['candidates']), (None, 0))
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C', 'D'))

    def test_runtime_inventory_verifier_accepts_exact_and_refuses_altered_bytes(self):
        runtime = self.home/'R'
        (runtime/'bin').mkdir(parents=True, mode=0o755)
        tool = runtime/'bin'/'tool'
        tool.write_bytes(b'synthetic runtime')
        tool.chmod(0o644)
        rows = [{'path': 'bin', 'type': 'directory', 'mode': 0o755},
                {'path': 'bin/tool', 'type': 'file', 'mode': 0o644,
                 'sha256': hashlib.sha256(b'synthetic runtime').hexdigest()}]
        (self.home/'R.inventory.json').write_text(json.dumps({'files': rows}))
        retention.EnrolledHistory.verify(None, 'publish-runtime', runtime)
        tool.write_bytes(b'synthetic RUNTIME')
        with self.assertRaises(Exception):
            retention.EnrolledHistory.verify(None, 'publish-runtime', runtime)
        with self.assertRaises(subprocess.CalledProcessError):
            retention.EnrolledHistory.verify(None, 'retain-controller', runtime)

    def test_production_custody_is_required(self):
        from installer_production_issuer import InstalledDriver
        history = build(self.home, self.volume, ('A', 'B', 'C'))
        driver = history.engine.driver
        driver.held = None
        driver.require_custody = lambda: InstalledDriver.require_custody(driver)
        self.assertEqual(retention.post_success(history.engine, history.key, self.volume, history.reference,
                                                self.home/'Applications', self.home, history.result),
                         {'hold': 'retention-failed'})
        self.assertEqual(self.releases(), self.release_set('A', 'B', 'C'))


def qualify_remount():
    """Retire, remount with a new device number, then commit, roll back and commit the next updates."""
    with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
        first, guard, other = (Images(Path(folder)) for _ in range(3))
        original, reserve, foreign = first.create(), guard.create(), other.create()
        with first.attach(original) as home, _opened_volume(first.mount) as volume:
            history = build(home, volume)
            before = history.sealed_records()
            device = history.root.stat().st_dev
            with other.attach(foreign), _opened_volume(other.mount) as wrong:
                # A foreign volume cannot even derive the retention key for this installer root.
                try:
                    history.view(wrong)
                except ValueError:
                    pass
                else:
                    raise AssertionError('A foreign volume opened a retention view.')
                assert retention.post_success(history.engine, history.key, wrong, history.reference,
                                              home/'Applications', home, history.result) == {'hold': 'retention-failed'}
                assert history.sealed_records() == before and len(os.listdir(home/installer.SUPPORT/'releases')) == 8
            summary = retention.retire_obsolete(history.view())
            assert (summary['hold'], summary['retired']) == (None, 4), summary
            assert history.sealed_records() == before
        print('PASS: obsolete enrolled payloads retired with every signed record unchanged.', flush=True)
        with guard.attach(reserve), first.attach(original) as home, _opened_volume(first.mount) as volume:
            assert history.root.stat().st_dev != device
            history.home, history.volume = home, volume
            history.update('D', 'E')
            history.update('E', 'X', FailedLayout, expect='rolled-back')
            history.update('E', 'F')
            history.engine.assert_normal_start_allowed()
            summary = retention.retire_obsolete(history.view())
            releases = home/installer.SUPPORT/'releases'
            assert (summary['hold'], summary['retired']) == (None, 8), summary
            assert sorted(os.listdir(releases)) == ['A', 'A.inventory.json', 'E', 'E.inventory.json',
                                                    'F', 'F.inventory.json'], sorted(os.listdir(releases))
            assert preserved(before, history.sealed_records())
            releases.rename(home/installer.SUPPORT/'releases-aside')
            releases.mkdir(mode=0o700)
            assert retention.retire_obsolete(history.view())['hold'] == 'selection-changed'
            releases.rmdir()
            (home/installer.SUPPORT/'releases-aside').rename(releases)
        print('PASS: after an APFS remount the next update committed, a failed update rolled back, '
              'and a replaced release folder or foreign volume retired nothing.', flush=True)
        assert not any(os.path.lexists(image.mount) for image in (first, guard, other))


class PlacementSelectionTests(unittest.TestCase):
    """Review R2: a placement between two Updates compares only the selection the publications bind."""

    def test_v4_rows_compare_only_their_bound_selection(self):
        import types
        from installer_finder import receipt_for

        pins = ['1'*64, '1'*64+':'+'2'*40]
        bound = {'data': '/fixture/data', 'config': '/fixture/config', 'zvid': [False, None]}
        v4 = {**bound, 'dataIdentity': [17, 4], 'dataStore': 'fixture-store', 'configSha256': '8'*64}
        generation = types.SimpleNamespace(transaction='a'*32, target=pins[0])
        successor = types.SimpleNamespace(transaction='b'*32, previous=pins[0], action='update-apps')
        with tempfile.TemporaryDirectory(prefix='zeroos-retention-test-', dir='/private/tmp') as folder:
            history = Path(folder)
            tx = uuid.UUID(receipt_for((None, *pins), (None, *pins), 0)[:-5]).hex
            for suffix in ('.scope', '.json'):
                (history/(tx+suffix)).write_bytes(b'{}')

            def review(source, following):
                engine = types.SimpleNamespace(
                    history=history, scope_key=None, _path=lambda name: history/(name+'.json'),
                    read_history_journal=lambda name: ({'scope': 'ids'}, generation if name == 'a'*32 else successor,
                                                       {'schema': 4, 'packages': [None, pins], 'selected': following}))
                view = types.SimpleNamespace(engine=engine, key=None, volume=None, enrollment=None)
                scope = types.SimpleNamespace(action='place-apps', incoming_pins=tuple(pins), prior_pins=tuple(pins))
                placed = {'steps': ['publish-controller', 'publish-viewer'], 'identities': [[1, 2], [1, 3]]}
                with patch.object(retention, '_scope', return_value={'schema': 4, 'packages': [pins, pins],
                                                                     'selected': source}), \
                        patch('installer_update_scope.read_enrolled_scope', return_value=scope), \
                        patch('installer_missing_apps_history.read_terminal_placement',
                              return_value=({'scope': 'ids', 'warnings': []}, None, placed)):
                    return retention._latest_app_publication(view, generation, successor, {})

            expected = {'publish-controller': [1, 2], 'publish-viewer': [1, 3]}
            self.assertEqual(review(v4, v4), expected)
            # Only configSha256 changed between the two v4 rows: the bound selection is the same.
            self.assertEqual(review(v4, {**v4, 'configSha256': '9'*64}), expected)
            with self.assertRaises(retention.RetentionHold):
                review(v4, {**v4, 'data': '/fixture/other'})


if __name__ == '__main__':
    if sys.argv[1:] == ['--qualify-retention-remount']:
        qualify_remount()
    else:
        unittest.main()
