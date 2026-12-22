"""REVIEW2 L2: a verification failure after staging removes only this run's .zeroos-stage-* folders, then refuses."""
import contextlib, os, sys, tempfile, types, unittest
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_installation as ni


class StageCleanup(unittest.TestCase):
    def fixture(self):
        d = tempfile.TemporaryDirectory(); self.addCleanup(d.cleanup)
        root = Path(d.name); package, apps, home = root / 'package', root / 'Applications', root / 'home'
        (package / 'releases/r1/scripts').mkdir(parents=True); (package / 'releases/r1/scripts/x.py').write_text('x')
        (package / 'release-inventory.json').write_text('{}')
        for app in ni.APPS: (package / app / 'Contents').mkdir(parents=True); (package / app / 'Contents/Info.plist').write_text(app)
        apps.mkdir(); support = home / ni.SUPPORT; support.mkdir(parents=True)
        # Unrelated content that must survive: another transaction's stage, user files.
        (apps / '.zeroos-stage-other').mkdir(); (apps / '.zeroos-stage-other/keep').write_text('keep')
        (apps / 'User.app').mkdir(); (support / '.zeroos-stage-other').mkdir(); (support / 'notes.txt').write_text('user')
        value = {'releaseID': 'r1', 'apps': {app: 'expected' for app in ni.APPS}, 'releaseProfile': {}}
        slots = {'runtime': support / 'releases/r1', 'inventory': support / 'releases/r1.inventory.json',
                 'viewer': apps / 'ZER0.app', 'controller': apps / 'zeroOS.app'}
        @contextlib.contextmanager
        def lock(_home, _uid): yield support
        return package, apps, home, support, value, slots, lock

    def install(self, fixture, inventory):
        package, apps, home, support, value, slots, lock = fixture
        kit = types.ModuleType('rollback_kit'); kit.inventory = inventory
        with mock.patch.object(ni, 'plan', return_value=(package, value, os.getuid(), slots)), \
             mock.patch.object(ni, 'installation_lock', lock), mock.patch.dict(sys.modules, {'rollback_kit': kit}):
            with self.assertRaises(ni.InstallationError) as refused:
                ni.install(package, 'a' * 64, apps, home, confirm_off=True)
        return str(refused.exception)

    def test_failed_verification_removes_only_this_runs_stages(self):
        f = self.fixture(); package, apps, home, support = f[:4]
        message = self.install(f, lambda path: 'changed')
        self.assertIn('Staged app changed', message); self.assertIn('nothing was published', message)
        self.assertEqual(sorted(p.name for p in apps.iterdir()), ['.zeroos-stage-other', 'User.app'])
        self.assertEqual((apps / '.zeroos-stage-other/keep').read_text(), 'keep')
        self.assertEqual(sorted(p.name for p in support.iterdir() if p.name.startswith('.zeroos-stage-')), ['.zeroos-stage-other'])
        self.assertEqual((support / 'notes.txt').read_text(), 'user')
        self.assertFalse(list(support.glob('installation-*.json')), 'no receipt for an unpublished run')

    def test_replaced_stage_is_retained_not_followed(self):
        f = self.fixture(); apps = f[1]; outside = Path(tempfile.mkdtemp(dir=f[0].parent)); (outside / 'precious').write_text('p')
        def swap(path):
            stage = Path(path).parent
            if stage.parent == apps and not stage.is_symlink():
                stage.rename(stage.with_name(stage.name + '.moved')); stage.symlink_to(outside)
            return 'changed'
        message = self.install(f, swap)
        self.assertIn('staging retained', message)
        self.assertEqual((outside / 'precious').read_text(), 'p')


if __name__ == '__main__':
    unittest.main()
