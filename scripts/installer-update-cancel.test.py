"""Disposable coverage for the Finder Update cancellation boundary."""
import ast
import io
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

from installer_maintenance_engine import FORWARD, read_object
from installer_update_progress import UpdateProgress, decode_progress

FIXTURE = Path(__file__).with_name('installer-maintenance-engine.test.py')
FIXTURE_TYPES = runpy.run_path(str(FIXTURE))


class VariantNativeProgressTests(unittest.TestCase):
    def compiled(self, action):
        import ctypes
        import subprocess
        from installer_missing_apps_progress import NativePlacementProgress
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(__file__).resolve().parents[1]
        binary = Path(temp.name)/'session.dylib'
        harness = b'''#include "InstallerPlacementSession.h"
static PlacementSession session;
void approved(int action, const char *pin) { placementApproved(&session, action, pin); }
void click(void) { placementConfirmedCancel(&session); }
int exchange(const char *frame) { return placementExchange(&session, frame); }
'''
        subprocess.run(['/usr/bin/clang', '-Werror', '-dynamiclib', '-I', str(root/'native/zeroos'),
                        '-x', 'c', '-', '-o', str(binary)], input=harness, check=True, capture_output=True)
        native = ctypes.CDLL(str(binary))
        pin = '1'*64
        native.approved(1 if action == 'place-apps' else 2, pin.encode())
        return NativePlacementProgress(action, pin, exchange=native.exchange), native

    def test_confirmed_native_cancel_matches_the_approved_variant_and_attempt(self):
        for action in ('place-apps', 'update-apps-absent'):
            with self.subTest(action=action):
                progress, native = self.compiled(action)
                self.assertEqual(native.exchange(b'zeroos-update/1 update'), 0)
                self.assertEqual(native.exchange(b'zeroos-placement/1 place-apps '+b'2'*64+b' begin'), 0)
                native.click()
                self.assertFalse(progress.poll())
                native.click()
                self.assertTrue(progress.poll())
                self.assertFalse(progress.poll())
                progress.accept()
                prefix = progress.prefix
                self.assertEqual(native.exchange(prefix + b'installed'), 0)
                progress.outcome(dict(transaction='old', state='aborted', reason='interrupted', stamped=False), 'new')
                self.assertEqual(native.exchange(prefix + b'cancelled'), 1)
                native.click()
                self.assertFalse(progress.poll())
                progress.finish()

    def test_cutoff_and_dismissal_do_not_acknowledge_a_late_cancel(self):
        progress, native = self.compiled('place-apps')
        self.assertFalse(progress.poll())
        progress.close()
        native.click()
        self.assertFalse(progress.poll())
        with self.assertRaises(ValueError):
            progress.accept()
        progress.finish()
        self.assertEqual(native.exchange(b'zeroos-placement/1 place-apps '+b'1'*64+b' begin'), 0)


class EngineCancellationTests(unittest.TestCase):
    def fixture(self):
        fixture = FIXTURE_TYPES['CutoverTests']()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        return fixture

    def request_cancel_after(self, fixture, preceding_stage):
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        journal = fixture.engine._path(fixture.plan.transaction)
        observed = []

        def send(data):
            event = decode_progress(data)
            if event is not None:
                observed.append((event, read_object(journal)['events'][-1]))
            if event == ('stage', preceding_stage):
                os.write(write_end, b'\x01')

        fixture.engine.update_progress = UpdateProgress(read_end, send)
        return observed

    def test_cancel_before_each_forward_boundary(self):
        start = FORWARD.index('space-checked')
        cutoff = FORWARD.index('doors-opening')
        for index in range(start, cutoff+1):
            boundary = FORWARD[index]
            with self.subTest(boundary=boundary):
                fixture = self.fixture()
                observed = self.request_cancel_after(fixture, FORWARD[index-1])
                outcome = fixture.apply()
                aborted = index <= FORWARD.index('checkpointed')
                self.assertEqual(outcome['state'], 'aborted' if aborted else 'rolled-back')
                self.assertEqual(outcome['reason'], 'interrupted')
                self.assertFalse(outcome['stamped'])
                accepted = [durable for frame, durable in observed if frame == ('event', 'cancel-accepted')]
                self.assertEqual(accepted, ['aborted' if aborted else 'rollback-started'])
                for (kind, stage), durable in observed:
                    if kind == 'stage':
                        self.assertEqual(durable, stage)
                fixture.assert_previous()
                fixture.engine.assert_normal_start_allowed()

    def test_cancel_after_last_poll_does_not_reverse_update(self):
        fixture = self.fixture()
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        frames = []

        def send(data):
            event = decode_progress(data)
            frames.append(event)
            if event == ('stage', 'doors-opening'):
                os.write(write_end, b'\x01')

        fixture.engine.update_progress = UpdateProgress(read_end, send)
        self.assertEqual(fixture.apply()['state'], 'committed')
        self.assertIn(('event', 'cancel-closed'), frames)
        self.assertNotIn(('event', 'cancel-accepted'), frames)
        self.assertTrue(fixture.engine.update_progress.poll())  # The byte was never consumed.

    def test_legacy_reader_accepts_the_cancel_journal(self):
        fixture = self.fixture()
        self.request_cancel_after(fixture, FORWARD[FORWARD.index('migrated')-1])
        self.assertEqual(fixture.apply()['state'], 'rolled-back')
        source = os.environ.get('ZEROOS_CANCEL_LEGACY_SCRIPTS')
        if source:
            import subprocess
            import sys
            probe = """
import runpy, sys
sys.path.insert(0, sys.argv[1])
from installer_maintenance_engine import Cutover, read_object
from pathlib import Path
path=Path(sys.argv[2])
reader=object.__new__(Cutover)
reader.receipt_key=bytes.fromhex(sys.argv[3])
row, _=reader._authenticated_journal(path.stem,read_object(path))
assert row['reason']=='interrupted' and row['events'][-1]=='rolled-back'
"""
            subprocess.run([sys.executable, '-I', '-B', '-c', probe, source,
                            str(fixture.engine._path(fixture.plan.transaction)), fixture.key.hex()], check=True)
        else:
            fixture.engine._authenticated_journal(fixture.plan.transaction,
                                                   read_object(fixture.engine._path(fixture.plan.transaction)))


class AppsOnlyCancellationTests(unittest.TestCase):
    """A confirmed Cancel before the forward decision uses the apps-only rollback path."""

    def fixture(self):
        fixture = FIXTURE_TYPES['AppsOnlyCutoverTests']()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        return fixture

    request_cancel_after = EngineCancellationTests.request_cancel_after

    def test_cancel_before_each_apps_only_boundary(self):
        from installer_maintenance_engine import APPS_ONLY_FORWARD
        start = APPS_ONLY_FORWARD.index('space-checked')
        cutoff = APPS_ONLY_FORWARD.index('doors-opening')
        for index in range(start, cutoff+1):
            boundary = APPS_ONLY_FORWARD[index]
            with self.subTest(boundary=boundary):
                fixture = self.fixture()
                observed = self.request_cancel_after(fixture, APPS_ONLY_FORWARD[index-1])
                outcome = fixture.apply()
                # B4a brief: Cancel is honoured only before the first app move (apps-swapping). After
                # it the update finishes safely; the selection is never reversed for a late Cancel.
                aborted = index <= APPS_ONLY_FORWARD.index('apps-swapping')
                self.assertEqual(outcome['state'], 'aborted' if aborted else 'committed')
                if aborted:
                    self.assertEqual(outcome['reason'], 'interrupted')
                else:
                    self.assertNotEqual(outcome['reason'], 'interrupted')
                self.assertEqual(outcome['stamped'], not aborted)
                self.assertNotIn('data-restored', outcome['events'])
                self.assertNotIn('rollback-started', outcome['events'])
                accepted = [durable for frame, durable in observed if frame == ('event', 'cancel-accepted')]
                self.assertEqual(accepted, ['aborted'] if aborted else [])
                for (kind, stage), durable in observed:
                    if kind == 'stage':
                        self.assertEqual(durable, stage)
                if aborted:
                    fixture.assert_previous_selected()
                fixture.assert_household_untouched()
                self.assertFalse(fixture.driver.running)
                self.assertFalse((fixture.root/'pending.json').exists())
                fixture.engine.assert_normal_start_allowed()

    def test_official_progress_bytes_and_a_late_cancel_finishing_safely(self):
        from installer_update_progress import (APPS_UPDATE_STAGE_CODES, CANCEL_ACCEPTED_CODE, FINISHING_SAFELY_CODE,
                                               OfficialUpdateProgress)
        for preceding, expected in (('quiet-verified', 'aborted'), ('apps-swapped', 'committed')):
            with self.subTest(cancel_after=preceding):
                fixture = self.fixture()
                read_end, write_end = os.pipe()
                self.addCleanup(os.close, read_end)
                self.addCleanup(os.close, write_end)
                sent = []

                def send(data):
                    sent.append(data)
                    if data == bytes([APPS_UPDATE_STAGE_CODES[preceding]]):
                        os.write(write_end, b'\x01')

                fixture.engine.update_progress = OfficialUpdateProgress(read_end, send)
                outcome = fixture.apply()
                self.assertEqual(outcome['state'], expected)
                self.assertTrue(all(len(item) == 1 for item in sent))
                codes = [item[0] for item in sent]
                stages = [APPS_UPDATE_STAGE_CODES[stage] for stage in outcome['events']]
                self.assertEqual([code for code in codes if code not in (CANCEL_ACCEPTED_CODE, FINISHING_SAFELY_CODE)],
                                 stages)
                if expected == 'aborted':
                    self.assertEqual(codes.count(CANCEL_ACCEPTED_CODE), 1)
                    self.assertNotIn(FINISHING_SAFELY_CODE, codes)
                    self.assertEqual(codes[codes.index(CANCEL_ACCEPTED_CODE)-1], APPS_UPDATE_STAGE_CODES['aborted'])
                else:
                    self.assertNotIn(CANCEL_ACCEPTED_CODE, codes)
                    self.assertEqual(codes.count(FINISHING_SAFELY_CODE), 1)
                    self.assertGreater(codes.index(FINISHING_SAFELY_CODE), codes.index(APPS_UPDATE_STAGE_CODES['apps-swapped']))
                fixture.assert_household_untouched()

    def test_official_progress_never_says_cancel_accepted_after_finishing_safely(self):
        # B4a-4: a failure after "finishing safely" records rollback-started; the window must not then
        # also show "cancel accepted", because the Cancel was not honoured.
        from installer_update_progress import (APPS_UPDATE_STAGE_CODES, CANCEL_ACCEPTED_CODE, FINISHING_SAFELY_CODE,
                                               OfficialUpdateProgress)
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        sent = []
        progress = OfficialUpdateProgress(read_end, sent.append)
        for stage in ('approved', 'stopping', 'apps-swapping'):
            progress.recorded(stage)
        os.write(write_end, b'\x01')
        for stage in ('apps-swapped', 'rollback-started', 'apps-restored', 'old-verified', 'rolled-back'):
            progress.recorded(stage)
        codes = [item[0] for item in sent]
        self.assertEqual(codes.count(FINISHING_SAFELY_CODE), 1)
        self.assertNotIn(CANCEL_ACCEPTED_CODE, codes)
        self.assertEqual([code for code in codes if code != FINISHING_SAFELY_CODE],
                         [APPS_UPDATE_STAGE_CODES[stage] for stage in (
                             'approved', 'stopping', 'apps-swapping', 'apps-swapped', 'rollback-started',
                             'apps-restored', 'old-verified', 'rolled-back')])

    def test_official_stage_codes_cover_the_apps_only_grammar_once(self):
        from installer_maintenance_engine import APPS_ONLY_CANCELLABLE_STAGES, APPS_ONLY_FORWARD, APPS_ONLY_REVERSE
        from installer_update_progress import APPS_UPDATE_STAGE_CODES, CANCEL_ACCEPTED_CODE, FINISHING_SAFELY_CODE
        self.assertEqual(list(APPS_UPDATE_STAGE_CODES), [*APPS_ONLY_FORWARD, *APPS_ONLY_REVERSE, 'aborted'])
        codes = [*APPS_UPDATE_STAGE_CODES.values(), CANCEL_ACCEPTED_CODE, FINISHING_SAFELY_CODE]
        self.assertEqual(len(set(codes)), len(codes))
        # Never a Check stage (1-8), the cancel byte, a newline or the first byte of a JSON reply.
        self.assertTrue(all(16 <= code <= 63 for code in codes))
        self.assertEqual(APPS_ONLY_CANCELLABLE_STAGES[-1], 'apps-swapping')

    def test_cancel_after_last_poll_does_not_reverse_the_apps_only_update(self):
        EngineCancellationTests.test_cancel_after_last_poll_does_not_reverse_update(self)


class ChannelTests(unittest.TestCase):
    def test_offer_read_keeps_queued_cancel_and_ignores_other_bytes(self):
        from installer_update_progress import read_finder_request, UpdateProgress
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        try:
            os.write(write_end, b'zeroos-update/1 '+b'a'*64+b'\nx\x01\x01')
        finally:
            os.close(write_end)
        with open(read_end, 'rb', buffering=0, closefd=False) as stream:
            self.assertEqual(read_finder_request(stream, 'update'), ('a'*64, True, True))
        progress = UpdateProgress(read_end, lambda frame: None)
        self.assertTrue(progress.poll())
        self.assertFalse(progress.poll())

    def test_eof_and_stray_bytes_do_not_cancel(self):
        from installer_update_progress import UpdateProgress
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        os.write(write_end, b'not a request')
        os.close(write_end)
        progress = UpdateProgress(read_end, lambda frame: None)
        self.assertFalse(progress.poll())
        self.assertFalse(progress.poll())

    def test_version_and_progress_cannot_be_completion_ack(self):
        from installer_update_progress import decode_progress, frame
        self.assertEqual(decode_progress(frame('stage', 'approved')), ('stage', 'approved'))
        self.assertEqual(decode_progress(frame('event', 'cancel-accepted')), ('event', 'cancel-accepted'))
        self.assertIsNone(decode_progress(b'{"receipt":"not a frame"}\n'))
        self.assertIsNone(decode_progress(b'\x00zeroos-update/2 stage approved\n'))

    def test_recovery_does_not_take_the_inherited_descriptor(self):
        from installer_update_progress import CANCEL_FD_ENV, inherited_progress
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        with patch.dict(os.environ, {CANCEL_FD_ENV: str(read_end)}):
            self.assertIsNone(inherited_progress('recover', lambda frame: None))

    def test_named_pipe_and_writer_are_not_cancellation_channels(self):
        from installer_update_progress import cancel_pipe
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        self.assertTrue(cancel_pipe(read_end))
        self.assertFalse(cancel_pipe(write_end))
        with tempfile.TemporaryDirectory(dir='/private/tmp', prefix='zeroos-cancel-pipe-') as directory:
            named = Path(directory)/'named'
            os.mkfifo(named, 0o600)
            fd = os.open(named, os.O_RDONLY | os.O_NONBLOCK)
            try:
                self.assertFalse(cancel_pipe(fd))
            finally:
                os.close(fd)

    def test_legacy_offers_and_version_refusals(self):
        from installer_update_progress import UnsupportedUpdateProgress, read_finder_request
        token = b'a'*64
        self.assertEqual(read_finder_request(io.BytesIO(token), 'update'), (token.decode(), False, False))
        self.assertEqual(read_finder_request(io.BytesIO(b'progress\n'+token), 'update'),
                         (token.decode(), True, False))
        with self.assertRaises(UnsupportedUpdateProgress):
            read_finder_request(io.BytesIO(b'zeroos-update/2 '+token+b'\n'), 'update')
        with self.assertRaises(ValueError):
            read_finder_request(io.BytesIO(b'zeroos-update/1 '+token+b'\n'), 'check')

    def test_events_are_ordered_and_emitted_once(self):
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        frames = []
        progress = UpdateProgress(read_end, frames.append)
        progress.recorded('approved')
        os.write(write_end, b'\x01')
        self.assertTrue(progress.poll())
        progress.recorded('rollback-started')
        progress.recorded('data-restored')
        progress.recorded('rolled-back')
        self.assertEqual([decode_progress(line) for line in frames], [
            ('stage', 'approved'), ('stage', 'rollback-started'), ('event', 'cancel-accepted'),
            ('stage', 'data-restored'), ('stage', 'rolled-back'),
        ])

    def test_no_signal_handlers_installed_by_cancellation_code(self):
        for name in ('installer_update_progress.py','installer_maintenance_engine.py',
                     'installer_cutover.py','installer_finder.py','installer_production_issuer.py'):
            with self.subTest(name=name):
                tree = ast.parse(Path(__file__).with_name(name).read_bytes())
                self.assertFalse(any(isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute)
                                     and node.func.attr in ('signal','sigaction') for node in ast.walk(tree)))

    def test_final_copy_requires_accepted_cancel_and_verified_previous_release(self):
        from installer_finder import cancelled_result
        for state, phrase in (
            ('aborted','were unchanged'),
            ('rolled-back','was put back.'),
            ('rolled-back-offline','could not start for the final check'),
        ):
            with self.subTest(state=state):
                report = {'state':state, 'reason':'interrupted'}
                self.assertIn(phrase, cancelled_result(report,True,True)['detail'])
                self.assertIsNone(cancelled_result(report,False,True))
                self.assertIsNone(cancelled_result(report,True,False))
                self.assertIsNone(cancelled_result({**report,'reason':'migration'},True,True))
        for state in ('recovery-required','outcome-unverified','committed','not-started'):
            self.assertIsNone(cancelled_result({'state':state,'reason':'interrupted'},True,True))


if __name__ == '__main__':
    unittest.main()
