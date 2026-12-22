"""Read the previous settled floor under custody of one interrupted official Update."""
from dataclasses import replace
from pathlib import Path
import runpy
import unittest

import installer_floor_admission as admission
from installer_maintenance_engine import CutoverRefusal, digest

WRITER = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-floor-writer.test.py')))


class PendingPriorTests(unittest.TestCase):
    def setUp(self):
        self.fx = WRITER['EnrolledFloorWriterTests']()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()

    def previous(self):
        case = self.fx
        return admission.recovery_prior_floor(case.driver, case.volume, case.key, case.ref, lambda:case.issuer)

    def test_only_exact_recovery_can_read_the_previous_floor_before_a_witness(self):
        case = self.fx
        case.interrupt_witness(temporary_only=True)
        with self.assertRaises(CutoverRefusal):
            self.previous()
        case.driver.request = replace(case.driver.request, action='recover')
        self.assertEqual(self.previous(), digest(case.before))
        self.assertTrue(case.writer.pending.exists())
        self.assertFalse(case.witness.exists())
        self.assertEqual(case.path.read_bytes(), case.before)

    def test_existing_final_witness_uses_its_own_settlement_route(self):
        case = self.fx
        case.interrupt_witness(temporary_only=False)
        case.driver.request = replace(case.driver.request, action='recover')
        with self.assertRaises(CutoverRefusal):
            self.previous()
        self.assertTrue(case.writer.pending.exists())
        self.assertTrue(case.witness.exists())

    def test_no_pending_update_has_no_recovery_floor(self):
        case = self.fx
        case.driver.request = replace(case.driver.request, action='recover')
        with self.assertRaises(CutoverRefusal):
            self.previous()
        self.assertFalse(case.writer.pending.exists())
        case.authority.confirm.assert_not_called()


if __name__ == '__main__':
    unittest.main()
