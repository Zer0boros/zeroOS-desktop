"""Component journal and refusals with a local byte fixture and simulated disk tools."""
from contextlib import contextmanager
from dataclasses import replace
from hashlib import sha256
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from installer_component_artifacts import Artifact, ComponentPin, stage_approved_component
import installer_component_retention as retention
import installer_omlx_component as update


_TEAM = 'FAKETEAM00'
_CANDIDATE = 'e' * 40
_PRIOR = 'd' * 40


def digest(data):
    return sha256(data).hexdigest()


def app(parent, version):
    bundle = parent / 'oMLX.app'
    contents = bundle / 'Contents'
    code = contents / '_CodeSignature' / 'CodeResources'
    code.parent.mkdir(parents=True)
    code.write_bytes(b'disposable code resources')
    interpreter = contents / 'Resources' / update._INTERPRETER
    interpreter.parent.mkdir(parents=True)
    interpreter.write_bytes(b'disposable executable')
    interpreter.chmod(0o755)
    metadata = plistlib.dumps({'CFBundleIdentifier': 'app.omlx', 'CFBundleShortVersionString': version})
    (contents / 'Info.plist').write_bytes(metadata)
    return bundle, metadata, code.read_bytes(), interpreter.read_bytes()


class OmlxComponentTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix='zeroos-component-test-omlx-unit-', dir='/private/tmp')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.vendor, info, seal, _ = app(self.root / 'vendor', '0.8.2')
        self.payload = b'pinned disposable disk image bytes'
        selected = self.root / 'selected.dmg'
        selected.write_bytes(self.payload)
        self.pin = ComponentPin('omlx', '0.8.2', (Artifact('approved.dmg', digest(self.payload), None),),
                                app_bundle_id='app.omlx', app_cdhash=_CANDIDATE,
                                app_info_sha256=digest(info), app_seal_sha256=digest(seal),
                                app_seal_bytes=len(seal))
        self.stage = stage_approved_component(self.pin, selected, self.root)
        self.commands = []
        self.mounts = []
        self.live = self.root / 'Applications' / 'oMLX.app'
        self._mount = patch.object(update, '_read_only_image', self.mock_mount)
        self._command = patch.object(update, '_command', self.mock_command)
        self._mount.start()
        self._command.start()
        self.addCleanup(self._mount.stop)
        self.addCleanup(self._command.stop)

    @contextmanager
    def mock_mount(self, image, mount):
        self.mounts.append((image, mount))
        yield self.vendor

    def mock_command(self, arguments, message, *, timeout=180):
        self.commands.append(arguments)
        if arguments[0] == '/usr/bin/ditto':
            shutil.copytree(arguments[-2], arguments[-1], symlinks=True)
            return subprocess.CompletedProcess(arguments, 0, b'', b'')
        if arguments[:2] == ['/usr/bin/codesign', '--verify']:
            return subprocess.CompletedProcess(arguments, 0, b'', b'')
        bundle = Path(arguments[-1])
        info = plistlib.loads((bundle / 'Contents' / 'Info.plist').read_bytes())
        cdhash = {'0.8.2': _CANDIDATE, '0.8.3': 'f' * 40}.get(info['CFBundleShortVersionString'], _PRIOR)
        raw = f'CDHash={cdhash}\nTeamIdentifier={_TEAM}\n'
        return subprocess.CompletedProcess(arguments, 0, b'', raw.encode())

    def prior(self, version='0.8.1'):
        self.live.parent.mkdir(mode=0o700)
        return app(self.live.parent, version)[0]

    def call_prepare(self):
        return update.prepare(self.root, self.stage, self.pin)

    def test_preparation_does_not_publish_and_install_has_exact_staged_inode(self):
        plan = self.call_prepare()
        self.assertFalse(self.live.exists())
        self.assertFalse(plan.receipt.exists())
        self.assertTrue(plan.candidate.is_dir())
        self.assertEqual(plan.binding['artifactSha256'], self.pin.artifacts[0].sha256)
        self.assertIsNone(plan.binding['record']['old'])
        candidate = plan.binding['record']['new']['id']
        self.assertEqual(plan.apply(), 'updated')
        self.assertEqual(update._identity(self.live), candidate)
        self.assertFalse(plan.previous.exists())
        self.assertTrue(any('anchor apple generic' in ' '.join(args) for args in self.commands))
        self.assertTrue(any('--strict' in args and '--all-architectures' in args for args in self.commands))

    def test_update_preserves_exact_previous_inode(self):
        live = self.prior()
        prior = update._identity(live)
        plan = self.call_prepare()
        self.assertEqual(plan.apply(), 'updated')
        self.assertEqual(prior, update._identity(plan.previous))
        self.assertNotEqual(prior, update._identity(live))
        with self.assertRaisesRegex(update.OmlxUpdateError, 'already committed'):
            update.prepare_recovery(self.root, self.pin)

    def test_same_version_same_verified_bytes_are_not_replaced(self):
        live = self.prior('0.8.2')
        prior = update._identity(live)
        plan = self.call_prepare()
        self.assertEqual(plan.apply(), 'already-current')
        self.assertEqual(prior, update._identity(live))
        self.assertFalse(plan.previous.exists())
        self.assertFalse(plan.receipt.exists())

    def prepare_next(self):
        self.vendor, info, _, _ = app(self.root / 'next-vendor', '0.8.3')
        pin = replace(self.pin, version='0.8.3', app_cdhash='f' * 40,
                      app_info_sha256=digest(info))
        return update.prepare(self.root, self.stage, pin)

    def test_committed_receipt_is_archived_before_later_update(self):
        first = self.call_prepare()
        self.assertEqual(first.apply(), 'updated')
        first_id = update._identity(first.live)
        earlier = first.receipt.read_bytes()
        second = self.prepare_next()
        self.assertEqual(first.receipt.read_bytes(), earlier)
        self.assertIsNotNone(second.binding['terminalReceipt'])
        self.assertEqual(second.apply(), 'updated')
        history = self.root / 'omlx-receipt-history' / (first.record['operation'] + '.json')
        self.assertEqual(history.read_bytes(), earlier)
        self.assertEqual(update._identity(second.previous), first_id)
        self.assertEqual(second.record['new']['version'], '0.8.3')

    def test_repeat_committed_version_is_idempotent_and_discards_only_new_copy(self):
        first = self.call_prepare()
        self.assertEqual(first.apply(), 'updated')
        earlier = first.receipt.read_bytes()
        second = self.call_prepare()
        self.assertEqual(second.apply(), 'already-current')
        self.assertEqual(first.receipt.read_bytes(), earlier)
        self.assertTrue(first.live.is_dir())
        self.assertFalse(second.candidate.parent.exists())
        self.assertFalse(second.previous.parent.exists())
        second.cleanup()

    def test_rolled_back_receipt_allows_exact_same_version_retry(self):
        first = self.call_prepare()
        with patch.object(update._Update, '_move', side_effect=OSError('fixture transient')):
            with self.assertRaisesRegex(update.OmlxUpdateError, 'prior state was restored'):
                first.apply()
        self.assertTrue(first.candidate.is_dir())
        self.assertEqual(first.record['state'], 'rolled-back')
        second = self.call_prepare()
        self.assertEqual(second.apply(), 'updated')
        self.assertTrue(first.candidate.is_dir())
        self.assertTrue((self.root/'omlx-receipt-history'/(first.record['operation']+'.json')).is_file())

    def archived_rollbacks(self, count):
        plans=[]
        for _ in range(count):
            attempt = self.call_prepare()
            with patch.object(update._Update,'_move',side_effect=OSError('fixture refusal')):
                with self.assertRaisesRegex(update.OmlxUpdateError,'prior state was restored'):
                    attempt.apply()
            plans.append((attempt,attempt.receipt.read_bytes()))
        final=self.call_prepare()
        self.assertEqual(final.apply(),'updated')
        return plans,final

    def test_pruning_keeps_newest_history_and_current_or_previous_apps(self):
        prior = update._identity(self.prior())
        copies,final = self.archived_rollbacks(3)
        self.assertEqual(update.prune_retained(self.root),2)
        for index,(attempt,raw) in enumerate(copies):
            self.assertEqual(attempt.candidate.exists(),index==2)
            archive=self.root/'omlx-receipt-history'/(attempt.record['operation']+'.json')
            self.assertEqual(archive.read_bytes(),raw)
        self.assertEqual(update._identity(final.previous),prior)
        self.assertEqual(update._identity(self.live),final.record['new']['id'])
        self.assertEqual(update.prune_retained(self.root),0)

    def test_repeated_failures_keep_only_latest_archive_and_current_recovery(self):
        copies=[]
        for _ in range(4):
            attempt=self.call_prepare()
            with patch.object(update._Update,'_move',side_effect=OSError('fixture refusal')):
                with self.assertRaisesRegex(update.OmlxUpdateError,'prior state was restored'):
                    attempt.apply()
            copies.append(attempt)
            update.prune_retained(self.root)
        self.assertEqual([attempt.candidate.exists() for attempt in copies],[False,False,True,True])
        self.assertEqual(update.prepare_recovery(self.root,self.pin).apply(),'recovered')
        self.assertTrue(copies[-1].candidate.is_dir())

    def test_pruning_preserves_partial_quarantine_and_unrecognised_payloads(self):
        copies,_ = self.archived_rollbacks(4)
        oldest,older,interrupted,newest=[attempt for attempt,_ in copies]
        (older.candidate/'unexpected').write_bytes(b'unknown bytes')
        old_seal = self.root/'.omlx-retention'/(oldest.record['operation']+'.json')
        old_seal.unlink()  # A pre-retention archive is intentionally never adopted.
        class Interrupted(BaseException):
            pass
        def partially_remove(fd,nodes):
            contents=os.open('Contents',os.O_RDONLY|os.O_DIRECTORY,dir_fd=fd)
            try:
                os.unlink('Info.plist',dir_fd=contents)
            finally:
                os.close(contents)
            raise Interrupted()
        with patch.object(retention,'_remove',side_effect=partially_remove), self.assertRaises(Interrupted):
            update.prune_retained(self.root)
        parked=interrupted.candidate.with_name('.pruning-oMLX.app')
        self.assertFalse(interrupted.candidate.exists())
        self.assertTrue(parked.is_dir())
        sentinel=parked/'unknown'
        sentinel.write_bytes(b'preserve this')
        self.assertEqual(update.prune_retained(self.root),0)
        self.assertEqual(sentinel.read_bytes(),b'preserve this')
        self.assertEqual((older.candidate/'unexpected').read_bytes(),b'unknown bytes')
        self.assertTrue(oldest.candidate.is_dir())
        self.assertTrue(newest.candidate.is_dir())

    def test_replacement_even_with_identical_terminal_receipt_bytes_refuses(self):
        first = self.call_prepare()
        self.assertEqual(first.apply(), 'updated')
        live = update._identity(first.live)
        second = self.prepare_next()
        copy = self.root/'receipt-copy'
        copy.write_bytes(first.receipt.read_bytes())
        copy.chmod(0o600)
        os.replace(copy, first.receipt)
        with self.assertRaisesRegex(update.OmlxUpdateError, 'receipt changed'):
            second.apply()
        self.assertEqual(update._identity(first.live), live)
        self.assertFalse((self.root/'omlx-receipt-history').exists())

    def test_pending_receipt_blocks_a_second_operation(self):
        plan = self.call_prepare()
        plan._write_state('prepared')
        with self.assertRaisesRegex(update.OmlxUpdateError, 'Recover the interrupted'):
            self.call_prepare()
        plan.cleanup()
        self.assertTrue(plan.receipt.is_file())
        self.assertTrue(plan.candidate.is_dir())

    def test_cancel_cleanup_removes_only_exact_private_stage(self):
        previous = update._identity(self.prior())
        plan = self.call_prepare()
        sibling = plan.candidate.parent.parent / 'unrelated'
        sibling.mkdir()
        sentinel = sibling/'keep'
        sentinel.write_bytes(b'unrelated')
        mount = plan.candidate.parent/'mount'
        mount.mkdir(mode=0o700)
        plan.cleanup()
        self.assertEqual(update._identity(plan.live), previous)
        self.assertFalse(plan.candidate.parent.exists())
        self.assertFalse(plan.previous.parent.exists())
        self.assertEqual(sentinel.read_bytes(), b'unrelated')

    def test_cleanup_refuses_changed_candidate_and_nonempty_mount(self):
        plan = self.call_prepare()
        mount = plan.candidate.parent/'mount'
        mount.mkdir(mode=0o700)
        sentinel = mount/'unknown'
        sentinel.write_bytes(b'keep')
        plan.cleanup()
        self.assertTrue(plan.candidate.is_dir())
        self.assertEqual(sentinel.read_bytes(),b'keep')
        sentinel.unlink()
        (plan.candidate/'unrecognised').write_bytes(b'replaced bundle bytes')
        plan.cleanup()
        self.assertTrue(plan.candidate.is_dir())

    def test_cancel_keeps_prior_app_and_no_journal(self):
        prior = update._identity(self.prior())
        plan = self.call_prepare()
        self.assertEqual(plan.binding['record']['old']['id'], prior)
        self.assertEqual(update._identity(plan.live), prior)
        self.assertFalse(plan.receipt.exists())
        self.assertFalse(plan.previous.exists())

    def test_newer_prior_version_is_never_replaced(self):
        prior = update._identity(self.prior('0.9.0'))
        with self.assertRaisesRegex(update.OmlxUpdateError, 'newer'):
            self.call_prepare()
        self.assertEqual(update._identity(self.live), prior)

    def test_changed_image_after_prepare_never_reaches_publication(self):
        prior = update._identity(self.prior())
        plan = self.call_prepare()
        image = self.stage / 'approved.dmg'
        image.chmod(0o600)
        image.write_bytes(b'modified')
        image.chmod(0o400)
        with self.assertRaisesRegex(update.OmlxUpdateError, 'image changed'):
            plan.apply()
        self.assertEqual(update._identity(self.live), prior)
        self.assertFalse(plan.receipt.exists())

    def test_changed_candidate_after_prepare_never_reaches_publication(self):
        original = update._identity(self.prior())
        plan = self.call_prepare()
        (plan.candidate / 'unexpected').write_bytes(b'not part of the approved bundle')
        with self.assertRaisesRegex(update.OmlxUpdateError, 'candidate .* changed'):
            plan.apply()
        self.assertEqual(update._identity(self.live), original)
        self.assertFalse(plan.receipt.exists())

    def test_tampered_vendor_seal_refuses_before_copy(self):
        seal = self.vendor / 'Contents' / '_CodeSignature' / 'CodeResources'
        seal.write_bytes(b'x' * seal.stat().st_size)
        with self.assertRaisesRegex(update.OmlxUpdateError, 'differs from the signed release'):
            self.call_prepare()
        self.assertFalse(self.live.exists())
        self.assertFalse(self.commands)

    def test_outside_link_refuses_before_vendor_tools_or_copy(self):
        (self.vendor / 'bad').symlink_to(self.root / 'selected.dmg')
        with self.assertRaisesRegex(update.OmlxUpdateError, 'outside link'):
            self.call_prepare()
        self.assertFalse(self.commands)

    def test_signature_hash_mismatch_refuses_even_with_valid_pinned_metadata(self):
        original = self.mock_command

        def wrong_hash(arguments, message, **kwargs):
            result = original(arguments, message, **kwargs)
            result.stderr = result.stderr.replace(_CANDIDATE.encode(), _PRIOR.encode())
            return result

        with patch.object(update, '_command', wrong_hash):
            with self.assertRaisesRegex(update.OmlxUpdateError, 'signature differs'):
                self.call_prepare()
        self.assertFalse(self.live.exists())

    def test_prepublication_failure_reverses_retention(self):
        original = update._identity(self.prior())
        plan = self.call_prepare()
        real_rename = update._Update._move

        def refusal(current, source, target, expected):
            if source == plan.candidate:
                raise OSError('test publication failure')
            return real_rename(current, source, target, expected)

        with patch.object(update._Update, '_move', refusal):
            with self.assertRaisesRegex(update.OmlxUpdateError, 'prior state was restored'):
                plan.apply()
        self.assertEqual(update._identity(self.live), original)
        self.assertFalse(plan.previous.exists())
        self.assertEqual(update.prepare_recovery(self.root, self.pin).apply(), 'recovered')

    def test_interrupted_after_publication_restores_exact_previous_app(self):
        original = update._identity(self.prior())
        plan = self.call_prepare()
        real_rename = update._Update._move

        def interruption(current, source, target, expected):
            real_rename(current, source, target, expected)
            if source == plan.candidate:
                raise KeyboardInterrupt()

        with patch.object(update._Update, '_move', interruption):
            with self.assertRaises(KeyboardInterrupt):
                plan.apply()
        self.assertEqual(update._identity(plan.previous), original)
        recovery = update.prepare_recovery(self.root, self.pin)
        self.assertEqual(recovery.binding['record']['state'], 'publishing')
        self.assertEqual(recovery.apply(), 'recovered')
        self.assertEqual(update._identity(self.live), original)
        self.assertTrue(plan.candidate.is_dir())
        self.assertFalse(plan.previous.exists())

    def test_interrupted_first_publication_restores_empty_slot(self):
        plan = self.call_prepare()
        real_rename = update._Update._move

        def interruption(current, source, target, expected):
            real_rename(current, source, target, expected)
            raise KeyboardInterrupt()

        with patch.object(update._Update, '_move', interruption):
            with self.assertRaises(KeyboardInterrupt):
                plan.apply()
        self.assertTrue(self.live.is_dir())
        recovery = update.prepare_recovery(self.root, self.pin)
        self.assertEqual(recovery.apply(), 'recovered')
        self.assertFalse(self.live.exists())
        self.assertFalse(plan.previous.exists())
        self.assertTrue(plan.candidate.is_dir())

    def test_recovery_rescans_receipt_after_approval(self):
        plan = self.call_prepare()
        real_rename = update._Update._move

        def interruption(current, source, target, expected):
            real_rename(current, source, target, expected)
            raise KeyboardInterrupt()

        with patch.object(update._Update, '_move', interruption):
            with self.assertRaises(KeyboardInterrupt):
                plan.apply()
        recovery = update.prepare_recovery(self.root, self.pin)
        update._write(plan.receipt, {**recovery.binding['record'], 'state': 'checking'})
        with self.assertRaisesRegex(update.OmlxUpdateError, 'receipt changed'):
            recovery.apply()
        self.assertTrue(self.live.is_dir())

    def test_unknown_replacement_after_publication_is_never_overwritten(self):
        original = update._identity(self.prior())
        plan = self.call_prepare()
        real_rename = update._Update._move

        def interruption(current, source, target, expected):
            real_rename(current, source, target, expected)
            if source == plan.candidate:
                raise KeyboardInterrupt()

        with patch.object(update._Update, '_move', interruption):
            with self.assertRaises(KeyboardInterrupt):
                plan.apply()
        os.rename(self.live, self.root / 'removed-no-mutations.app')
        self.live.mkdir()
        (self.live / 'keep').write_text('unexpected app')
        with self.assertRaisesRegex(update.OmlxUpdateError, 'unrecognised'):
            update.prepare_recovery(self.root, self.pin)
        self.assertEqual((self.live / 'keep').read_text(), 'unexpected app')
        self.assertEqual(update._identity(plan.previous), original)

    def test_non_fixture_root_and_stage_beyond_root_are_refused(self):
        with self.assertRaisesRegex(update.OmlxUpdateError, 'restricted'):
            update.prepare(self.root / 'elsewhere', self.stage, self.pin)
        with self.assertRaisesRegex(update.OmlxUpdateError, 'outside the disposable folder'):
            update.prepare(self.root, self.root.parent, self.pin)
        self.assertFalse(self.mounts)


if __name__ == '__main__':
    unittest.main()
