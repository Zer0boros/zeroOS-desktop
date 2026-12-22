"""REVIEW2 N5 (BackendAuditor): an interrupt during staging still removes this run's stages, and stays an interrupt."""
import importlib.util, sys, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('review2_l2_stage_cleanup', HERE / 'review2-l2-stage-cleanup.test.py')
l2 = importlib.util.module_from_spec(spec); spec.loader.exec_module(l2)
ni = l2.ni


class StageInterrupt(l2.StageCleanup):
    test_failed_verification_removes_only_this_runs_stages = None
    test_replaced_stage_is_retained_not_followed = None

    def test_interrupt_is_not_reworded_and_stages_are_removed(self):
        f = self.fixture(); apps, support = f[1], f[3]
        def interrupt(path): raise KeyboardInterrupt()
        package, apps, home, support, value, slots, lock = f
        import os, types
        from unittest import mock
        kit = types.ModuleType('rollback_kit'); kit.inventory = interrupt
        with mock.patch.object(ni, 'plan', return_value=(package, value, os.getuid(), slots)), \
             mock.patch.object(ni, 'installation_lock', lock), mock.patch.dict(sys.modules, {'rollback_kit': kit}):
            with self.assertRaises(KeyboardInterrupt):
                ni.install(package, 'a' * 64, apps, home, confirm_off=True)
        self.assertEqual(sorted(p.name for p in apps.iterdir()), ['.zeroos-stage-other', 'User.app'])
        self.assertEqual(sorted(p.name for p in support.iterdir() if p.name.startswith('.zeroos-stage-')), ['.zeroos-stage-other'])


if __name__ == '__main__':
    unittest.main()
