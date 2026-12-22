"""Enrolled maintenance recovery after power loss and a real disposable APFS remount."""
import os
from pathlib import Path
import runpy
import secrets
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

import installer_maintenance_engine as maintenance
from installer_enrolled_cutover import EnrolledCutover, derived_key, layout
from installer_production_issuer import InstalledDriver, _authenticated_context
from installer_volume_identity import _opened_volume
from installer_update_progress import UpdateCancelled

fixture = runpy.run_path(str(Path(__file__).with_name('installer-enrolled-updates.test.py')))


class Interrupted(BaseException):
    """Stop the test process flow without invoking ordinary in-process error recovery."""


class RecoveryDriver(fixture['GenerationDriver']):
    def verify_previous(self, plan):
        self.assert_quiet()
        if self.selected_package() != plan.previous:
            raise ValueError('The restored test apps differ from the approved previous package.')

    def check_previous_start(self):
        # No actual system service or previous API is launched in this storage test.
        self.assert_quiet()
        return ()


class InterruptionTests(unittest.TestCase):
    phases = (
        ('checkpointed', False), ('apps-swapped', False), ('migrated', False),
        ('doors-opening', False), ('doors-opening', True), ('rollback-started', False),
    )

    def interrupt(self, home, phase, stamped, key, volume):
        root = fixture['setup'](home)
        layout(root, create=True)
        reference = maintenance.digest(maintenance.canonical(['fixture enrollment', volume.identity_at(root)]))
        tx = uuid.uuid4().hex
        driver = RecoveryDriver(home, tx, 'A', 'B')
        driver.stage_candidate()
        engine = fixture['operation'](driver, key, volume, reference)
        plan = fixture['fixture_plan'](driver)
        consent = fixture['Consent'](plan)
        advance = engine._advance
        open_doors = driver.open
        if phase == 'rollback-started':
            class CancelWhileMigrating:
                def check(self, stage):
                    if stage == 'migrated':
                        raise UpdateCancelled()

                def recorded(self, stage):
                    pass

            engine.update_progress = CancelWhileMigrating()

        def interrupt_after_write(record, stage, *args, **kwargs):
            advance(record, stage, *args, **kwargs)
            if stage == phase and not stamped:
                raise Interrupted()

        def interrupt_after_stamp(attestation):
            open_doors(attestation)
            # A write accepted after the doors opened must survive roll-forward.
            (driver.data / 'message').write_text('work accepted after opening')
            raise Interrupted()

        with patch.object(engine, '_advance', interrupt_after_write):
            with patch.object(driver, 'open', interrupt_after_stamp if stamped else open_doors):
                with self.assertRaises(Interrupted):
                    engine.run(plan, None, consent)

        self.assertEqual(consent.calls, 1)
        report = engine.report(tx)
        self.assertEqual((report['state'], report['stamped']), (phase, stamped))
        if phase == 'rollback-started':
            self.assertEqual(report['reason'], 'interrupted')
        self.assertTrue(engine.pending.exists())
        self.assertTrue((driver.data / maintenance.MARKER).exists())
        return tx, reference, report

    def recover(self, home, key, volume, case):
        tx, reference, before = case
        driver = RecoveryDriver(home, tx, 'A', 'B')
        driver.old_running = False  # Reboot cleared the simulated previous-process state.
        InstalledDriver.use_enrolled_records(driver, key, volume, reference)
        selected = _authenticated_context(driver.root / 'v2', driver.request,
            derived_key(key, volume, driver.root, reference, 'scope'))
        self.assertEqual(selected, {'data': str(driver.data), 'config': str(driver.config), 'zvid': [False, None]})
        engine = EnrolledCutover(driver, key, volume, reference)
        self.assertEqual(engine.report(tx), before)
        with self.assertRaises(maintenance.CutoverRefusal):
            engine.assert_normal_start_allowed()
        result = engine.recover()
        self.assertEqual(result, engine.report(tx))
        self.assertEqual(result['events'][:len(before['events'])], before['events'])
        self.assertFalse(engine.pending.exists() or (driver.data / maintenance.MARKER).exists())
        engine.assert_normal_start_allowed()

        if before['stamped']:
            self.assertEqual((result['state'], result['reason']), ('committed-offline', 'activation'))
            self.assertTrue(result['stamped'])
            self.assertEqual(driver.app_publication.report()['state'], 'committed')
            driver.verify_candidate()
            driver.verify_retained()
            self.assertEqual((driver.data / 'message').read_text(), 'work accepted after opening')
            self.assertEqual((driver.config / 'prefs').read_text(), 'selected B')
        else:
            self.assertEqual((result['state'], result['reason']), ('rolled-back', 'interrupted'))
            self.assertFalse(result['stamped'])
            self.assertEqual(driver.selected_package(), driver.old_hash)
            self.assertEqual((driver.data / 'message').read_bytes(), b'synthetic work')
            self.assertEqual((driver.config / 'prefs').read_bytes(), b'synthetic preferences')
            if before['state'] == 'checkpointed':
                self.assertFalse(driver.receipt.exists())
            else:
                self.assertEqual(driver.app_publication.report()['state'], 'rolled-back')
        # A repeated explicit recovery must leave both outcome and data direction unchanged.
        self.assertEqual(engine.recover(tx), result)
        self.assertEqual(engine.report(tx), result)

    def test_all_interrupted_states_recover_after_remount(self):
        key = secrets.token_bytes(32)
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            primary, reserve = (fixture['Images'](Path(folder)) for _ in range(2))
            payload, guard = primary.create(), reserve.create()
            with primary.attach(payload) as base, _opened_volume(primary.mount) as volume:
                first_device = primary.mount.stat().st_dev
                cases = []
                for phase, stamped in self.phases:
                    home = base / (phase + ('-stamped' if stamped else ''))
                    cases.append((home, self.interrupt(home, phase, stamped, key, volume)))
            with reserve.attach(guard), primary.attach(payload), _opened_volume(primary.mount) as volume:
                self.assertNotEqual(primary.mount.stat().st_dev, first_device)
                for home, case in cases:
                    with self.subTest(case=home.name):
                        self.recover(home, key, volume, case)
            self.assertFalse(os.path.lexists(primary.mount) or os.path.lexists(reserve.mount))


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-enrolled-interruptions']:
        raise SystemExit('Use the explicit disposable enrolled-interruptions qualification.')
    outcome = unittest.main(argv=[sys.argv[0]], verbosity=2, exit=False).result
    if not outcome.wasSuccessful():
        raise SystemExit(1)
    print('PASS: enrolled cutover recovery and outcome survived every reviewed APFS interruption.', flush=True)
