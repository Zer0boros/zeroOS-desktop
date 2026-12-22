"""Connection08 T17 (C08-Q19/Q20): launcher Layer 1 locks. Synthetic homes only; no processes are started."""
import contextlib, fcntl, os, sys, tempfile, unittest
from unittest import mock
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher
import installer_transaction as installer_tx
import native_installation
import restore_promotion as rp


def other_holder(path):
    """A second open file description; flock conflicts across descriptions even within one process."""
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BlockingIOError:
        os.close(fd)
        return None


class LayerOneLocks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='c08-launcher-'); self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.support = self.home / launcher.SUPPORT
        self.config = self.home / '.zeroos'; self.config.mkdir()
        self.releases = self.support / 'releases'
        for name in ('r1', 'r2'):
            (self.releases / name / '.zeroos-runtime').mkdir(parents=True)
        self.own_path = self.releases / 'r1/.zeroos-runtime/launcher.lock'
        self.own = open(self.own_path, 'a'); self.addCleanup(self.own.close)
        fcntl.flock(self.own, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def hold(self, stack, **overrides):
        options = dict(home=self.home, configuration=self.config, own_lock=self.own); options.update(overrides)
        return launcher.hold_layer_one_locks(stack, **options)

    def test_holds_installation_maintenance_and_every_other_release_lock_for_its_life(self):
        with contextlib.ExitStack() as stack:
            self.assertEqual(self.hold(stack), (3, None))
            for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock', self.releases / 'r2/.zeroos-runtime/launcher.lock'):
                self.assertIsNone(other_holder(path), str(path) + ' must be held while the launcher lives')
            with self.assertRaisesRegex(native_installation.InstallationError, 'Another installation transaction owns the lock'):
                with native_installation.installation_lock(self.home, os.getuid()): pass
            with self.assertRaisesRegex(rp.PromotionError, 'still holds its lock'):
                with rp.launcher_locks(self.home): pass
        for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock'):
            fd = other_holder(path); self.assertIsNotNone(fd, 'released on exit'); os.close(fd)

    def test_descriptors_are_not_inherited_by_the_server(self):
        with contextlib.ExitStack() as stack:
            seen = []
            real_open = os.open
            def recording_open(*args, **kwargs):
                fd = real_open(*args, **kwargs); seen.append(fd); return fd
            os.open = recording_open
            try: self.hold(stack)
            finally: os.open = real_open
            self.assertEqual(len(seen), 4)  # three held plus this release's own lock, opened then deduplicated
            self.assertTrue(all(not os.get_inheritable(fd) for fd in seen))

    def test_first_user_preview_checks_host_maintenance_without_selecting_the_host_interpreter(self):
        pair = (self.home/'preview-pair/releases/preview', '1'*64)
        selection = {'scope':'preview'}
        with contextlib.ExitStack() as stack:
            verify = stack.enter_context(mock.patch.object(launcher,'verify_first_user_pair'))
            history = stack.enter_context(mock.patch.object(installer_tx,'assert_no_pending'))
            locked, python = launcher.hold_layer_one_locks(stack,home=self.home,configuration=self.config,
                own_lock=self.own,mapped_release=pair,first_user_selection=selection)
            verify.assert_called_once_with(*pair,selection)
            history.assert_called_once_with(self.support/'installer-history')
            self.assertIsNone(python)
            self.assertGreaterEqual(locked, 3)
            for path in (self.support/'installation.lock', self.config/'identity-maintenance.lock',
                         self.releases/'r2/.zeroos-runtime/launcher.lock'):
                self.assertIsNone(other_holder(path))

    def test_preview_requires_a_real_host_lock(self):
        for kind in ('absent', 'symlink', 'busy'):
            with self.subTest(kind=kind), contextlib.ExitStack() as stack:
                home = self.home/kind
                support = home/launcher.SUPPORT
                support.parent.mkdir(parents=True)
                if kind == 'symlink':
                    support.symlink_to(self.support)
                if kind == 'busy':
                    support.mkdir()
                    stack.callback(os.close, other_holder(support/'installation.lock'))
                with self.assertRaises(launcher.LayerOneRefusal):
                    self.hold(stack, home=home, first_user_selection={})

    def test_preview_checks_the_actual_native_parent(self):
        import doctor_ready, installed_controller_handoff
        controller = self.home/'preview/zeroOS.app'
        identity = dict(uid=os.getuid(), pid=234, started=[1, 2], executable=str(controller/'Contents/MacOS/zeroOS'))
        for case in ('match', 'uid', 'path', 'signature', 'restarted'):
            with self.subTest(case=case), contextlib.ExitStack() as stack:
                first = dict(identity)
                if case == 'uid':
                    first['uid'] += 1
                if case == 'path':
                    first['executable'] = str(self.home/'other')
                last = dict(first, started=[2, 0]) if case == 'restarted' else first
                stack.enter_context(mock.patch.object(os, 'getppid', return_value=234))
                stack.enter_context(mock.patch.object(doctor_ready, 'process_identity', side_effect=[first, last]))
                stack.enter_context(mock.patch.object(installed_controller_handoff, 'code_directory_hash', return_value='a'*40))
                check = stack.enter_context(mock.patch.object(launcher.subprocess, 'run',
                    side_effect=launcher.subprocess.CalledProcessError(1,'codesign') if case == 'signature' else None))
                if case == 'match':
                    launcher.verify_preview_parent(controller)
                    args = check.call_args.args[0]
                    self.assertEqual(args[-1], '234')
                    self.assertIn('cdhash H"'+('a'*40)+'"', args[-2])
                else:
                    with self.assertRaises(ValueError):
                        launcher.verify_preview_parent(controller)

    def test_preview_refuses_unfinished_fresh_even_before_any_receipt_is_archived(self):
        from installer_fresh import FRESH_ATTEMPT, FRESH_INVENTORY_PARTIAL
        for fence in (FRESH_ATTEMPT,FRESH_INVENTORY_PARTIAL):
            for empty_history in (False,True):
                with self.subTest(fence=fence,empty_history=empty_history), contextlib.ExitStack() as stack:
                    history = self.support/'installer-history'
                    if empty_history:
                        history.mkdir()
                        stack.callback(history.rmdir)
                    marker = self.support/fence
                    marker.symlink_to(self.home/'absent')
                    stack.callback(marker.unlink)
                    with self.assertRaises(launcher.LayerOneRefusal):
                        launcher.hold_layer_one_locks(stack,home=self.home,configuration=self.config,own_lock=self.own,
                            mapped_release=(self.home/'preview','1'*64),first_user_selection={})

    def test_host_pending_or_invalid_preview_refuses_before_launch(self):
        pair = (self.home/'preview-pair/releases/preview', '1'*64)
        for missing, invalid_pair, pending in ((True,False,False),(False,True,False),(False,False,True)):
            with self.subTest(missing=missing, invalid_pair=invalid_pair, pending=pending), contextlib.ExitStack() as stack:
                verify = stack.enter_context(mock.patch.object(launcher,'verify_first_user_pair',
                    side_effect=ValueError('bad pair') if invalid_pair else None))
                record = stack.enter_context(mock.patch.object(installer_tx,'assert_no_pending',
                    side_effect=ValueError('host transaction pending') if pending else None))
                with self.assertRaises(launcher.LayerOneRefusal):
                    launcher.hold_layer_one_locks(stack,home=self.home,configuration=self.config,own_lock=self.own,
                        mapped_release=None if missing else pair,first_user_selection={})
                self.assertEqual(verify.call_count, int(not missing))
                self.assertEqual(record.call_count, int(pending))

    def test_a_second_launcher_or_installer_refuses_and_changes_nothing(self):
        for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock', self.releases / 'r2/.zeroos-runtime/launcher.lock'):
            with self.subTest(path=path.name):
                path.parent.mkdir(parents=True, exist_ok=True)
                fd = other_holder(path); self.assertIsNotNone(fd)
                try:
                    with contextlib.ExitStack() as stack:
                        with self.assertRaises(launcher.LayerOneRefusal) as caught: self.hold(stack)
                    self.assertEqual(str(caught.exception), 'A launcher already owns this project. No processes changed.')
                finally: os.close(fd)

    def test_a_release_without_its_runtime_folder_refuses(self):
        (self.releases / 'r3').mkdir()
        with contextlib.ExitStack() as stack:
            with self.assertRaisesRegex(launcher.LayerOneRefusal, 'Release r3 lacks its runtime folder; no processes changed'): self.hold(stack)

    def test_pending_installer_journal_refuses_start_until_recovered(self):
        history = self.support/'installer-history'
        history.mkdir(mode=0o700)
        receipt = history/'00000000-0000-4000-8000-000000000001.json'
        moves = []
        for step in installer_tx.STEPS[2:]:
            source = self.home/(step+'-prepared')
            source.mkdir()
            moves.append(installer_tx.Move(step, source, self.home/(step+'-installed')))
        installer_tx.begin(receipt, moves, anchors=['fixture'])
        with contextlib.ExitStack() as stack:
            with self.assertRaisesRegex(launcher.LayerOneRefusal, 'unfinished installation'):
                self.hold(stack)
        self.assertEqual(installer_tx.report(receipt)['state'], 'prepared')
        installer_tx.recover(receipt, moves, anchors=['fixture'])
        with contextlib.ExitStack() as stack:
            self.assertEqual(self.hold(stack), (3, None))

    def test_unsafe_lock_files_refuse(self):
        target = self.home / 'elsewhere'; target.write_text('')
        (self.releases / 'r2/.zeroos-runtime/launcher.lock').symlink_to(target)
        with contextlib.ExitStack() as stack:
            with self.assertRaisesRegex(launcher.LayerOneRefusal, 'cannot be checked safely'): self.hold(stack)
        os.unlink(self.releases / 'r2/.zeroos-runtime/launcher.lock')
        (self.support / 'installation.lock').unlink(missing_ok=True)
        os.link(target, self.support / 'installation.lock')
        with contextlib.ExitStack() as stack:
            with self.assertRaisesRegex(launcher.LayerOneRefusal, 'cannot be checked safely'): self.hold(stack)

    def test_group_or_world_writable_own_lock_files_are_tightened_to_0600_and_held(self):
        # N1 (X recheck r1) replaces the r1 L2 refusal: a lock file that is a regular file, nlink 1 and ours but
        # group/world writable (e.g. 0664 from an older launch under umask 002) is fchmod-ed to 0600, not refused.
        self.support.mkdir(parents=True, exist_ok=True)
        for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock', self.releases / 'r2/.zeroos-runtime/launcher.lock'):
            for mode in (0o620, 0o602, 0o622, 0o664, 0o666):
                with self.subTest(path=path.name, mode=oct(mode)):
                    path.touch(); os.chmod(path, mode)
                    with contextlib.ExitStack() as stack:
                        self.assertEqual(self.hold(stack), (3, None))
                        self.assertIsNone(other_holder(path), 'held after the repair')
                    self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)

    def test_foreign_owned_lock_files_refuse_without_any_mode_change(self):
        path = self.support / 'installation.lock'; self.support.mkdir(parents=True, exist_ok=True)
        path.touch(); os.chmod(path, 0o664)
        real = os.getuid()
        with mock.patch('os.getuid', return_value=real + 1):  # the file now looks foreign-owned
            with contextlib.ExitStack() as stack:
                with self.assertRaisesRegex(launcher.LayerOneRefusal, 'cannot be checked safely'): self.hold(stack)
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o664, 'a refused lock is never chmod-ed')

    def test_hard_linked_writable_lock_refuses_without_any_mode_change(self):
        target = self.home / 'elsewhere'; target.write_text(''); os.chmod(target, 0o664)
        self.support.mkdir(parents=True, exist_ok=True)
        os.link(target, self.support / 'installation.lock')
        with contextlib.ExitStack() as stack:
            with self.assertRaisesRegex(launcher.LayerOneRefusal, 'cannot be checked safely'): self.hold(stack)
        self.assertEqual(os.stat(target).st_mode & 0o777, 0o664)

    def test_own_release_is_not_locked_twice_and_absent_support_or_legacy_config_is_skipped(self):
        with contextlib.ExitStack() as stack:
            self.assertEqual(self.hold(stack, configuration=None), (2, None))
        bare = self.home / 'bare'; bare.mkdir()
        with contextlib.ExitStack() as stack:
            self.assertEqual(self.hold(stack, home=bare, configuration=None), (0, None))
        self.assertFalse((bare / launcher.SUPPORT).exists(), 'the launcher never creates the installation layout')
        self.assertEqual(launcher.layer_one_scope({'mode': 'qualification', 'home': '/h', 'configurationDirectory': '/h/.zeroos'}), ('/h', '/h/.zeroos'))
        self.assertIsNone(launcher.layer_one_scope({'mode': 'legacy-disabled'})[1])


class LauncherMainTakesLayerOneLocks(unittest.TestCase):
    """L3 (X review r01, mutant X18): main itself takes the Layer 1 locks at start and refuses before any port or child step."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='c08-launcher-main-'); self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.support = self.home / launcher.SUPPORT; self.support.mkdir(parents=True)
        self.config = self.home / '.zeroos'; self.config.mkdir()
        self.release = self.support / 'releases/r1'; (self.release / '.zeroos-runtime').mkdir(parents=True)
        self.addCleanup(os.chdir, os.getcwd())
        import identity_selection, qualification
        self.steps = []
        selection = {'mode': 'qualification', 'home': str(self.home), 'configurationDirectory': str(self.config)}
        for target, name, value in (
            (launcher, 'ROOT', self.release),
            (identity_selection, 'select', lambda root: dict(selection)),
            (qualification, 'require_free_ports', lambda *a, **k: None),
            (launcher, 'port_busy', lambda port: self.steps.append(('port', port)) or True),
            (launcher, 'log', lambda *a, **k: self.steps.append(('log', ' '.join(map(str, a))))),
        ):
            original = getattr(target, name); setattr(target, name, value); self.addCleanup(setattr, target, name, original)

    def run_main(self):
        return launcher.main(browser_handoff=False)

    def test_first_user_requires_native_host_entry_before_port_checks(self):
        import identity_selection
        from preview_identity import FIRST_USER
        with mock.patch.object(identity_selection, 'select', return_value={
                'scope':'preview', 'namespace':FIRST_USER.namespace, 'mode':'production-required'}):
            self.assertEqual(self.run_main(), 1)
        self.assertIn(('log','Start this preview using its own controller.'), self.steps)
        self.assertFalse(any(step == 'port' for step, _ in self.steps))

    def test_main_refuses_while_another_holder_owns_a_layer_one_lock(self):
        for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock'):
            with self.subTest(path=path.name):
                self.steps.clear()
                fd = other_holder(path); self.assertIsNotNone(fd)
                try: self.assertEqual(self.run_main(), 1)
                finally: os.close(fd)
                self.assertNotIn('port', [kind for kind, _ in self.steps], 'refused before any port check or child start')
                self.assertIn(('log', launcher.LAUNCHER_OWNED), self.steps)

    def with_umask(self, mask):
        previous = os.umask(mask); self.addCleanup(os.umask, previous)

    def reached_port_step(self):
        self.assertIn('port', [kind for kind, _ in self.steps], f'main started up to the port step: {self.steps}')
        self.assertNotIn(('log', 'A zeroOS lock cannot be checked safely. No processes changed.'), self.steps)

    def test_n1_main_under_umask_002_in_an_installed_release_starts_and_its_own_lock_is_0600(self):
        self.with_umask(0o002)
        self.run_main(); self.reached_port_step()
        for path in (self.release / '.zeroos-runtime/launcher.lock', self.support / 'installation.lock', self.config / 'identity-maintenance.lock'):
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o600, path.name)

    def test_n1_existing_0664_launcher_locks_are_repaired_under_umask_022_and_002(self):
        older = self.support / 'releases/r0/.zeroos-runtime'; older.mkdir(parents=True)
        for mask in (0o022, 0o002):
            with self.subTest(umask=oct(mask)):
                previous = os.umask(mask)
                try:
                    self.steps.clear()
                    for lock in (self.release / '.zeroos-runtime/launcher.lock', older / 'launcher.lock'):
                        lock.touch(); os.chmod(lock, 0o664)
                    self.run_main(); self.reached_port_step()
                    for lock in (self.release / '.zeroos-runtime/launcher.lock', older / 'launcher.lock'):
                        self.assertEqual(os.stat(lock).st_mode & 0o777, 0o600, str(lock))
                finally: os.umask(previous)

    def test_n1_dev_checkout_own_lock_is_0600_under_umask_002_and_a_0664_one_is_repaired(self):
        # Outside releases/ the own lock is not re-opened by the release scan, so main's own open must be safe itself.
        checkout = self.home / 'checkout'; (checkout / '.zeroos-runtime').mkdir(parents=True)
        launcher.ROOT = checkout  # restored by setUp's cleanup
        lock = checkout / '.zeroos-runtime/launcher.lock'
        for mask, existing in ((0o002, False), (0o022, True), (0o002, True)):
            with self.subTest(umask=oct(mask), existing=existing):
                previous = os.umask(mask)
                try:
                    self.steps.clear()
                    if existing: lock.touch(); os.chmod(lock, 0o664)
                    elif lock.exists(): lock.unlink()
                    self.run_main(); self.reached_port_step()
                    self.assertEqual(os.stat(lock).st_mode & 0o777, 0o600)
                finally: os.umask(previous)

    def test_n1_dev_checkout_own_launcher_lock_symlink_refuses(self):
        checkout = self.home / 'checkout'; (checkout / '.zeroos-runtime').mkdir(parents=True)
        launcher.ROOT = checkout
        target = self.home / 'elsewhere'; target.write_text('')
        (checkout / '.zeroos-runtime/launcher.lock').symlink_to(target)
        self.assertEqual(self.run_main(), 1)
        self.assertIn(('log', 'A zeroOS lock cannot be checked safely. No processes changed.'), self.steps)
        self.assertNotIn('port', [kind for kind, _ in self.steps])

    def test_n1_own_launcher_lock_symlink_refuses(self):
        target = self.home / 'elsewhere'; target.write_text('')
        (self.release / '.zeroos-runtime/launcher.lock').symlink_to(target)
        self.assertEqual(self.run_main(), 1)
        self.assertNotIn('port', [kind for kind, _ in self.steps], 'refused before any port step')

    def test_main_holds_the_locks_until_it_reaches_the_port_step(self):
        held = []
        def probe(port):
            if not held:
                for path in (self.support / 'installation.lock', self.config / 'identity-maintenance.lock'):
                    fd = other_holder(path); held.append(fd is None)
                    if fd is not None: os.close(fd)
            return True
        launcher.port_busy = probe
        self.assertEqual(self.run_main(), 1)
        self.assertEqual(held, [True, True], 'both Layer 1 locks are held when the port checks run')


    def test_l1_fifo_at_own_launcher_lock_refuses_without_hanging(self):
        # L1 (X recheck r2): S_ISREG in _open_lock is the sole guard against a FIFO lock. A FIFO at the own
        # launcher.lock path must refuse with UNSAFE_LOCK before any port step, never start, and never block.
        import stat, threading
        lock = self.release / '.zeroos-runtime/launcher.lock'
        os.mkfifo(lock, 0o600)
        outcome = {}
        def attempt():
            try:
                try: launcher._open_lock(lock)
                except launcher.LayerOneRefusal as error: outcome['direct'] = str(error)
                else: outcome['direct'] = 'accepted'
                outcome['main'] = self.run_main()
            except BaseException as error: outcome['error'] = repr(error)
        worker = threading.Thread(target=attempt, daemon=True); worker.start(); worker.join(10)
        self.assertFalse(worker.is_alive(), 'lock acquisition on a FIFO hung (hard 10 s limit)')
        self.assertNotIn('error', outcome)
        self.assertEqual(outcome['direct'], launcher.UNSAFE_LOCK, 'a FIFO lock must be refused by _open_lock')
        self.assertEqual(outcome['main'], 1)
        self.assertIn(('log', launcher.UNSAFE_LOCK), self.steps)
        self.assertNotIn('port', [kind for kind, _ in self.steps], 'refused before any port step')
        self.assertTrue(stat.S_ISFIFO(os.lstat(lock).st_mode), 'the refused FIFO is left in place, unchanged')

if __name__ == '__main__':
    unittest.main()
