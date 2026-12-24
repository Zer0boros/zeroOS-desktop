"""S9 release command: stage chain, resume, N1 notarization flow and publication (no content scan, 205 X22).

No test signs, submits, staples or runs any Apple tool: the entry-point smoke test runs Python with --help.
"""
from hashlib import sha256
import io
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import uuid

import installer_release_command as command
from installer_release_inputs import prepare_plan, release_locks
from installer_release_description import DESCRIPTION_MEMBER, decode


TEAM = 'ABCDE12345'


def signing(team=TEAM):
    return {'schema': 2, 'kind': 'developer-id', 'team': team, 'entitlementProfile': 'a'*64,
            'identifiers': {'zeroOS.app': 'local.zeroos.controller.development', 'ZER0.app': 'local.zeroos.zer0.development',
                            'helper': 'local.zeroos.zer0.keyhelper', 'issuer': 'local.zeroos.installer.entry',
                            'carrier': 'local.zeroos.update-delivery', 'outer': 'local.zeroos.installer.delivery'}}


# S3 review C7: stage 1 recomputes productLock and toolchain from the checkout's committed lock files.
_SOURCE = tempfile.TemporaryDirectory(prefix='zeroos-release-source-')
SOURCE = str(Path(_SOURCE.name).resolve())
(Path(SOURCE)/'package-lock.json').write_bytes(b'{"lockfileVersion":3,"name":"fixture"}\n')
(Path(SOURCE)/'runtime-manifest.json').write_bytes(b'{"node":"fixture-runtime"}\n')
SOURCE_LOCKS = release_locks(SOURCE)


def inputs_value(**changes):
    value = {'version': 1, 'source': '1'*40, 'sourceCheckout': SOURCE, 'signing': signing(),
             'certificate': 'B'*40, 'engineVersion': '2',
             'releaseProfile': {'releaseID': 'zeroos-release-69204', 'buildVersion': '69204',
                                'productCommit': '4'*40, 'productTree': '5'*40},
             's4PlanDigest': 'a'*64, 'gitBase': 'b'*40,
             'p1PackageSHA256': 'c'*64, 'nativeAdapterPackageSHA256': 'd'*64,
             'qualifiedRuntime': 'qualification/release', 'frontendHelper': 'qualification/release/native/frontend/zeroos-frontend',
             'aiRuntimeLock': 'ai-inputs/runtime-lock.json',
             'qualifiedInventorySha256': '3'*64, 'frontendHelperSha256': '4'*64,
             'frontendDigest': '5'*64, 'aiRuntimeLockSha256': '6'*64,
             'pythonSeed': '/nonexistent/seed', 'imageInventory': '/nonexistent/inventory.json',
             'imageInventorySha256': '2'*64, 'outerRolePolicySha256':'7'*64,'imageRolePolicySha256':'8'*64,
             'locks': {'engineLock': '3'*64, **SOURCE_LOCKS, 'rolePolicy': '6'*64},
             'publishName': 'zeroOS-204.dmg', 'helperRelease': {'mode': 'first'}}
    value.update(changes)
    return value


def inputs(**changes):
    return command.load_inputs(json.dumps(inputs_value(**changes)).encode())


REAL_RUN = subprocess.run


def git(checkout, *argv):
    """A scratch Git checkout for the helper-source tests (no global or system configuration)."""
    env = {'PATH': '/usr/bin:/bin', 'HOME': str(checkout), 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1',
           'GIT_AUTHOR_NAME': 'fixture', 'GIT_AUTHOR_EMAIL': 'fixture@invalid', 'GIT_COMMITTER_NAME': 'fixture',
           'GIT_COMMITTER_EMAIL': 'fixture@invalid'}
    return REAL_RUN(['/usr/bin/git', '-C', str(checkout), *argv], check=True, capture_output=True, text=True,
                    env=env).stdout.strip()


def write_engine_lock(workspace, engine_version='2'):
    """205 X4: a canonical approved engine lock in the release folder; returns its journaled SHA-256."""
    from rollback_kit import encoded
    raw = encoded({'schema': 1, 'engineVersion': engine_version, 'closureSHA256': 'e'*64, 'codeMembers': []})
    (Path(workspace)/'engine-lock.json').write_bytes(raw)
    return sha256(raw).hexdigest()


def locked(pin, **changes):
    return inputs(locks={**inputs_value()['locks'], 'engineLock': pin}, **changes)


class FakeTools:
    """Stand-ins for codesign, notarytool, stapler and hdiutil. Records every call."""

    def __init__(self, payload=b'clean installer payload'):
        self.calls = []
        self.payload_bytes = payload
        self.results = ['accepted']
        self.submit_error = None
        self.staple_changes_payload = False
        self.store = None

    def check_source(self, checkout, commit):
        self.calls.append('check_source')

    def build_image(self, stage, output, inputs):
        self.calls.append('build')
        output.write_bytes(self.payload_bytes)

    def scan(self, *args):
        # 205 X22 (Owner L226): no content or privacy scan runs inside the build.
        raise AssertionError('a content scan was called during the build')

    def scan_outer(self, *args):
        raise AssertionError('a content scan was called during the build')

    def sign_image(self, path, certificate):
        self.calls.append('sign')
        with open(path, 'ab') as stream:
            stream.write(b'|SIGNED')

    def verify_image(self, path, expected):
        self.calls.append('verify')
        assert expected.team == TEAM
        raw = Path(path).read_bytes()
        assert raw.endswith(b'|SIGNED') or raw.endswith(b'|TICKET')

    def submit(self, path):
        self.calls.append('submit')
        if self.store is not None:
            body = self.store.read()[1]
            assert [event[0] for event in body['events']][-1] == 'pending'
        if self.submit_error:
            raise self.submit_error
        self.submitted = str(uuid.uuid4())
        return self.submitted

    def wait(self, identifier):
        self.calls.append(('wait', identifier))
        return self.results.pop(0)

    def log(self, identifier, destination):
        self.calls.append('log')
        Path(destination).write_bytes(b'{"status":"Accepted"}')

    def staple(self, path):
        self.calls.append('staple')
        raw = Path(path).read_bytes()
        if self.staple_changes_payload:
            raw = b'other' + raw
        Path(path).write_bytes(raw + b'|TICKET')

    def ticket(self, path):
        return sha256(b'ticket:' + Path(path).read_bytes()).hexdigest()

    def payload(self, path):
        return sha256(Path(path).read_bytes().split(b'|')[0]).hexdigest()


def fake_brick(number, name, fail_once=None):
    def run(release, previous, out):
        if previous is not None:
            assert command.measure(previous) == release.journal.state()['output']
        if number % 2:
            out.write_bytes(b'output of stage %d' % number)
        else:
            out.mkdir()
            (out/'member').write_bytes(b'member of stage %d' % number)
        if fail_once is not None and not fail_once.get('done'):
            fail_once['done'] = True
            raise command.Stop('simulated stop in stage %d' % number)
        return {'fake': number}
    return command.Brick(number, name, run)


def bricks(fail=None):
    return tuple(fake_brick(n, 'step%d' % n, fail if n == 3 else None) for n in range(1, 8)) + (command.BRICKS[-1],)


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        guard = patch.object(subprocess, 'run', side_effect=AssertionError('no real tool may run'))
        guard.start()
        self.addCleanup(guard.stop)
        popen = patch.object(subprocess, 'Popen', side_effect=AssertionError('no real tool may run'))
        popen.start()
        self.addCleanup(popen.stop)
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.workspace = self.root/'release'/('1'*40)
        self.workspace.mkdir(parents=True, mode=0o700)
        self.workspace.chmod(0o700)
        self.downloads = self.root/'Downloads'
        self.downloads.mkdir()
        self.tools = FakeTools()
        self.said = []

    def run_release(self, stages=None, value=None):
        return command.release_204(self.workspace, self.downloads, value or inputs(), self.tools,
                                   bricks=stages or bricks(), say=self.said.append)

    def journal(self):
        return command.Release(self.workspace, inputs(), self.tools, outer_submission=False).journal

    def all_files(self):
        for base in (self.workspace, self.downloads):
            for path in base.rglob('*'):
                if path.is_file():
                    yield path

    def test_full_run_publishes_the_verified_stapled_image_with_its_receipt(self):
        self.tools.store = self.journal().store
        digest = self.run_release()
        final = self.workspace/'stage-8-image.dmg'
        self.assertEqual(digest, command.measure(final))
        self.assertEqual(command.measure(self.downloads/'zeroOS-204.dmg'), digest)
        self.assertEqual((self.downloads/'zeroOS-204.dmg.sha256').read_text(), digest+'  zeroOS-204.dmg\n')
        receipt = (self.downloads/'zeroOS-204.dmg.SIGNING-RECEIPT.json').read_bytes()
        self.assertEqual(receipt, (self.workspace/'SIGNING-RECEIPT.json').read_bytes())
        state = self.journal().state()
        self.assertEqual(self.journal().store.read()[1]['context']['commandVersion'],4)  # 205 X22: release folders from the scanning command are not resumed
        self.assertEqual((state['completed'], state['output']), (8, digest))
        self.assertEqual(state['roles']['signed-image']['status'], 'validated')
        self.assertEqual([call if type(call) is str else call[0] for call in self.tools.calls],
                         ['build', 'sign', 'verify', 'submit', 'wait', 'log', 'staple', 'verify', 'verify'])
        self.assertNotEqual(state['roles']['signed-image']['sha256'], digest)
        self.assertTrue((self.workspace/'stage-8-submitted.dmg').read_bytes().endswith(b'|SIGNED'))
        self.assertEqual(sorted(p.name for p in self.downloads.iterdir()),
                         ['zeroOS-204.dmg', 'zeroOS-204.dmg.SIGNING-RECEIPT.json', 'zeroOS-204.dmg.sha256'])
        unsigned = sha256(self.tools.payload_bytes).hexdigest()
        proof = self.workspace/'stage-8-image.dmg.evidence.json'
        row = json.loads(proof.read_bytes())
        self.assertEqual(row['unsignedSHA256'], unsigned)
        journal = self.journal()
        for value in (None, '0'*64):
            revision, body = journal.store.read()
            pending = next(event for event in body['events'] if event[:2]==['pending', command.ROLE])
            if value is None:
                pending.pop()
            else:
                pending[-1] = value
            journal.store.publish(revision,body)
            with self.assertRaisesRegex(command.Stop,'unsigned image digest'):
                self.run_release()
            revision, body = journal.store.read()
            pending = next(event for event in body['events'] if event[:2]==['pending', command.ROLE])
            pending[3:] = [unsigned]
            journal.store.publish(revision,body)
        proof.write_bytes(command._canonical({**row,'unsignedSHA256':'0'*64}))
        with self.assertRaisesRegex(command.Stop,'stage 8 evidence'):
            self.run_release()
        proof.write_bytes(command._canonical(row))
        # N291: Downloads gets its own verified copy, never a second name for the release folder's file.
        published = (self.downloads/'zeroOS-204.dmg').lstat()
        self.assertFalse(os.path.samestat(published, final.lstat()))
        self.assertEqual((published.st_nlink, published.st_mode & 0o777), (1, 0o444))

    def test_unsigned_image_changed_after_its_measurement_refuses_before_signing(self):
        rename = os.rename
        for replace in (False,True):
            def changed(source,destination):
                path = Path(source)
                if path.name == 'stage-8-unsigned.dmg':
                    if replace:
                        copy = path.with_suffix('.copy')
                        copy.write_bytes(path.read_bytes())
                        os.replace(copy,path)
                    else:
                        with path.open('ab') as stream:
                            stream.write(b'changed')
                return rename(source,destination)
            with self.subTest(replace=replace), patch.object(command.os,'rename',side_effect=changed):
                with self.assertRaisesRegex(command.Stop,'unsigned image changed before signing'):
                    self.run_release()
                self.assertNotIn('sign',self.tools.calls)

    def test_old_pending_submission_without_unsigned_digest_refuses_resume(self):
        submit = command._submit_held
        with patch.object(command,'_submit_held',side_effect=lambda r,k,p,h,v:submit(r,k,p,h,None)):
            with self.assertRaisesRegex(command.Stop,'unsigned image digest is missing'):
                self.run_release()
        with self.assertRaisesRegex(command.Stop,'unsigned image digest is missing'):
            self.run_release()
        self.assertEqual(self.journal().state()['completed'],7)
        self.assertEqual(self.tools.calls.count('submit'),1)
        self.assertNotIn('staple',self.tools.calls)

    def test_publication_requires_evidence_digest_and_nonempty_observation(self):
        with patch.object(command,'publish',return_value=None):
            self.run_release()
        proof=self.workspace/'stage-8-image.dmg.evidence.json'
        row=json.loads(proof.read_bytes())
        proof.write_bytes(command._canonical({**row,'ticket':'0'*64}))
        with self.assertRaisesRegex(command.Stop,'stage 8 evidence'):
            self.run_release()
        # Even a self-consistent completion record cannot supply a missing observation.
        proof.write_bytes(command._canonical({**row,'unsignedSHA256':None}))
        journal=self.journal()
        revision,body=journal.store.read()
        next(event for event in body['events'] if event[:2]==['pending',command.ROLE]).pop()
        body['events'][-1][4]=command.measure(proof)
        journal.store.publish(revision,body)
        with self.assertRaisesRegex(command.Stop,'stage 8 evidence'):
            self.run_release()
        self.assertEqual(list(self.downloads.iterdir()),[])

    def test_running_again_after_completion_is_safe_and_changes_nothing(self):
        digest = self.run_release()
        before = {p: p.read_bytes() for p in self.downloads.iterdir()}
        self.tools.calls.clear()
        self.assertEqual(self.run_release(), digest)
        self.assertEqual({p: p.read_bytes() for p in self.downloads.iterdir()}, before)
        self.assertNotIn('submit', self.tools.calls)
        self.assertNotIn('sign', self.tools.calls)

    def test_each_stage_receives_the_recorded_previous_output_and_a_change_stops(self):
        self.tools.results = [None]
        with self.assertRaisesRegex(command.Stop, 'has not finished'):
            self.run_release()
        (self.workspace/'stage-7-step7').write_bytes(b'changed after recording')
        self.tools.results = ['accepted']
        with self.assertRaisesRegex(command.Stop, 'stage 7 changed after it was recorded'):
            self.run_release()
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_a_resumed_run_must_use_the_inputs_recorded_by_stage_1(self):
        stages = (command.BRICKS[0],) + bricks()[1:]
        value = locked(write_engine_lock(self.workspace))
        self.tools.results = [None]
        with self.assertRaisesRegex(command.Stop, 'has not finished'):
            self.run_release(stages, value)
        changed = locked(value['locks']['engineLock'], certificate='C'*40)
        with self.assertRaisesRegex(command.Stop, 'inputs changed since stage 1'):
            command.release_204(self.workspace, self.downloads, changed, self.tools,
                                bricks=stages, say=self.said.append)
        self.tools.results = ['accepted']
        self.run_release(stages, value)
        self.assertEqual(self.tools.calls.count('check_source'), 1)

    def test_stage_one_refuses_a_missing_or_unapproved_engine_lock_before_stage_two(self):
        # 205 X4 (S2 review finding 1): a bad engine lock stops the run at stage 1, before any
        # signing in stages 2-4; stage 5 still checks it again.
        from unittest.mock import Mock
        from rollback_kit import encoded
        stage_two = Mock(side_effect=command.Stop('fixture reached stage 2'))
        stages = (command.BRICKS[0], command.Brick(2, 'step2', stage_two)) + bricks()[2:]
        good_pin = write_engine_lock(self.workspace)
        good = (self.workspace/'engine-lock.json').read_bytes()
        other_version = encoded({**json.loads(good), 'engineVersion': '3'})
        for digit, label, lock, pin in (('7', 'missing', None, good_pin),
                                        ('8', 'not the journaled lock', good+b' ', good_pin),
                                        ('9', 'version differs, digest matches', other_version,
                                         sha256(other_version).hexdigest())):
            workspace = self.workspace.parent/(digit*40)
            workspace.mkdir(mode=0o700)
            workspace.chmod(0o700)
            if lock is not None:
                (workspace/'engine-lock.json').write_bytes(lock)
            value = locked(pin, source=digit*40)
            with self.subTest(case=label):
                with self.assertRaisesRegex((command.Stop, ValueError), 'engine lock'):
                    command.release_204(workspace, self.downloads, value, self.tools, bricks=stages, say=self.said.append)
                stage_two.assert_not_called()
                journal = command.Release(workspace, value, self.tools, outer_submission=False).journal
                self.assertEqual(journal.state()['completed'], 0)
                self.assertEqual(sorted(p.name for p in workspace.iterdir() if p.name.startswith('stage-')), [])
        # The approved lock passes stage 1 and the run reaches stage 2.
        with self.assertRaisesRegex(command.Stop, 'fixture reached stage 2'):
            self.run_release(stages, locked(good_pin))
        stage_two.assert_called_once()
        journal = command.Release(self.workspace, locked(good_pin), self.tools, outer_submission=False).journal
        self.assertEqual(journal.state()['completed'], 1)

    def test_stage_one_recomputes_product_lock_and_toolchain_from_the_checkout(self):
        # S3 review C7: the journaled productLock and toolchain must equal the SHA-256 of the checked
        # checkout's own package-lock.json and runtime-manifest.json, before stage 2 signs anything.
        from unittest.mock import Mock
        stage_two = Mock(side_effect=command.Stop('fixture reached stage 2'))
        stages = (command.BRICKS[0], command.Brick(2, 'step2', stage_two)) + bricks()[2:]
        good_pin = write_engine_lock(self.workspace)
        base = {**inputs_value()['locks'], 'engineLock': good_pin}
        missing = self.root/'checkout-without-locks'
        missing.mkdir()
        for digit, label, locks, checkout in (
                ('7', 'productLock differs', {**base, 'productLock': '0'*64}, SOURCE),
                ('8', 'toolchain differs', {**base, 'toolchain': '0'*64}, SOURCE),
                ('9', 'lock files missing', base, str(missing))):
            workspace = self.workspace.parent/(digit*40)
            workspace.mkdir(mode=0o700)
            workspace.chmod(0o700)
            write_engine_lock(workspace)
            value = inputs(locks=locks, source=digit*40, sourceCheckout=checkout)
            with self.subTest(case=label):
                with self.assertRaisesRegex(command.Stop, 'lock files'):
                    command.release_204(workspace, self.downloads, value, self.tools, bricks=stages, say=self.said.append)
                stage_two.assert_not_called()
                journal = command.Release(workspace, value, self.tools, outer_submission=False).journal
                self.assertEqual(journal.state()['completed'], 0)
        # Matching digests pass stage 1.
        with self.assertRaisesRegex(command.Stop, 'fixture reached stage 2'):
            self.run_release(stages, locked(good_pin))
        stage_two.assert_called_once()

    def test_a_stopped_stage_leftover_is_set_aside_and_the_rerun_continues(self):
        fail = {}
        stages = bricks(fail)
        with self.assertRaisesRegex(command.Stop, 'simulated stop in stage 3'):
            self.run_release(stages)
        self.assertEqual(self.journal().state()['completed'], 2)
        self.assertEqual(list(self.downloads.iterdir()), [])
        self.run_release(stages)
        aside = [p.name for p in self.workspace.iterdir() if '.stopped-' in p.name]
        self.assertEqual(len([name for name in aside if name.startswith('stage-3-step3.stopped-')]), 1)
        self.assertEqual(self.journal().state()['completed'], 8)

    def test_pending_is_durable_before_upload_and_a_lost_number_holds_for_the_owner(self):
        self.tools.store = self.journal().store
        self.tools.submit_error = OSError('upload interrupted')
        with self.assertRaises(OSError):
            self.run_release()
        record = self.journal().state()['roles']['signed-image']
        self.assertEqual((record['status'], record['submissionID']), ('pending', None))
        self.tools.submit_error = None
        for _ in range(2):
            with self.assertRaisesRegex(command.Stop, 'no recorded submission number'):
                self.run_release()
        self.assertEqual(self.tools.calls.count('submit'), 1)
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_a_file_changed_during_upload_is_never_bound_and_holds(self):
        tools = self.tools
        original = tools.submit

        def submit(path):
            identifier = original(path)
            Path(path).chmod(0o644)
            Path(path).write_bytes(Path(path).read_bytes() + b'changed')
            return identifier

        tools.submit = submit
        with self.assertRaisesRegex(command.Stop, 'changed during upload'):
            self.run_release()
        record = self.journal().state()['roles']['signed-image']
        self.assertEqual((record['status'], record['submissionID']), ('pending', None))
        tools.submit = original
        with self.assertRaisesRegex(ValueError, 'pending submission could not be verified'):
            self.run_release()
        self.assertEqual(tools.calls.count('submit'), 1)
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_unfinished_check_resumes_with_the_recorded_number_without_a_new_upload(self):
        self.tools.results = [None, 'accepted']
        with self.assertRaisesRegex(command.Stop, 'has not finished checking submission'):
            self.run_release()
        first = self.tools.submitted
        self.run_release()
        self.assertEqual(self.tools.calls.count('submit'), 1)
        self.assertEqual([call[1] for call in self.tools.calls if type(call) is tuple], [first, first])
        self.assertTrue((self.downloads/'zeroOS-204.dmg').exists())

    def test_a_changed_submitted_file_is_refused_on_resume(self):
        self.tools.results = [None]
        with self.assertRaises(command.Stop):
            self.run_release()
        submitted = self.workspace/'stage-8-submitted.dmg'
        submitted.chmod(0o644)
        submitted.write_bytes(submitted.read_bytes() + b'x')
        self.tools.results = ['accepted']
        with self.assertRaisesRegex(ValueError, 'pending submission could not be verified'):
            self.run_release()
        self.assertNotIn('staple', self.tools.calls)
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_rejection_is_final_and_never_resubmitted(self):
        self.tools.results = ['rejected']
        with self.assertRaisesRegex(command.Stop, 'rejected this image'):
            self.run_release()
        with self.assertRaisesRegex(command.Stop, 'rejected this image'):
            self.run_release()
        self.assertEqual(self.tools.calls.count('submit'), 1)
        self.assertNotIn('staple', self.tools.calls)
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_a_staple_that_changes_the_payload_is_refused(self):
        self.tools.staple_changes_payload = True
        with self.assertRaisesRegex(ValueError, 'Signing receipt does not match'):
            self.run_release()
        self.assertNotEqual(self.journal().state()['roles']['signed-image']['status'], 'validated')
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_an_unresolved_submission_in_another_release_folder_holds_a_new_run(self):
        other = self.workspace.parent/('9'*40)
        other.mkdir(mode=0o700)
        other.chmod(0o700)
        tools = FakeTools()
        tools.submit_error = OSError('upload interrupted')
        with self.assertRaises(OSError):
            command.release_204(other, self.downloads, inputs(source='9'*40), tools,
                                bricks=bricks(), say=self.said.append)
        with self.assertRaisesRegex(command.Stop, 'has an Apple submission without a result'):
            self.run_release()
        self.assertEqual(self.tools.calls, [])
        self.assertFalse((self.workspace/'SIGNING-RECEIPT.json').exists())

    def test_a_bound_submission_without_a_result_in_another_release_folder_also_holds(self):
        other = self.workspace.parent/('9'*40)
        other.mkdir(mode=0o700)
        other.chmod(0o700)
        tools = FakeTools()
        tools.results = [None]
        with self.assertRaisesRegex(command.Stop, 'has not finished checking submission'):
            command.release_204(other, self.downloads, inputs(source='9'*40), tools,
                                bricks=bricks(), say=self.said.append)
        store = command.ReceiptStore(other)
        record = command.Journal(store, store.read()[1]['context']).state()['roles']['signed-image']
        self.assertEqual((record['status'], record['submissionID']), ('pending', tools.submitted))
        with self.assertRaisesRegex(command.Stop, 'has an Apple submission without a result'):
            self.run_release()
        self.assertEqual(self.tools.calls, [])
        self.assertFalse((self.workspace/'SIGNING-RECEIPT.json').exists())

    def test_a_copy_that_comes_out_different_is_removed_and_nothing_is_published_under_the_name(self):
        def damaged(source, copy):
            for block in iter(lambda: source.read(1024*1024), b''):
                copy.write(block)
            copy.write(b'!')

        final = self.workspace/'stage-8-image.dmg'
        with patch.object(command, '_copy_stream', damaged, create=True):
            with self.assertRaisesRegex(command.Stop, 'copy of the image in Downloads differs'):
                self.run_release()
        self.assertFalse(os.path.lexists(self.downloads/'zeroOS-204.dmg'))
        self.assertEqual([p.name for p in self.downloads.iterdir() if p.name.startswith('.')], [])
        self.assertEqual(command.measure(final), self.journal().state()['output'])
        self.run_release()
        self.assertEqual(command.measure(self.downloads/'zeroOS-204.dmg'), command.measure(final))

    def test_the_published_image_is_measured_again_under_its_final_name(self):
        real_link = os.link

        def link(source, destination, **options):
            real_link(source, destination, **options)
            if destination == 'zeroOS-204.dmg':
                # The bytes change after the copy was verified (another writer, a failing disk).
                path = self.downloads/destination
                path.chmod(0o644)
                with path.open('ab') as stream:
                    stream.write(b'changed after the copy')

        with patch.object(command.os, 'link', link):
            with self.assertRaisesRegex(command.Stop, 'published image could not be verified'):
                self.run_release()

    def test_publication_never_replaces_a_different_file(self):
        (self.downloads/'zeroOS-204.dmg').write_bytes(b'something else')
        with self.assertRaisesRegex(command.Stop, 'different zeroOS-204.dmg is already in Downloads'):
            self.run_release()
        self.assertEqual((self.downloads/'zeroOS-204.dmg').read_bytes(), b'something else')

    def test_publication_refuses_a_final_image_that_is_not_the_recorded_one(self):
        self.run_release()
        for path in list(self.downloads.iterdir()):
            path.unlink()
        final = self.workspace/'stage-8-image.dmg'
        final.chmod(0o644)
        final.write_bytes(final.read_bytes() + b'!')
        with self.assertRaisesRegex(command.Stop, 'final image differs'):
            self.run_release()
        self.assertEqual(list(self.downloads.iterdir()), [])

    def test_publication_rechecks_signature_ticket_and_payload_without_a_content_scan(self):
        # 205 X22: the last check before Downloads re-verifies the signed image, never its content.
        with patch.object(command, 'publish', return_value=None):
            self.run_release()
        tools = self.tools
        verify, ticket, payload = tools.verify_image, tools.ticket, tools.payload
        final = self.workspace/'stage-8-image.dmg'

        def refuse_signature(path, expected):
            raise ValueError('signature refused')

        def other_ticket(path):
            return '0'*64 if Path(path) == final else ticket(path)

        def other_payload(path):
            return '0'*64 if Path(path) == final else payload(path)

        for label, patched, reason in (('verify_image', refuse_signature, 'signature refused'),
                                       ('ticket', other_ticket, 'ticket'),
                                       ('payload', other_payload, 'payload')):
            with self.subTest(check=label), patch.object(tools, label, side_effect=patched):
                with self.assertRaisesRegex((ValueError, command.Stop), reason):
                    command.publish(command.Release(self.workspace, inputs(), tools, outer_submission=False), final, self.downloads)
                self.assertEqual(list(self.downloads.iterdir()), [])
        self.assertEqual((verify, ticket, payload), (tools.verify_image, tools.ticket, tools.payload))
        command.publish(command.Release(self.workspace, inputs(), tools, outer_submission=False), final, self.downloads)
        self.assertEqual(command.measure(self.downloads/'zeroOS-204.dmg'), command.measure(final))

    def test_downloads_that_cannot_be_written_stop_the_release_before_stage_one(self):
        # 205 X24/X28: the publish step must not discover at the very end that Downloads is closed.
        missing = self.root/'missing-downloads'
        closed = self.root/'closed-downloads'
        closed.mkdir(mode=0o500)
        self.addCleanup(closed.chmod, 0o700)
        plain_file = self.root/'file-downloads'
        plain_file.write_bytes(b'')
        for downloads in (missing, closed, plain_file):
            with self.subTest(downloads=downloads.name):
                with self.assertRaisesRegex(command.Stop, 'cannot write to Downloads'):
                    command.release_204(self.workspace, downloads, inputs(), self.tools,
                                        bricks=bricks(), say=self.said.append)
                self.assertEqual(list(self.workspace.iterdir()), [])
                self.assertEqual(self.tools.calls, [])
        self.assertEqual(list(closed.iterdir()), [])

    def test_the_downloads_preflight_leaves_nothing_behind(self):
        self.run_release()
        names = sorted(path.name for path in self.downloads.iterdir())
        self.assertEqual(names, ['zeroOS-204.dmg', 'zeroOS-204.dmg.SIGNING-RECEIPT.json', 'zeroOS-204.dmg.sha256'])

    def test_the_slow_steps_after_stage_eight_report_what_they_are_doing(self):
        # 205 X35: Apple's check, the copy and the final check each say what is happening.
        self.run_release()
        text = '\n'.join(self.said)
        for phrase in ('Waiting for Apple', 'Copying the image to Downloads', 'Final check'):
            self.assertIn(phrase, text)
        self.assertLess(text.index('Stage 8 of 8'), text.index('Waiting for Apple'))
        self.assertLess(text.index('Waiting for Apple'), text.index('Final check'))

    def test_a_slow_step_prints_a_heartbeat_at_least_every_thirty_seconds(self):
        import time
        self.assertLessEqual(command.HEARTBEAT_SECONDS, 30)
        said = []
        with command.heartbeat(said.append, 'Waiting for Apple', interval=0.05):
            time.sleep(0.4)
        self.assertEqual(said[0], 'Waiting for Apple...')
        beats = [line for line in said[1:] if line.startswith('Waiting for Apple: still working')]
        self.assertGreaterEqual(len(beats), 2)
        count = len(said)
        time.sleep(0.2)
        self.assertEqual(len(said), count, 'the heartbeat must stop when the step ends')

    def test_a_leftover_is_never_renamed_over_an_older_leftover(self):
        # 205 X18: os.rename silently replaces an existing set-aside file.
        stopped = self.workspace/'stage-3-step3'
        stopped.write_bytes(b'new leftover')
        older = self.workspace/'stage-3-step3.stopped-0badc0de'
        older.write_bytes(b'older leftover')
        with patch.object(command.uuid, 'uuid4', return_value=uuid.UUID('0badc0de' + '0'*24)):
            with self.assertRaisesRegex(command.Stop, 'already has a set-aside copy'):
                command._set_aside(stopped)
        self.assertEqual(older.read_bytes(), b'older leftover')
        self.assertEqual(stopped.read_bytes(), b'new leftover')


class StageWiringTests(unittest.TestCase):
    def setUp(self):
        guard = patch.object(subprocess, 'run', side_effect=AssertionError('no real tool may run'))
        guard.start()
        self.addCleanup(guard.stop)
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.workspace = Path(scratch.name).resolve()/'w'
        self.workspace.mkdir(mode=0o700)
        self.workspace.chmod(0o700)

    def release(self, tools):
        return command.Release(self.workspace, inputs(), tools)

    def engine_release(self, tools, lock=None):
        """205 X4: stage 5 needs the approved engine lock, made by the committed producer."""
        from installer_release_engine import reference_lock
        value = inputs()
        raw = lock or reference_lock(Path(command.__file__).resolve().parents[1], value['signing'],
                                     value['releaseProfile'], value['engineVersion'])
        (self.workspace/'engine-lock.json').write_bytes(raw)
        return command.Release(self.workspace, inputs(locks={**value['locks'], 'engineLock': sha256(raw).hexdigest()}), tools)

    def engine_capture(self, release, raw, **changes):
        """What the builder reports before its temporary folders go: the real program and synthetic roles."""
        import runpy
        from installer_owned_native_paths import ISSUER_LOAD_ORDER
        scripts = Path(command.__file__).resolve().parent
        payload = runpy.run_path(str(scripts/'installer-entry-build.py'))['_payload']
        program = payload(scripts.parent, qualification=False, unified_official=True,
                          release_members={DESCRIPTION_MEMBER: raw}, official_signing=release.inputs['signing'])
        roles = {role: ('synthetic '+role).encode() for role in ('nativeEntrySource', 'nativeFinderSource',
                 'nativeActionTable', 'buildSettings', 'frozenStdlib', 'frozenStdlibHeader', 'nativePinsHeader')}
        return {'program': program, 'nativeModules': {name: name.encode() for name in ISSUER_LOAD_ORDER}, **roles, **changes}

    def test_journaled_frozen_pair_reaches_stage_five_with_exact_evidence(self):
        import shutil
        from desktop_release import write_release_inventory,source_inventory_digest
        from installer_release_issuer import seal_input
        from rollback_kit import encoded
        release=self.release(FakeTools())
        frozen=self.workspace/'stage-3-runtime'
        pair=self.workspace/'stage-4-apps'
        profile=dict(release.inputs['releaseProfile'],qualifiedInventorySha256='7'*64,frontendDigest='f'*64)
        runtime=frozen/'releases'/profile['releaseID']
        def put(name,data):
            leaf=runtime/name
            leaf.parent.mkdir(parents=True,exist_ok=True)
            leaf.write_bytes(data)
            return command.measure(leaf)
        compiled={}
        for key,source,prefix in [('buildGate','coding-djob-gate.c','coding-build-gate-'),
                                  ('volumeIdentity','zeroos-volume-identity.c','zeroos-volume-identity-')]:
            src=put('server/native/'+source,source.encode())
            path='.zeroos-runtime/'+prefix+src
            compiled[key]=dict(path=path,sourceSha256=src,sha256=put(path,key.encode()))
        observer=put('server/native/coding-check-helper.c',b'observer source')
        observer_pin=put('.zeroos-runtime/coding-recovery-observer-'+observer,b'observer')
        frontend=put('native/frontend/zeroos-frontend',b'frontend')
        backend=put('backend-release.json',b'backend')
        product={'backend-release.json':backend}
        profile['productInventorySha256']=source_inventory_digest(product)
        put('product-source-inventory.json',encoded(product))
        put('qualified-input-inventory.json',b'qualified')
        profile['qualifiedInventorySha256']=command.measure(runtime/'qualified-input-inventory.json')
        put('scripts/release-profiles/'+profile['releaseID']+'.json',encoded(profile))
        write_release_inventory(runtime,frozen/'release-inventory.json')
        inventory_pin=command.measure(frozen/'release-inventory.json')
        binding=dict(releaseID=profile['releaseID'],releaseProfile=profile,productSourceCommit=profile['productCommit'],
                     productSourceTree=profile['productTree'],productSourceHashes=product,sourceHashes=product,
                     backendManifestSha256=backend,helperSha256=frontend,observerSha256=observer_pin,
                     frontendDigest=profile['frontendDigest'],qualifiedInputInventorySha256=profile['qualifiedInventorySha256'],**compiled)
        (frozen/'runtime-binding.json').write_bytes(encoded(binding))
        (frozen/'release-profile.json').write_bytes(encoded(profile))
        leaves=self.workspace/'stage-2-leaves'
        viewer=leaves/'ZER0.app'
        viewer.mkdir(parents=True)
        helper=dict(sha256='a'*64,cdhash='b'*40)
        journal=release.journal
        journal.create()
        journal.complete(1,journal.state()['output'],sha256(command._recorded_inputs(release.inputs)).hexdigest(),'1'*64)
        for number,folder,name,proof in ((2,leaves,'leaves',dict(helper=helper)),(3,frozen,'runtime',dict(
                runtimeInventorySha256=inventory_pin,qualifiedInventorySha256=profile['qualifiedInventorySha256']))):
            record=folder.with_name(folder.name+'.evidence.json')
            record.write_bytes(encoded(dict(stage=number,name=name,**proof)))
            journal.complete(number,journal.state()['output'],command.measure(folder),command.measure(record))
        def refuses_before_sealing(message):
            with patch.object(release.tools,'seal_frozen_release',create=True,
                              side_effect=AssertionError('reached the producer with unverified inputs')) as producer:
                with self.assertRaisesRegex(ValueError,message):
                    command._apps_stage(release,frozen,pair)
                producer.assert_not_called()
            self.assertFalse(pair.exists())

        with patch.dict(release.inputs,engineVersion='3'):
            refuses_before_sealing('inputs changed after journal completion')
        with patch.dict(release.inputs,signing={**release.inputs['signing'],'team':'OTHERTEAM0'}):
            refuses_before_sealing('inputs changed after journal completion')

        # Use the real store so the independently journaled folder digest is the only
        # distinction between a post-completion edit and a freshly attested fixture.
        def record_current_folder():
            revision,body=journal.store.read()
            event=body['events'][-1]
            self.assertEqual(event[:2],['complete',3])
            event[3]=command.measure(frozen)
            journal.store.publish(revision,body)

        binding_path=frozen/'runtime-binding.json'
        original_binding=binding_path.read_bytes()
        binding_path.write_bytes(original_binding+b' ')
        refuses_before_sealing('inputs changed after journal completion')
        for field,value,message in (
                ('helperSha256','0'*64,'binding differs from the frozen runtime'),
                ('sourceHashes',{**binding['sourceHashes'],'backend-release.json':'0'*64},'product source binding differs')):
            with self.subTest(field=field):
                binding_path.write_bytes(encoded({**binding,field:value}))
                record_current_folder()
                refuses_before_sealing(message)
        binding_path.write_bytes(original_binding)
        profile_path=frozen/'release-profile.json'
        original_profile=profile_path.read_bytes()
        profile_path.write_bytes(encoded({**profile,'buildVersion':'999'}))
        record_current_folder()
        refuses_before_sealing('target differs from the approved release')
        profile_path.write_bytes(original_profile)
        record_current_folder()

        expected_source=(release.inputs['sourceCheckout'],release.inputs['source'])
        for stop_at in (1,2):
            trace=[]
            def check_source(*args):
                self.assertEqual(args,expected_source)
                trace.append('check')
                if trace.count('check')==stop_at:
                    raise ValueError('changed checkout during sealing')
            with self.subTest(stop_at=stop_at), patch.object(release.tools,'check_source',side_effect=check_source), \
                    patch.object(release.tools,'seal_frozen_release',create=True,side_effect=lambda *a,**kw:trace.append('seal')):
                with self.assertRaisesRegex(ValueError,'changed checkout during sealing'):
                    command._apps_stage(release,frozen,pair)
                self.assertEqual(trace,['check'] if stop_at==1 else ['check','seal','check'])
                self.assertFalse(pair.exists())
        from installer_release_freeze import _binding_from_inventory
        rows=json.loads((frozen/'release-inventory.json').read_bytes())['files']
        for field in ('helperSha256','observerSha256','qualifiedInputInventorySha256','productSourceTree','productSourceCommit',
                      'buildGate','volumeIdentity','sourceHashes','productSourceHashes'):
            replacement={**binding[field],'sha256':'0'*64} if isinstance(binding[field],dict) else '0'*64
            with self.subTest(binding=field),self.assertRaises(ValueError):
                _binding_from_inventory({**binding,field:replacement},profile,rows,profile['qualifiedInventorySha256'])
        import installer_release_freeze as freeze
        real_read=freeze.read_input
        def replaced_profile(path,limit):
            raw=real_read(path,limit)
            return raw+b' ' if path==frozen/'release-profile.json' else raw
        with patch.object(freeze,'read_input',side_effect=replaced_profile),self.assertRaisesRegex(ValueError,'metadata changed'):
            command._apps_stage(release,frozen,pair)
        record2=self.workspace/'stage-2-leaves.evidence.json'
        saved=record2.read_bytes()
        record2.write_bytes(saved+b' ')
        with self.assertRaisesRegex(ValueError,'stage evidence changed'):
            command._apps_stage(release,frozen,pair)
        record2.write_bytes(saved)
        def seal(snapshot,output,**options):
            self.assertNotEqual(snapshot,frozen)
            self.assertEqual((snapshot/'release-profile.json').read_bytes(),encoded(profile))
            self.assertNotEqual((snapshot/'release-profile.json').stat().st_ino,(frozen/'release-profile.json').stat().st_ino)
            self.assertEqual(options,dict(expected=release.inputs['expected'],identity=release.inputs['certificate'],
                                          helper_viewer=viewer,helper_pin=helper,minimum_engine=2))
            shutil.copytree(snapshot/'releases',output/'releases')
            shutil.copy2(snapshot/'release-inventory.json',output/'release-inventory.json')
            returned={'team':TEAM,'keyHelper':helper['sha256']+':'+helper['cdhash'],'minimumEngine':2,
                      'runtimeInventorySha256':inventory_pin}
            if case=='changed private profile':(snapshot/'release-profile.json').write_bytes(b'changed')
            manifest={**binding,'releaseProfileSha256':command.measure(snapshot/'release-profile.json'),
                      'productionSigning':dict(team=TEAM,keyHelper=helper,minimumEngine=2)}
            if case=='manifest floor':manifest['productionSigning']['minimumEngine']=1
            if case=='changed output inventory':(output/'release-inventory.json').write_bytes(b'changed')
            if case=='different helper':manifest['productionSigning']['keyHelper']={**helper,'sha256':'0'*64}
            if case=='different team':manifest['productionSigning']['team']='OTHERTEAM0'
            if case=='profile pin':manifest['releaseProfileSha256']='3'*64
            if case=='copied binding':manifest['helperSha256']='c'*64
            (output/'paired-build-manifest.json').write_bytes(encoded(manifest))
            returned['matchedManifestSha256']=command.measure(output/'paired-build-manifest.json')
            if case=='inventory':returned['runtimeInventorySha256']='4'*64
            if case=='extra':returned['extra']=True
            if case=='returned floor':returned['minimumEngine']=True
            return returned
        with patch.object(release.tools,'seal_frozen_release',side_effect=seal,create=True):
            for case in ('changed private profile','manifest floor','profile pin','copied binding','inventory','extra','returned floor','different helper','different team','changed output inventory','positive'):
                with self.subTest(case=case):
                    if case!='positive':
                        with self.assertRaises(ValueError):command._apps_stage(release,frozen,pair)
                        self.assertFalse(pair.exists())
                        continue
                    result=command._apps_stage(release,frozen,pair)
        self.assertEqual(set(result),{'matchedManifestSha256','team','keyHelper','minimumEngine','runtimeInventorySha256'})
        receipt=self.workspace/'stage-4-apps.evidence.json'
        receipt.write_bytes(encoded(dict(stage=4,name='apps',**result)))
        journal.complete(4,journal.state()['output'],command.measure(pair),command.measure(receipt))
        with patch('installer_release_issuer.final_app_digest',return_value='8'*64):
            description,approved=seal_input(release,pair)
        self.assertEqual(approved,profile)
        self.assertEqual(decode(description)['steps'],[])
        with patch('runpy.run_path') as load:
            from unittest.mock import Mock
            producer=Mock(return_value=result)
            load.return_value={'seal_frozen_release':producer}
            approved=self.workspace/'approved'
            approved.mkdir()
            release.inputs['sourceCheckout']=str(approved)
            tools=command.AppleTools(self.workspace,release.inputs,self.workspace)
            with self.assertRaisesRegex(command.Stop,'checkout'):
                tools.seal_frozen_release(frozen,pair,minimum_engine=2)
            load.assert_not_called()
            tools=command.AppleTools(release.inputs['sourceCheckout'],release.inputs,self.workspace)
            self.assertEqual(tools.seal_frozen_release(frozen,pair,minimum_engine=2),result)
            load.assert_called_once_with(str(Path(release.inputs['sourceCheckout'])/'native/zeroos/build-paired.py'))
            producer.assert_called_once_with(frozen,pair,minimum_engine=2)


    def issuer_stage_inputs(self, release):
        pair = self.workspace/'stage-4-apps'
        pair.mkdir()
        (pair/'release-inventory.json').write_bytes(b'{"inventory":1}\n')
        profile = {**release.inputs['releaseProfile'], 'qualifiedInventorySha256':'7'*64}
        runtime = pair/'releases'/profile['releaseID']
        runtime.mkdir(parents=True)
        profile_file=runtime/'scripts/release-profiles'/(profile['releaseID']+'.json')
        profile_file.parent.mkdir(parents=True)
        profile_file.write_text(json.dumps(profile))
        helper = {'sha256':'a'*64,'cdhash':'b'*40}
        (pair/'paired-build-manifest.json').write_text(json.dumps({'productionSigning':{'keyHelper':helper,'minimumEngine':2,'team':release.inputs['expected'].team}}))
        evidence = dict(stage=4,name='apps',matchedManifestSha256=command.measure(pair/'paired-build-manifest.json'),
                        runtimeInventorySha256=command.measure(pair/'release-inventory.json'),team=release.inputs['expected'].team,
                        keyHelper='a'*64+':'+'b'*40,minimumEngine=2)
        receipt=self.workspace/'stage-4-apps.evidence.json'
        receipt.write_text(json.dumps(evidence))
        journal=release.journal
        journal.create()
        for stage in range(1,5):
            journal.complete(stage,journal.state()['output'],command.measure(pair) if stage==4 else 'a'*64,
                             command.measure(receipt) if stage==4 else 'b'*64)
        from installer_release_issuer import PROFILE_NAME
        (self.workspace.parent/PROFILE_NAME).write_bytes(b'synthetic issuer profile')
        return pair

    def test_issuer_stage_refuses_an_engine_differing_from_the_approved_lock_before_signing(self):
        # 205 X4 + X9: stage 5 compares the built engine with the journaled lock and records the
        # transient issuer inputs the builder reported before its temporary folders were removed.
        import plistlib
        from installer_release_engine import AUTHORITY_ROLES, inspect_engine
        from installer_release_issuer import PROFILE_NAME, entitlements, seal_input
        from types import SimpleNamespace
        release = self.engine_release(FakeTools())
        pair = self.issuer_stage_inputs(release)
        reported = {}
        def stage(source, runtime_input, bundle, **options):
            mirror = bundle/'Contents/Resources'/DESCRIPTION_MEMBER
            mirror.parent.mkdir(parents=True)
            mirror.write_bytes(options['release_members'][DESCRIPTION_MEMBER])
            options['observe'](reported['value'])
        release.tools = SimpleNamespace(stage_issuer=stage, check_source=lambda *_: None)
        def changed_code(capture):
            import base64, io, zipfile
            first, rest = capture['program'].split('\n', 1)
            data = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(base64.b64decode(first[6:-1]))) as before, zipfile.ZipFile(data, 'w') as after:
                for entry in before.infolist():
                    body = before.read(entry)
                    after.writestr(entry, body+b'\n' if entry.filename == 'installer_unified_entry.py' else body)
            return {**capture, 'program': 'DATA='+repr(base64.b64encode(data.getvalue()).decode('ascii'))+'\n'+rest}
        pins = dict(engineVersion='2', issuerSHA256='c'*64, issuerCDHash='d'*40, issuerProfileSHA256='e'*64)
        lock = (self.workspace/'engine-lock.json').read_bytes()
        with patch('installer_release_issuer.final_app_digest', return_value='8'*64), \
                patch('installer_release_issuer.sign_issuer', return_value=pins) as seal:
            raw, _ = seal_input(release, pair)
            for label, mutate in (('changed issuer code', changed_code),
                                  ('missing transient role', lambda c: {k: v for k, v in c.items() if k != 'frozenStdlib'}),
                                  ('extra role', lambda c: {**c, 'signingIdentity': b'builder cannot choose'})):
                reported['value'] = mutate(self.engine_capture(release, raw))
                with self.subTest(case=label), self.assertRaisesRegex(ValueError, 'engine'):
                    command._issuer_stage(release, pair, self.workspace/('refused-'+label.replace(' ', '-')))
            seal.assert_not_called()
            # A lock that is not the journaled lock, or that names another engine version, is refused before building.
            for bad in (lock+b' ', lock.replace(b'"engineVersion":"2"', b'"engineVersion":"3"')):
                (self.workspace/'engine-lock.json').write_bytes(bad)
                with self.subTest(lock=bad[-24:]), self.assertRaisesRegex(ValueError, 'engine lock'):
                    command._issuer_stage(release, pair, self.workspace/'never-built')
                self.assertFalse((self.workspace/'never-built').exists())
            (self.workspace/'engine-lock.json').write_bytes(lock)
            seal.assert_not_called()
            reported['value'] = self.engine_capture(release, raw)
            result = command._issuer_stage(release, pair, self.workspace/'stage-5-issuer')
            seal.assert_called_once()
        engine = result.pop('engine')
        self.assertEqual(result, {**pins, 'descriptionSHA256': sha256(raw).hexdigest()})
        authority = {k: v for k, v in reported['value'].items() if k != 'program'}
        authority.update(signingIdentity=release.inputs['certificate'].lower().encode('ascii'),
                         entitlements=plistlib.dumps(entitlements(release.inputs['expected'])),
                         profile=(self.workspace.parent/PROFILE_NAME).read_bytes())
        identity = inspect_engine(reported['value']['program'], authority)[0]
        self.assertEqual(engine['lockSHA256'], sha256(lock).hexdigest())
        self.assertEqual(engine['closureSHA256'], json.loads(lock)['closureSHA256'])
        self.assertEqual({k: engine[k] for k in identity}, identity)
        self.assertEqual(set(engine['inputs']), (AUTHORITY_ROLES - {'nativeModules'}) | {'program'})
        self.assertEqual(engine['inputs']['frozenStdlib'], sha256(b'synthetic frozenStdlib').hexdigest())
        self.assertEqual(engine['nativeModules'], {k: sha256(v).hexdigest() for k, v in authority['nativeModules'].items()})

    def test_issuer_stage_seals_only_the_clean_install_description(self):
        from installer_release_issuer import seal_input
        pair = self.workspace/'stage-4-apps'
        pair.mkdir()
        (pair/'release-inventory.json').write_bytes(b'{"inventory":1}\n')
        release = self.engine_release(FakeTools())
        profile = {**release.inputs['releaseProfile'], 'qualifiedInventorySha256':'7'*64}
        runtime = pair/'releases'/profile['releaseID']
        runtime.mkdir(parents=True)
        profile_file=runtime/'scripts/release-profiles'/(profile['releaseID']+'.json')
        profile_file.parent.mkdir(parents=True)
        profile_file.write_text(json.dumps(profile))
        (runtime/'backend-release.json').write_text(json.dumps({'releaseID':profile['releaseID']}))
        helper = {'sha256':'a'*64,'cdhash':'b'*40}
        (pair/'paired-build-manifest.json').write_text(json.dumps({'productionSigning':{'keyHelper':helper,'minimumEngine':2,'team':release.inputs['expected'].team}}))
        evidence = dict(stage=4,name='apps',matchedManifestSha256=command.measure(pair/'paired-build-manifest.json'),
                        runtimeInventorySha256=command.measure(pair/'release-inventory.json'),team=release.inputs['expected'].team,
                        keyHelper='a'*64+':'+'b'*40,minimumEngine=2)
        receipt=self.workspace/'stage-4-apps.evidence.json'
        receipt.write_text(json.dumps(evidence))
        journal=release.journal
        journal.create()
        for stage in range(1,5):
            journal.complete(stage,journal.state()['output'],command.measure(pair) if stage==4 else 'a'*64,
                             command.measure(receipt) if stage==4 else 'b'*64)
        with patch('installer_release_issuer.final_app_digest',return_value='8'*64):
            raw, final=seal_input(release,pair)
            self.assertEqual(final,profile)
            self.assertEqual(decode(raw)['starts'],[])
            self.assertEqual(decode(raw)['appsPayloadSha256'],'8'*64)
            from installer_issuer_runtime import ISSUER_APP
            from installer_release_issuer import PROFILE_NAME
            from types import SimpleNamespace
            out=self.workspace/'stage-5-issuer'
            def stage(source,runtime_input,bundle,**options):
                self.assertEqual(runtime_input,runtime)
                self.assertIn(bundle,(out/ISSUER_APP,self.workspace/'interrupted'/ISSUER_APP))
                self.assertEqual(options['release_members'],{DESCRIPTION_MEMBER:raw})
                mirror=bundle/'Contents/Resources'/DESCRIPTION_MEMBER
                mirror.parent.mkdir(parents=True)
                mirror.write_bytes(raw)
                options['observe'](self.engine_capture(release,raw))
            (self.workspace.parent/PROFILE_NAME).write_bytes(b'synthetic issuer profile')
            checks=[]
            def check_source(checkout,commit):
                checks.append((checkout,commit))
                if len(checks)==2:
                    raise ValueError('checkout changed during issuer compilation')
            release.tools=SimpleNamespace(stage_issuer=stage,check_source=check_source)
            with patch('installer_release_issuer.sign_issuer',side_effect=AssertionError('signed changed source')):
                with self.assertRaisesRegex(ValueError,'checkout changed during issuer compilation'):
                    command._issuer_stage(release,pair,self.workspace/'interrupted')
            self.assertEqual(checks,[(release.inputs['sourceCheckout'],release.inputs['source'])]*2)
            release.tools.check_source=lambda *_:None
            pins=dict(engineVersion='2',issuerSHA256='c'*64,issuerCDHash='d'*40,issuerProfileSHA256='e'*64)
            with patch('installer_release_issuer.sign_issuer', return_value=pins) as seal:
                result=command._issuer_stage(release,pair,out)
                seal.assert_called_once_with(out,release.inputs,self.workspace.parent/PROFILE_NAME)
                self.assertEqual(set(result.pop('engine')),{'lockSHA256','engineVersion','closureSHA256','authoritySHA256','inputs','nativeModules'})
                self.assertEqual(result,{**pins,'descriptionSHA256':sha256(raw).hexdigest()})
            receipt.write_text('{}')
            with self.assertRaises(ValueError):
                seal_input(release,pair)
            receipt.write_text(json.dumps(evidence))
            (pair/'release-inventory.json').write_bytes(b'changed')
            with self.assertRaises(ValueError):
                seal_input(release,pair)

    def test_issuer_description_uses_the_official_final_app_digest(self):
        import runpy
        from installer_release_issuer import final_app_digest
        case = runpy.run_path(str(Path(__file__).with_name('installer-official-package.test.py')))['HeldPackageTests']()
        case.setUp()
        self.addCleanup(case.doCleanups)
        options = dict(signing=case.fx.expected, expected=case.expected, engineVersion='2')
        profile = case.value['releaseProfile']
        def digest():
            return final_app_digest(case.root,profile,case.value['keyHelper'],options,case.value['runtimeInventorySha256'])
        self.assertEqual(digest(),decode(case.members[DESCRIPTION_MEMBER])['appsPayloadSha256'])
        cutover = case.root/'zeroOS.app'/case.package._CUTOVER
        cutover.write_bytes(b'{}')
        with self.assertRaises(ValueError):
            digest()

    def test_journaled_pair_must_agree_with_the_approved_release_and_engine(self):
        from installer_release_issuer import seal_input
        for case in ('evidence','floor','boolean floor','profile','team'):
            with self.subTest(case=case):
                folder=self.workspace/case
                folder.mkdir(mode=0o700)
                release=command.Release(folder,inputs(),FakeTools())
                pair=folder/'stage-4-apps'
                rid=release.inputs['releaseProfile']['releaseID']
                pf=pair/'releases'/rid/'scripts/release-profiles'/(rid+'.json')
                pf.parent.mkdir(parents=True)
                profile=dict(release.inputs['releaseProfile'])
                if case=='profile':
                    profile['buildVersion']='69203'
                pf.write_text(json.dumps(profile))
                (pair/'release-inventory.json').write_text('{}')
                helper={'sha256':'a'*64,'cdhash':'b'*40}
                prod=dict(team='OTHERTEAM0' if case=='team' else TEAM,keyHelper=helper,minimumEngine=True if case=='boolean floor' else (3 if case=='floor' else 2))
                manifest=pair/'paired-build-manifest.json'
                manifest.write_text(json.dumps(dict(productionSigning=prod)))
                evidence=dict(stage=4,name='apps',team=TEAM,minimumEngine=prod['minimumEngine'],
                    keyHelper=('9' if case=='evidence' else 'a')*64+':'+'b'*40,
                    matchedManifestSha256=command.measure(manifest),runtimeInventorySha256=command.measure(pair/'release-inventory.json'))
                record=folder/'stage-4-apps.evidence.json'
                record.write_text(json.dumps(evidence))
                journal=release.journal
                journal.create()
                for n in range(1,5):
                    journal.complete(n,journal.state()['output'],command.measure(pair) if n==4 else 'a'*64,
                                     command.measure(record) if n==4 else 'b'*64)
                with patch('installer_release_issuer.final_app_digest',return_value='8'*64):
                    with self.assertRaisesRegex(ValueError,'approved target' if case=='profile' else 'stage 4 seal'):
                        seal_input(release,pair)

    def test_stage_five_requires_exact_profile_timestamp_and_certificate(self):
        self.addCleanup(os.umask,os.umask(0o002))
        source=self.workspace/'inputs.json'
        source.write_text(json.dumps(inputs_value()))
        with patch.object(Path,'home',return_value=self.workspace), patch.object(command,'AppleTools'), \
                patch.object(command,'release_204',side_effect=lambda *_:self._check_stage_five_signer()):
            self.assertEqual(command.main(['--inputs',str(source)]),0)

    def _check_stage_five_signer(self):
        import hashlib
        import plistlib
        from types import SimpleNamespace
        import installer_release_issuer as issuer
        from installer_issuer_runtime import ISSUER_APP, ISSUER_PROFILE
        leaf=b'synthetic public certificate'
        profile=self.workspace/issuer.PROFILE_NAME
        profile.write_bytes(b'synthetic profile')
        profile.chmod(0o644)  # Existing approved input, created before the signing sitting.
        descriptor=signing()
        descriptor['entitlementProfile']=command.measure(profile)
        values=inputs(signing=descriptor, certificate=hashlib.sha1(leaf).hexdigest().upper())
        expected=values['expected']
        with patch.object(issuer,'_approved_profile') as approve:
            issuer.checked_profile(profile,expected)
            args,kwargs=approve.call_args
            self.assertEqual(kwargs,dict(all_devices=True,expected_pin=command.measure(profile)))
            self.assertEqual(args[1]['keychain-access-groups'],[expected.team+'.local.zeroos.installer.entry'])
        good=b'CodeDirectory v=20500 flags=0x10000(runtime) hashes=1\nTimestamp=synthetic\n'
        for case in ('ok','wrong profile','missing timestamp','no runtime','wrong certificate','changed readback'):
            with self.subTest(case=case):
                output=self.workspace/case
                (output/ISSUER_APP/ISSUER_PROFILE).parent.mkdir(parents=True)
                def sign(argv,**kwargs):
                    if '--sign' in argv:
                        self.assertEqual((output/ISSUER_APP/ISSUER_PROFILE).stat().st_mode & 0o777, 0o644)
                        self.assertIn('--timestamp',argv)
                        self.assertEqual(argv[argv.index('--sign')+1],values['certificate'])
                        pl=Path(argv[argv.index('--entitlements')+1]).read_bytes()
                        self.assertEqual(plistlib.loads(pl),issuer.entitlements(expected))
                        self.assertIn('=designated => '+issuer.official_requirement(expected,'issuer'),argv)
                    else:
                        prefix=next(arg.split('=',1)[1] for arg in argv if arg.startswith('--extract-certificates='))
                        certificate = Path(prefix+'0')
                        certificate.write_bytes(b'different' if case=='wrong certificate' else leaf)
                    display=good.replace(b'Timestamp=',b'Signed Time=') if case=='missing timestamp' else good
                    return SimpleNamespace(stderr=display.replace(b'0x10000',b'0x0') if case=='no runtime' else display)
                pins=dict(issuerProfileSHA256='0'*64 if case=='changed readback' else expected.entitlement_profile,
                          issuerSHA256='b'*64,issuerCDHash='c'*40)
                profile.write_bytes(b'substitute' if case=='wrong profile' else b'synthetic profile')
                with patch.object(issuer,'checked_profile'),patch.object(subprocess,'run',side_effect=sign), \
                        patch('installer_official_package_build._issuer_pins',return_value=(2,pins)):
                    if case=='ok':
                        self.assertEqual(issuer.sign_issuer(output,values,profile),dict(engineVersion='2',**pins))
                    else:
                        with self.assertRaises(ValueError):
                            issuer.sign_issuer(output,values,profile)

    def test_python_stage_stops_when_the_bundle_control_does_not_pass(self):
        class Tools(FakeTools):
            control = None

            def sign_python(self, seed, output, signing_value, certificate):
                self.calls.append(('sign_python', output.name, output.parent.name, certificate))
                return {}

            def bundle_control(self, app, team):
                self.calls.append(('control', app.name, team))
                return self.control

        tools = Tools()
        (self.workspace/'a').mkdir()
        (self.workspace/'b').mkdir()
        with self.assertRaisesRegex(command.Stop, 'bundle control did not pass'):
            command._signed_python(self.release(tools), self.workspace/'a')
        self.assertEqual(tools.calls, [('sign_python', 'python', 'runtime', 'B'*40), ('control', 'Python.app', TEAM)])
        tools.control = '7'*64
        self.assertEqual(command._signed_python(self.release(tools), self.workspace/'b'), '7'*64)

    def test_ai_stage_preserves_the_approved_clean_digest_and_verifies_final_bytes(self):
        import runpy
        from types import SimpleNamespace
        from installer_release_freeze import signed_ai_tree
        from rollback_kit import inventory,inventory_digest
        fixture = runpy.run_path(str(Path(__file__).with_name('installer-runtime-assembly.test.py')))
        workspace = fixture['BuildWorkspace'](self)
        class Tools:
            def sign_runtime_leaf(_,path,inputs):
                with path.open('ab') as stream:
                    stream.write(b'synthetic signing change')
                return dict(sha256=command.measure(path), cdhash='b'*40,team=TEAM)
        release = SimpleNamespace(tools=Tools(),inputs={'aiRuntimeLockSha256':workspace.lock_pin})
        destination=self.workspace/'ai-leaves'
        destination.mkdir()
        self.addCleanup(fixture['restore_writable_directories'],destination)
        descriptor,members = signed_ai_tree(release,workspace.lock,destination)
        self.assertEqual(set(members),{fixture['INTERPRETER']})
        self.assertEqual(descriptor['contentDigest'],workspace.manifest['treeDigest'])
        self.assertNotEqual(descriptor['contentDigest'],descriptor['installedDigest'])
        self.assertEqual(descriptor['installedDigest'],inventory_digest(inventory(destination/'ai-runtime')))
        self.assertEqual(inventory_digest(inventory(workspace.runtime)),descriptor['contentDigest'])

        # Alter a retained non-native file while the synthetic native signer runs.
        alternate=self.workspace/'ai-tamper'
        alternate.mkdir()
        self.addCleanup(fixture['restore_writable_directories'],alternate)
        original_sign=Tools.sign_runtime_leaf
        def tamper(tools,path,inputs):
            installed=alternate/'ai-runtime'/fixture['SITE']/'installed.py'
            installed.chmod(0o644)
            installed.write_bytes(b'changed during native signing')
            installed.chmod(0o444)
            return original_sign(tools,path,inputs)
        with patch.object(Tools,'sign_runtime_leaf',tamper),self.assertRaisesRegex(ValueError,'outside the signing plan'):
            signed_ai_tree(release,workspace.lock,alternate)

    def test_stage_three_freezes_descriptor_before_the_final_inventory_and_reopens_it(self):
        import runpy
        import shutil
        from types import SimpleNamespace
        import installer_release_freeze as stage
        import desktop_release as desktop
        from installer_runtime_package import inspect_packaged_runtime
        from rollback_kit import encoded, inventory
        fixtures=runpy.run_path(str(Path(__file__).with_name('installer-runtime-assembly.test.py')))
        sample=fixtures['BuildWorkspace'](self)
        sample.assemble()
        profile={'releaseID':fixtures['RELEASE'], 'buildVersion':'69205'}
        receipt={'python':{},'compiled':{},'native':{'native/frontend/zeroos-frontend':{'sha256':'f'*64}},'ai':json.loads(sample.description.read_bytes())}
        previous=self.workspace/'stage-2-leaves'
        previous.mkdir()
        shutil.copytree(sample.shipped,previous/'ai-runtime')
        self.addCleanup(fixtures['restore_writable_directories'],self.workspace)
        qualified=self.workspace/'qualified'
        model=qualified/'models/recall/fixture-model/model.bin'
        model.parent.mkdir(parents=True)
        model.write_bytes(b'fixture Recall model')
        model_rows=[row for row in inventory(qualified) if row['path'] != '.']
        original=encoded({'files':[]})
        (self.workspace/'release-inventory.json').write_bytes(original)
        class Tools:
            def scan_dependencies(_, *args):
                raise AssertionError('a content scan was called during the build')

            def check_dependencies(_, release, tree, rows, observed, work):
                return b'synthetic plain dependency inventory'
        release=SimpleNamespace(workspace=self.workspace,tools=Tools(),inputs={'sourceCheckout':str(self.workspace),'qualifiedRuntime':'qualified','qualifiedInventorySha256':sha256(original).hexdigest()})
        def assemble(source,qualified,frontend,runtime,identifier,**options):
            self.assertEqual(options['prepared_helpers'],(previous/'.zeroos-runtime',{}))
            runtime.mkdir(parents=True)
            return {'releaseID':identifier}
        def verify(runtime,proof,*,profile):
            self.assertEqual(desktop.release_inventory_bytes(inventory(runtime)),proof.read_bytes())
        out=self.workspace/'stage-3-runtime'
        with patch.object(stage,'stage_evidence',return_value=receipt), \
             patch.object(stage,'recall_model_inventory',return_value=model_rows), \
             patch.object(stage,'project_qualified',return_value=(qualified,model_rows,dict(profile))), \
             patch('installer_release_native.verify_native_closure'), patch('installer_release_native.overlay',return_value=([],{})) as merge_native, patch.object(desktop,'verify_product_source',return_value={}), \
             patch.object(desktop,'verify_qualified'), patch.object(desktop,'assemble_release',side_effect=assemble), \
             patch.object(desktop,'verify_release',side_effect=verify):
            merge_native.return_value=([],{'server/releaseNodeDigest.ts':b'fixture'})
            with self.assertRaisesRegex(ValueError,'template missing from Git'):
                stage.freeze(release,previous,out)
            merge_native.return_value=([],{})
            recorded=stage.freeze(release,previous,out)
        self.assertEqual(recorded['runtimeInventorySha256'],command.measure(out/'release-inventory.json'))
        self.assertEqual(inspect_packaged_runtime(out,fixtures['RELEASE'],recorded['runtimeInventorySha256']),receipt['ai'])
        packaged_model=out/'releases'/fixtures['RELEASE']/model.relative_to(qualified)
        self.assertEqual(packaged_model.read_bytes(), model.read_bytes())
        self.assertIn(model_rows[-1], json.loads((out/'release-inventory.json').read_bytes())['files'])
        # 205 X22: stage 3 keeps its structural dependency checks but writes no privacy-scan report.
        self.assertEqual(sorted(p.name for p in out.iterdir() if p.is_file()),
                         ['release-inventory.json', 'release-profile.json', 'runtime-binding.json'])
        self.assertEqual(json.loads((out/'release-profile.json').read_bytes())['qualifiedInventorySha256'],
                         sha256(b'synthetic plain dependency inventory').hexdigest())

    def test_stage_three_refuses_a_substituted_receipt_before_runtime_assembly(self):
        from installer_release_freeze import stage_evidence
        release=self.release(FakeTools())
        journal=release.journal
        journal.create()
        journal.complete(1,journal.state()['output'],'0'*64,'1'*64)
        previous=self.workspace/'stage-2-leaves'
        previous.mkdir()
        evidence=self.workspace/'stage-2-leaves.evidence.json'
        raw=command._canonical({'stage':2,'name':'leaves','runtimeLeaves':{'proof':'synthetic'}})
        evidence.write_bytes(raw)
        journal.complete(2,journal.state()['output'],command.measure(previous),sha256(raw).hexdigest())
        self.assertEqual(stage_evidence(release,previous),{'proof':'synthetic'})
        evidence.write_bytes(raw+b' ')
        with self.assertRaisesRegex(ValueError,'signing evidence changed'):
            stage_evidence(release,previous)

    def test_signed_python_rows_admit_only_the_recorded_changes(self):
        from installer_owned_sign_release import check_signed_rows
        from installer_owned_python import FRAMEWORK
        from installer_owned_native_paths import RELEASE_NATIVE
        root = 'runtime/python/'+FRAMEWORK.as_posix()+'/'
        before = [{'path':root+name,'type':'file','mode':0o755,'bytes':3,'sha256':'a'*64} for name in RELEASE_NATIVE]
        before.append({'path':'node_modules/unchanged','type':'file','mode':0o644,'bytes':1,'sha256':'b'*64})
        after = [{**row,'bytes':7,'sha256':'c'*64} if row['path'].startswith(root) else row.copy() for row in before]
        seal = root+'Resources/Python.app/Contents/_CodeSignature'
        generated = [{'path':seal,'type':'directory','mode':0o755,'bytes':0},
                     {'path':seal+'/CodeResources','type':'file','mode':0o644,'bytes':1,'sha256':'d'*64}]
        receipts = {root+name:dict(preSHA256='a'*64,postSHA256='c'*64,bytes=7,cdhash='d'*40,team=TEAM)
                    for name in RELEASE_NATIVE}
        check_signed_rows(before,after+generated,receipts,TEAM,generated)
        for changed in ([{**after[0],'mode':0o777}]+after[1:]+generated,
                        after[:-1]+[dict(after[-1],sha256='9'*64)]+generated,
                        after[:-1]+generated, after+generated+[dict(generated[1],path=seal+'/other')]):
            with self.assertRaises(ValueError):
                check_signed_rows(before,changed,receipts,TEAM,generated)
        for change in ({'preSHA256':'1'*64},{'team':'OTHERTEAM0'},{'postSHA256':'2'*64},{'cdhash':None}):
            bad = dict(receipts)
            name = next(iter(bad))
            bad[name] = {**bad[name], **change}
            with self.assertRaises(ValueError):
                check_signed_rows(before,after+generated,bad,TEAM,generated)

    def test_prepared_native_helpers_preserve_exact_signed_outputs_and_sources(self):
        from hashlib import sha256
        import desktop_release as desktop
        source = self.workspace/'source'
        native = source/'server/native'
        native.mkdir(parents=True)
        prepared = self.workspace/'prepared'
        prepared.mkdir()
        records = {}
        for role, filename, prefix in (('buildGate','coding-djob-gate.c','coding-build-gate-'),
                                       ('volumeIdentity','zeroos-volume-identity.c','zeroos-volume-identity-')):
            (native/filename).write_bytes(filename.encode())
            source_pin = sha256(filename.encode()).hexdigest()
            leaf = prepared/(prefix+source_pin)
            leaf.write_bytes(b'synthetic signing output')
            leaf.chmod(0o700)
            records[role] = dict(path='.zeroos-runtime/'+leaf.name, sourceSha256=source_pin, sha256=desktop.sha(leaf))
        destination = self.workspace/'runtime'
        destination.mkdir()
        self.assertEqual(desktop.install_compiled_helpers(source,destination,(prepared,records)),tuple(records.values()))
        self.assertEqual(sorted(p.name for p in destination.iterdir()),sorted(p.name for p in prepared.iterdir()))
        with self.assertRaises(ValueError):
            desktop.install_compiled_helpers(source,destination,(prepared,records))
        (self.workspace/'other').mkdir()
        next(prepared.iterdir()).write_bytes(b'changed')
        with self.assertRaises(ValueError):
            desktop.install_compiled_helpers(source,self.workspace/'other',(prepared,records))

    def test_plain_inventory_refuses_excluded_dependency_before_signing(self):
        from types import SimpleNamespace
        import installer_release_freeze as stage
        release = self.release(SimpleNamespace(check_source=lambda *args: None))
        qualified = self.workspace/release.inputs['qualifiedRuntime']
        excluded = qualified/'node_modules/x/scripts/installer_release_freeze.py'
        frontend = self.workspace/release.inputs['frontendHelper']
        lock = self.workspace/release.inputs['aiRuntimeLock']
        for path in (excluded, frontend, lock):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        (qualified/'runtime/python').mkdir(parents=True)
        manifest = qualified.parent/'release-inventory.json'
        stage.desktop.write_release_inventory(qualified, manifest)
        release.inputs['qualifiedInventorySha256'] = command.measure(manifest)
        with self.assertRaisesRegex(ValueError, 'qualified source contains an excluded dependency member'):
            stage.source_inputs(release)

    def test_signing_input_refuses_top_level_vite_caches_even_with_fresh_inventory(self):
        from types import SimpleNamespace
        import installer_release_freeze as stage
        release = self.release(SimpleNamespace(check_source=lambda *args: None))
        source = Path(__file__).resolve().parents[1]
        release.inputs['sourceCheckout'] = str(source)
        qualified = self.workspace/release.inputs['qualifiedRuntime']
        for field in ('frontendHelper', 'aiRuntimeLock'):
            path = self.workspace/release.inputs[field]
            path.parent.mkdir(parents=True)
            path.touch()
        deps = qualified/'node_modules'
        for name in ('vite', '.vite-extra', '.vite-temp2', 'another/.vite'):
            (deps/name).mkdir(parents=True)
        manifest = qualified.parent/'release-inventory.json'

        def inspect(reason):
            stage.desktop.write_release_inventory(qualified, manifest)
            release.inputs['qualifiedInventorySha256'] = command.measure(manifest)
            with self.assertRaisesRegex(ValueError, reason):
                stage.source_inputs(release)

        # Ordinary dependencies must pass this check and reach the next missing input.
        inspect('qualified recovery observer')
        for name in ('.vite', '.vite-temp', '.ViTe', '.VITE-TEMP'):
            with self.subTest(name=name):
                # Exercise both a populated dependency cache and an empty temp directory.
                cache = deps/name
                cache.mkdir()
                if name.lower() == '.vite':
                    (cache/'deps').mkdir()
                    (cache/'deps'/'_metadata.json').write_text('synthetic')
                try:
                    inspect('Vite cache')
                    self.assertTrue(cache.is_dir())
                finally:
                    shutil.rmtree(cache)

    def test_source_admission_requires_source_named_private_observer(self):
        from types import SimpleNamespace
        import installer_release_freeze as stage
        release = self.release(SimpleNamespace(check_source=lambda *args: None))
        source = self.workspace/'checkout'
        helper = source/'server/native/coding-check-helper.c'
        helper.parent.mkdir(parents=True)
        helper.write_bytes(b'current observer source')
        release.inputs['sourceCheckout'] = str(source)
        qualified = self.workspace/release.inputs['qualifiedRuntime']
        for field in ('frontendHelper', 'aiRuntimeLock'):
            path = self.workspace/release.inputs[field]
            path.parent.mkdir(parents=True)
            path.touch()
        (qualified/'runtime/python').mkdir(parents=True)
        observer = qualified/'.zeroos-runtime'/('coding-recovery-observer-'+command.measure(helper))
        observer.parent.mkdir()
        other = observer.with_name('coding-recovery-observer-'+'0'*64)
        other.write_bytes(b'stale helper')
        other.chmod(0o700)
        manifest = qualified.parent/'release-inventory.json'
        for variant in ('missing', 'symlink', 'directory', 'wrong mode'):
            with self.subTest(variant=variant):
                if variant == 'symlink':
                    observer.symlink_to(other.name)
                    os.lchmod(observer, 0o700)
                elif variant == 'directory':
                    observer.unlink()
                    observer.mkdir(mode=0o700)
                elif variant == 'wrong mode':
                    observer.rmdir()
                    observer.write_bytes(b'current helper')
                    observer.chmod(0o755)
                stage.desktop.write_release_inventory(qualified, manifest)
                release.inputs['qualifiedInventorySha256'] = command.measure(manifest)
                with self.assertRaisesRegex(ValueError, 'qualified recovery observer'):
                    stage.source_inputs(release)

    def test_approved_rows_survive_the_copy_and_anchor_the_frontend(self):
        import shutil
        from types import SimpleNamespace
        import installer_release_freeze as stage
        from installer_owned_sign_release import seal_roles
        from rollback_kit import encoded, inventory, inventory_digest
        release=self.release(SimpleNamespace(check_source=lambda *args:None))
        root=release.workspace/release.inputs['qualifiedRuntime']
        python=root/'runtime/python'
        framework=python/stage.FRAMEWORK
        for leaf in [framework/n for n in stage.RELEASE_NATIVE]+[python/'bin/zeroos-python',
                root/'native/frontend/zeroos-frontend',root/'observer']:
            leaf.parent.mkdir(parents=True,exist_ok=True)
            leaf.write_bytes(b'original')
        lock=release.workspace/release.inputs['aiRuntimeLock']
        lock.parent.mkdir()
        lock.write_bytes(b'AI lock')
        source = Path(__file__).resolve().parents[1]
        release.inputs['sourceCheckout'] = str(source)
        observer = root/'.zeroos-runtime'/('coding-recovery-observer-'+command.measure(source/'server/native/coding-check-helper.c'))
        observer.parent.mkdir()
        observer.write_bytes(b'approved observer')
        observer.chmod(0o700)
        rows=inventory(root)
        manifest=root.parent/'release-inventory.json'
        stage.desktop.write_release_inventory(root,manifest)
        proof=manifest.read_bytes()
        release.inputs.update(qualifiedInventorySha256=sha256(proof).hexdigest(),aiRuntimeLockSha256=command.measure(lock))
        release.inputs['releaseProfile'].update(frontendDigest='1'*64,frontendHelperSha256='2'*64)
        with patch.dict(release.inputs, qualifiedInventorySha256='f'*64), self.assertRaisesRegex(ValueError,'differs from its approval'):
            stage.source_inputs(release)
        for changes,reason in [({'digest':'3'*64},'complete qualification tree'),
                               ({'dependencyPrivacyScan':{}},'plain release inventory')]:
            invalid=encoded({**json.loads(proof),**changes})
            manifest.write_bytes(invalid)
            with patch.dict(release.inputs, qualifiedInventorySha256=sha256(invalid).hexdigest()), self.assertRaisesRegex(ValueError,reason):
                stage.source_inputs(release)
        manifest.write_bytes(proof)
        self.assertEqual(stage.PRE_SIGN_PIN, 'bb895d8e38acfa766aba71db04724d6aef821f4fa85ea3e8474ec68e1d0c9a34')
        with self.assertRaisesRegex(ValueError, 'approved Python subtree is not the selected pre-sign projection'):
            stage.source_inputs(release)
        with patch.object(stage,'PRE_SIGN_PIN',inventory_digest(inventory(python))), \
                patch.object(stage.desktop,'verify_qualified'),patch.object(stage.desktop,'verify_product_source'), \
                patch.object(stage,'load_roles'):
            admitted=stage.source_inputs(release)
            self.assertEqual(admitted[2]['frontendDigest'],release.inputs['frontendDigest'])
            self.assertEqual(admitted[2]['frontendHelperSha256'],release.inputs['frontendHelperSha256'])
            (root/'observer').write_bytes(b'tampered after admission')
            with self.assertRaises(ValueError):
                stage.source_inputs(release)
        previous=self.workspace/'stage-2-leaves'
        shutil.copytree(python,previous/'runtime/python')
        for path,role in seal_roles().items():
            leaf=previous/path
            if role=='directory':leaf.mkdir(parents=True)
            else:leaf.write_bytes(b'seal')
        signed=inventory(previous)
        native={('runtime/python/'+stage.FRAMEWORK.as_posix()+'/'+n) for n in stage.RELEASE_NATIVE}
        members={r['path']:dict(preSHA256=r['sha256'],postSHA256=r['sha256'],bytes=r['bytes'],
                     cdhash='3'*40,team=TEAM) for r in signed if r['path'] in native}
        observed=dict(members=members,binding={},generated=[r for r in signed if r['path'] in seal_roles()])
        with patch.object(stage,'source_inputs',return_value=admitted),patch.object(stage,'observe_signed_rows',return_value=observed):
            for attempt,receipt in enumerate((observed,{})):
                if attempt:
                    (root/'observer').write_bytes(b'original')
                work=self.workspace/str(attempt)
                work.mkdir()
                with self.assertRaisesRegex(ValueError,'Signed member' if attempt else 'approved transformation'):
                    stage.project_qualified(release,previous,work,{'python':receipt})

    def test_dependency_image_check_refuses_changed_mounted_metadata(self):
        from types import SimpleNamespace
        import installer_release_freeze as stage
        from rollback_kit import inventory
        q=self.workspace/'approved'
        (q/'runtime').mkdir(parents=True)
        (q/'node_modules').mkdir()
        # Match the 0755 staging root regardless of the test process umask.
        # Otherwise the fixture fails before observing either metadata mutation.
        q.chmod(0o755)
        rows=inventory(q)
        raw=stage.desktop.release_inventory_bytes(rows)
        (self.workspace/'release-inventory.json').write_bytes(raw)
        work=self.workspace/'work'
        work.mkdir()
        def fake_image(*argv):
            Path(argv[-1]).write_bytes(b'synthetic mounted boundary')
        release=SimpleNamespace(workspace=self.workspace,tools=SimpleNamespace(_run=fake_image),
            inputs={'qualifiedRuntime':'approved','qualifiedInventorySha256':sha256(raw).hexdigest()})
        original=[0o755,os.getuid(),os.getgid(),0,1,None,[]]
        def inspect(*args,build_observer,**kwargs):
            build_observer('.',-1,None)
            build_observer('runtime',-1,None)
        root_readback=original.copy()
        root_readback[2]+=1
        root_readback[4]+=1
        bad=original.copy()
        bad[3]=1
        for label,readbacks,count in [('root flags',[bad,original],1),('child flags',[root_readback,bad],2)]:
            scan_work=work/label
            scan_work.mkdir()
            with self.subTest(label=label), patch.object(stage,'load_roles',return_value=({}, {}, {'.':original,'runtime':original})), \
                    patch('installer_release_image.inspect_final_members',side_effect=inspect), \
                    patch('installer_checkpoint_walk._Native.metadata',side_effect=readbacks) as metadata, \
                    patch.object(stage.desktop,'release_inventory_bytes',side_effect=AssertionError('accepted changed mounted metadata')):
                with self.assertRaisesRegex(ValueError,'metadata exceeds'):
                    stage.check_dependencies(release,q,rows,{'generated':[]},scan_work)
                self.assertEqual(metadata.call_count,count)

    def test_image_metadata_checks_flags_and_xattrs_of_original_rows(self):
        from installer_release_freeze import verify_projected_metadata
        original=[0o644,501,20,0,123,None,[]]
        allowed=original.copy()
        allowed[2]=0
        verify_projected_metadata('runtime/leaf','file',original,allowed)
        for index,value in ((0,0o777),(3,1),(4,321),(6,[['fixture','1'*64]])):
            bad=allowed.copy()
            bad[index]=value
            with self.assertRaises(ValueError):
                verify_projected_metadata('runtime/leaf','file',original,bad)

    def test_signed_native_closure_requires_every_shipped_member_and_exact_pin(self):
        from installer_release_native import verify_native_closure
        from rollback_kit import inventory
        import desktop_release as desktop
        for path in ('native/zer0/helper/zer0-key-helper','native/zer0/helper/helper-pin.json'):
            self.assertTrue(desktop.excluded_from_runtime(path))
            self.assertFalse(desktop.excluded_from_runtime(path,source_helper_only=False))
        leaf=self.workspace/'leaf'
        leaf.write_bytes(bytes.fromhex('cffaedfe')+b'fixture')
        pin=command.measure(leaf)
        receipt=dict(native={'leaf':dict(sha256=pin)},python={'members':{}},compiled={},aiMembers={})
        verify_native_closure(self.workspace,inventory(self.workspace),receipt)
        extra=self.workspace/'extra-native'
        extra.write_bytes(leaf.read_bytes())
        with self.assertRaisesRegex(ValueError,'Final native closure'):
            verify_native_closure(self.workspace,inventory(self.workspace),receipt)
        extra.unlink()
        leaf.write_bytes(leaf.read_bytes()+b'changed')
        with self.assertRaises(ValueError):
            verify_native_closure(self.workspace,inventory(self.workspace),receipt)
        leaf.rename(self.workspace/'unexpected')
        with self.assertRaises(ValueError):
            verify_native_closure(self.workspace,inventory(self.workspace),receipt)

    def test_native_slots_bind_git_templates_and_only_one_esbuild_member(self):
        import installer_release_native as native
        from rollback_kit import inventory
        root=self.workspace
        def put(name,data):
            p=root/name
            p.parent.mkdir(parents=True,exist_ok=True)
            p.write_bytes(data)
        for path,data in ((native.NODE,b'original node'),(native.ARCHIVE,b'original archive'),
                          (native.ESBUILD,b'original esbuild'),(native.PACKAGE+'/notice',b'notice')):
            put(path,data)
        pin=lambda name:command.measure(root/name)
        node=pin(native.NODE)
        esbuild=pin(native.ESBUILD)
        pkg=native.package_digest(inventory(root))
        with patch.object(native,'NODE_INPUT',node),patch.object(native,'ESBUILD_INPUT',esbuild),patch.object(native,'PACKAGE_INPUT',pkg):
            put(native.CONSTANTS,native.constants(node,esbuild,pkg))
            put(native.MANIFEST,json.dumps(dict(sha256=node)).encode())
            put(native.ARCHIVE_LOCK,json.dumps(dict(helperSha256=pin(native.ARCHIVE))).encode())
            before=inventory(root)
            for path in (native.NODE,native.ARCHIVE,native.ESBUILD):
                put(path,(root/path).read_bytes()+b'synthetic signature')
            final=inventory(root)
            for key in ('NODE_INPUT','ESBUILD_INPUT','PACKAGE_INPUT'):
                with self.subTest(supplier=key),patch.object(native,key,'0'*64),self.assertRaisesRegex(ValueError,'Supplier Node or esbuild'):
                    native.derived_slots(root,before,final)
            slots=native.derived_slots(root,before,final)
            self.assertEqual(set(slots),{native.CONSTANTS,native.MANIFEST,native.ARCHIVE_LOCK})
            self.assertEqual(slots[native.CONSTANTS],native.constants(pin(native.NODE),pin(native.ESBUILD),native.package_digest(final)))
            self.assertEqual(json.loads(slots[native.ARCHIVE_LOCK])['helperSha256'],pin(native.ARCHIVE))
            put(native.PACKAGE+'/notice',b'swapped')
            with self.assertRaises(ValueError):
                native.derived_slots(root,before,inventory(root))
            put(native.CONSTANTS,b'substituted template')
            with self.assertRaises(ValueError):
                native.derived_slots(root,before,final)

    def test_node_supplier_entitlements_are_exact_and_debug_entitlement_removed(self):
        import installer_release_native as native
        import plistlib
        from unittest.mock import Mock
        tools=Mock()
        tools._run.side_effect=[b'',plistlib.dumps(native.SUPPLIER_ENTITLEMENTS)]
        with patch.object(native,'native_pin',return_value=(native.NODE_INPUT,1)):
            ent=native.node_entitlements(self.workspace/'node',tools)
            self.assertEqual(ent,{k:v for k,v in native.SUPPLIER_ENTITLEMENTS.items() if k!=native.GET_TASK})
            self.assertIn('HX7739G8FX',tools._run.call_args_list[0].args[-2])
            tools._run.side_effect=[b'',plistlib.dumps({**native.SUPPLIER_ENTITLEMENTS,'unexpected':True})]
            with self.assertRaises(ValueError):
                native.node_entitlements(self.workspace/'node',tools)
        with patch.object(native,'native_pin',return_value=('0'*64,1)),self.assertRaises(ValueError):
            native.node_entitlements(self.workspace/'node',tools)

    def test_signed_native_plan_and_overlay_reject_receipt_and_tree_changes(self):
        import shutil
        from types import SimpleNamespace
        from unittest.mock import Mock
        import installer_release_native as native
        from rollback_kit import inventory
        base=self.workspace/'base'
        previous=self.workspace/'stage2'
        helper='native/frontend/zeroos-frontend'
        wanted=(native.NODE,native.ESBUILD,native.ARCHIVE,helper)
        notice = base/native.P3_NOTICE_PATH
        notice.parent.mkdir(parents=True)
        notice.write_bytes((Path(__file__).resolve().parents[1]/native.P3_NOTICE_PATH).read_bytes())
        notice.chmod(0o644)
        for name in wanted:
            file=base/name
            file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(bytes.fromhex('cffaedfe')+name.encode())
        (base/'ordinary').write_bytes(b'original')
        (base/'frontend-service.json').write_text(json.dumps({'helperSha256':command.measure(base/helper)}))
        rows=inventory(base)
        with self.assertRaisesRegex(ValueError,'Required native'):
            native.native_plan(base,[row for row in rows if row['path']!=native.ARCHIVE])
        self.assertNotIn(native.P3_NOTICE_PATH, native.native_plan(base, rows))
        with self.assertRaisesRegex(ValueError, 'P3 supplier notice'):
            native.native_plan(base,[dict(row,sha256='0'*64) if row['path']==native.P3_NOTICE_PATH else row for row in rows])
        release=SimpleNamespace(inputs={**inputs(),'sourceCheckout':str(base)},tools=Mock())
        def sign(path,*args,**kwargs):
            path.write_bytes(path.read_bytes()+b'synthetic signed')
            return dict(team=release.inputs['expected'].team,sha256=command.measure(path),cdhash='c'*40)
        release.tools.sign_runtime_leaf.side_effect=sign
        with patch.object(native,'node_entitlements',return_value={'sample':True}),patch(
                'installer_release_freeze.sign_runtime_leaf',side_effect=lambda tools,path,*args,**kwargs:sign(path)):
            evidence=native.sign_qualified(release,base,rows,previous)
        self.assertEqual(set(evidence),set(wanted))
        def bad_sign(path,*args,**kwargs):
            result=sign(path)
            return {**result,'team':'OTHERTEAM0'}
        release.tools.sign_runtime_leaf.side_effect=bad_sign
        with patch.object(native,'node_entitlements',return_value={}),patch(
                'installer_release_freeze.sign_runtime_leaf',side_effect=lambda tools,path,*args,**kwargs:bad_sign(path)),self.assertRaisesRegex(
                ValueError,'Final native identity'):
            native.sign_qualified(release,base,rows,self.workspace/'refused-signature')
        with self.assertRaisesRegex(ValueError,'member bytes differ'):
            altered=[{**row,'sha256':'0'*64} if row['path']==native.NODE else row for row in rows]
            native.native_plan(base,altered)
        codehash='installed_controller_handoff.code_directory_hash'
        for i,case in enumerate(('ok','missing','extra','team','preSHA256','sha256','bytes','cdhash','nonplan')):
            with self.subTest(case=case):
                copy=self.workspace/str(i)
                shutil.copytree(base,copy)
                record={key:dict(value) for key,value in evidence.items()}
                if case=='missing':
                    del record[helper]
                elif case=='extra':
                    record['unexpected']=record[helper]
                elif case not in ('ok','nonplan'):
                    record[helper][case]=0 if case=='bytes' else '0'*len(record[helper][case])
                def generate(*args):
                    if case=='nonplan':
                        (copy/'ordinary').write_bytes(b'changed')
                    return {}
                with patch(codehash,return_value='c'*40),patch.object(native,'derived_slots',side_effect=generate):
                    if case=='ok':
                        actual,_=native.overlay(release,base,copy,rows,previous,record)
                        self.assertEqual(actual,inventory(copy))
                    else:
                        with self.assertRaisesRegex(ValueError,'native plan|custody receipt|non-plan qualified row'):
                            native.overlay(release,base,copy,rows,previous,record)

    def test_signed_leaf_rejects_entitlement_readback_for_node_and_other_leaves(self):
        from unittest.mock import Mock
        from types import SimpleNamespace
        import plistlib
        import installer_release_freeze as freeze
        leaf=self.workspace/'leaf'
        leaf.write_bytes(b'bytes')
        for wanted in (None,{'com.apple.security.cs.allow-jit':True}):
            tools=Mock()
            tools._run.side_effect=lambda *args: plistlib.dumps({'unexpected':True}) if '--display' in args else b''
            display=SimpleNamespace(stderr=b'CodeDirectory v=20500 flags=0x10000(runtime)\nTimestamp=fixture\n')
            with self.subTest(wanted=wanted),patch.object(freeze,'sign_code'),patch.object(
                    freeze.subprocess,'run',return_value=display),self.assertRaisesRegex(ValueError,'entitlements'):
                freeze.sign_runtime_leaf(tools,leaf,inputs(),entitlements=wanted)

    def test_assembly_accepts_only_exact_generated_slots_and_final_product_digest(self):
        import desktop_release as desktop
        import installer_release_native as native
        source=self.workspace/'source'
        qualified=self.workspace/'qualified'
        hashes={}
        slots={}
        for name in (native.CONSTANTS,native.MANIFEST,native.ARCHIVE_LOCK):
            for root,data in ((source,b'source'),(qualified,b'generated')):
                path=root/name
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(data)
            hashes[name]=command.measure(source/name)
            slots[name]=b'generated'
        projected=desktop.source_inventory_digest({k:native.digest(v) for k,v in slots.items()})
        profile=dict(releaseID='synthetic',productInventorySha256=projected)
        for case in ('fourth','qualified','template','final','ok'):
            with self.subTest(case=case):
                values=dict(slots)
                before=dict(hashes)
                final=dict(profile)
                if case=='fourth':values['fourth']=b'forbidden'
                if case=='qualified':values[native.CONSTANTS]=b'other'
                if case=='template':before[native.MANIFEST]='0'*64
                if case=='final':final['productInventorySha256']='1'*64
                with patch.object(desktop,'validate_profile',side_effect=lambda x:x),patch.object(
                        desktop,'verify_product_source',return_value=before),patch.object(
                        desktop,'validate_p3_package_input',side_effect=RuntimeError('past generated checks')):
                    expected={'fourth':'Unexpected generated','qualified':'generated slot differs',
                              'template':'generated slot differs','final':'projected product pins','ok':'past generated checks'}
                    with self.assertRaisesRegex(RuntimeError if case=='ok' else ValueError,expected[case]):
                        desktop.assemble_release(source,qualified,source,self.workspace/'out','synthetic',
                                                 profile=final,generated=(profile,values))

    def test_runtime_inputs_are_private_workspace_members_and_anchors_are_exact(self):
        for key in ('qualifiedRuntime','frontendHelper','aiRuntimeLock'):
            for path in ('../outside', '/outside','.', 'a/../b'):
                with self.subTest(key=key,path=path), self.assertRaises(command.Stop):
                    inputs(**{key:path})
        for key in ('qualifiedInventorySha256','frontendHelperSha256','frontendDigest','aiRuntimeLockSha256'):
            with self.subTest(key=key), self.assertRaises(command.Stop):
                inputs(**{key:'invalid'})

    def frozen_fixture(self, floor_delta=0, kept=b'kept signed 205-A key helper'):
        """205 X32: the reviewed plan, the prior release's matched manifest and its kept helper bytes."""
        import runpy
        import installer_official_helper_pin as helper
        import installer_s4_emitter as emitter
        import key_helper_pin
        case = runpy.run_path(str(Path(__file__).with_name('installer-s4-emitter.test.py')))['BuildTests']()
        case.setUp()
        self.addCleanup(case.doCleanups)
        (self.workspace/'s4-plan.json').write_bytes(emitter.encoded(case.plan))
        (self.workspace/command.KEPT_HELPER_NAME).write_bytes(kept)
        digest = sha256(kept).hexdigest()
        lock = helper.canonical_lock(digest, 4, case.plan['minimumPeerBuild']+floor_delta)
        pin = {'schema': 2, 'kind': 'developer-id', 'role': 'helper', 'team': case.expected.team,
               'identifier': key_helper_pin.IDENTIFIER, 'helperVersion': 4, 'arch': 'arm64', 'size': len(kept),
               'sha256': digest, 'cdhash': 'c'*40, 'codeDirectoryFlags': key_helper_pin.REQUIRED_FLAGS,
               'componentLockSHA256': sha256(lock).hexdigest()}
        # B6c-6: the release checkout is a Git checkout. 205-A's source commit comes from the prior signed matched
        # manifest (productSourceCommit) and the command reads that helper tree itself; no digest is supplied.
        self.checkout = self.workspace.parent/'helper-checkout'
        helper_source = self.checkout/'native/zer0-key-helper'
        self.allow_git()
        if not helper_source.exists():
            (helper_source/'v4').mkdir(parents=True)
            (helper_source/'KeyHelperPolicy.swift').write_bytes(b'// 205-A helper policy\n')
            (helper_source/'v4/main.swift').write_bytes(b'// 205-A helper entry\n')
            (self.checkout/'README.md').write_bytes(b'outside the helper tree\n')
            git(self.checkout, 'init', '-q')
            git(self.checkout, 'add', '--all')
            git(self.checkout, 'commit', '-q', '-m', '205-A')
        self.head = git(self.checkout, 'rev-parse', 'HEAD')
        manifest = emitter.encoded({'schema': 1, 'productSourceCommit': self.head,
                                    'productionSigning': {'team': case.expected.team, 'keyHelper': pin, 'minimumEngine': 2}})
        (self.workspace/command.PRIOR_MANIFEST_NAME).write_bytes(manifest)
        frozen = {'mode': 'frozen', 'priorMatchedManifestSha256': sha256(manifest).hexdigest(), 'keptHelperSha256': digest}
        return case, pin, frozen

    def allow_git(self):
        """Only /usr/bin/git may run (the release command reads the helper tree from Git); every other tool stays refused."""
        def run(argv, *args, **kwargs):
            if list(argv[:1]) != ['/usr/bin/git']:
                raise AssertionError('no real tool may run')
            return REAL_RUN(argv, *args, **kwargs)
        guard = patch.object(subprocess, 'run', side_effect=run)
        guard.start()
        self.addCleanup(guard.stop)

    def frozen_release(self, tools, case, mode, source=None):
        value = inputs(s4PlanDigest=sha256((self.workspace/'s4-plan.json').read_bytes()).hexdigest(),
                       signing=signing(case.expected.team), helperRelease=mode, sourceCheckout=str(self.checkout),
                       source=source or git(self.checkout, 'rev-parse', 'HEAD'), **case.checkpoint)
        return command.Release(self.workspace, value, tools)

    class FrozenTools(FakeTools):
        placed = None

        def runtime_inputs(self, release):
            self.calls.append('runtime_inputs')
            return ()

        def runtime_leaves(self, release, out, admitted):
            return {'test': True}

        def build_helper(self, plan, **options):
            self.calls.append('build_helper')
            return {'built': True}

        def place_frozen_helper(self, plan, *, raw, viewer, signing):
            self.calls.append(('place', raw, plan['minimumPeerBuild']))
            return self.placed

        def sign_python(self, *args):
            self.calls.append('sign_python')

        def bundle_control(self, *args):
            return '7'*64

    def test_frozen_helper_ships_the_kept_prior_bytes_and_first_still_builds(self):
        case, pin, frozen = self.frozen_fixture()
        kept = (self.workspace/command.KEPT_HELPER_NAME).read_bytes()
        tools = self.FrozenTools()
        tools.placed = dict(pin)
        evidence = command._leaves_stage(self.frozen_release(tools, case, frozen), None, self.workspace/'stage-2-frozen')
        self.assertEqual(evidence['helper'], pin)
        self.assertEqual(tools.calls, ['runtime_inputs', ('place', kept, case.plan['minimumPeerBuild']), 'sign_python'])
        # 205-A: the first release builds its helper normally and records that pin (stage 4 seals it as
        # productionSigning.keyHelper, installer-stage4-apps); no prior manifest or kept helper is read.
        first = self.FrozenTools()
        evidence = command._leaves_stage(self.frozen_release(first, case, {'mode': 'first'}), None,
                                         self.workspace/'stage-2-first')
        self.assertEqual(evidence['helper'], {'built': True})
        self.assertEqual(first.calls, ['runtime_inputs', 'build_helper', 'sign_python'])

    def test_frozen_helper_refuses_a_different_pin_or_floor_before_signing(self):
        case, pin, frozen = self.frozen_fixture()
        original = (self.workspace/command.KEPT_HELPER_NAME).read_bytes()
        other = b'a rebuilt helper with another cdhash'
        cases = []
        # The kept bytes are approved but are not the prior release's helper.
        cases.append(('kept', {**frozen, 'keptHelperSha256': sha256(other).hexdigest()}, other, None,
                      'not the prior release'))
        # The placed helper measures to another pin (for example another cdhash): refused before Python is signed.
        cases.append(('placed', frozen, None, {**pin, 'cdhash': 'd'*40}, 'placed key helper differs'))
        for name, mode, kept, placed, message in cases:
            with self.subTest(name=name):
                if kept is not None:
                    (self.workspace/command.KEPT_HELPER_NAME).write_bytes(kept)
                tools = self.FrozenTools()
                tools.placed = placed
                with self.assertRaisesRegex(command.Stop, message):
                    command._leaves_stage(self.frozen_release(tools, case, mode), None, self.workspace/('stage-2-'+name))
                self.assertNotIn('sign_python', tools.calls)
                self.assertNotIn('build_helper', tools.calls)
                if name == 'kept':
                    self.assertEqual(tools.calls, [])
                    (self.workspace/command.KEPT_HELPER_NAME).write_bytes(original)
        # The plan moves minimumPeerBuild away from the prior release's floor: refused before any helper work.
        case, pin, frozen = self.frozen_fixture(floor_delta=-1)
        tools = self.FrozenTools()
        tools.placed = pin
        with self.assertRaisesRegex(command.Stop, 'minimumPeerBuild'):
            command._leaves_stage(self.frozen_release(tools, case, frozen), None, self.workspace/'stage-2-floor')
        self.assertEqual(tools.calls, [])

    def test_a_changed_helper_source_tree_is_refused_from_205_b_on(self):
        # B6-F5, B6c-6: after 205-A the helper source must stay the source of the frozen bytes. The command reads
        # 205-A's helper tree from Git itself (the commit named by the prior signed manifest) and compares the release
        # checkout's tree file by file; a change, a stray file, a link or a linked folder is refused before any helper
        # work or signing. 205-A ('first') is held to its own release commit the same way (no stray files).
        case, pin, frozen = self.frozen_fixture()
        source = self.checkout/'native/zer0-key-helper'
        a = self.head
        policy = source/'KeyHelperPolicy.swift'
        original = policy.read_bytes()

        def changed():
            policy.write_bytes(original+b'// a later helper fix\n')

        def added():
            (source/'v4/Extra.swift').write_bytes(b'// new\n')

        def finder():
            (source/'.DS_Store').write_bytes(b'Bud1')

        def renamed():
            policy.rename(source/'KeyHelperPolicy2.swift')

        def linked():
            (source/'v4/link.swift').symlink_to('main.swift')

        def root_linked():
            shutil.move(str(source), str(self.checkout/'native/elsewhere'))
            source.symlink_to('elsewhere', target_is_directory=True)

        def restore():
            if not os.path.lexists(source) and not os.path.lexists(self.checkout/'native/elsewhere'):
                return
            if source.is_symlink():
                source.unlink()
                shutil.move(str(self.checkout/'native/elsewhere'), str(source))
            for extra in ('v4/Extra.swift', 'v4/link.swift', 'KeyHelperPolicy2.swift', '.DS_Store'):
                if os.path.lexists(source/extra):
                    (source/extra).unlink()
            policy.write_bytes(original)
        self.addCleanup(restore)
        changes = (('changed', changed, 'key helper source differs from %s'),
                   ('added', added, 'Stray files in native/zer0-key-helper that are not in %s: v4/Extra.swift'),
                   ('finder', finder, 'Stray files in native/zer0-key-helper that are not in %s: .DS_Store'),
                   ('renamed', renamed, 'Stray files in native/zer0-key-helper that are not in %s: KeyHelperPolicy2.swift'),
                   ('linked', linked, 'key helper source differs from %s'),
                   ('root-linked', root_linked, 'key helper source differs from %s'))
        for mode, label in ((frozen, '205-A'), ({'mode': 'first'}, 'the release commit')):
            for name, change, message in changes:
                with self.subTest(mode=mode['mode'], change=name):
                    change()
                    tools = self.FrozenTools()
                    tools.placed = dict(pin)
                    out = self.workspace/('stage-2-source-'+mode['mode']+'-'+name)
                    with self.assertRaisesRegex(command.Stop, re.escape(message % label)):
                        command._leaves_stage(self.frozen_release(tools, case, mode, source=a), None, out)
                    self.assertEqual(tools.calls, [])
                    self.assertFalse(os.path.lexists(out))
                    restore()
        # A committed helper change in the 205-B source is refused too; a change outside the helper is not.
        changed()
        git(self.checkout, 'commit', '-q', '-am', '205-B changes the helper')
        b = git(self.checkout, 'rev-parse', 'HEAD')
        with self.assertRaisesRegex(command.Stop, 'key helper source differs from 205-A'):
            command._leaves_stage(self.frozen_release(self.FrozenTools(), case, frozen, source=b), None,
                                  self.workspace/'stage-2-source-committed')
        git(self.checkout, 'checkout', '-q', a)
        (self.checkout/'README.md').write_bytes(b'205-B text outside the helper\n')
        git(self.checkout, 'commit', '-q', '-am', '205-B outside the helper')
        outside = git(self.checkout, 'rev-parse', 'HEAD')
        tools = self.FrozenTools()
        tools.placed = dict(pin)
        command._leaves_stage(self.frozen_release(tools, case, frozen, source=outside), None,
                              self.workspace/'stage-2-source-ok')
        self.assertEqual(tools.calls[-1], 'sign_python')
        tools = self.FrozenTools()
        command._leaves_stage(self.frozen_release(tools, case, {'mode': 'first'}, source=outside), None,
                              self.workspace/'stage-2-source-first')
        self.assertEqual(tools.calls, ['runtime_inputs', 'build_helper', 'sign_python'])
        # 205-A's commit must be in the release checkout's history, and must be a plain commit id.
        manifest = self.workspace/command.PRIOR_MANIFEST_NAME
        approved = manifest.read_bytes()
        self.addCleanup(manifest.write_bytes, approved)
        import installer_s4_emitter as emitter
        for commit, message in (('f'*40, 'is not in the release checkout history'),
                                ('--output=/tmp/x', 'no 205-A source commit'), (None, 'no 205-A source commit')):
            with self.subTest(commit=commit):
                value = json.loads(manifest.read_bytes())
                value['productSourceCommit'] = commit
                raw = emitter.encoded(value)
                manifest.write_bytes(raw)
                tools = self.FrozenTools()
                with self.assertRaisesRegex(command.Stop, message):
                    command._leaves_stage(self.frozen_release(tools, case, {**frozen, 'priorMatchedManifestSha256':
                                                                            sha256(raw).hexdigest()}, source=outside),
                                          None, self.workspace/'stage-2-source-commit')
                self.assertEqual(tools.calls, [])
        manifest.write_bytes(approved)
        # A checkout without the helper source tree is refused too.
        shutil.rmtree(source)
        with self.assertRaisesRegex(command.Stop, 'key helper source differs from 205-A'):
            command._leaves_stage(self.frozen_release(self.FrozenTools(), case, frozen, source=outside), None,
                                  self.workspace/'stage-2-source-missing')

    def test_frozen_helper_refuses_missing_or_unapproved_inputs(self):
        case, pin, frozen = self.frozen_fixture()
        manifest = self.workspace/command.PRIOR_MANIFEST_NAME
        kept = self.workspace/command.KEPT_HELPER_NAME
        original = manifest.read_bytes(), kept.read_bytes()
        import installer_s4_emitter as emitter
        no_pin = emitter.encoded({'schema': 1, 'productionSigning': {'team': case.expected.team}})
        bad_pin = emitter.encoded({'schema': 1, 'productionSigning': {'keyHelper': {**pin, 'team': 'OTHERTEAM1'}}})
        cases = [('manifest-missing', frozen, lambda: manifest.unlink(), 'needs'),
                 ('helper-missing', frozen, lambda: kept.unlink(), 'needs'),
                 ('manifest-digest', {**frozen, 'priorMatchedManifestSha256': '9'*64}, None, 'prior release manifest differs'),
                 ('helper-digest', {**frozen, 'keptHelperSha256': '9'*64}, None, 'kept signed key helper differs'),
                 ('no-pin', {**frozen, 'priorMatchedManifestSha256': sha256(no_pin).hexdigest()},
                  lambda: manifest.write_bytes(no_pin), 'no valid signed key helper pin'),
                 ('other-team', {**frozen, 'priorMatchedManifestSha256': sha256(bad_pin).hexdigest()},
                  lambda: manifest.write_bytes(bad_pin), 'no valid signed key helper pin')]
        for name, mode, change, message in cases:
            with self.subTest(name=name):
                manifest.write_bytes(original[0])
                kept.write_bytes(original[1])
                if change:
                    change()
                tools = self.FrozenTools()
                tools.placed = pin
                with self.assertRaisesRegex(command.Stop, message):
                    command._leaves_stage(self.frozen_release(tools, case, mode), None, self.workspace/('stage-2-'+name))
                self.assertEqual(tools.calls, [])
                self.assertFalse(os.path.lexists(self.workspace/('stage-2-'+name)))

    def test_stage_2_resume_uses_the_prepared_attempt(self):
        import runpy
        import installer_s4_emitter as emitter
        case = runpy.run_path(str(Path(__file__).with_name('installer-s4-emitter.test.py')))['BuildTests']()
        case.setUp()
        self.addCleanup(case.doCleanups)
        fields = dict(case.plan)
        del fields['attempt']
        template = self.workspace/'template.json'
        template.write_text(json.dumps(fields))
        plan_path = self.workspace/'s4-plan.json'
        digest = prepare_plan([str(template), str(plan_path)])
        raw = plan_path.read_bytes()
        plan = json.loads(raw)
        self.assertEqual(raw, emitter.encoded(plan))
        self.assertEqual(uuid.UUID(plan['attempt']).version, 4)
        self.assertEqual(digest, sha256(raw).hexdigest())
        with self.assertRaises(FileExistsError):
            prepare_plan([str(template), str(plan_path)])
        self.assertEqual(plan_path.read_bytes(), raw)

        class Tools(FakeTools):
            def runtime_inputs(self,release):
                return ()

            def runtime_leaves(self,release,out,admitted):
                return {'test':True}

            def build_helper(self, plan, **options):
                self.calls.append(options['attempt'])
                return {'sha256': '3'*64}

            def sign_python(self, *args):
                pass

            def bundle_control(self, *args):
                return '7'*64 if self.calls.count(plan['attempt']) > 1 else None

        tools = Tools()
        value = locked(write_engine_lock(self.workspace), s4PlanDigest=digest, signing=signing(case.expected.team),
                       **case.checkpoint)
        release = command.Release(self.workspace, value, tools)
        # The helper-source check has its own tests (B6c-6); this fixture checkout is not a Git checkout.
        source_check = patch.object(command, 'check_helper_source')
        source_check.start()
        self.addCleanup(source_check.stop)
        plan_path.write_bytes(raw + b' ')
        with self.assertRaisesRegex(command.Stop, 'differs from its approval'):
            command.run_stages(release, command.BRICKS, say=lambda line: None)
        self.assertEqual(tools.calls, ['check_source'])
        plan_path.write_bytes(raw)
        with self.assertRaisesRegex(command.Stop, 'bundle control'):
            command.run_stages(release, command.BRICKS, say=lambda line: None)
        self.assertEqual(release.journal.state()['completed'], 1)
        resumed = command.Release(self.workspace, value, tools)
        stages = list(command.BRICKS)
        def stop_after_stage_two(*args):
            raise command.Stop('end of stage two control')
        stages[2] = command.Brick(3,'runtime',stop_after_stage_two)
        with self.assertRaisesRegex(command.Stop,'end of stage two control'):
            command.run_stages(resumed, stages, say=lambda line: None)
        self.assertEqual(resumed.journal.state()['completed'], 2)
        self.assertEqual(tools.calls, ['check_source', plan['attempt'], plan['attempt']])

    def test_validated_ticket_binds_artifact_bytes_independently_of_tool_output(self):
        for kind in ('app', 'dmg'):
            with self.subTest(kind=kind):
                path = self.workspace / ('test.' + kind)
                member = path / 'Contents/CodeResources' if kind == 'app' else path
                member.parent.mkdir(parents=True, exist_ok=True)
                member.write_bytes(b'validated artifact with ticket')
                tools = command.AppleTools(self.workspace, {}, self.workspace)
                with patch.object(tools, '_run', side_effect=(b'object 0x1234', b'object 0x5678')) as run:
                    first = tools.ticket(path)
                    second = tools.ticket(path)
                self.assertEqual(first, second)
                self.assertEqual(first, command.measure(path))
                self.assertEqual(run.call_args.args,
                                 ('/usr/bin/xcrun', 'stapler', 'validate', str(path)))
                member.write_bytes(b'changed artifact with ticket')
                with patch.object(tools, '_run', return_value=b'object 0x1234'):
                    self.assertNotEqual(first, tools.ticket(path))
                with patch.object(tools, '_run', side_effect=ValueError('ticket refused')):
                    with self.assertRaisesRegex(ValueError, 'ticket refused'):
                        tools.ticket(path)

                with patch.object(tools, '_run', side_effect=lambda *a: member.write_bytes(b'changed during validation')):
                    with self.assertRaisesRegex(command.Stop, 'artifact changed during'):
                        tools.ticket(path)

    def test_outer_submission_reuses_the_recorded_zip_and_preserves_every_signed_member(self):
        import shutil
        from installer_issuer_runtime import ISSUER_APP,ISSUER_EXECUTABLE
        from installer_finder_delivery import CARRIER
        data = self.workspace/'stage-6-package'
        runtime = data/'releases/fixture'
        runtime.mkdir(parents=True)
        for app in ('zeroOS.app','ZER0.app'):
            info = data/app/'Contents/Info.plist'
            info.parent.mkdir(parents=True)
            info.write_bytes(b'fixture plist')
        entry = data/ISSUER_APP/ISSUER_EXECUTABLE
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b'fixture issuer')
        entry.chmod(0o755)
        (data/'release-inventory.json').write_bytes(b'{}')
        manifest = data/'installation-package.json'
        manifest.write_bytes(b'{}')
        manifest_pin = command.measure(manifest)
        record = self.workspace/'stage-6-package.evidence.json'
        record.write_bytes(command._canonical(dict(stage=6,name='package',manifestSHA256=manifest_pin)))
        class Tools(FakeTools):
            def stage_presenter(self,source,outer,**options):
                exe = outer/'Contents/MacOS/zeroos-installer'
                exe.parent.mkdir(parents=True)
                exe.write_bytes(b'fixture presenter')
                exe.chmod(0o755)
            def seal_delivery(self,bundle,role,inputs):
                self.calls.append('seal '+role)
            def verify_delivery(self,bundle,role,inputs,pin):
                assert pin == manifest_pin
                self.calls.append('verify '+role)
                if role=='carrier' and getattr(self,'alter_readback',False) and self.calls[-2]=='outer check':
                    (bundle/'Contents/Info.plist').write_bytes(b'changed during signature readback')
                return self.observed if role=='carrier' else None
            def pack_outer(self,outer,output):
                scratch = outer.parent.parent
                assert scratch.parent == Path('/private/tmp')
                assert scratch.stat().st_mode & 0o777 == 0o700
                assert output == data.parent/'stage-7-submitted.zip'
                self.source = data.parent/'fixture-packed'
                if not self.source.exists():
                    shutil.copytree(outer,self.source)
                output.write_bytes(command.measure(outer).encode())
            def unpack_outer(self,archive,destination):
                assert archive.read_bytes()==command.measure(self.source).encode()
                shutil.copytree(self.source,destination/'Install zeroOS.app')
            def check_outer(self,release,archive,digest,opened):
                self.calls.append('outer check')
                assert command.measure(archive)==digest and command.measure(opened)==command.measure(self.source)
                if self.refuse:
                    raise ValueError('outer ZIP structure refusal')
            def submit(self,path):
                self.calls.append('submit')
                return 'c9fcadde-dce8-4057-a0d3-be53ba3e449d'
            def staple(self,path):
                self.calls.append('outer staple')
                (path/'Contents/CodeResources').write_bytes(b'fixture Apple ticket')
            def ticket(self,path):
                return command.measure(path/'Contents/CodeResources')
        tools = Tools()
        tools.observed = "c"*40
        tools.refuse = True
        release = self.release(tools)
        release.journal.create()
        for stage in range(1,7):
            release.journal.complete(stage,release.journal.state()['output'],
                command.measure(data) if stage==6 else (sha256(command._recorded_inputs(release.inputs)).hexdigest() if stage==1 else 'a'*64),
                command.measure(record) if stage==6 else 'b'*64)
        out = self.workspace/'stage-7-outer'
        link = os.link

        def same_volume_link(source, destination, **kwargs):
            if destination == self.workspace/'stage-7-sealed.json':
                assert source.is_relative_to(self.workspace)
            return link(source, destination, **kwargs)

        with patch.object(os, 'link', same_volume_link):
            with self.assertRaisesRegex(ValueError,'structure refusal'):
                command._outer_stage(release,data,out)
        self.assertNotIn('submit',tools.calls)
        self.assertEqual(release.journal.state()['roles'],{})
        with patch.dict(release.inputs,outerRolePolicySha256='8'*64):
            with self.assertRaisesRegex(command.Stop,'stage 1 release input'):
                command._outer_stage(release,data,out)
        # Re-open the same receipt and refuse the retained ZIP on the submitting path too.
        release = self.release(tools)
        with self.assertRaisesRegex(ValueError,'structure refusal'):
            command._outer_stage(release,data,out)
        self.assertNotIn('submit',tools.calls)
        self.assertEqual(release.journal.state()['roles'],{})
        tools.refuse = False
        for invalid in (None,'g'*40):
            tools.observed=invalid
            with self.assertRaisesRegex(command.Stop,'signed carrier identity is missing'):
                command._outer_stage(release,data,out)
            self.assertNotIn('submit',tools.calls)
        tools.observed='c'*40
        tools.alter_readback=True
        with self.assertRaisesRegex(command.Stop,'checked outer ZIP changed'):
            command._outer_stage(release,data,out)
        self.assertNotIn('submit',tools.calls)
        tools.alter_readback=False
        tools.results = [None,'accepted']
        with self.assertRaisesRegex(command.Stop,'has not finished'):
            command._outer_stage(release,data,out)
        revision,body=release.journal.store.read()
        event=next(e for e in body['events'] if e[:2]==['pending',command.OUTER_ROLE])
        carrier_observation=event.pop()
        release.journal.store.publish(revision,body)
        with self.assertRaisesRegex(command.Stop,'submitted carrier identity is missing'):
            command._outer_stage(release,data,out)
        revision,body=release.journal.store.read()
        next(e for e in body['events'] if e[:2]==['pending',command.OUTER_ROLE]).append(carrier_observation)
        release.journal.store.publish(revision,body)
        tools.observed='d'*40
        with self.assertRaisesRegex(command.Stop,'stapled carrier identity differs'):
            command._outer_stage(release,data,out)
        self.assertEqual(release.journal.state()['roles'][command.OUTER_ROLE]['status'],'accepted')
        tools.observed=carrier_observation
        proof = command._outer_stage(release,data,out)
        repeated = command._outer_stage(release,data,out)
        self.assertEqual(proof,repeated)
        self.assertEqual(proof['carrierCDHash'],'c'*40)
        for value in (None, 'd'*40):
            tools.observed=value
            with self.assertRaises(command.Stop):
                command._outer_stage(release,data,out)
        tools.observed='c'*40
        self.assertEqual(proof['outerRolePolicySha256'],release.inputs['outerRolePolicySha256'])
        self.assertEqual(tools.calls.count('outer check'),6)
        self.assertLess(max(i for i,call in enumerate(tools.calls) if call=='outer check'),tools.calls.index('submit'))
        self.assertEqual(tools.calls.count('seal outer'),1)
        self.assertEqual(tools.calls.count('submit'),1)
        self.assertEqual(tools.calls.count('outer staple'),2)
        self.assertEqual(release.journal.state()['roles'][command.OUTER_ROLE]['status'],'validated')
        with self.assertRaises(ValueError):
            release.journal.complete(7,release.journal.state()['output'],'0'*64,'1'*64)
        carrier = out/'Install zeroOS.app/Contents/Resources/Installer'/CARRIER/'Contents/Info.plist'
        carrier.write_bytes(b'altered after stapling')
        with self.assertRaisesRegex(command.Stop,'stapled outer app differs'):
            command._outer_stage(release,data,out)

    def image_handoff(self, work, *, qualified_pin=None, ai_evidence=None):
        import runpy
        from rollback_kit import encoded, inventory
        from installer_signing_journal import StapleObservation
        scripts=Path(__file__).resolve().parent
        fixtures=runpy.run_path(str(scripts/'installer-image-build-inventory.test.py'))
        options=inputs()
        stage = work/'stage-7-outer'
        release = stage/'Install zeroOS.app/Contents/Resources/Installer/payload/releases'/options['releaseProfile']['releaseID']
        (release/'runtime').mkdir(parents=True)
        (release/'runtime/fixture').write_bytes(b'local sample')
        stage.chmod(0o755)
        proof = release/'qualified-input-inventory.json'
        obj = json.loads(fixtures['dependency_approval'](release)[0])
        ai = release/'ai-runtime'
        ai.mkdir()
        (ai/'sample_test.py').write_bytes(b'AI library')
        (ai/'sample_test.py').chmod(0o444)
        ai.chmod(0o555)
        self.addCleanup(ai.chmod, 0o755)
        ticket = stage/'Install zeroOS.app/Contents/CodeResources'
        code = release/'executable'
        code.write_bytes(b'code reference')
        ticket.write_bytes(b'ticket reference')
        notice = release/'NOTICE'
        source = release/'source.txt'
        archive = release/'package.zip'
        for path in (notice,source,archive):
            path.write_bytes(path.name.encode())
        (release/'current').symlink_to('source.txt')
        rows = inventory(stage)
        overall = work/'inventory.json'
        overall.write_bytes(encoded(rows))
        groups = {}
        fields = {}
        role_dir = work/'role-inputs'
        role_dir.mkdir()
        for row in rows:
            name = row['path']
            fields[name] = [row['mode'],0,0,0,0,None,[]]
            if name == '.':
                continue
            path = stage/name
            role = {ticket:'apple-signing-metadata',code:'signed-code',proof:'generated-release-data',
                    notice:'third-party-notice',source:'product-source',archive:'generated-release-data'}.get(path,'locked-dependency')
            kind = {'directory':'directory','symlink':'link','file':'binary'}[row['type']]
            if path==archive:
                kind='zip'
            groups.setdefault(role,[]).append(dict(path=name,type=kind,mode=row['mode'],sha256=row.get('sha256'),
                metadataSHA256=sha256(encoded(fields[name])).hexdigest()))
        refs = []
        for role,members in groups.items():
            nested = [dict(archive=m['path'],path=['data'],type='text',sha256='a'*64) for m in members if m['type']=='zip']
            raw = encoded(dict(version=1,kind=role,mounted=members,nested=nested))
            ref = sha256(raw).hexdigest()
            (role_dir/(ref+'.json')).write_bytes(raw)
            refs.append(ref)
        policy = encoded(dict(version=3,imageSHA256='1'*64,inputSHA256s=sorted(refs),identityPins=[],
            rootMetadataSHA256=sha256(encoded(fields['.'])).hexdigest()))
        (work/'image-role-policy.json').write_bytes(policy)
        (work/'image-role-metadata.json').write_bytes(encoded(fields))
        options.update(imageInventory=str(overall),imageInventorySha256=command.measure(overall),
                       imageRolePolicySha256=sha256(policy).hexdigest())
        from installer_release_image import preflight_image_policy
        preflight_image_policy(work,options)
        self.assertEqual(set(obj),{'schema','files','digest'})
        proof.write_bytes(encoded(obj))
        code.write_bytes(b'timestamped synthetic code')
        ticket.write_bytes(b'stapled ticket made in this sitting')
        evidence = work/'stage-3-runtime.evidence.json'
        if ai_evidence is None:
            ai_evidence = {'installedDigest': command.measure(ai)}
        evidence.write_bytes(encoded(dict(stage=3, name='runtime', **ai_evidence,
                                          qualifiedInventorySha256=qualified_pin or command.measure(proof))))
        tools = command.AppleTools(scripts.parent,options,work)
        final = command.measure(stage)
        role = command.OUTER_ROLE
        identifier = 'c9fcadde-dce8-4057-a0d3-be53ba3e449d'
        pin = sha256(b'synthetic archive').hexdigest()
        journal = command.Journal(command.ReceiptStore(work),command._journal_context(options,True),observe_staple=lambda r,i:
                StapleObservation(r,i,pin,final,'e'*64,'d'*64,'d'*64))
        journal.create()
        for n in range(1,7):
            journal.complete(n,journal.state()['output'],sha256(command._recorded_inputs(options)).hexdigest() if n==1 else 'a'*64,
                             command.measure(evidence) if n==3 else 'b'*64)
        journal.pending(role,io.BytesIO(b'synthetic archive'))
        journal.bind(role,pin,identifier)
        journal.result(role,pin,identifier,'accepted','f'*64)
        journal.staple(role,pin,final,'e'*64)
        journal.complete(7,journal.state()['output'],final,'e'*64)
        return tools,overall,evidence,proof

    def test_journaled_runtime_evidence_must_include_the_installed_digest(self):
        tools, *_ = self.image_handoff(self.workspace, ai_evidence={})
        with self.assertRaisesRegex(command.Stop, r'^Missing signed AI runtime evidence\.$'):
            tools._inventory()

    def test_journaled_runtime_digest_must_match_the_measured_stage_seven_tree(self):
        tools, *_ = self.image_handoff(self.workspace, ai_evidence={'installedDigest': '0'*64})
        with self.assertRaisesRegex(ValueError, 'differs from the signed tree'):
            tools._inventory()

    def test_imaging_requires_journaled_qualification_and_the_complete_stage_seven(self):
        tools,overall,evidence,proof=self.image_handoff(self.workspace)
        logical = tools._inventory()
        stage = tools.workspace/'stage-7-outer'
        for path in (proof.parent/'executable', stage/'Install zeroOS.app/Contents/CodeResources',proof):
            row = logical._rows[str(path.relative_to(stage))]
            self.assertEqual((row['sha256'],row['bytes']),(command.measure(path),path.stat().st_size))
            original = path.read_bytes()
            path.write_bytes(original+b'X')
            with self.assertRaisesRegex(command.Stop,'stage-7 output changed'):
                tools._inventory()
            path.write_bytes(original)
        self.assertEqual(logical._members,tools._inventory()._members)
        approval=sha256(command._recorded_inputs(tools.inputs)).hexdigest()
        for field in ('imageInventorySha256','imageRolePolicySha256'):
            self.assertIn(field,json.loads(command._recorded_inputs(tools.inputs)))
            with patch.dict(tools.inputs,{field:'0'*64}):
                self.assertNotEqual(sha256(command._recorded_inputs(tools.inputs)).hexdigest(),approval)
                with self.assertRaisesRegex(command.Stop,'release inputs differ'):
                    tools._inventory()
        for target in (overall,evidence,proof):
            with self.subTest(target=target.name):
                original=target.read_bytes()
                target.write_bytes(original+b' ')
                with self.assertRaises((ValueError,command.Stop)):
                    tools._inventory()
                target.write_bytes(original)
        for label,overrides in [('pin',dict(qualified_pin='0'*64))]:
            with self.subTest(case=label):
                work=self.workspace/label
                work.mkdir(mode=0o700)
                bad,*_=self.image_handoff(work,**overrides)
                with self.assertRaises(command.Stop):
                    bad._inventory()

    def test_image_projection_enforces_the_reviewed_roles_structure_and_sizes(self):
        from installer_release_image import journal_image_inventory, preflight_image_policy
        from rollback_kit import encoded, inventory, inventory_digest
        tools, overall, _, proof = self.image_handoff(self.workspace)
        options = tools.inputs
        rows = inventory(self.workspace/'stage-7-outer')
        approved = json.loads(overall.read_bytes())
        def project(observed):
            return journal_image_inventory(self.workspace,options,observed,inventory_digest(observed),
                                           proof.read_bytes(),command.measure(proof),command.measure(proof.parent/'ai-runtime'))
        def replace(rows, name, **changes):
            return [{**row,**changes} if row['path']==name else row for row in rows]
        for leaf in ('source.txt','runtime/fixture','NOTICE','package.zip'):
            name = next(row['path'] for row in rows if row['path'].endswith('/'+leaf))
            with self.subTest(path=leaf):
                changed = replace(approved,name,sha256='0'*64)
                overall.write_bytes(encoded(changed))
                with self.assertRaises(ValueError):
                    preflight_image_policy(self.workspace,{**options,'imageInventorySha256':command.measure(overall)})
                overall.write_bytes(encoded(approved))
                for edit in (dict(sha256='0'*64),dict(bytes=913)):
                    with self.assertRaises(ValueError):
                        project(replace(rows,name,**edit))
        target = next(row for row in rows if row['path'].endswith('/executable'))
        # Both modes are legal for ordinary files; the approved mode must still match.
        self.assertEqual(target['mode'],0o644)
        with self.assertRaises(ValueError):
            project(replace(rows,target['path'],mode=0o755))
        source = next(row for row in approved if row['path'].endswith('/source.txt'))
        self.assertEqual(source['mode'],0o644)
        overall.write_bytes(encoded(replace(approved,source['path'],mode=0o755)))
        with self.assertRaises(ValueError):
            preflight_image_policy(self.workspace,{**options,'imageInventorySha256':command.measure(overall)})
        overall.write_bytes(encoded(approved))
        alias = next(row for row in rows if row['type']=='symlink')
        other = 'NOTICE'
        for changed in (rows+[dict(target,path=target['path']+'2')], [row for row in rows if row!=target],
                        replace(rows,target['path'],mode=0o600),
                        [dict(path=row['path'],type='directory',mode=row['mode'],bytes=0) if row==target else row for row in rows],
                        replace(rows,alias['path'],target=other,sha256=sha256(other.encode()).hexdigest(),bytes=len(other))):
            with self.assertRaises(ValueError):
                project(changed)

    def test_outer_requires_the_completed_package_before_sealing_or_submission(self):
        release = self.release(FakeTools())
        package = self.workspace/'stage-6-package'
        with self.assertRaisesRegex(command.Stop, 'completed package'):
            command._outer_stage(release,package,self.workspace/'stage-7-outer')
        self.assertEqual(release.tools.calls, [])

    def test_stage_2_stops_before_anything_is_signed(self):
        class Tools(FakeTools):
            def sign_python(self, *args):
                self.calls.append('sign_python')

            def bundle_control(self, app, team):
                self.calls.append('control')
                return '7'*64

        tools = Tools()
        downloads = self.workspace.parent/'Downloads'
        downloads.mkdir()
        value = locked(write_engine_lock(self.workspace))
        for _ in range(2):
            with self.assertRaisesRegex(command.Stop, 'reviewed s4-plan.json is missing'):
                command.release_204(self.workspace, downloads, value, tools,
                                    say=lambda line: None)
        self.assertEqual(tools.calls, ['check_source'])
        self.assertEqual([p.name for p in self.workspace.iterdir() if p.name.startswith('stage-2-')], [])
        self.assertEqual(list(downloads.iterdir()), [])

    def test_the_real_stage_list_stops_plainly_where_a_producer_is_missing(self):
        class Tools(FakeTools):
            def sign_python(self, *args):
                return {}

            def bundle_control(self, app, team):
                return '7'*64

        downloads = self.workspace.parent/'Downloads'
        downloads.mkdir()
        value = locked(write_engine_lock(self.workspace))
        with self.assertRaisesRegex(command.Stop, 'reviewed s4-plan.json is missing'):
            command.release_204(self.workspace, downloads, value, Tools(),
                                say=lambda line: None)
        self.assertEqual(command.Release(self.workspace, value, Tools()).journal.state()['completed'], 1)
        self.assertEqual(list(downloads.iterdir()), [])
        with self.assertRaisesRegex(ValueError, 'completed issuer stage'):
            command._package_stage(command.Release(self.workspace, value, Tools()), self.workspace/'stage-5-issuer',
                                   self.workspace/'stage-6-package')
        with self.assertRaisesRegex(ValueError,'completed stage 3 runtime'):
            command._apps_stage(command.Release(self.workspace, value, Tools()),None,self.workspace/'x')


class IsolatedEntryTests(unittest.TestCase):
    def test_sitting_entry_points_start_in_isolated_python(self):
        import shutil
        source = Path(__file__).resolve().parent
        entries = {'installer_release_command.py': '--inputs',
                   'installer-owned-signature-controls.test.py': '--app-team',
                   'installer_release_inputs.py': '--help'}
        with tempfile.TemporaryDirectory() as area:
            root = Path(area).resolve()
            checkout = root/'checkout'
            scripts = checkout/'scripts'
            scripts.mkdir(parents=True)
            for name in (*entries, 'installer_signing_journal.py', 'installer_signing_receipt.py',
                         'installer_submission_resume.py', 'rollback_kit.py'):
                shutil.copyfile(source/name, scripts/name)
            unrelated = root/'unrelated'
            unrelated.mkdir()
            (unrelated/'installer_signing_journal.py').write_text("raise AssertionError('untrusted import')")
            for entry, option in entries.items():
                for cwd in (checkout, unrelated):
                    with self.subTest(entry=entry, cwd=cwd.name):
                        path = Path('scripts')/entry if cwd==checkout else scripts/entry
                        result = subprocess.run(['/usr/bin/python3','-I','-B',path,'--help'],
                                                cwd=cwd, env={**os.environ,'PYTHONPATH':str(unrelated)},
                                                capture_output=True,text=True,timeout=30)
                        self.assertEqual(result.returncode,0,result.stderr)
                        self.assertIn(option,result.stdout)


class AppleToolCommandTests(unittest.TestCase):
    """Only the command lines are checked. Nothing runs: _run is replaced and subprocess is disabled."""

    def test_carrier_identity_requires_one_observed_cdhash(self):
        from hashlib import sha1
        values = inputs()
        values['certificate'] = sha1(b'fixture certificate').hexdigest()
        tools = command.AppleTools('/nonexistent',values,'/nonexistent/w')
        cdhash = 'd'*40
        for lines in ([], ['CDHash=invalid'], ['CDHash='+cdhash]*2, ['CDHash='+cdhash]):
            display = ('Timestamp=fixture'+chr(10)+chr(10).join(lines)+chr(10)).encode()
            with self.subTest(lines=lines), patch('installer_signing_trust.verify_official_carrier_signature'), \
                    patch('installer_release_freeze.read_input',return_value=b'fixture certificate'), \
                    patch.object(subprocess,'run',return_value=subprocess.CompletedProcess([],0,stderr=display)):
                if lines==['CDHash='+cdhash]:
                    self.assertEqual(tools.verify_delivery(Path('/unused'),'carrier',values,'1'*64),cdhash)
                else:
                    with self.assertRaises(command.Stop):
                        tools.verify_delivery(Path('/unused'),'carrier',values,'1'*64)

    def test_presenter_and_bundle_control_use_the_approved_checkout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            source = root / 'source'
            sibling = root / 'source-other'
            source.mkdir()
            sibling.mkdir()
            alias = root / 'alias'
            alias.symlink_to(source, target_is_directory=True)
            values = inputs(sourceCheckout=str(alias))
            tools = command.AppleTools(alias, values, root)
            with patch('runpy.run_path') as load:
                tools.stage_presenter(alias, root)
                load.assert_called_once_with(str(source / 'scripts/installer-entry-build.py'))
                load.return_value['stage_unified_presenter'].assert_called_once_with(source, root)
            with patch.object(tools, '_run', return_value=b'control') as run:
                tools.bundle_control(root, 'FIXTUREABC')
                self.assertEqual(run.call_args.args[3], str(source / 'scripts/installer-owned-signature-controls.test.py'))
            tools = command.AppleTools(sibling, values, root)
            with patch('runpy.run_path') as load, patch.object(tools, '_run') as run:
                with self.assertRaisesRegex(command.Stop, 'approved source checkout'):
                    tools.stage_presenter(sibling, root)
                with self.assertRaisesRegex(command.Stop, 'approved source checkout'):
                    tools.bundle_control(root, 'FIXTUREABC')
                load.assert_not_called()
                run.assert_not_called()

    def test_builders_use_only_the_resolved_approved_checkout(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp).resolve()
            approved=root/'source'
            approved.mkdir()
            alias=root/'alias'
            alias.symlink_to(approved,target_is_directory=True)
            values=inputs(sourceCheckout=str(approved))
            tools=command.AppleTools(alias,values,root)
            with patch('runpy.run_path') as load:
                tools.stage_issuer(alias,root,root)
                load.assert_called_once_with(str(approved/'scripts/installer-entry-build.py'))
                load.return_value['stage_unified_issuer'].assert_called_once_with(approved,root,root)
                load.reset_mock()
                tools.seal_frozen_release(root,root)
                load.assert_called_once_with(str(approved/'native/zeroos/build-paired.py'))
            for tool_root,argument in ((root,approved),(approved,root),(root/'missing',approved)):
                tools=command.AppleTools(tool_root,values,root)
                with self.subTest(tool_root=tool_root,argument=argument),patch('runpy.run_path') as load:
                    with self.assertRaisesRegex(command.Stop,'approved source checkout'):
                        tools.stage_issuer(argument,root,root)
                    load.assert_not_called()

    def test_notarization_uses_the_owner_keychain_profile_and_no_secret(self):
        guard = patch.object(subprocess, 'run', side_effect=AssertionError('no real tool may run'))
        guard.start()
        self.addCleanup(guard.stop)
        seen = []
        replies = iter([b'{"id":"00000000-0000-4000-8000-000000000000"}', b'{"status":"Accepted"}',
                        b'{"status":"Invalid"}', b'{"status":"In Progress"}', b'', b''])

        def run(*argv, timeout=600):
            seen.append(argv)
            return next(replies)

        tools = command.AppleTools('/nonexistent', inputs(), '/nonexistent/w')
        with patch.object(command.AppleTools, '_run', staticmethod(run)):
            self.assertEqual(tools.submit(Path('/x/image.dmg')), '00000000-0000-4000-8000-000000000000')
            self.assertEqual(tools.wait('id-1'), 'accepted')
            self.assertEqual(tools.wait('id-1'), 'rejected')
            self.assertIsNone(tools.wait('id-1'))
            tools.sign_image(Path('/x/image.dmg'), 'B'*40)
            tools.staple(Path('/x/image.dmg'))
        for argv in seen[:4]:
            self.assertEqual(argv[:2], ('/usr/bin/xcrun', 'notarytool'))
            self.assertEqual(argv[-2:], ('--keychain-profile', 'zeroOS-notary'))
            self.assertFalse({'--password', '--apple-id', '-p'} & set(argv))
        self.assertIn('--no-wait', seen[0])
        sign = seen[4]
        self.assertEqual(sign[:5], ('/usr/bin/codesign', '--sign', 'B'*40, '--timestamp', '--identifier'))
        self.assertEqual(sign[5], 'local.zeroos.installer.image')
        self.assertIn('certificate leaf[subject.OU] = "%s"' % TEAM, sign[7])
        self.assertTrue(sign[7].startswith('=designated => identifier "local.zeroos.installer.image"'))
        self.assertEqual(seen[5], ('/usr/bin/xcrun', 'stapler', 'staple', '/x/image.dmg'))


class PersonalReleaseTests(unittest.TestCase):
    def test_supplier_and_final_personal_pins(self):
        import desktop_release as desktop
        import installer_release_native as native
        import personal_preview
        from rollback_kit import inventory
        with tempfile.TemporaryDirectory() as scratch:
            root=Path(scratch)
            qualified=root/'.zeroos-runtime'
            qualified.mkdir()
            names=(*desktop.P3_NAMES,'zeroos-p3-enroll','personal-caddy')
            supplier={}
            for name in names:
                leaf=qualified/name
                leaf.write_bytes(name.encode())
                leaf.chmod(0o700)
                supplier[name]=sha256(leaf.read_bytes()).hexdigest()
            metadata=root/desktop.P3_METADATA
            metadata.parent.mkdir()
            metadata.write_text(json.dumps({name:supplier[name] for name in names[:-1]}))
            hashes={desktop.P3_METADATA:sha256(metadata.read_bytes()).hexdigest()}
            anchor=desktop.source_inventory_digest(hashes)
            profile=dict(schema=3,buildVersion='69204',personalAccess={'schema':1,'address':'127.0.0.1'},
                         identity={'scope':'production'},productCommit='1'*40,productTree='2'*40,productInventorySha256=anchor)
            with patch.object(personal_preview,'CADDY_SHA',supplier['personal-caddy']):
                native.check_personal_suppliers(root,hashes,profile,inventory(root))
                for name in names:
                    (qualified/name).write_bytes(b'substituted')
                    with self.subTest(supplier=name), self.assertRaises(ValueError):
                        native.check_personal_suppliers(root,hashes,profile,inventory(root))
                    (qualified/name).write_bytes(name.encode())
            for name in names:
                (qualified/name).write_bytes(b'signed '+name.encode())
            rows=inventory(root)
            pins=desktop.personal_inventory_pins(profile,rows)
            output=root/'out'
            runtime=output/'.zeroos-runtime'
            runtime.mkdir(parents=True)
            with self.assertRaises(ValueError):
                desktop.verify_p3_artifacts(root,hashes,anchor,qualified)
            desktop.assemble_p3_artifacts(root,hashes,anchor,qualified,runtime,signed=pins)
            def build_assets():
                assets=output/'personal-dist'
                assets.mkdir()
                for asset in personal_preview.ASSETS:
                    (assets/asset).write_bytes(b'synthetic asset')
            personal_preview.assemble_access(output,profile,qualified/'personal-caddy',build_assets,expected_caddy=pins['personal-caddy'])
            for name in names:
                self.assertEqual(sha256((runtime/name).read_bytes()).hexdigest(),pins[name])
                with self.subTest(missing=name), self.assertRaises(ValueError):
                    desktop.personal_inventory_pins(profile,[row for row in rows if row['path']!='.zeroos-runtime/'+name])


class RecallModelPackagingTests(unittest.TestCase):
    def test_build_205_installs_the_exact_pinned_recall_model(self):
        import installer_release_freeze as freeze
        from rollback_kit import inventory

        source = Path(__file__).resolve().parents[1]
        pins = freeze.recall_model_inventory(source)
        self.assertEqual(len([row for row in pins if row['type'] == 'file']), 9)
        self.assertEqual(sum(row['bytes'] for row in pins), 492795290)
        self.assertIsNone(freeze.verify_recall_model(source, [], '69204'))
        self.assertIsNone(freeze.verify_recall_model(source, pins, '69205'))
        with tempfile.TemporaryDirectory() as work:
            qualified, runtime = Path(work)/'qualified', Path(work)/'runtime'
            runtime.mkdir()
            folder = qualified/'models/recall'
            folder.mkdir(parents=True)
            model = folder/pins[-1]['path'].split('/')[2]
            model.mkdir()
            (model/'synthetic.bin').write_bytes(b'test-only payload')
            fixture = [item for item in inventory(qualified) if item['path'] != '.']
            with patch.object(freeze, 'recall_model_inventory', return_value=fixture):
                freeze.copy_recall_model(source, qualified, runtime, '69205')
            self.assertEqual((runtime/model.relative_to(qualified)/'synthetic.bin').read_bytes(), b'test-only payload')

    def test_build_205_refuses_missing_extra_or_altered_recall_inventory(self):
        import installer_release_freeze as freeze

        source = Path(__file__).resolve().parents[1]
        rows = freeze.recall_model_inventory(source)
        for changed in ([], rows[:-1], [*rows, dict(rows[-1], path='models/extra')],
                        [*rows[:-1], dict(rows[-1], sha256='0'*64)],
                        [*rows[:-1], dict(rows[-1], type='symlink')]):
            with self.subTest(changed=len(changed)), self.assertRaisesRegex(ValueError, 'Recall model inventory'):
                freeze.verify_recall_model(source, changed, '69205')


class InputTests(unittest.TestCase):
    def test_inputs_are_closed_and_checked(self):
        self.assertEqual(inputs()['expected'].team, TEAM)
        bad = [inputs_value(source='1'*39), inputs_value(publishName='a/b.dmg'),
               inputs_value(publishName='x.unsigned-test.dmg'), inputs_value(imageInventorySha256='z'*64),
               inputs_value(locks={'engineLock': '3'*64}), inputs_value(version=2), {**inputs_value(), 'extra': 1}]
        missing = inputs_value()
        del missing['certificate']
        for value in bad + [missing]:
            with self.subTest(value=sorted(value)), self.assertRaises(command.Stop):
                command.load_inputs(json.dumps(value).encode())
        wrong = signing()
        wrong['identifiers']['outer'] = 'local.zeroos.other'
        with self.assertRaises(ValueError):
            command.load_inputs(json.dumps(inputs_value(signing=wrong)).encode())

    def test_key_helper_mode_is_a_mandatory_exact_release_input(self):
        # 205 X32 (gate "Pairing and signing"): 205-A builds and sets the helper pin ('first'); every later
        # release ships the prior signed helper bytes ('frozen'), bound by digest to the prior matched manifest.
        frozen = {'mode': 'frozen', 'priorMatchedManifestSha256': '1'*64, 'keptHelperSha256': '2'*64}
        self.assertEqual(inputs()['helperRelease'], {'mode': 'first'})
        self.assertEqual(inputs(helperRelease=frozen)['helperRelease'], frozen)
        # B6c-6: the command reads the helper source tree from Git itself; an operator-supplied digest is refused.
        missing = inputs_value()
        del missing['helperRelease']
        bad = [missing, inputs_value(helperRelease={}), inputs_value(helperRelease={'mode': 'rebuild'}),
               inputs_value(helperRelease='first'), inputs_value(helperRelease={'mode': 'first', 'keptHelperSha256': '2'*64}),
               inputs_value(helperRelease={k: v for k, v in frozen.items() if k != 'keptHelperSha256'}),
               inputs_value(helperRelease={k: v for k, v in frozen.items() if k != 'priorMatchedManifestSha256'}),
               inputs_value(helperRelease={**frozen, 'keptHelperSha256': 'Z'*64}),
               inputs_value(helperRelease={**frozen, 'priorMatchedManifestSha256': None}),
               inputs_value(helperRelease={**frozen, 'extra': 1}),
               inputs_value(helperRelease={**frozen, 'helperSourceSha256': '3'*64}),
               inputs_value(helperRelease={'mode': 'first', 'helperSourceSha256': '3'*64}),
               inputs_value(helperRelease={'mode': 'first', 'helperSourceSha256': None})]
        for value in bad:
            with self.subTest(value=value.get('helperRelease')), self.assertRaises(command.Stop):
                command.load_inputs(json.dumps(value).encode())

    def test_first_mode_is_refused_for_a_release_after_205_a(self):
        # B6-F3: 'after 205-A' is read from the release profile's build number, never from a new flag.
        frozen = {'mode': 'frozen', 'priorMatchedManifestSha256': '1'*64, 'keptHelperSha256': '2'*64}

        def profile(build):
            return {**inputs_value()['releaseProfile'], 'buildVersion': build, 'releaseID': 'zeroos-release-%s' % build}
        self.assertEqual(command.HELPER_FIRST_BUILD, 69205)
        for build in ('69204', '69205'):
            with self.subTest(build=build):
                self.assertEqual(inputs(releaseProfile=profile(build))['helperRelease'], {'mode': 'first'})
        for build in ('69206', '70000', '692050'):
            with self.subTest(build=build):
                with self.assertRaisesRegex(command.Stop, "205-B and later releases must use the 'frozen'"):
                    inputs(releaseProfile=profile(build))
                self.assertEqual(inputs(releaseProfile=profile(build), helperRelease=frozen)['helperRelease'], frozen)
        for build in (None, 69206, '', '0', '06920', 'x', '1'*13):
            with self.subTest(build=build), self.assertRaises(command.Stop):
                inputs(releaseProfile=profile(build))
        with self.assertRaises(command.Stop):
            inputs(releaseProfile='zeroos-release-69206')

    def test_the_build_number_must_be_the_release_id_number(self):
        # Review B6c-5: buildVersion is cross-checked with the release ID (the profile file is <releaseID>.json), so a
        # 205-B profile stamped with 205-A's build number 69205 fails before anything is built or signed.
        base = inputs_value()['releaseProfile']
        self.assertEqual(inputs()['releaseProfile']['releaseID'], 'zeroos-release-69204')
        self.assertEqual(inputs(releaseProfile={**base, 'releaseID': 'zeroos-205b-69206', 'buildVersion': '69206'},
                                helperRelease={'mode': 'frozen', 'priorMatchedManifestSha256': '1'*64,
                                               'keptHelperSha256': '2'*64})['releaseProfile']['buildVersion'], '69206')
        bad = [{**base, 'releaseID': 'zeroos-release-69206', 'buildVersion': '69205'},
               {**base, 'releaseID': 'zeroos-release-69205', 'buildVersion': '69204'},
               {**base, 'releaseID': 'zeroos-release-692050', 'buildVersion': '69205'},
               {**base, 'releaseID': 'zeroos-release-169205', 'buildVersion': '69205'},
               {**base, 'releaseID': 'zeroos-69205-b', 'buildVersion': '69205'},
               {**base, 'releaseID': '69205', 'buildVersion': '69205'},
               {**base, 'releaseID': 'zeroos release-69205', 'buildVersion': '69205'},
               {**base, 'releaseID': None}, {k: v for k, v in base.items() if k != 'releaseID'}]
        for profile in bad:
            with self.subTest(profile=profile.get('releaseID')):
                with self.assertRaisesRegex(command.Stop, 'release ID'):
                    inputs(releaseProfile=profile)

    def test_no_code_path_can_ask_for_names(self):
        # 205 X14/X15 (Owner L216/L217): the Owner types only his password; no name list exists.
        import inspect
        import installer_owner_dependency_scan as owner
        import installer_release_freeze as freeze
        for function in (command.release_204, command.Release):
            self.assertNotIn('terms', inspect.signature(function).parameters)
        for name in ('name_terms', '_ask_names'):
            self.assertFalse(hasattr(command, name), name)
        for name in ('confirm_sitting', 'verify_sitting', 'verify_recorded_sitting', 'term_material', 'bind_scan', 'owner_scan'):
            self.assertFalse(hasattr(owner, name), name)
        self.assertFalse(hasattr(freeze, 'sitting_chain'))

    def test_build_modules_never_import_a_content_scanner_or_a_prompt(self):
        # 205 X22 (Owner L226): no content or privacy scan inside the build at all.
        import ast
        scripts = Path(command.__file__).resolve().parent
        from installer_runtime_members import _BUILD_ONLY_MODULES
        scanners = {'installer_image_privacy', 'installer_privacy_census', 'installer_release_document',
                    'installer_release_terms', 'installer_signature_names'}
        forbidden = scanners | {'getpass'}
        # Every build-only module except the scanners themselves; two entries are data files, not code.
        data = {'installer_owned_release_files', 'installer_owned_unsigned_native'}
        self.assertEqual({m for m in _BUILD_ONLY_MODULES if not (scripts/(m+'.py')).is_file()}, data)
        self.assertTrue(all((scripts/(m+'.json')).is_file() for m in data))
        # S2 review finding 7: the stage-5 issuer builder is a build module too.
        modules = sorted(_BUILD_ONLY_MODULES - scanners - data) + ['installer_dependency_evidence', 'installer-entry-build']
        self.assertGreaterEqual(len(modules), 39)
        for module in modules:
            imported = set()
            for node in ast.walk(ast.parse((scripts/(module+'.py')).read_text())):
                if isinstance(node, ast.Import):
                    imported.update(alias.name for alias in node.names)
                elif isinstance(node, ast.ImportFrom) and node.module:
                    imported.add(node.module)
            with self.subTest(module=module):
                self.assertEqual(imported & forbidden, set())

    def test_the_release_command_is_never_shipped_in_a_runtime(self):
        from installer_runtime_members import build_only_member
        self.assertTrue(build_only_member('scripts/installer_release_command.py'))
        self.assertTrue(build_only_member('scripts/__pycache__/installer_release_command.cpython-312.pyc'))

    def test_main_stops_plainly_without_a_traceback(self):
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch)/'inputs.json'
            path.write_bytes(b'{"version": 1}')
            error = io.StringIO()
            with patch('sys.stderr', error), patch('getpass.getpass', side_effect=AssertionError('unexpected prompt')):
                self.assertEqual(command.main(['--inputs', str(path)]), 2)
        self.assertTrue(error.getvalue().startswith('Stopped: The release inputs file has missing or unknown fields.'))
        self.assertNotIn('Traceback', error.getvalue())

    def test_production_entry_starts_release_without_asking_for_identity(self):
        with tempfile.TemporaryDirectory() as scratch:
            home = Path(scratch).resolve()
            path = home / 'inputs.json'
            path.write_bytes(json.dumps(inputs_value()).encode())
            with patch.object(Path, 'home', return_value=home), \
                    patch('getpass.getpass', side_effect=AssertionError('unexpected personal input')), \
                    patch.object(command, 'release_204') as start:
                self.assertEqual(command.main(['--inputs', str(path)]), 0)
            start.assert_called_once()
            self.assertEqual(len(start.call_args.args), 4)
            self.assertEqual(start.call_args.kwargs, {})
            self.assertFalse((home/'zeroOS-release'/inputs_value()['source']/'owner-sitting.json').exists())

    def test_real_tools_stage_one_checks_a_clean_folder_and_resume_rechecks_its_evidence(self):
        with tempfile.TemporaryDirectory() as scratch:
            home=Path(scratch).resolve()
            folder=home/'zeroOS-release'
            folder.mkdir(mode=0o700)
            workspace=folder/inputs()['source']
            workspace.mkdir(mode=0o700)
            value=locked(write_engine_lock(workspace))
            tools=command.AppleTools(home,value,workspace)
            with patch.object(Path,'home',return_value=home),patch.object(tools,'check_source'):
                release=command.Release(workspace,value,tools)
                from installer_checkpoint_walk import _Native
                from unittest.mock import Mock
                stage_two=Mock(side_effect=command.Stop('fixture reached stage 2'))
                bricks=list(command.BRICKS)
                bricks[1]=command.Brick(2,'leaves',stage_two)
                def start():
                    return command.release_204(workspace,home,value,tools,bricks=bricks,say=lambda message:None)
                def tagged_start(attr):
                    prior=set(workspace.iterdir())
                    def marked(reader,fd):
                        folders=[p for p in set(workspace.iterdir())-prior if p.is_dir()]
                        self.assertEqual(len(folders),1)
                        self.assertTrue(os.path.samestat(os.fstat(fd),folders[0].stat()))
                        return [(attr,1)]
                    with patch.object(_Native,'attribute_lengths',marked), self.assertRaisesRegex(command.Stop,'Open Terminal'):
                        start()
                    self.assertEqual(set(workspace.iterdir()),prior)
                receipt=workspace/'SIGNING-RECEIPT.json'
                with patch('installer_release_image._outer_policy') as preflight, patch('installer_release_image.preflight_image_policy') as image_policy:
                    for attr in ('com.apple.provenance','user.synthetic'):
                        with self.subTest(fresh=attr):
                            tagged_start(attr)
                            self.assertFalse(receipt.exists())
                            image_policy.assert_not_called()
                            stage_two.assert_not_called()
                    with patch.object(_Native,'attribute_lengths',return_value=[]) as clean, self.assertRaisesRegex(command.Stop,'fixture reached stage 2'):
                        start()
                    clean.assert_called_once()
                    stage_two.assert_called_once()
                    image_policy.assert_called_once_with(workspace,value)
                    preflight.assert_called_once_with(workspace,value['outerRolePolicySha256'])
                record=workspace/'stage-1-inputs.evidence.json'
                self.assertEqual(json.loads(record.read_bytes()),dict(stage=1,name='inputs',source=value['source']))
                self.assertFalse((workspace/'owner-sitting.json').exists())
                self.assertEqual(release.journal.state()['completed'],1)
                before=receipt.read_bytes()
                stage_two.reset_mock()
                with self.subTest(resume='tagged'):
                    tagged_start('com.apple.provenance')
                    stage_two.assert_not_called()
                    self.assertEqual(receipt.read_bytes(),before)
                with patch.object(_Native,'attribute_lengths',return_value=[]) as clean, self.assertRaisesRegex(command.Stop,'fixture reached stage 2'):
                    start()
                clean.assert_called_once()
                stage_two.assert_called_once()
                record.write_bytes(b'{}')
                with patch.object(command,'run_stages',side_effect=AssertionError('resumed with changed evidence')):
                    with self.assertRaisesRegex(command.Stop,'stage 1 evidence changed'):
                        command.release_204(workspace,home,value,tools)

    def test_a_missing_step_names_what_is_missing_and_does_not_ask_to_run_again(self):
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch)/'inputs.json'
            path.write_bytes(json.dumps(inputs_value()).encode())
            error = io.StringIO()
            with patch('sys.stderr', error), patch.object(Path, 'home', return_value=Path(scratch).resolve()), \
                    patch.object(command, 'release_204', side_effect=command.NotBuilt('the missing piece')):
                self.assertEqual(command.main(['--inputs', str(path)]), 2)
        lines = error.getvalue().splitlines()
        self.assertEqual(lines[0], 'Stopped: This step is not built yet: the missing piece.')
        self.assertNotIn('again to continue', error.getvalue())
        self.assertIn('do not run', lines[1])


class ConnectedFixtureFirstErrorTests(unittest.TestCase):
    """205 X10: the connected fixture's progress report must never replace the first refusal."""
    DRIVER = r"""
import runpy, subprocess, sys
from pathlib import Path
from unittest.mock import patch
scripts, home, seed = map(Path, sys.argv[1:4])
sys.path.insert(0, str(scripts))
real = subprocess.check_output
def git(argv, *args, **kwargs):
    return '1'*40 if list(map(str, argv[:1])) == ['git'] and 'rev-parse' in argv else real(argv, *args, **kwargs)
module = runpy.run_path(str(scripts/'installer-release-connected.test.py'), run_name='connected_probe',
                        init_globals={'source': scripts.parent, 'suppliers': seed, 'test_root': home.parent})
import installer_release_command as command
def refuse(*args, **kwargs):
    raise command.Stop('first refusal: the Mac marked a new build folder')
with patch.object(subprocess, 'check_output', git), patch.object(command, 'release_204', refuse):
    try:
        module['run'](home)
    except BaseException as error:
        print('RAISED', type(error).__name__, error)
"""

    def test_missing_receipt_in_cleanup_keeps_the_first_refusal(self):
        scripts = Path(command.__file__).resolve().parent
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            home, seed = root/'home', root/'seed'
            seed.mkdir()
            (home/'zeroOS-release'/('1'*40)).mkdir(parents=True)
            # A resumed fixture skips setup; no stage ran, so no signing receipt and no Downloads exist.
            (home/'fixture-inputs.json').write_text(json.dumps(inputs_value(pythonSeed=str(seed))))
            result = subprocess.run(["/usr/bin/python3", "-I", "-B", "-c", self.DRIVER, str(scripts), str(home), str(seed)],
                                    capture_output=True, text=True, timeout=120, cwd=root,
                                    env={'HOME': str(home), 'TMPDIR': str(root), 'PATH': '/usr/bin:/bin'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('RAISED Stop first refusal: the Mac marked a new build folder', result.stdout, result.stdout+result.stderr)
        self.assertNotIn('RAISED FileNotFoundError', result.stdout)


if __name__ == '__main__':
    unittest.main()
