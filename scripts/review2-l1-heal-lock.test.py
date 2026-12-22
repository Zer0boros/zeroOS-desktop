"""REVIEW2 L1: the stale-run cleanup happens only while this launch holds launcher.lock."""
import fcntl, os, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import launcher
import identity_selection


class Stop(Exception):
    pass


class HealUnderLock(unittest.TestCase):
    def root(self):
        d = tempfile.TemporaryDirectory(); self.addCleanup(d.cleanup)
        root = Path(d.name); (root / '.zeroos-runtime').mkdir(mode=0o700)
        return root

    def lock_held_elsewhere(self, runtime):
        fd = os.open(runtime / 'launcher.lock', os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        finally:
            os.close(fd)
        return False

    def run_main(self, root, heal):
        with mock.patch.object(launcher, 'ROOT', root), mock.patch.object(launcher, 'heal_stale_run', heal), \
             mock.patch.object(identity_selection, 'select', side_effect=Stop):
            with self.assertRaises(Stop):
                launcher.main()

    def test_cleanup_runs_while_this_launch_holds_the_lock(self):
        root = self.root(); seen = []
        self.run_main(root, lambda runtime, **kw: seen.append(self.lock_held_elsewhere(runtime)) or [])
        self.assertEqual(seen, [True])
        self.assertFalse(self.lock_held_elsewhere(root / '.zeroos-runtime'), 'released before the ordinary acquisition')

    def test_no_cleanup_while_another_launcher_holds_the_lock(self):
        root = self.root(); runtime = root / '.zeroos-runtime'; seen = []
        fd = os.open(runtime / 'launcher.lock', os.O_RDWR | os.O_CREAT, 0o600); self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.run_main(root, lambda runtime, **kw: seen.append('healed') or [])
        self.assertEqual(seen, [])


if __name__ == '__main__':
    unittest.main()
