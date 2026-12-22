"""205 S3 B4a: the public apps-only Update route (entry frame, Finder mutex, approval kind 3, staging order).

The route tests run on the real Fresh enrollment of the floor-admission fixture with its real admission,
enrollment, history and live slots. Doubles stand only at the native approval, the staging copies and the
engine run (their own suites cover them: installer-apps-runtime, installer-maintenance-engine).
"""
import io
import os
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import installer_maintenance_engine as maintenance
import installer_official_actions as actions
import installer_production_issuer as issuer
from installer_public_chooser import CheckResult

ADMISSION = runpy.run_path(str(Path(__file__).with_name('installer-apps-update-admission.test.py')))


def route():
    import installer_apps_update
    return installer_apps_update


class QuitWorld:
    """The macOS side of part (a): the running apps of the installed pair, our Supervisor's session (its
    installation lock, held by the launcher for its whole life) and its clean-OFF marker. The apps run their
    own quit paths: an app that accepts closes ``close_at`` seconds after the request; one that refuses
    (Cancel in its own alert, an unverifiable Chat status) stays open. Time is a fake clock."""

    def __init__(self, test, *, running=None, order=None, apps=None, supervisor=True, clean=True, quiet=True,
                 closes=True, close_at=0, lock=None, session_ends_with_app=True, app_exit_lag=0):
        self.running = running            # an ExitStack holding the real installation lock, or None
        self.lock = lock                  # a fake lock observation (unit tests), or None for the real lock
        self.apps = set((1,) if apps is None and (running is not None or lock) else (apps or ()))
        self.order = [] if order is None else order
        self.supervisor, self.clean, self.quiet = supervisor, clean, quiet
        self.closes, self.close_at, self.session_ends_with_app = closes, close_at, session_ends_with_app
        self.now, self.pending, self.requests = 0.0, {}, []
        self.app_exit_lag, self.exiting = app_exit_lag, {}  # R3: the app leaves this long after its launcher

    def clock(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds
        self._settle()

    def _settle(self):
        for role, at in list(self.exiting.items()):
            if self.now >= at:
                del self.exiting[role]
                self.apps.discard(role)
        for role, at in list(self.pending.items()):
            if self.now >= at:
                del self.pending[role]
                if role == 1 and self.app_exit_lag:
                    self.exiting[role] = self.now + self.app_exit_lag
                else:
                    self.apps.discard(role)
                if role == 1 and self.session_ends_with_app:
                    if self.running is not None:
                        self.running.close()
                        self.running = None
                    if self.lock is not None:
                        self.lock = False
                    self.supervisor = False

    def request_quit(self, role):
        self.requests.append(role)
        self.order.append(('quit', role))
        accepts = self.closes if type(self.closes) is bool else self.closes.get(role, True)
        if accepts and role in self.apps:
            self.pending[role] = self.now + self.close_at
            self._settle()
        return True

    def app_running(self, role):
        return role in self.apps

    def authority(self, base):
        world = self

        class Authority:
            def __getattr__(self, name):
                return getattr(base, name)

            def request_quit(self, role):
                return world.request_quit(role)

            def app_running(self, role):
                return world.app_running(role)
        return Authority()

    def observations(self):
        from contextlib import ExitStack
        stack = ExitStack()
        module = route()
        for name, value in (('supervisor_owned', lambda home: self.supervisor),
                            ('services_quiet', lambda: self.quiet),
                            ('marker_clean', lambda home: self.clean),
                            ('_clock', self.clock), ('_sleep', self.sleep)):
            stack.enter_context(patch.object(module, name, value))
        if self.lock is not None:
            stack.enter_context(patch.object(module, 'installation_in_use', lambda home: self.lock))
        return stack


class EntryTests(unittest.TestCase):
    """installer_unified_entry: the fixed update frame; stdin stays open for the single Cancel byte."""

    def setUp(self):
        # The 205 switch ships Update off; this in-process patch is the test-only seam that keeps the route
        # covered for 206 (scripts/installer-update-switch.test.py guards the OFF value).
        import installer_public_chooser
        patcher = patch.object(installer_public_chooser, 'APPS_UPDATE_ENABLED', True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def run_entry(self, data, *, members=True):
        import installer_unified_entry as entry
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        os.write(write_end, data)
        os.close(write_end)
        stdin = io.TextIOWrapper(io.BufferedReader(io.FileIO(read_end, 'rb', closefd=False)))
        official = Mock(return_value=0)
        with (patch.object(sys, 'stdin', stdin), patch('installer_public_signing.require_running_issuer'),
              patch.object(actions, '_official_action', official)):
            status = entry.main(['--finder-update'], release_members={'member': 'pin'} if members else None,
                                official_signing=object())
        return status, official, read_end

    def test_update_frame_reaches_the_official_action_and_keeps_the_cancel_byte_queued(self):
        for prefix in (b'', b'progress\n'):
            with self.subTest(progress=bool(prefix)):
                status, official, fd = self.run_entry(prefix + b'zeroos-finder-update/1\n\x01')
                self.assertEqual(status, 0)
                official.assert_called_once()
                self.assertEqual(official.call_args.args[0], '--finder-update')
                self.assertEqual(official.call_args.kwargs, {'progress_enabled': bool(prefix), 'cancel_fd': fd})
                self.assertEqual(os.read(fd, 8), b'\x01')

    def test_wrong_update_frames_and_missing_members_never_reach_the_action(self):
        for data in (b'', b'progress\n', b'zeroos-finder/1\n', b'zeroos-finder-install/1\n',
                     b'zeroos-finder-update/2\n', b'zeroos-finder-update/1', b'progress\nprogress\n'):
            with self.subTest(data=data):
                status, official, _ = self.run_entry(data)
                self.assertEqual(status, 2)
                official.assert_not_called()
        status, official, _ = self.run_entry(b'zeroos-finder-update/1\n', members=False)
        self.assertEqual(status, 76)
        official.assert_not_called()


class ActionTests(unittest.TestCase):
    def test_official_update_runs_only_under_the_finder_mutex_after_the_locked_admission(self):
        import tempfile
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-apps-update-action-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name).resolve()
        support = home/'Library/Application Support/zeroOS'
        support.mkdir(parents=True, mode=0o700)
        delivery = SimpleNamespace(home=home, running_issuer=Mock())
        for result in CheckResult:
            with self.subTest(result=result):
                runner = Mock(return_value=0)
                with (patch.object(actions, '_checked_destination', return_value=(result, None)) as checked,
                      patch('installer_apps_update.run_apps_update', runner)):
                    status = actions._confirmed_update(delivery, 'volume', 'authority', cancel_fd=None)
                self.assertIsNotNone(checked.call_args.kwargs['finder_guard'])
                if result in (CheckResult.CHECK_APPS_UPDATE, CheckResult.CHECK_APPS_UPDATE_RUNNING):
                    # Part (a): "zeroOS will close during the update" leads to the quit request and the locked
                    # admission; neither Check result is a permission (the locked admission decides).
                    self.assertEqual(status, 0)
                    runner.assert_called_once()
                    self.assertEqual(runner.call_args.args, (delivery, 'volume', 'authority', delivery.running_issuer))
                    self.assertIsNone(runner.call_args.kwargs['progress'])
                else:
                    self.assertEqual(status, 76)
                    runner.assert_not_called()
        from installer_finder import single_finder_writer
        with single_finder_writer(support):
            with self.assertRaises(BlockingIOError):
                actions._confirmed_update(delivery, 'volume', 'authority')

    def test_the_update_outcome_line_is_the_closed_wire_the_native_view_reads(self):
        # B4c: one final line after the progress bytes, only for a presenter that asked for progress.
        written = []
        with patch.object(actions.os, 'write', side_effect=lambda fd, data: written.append((fd, data))):
            actions._outcome_reply(True)('still-closing')
            actions._outcome_reply(True)('foreign-recovery', '1.2.0 (build 131)')
            actions._outcome_reply(False)('in-use')
        self.assertEqual(written, [(1, b'{"protocol":1,"state":"still-closing"}\n'),
                                   (1, b'{"installer":"1.2.0 (build 131)","protocol":1,"state":"foreign-recovery"}\n')])

    def test_cancel_descriptor_becomes_official_byte_progress(self):
        from installer_update_progress import OfficialUpdateProgress
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        progress = actions._update_progress(read_end, True)
        self.assertIsInstance(progress, OfficialUpdateProgress)
        self.assertIsNone(actions._update_progress(None, True))

    def test_presenter_approval_kind_three_is_bound_to_the_pin(self):
        native = Mock(return_value=1)
        library = SimpleNamespace(zeroos_installer_approve_fresh=native)
        with (patch('installer_public_delivery.require_presenter'), patch('installer_production_issuer.MacAuthority.__init__',
                                                                         return_value=None),
              patch.object(actions.ctypes, 'CDLL', return_value=library)):
            authority = actions._presenter_authority('delivery')
            authority.progress = Mock()
            self.assertTrue(authority.approve_update('a'*64))
            native.assert_called_once_with(3, b'a'*64)
            native.reset_mock()
            for pin in ('A'*64, 'a'*63, None, 'a'*64+'\n'):
                self.assertFalse(authority.approve_update(pin))
            native.assert_not_called()


class RouteTests(unittest.TestCase):
    """run_apps_update on a real enrollment: admission again under the exclusive locks, then approval."""

    def setUp(self):
        self.base = ADMISSION['AppsUpdateAdmissionTests']()
        self.addCleanup(self.base.doCleanups)
        self.base.setUp()
        self.base.keep(self.base.setup.prior)
        self.home = self.base.home
        self.authority = self.base.authority
        self.authority.approve_update = Mock(return_value=False)
        # The witness observation is the engine suite's (it never starts Tailscale); a fixed value here.
        witness = patch.object(issuer.InstalledDriver, 'witness', return_value={'trust': '5'*64, 'vpn': '6'*64})
        witness.start()
        self.addCleanup(witness.stop)

    def target(self, build='124'):
        target = self.base.target('apps-update-route-'+build, build)
        return target, self.base.delivery(target)

    def run_route(self, target, delivery, progress=None):
        return route().run_apps_update(delivery, self.base.volume, self.authority, self.base.running(target),
                                       progress=progress)

    def test_decline_leaves_the_whole_home_unchanged_and_stages_nothing(self):
        target, delivery = self.target()
        before = self.base.base.origin._tree(self.home)
        with (patch.object(issuer, '_stage_approved_update', side_effect=AssertionError('staged before approval')),
              patch.object(issuer.InstalledDriver, 'stage_apps_runtime', side_effect=AssertionError('runtime copied')),
              patch.object(issuer.InstalledDriver, 'apps_runtime_preflight', side_effect=AssertionError('engine run'))):
            self.assertEqual(self.run_route(target, delivery), route().NOT_CHANGED)
        self.assertEqual(self.base.base.origin._tree(self.home), before)
        self.authority.approve_update.assert_called_once()
        self.authority.confirm.assert_not_called()

    def test_running_zeroos_or_an_up_to_date_install_is_never_updated(self):
        for build in ('124', '123'):
            with self.subTest(build=build):
                target, delivery = self.target(build)
                before = self.base.base.origin._tree(self.home)
                if build == '124':
                    with self.base.running_zeroos():
                        self.assertEqual(self.run_route(target, delivery), route().NOT_CHANGED)
                else:
                    self.assertEqual(self.run_route(target, delivery), route().NOT_CHANGED)
                self.assertEqual(self.base.base.origin._tree(self.home), before)
                self.authority.approve_update.assert_not_called()

    def approved_run(self, row, journal=None, report=None):
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        from installer_enrollment import EnrollmentApproval
        target, delivery = self.target()
        order = []
        self.authority.approve_update = Mock(side_effect=lambda pin: order.append(('approve', pin)) or True)

        def stage(driver, plan, enrollment, approval, *, action):
            order.append(('stage-apps', action, approval == digest_of(plan, enrollment)))
            driver.staged['runtime'].mkdir(mode=0o700, parents=True)
            driver.staged['controller'].parent.mkdir(mode=0o700)

        def digest_of(plan, enrollment):
            return maintenance.digest(maintenance.canonical(EnrollmentApproval(plan.__dict__, enrollment).__dict__))

        def run(engine, plan, grant, authority):
            order.append(('run', plan.action, authority.confirm(plan), engine.update_progress))
            if journal is not None:
                engine.history.mkdir(mode=0o700, exist_ok=True)
                engine._path(plan.transaction).write_bytes(journal)
            if isinstance(row, BaseException):
                raise row
            return row

        progress = Mock()
        progress.poll.return_value = False
        with (patch.object(issuer, '_stage_approved_update', side_effect=stage),
              patch.object(issuer.InstalledDriver, 'stage_apps_runtime',
                           side_effect=AssertionError('the engine copies the runtime after its approval')),
              patch.object(route(), 'retire_settled_partials', side_effect=lambda *a, **k: order.append(('retire',))),
              patch.object(EnrolledAppsOnlyCutover, 'run', autospec=True, side_effect=run),
              patch.object(EnrolledAppsOnlyCutover, 'report', autospec=True,
                           side_effect=report or (lambda engine, tx: maintenance.read_object(engine._path(tx)))),
              patch('installer_release_payloads.post_success', side_effect=lambda *a: order.append(('post',)))):
            status = self.run_route(target, delivery, progress)
        return status, order, progress

    def test_approved_update_stages_after_approval_and_runs_the_apps_only_engine(self):
        status, order, progress = self.approved_run({'state': 'committed'})
        self.assertEqual(status, route().DONE)
        pin = order[0][1]
        self.assertEqual([step[0] for step in order],
                         ['approve', 'retire', 'stage-apps', 'run', 'post', 'retire'])
        self.assertEqual(order[2], ('stage-apps', 'update-apps', True))
        self.assertEqual(order[3][:3], ('run', 'update-apps', pin))
        self.assertIs(order[3][3], progress)

    def test_each_outcome_has_one_exit_status(self):
        # B4a-1: a refusal with no journal changed nothing (76); with a journal its own outcome decides, and
        # RECOVERY_REQUIRED (4) remains only when that outcome cannot be read as a settled row.
        refusal = maintenance.CutoverRefusal('fixture')
        for row, journal, report, status in (
                ({'state': 'aborted'}, None, None, route().RESTORED),
                ({'state': 'rolled-back'}, None, None, route().RESTORED),
                ({'state': 'committed-recovery-required'}, None, None, route().RECOVERY_REQUIRED),
                (refusal, None, None, route().NOT_CHANGED),
                (refusal, b'{"fixture": "unreadable journal"', None, route().RECOVERY_REQUIRED),
                (refusal, b'{}', lambda engine, tx: {'state': 'aborted'}, route().RESTORED),
                (refusal, b'{}', lambda engine, tx: {'state': 'stopping'}, route().RECOVERY_REQUIRED)):
            with self.subTest(row=row, journal=journal):
                self.setUp()
                self.assertEqual(self.approved_run(row, journal, report)[0], status)

    def test_a_cancel_during_the_approval_stops_before_any_copy(self):
        target, delivery = self.target()
        self.authority.approve_update = Mock(return_value=True)
        progress = Mock()
        progress.poll.return_value = True
        before = self.base.base.origin._tree(self.home)
        with patch.object(issuer, '_stage_approved_update', side_effect=AssertionError('staged after cancel')):
            self.assertEqual(self.run_route(target, delivery, progress), route().NOT_CHANGED)
        self.assertEqual(self.base.base.origin._tree(self.home), before)


    def test_the_apps_only_route_never_calls_stage_installation(self):
        # B4c (c3): the approved route stages apps and the release shell (mapped staging) and lets the engine
        # copy the AI runtime; the full inline runtime copy (stage_installation) is never used.
        import installer_apps_runtime
        import native_installation
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        target, delivery = self.target()
        self.authority.approve_update = Mock(return_value=True)
        shells = []
        stage_shell = installer_apps_runtime.stage_release_shell

        def shell(*args, **kwargs):
            shells.append(args[3])
            return stage_shell(*args, **kwargs)
        # The fixture's signing line is not a public line; the line check is the signing suite's.
        line = self.base.line
        with (patch('installer_public_signing.require_public_line', return_value=line),
              patch('installer_signing_trust.same_line', side_effect=lambda left, right: left is line),
              patch.object(native_installation, 'stage_installation',
                           side_effect=AssertionError('stage_installation in the apps-only route')) as full,
              patch.object(installer_apps_runtime, 'stage_release_shell', side_effect=shell),
              patch.object(EnrolledAppsOnlyCutover, 'run', side_effect=AssertionError('engine run'))):
            status = self.run_route(target, delivery)
        full.assert_not_called()
        self.assertEqual(len(shells), 1)
        # The fixture package has no mapped AI runtime, so the approved staging refuses before the journal (B4a-1).
        self.assertEqual(status, route().NOT_CHANGED)

    def test_a_refusal_after_the_approval_discards_its_own_staging(self):
        # B4a-1(a)/(c): the approved attempt is refused after its stage folders and its private runtime copy
        # exist and before any journal: both are removed under the held locks, the result is 76 and the home
        # differs only by control storage and the kept target manifest.
        import installer_apps_runtime
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        target, delivery = self.target()
        self.authority.approve_update = Mock(return_value=True)
        before = self.base.base.origin._tree(self.home)
        support = self.home/'Library/Application Support/zeroOS'
        made = []

        def stage(driver, plan, enrollment, approval, *, action):
            stages = []
            for folder in (driver.staged['runtime'].parent, driver.staged['controller'].parent):
                folder.mkdir(mode=0o700)
                stages.append((folder, self.base.volume.identity_at(folder)))
            (driver.staged['runtime']/'scripts').mkdir(mode=0o700, parents=True)
            (driver.staged['runtime']/'scripts'/'member').write_bytes(b'staged')
            (driver.staged['runtime']/'scripts').chmod(0o555)
            made.extend(folder for folder, _ in stages)
            return tuple(stages)

        def run(engine, plan, grant, authority):
            mlx = support/'runtimes'/'mlx'
            mlx.mkdir(mode=0o700, parents=True, exist_ok=True)
            (mlx.parent).chmod(0o700)
            partial = mlx/('.partial-'+plan.transaction)
            partial.mkdir(mode=0o700)
            (partial/'copied').write_bytes(b'runtime')
            partial.chmod(0o555)
            made.append(partial)
            raise maintenance.CutoverRefusal('fixture refusal before the journal')

        with (patch.object(issuer, '_stage_approved_update', side_effect=stage),
              patch.object(EnrolledAppsOnlyCutover, 'run', autospec=True, side_effect=run)):
            self.assertEqual(self.run_route(target, delivery), route().NOT_CHANGED)
        self.assertEqual(len(made), 3)
        for path in made:
            self.assertFalse(os.path.lexists(path), path)
        after = self.base.base.origin._tree(self.home)
        changed = {name for name in set(before) | set(after) if before.get(name) != after.get(name)}
        allowed = ('Library/Application Support/zeroOS/installer-cutover', 'Library/Application Support/zeroOS/runtimes')
        # The two parent folders only change their modification time (a member was made and removed).
        parents = {Path('Library/Application Support/zeroOS'), self.base.setup.applications.relative_to(self.home)}
        self.assertEqual({name for name in changed if not str(name).startswith(allowed) and name not in parents},
                         set(), changed)
        for parent in parents:
            self.assertEqual(before[parent][:2], after[parent][:2])



class QuitTests(unittest.TestCase):
    """B4c part (a), gate 2026-12-07 §5 steps 4-6: the standard quit request, the capped wait, the texts."""

    def close(self, world, home=Path('/nonexistent-home')):
        with world.observations():
            first = route().close_zeroos(home, world.authority(SimpleNamespace()))
            if first is not None:
                return first, None
            return first, route().close_other_apps(home, world.authority(SimpleNamespace()),
                                                   quit_sent=bool(world.requests))

    def test_cap_texts_are_the_gates(self):
        module = route()
        self.assertEqual(module.QUIT_CAP, 180)
        self.assertEqual(module.STILL_CLOSING, 'zeroOS is still closing or did not close. When it has closed, click '
                                               'Update again. Nothing was changed.')
        self.assertEqual(module.NOT_CLEAN, 'zeroOS did not shut down cleanly. Open zeroOS to finish its recovery, '
                                           'then click Update again. Nothing was changed.')
        self.assertEqual(module.QUIT_ZER0, 'Quit ZER0, then click Update again. Nothing was changed.')
        self.assertEqual(module.QUIT_ZEROOS, 'Quit zeroOS, then click Update again. Nothing was changed.')
        # a5 RED (the browser Shutdown needs the native session): the lead's fallback, verbatim.
        self.assertEqual(module.RESTART, 'Restart this computer. Then open zeroOS, click Start, wait until it is ready, '
                                         'quit it, and click Update again. Nothing was changed.')
        self.assertEqual({module.TEXTS[state] for state in module.TEXTS},
                         {module.IN_USE, module.STILL_CLOSING, module.NOT_CLEAN, module.QUIT_ZER0,
                          module.QUIT_ZEROOS, module.RESTART})

    def test_a1_a_session_that_accepts_the_quit_reaches_clean_off_with_one_request(self):
        world = QuitWorld(self, lock=True, close_at=12)
        self.assertEqual(self.close(world), (None, None))
        self.assertEqual(world.requests, [1])
        self.assertEqual(world.now, 12)

    def test_a2_a_quit_refused_by_the_app_ends_with_the_cap_text_and_no_second_request(self):
        # Cancel in "Quit zeroOS?" or in the Chat alert, an unverifiable Chat status, an unconfirmed Chat
        # cancellation or stop: the app stays open with its session. Never a forced quit.
        world = QuitWorld(self, lock=True, closes=False)
        self.assertEqual(self.close(world), (route().STILL_CLOSING, None))
        self.assertEqual(world.requests, [1])
        self.assertEqual(world.now, 180)
        self.assertTrue(world.lock)

    def test_a4_the_wait_is_capped_at_180_seconds_from_the_request(self):
        for close_at, expected in ((179, None), (180, None), (181, route().STILL_CLOSING), (70+180, route().STILL_CLOSING)):
            with self.subTest(close_at=close_at):
                world = QuitWorld(self, lock=True, close_at=close_at)
                self.assertEqual(self.close(world)[0], expected)
                self.assertEqual(world.requests, [1])
                self.assertLessEqual(world.now, 181)

    def test_a5_an_orphaned_launcher_gets_no_quit_and_the_restart_text_at_once(self):
        world = QuitWorld(self, lock=True, apps=())
        world.apps = set()
        self.assertEqual(self.close(world), (route().RESTART, None))
        self.assertEqual((world.requests, world.now), ([], 0))
        # The app quits after the request but its launcher keeps the lock: an orphan, no second request.
        world = QuitWorld(self, lock=True, session_ends_with_app=False, close_at=3)
        self.assertEqual(self.close(world), (route().RESTART, None))
        self.assertEqual(world.requests, [1])

    def test_a7_a_lock_held_without_our_supervisor_gets_no_quit_request(self):
        # Setup, Recovery or the portable export hold the locks with the Supervisor ports closed.
        world = QuitWorld(self, lock=True, supervisor=False, apps=(1, 2))
        self.assertEqual(self.close(world), (route().IN_USE, None))
        self.assertEqual(world.requests, [])

    def test_a8_a_marker_that_is_not_clean_after_the_quit_stops_before_any_approval(self):
        world = QuitWorld(self, lock=True, clean=False)
        self.assertEqual(self.close(world), (route().NOT_CLEAN, None))
        # The launcher had already exited: the idle app quits under the held locks, then the marker decides.
        world = QuitWorld(self, lock=False, clean=False, apps=(1,))
        self.assertEqual(self.close(world), (None, route().NOT_CLEAN))
        self.assertEqual(world.requests, [1])

    def test_a9_quit_requests_and_approvals_per_path_of_the_prompt_table(self):
        # §5 prompt table, the installer's side: requests sent and whether Touch ID is reached. The app's own
        # alerts ("Quit zeroOS?", the Chat alert, "Quit ZER0?") are the apps' (S10 counts them on the VM).
        rows = (
            ('normal', dict(lock=True), [1], True),
            ('alert-cancel-or-chat-unknown', dict(lock=True, closes=False), [1], False),
            ('launcher-exited-unclean', dict(lock=False, apps=(1,), clean=False), [1], False),
            ('app-open-but-off-and-zer0-idle', dict(lock=False, apps=(1, 2)), [1, 2], True),
            ('zer0-keep-open', dict(lock=False, apps=(2,), closes={2: False}), [2], False),
            ('orphaned-launcher', dict(lock=True, apps=()), [], False),
        )
        for name, options, requests, approved in rows:
            with self.subTest(path=name):
                world = QuitWorld(self, **options)
                if options.get('apps') == ():
                    world.apps = set()
                first, second = self.close(world)
                self.assertEqual(world.requests, requests)
                self.assertEqual(first is None and second is None, approved)

    def test_a10_idle_apps_get_one_quit_each_and_zer0_left_open_is_named(self):
        world = QuitWorld(self, lock=False, apps=(1, 2), close_at=2)
        self.assertEqual(self.close(world), (None, None))
        self.assertEqual(world.requests, [1, 2])
        world = QuitWorld(self, lock=False, apps=(1, 2), closes={2: False})
        self.assertEqual(self.close(world), (None, route().QUIT_ZER0))
        self.assertEqual(world.requests, [1, 2])
        world = QuitWorld(self, lock=False, apps=(1,), closes={1: False})
        self.assertEqual(self.close(world), (None, route().QUIT_ZEROOS))

    def test_a11_a_foreign_listener_is_never_our_supervisor(self):
        import doctor_ready
        home = Path('/private/tmp/zeroos-a11-home')
        node = home/'Library/Application Support/zeroOS/releases/fixture-a/runtime/node/bin/node'
        for listener, owned in (
                ({'pid': 7, 'uid': os.getuid(), 'started': [1, 2], 'executable': str(node)}, True),
                ({'pid': 7, 'uid': os.getuid() + 1, 'started': [1, 2], 'executable': str(node)}, False),
                ({'pid': 7, 'uid': os.getuid(), 'started': [1, 2], 'executable': '/usr/bin/python3'}, False),
                ({'pid': 7, 'uid': os.getuid(), 'started': [1, 2],
                  'executable': str(home/'Library/Application Support/zeroOS/releases/x/runtime/node/bin/other')}, False),
                ({'pid': 7, 'uid': os.getuid(), 'started': [1, 2],
                  'executable': '/private/tmp/other/Library/Application Support/zeroOS/releases/x/runtime/node/bin/node'},
                 False),
                (doctor_ready.ObservationError('LISTENER_ABSENT'), False),
                (doctor_ready.ObservationError('LISTENER_AMBIGUOUS'), False)):
            with self.subTest(listener=listener):
                effect = {'side_effect': listener} if isinstance(listener, Exception) else {'return_value': listener}
                with patch.object(doctor_ready, 'observe_listener', **effect) as observed:
                    self.assertIs(route().supervisor_owned(home), owned)
                observed.assert_called_once_with(8787)
        # A foreign listener plus a held installation lock (an export): no quit request.
        world = QuitWorld(self, lock=True, supervisor=False)
        self.assertEqual(self.close(world)[0], route().IN_USE)
        self.assertEqual(world.requests, [])

    def test_a3_the_quit_and_wait_code_and_the_native_exports_never_force_or_signal(self):
        # F7: static scan of the quit/wait code and the new native exports only. Allowed elsewhere and not
        # scanned: the installer's retirement of its own restricted child (installer_launcher_handoff
        # retire_child, issuer _retire_restricted) and the launcher's own group cleanup.
        import inspect
        import re
        module = route()
        python = ''.join(inspect.getsource(getattr(module, name)) for name in (
            'close_zeroos', 'close_other_apps', 'supervisor_owned', 'services_quiet', 'marker_clean',
            '_app_running', '_request_quit'))
        python += inspect.getsource(__import__('installer_apps_update_admission').installation_in_use)
        source = inspect.getsource(actions._presenter_authority)
        python += source[source.index('def request_quit'):source.index('def approve_update')]
        native = (Path(__file__).resolve().parents[1]/'native/zeroos/InstallerEntry.m').read_text()
        begin, end = native.index('// 205 S3 B4c (a) quit request: begin'), native.index('// 205 S3 B4c (a) quit request: end')
        native = native[begin:end]
        self.assertIn('terminate]', native)
        for code in (python, native):
            for token in ('forceTerminate', 'kill(', 'killpg', 'os.kill', 'SIGKILL', 'SIGTERM', 'pkill', 'signal('):
                self.assertNotIn(token, code)
        self.assertIsNone(re.search(r'\bkill\b', native))

    def test_presenter_quit_calls_reach_only_the_two_compiled_roles(self):
        request, running = Mock(return_value=1), Mock(return_value=1)
        library = SimpleNamespace(zeroos_installer_request_quit=request, zeroos_installer_app_running=running)
        with (patch('installer_public_delivery.require_presenter'),
              patch('installer_production_issuer.MacAuthority.__init__', return_value=None),
              patch.object(actions.ctypes, 'CDLL', return_value=library)):
            authority = actions._presenter_authority('delivery')
            for role in (1, 2):
                self.assertIs(authority.request_quit(role), True)
                self.assertIs(authority.app_running(role), True)
            for role in (0, 3, -1, '1', True, None):
                self.assertIs(authority.request_quit(role), False)
                self.assertIs(authority.app_running(role), False)
        self.assertEqual(request.call_args_list, [unittest.mock.call(1), unittest.mock.call(2)])
        self.assertEqual(running.call_args_list, [unittest.mock.call(1), unittest.mock.call(2)])
        running.return_value = 0
        with (patch('installer_public_delivery.require_presenter'),
              patch('installer_production_issuer.MacAuthority.__init__', return_value=None),
              patch.object(actions.ctypes, 'CDLL', return_value=library)):
            self.assertIs(actions._presenter_authority('delivery').app_running(1), False)


class QuitRouteTests(unittest.TestCase):
    """Part (a) on the real enrollment, admission and locks: Update click -> quit -> wait -> locks -> Touch ID."""

    setUp = RouteTests.setUp
    target = RouteTests.target

    def update(self, delivery, world, *, check=CheckResult.CHECK_APPS_UPDATE_RUNNING, relaunch=False):
        import installer_apps_update_admission as admission
        # The running issuer's identity is the floor suite's fixture (the delivery's live custody is its own).
        running = self.base.running(delivery.checked_manifest(delivery.package))
        double = patch.object(issuer._AuthenticatedEnrolledDelivery, 'running_issuer', lambda delivery_: running())
        double.start()
        self.addCleanup(double.stop)
        reports = []
        order = world.order
        admit = admission._admit
        self.authority.approve_update = Mock(side_effect=lambda pin: order.append(('approve',)) or False)

        def locked(*args, **kwargs):
            order.append(('locks',))
            if relaunch:  # a6: zeroOS was started again between the wait and the locks.
                with self.base.running_zeroos():
                    return admit(*args, **kwargs)
            return admit(*args, **kwargs)

        with (world.observations(),
              patch.object(actions, '_checked_destination',
                           side_effect=lambda *a, **k: order.append(('check',)) or (check, None)),
              patch.object(admission, '_admit', side_effect=locked)):
            status = actions._confirmed_update(delivery, self.base.volume, world.authority(self.authority),
                                               report=lambda *row: reports.append(row))
        return status, reports

    def running(self):
        from contextlib import ExitStack
        stack = ExitStack()
        stack.enter_context(self.base.running_zeroos())
        self.addCleanup(stack.close)
        return stack

    def test_a1_order_update_click_then_quit_then_wait_then_locks_then_touch_id(self):
        target, delivery = self.target()
        world = QuitWorld(self, running=self.running(), close_at=5)
        status, reports = self.update(delivery, world)
        self.assertEqual(world.order, [('check',), ('quit', 1), ('locks',), ('approve',)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, []))  # declined at Touch ID

    def test_a2_a_refused_quit_never_reaches_the_locks_or_touch_id(self):
        target, delivery = self.target()
        before = self.base.base.origin._tree(self.home)
        world = QuitWorld(self, running=self.running(), closes=False)
        status, reports = self.update(delivery, world)
        self.assertEqual(world.order, [('check',), ('quit', 1)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('still-closing', None)]))
        self.assertEqual(self.base.base.origin._tree(self.home), before)

    def test_a6_zeroos_started_again_between_the_wait_and_the_locks_is_in_use(self):
        target, delivery = self.target()
        world = QuitWorld(self, running=self.running())
        status, reports = self.update(delivery, world, relaunch=True)
        self.assertEqual(world.order, [('check',), ('quit', 1), ('locks',)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('in-use', None)]))

    def test_a8_a_session_that_did_not_end_clean_never_reaches_touch_id(self):
        target, delivery = self.target()
        world = QuitWorld(self, running=self.running(), clean=False)
        status, reports = self.update(delivery, world)
        self.assertEqual(world.order, [('check',), ('quit', 1)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('not-clean', None)]))

    def test_a10_idle_apps_are_asked_under_the_held_locks_before_touch_id(self):
        target, delivery = self.target()
        world = QuitWorld(self, apps=(1, 2), close_at=1)
        status, reports = self.update(delivery, world, check=CheckResult.CHECK_APPS_UPDATE)
        self.assertEqual(world.order, [('check',), ('locks',), ('quit', 1), ('quit', 2), ('approve',)])
        world = QuitWorld(self, apps=(2,), closes={2: False})
        status, reports = self.update(delivery, world, check=CheckResult.CHECK_APPS_UPDATE)
        self.assertEqual(world.order, [('check',), ('locks',), ('quit', 2)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('quit-zer0', None)]))

    def test_r3_the_zeroos_app_leaving_one_tick_after_its_launcher_gets_no_second_quit(self):
        # B4c review R3: close_zeroos returns once the launcher released its lock; the app exits a moment later.
        # The asked app is waited for (capped) under the locks, never asked again: one quit request per click.
        target, delivery = self.target()
        world = QuitWorld(self, running=self.running(), close_at=2, app_exit_lag=1)
        status, reports = self.update(delivery, world)
        self.assertEqual(world.requests, [1])
        self.assertEqual(world.order, [('check',), ('quit', 1), ('locks',), ('approve',)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, []))
        # An asked app that never leaves is named after the cap, still without a second request.
        world = QuitWorld(self, running=self.running(), close_at=2, app_exit_lag=10**6)
        status, reports = self.update(delivery, world)
        self.assertEqual(world.requests, [1])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('quit-zeroos', None)]))

    def test_a7_setup_recovery_or_export_holding_the_locks_gets_no_quit_to_any_app(self):
        target, delivery = self.target()
        world = QuitWorld(self, running=self.running(), supervisor=False, apps=(1, 2))
        status, reports = self.update(delivery, world)
        self.assertEqual(world.order, [('check',)])
        self.assertEqual((status, reports), (route().NOT_CHANGED, [('in-use', None)]))


class NativeQuitExportTests(unittest.TestCase):
    """F8: the two native exports, compiled from InstallerEntry.m in the official configuration only."""

    @classmethod
    def setUpClass(cls):
        cls.trust = runpy.run_path(str(Path(__file__).with_name('installer-public-native-trust.test.py')))

    def setUp(self):
        self.native = self.trust['NativeOwnTeamExportTests']('test_pinned_official_export_preprocesses_and_typechecks')
        self.native.setUp()
        self.addCleanup(self.native.doCleanups)
        self.emit = runpy.run_path(str(Path(__file__).with_name('installer-entry-build.py')))['_payload_header']
        self.root = Path(__file__).resolve().parents[1]

    def test_official_build_exports_both_and_legacy_builds_none(self):
        signing = self.trust['signing']()
        header = self.emit(self.root, qualification=False, unified_official=True, official_signing=signing)
        official = self.native.clang(header, official=True)
        for name in ('zeroos_installer_request_quit', 'zeroos_installer_app_running'):
            self.assertIn(name, official)
        self.assertIn('terminate]', official)
        self.assertNotIn('forceTerminate', official)
        import native_installation
        for identifier in native_installation.IDENTIFIERS:
            self.assertIn('"'+identifier+'"', official)
        for app in native_installation.APPS:
            self.assertIn('"/Applications/'+app+'"', official)
        self.native.clang(header, official=True, phase='-fsyntax-only')
        for fresh, qualification in ((False, False), (True, False), (False, True)):
            legacy = self.emit(self.root, qualification=qualification, fresh=fresh)
            compiled = self.native.clang(legacy, fresh=fresh)
            self.assertNotIn('zeroos_installer_request_quit', compiled)
            self.assertNotIn('zeroos_installer_app_running', compiled)

    def test_only_the_two_compiled_roles_are_ever_asked(self):
        # Invalid roles only: a test never sends a quit request to an app running on this Mac.
        import subprocess
        signing = self.trust['signing']()
        header = self.emit(self.root, qualification=False, unified_official=True, official_signing=signing)
        (self.native.scratch/'installer-entry-pins.h').write_text(header)
        source = self.native.scratch/'quit.m'
        entry = self.root/'native/zeroos/InstallerEntry.m'
        source.write_text('#define main installer_main\n#include "%s"\n#undef main\n'
                          'const unsigned char zeroos_installer_stdlib[] = {0};\n'
                          'int main(void) {\n'
                          '    int roles[] = {0, 3, -1, 256, 0x10001};\n'
                          '    for (unsigned i = 0; i < sizeof roles / sizeof *roles; i++)\n'
                          '        if (zeroos_installer_request_quit(roles[i]) || zeroos_installer_app_running(roles[i])) return 1;\n'
                          '    return 0;\n}\n' % entry)
        binary = self.native.scratch/'quit'
        built = subprocess.run(['/usr/bin/xcrun', 'clang', '-fobjc-arc', '-fblocks', '-DINSTALLER_UNIFIED_OFFICIAL=1',
                                '-I', str(self.native.scratch), str(source), '-o', str(binary),
                                '-framework', 'AppKit', '-framework', 'LocalAuthentication', '-framework', 'Security'],
                               capture_output=True, text=True, timeout=60)
        self.assertEqual(built.returncode, 0, built.stderr)
        ran = subprocess.run([str(binary)], capture_output=True, timeout=30)
        self.assertEqual(ran.returncode, 0, ran.stderr)


class RecoveryOnEntryTests(unittest.TestCase):
    """B4c (b), gate 2026-12-07 §5 step 1: the incoming installer's Finder Update recovers its own interrupted
    apps-only attempt on entry, before Check and before any approval; any other installer refuses."""

    setUp = RouteTests.setUp
    target = RouteTests.target

    def attempt(self, target, delivery, events, *, pins=None, pending=True):
        """An authenticated interrupted apps-only attempt of this delivery (or of other pins)."""
        import uuid
        import installer_apps_update_admission as admission
        from installer_cutover import SignedUpdateRequest
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover, layout
        floor = self.base.base
        observed = admission.apps_update_admission(delivery, floor.volume, self.authority, self.base.running(target))
        prior = issuer._kept_start(self.home, observed.previous[0])
        incoming = delivery.package if pins is None else (delivery.package[0], *pins)
        request = SignedUpdateRequest('update', str(uuid.uuid4())+'.json', incoming, (None, *observed.previous),
                                      schema=3)
        selection = {'data': observed.data, 'config': observed.config, 'zvid': [False, None]}
        driver = route()._driver_type()(delivery, request, self.home, delivery.applications,
                                        delivery.checked_manifest(delivery.package), prior, selection, self.authority,
                                        floor.key, expected_signing=delivery.signing)
        layout(driver.root, create=True)
        with floor.held(driver):
            driver.use_enrolled_records(floor.key, floor.volume, floor.reference)
            engine = EnrolledAppsOnlyCutover(driver, floor.key, floor.volume, floor.reference)
            floor.apps_scope(engine)
            row, _, _ = floor.apps_journal(engine, events, 'interrupted')
            if pending:
                maintenance.place_record(engine.pending, engine._marker(row))
        return engine

    def entry(self, delivery, *, check=None):
        calls = []
        checked = check or (lambda *args, **kwargs: calls.append('check') or (actions.CheckResult.UP_TO_DATE, None))
        with (patch.object(actions, '_checked_destination', side_effect=checked),
              patch('installer_apps_update.run_apps_update', side_effect=AssertionError('update ran'))):
            status = actions._confirmed_update(delivery, self.base.volume, self.authority)
        return status, calls

    def test_a_pending_attempt_of_this_installer_is_recovered_before_check_and_approval(self):
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'])
        self.assertEqual(route().interrupted_update(self.home), 'pending')
        status, calls = self.entry(delivery)
        self.assertEqual(status, route().RESTORED)
        self.assertEqual(calls, [])
        self.authority.approve_update.assert_not_called()
        self.assertFalse(engine.pending.exists())
        self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], 'aborted')
        # Idempotent: the next entry finds nothing to recover and goes on to Check.
        self.assertIsNone(route().interrupted_update(self.home))
        self.assertIsNone(route().recover_interrupted_update(delivery, self.base.volume, self.authority))
        self.assertEqual(self.entry(delivery)[1], ['check'])

    def test_an_open_journal_without_pending_is_recovered_and_the_update_goes_on(self):
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pending=False)
        self.assertEqual(route().interrupted_update(self.home), 'journal')
        status, calls = self.entry(delivery)
        self.assertEqual((status, calls), (route().NOT_CHANGED, ['check']))
        self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], 'aborted')
        self.authority.approve_update.assert_not_called()

    def test_another_installers_attempt_is_refused_naming_its_version_and_nothing_changes(self):
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pins=('e'*64, delivery.package[2]))
        before = self.base.base.origin._tree(self.home)
        result = route().recover_interrupted_update(delivery, self.base.volume, self.authority)
        # No kept target manifest under those pins: the version alone (no build number can be proven).
        self.assertEqual(result, (route().FOREIGN_RECOVERY, '1.2.0'))
        self.assertIn('zeroOS 1.2.0 installer', route().foreign_recovery_message(result[1]))
        self.assertEqual(self.entry(delivery), (route().FOREIGN_RECOVERY, []))
        self.assertEqual(self.base.base.origin._tree(self.home), before)
        self.assertTrue(engine.pending.exists())

    def test_the_foreign_refusal_names_the_version_and_the_build_from_the_pinned_kept_manifest(self):
        # Lead decision (B4c-2): "<version> (build <N>)"; the build comes from the attempt's own kept target
        # manifest, read by the digest the signed scope pins (packages[0][0]); no new display field.
        target, delivery = self.target()
        other = self.base.target('apps-update-other-installer', '131')
        pin = self.base.keep(other)
        engine = self.attempt(target, delivery, ['approved'], pins=(pin, delivery.package[2]))
        before = self.base.base.origin._tree(self.home)
        reports = []
        result = route().recover_interrupted_update(delivery, self.base.volume, self.authority)
        self.assertEqual(result, (route().FOREIGN_RECOVERY, '1.2.0 (build 131)'))
        self.assertEqual(route().foreign_recovery_message(result[1]),
                         'Open the zeroOS 1.2.0 (build 131) installer to finish the interrupted update. If you no '
                         'longer have it, download zeroOS 1.2.0 (build 131) again from the place you got it.')
        with (patch.object(actions, '_checked_destination', side_effect=AssertionError('checked')),
              patch('installer_apps_update.run_apps_update', side_effect=AssertionError('update ran'))):
            status = actions._confirmed_update(delivery, self.base.volume, self.authority,
                                               report=lambda *row: reports.append(row))
        self.assertEqual((status, reports), (route().FOREIGN_RECOVERY, [('foreign-recovery', '1.2.0 (build 131)')]))
        self.assertEqual(self.base.base.origin._tree(self.home), before)
        self.assertTrue(engine.pending.exists())

    def test_locks_in_use_say_zeroos_is_in_use_and_nothing_changes(self):
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'])
        before = self.base.base.origin._tree(self.home)
        with self.base.running_zeroos():
            self.assertEqual(route().recover_interrupted_update(delivery, self.base.volume, self.authority),
                             (route().NOT_CHANGED, route().IN_USE))
        self.assertEqual(self.base.base.origin._tree(self.home), before)
        self.assertTrue(engine.pending.exists())

    def test_a_pending_record_without_an_apps_only_scope_is_left_to_its_own_owner(self):
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'])
        (engine.history/(engine.driver.tx+'.scope')).unlink()
        before = self.base.base.origin._tree(self.home)
        self.assertEqual(route().recover_interrupted_update(delivery, self.base.volume, self.authority),
                         (route().RECOVERY_REQUIRED, 'pending'))
        self.assertEqual(self.base.base.origin._tree(self.home), before)

    def test_check_reports_an_interrupted_update_without_locks_or_writes(self):
        from installer_public_chooser import CheckResult
        target, delivery = self.target()
        self.attempt(target, delivery, ['approved'])
        delivery._held = SimpleNamespace(check_current=lambda: None)  # The presenter's held delivery (its own suite).
        before = self.base.base.origin._tree(self.home)
        with (self.base.running_zeroos(),
              patch('installer_production_issuer.lock_descriptions', side_effect=AssertionError('lock taken')),
              patch('installer_apps_update.recover_interrupted_update', side_effect=AssertionError('recovered'))):
            result = actions._checked_destination(delivery, self.base.volume, self.authority)
        self.assertEqual(result, (CheckResult.UPDATE_INTERRUPTED, None))
        self.assertEqual(self.base.base.origin._tree(self.home), before)

    def test_b1_a_crash_at_each_frontier_is_finished_by_the_finder_update_entry_as_the_state_table_says(self):
        # B4c (b1), gate 2026-12-07 §6: an authenticated apps-only attempt interrupted at each of the 19
        # frontiers (plus doors-opening with its stamp and aborted with pending.json) is finished by the
        # Finder Update entry before Check and approval: the old pair (aborted / rolled-back, RESTORED) or the
        # committed new pair (DONE), pending.json cleared, nothing started; a second entry recovers nothing.
        # The engine's own recovery decides; doubles stand only at the process boundary (retire,
        # assert_quiet), the app selector and the app publication record it checks at recovery (the app
        # moves; the synthetic journal has none), the pair checks (mapped and real in installer-apps-runtime
        # c1) and the stamp's presence.
        from installer_enrolled_cutover import EnrolledAppsOnlyCutover
        forward, reverse = maintenance.APPS_ONLY_FORWARD, maintenance.APPS_ONLY_REVERSE
        swapped = list(forward[:forward.index('apps-swapped')+1])
        cases = [(list(forward[:i+1]), False) for i in range(len(forward))]
        cases += [(swapped+list(reverse[:i+1]), False) for i in range(len(reverse))]
        cases += [(list(forward[:forward.index('doors-opening')+1]), True), (['approved', 'aborted'], False)]
        self.assertEqual(len(cases), 21)
        for events, stamped in cases:
            frontier = events[-1]
            with self.subTest(frontier=frontier, stamped=stamped):
                self.setUp()
                target, delivery = self.target()
                engine = self.attempt(target, delivery, events)
                plan = maintenance.Plan(**maintenance.read_object(engine._path(engine.driver.tx))['plan'])
                moved = frontier in forward and forward.index(frontier) >= forward.index('apps-swapped')
                selected = {'value': plan.target if moved or frontier == 'rollback-started' else plan.previous}
                if frontier == 'apps-swapping':
                    selected['value'] = plan.target  # The move was under way: recovery reverses it.
                forward_commit = stamped or frontier in ('doors-open', 'committed')
                calls = []

                def select(engine_, expected, new):
                    self.assertEqual(selected['value'], expected)
                    selected['value'] = new
                    calls.append(('select', new == plan.previous))

                with (patch.object(EnrolledAppsOnlyCutover, '_active_release', lambda engine_: selected['value']),
                      patch.object(EnrolledAppsOnlyCutover, '_select', select),
                      patch.object(EnrolledAppsOnlyCutover, '_has_stamp',
                                   lambda engine_, record, plan_: forward_commit),
                      patch.object(EnrolledAppsOnlyCutover, '_commit_publication',
                                   lambda engine_: calls.append(('commit',))),
                      patch.object(EnrolledAppsOnlyCutover, '_verify_previous_pair',
                                   lambda engine_, plan_: calls.append(('previous-pair',))),
                      patch.object(EnrolledAppsOnlyCutover, '_release_scope',
                                   lambda engine_: engine_._read(engine_.driver.tx)[0]['scope']['releases']),
                      patch('installer_enrolled_cutover._current_enrolled_publication', lambda driver, row: None),
                      patch.object(issuer.InstalledDriver, 'retire', lambda driver: calls.append(('retire',))),
                      patch.object(issuer.InstalledDriver, 'assert_quiet', lambda driver: True),
                      patch.object(issuer.InstalledDriver, 'verify_previous',
                                   lambda driver, plan_: calls.append(('verify-previous',)))):
                    status, checks = self.entry(delivery)
                if forward_commit:
                    expected, state, pair = route().DONE, 'committed', plan.target
                elif frontier in forward and forward.index(frontier) < forward.index('apps-swapping'):
                    expected, state, pair = route().RESTORED, 'aborted', plan.previous
                elif frontier == 'aborted':
                    expected, state, pair = route().RESTORED, 'aborted', plan.previous
                else:
                    expected, state, pair = route().RESTORED, 'rolled-back', plan.previous
                self.assertEqual(status, expected)
                self.assertEqual(checks, [])  # A pending.json outcome ends the entry: no Check, no approval.
                self.authority.approve_update.assert_not_called()
                self.assertFalse(engine.pending.exists())
                self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], state)
                self.assertEqual(selected['value'], pair)
                if frontier == 'rollback-started' or frontier == 'apps-swapping' or (moved and not forward_commit):
                    self.assertIn(('select', True), calls)
                if state == 'rolled-back':
                    self.assertIn(('previous-pair',), calls)
                # Idempotent: the next entry finds nothing to recover and goes on to Check.
                self.assertIsNone(route().interrupted_update(self.home))
                self.assertEqual(self.entry(delivery)[1], ['check'])

    def test_check_reports_an_open_journal_without_pending_as_an_interrupted_update(self):
        # F1: the Check trigger is the entry's (pending.json or any open update-apps journal), read lock-free.
        target, delivery = self.target()
        self.attempt(target, delivery, ['approved', 'space-checked'], pending=False)
        delivery._held = SimpleNamespace(check_current=lambda: None)
        before = self.base.base.origin._tree(self.home)
        with patch('installer_production_issuer.lock_descriptions', side_effect=AssertionError('lock taken')):
            result = actions._checked_destination(delivery, self.base.volume, self.authority)
        self.assertEqual(result, (CheckResult.UPDATE_INTERRUPTED, None))
        self.assertEqual(self.base.base.origin._tree(self.home), before)

    def test_an_open_journal_with_zeroos_running_is_recovered_after_the_quit_and_the_locks(self):
        # F1 (§6 row approved): with zeroOS running the recovery cannot take the locks on entry; it runs after
        # the quit request and the capped wait, before the Update's own admission and approval.
        from contextlib import ExitStack
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pending=False)
        order = []
        running = ExitStack()
        running.enter_context(self.base.running_zeroos())
        self.addCleanup(running.close)
        world = QuitWorld(self, running=running, order=order)
        authority = world.authority(self.authority)
        recover = route().recover_interrupted_update

        def recovering(*args, **kwargs):
            result = recover(*args, **kwargs)
            order.append(('recover', result))
            return result

        with (world.observations(),
              patch('installer_apps_update.recover_interrupted_update', side_effect=recovering),
              patch.object(actions, '_checked_destination', side_effect=lambda *a, **k: order.append(('check',))
                           or (CheckResult.CHECK_APPS_UPDATE, None)),
              patch('installer_apps_update.run_apps_update',
                    side_effect=lambda *a, **k: order.append(('update',)) or route().NOT_CHANGED)):
            status = actions._confirmed_update(delivery, self.base.volume, authority)
        self.assertEqual(status, route().NOT_CHANGED)
        # R2: the deferred recovery is followed by the ordinary Check (platform floor, Fresh fence, held check).
        self.assertEqual(order, [('recover', (route().NOT_CHANGED, route().IN_USE)), ('quit', 1),
                                 ('recover', (route().RESTORED, 'journal')), ('check',), ('update',)])
        self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], 'aborted')

    def deferred_entry(self, delivery, check=CheckResult.CHECK_APPS_UPDATE):
        from contextlib import ExitStack
        order = []
        running = ExitStack()
        running.enter_context(self.base.running_zeroos())
        self.addCleanup(running.close)
        world = QuitWorld(self, running=running, order=order)
        reports = []
        with (world.observations(),
              patch.object(actions, '_checked_destination', side_effect=lambda *a, **k: order.append(('check',))
                           or (check, None)),
              patch('installer_apps_update.run_apps_update',
                    side_effect=lambda *a, **k: order.append(('update',)) or route().NOT_CHANGED)):
            status = actions._confirmed_update(delivery, self.base.volume, world.authority(self.authority),
                                               report=lambda *row: reports.append(row))
        return status, order, reports

    def test_r1_another_installers_open_journal_with_zeroos_running_is_refused_before_any_quit(self):
        # B4c review R1 (gate §5 (iii)): the read-only pin check runs lock-free BEFORE the quit request, so a
        # different installer refuses with status 5 and the Owner's running zeroOS is never asked to quit.
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pins=('e'*64, delivery.package[2]), pending=False)
        before = self.base.base.origin._tree(self.home)
        status, order, reports = self.deferred_entry(delivery)
        self.assertEqual(status, route().FOREIGN_RECOVERY)
        self.assertEqual(order, [])
        self.assertEqual([state for state, _ in reports], ['foreign-recovery'])
        self.assertEqual(self.base.base.origin._tree(self.home), before)
        self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], 'approved')
        self.authority.approve_update.assert_not_called()

    def test_r1_an_unusable_open_journal_with_zeroos_running_is_refused_before_any_quit(self):
        # Two open journals: the recovery could not use them; the refusal comes before the quit as well.
        import shutil
        import uuid
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pending=False)
        journal = engine._path(engine.driver.tx)
        shutil.copy2(journal, journal.with_name(uuid.uuid4().hex+'.json'))
        self.assertEqual(route().interrupted_update(self.home), 'journal')
        before = self.base.base.origin._tree(self.home)
        status, order, reports = self.deferred_entry(delivery)
        self.assertEqual((status, order), (route().RECOVERY_REQUIRED, []))
        self.assertEqual(self.base.base.origin._tree(self.home), before)

    def test_r2_a_deferred_recovery_never_skips_check(self):
        # B4c review R2: after the deferred recovery the Check result must again be an Update offer.
        target, delivery = self.target()
        engine = self.attempt(target, delivery, ['approved'], pending=False)
        status, order, reports = self.deferred_entry(delivery, check=CheckResult.UP_TO_DATE)
        self.assertEqual(status, route().NOT_CHANGED)
        self.assertEqual(order, [('quit', 1), ('check',)])
        self.assertEqual(maintenance.read_object(engine._path(engine.driver.tx))['events'][-1], 'aborted')

    def test_settled_journals_trigger_nothing(self):
        target, delivery = self.target()
        self.attempt(target, delivery, ['approved', 'aborted'], pending=False)
        self.assertIsNone(route().interrupted_update(self.home))
        self.assertEqual(self.entry(delivery)[1], ['check'])


if __name__ == '__main__':
    unittest.main()
