"""Census decision on observations captured from legitimate disposable installer runs."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
import runpy
import traceback
import unittest
from unittest.mock import patch

import installer_enrolled_cutover as cutover
import installer_enrollment as enrollment
import installer_floor_admission as admission
from installer_maintenance_engine import CutoverRefusal
import installer_production_issuer as issuer


JOINED = runpy.run_path(str(Path(__file__).with_name('installer-floor-admission.test.py')))


class CensusProofTests(unittest.TestCase):
    def setUp(self):
        self.joined = JOINED['FloorAdmissionTests']()
        self.addCleanup(self.joined.doCleanups)
        self.joined.setUp()

    def observation(self, driver):
        # The real admission reader takes two independent, authenticated reads.
        # Save only the outputs of the policy's evidence readers for offline comparison.
        with patch.object(admission, '_settled', wraps=admission._settled) as check:
            self.joined.assert_selected(driver)
        self.assertEqual(check.call_count, 2)
        first, second = (call.args for call in check.call_args_list)
        self.assertEqual(first, second)
        return deepcopy(first)

    # Independent end-to-end census-on/off results and hashes: INSTALLER-ENGINE-FLOOR-SCRATCH-01, N74.
    def test_one_unaccounted_later_witness_is_the_reason_for_refusal(self):
        fx = self.joined
        self.observation(fx.initial)
        fx.stage_update()
        earlier = self.observation(fx.next_driver())
        fx.stage_update()
        later = self.observation(fx.next_driver())
        old_members, old_floor, old_pin, history, original, receipt = earlier
        current_members, _, current_pin, *_ = later
        self.assertNotEqual(old_pin, current_pin)
        self.assertEqual(set(current_members) - set(old_members), {fx.engines[-1].driver.tx})
        for tx, witness in old_members.items():
            self.assertEqual(current_members[tx], witness)

        # Only the read-only, in-memory census input differs. No receipt, app, lock,
        # open stamp, or on-disk history is changed to manufacture an older selection.
        with self.subTest(view='surviving independent observation'):
            try:
                admission._settled(current_members, old_floor, old_pin, history, original, receipt)
            except CutoverRefusal as error:
                self.assertEqual(str(error), admission.HOLD)
                caller = traceback.extract_tb(error.__traceback__)[-2]
                self.assertEqual((caller.name, caller.line), ('_settled', '_require(recorded <= attempts.keys())'))
            else:
                self.fail('An observed witness had no authenticated owner in this history.')

        # Supplying just the authenticated membership from the genuine earlier read
        # leaves all other predicates intact; that particular decision selects F1.
        admission._settled(old_members, old_floor, old_pin, history, original, receipt)
        self.assertEqual(old_floor['settledBy'], old_members[history.committed[-1]][0])
        self.assertEqual(self.observation(fx.next_driver())[2], current_pin)

    def test_existing_format_two_readers_keep_the_same_seal_and_report_each_live_tip(self):
        fx = self.joined
        path = enrollment.seal_path(fx.initial.root)
        prior_bytes = path.read_bytes()
        first, original_envelope = enrollment.read_enrollment(fx.initial.root, fx.key, fx.volume)
        self.assertEqual(first['format'], 2)
        for stage in range(3):
            if stage:
                fx.stage_update()
            with self.subTest(stage=stage):
                driver = fx.next_driver() if stage else fx.initial
                self.observation(driver)
                with fx.held(driver):
                    self.assertEqual(enrollment.read_enrollment(driver.root, fx.key, fx.volume),
                                     (first, original_envelope))
                    legacy = issuer.InstalledCutover(driver, fx.key)
                    self.assertEqual(enrollment.verified_enrollment(legacy, fx.volume), fx.reference)
                    if stage:
                        engine = cutover.EnrolledCutover(driver, fx.key, fx.volume, fx.reference)
                        self.assertEqual(enrollment.enrolled_history_tip(engine, fx.key, fx.volume, fx.reference),
                                         driver.old_hash)
                    else:
                        enrollment.verify_empty_start(legacy, fx.volume, first)
                self.assertEqual(path.read_bytes(), prior_bytes)

    def test_matched_precommit_view_after_legitimate_rollback_keeps_the_previous_floor(self):
        fx = self.joined
        initial = self.observation(fx.initial)
        fx.stage_update(interrupt_witness=True)
        old = fx.engines[-1].driver
        retry = replace(old.request, action='update', receipt=fx.origin.fixture_module['installer_finder'].receipt_for(
            old.request.incoming, old.request.previous, 1))
        selected = {'config':str(old.config), 'data':str(old.data), 'zvid':[False,None]}
        driver = issuer.InstalledDriver(retry, fx.setup.home, fx.setup.applications, old.incoming, fx.prior,
                                        selected, fx.fixture.authority, fx.key, expected_signing=fx.origin.line)
        driver.use_enrolled_records(fx.key, fx.volume, fx.reference)
        rolled_back = self.observation(driver)
        self.assertEqual(rolled_back[2], initial[2])
        history = rolled_back[3]
        self.assertEqual(history.committed, ())
        self.assertEqual(history.by_tx()[old.tx].state, 'rolled-back')
        self.assertNotEqual(history.by_tx()[old.tx].start_data, history.by_tx()[old.tx].end_data)
        # A hypothetical fully matched pre-commit snapshot followed by the same
        # legitimate recovery supplies exactly this evidence. There is no independent
        # monotone anchor to distinguish it. The fixture never restores a system.
        admission._settled(*deepcopy(rolled_back))


if __name__ == '__main__':
    unittest.main()
