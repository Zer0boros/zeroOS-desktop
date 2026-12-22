"""Release-only qualification and publication on disposable, measured artifacts."""
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from dataclasses import replace
from hashlib import sha256
from io import BytesIO, StringIO
import json
from pathlib import Path
import runpy
import tempfile
import unittest
import uuid
from unittest.mock import patch

import installer_release_publication as release
from installer_release_description import DESCRIPTION_MEMBER, DESCRIPTION_RESOURCE, carried_member
from installer_update_policy import _encoded


SCRIPTS = Path(__file__).resolve().parent
ENGINE_TESTS = runpy.run_path(str(SCRIPTS/'installer-release-engine.test.py'))
RESOURCE = str(Path('carrier')/DESCRIPTION_RESOURCE)


def digest(raw):
    return sha256(raw).hexdigest()


class MountedTreeTests(unittest.TestCase):
    def setUp(self):
        import os
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.payload = self.root/'Contents'
        self.payload.mkdir(mode=0o700)
        self.file = self.payload/'notice'
        self.file.write_bytes(b'fixture')
        self.file.chmod(0o600)
        (self.payload/'alias').symlink_to('notice')
        self.expected = {'Contents': ('directory', 0o700, None),
                         'Contents/notice': ('file', 0o600, digest(b'fixture')),
                         'Contents/alias': ('link', (self.payload/'alias').lstat().st_mode & 0o7777,
                                           digest(os.fsencode('notice')))}
        self.fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close,self.fd)

    def verify(self):
        from installer_release_members import verify_mounted_members
        return verify_mounted_members(self.fd, self.expected)

    def test_exact_members_include_directory_and_link_without_following_it(self):
        self.assertEqual(self.verify(), 3)

    def test_missing_and_unlisted_members_refuse(self):
        (self.payload/'.unlisted').write_bytes(b'fixture')
        with self.assertRaisesRegex(ValueError,'^Release member inventory could not be verified[.]$'):
            self.verify()
        (self.payload/'.unlisted').unlink()
        self.file.unlink()
        with self.assertRaises(ValueError):
            self.verify()

    def test_modes_file_bytes_and_link_destination_must_match(self):
        for name, row in self.expected.copy().items():
            with self.subTest(name=name):
                self.expected[name] = (row[0], row[1]^0o100, row[2])
                with self.assertRaises(ValueError):
                    self.verify()
                self.expected[name] = row
        self.file.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.verify()
        self.file.write_bytes(b'fixture')
        (self.payload/'alias').unlink()
        (self.payload/'alias').symlink_to('other')
        with self.assertRaises(ValueError):
            self.verify()

    def test_special_file_and_hard_link_refuse(self):
        import os
        self.file.unlink()
        os.mkfifo(self.file,0o600)
        with self.assertRaises(ValueError):
            self.verify()
        self.file.unlink()
        self.file.write_bytes(b'fixture')
        self.file.chmod(0o600)
        os.link(self.file,self.root/'second-name')
        self.expected['second-name'] = self.expected['Contents/notice']
        with self.assertRaises(ValueError):
            self.verify()


class MountedMetadataTests(unittest.TestCase):
    def setUp(self):
        import os
        from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK
        from rollback_kit import encoded
        fixture = MountedTreeTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.fixture = fixture
        self.native = _Native()
        def report():
            pins = {}
            for name in ['.', *fixture.expected]:
                path = fixture.root / name
                flags = _DARWIN_SYMLINK if path.is_symlink() else os.O_NOFOLLOW
                fd = os.open(path, os.O_RDONLY | flags)
                try:
                    pins[name] = digest(encoded(self.native.metadata(fd, os.fstat(fd))))
                finally:
                    os.close(fd)
            return pins
        self.pins = report

    def verify(self, pins):
        from installer_release_members import verify_mounted_metadata_and_members
        return verify_mounted_metadata_and_members(self.fixture.fd, self.fixture.expected, pins)

    def test_root_directory_regular_and_link_metadata_must_all_be_bound(self):
        pins = self.pins()
        self.assertEqual(self.verify(pins), 3)
        for name in pins:
            altered = pins.copy()
            del altered[name]
            with self.assertRaises(ValueError):
                self.verify(altered)
            altered[name] = '0'*64
            with self.assertRaises(ValueError):
                self.verify(altered)

    def test_regular_attribute_content_changes_even_with_same_name_and_size(self):
        import subprocess
        f = self.fixture.file
        subprocess.run(['/usr/bin/xattr', '-w', 'test.fixture', 'aaaa', str(f)], check=True)
        pins = self.pins()
        subprocess.run(['/usr/bin/xattr', '-w', 'test.fixture', 'bbbb', str(f)], check=True)
        with self.assertRaises(ValueError):
            self.verify(pins)
        self.assertEqual(self.verify(self.pins()), 3)

    def test_resource_fork_change_is_measured_independently_of_data_fork(self):
        f = self.fixture.file
        fork = f / '..namedfork' / 'rsrc'
        fork.write_bytes(b'first')
        pins = self.pins()
        fork.write_bytes(b'later')
        self.assertEqual(f.read_bytes(), b'fixture')
        with self.assertRaises(ValueError):
            self.verify(pins)
        self.assertEqual(self.verify(self.pins()), 3)


class FinalImageInputTests(unittest.TestCase):
    def setUp(self):
        import os
        from installer_release_image import verified_image_input
        self.verify = verified_image_input
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.source = self.root / "source.dmg"
        self.source.write_bytes(b"synthetic-image")
        self.context = lambda pin: self.verify(self.source, pin, self.root)

    def test_exact_independent_copy_lives_only_during_inspection(self):
        with self.context(digest(b"synthetic-image")) as image:
            self.assertNotEqual(self.source.stat().st_ino, image.stat().st_ino)
            self.assertEqual(image.read_bytes(), self.source.read_bytes())
            self.assertEqual(image.stat().st_mode & 0o777, 0o400)
        self.assertFalse(image.exists())
        self.assertTrue(self.source.exists())

    def test_wrong_digest_link_and_nonfile_never_reach_inspection(self):
        with self.assertRaises(ValueError), self.context("0"*64):
            self.fail("unexpected inspection")
        self.source.unlink()
        self.source.symlink_to(self.root)
        with self.assertRaises(ValueError), self.context("0"*64):
            self.fail("unexpected inspection")

    def test_changed_source_cannot_produce_a_final_result(self):
        with self.assertRaisesRegex(ValueError, "^The final release image could not be verified[.]$"):
            with self.context(digest(b"synthetic-image")):
                self.source.write_bytes(b"changed")
        self.assertEqual(self.source.read_bytes(), b"changed")

    def test_changed_copied_bytes_cannot_produce_a_final_result(self):
        with self.assertRaises(ValueError):
            with self.context(digest(b"synthetic-image")) as image:
                image.chmod(0o600)
                image.write_bytes(b"changed")
        self.assertEqual(self.source.read_bytes(), b"synthetic-image")


class FinalImageMountContractTests(unittest.TestCase):
    def inspect(self, *, readonly=True, separate_device=True):
        import os
        import plistlib
        from types import SimpleNamespace
        import installer_release_image as image
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        source, mount = root / 'fixture.dmg', root / 'mount'
        local_device = root.stat().st_dev
        image_device = local_device + int(separate_device)
        device_name = '/dev/disk123'
        self.calls = []
        self.visited = []
        self.mounted = False
        real_lstat, real_stat, real_fstat = Path.lstat, os.stat, os.fstat

        def hdiutil(action, *args):
            self.calls.append(action)
            if action == 'attach':
                self.assertIn('-readonly', args)
                self.mounted = True
                return plistlib.dumps({'system-entities': [{'mount-point': str(mount), 'dev-entry': device_name}]})
            self.assertEqual(args, (str(mount),))
            self.mounted = False

        def lstat(path):
            original = real_lstat(path)
            if path == mount and self.mounted:
                return SimpleNamespace(st_dev=image_device, st_ino=original.st_ino)
            return original

        def stat_path(path, *args, **kwargs):
            if path == device_name:
                return SimpleNamespace(st_rdev=image_device)
            return real_stat(path, *args, **kwargs)

        def fstat(fd):
            original = real_fstat(fd)
            if self.mounted:
                return SimpleNamespace(st_dev=image_device, st_ino=original.st_ino)
            return original

        def verify(fd, rows, metadata):
            self.visited.append((rows, metadata))
            return 7

        with patch.object(image, 'verified_image_input', return_value=fixture_input(source)), \
                patch.object(image, '_hdiutil', side_effect=hdiutil), \
                patch.object(Path, 'lstat', lstat), patch.object(os, 'stat', stat_path), \
                patch.object(os, 'fstat', fstat), \
                patch.object(os, 'fstatvfs', return_value=SimpleNamespace(f_flag=os.ST_RDONLY if readonly else 0)), \
                patch.object(image, 'verify_mounted_metadata_and_members', side_effect=verify):
            return image.inspect_final_members(source, 'a'*64, root, {}, {})

    def test_confirmed_mount_verifies_and_detaches(self):
        self.assertEqual(self.inspect(), 7)
        self.assertEqual(self.calls, ['attach', 'detach'])
        self.assertEqual(self.visited, [({}, {})])

    def test_writable_volume_refused_and_detached_before_member_check(self):
        with self.assertRaises(ValueError):
            self.inspect(readonly=False)
        self.assertEqual(self.calls, ['attach', 'detach'])
        self.assertEqual(self.visited, [])

    def test_same_device_never_reaches_member_check(self):
        with self.assertRaises(ValueError):
            self.inspect(separate_device=False)
        self.assertEqual(self.visited, [])


@contextmanager
def fixture_input(path):
    yield path


class PublicProvenanceTests(unittest.TestCase):
    def setUp(self):
        from installer_public_provenance import verify_provenance
        from rollback_kit import encoded
        self.encoded = encoded
        self.verify = verify_provenance
        self.image = digest(b'final image')
        self.rows = {'package/program': digest(b'final program'), 'notices/License': digest(b'license')}
        self.raw = encoded({
            'version': 1,
            'imageSHA256': self.image,
            'members': [
                {'path': 'notices/License', 'sha256': self.rows['notices/License'],
                 'kind': 'third-party-notice', 'evidenceSHA256': digest(b'reviewed vendor notice')},
                {'path': 'package/program', 'sha256': self.rows['package/program'],
                 'kind': 'signed-code', 'evidenceSHA256': digest(b'verified signing receipt')},
            ],
        })

    def check(self, raw=None, rows=None, image=None, pin=None):
        data = self.raw if raw is None else raw
        return self.verify(data, digest(data) if pin is None else pin,
                           self.image if image is None else image, self.rows if rows is None else rows)

    def test_exact_independently_pinned_inventory_is_accepted(self):
        self.assertEqual(self.check(), digest(self.raw))

    def test_extra_member_refused_without_exposing_name(self):
        rows = {**self.rows, 'notes/Synthetic private note': digest(b'test-only fixture')}
        with self.assertRaisesRegex(ValueError, '^Public image provenance could not be verified[.]$'):
            self.check(rows=rows)

    def test_digest_change_omission_or_other_image_refused(self):
        for rows in [{}, {'package/program': self.rows['package/program']},
                     {**self.rows, 'notices/License': digest(b'other')}]:
            with self.assertRaises(ValueError):
                self.check(rows=rows)
        with self.assertRaises(ValueError):
            self.check(image=digest(b'other image'))
        with self.assertRaises(ValueError):
            self.check(pin=digest(b'other lock'))

    def test_unknown_class_and_duplicate_path_are_refused(self):
        doc = json.loads(self.raw)
        doc['members'][1]['kind'] = 'personal-note'
        with self.assertRaises(ValueError):
            self.check(raw=self.encoded(doc))
        doc['members'][1]['kind'] = 'signed-code'
        doc['members'].append(doc['members'][0])
        with self.assertRaises(ValueError):
            self.check(raw=self.encoded(doc))

    def test_duplicate_keys_unsafe_path_and_noncanonical_bytes_are_refused(self):
        with self.assertRaises(ValueError):
            self.check(raw=self.raw.replace(b'"version":1', b'"version":1,"version":1'))
        with self.assertRaises(ValueError):
            self.check(raw=self.raw+b' ')
        doc = json.loads(self.raw)
        doc['members'][0]['path'] = '../License'
        with self.assertRaises(ValueError):
            self.check(raw=self.encoded(doc), rows={**self.rows, '../License': self.rows['notices/License']})


class ReceiptStorageTests(unittest.TestCase):
    def setUp(self):
        from installer_signing_receipt import ReceiptStore
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = ReceiptStore(self.root)

    def test_create_and_compare_exchange_survive_reopen(self):
        from installer_signing_receipt import ReceiptStore
        self.assertIsNone(self.store.read())
        first = self.store.publish(None, {"stage": 1})
        self.assertEqual(ReceiptStore(self.root).read(), (first, {"stage": 1}))
        second = self.store.publish(first, {"stage": 2})
        self.assertEqual(self.store.read(), (second, {"stage": 2}))

    def test_stale_writers_preserve_current_bytes(self):
        first = self.store.publish(None, {"stage": 1})
        second = self.store.publish(first, {"stage": 2})
        for stale in (None, first):
            with self.assertRaises(ValueError):
                self.store.publish(stale, {"stage": 3})
        self.assertEqual(self.store.read()[0], second)

    def test_unsafe_receipt_and_scratch_preserved(self):
        path = self.root / "SIGNING-RECEIPT.json"
        scratch = self.root / ".SIGNING-RECEIPT.json.partial"
        scratch.write_bytes(b"unfinished")
        with self.assertRaises(ValueError):
            self.store.publish(None, {"stage": 1})
        self.assertEqual(scratch.read_bytes(), b"unfinished")
        scratch.unlink()
        target = self.root / "other"
        target.write_bytes(b"untouched")
        path.symlink_to(target)
        with self.assertRaises(ValueError):
            self.store.publish(None, {"stage": 1})
        self.assertEqual(target.read_bytes(), b"untouched")

    def test_duplicate_keys_and_insecure_mode_refused(self):
        path = self.root / "SIGNING-RECEIPT.json"
        path.write_bytes(b'{"stage":1,"stage":2}\n')
        path.chmod(0o600)
        with self.assertRaises(ValueError):
            self.store.read()
        path.write_bytes(b'{"stage":1}\n')
        path.chmod(0o644)
        with self.assertRaises(ValueError):
            self.store.read()

    def test_pending_receipt_media_syncs_file_before_rename_and_directory_after(self):
        import fcntl
        import os
        import stat
        order = []
        sync, replace_file = fcntl.fcntl, os.replace

        def observe(fd, operation, *args):
            if operation == fcntl.F_FULLFSYNC:
                order.append('directory' if stat.S_ISDIR(os.fstat(fd).st_mode) else 'file')
            return sync(fd, operation, *args)

        def rename(*args, **kwargs):
            order.append('rename')
            return replace_file(*args, **kwargs)

        with patch.object(fcntl, 'fcntl', side_effect=observe), patch.object(os, 'replace', side_effect=rename):
            self.store.publish(None, {'stage': 'pending'})
        self.assertEqual(order, ['file', 'rename', 'directory'])

    def test_parent_sync_failure_can_be_reconciled_without_republish(self):
        import installer_signing_receipt as receipt
        import os
        import stat
        sync = receipt._durable_sync
        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError("injected sync failure")
            sync(fd)
        with patch.object(receipt, "_durable_sync", side_effect=fail_directory):
            with self.assertRaises(OSError):
                self.store.publish(None, {"stage": 1})
        self.assertEqual(self.store.read()[1], {"stage": 1})
        with self.assertRaises(ValueError):
            self.store.publish(None, {"stage": 1})


class SigningJournalTests(unittest.TestCase):
    def setUp(self):
        import installer_signing_journal as journal
        self.journal = journal
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = journal.ReceiptStore(Path(self.temp.name))
        self.img = b"signed fixture"
        self.pin = digest(self.img)
        self.role = "signed-image"
        self.identifier = "2ff22e6c-4826-4f4f-9f63-c2e9b220af95"
        self.context = dict(version=1, source="1"*40, commandVersion=1, line="official",
                            engineLock=self.pin, productLock=self.pin, toolchain=self.pin,
                            rolePolicy=self.pin, submissions=[self.role])
        self.session = journal.Journal(self.store, self.context, observe_staple=self.observe_staple)
        self.session.create()

    def observe_staple(self, role, identifier):
        return self.journal.StapleObservation(
            role, self.identifier, self.pin, digest(b'final'), digest(b'ticket'),
            digest(b'payload'), digest(b'payload'))

    def stage(self, index):
        self.session.complete(index, self.pin if index > 1 else self.session.context_pin,
                              self.pin, self.pin)

    def prepare(self):
        for index in range(1, 8):
            self.stage(index)
        self.session.pending(self.role, BytesIO(self.img))

    def test_pending_observation_matches_the_stage_role_and_shape(self):
        for role,stage,observed in (
                ('x2-probe',2,'a'*64),('outer-app-zip',7,'b'*64),('outer-app-zip',7,'C'*40),
                ('signed-image',8,'a'*40),('signed-image',8,'z'*64),('signed-image',8,5),
                ([],8,'a'*64)):
            context={**self.context,'submissions':[role] if isinstance(role,str) else [self.role]}
            state=dict(completed=stage-1,roles={},output=self.pin)
            with self.subTest(role=role,observed=observed),self.assertRaises(ValueError):
                self.journal._advance(state,['pending',role,self.pin,observed],context)

    def test_receipt_reopens_without_resubmitting_and_records_final_bytes(self):
        self.prepare()
        self.assertEqual(self.session.resume(self.role, BytesIO(self.img)), ("owner-reconciliation", None))
        with self.assertRaises(ValueError):
            self.session.pending(self.role, BytesIO(self.img))
        self.session.bind(self.role, self.pin, self.identifier)
        self.assertEqual(self.session.resume(self.role, BytesIO(self.img)), ("lookup", self.identifier))
        self.session.result(self.role, self.pin, self.identifier, "accepted", digest(b"log"))
        self.session.staple(self.role, self.pin, digest(b"final"), digest(b"ticket"))
        self.session.complete(8, self.pin, digest(b"final"), self.pin)
        self.assertEqual(self.session.state()["completed"], 8)

    def test_wrong_role_stage_predecessor_and_missing_ticket_refused(self):
        with self.assertRaises(ValueError):
            self.session.pending(self.role, BytesIO(self.img))
        with self.assertRaises(ValueError):
            self.session.complete(1, self.pin, self.pin, self.pin)
        self.prepare()
        with self.assertRaises(ValueError):
            self.stage(8)
        with self.assertRaises(ValueError):
            self.session.resume(self.role, BytesIO(b"different"))

    def test_result_must_match_submission_and_rejection_is_terminal(self):
        self.prepare()
        self.session.bind(self.role, self.pin, self.identifier)
        with self.assertRaises(ValueError):
            self.session.result(self.role, digest(b"other"), self.identifier, "accepted", self.pin)
        with self.assertRaises(ValueError):
            self.session.result(self.role, self.pin, "1"*36, "accepted", self.pin)
        self.session.result(self.role, self.pin, self.identifier, "rejected", self.pin)
        with self.assertRaises(ValueError):
            self.session.staple(self.role, self.pin, self.pin, self.pin)

    def test_reopened_context_and_stored_transitions_are_revalidated(self):
        with self.assertRaises(ValueError):
            self.journal.Journal(self.store, dict(self.context, productLock=digest(b"changed"))).state()
        revision, body = self.store.read()
        body["events"].append(["complete", 8, self.pin, self.pin, self.pin])
        self.store.publish(revision, body)
        with self.assertRaises(ValueError):
            self.session.state()

    def test_self_line_cannot_prepare_submission(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(ValueError):
                self.journal.Journal(self.journal.ReceiptStore(root), dict(self.context, line="self"))
            job = self.journal.Journal(self.journal.ReceiptStore(root),
                                       dict(self.context, line="self", submissions=[]))
            job.create()
            with self.assertRaises(ValueError):
                job.pending(self.role, BytesIO(self.img))

    def test_accepted_submission_refuses_unrelated_final_before_advancing(self):
        self.prepare()
        self.session.bind(self.role, self.pin, self.identifier)
        self.session.result(self.role, self.pin, self.identifier, 'accepted', self.pin)
        path = self.store.read()
        with self.assertRaises(ValueError):
            self.session.staple(self.role, self.pin, digest(b'unrelated final bytes'), self.pin)
        self.assertEqual(self.store.read(), path)
        self.assertEqual(self.session.state()['completed'], 7)

    def test_staple_requires_exact_observed_payload_and_signed_submission_binding(self):
        self.prepare()
        self.session.bind(self.role, self.pin, self.identifier)
        self.session.result(self.role, self.pin, self.identifier, 'accepted', self.pin)
        observed = self.observe_staple(self.role, self.identifier)
        for changes in ({'submitted': digest(b'elsewhere')},
                        {'submission_id': str(uuid.uuid4())},
                        {'payload_after': digest(b'changed payload')},
                        {'ticket': digest(b'other ticket')}):
            with self.subTest(fields=sorted(changes)):
                verifier = lambda *_: replace(observed, **changes)
                job = self.journal.Journal(self.store, self.context, observe_staple=verifier)
                with self.assertRaises(ValueError):
                    job.staple(self.role, self.pin, observed.final, observed.ticket)
                self.assertEqual(job.state()['roles'][self.role]['status'], 'accepted')
        without_verifier = self.journal.Journal(self.store, self.context)
        with self.assertRaises(ValueError):
            without_verifier.staple(self.role, self.pin, observed.final, observed.ticket)

    def test_result_without_bound_id_or_with_a_different_valid_id_refuses(self):
        self.prepare()
        with self.assertRaises(ValueError):
            self.session.result(self.role, self.pin, self.identifier, 'accepted', self.pin)
        self.session.bind(self.role, self.pin, self.identifier)
        with self.assertRaises(ValueError):
            self.session.result(self.role, self.pin, str(uuid.uuid4()), 'accepted', self.pin)
        self.assertEqual(self.session.state()['roles'][self.role]['status'], 'pending')

    def test_one_submission_id_cannot_be_bound_to_two_roles(self):
        extra = 'x2-probe'
        with tempfile.TemporaryDirectory() as root:
            job = self.journal.Journal(self.journal.ReceiptStore(root),
                                       dict(self.context, submissions=[extra, self.role]),
                                       observe_staple=self.observe_staple)
            job.create()
            job.complete(1, job.context_pin, self.pin, self.pin)
            job.pending(extra, BytesIO(self.img))
            job.bind(extra, self.pin, self.identifier)
            job.result(extra, self.pin, self.identifier, 'accepted', self.pin)
            job.staple(extra, self.pin, digest(b'final'), digest(b'ticket'))
            for stage in range(2, 8):
                job.complete(stage, self.pin, self.pin, self.pin)
            job.pending(self.role, BytesIO(self.img))
            with self.assertRaises(ValueError):
                job.bind(self.role, self.pin, self.identifier)
            self.assertIsNone(job.state()['roles'][self.role]['submissionID'])

    def test_final_image_output_must_match_verified_staple(self):
        self.prepare()
        self.session.bind(self.role, self.pin, self.identifier)
        self.session.result(self.role, self.pin, self.identifier, "accepted", self.pin)
        self.session.staple(self.role, self.pin, digest(b"final"), digest(b"ticket"))
        with self.assertRaises(ValueError):
            self.stage(8)


class SigningInventoryTests(unittest.TestCase):
    def setUp(self):
        import installer_signing_inventory as evidence
        from rollback_kit import inventory
        self.evidence = evidence
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        (root / "helper").write_bytes(b"synthetic executable")
        (root / "view").symlink_to("helper")
        self.rows = inventory(root)
        self.policy = {".": ("carrier", "codeless"), "helper": ("helper", "code"),
                       "view": ("alias", "data")}
        self.signature = dict(cdhash="c"*40, identifier="test.example.helper", team="ABCDEFGHIJ",
                              signatureKind="developer-id", drSHA256="d"*64, flags=65536,
                              entitlementsSHA256="e"*64, timestamp="verified")
        self.proofs = {"helper": dict(self.signature, digest=digest(b"synthetic executable")),
                       ".": dict(self.signature, identifier="test.example.carrier", flags=None,
                                 entitlementsSHA256=None, digest=evidence.payload_pin(self.rows, ".")),
                       "view": {"sealSHA256":"f"*64}}

    def encode(self):
        return self.evidence.inventory_evidence(self.rows, self.policy, self.proofs)

    def test_exact_inventory_binds_final_digest_and_role(self):
        raw = self.encode()
        receipt = json.loads(raw)
        self.assertEqual([r["entry"] for r in receipt["artifacts"]], self.rows)
        self.assertEqual(receipt["artifacts"][1]["role"], "helper")
        self.assertEqual(receipt["artifacts"][0]["proof"]["flags"], None)
        self.assertEqual(self.encode(), raw)

    def test_missing_extra_or_duplicate_member_refused(self):
        original = self.proofs.pop("view")
        with self.assertRaises(ValueError):
            self.encode()
        self.proofs["view"] = original
        self.policy["extra"] = ("alias", "data")
        with self.assertRaises(ValueError):
            self.encode()
        del self.policy["extra"]
        self.rows.append(self.rows[1])
        with self.assertRaises(ValueError):
            self.encode()

    def test_inventory_rejects_an_extra_observed_file_with_no_evidence(self):
        added = dict(self.rows[1], path='unlisted')
        self.rows.append(added)
        self.rows.sort(key=lambda row: row['path'])
        self.proofs['.']['digest'] = self.evidence.payload_pin(self.rows, '.')
        with self.assertRaises(ValueError):
            self.encode()

    def test_changed_leaf_invalidates_carrier_and_leaf_observations(self):
        self.rows[1] = dict(self.rows[1], sha256="0"*64)
        with self.assertRaises(ValueError):
            self.encode()
        self.proofs["."]["digest"] = self.evidence.payload_pin(self.rows, ".")
        with self.assertRaises(ValueError):
            self.encode()

    def test_codeless_and_data_fields_are_closed(self):
        self.proofs["."]["flags"] = 0
        with self.assertRaises(ValueError):
            self.encode()
        self.proofs["."]["flags"] = None
        self.proofs["view"]["team"] = "ABCDEFGHIJ"
        with self.assertRaises(ValueError):
            self.encode()


class SubmissionResumeTests(unittest.TestCase):
    def setUp(self):
        self.payload = BytesIO(b'synthetic sealed image')
        self.pins = {'version':1, 'artifact':'signed-image', 'sha256':digest(self.payload.getvalue()),
                     'status':'pending', 'submissionID':None}
        self.identifier = '2ff22e6c-4826-4f4f-9f63-c2e9b220af95'

    def resume(self, **changes):
        from installer_submission_resume import resume_submission
        self.payload.seek(0)
        return resume_submission(self.pins | changes, 'signed-image', self.payload)

    def test_interruption_without_id_holds_for_owner(self):
        self.assertEqual(self.resume(), ('owner-reconciliation', None))

    def test_wait_interruption_can_only_query_the_bound_id(self):
        self.assertEqual(self.resume(submissionID=self.identifier), ('lookup', self.identifier))

    def test_different_input_or_artifact_never_yields_lookup(self):
        for changes in [{'sha256':'a'*64}, {'artifact':'outer-app-zip'}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.resume(submissionID=self.identifier, **changes)

    def test_unknown_fields_format_state_or_identifier_refuse(self):
        for changes in [{'version':True},{'status':'accepted'},{'submissionID':''},
                        {'submissionID':self.identifier+' '},{'extra':True}]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.resume(**changes)


class PublicationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ENGINE_TESTS['EngineEvidenceTests'].setUpClass()
        cls.private = _encoded({
            'releaseProfile': {'buildVersion': '69203', 'identity': {
                'account': 'fixture', 'home': '/Users/'+'fixture', 'uid': 803}},
            'localSigning': {'certificateSHA1': 'ab'*20},
            'keyHelper': {'sha256': 'ad'*32, 'cdhash': 'bc'*20},
        })
        cls.private_pin = digest(cls.private)
        members = ENGINE_TESTS['EngineEvidenceTests'].members.copy()
        description = json.loads(members[DESCRIPTION_MEMBER])
        private = dict(description['starts'][0], buildVersion='69203', manifest='mac',
                       adapter='local-69203-v1', manifestSHA256=cls.private_pin)
        description['starts'] = sorted(description['starts']+[private], key=lambda row:row['manifestSHA256'])
        members[DESCRIPTION_MEMBER] = _encoded(description)
        cls.members = members
        cls.program = ENGINE_TESTS['EngineEvidenceTests'].emit(members)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.image = Path(temp.name)/'synthetic-image'
        self.image.write_bytes(b'qualification bytes')
        self.image_sha = digest(self.image.read_bytes())
        self.contents = {'carrier/fixture.txt': b'public bytes', RESOURCE:self.members[DESCRIPTION_MEMBER]}
        self.inspection = release.Inspection(self.image_sha, self.program, ENGINE_TESTS['EngineEvidenceTests'].authority,
                                             {name:digest(raw) for name,raw in self.contents.items()})
        pin = patch.object(release, 'PRIVATE_69203_SHA256', self.private_pin)
        pin.start()
        self.addCleanup(pin.stop)

    @contextmanager
    def opened(self, name):
        with BytesIO(self.contents[name]) as stream:
            yield stream

    def inspect(self):
        return release.inspect_qualification(self.image, self.inspection, self.opened, self.private)

    def refresh_inventory(self):
        self.inspection = replace(self.inspection, expanded={name:digest(raw) for name,raw in self.contents.items()})

    def add_public_start(self, extra=None):
        members = self.members.copy()
        desc = json.loads(members[DESCRIPTION_MEMBER])
        profile = {'buildVersion':'69200', 'productCommit':'3'*40, 'productTree':'4'*40}
        raw = _encoded({'releaseProfile':profile, **(extra or {})})
        pin = digest(raw)
        desc['starts'].append({**profile, 'manifestSHA256':pin, 'manifest':'mac-or-carried', 'adapter':None})
        desc['starts'].sort(key=lambda row:row['manifestSHA256'])
        members[DESCRIPTION_MEMBER] = _encoded(desc)
        members[carried_member(pin)] = raw
        return members

    def select_members(self, members):
        self.contents[RESOURCE] = members[DESCRIPTION_MEMBER]
        self.refresh_inventory()
        self.inspection = replace(self.inspection, program=ENGINE_TESTS['EngineEvidenceTests'].emit(members))

    def inspect_engine_file(self, **changes):
        path = self.image.with_name('qualified-engine-image')
        path.write_bytes(b'earlier qualified image')
        inspection = replace(self.inspection, image=digest(path.read_bytes()), **changes)
        return release.inspect_qualification(path, inspection, self.opened, self.private)

    def evidence(self, candidate):
        prior = self.inspect_engine_file()
        def proof(row, image, start=None):
            return release.Result(row, image, 'PASS', digest(_encoded([image, start, row])), start)
        checks = [proof(row, prior.image) for row in release.ENGINE_CHECKS]
        engine = release.EngineQualification(prior.image, checks)
        starts = [(pin, proof(row, candidate.image, pin)) for pin, row in candidate.start_rows]
        return prior, engine, starts

    def test_all_expanded_issuer_descriptions_must_match_the_program(self):
        more_starts = self.add_public_start()[DESCRIPTION_MEMBER]
        self.contents[RESOURCE] = more_starts
        self.refresh_inventory()
        with self.assertRaises(ValueError):
            self.inspect()
        self.contents[RESOURCE] = self.members[DESCRIPTION_MEMBER]
        self.contents[str(Path('nested')/DESCRIPTION_RESOURCE)] = more_starts
        self.refresh_inventory()
        with self.assertRaises(ValueError):
            self.inspect()

    def test_missing_issuer_resource_refuses_despite_similar_suffix(self):
        raw = self.contents.pop(RESOURCE)
        self.refresh_inventory()
        with self.assertRaises(ValueError):
            self.inspect()
        self.contents['carrier/Unrelated'+str(DESCRIPTION_RESOURCE)] = raw
        self.refresh_inventory()
        with self.assertRaises(ValueError):
            self.inspect()

    def test_private_terms_stay_out_of_results_reports_streams_and_refusals(self):
        stdout, stderr = StringIO(), StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            candidate = self.inspect()
            prior, engine, starts = self.evidence(candidate)
            eligible = release.check_publication(candidate, prior, engine, starts)
            self.contents['carrier/Users/'+'fixture/doc'] = b'public'
            self.refresh_inventory()
            with self.assertRaisesRegex(ValueError, '^Private installer data found[.]$') as refusal:
                self.inspect()
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(stderr.getvalue(), '')
        fields = repr((candidate, prior, engine, starts, eligible, str(refusal.exception))).encode()
        # UID can occur by chance inside a hex digest; check the keyed numeric form.
        for term in (b'/Users/'+b'fixture', b'fixture', b'"uid":803', b'"uid": 803',
                     b'ab'*20, b'AB'*20, b'ad'*32+b':'+b'bc'*20):
            self.assertNotIn(term, fields)

    def test_private_token_in_expanded_member_name_is_refused_without_echo(self):
        self.contents['carrier/Users/'+'fixture/doc'] = b'public'
        self.refresh_inventory()
        with self.assertRaisesRegex(ValueError, '^Private installer data found[.]$'):
            self.inspect()

    def test_private_token_in_carried_member_body_is_refused_without_echo(self):
        self.select_members(self.add_public_start({'note':'/Users/'+'fixture/build'}))
        with self.assertRaisesRegex(ValueError, '^Private installer data found[.]$'):
            self.inspect()

    def test_sealed_private_manifest_and_missing_mac_adapter_refuse(self):
        description = json.loads(self.members[DESCRIPTION_MEMBER])
        for change in ('carried-private', 'missing-adapter'):
            with self.subTest(change=change):
                if change == 'carried-private':
                    altered = dict(self.members)
                    public = next(start for start in description['starts'] if start['manifest']=='mac-or-carried')
                    name = carried_member(public['manifestSHA256'])
                    old = json.loads(self.members[name])
                    old['localSigning'] = {'certificateSHA1':'cd'*20}
                    raw = _encoded(old)
                    altered.pop(name)
                    public['manifestSHA256'] = digest(raw)
                    altered[carried_member(digest(raw))] = raw
                else:
                    description = json.loads(self.members[DESCRIPTION_MEMBER])
                    private = next(start for start in description['starts'] if start['manifest']=='mac')
                    private['adapter'] = None
                    altered = self.members.copy()
                description['starts'].sort(key=lambda row:row['manifestSHA256'])
                altered[DESCRIPTION_MEMBER] = _encoded(description)
                # Construct deliberately invalid synthetic bytes. Restore both
                # builder guards before invoking the actual publication reader.
                with patch('installer_release_description.decode'), patch('installer_release_description.verify_carried'):
                    self.select_members(altered)
                with self.assertRaises(ValueError):
                    self.inspect()

    def test_one_passing_row_cannot_cover_two_public_starts(self):
        self.select_members(self.add_public_start())
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        rows = [i for i,(_,result) in enumerate(starts) if result.name == 'update']
        self.assertEqual(len(rows), 2)
        first, second = rows
        second_pin, second_row = starts[second]
        for wrong in (starts[first][1], replace(second_row, report=starts[first][1].report),
                      replace(second_row, start=starts[first][0]), replace(second_row, start=None)):
            with self.subTest(result=wrong), self.assertRaises(ValueError):
                rows = list(starts)
                rows[second] = (second_pin, wrong)
                release.check_publication(candidate, prior, engine, rows)

    def test_each_private_start_row_needs_its_own_report(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        first = next(result for _, result in starts if result.name == '2a')
        reused = [(pin, replace(result, report=first.report) if result.name == '2b' else result)
                  for pin, result in starts]
        with self.assertRaises(ValueError):
            release.check_publication(candidate, prior, engine, reused)

    def test_engine_checks_cannot_claim_a_start(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        checks = [replace(engine.results[0], start=starts[0][0]), *engine.results[1:]]
        with self.assertRaises(ValueError):
            release.check_publication(candidate, prior, replace(engine, results=checks), starts)

    def test_inspection_writes_no_files_and_private_manifest_errors_are_generic(self):
        before = {p.name: p.read_bytes() for p in self.image.parent.iterdir()}
        self.inspect()
        incomplete = json.loads(self.private)
        incomplete['releaseProfile']['buildVersion'] = '0'
        raw = _encoded(incomplete)
        stdout, stderr = StringIO(), StringIO()
        with patch.object(release, 'PRIVATE_69203_SHA256', digest(raw)), redirect_stdout(stdout), redirect_stderr(stderr):
            with self.assertRaisesRegex(ValueError, '^Incomplete private reference manifest[.]$'):
                release.inspect_qualification(self.image, self.inspection, self.opened, raw)
        self.assertEqual((stdout.getvalue(), stderr.getvalue()), ('', ''))
        self.assertEqual({p.name: p.read_bytes() for p in self.image.parent.iterdir()}, before)

    def test_engine_report_for_an_unmeasured_file_is_refused(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        unmeasured = digest(b'image which was never inspected')
        claimed = replace(engine, image=unmeasured, results=[replace(row,image=unmeasured) for row in engine.results])
        with self.assertRaises(ValueError):
            release.check_publication(candidate, prior, claimed, starts)

    def test_qualification_requires_no_passing_rows_and_publication_requires_all(self):
        candidate = self.inspect()
        with self.assertRaises(ValueError):
            release.check_publication(candidate, None, None, [])
        prior, engine, starts = self.evidence(candidate)
        self.assertEqual(len(starts), 3)
        self.assertEqual(release.check_publication(candidate, prior, engine, starts), self.image_sha)
        for missing in range(len(starts)):
            with self.assertRaises(ValueError):
                release.check_publication(candidate, prior, engine, starts[:missing]+starts[missing+1:])

    def test_engine_evidence_is_one_qualified_file_with_all_required_checks(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        for index in range(len(engine.results)):
            for change in (dict(status='NOT RUN'), dict(report=''), dict(image=self.image_sha)):
                checks = list(engine.results)
                checks[index] = replace(checks[index], **change)
                with self.assertRaises(ValueError):
                    release.check_publication(candidate, prior, replace(engine, results=checks), starts)
        altered_program = ENGINE_TESTS['changed_member'](self.inspection.program, 'installer_unified_entry.py',
                                                       lambda raw:raw+b'\n')
        altered_authority = {**self.inspection.authority_inputs, 'profile':b'different fixture profile'}
        for changed in (self.inspect_engine_file(program=altered_program),
                        self.inspect_engine_file(authority_inputs=altered_authority)):
            with self.assertRaises(ValueError):
                release.check_publication(candidate, changed, engine, starts)
        for bad in (replace(engine, results=engine.results[:-1]), replace(engine, results=engine.results*2)):
            with self.assertRaises(ValueError):
                release.check_publication(candidate, prior, bad, starts)

    def test_start_result_binds_file_start_and_row_and_refuses_duplicates(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        pin, row = starts[0]
        for bad in ((pin, replace(row, image=engine.image)), ('e'*64, row),
                    (pin, replace(row, status='FAIL')), (pin, replace(row, report=None)),
                    (pin, replace(row, name='2b' if row.name!='2b' else '2a'))):
            with self.assertRaises(ValueError):
                release.check_publication(candidate, prior, engine, [bad]+starts[1:])
        with self.assertRaises(ValueError):
            release.check_publication(candidate, prior, engine, starts+starts[:1])

    def test_custody_and_inventory_refuse_another_image_or_other_expanded_bytes(self):
        self.inspection = replace(self.inspection, image='1'*64)
        with self.assertRaises(ValueError):
            self.inspect()
        self.inspection = replace(self.inspection, image=self.image_sha)
        self.contents['carrier/fixture.txt'] = b'changed during observation'
        with self.assertRaises(ValueError):
            self.inspect()
        self.inspection = replace(self.inspection, expanded={})
        with self.assertRaises(ValueError):
            self.inspect()

    def test_private_tokens_in_image_or_expanded_payload_refuse_without_echo(self):
        for token in (b'/Users/'+b'fixture/Docs', b'"account":"fixture"', b'"username": "fixture"',
                      b'"uid":803,', b'"'+b'/Users/'+b'fixture"', b'AB'*20,
                      b'ad'*32+b':'+b'bc'*20):
            for outer in (False, True):
                payload = b'x'*(64*1024-2)+token
                self.image.write_bytes(payload if outer else b'outer')
                self.contents['carrier/fixture.txt'] = b'public' if outer else payload
                self.inspection = replace(self.inspection, image=digest(self.image.read_bytes()),
                    expanded={name:digest(raw) for name,raw in self.contents.items()})
                with self.subTest(outer=outer), self.assertRaisesRegex(ValueError, '^Private installer data found[.]$'):
                    self.inspect()

    def test_public_word_and_longer_uid_are_not_the_private_tokens(self):
        raw = b'fixtureOS and "uid":8039, and "username":"fixtureOS" and /Users/'+b'fixtureOS/doc'
        self.contents['carrier/fixture.txt'] = raw
        self.refresh_inventory()
        self.inspect()

    def test_changed_outer_file_is_refused_when_the_expanded_members_finish(self):
        @contextmanager
        def changing(name):
            self.image.write_bytes(b'changed after the initial hash')
            with self.opened(name) as stream:
                yield stream
        with self.assertRaisesRegex(ValueError, 'changed during inspection'):
            release.inspect_qualification(self.image, self.inspection, changing, self.private)

    def test_private_origin_and_the_sealed_bridge_start_are_independently_bound(self):
        with self.assertRaises(ValueError):
            release.inspect_qualification(self.image, self.inspection, self.opened, self.private+b' ')
        with patch.object(release, 'PRIVATE_69203_SHA256', digest(self.private+b' ')):
            with self.assertRaises(ValueError):
                release.inspect_qualification(self.image, self.inspection, self.opened, self.private+b' ')

    def test_engine_evidence_reuse_never_reuses_previous_file_rows(self):
        candidate = self.inspect()
        prior, engine, starts = self.evidence(candidate)
        self.image.write_bytes(b'another image with the same issuer')
        self.inspection = replace(self.inspection, image=digest(self.image.read_bytes()))
        newer = self.inspect()
        with self.assertRaises(ValueError):
            release.check_publication(newer, prior, engine, starts)
        _, _, current = self.evidence(newer)
        self.assertEqual(release.check_publication(newer, prior, engine, current), newer.image)


class OuterZipDirectoryTimeTests(unittest.TestCase):
    def setUp(self):
        import os
        from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK
        from installer_release_command import AppleTools, measure
        from rollback_kit import encoded, inventory
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.work=Path(folder.name).resolve()
        outer=self.work/'Install zeroOS.app'
        outer.mkdir()
        (outer/'tools/sub').mkdir(parents=True)
        (outer/'ordinary').mkdir()
        (outer/'ordinary/item').write_bytes(b'target')
        (outer/'tools/sub/alias').symlink_to('../../ordinary/item')
        fields, mounted = {}, []
        for row in inventory(outer):
            name=row['path']
            fd=os.open(outer/name,os.O_RDONLY|(_DARWIN_SYMLINK if row['type']=='symlink' else 0))
            try:
                fields[name]=_Native().metadata(fd,os.fstat(fd))
            finally:
                os.close(fd)
            fields[name][4]=1700000001123456789
            if name!='.':
                kind={'symlink':'link','directory':'directory','file':'text'}[row['type']]
                mounted.append(dict(path=name,type=kind,mode=row['mode'],sha256=row.get('sha256'),
                                    metadataSHA256=digest(encoded(fields[name]))))
        group=encoded(dict(version=1,kind='product-source',mounted=mounted,nested=[]))
        ref=digest(group)
        (self.work/'role-inputs').mkdir()
        (self.work/'role-inputs'/(ref+'.json')).write_bytes(group)
        policy=encoded(dict(version=3,imageSHA256='a'*64,inputSHA256s=[ref],
                            identityPins=[],rootMetadataSHA256=digest(encoded(fields['.']))))
        self.pin=digest(policy)
        (self.work/'outer-role-policy.json').write_bytes(policy)
        (self.work/'outer-role-metadata.json').write_bytes(encoded(fields))
        self.archive=self.work/'packed.zip'
        tools=AppleTools(SCRIPTS.parent,dict(outerRolePolicySha256=self.pin),self.work)
        tools.pack_outer(outer,self.archive)
        tools.unpack_outer(self.archive,self.work/'unpacked')
        self.opened=self.work/'unpacked'/outer.name

    def check(self):
        # 205 X22: the stage 7 readback keeps its structure checks without any content scan.
        from installer_release_command import measure
        from installer_release_image import verify_outer_archive
        return verify_outer_archive(self.archive,measure(self.archive),self.work,self.opened,self.pin)

    def test_ditto_readback_of_approved_symlink_parent(self):
        self.assertNotEqual((self.opened/'tools/sub').stat().st_mtime_ns,1700000001000000000)
        self.assertEqual(self.check(),5)

    def test_changed_link_target(self):
        link=self.opened/'tools/sub/alias'
        link.unlink()
        link.symlink_to('../../ordinary')
        with self.assertRaises(ValueError): self.check()

    def test_changed_parent_mode(self):
        parent=self.opened/'tools/sub'
        parent.chmod((parent.stat().st_mode & 0o777)^0o040)
        with self.assertRaises(ValueError): self.check()

    def test_unrelated_directory_time(self):
        import os
        os.utime(self.opened/'ordinary',ns=(1800000000000000000,)*2)
        with self.assertRaises(ValueError): self.check()

    def test_conflicting_local_or_central_zip_time(self):
        import struct
        import zipfile
        original=self.archive.read_bytes()
        with zipfile.ZipFile(self.archive) as archive:
            entry=archive.getinfo(self.opened.name+'/tools/sub/')
            local=entry.header_offset
            central=original.index(entry.filename.encode()+entry.extra,archive.start_dir)
            ux_offsets=(local+30+len(entry.filename.encode())+8,central+len(entry.filename.encode())+8)
        for offset in ux_offsets:
            with self.subTest(header_offset=offset):
                tampered=bytearray(original)
                struct.pack_into('<I',tampered,offset,1700000002)
                self.archive.write_bytes(tampered)
                with self.assertRaises(ValueError): self.check()

    def test_missing_explicit_parent_zip_entry(self):
        import zipfile
        replacement=self.work/'implicit.zip'
        with zipfile.ZipFile(self.archive) as source,zipfile.ZipFile(replacement,'w') as dest:
            for entry in source.infolist():
                if entry.filename!=self.opened.name+'/tools/sub/':
                    dest.writestr(entry,source.read(entry))
        self.archive=replacement
        with self.assertRaises(ValueError): self.check()

    def test_archived_parent_time(self):
        import os
        import subprocess
        outer=self.work/self.opened.name
        os.utime(outer/'tools/sub',ns=(1700000007000000000,)*2)
        self.archive=self.work/'changed.zip'
        subprocess.run(['/usr/bin/ditto','-c','-k','--norsrc','--keepParent',str(outer),str(self.archive)],check=True,
                       env={'PATH':'/usr/bin:/bin','LC_ALL':'C','TZ':'UTC'})
        with self.assertRaises(ValueError): self.check()




    def test_indirect_link_ancestor_time_must_match(self):
        import os
        self.assertEqual(self.check(),5)
        os.utime(self.opened/'tools',ns=(1800000000000000000,)*2)
        with self.assertRaises(ValueError): self.check()

    def test_ditto_packs_utc_dos_time(self):
        import zipfile
        with zipfile.ZipFile(self.archive) as archive:
            entry=archive.getinfo(self.opened.name+'/tools/sub/')
            self.assertEqual(entry.date_time,(2023,11,14,22,13,22))

    def test_foreign_signing_shell_accepts_utc_archive(self):
        import os
        import time
        try:
            with patch.dict(os.environ,TZ='Pacific/Kiritimati'):
                time.tzset()
                self.assertNotEqual(time.localtime(1700000002)[:6],time.gmtime(1700000002)[:6])
                self.assertEqual(self.check(),5)
        finally:
            time.tzset()

    def test_changed_dos_time_in_either_header(self):
        import zipfile
        original=self.archive.read_bytes()
        with zipfile.ZipFile(self.archive) as archive:
            entry=archive.getinfo(self.opened.name+'/tools/sub/')
            name_at=original.index(entry.filename.encode()+entry.extra,archive.start_dir)
            central=name_at-46
            self.assertEqual(original[central:central+4],b'PK\x01\x02')
        self.assertEqual(self.check(),5)
        for offset in (entry.header_offset+10,central+12):
            with self.subTest(offset=offset):
                tampered=bytearray(original)
                tampered[offset]^=1
                self.archive.write_bytes(tampered)
                with self.assertRaises(ValueError): self.check()


class OuterRolePolicyTests(unittest.TestCase):
    def test_outer_projection_refuses_content_link_and_metadata_substitution(self):
        import os
        from installer_checkpoint_walk import _Native, _DARWIN_SYMLINK
        from installer_release_image import _outer_projection
        from rollback_kit import encoded
        scope=tempfile.TemporaryDirectory()
        self.addCleanup(scope.cleanup)
        work=Path(scope.name).resolve()
        outer=work/'outer'
        outer.mkdir()
        (work/'role-inputs').mkdir()
        member=outer/'member'
        baseline=work/'outer-role-metadata.json'

        def approve(category,kind):
            fields={}
            for name,path in [('.',outer),*((p.name,p) for p in outer.iterdir())]:
                fd=os.open(path,os.O_RDONLY|(_DARWIN_SYMLINK if path.is_symlink() else 0))
                try:
                    fields[name]=_Native().metadata(fd,os.fstat(fd))
                finally:
                    os.close(fd)
            payload=os.fsencode(os.readlink(member)) if member.is_symlink() else member.read_bytes()
            row=dict(path='member',type=kind,mode=fields['member'][0],sha256=digest(payload),
                     metadataSHA256=digest(encoded(fields['member'])))
            mounted=[row]
            for name in ('first','other'):
                if (outer/name).exists():
                    mounted.append(dict(path=name,type='text',mode=fields[name][0],sha256=digest(b'target'),
                                        metadataSHA256=digest(encoded(fields[name]))))
            group=encoded(dict(version=1,kind=category,mounted=mounted,nested=[]))
            ref=digest(group)
            (work/'role-inputs'/(ref+'.json')).write_bytes(group)
            policy=encoded(dict(version=3,imageSHA256='a'*64,inputSHA256s=[ref],
                                identityPins=[],rootMetadataSHA256=digest(encoded(fields['.']))))
            (work/'outer-role-policy.json').write_bytes(policy)
            baseline.write_bytes(encoded(fields))
            return digest(policy),fields

        for category in ('product-source','locked-dependency','signed-code'):
            with self.subTest(category=category):
                link=category=='signed-code'
                if link:
                    for target in ('first','other'):(outer/target).write_bytes(b'target')
                    member.symlink_to('first')
                else:member.write_bytes(b'original')
                pin,_=approve(category,'link' if link else 'text')
                _outer_projection(work,pin,outer,preparing=True)
                if link:
                    member.unlink()
                    member.symlink_to('other')
                else:member.write_bytes(b'replaced')
                with self.assertRaises(ValueError):
                    _outer_projection(work,pin,outer,preparing=True)
            member.unlink()

        member.write_bytes(b'constant')
        pin,fields=approve('product-source','text')
        original=_Native.metadata
        for index,value in ((1,fields['member'][1]+1),(3,1),(5,'b'*64),(6,[['synthetic',1,'b'*64]])):
            def changed(native,fd,info):
                measured=original(native,fd,info)
                if info.st_ino==member.stat().st_ino:
                    measured[index]=value
                return measured
            with self.subTest(field=index),patch.object(_Native,'metadata',changed):
                baseline.write_bytes(encoded(fields))
                with self.assertRaises(ValueError):
                    _outer_projection(work,pin,outer,preparing=True)
                forged=list(fields['member'])
                forged[index]=value
                baseline.write_bytes(encoded({**fields,'member':forged}))
                with self.assertRaises(ValueError):
                    _outer_projection(work,pin,outer,preparing=True)


    def test_prepared_policy_is_bound_on_the_real_zip_and_every_input_is_authenticated(self):
        import os
        from installer_checkpoint_walk import _Native
        from installer_release_command import AppleTools, measure
        from installer_release_image import verify_outer_archive
        from rollback_kit import encoded
        scope=tempfile.TemporaryDirectory()
        self.addCleanup(scope.cleanup)
        work=Path(scope.name).resolve()
        outer=work/'Install zeroOS.app'
        outer.mkdir()
        member=outer/'presenter.txt'
        member.write_text('reviewed template')
        member.chmod(0o644)
        fields={}
        for name,path in (('.',outer),(member.name,member)):
            fd=os.open(path,os.O_RDONLY)
            try:
                fields[name]=_Native().metadata(fd,os.fstat(fd))
            finally:
                os.close(fd)
            fields[name][4]=1700000000000000000
        row=dict(path=member.name,type='text',mode=0o644,sha256=measure(member),
                 metadataSHA256=digest(encoded(fields[member.name])))
        group=dict(version=1,kind='generated-release-data',mounted=[row],nested=[])
        raw=encoded(group)
        key=digest(raw)
        refs=work/'role-inputs'
        refs.mkdir()
        evidence=refs/(key+'.json')
        evidence.write_bytes(raw)
        data=dict(version=3,imageSHA256='a'*64,inputSHA256s=[key],
                  identityPins=[],rootMetadataSHA256=digest(encoded(fields['.'])))
        policy=work/'outer-role-policy.json'
        policy.write_bytes(encoded(data))
        baseline=work/'outer-role-metadata.json'
        baseline.write_bytes(encoded(fields))
        pin=measure(policy)
        tools=AppleTools(SCRIPTS.parent,dict(outerRolePolicySha256=pin),work)
        member.write_text('final generated presenter fixture')
        archive=work/'submitted.zip'
        tools.pack_outer(outer,archive)
        tools.unpack_outer(archive,work/'opened')
        opened=work/'opened'/outer.name
        def check():
            return verify_outer_archive(archive,measure(archive),work,opened,pin)
        self.assertEqual(check(),1)
        for file,other in ((policy,encoded(dict(data,identityPins=[[1,digest(b'x')]]))),
                           (evidence,encoded(dict(group,kind='signed-code'))),
                           (baseline,encoded({**fields,'.':[0o700]+fields['.'][1:]}))):
            with self.subTest(changed=file.name):
                original=file.read_bytes()
                file.write_bytes(other)
                with self.assertRaises(ValueError):
                    check()
                file.write_bytes(original)
        (opened/member.name).chmod(0o600)
        with self.assertRaises(ValueError):
            check()
        (opened/member.name).chmod(0o644)
        (opened/'unreviewed').write_text('extra')
        with self.assertRaises(ValueError):
            check()


if __name__ == '__main__':
    unittest.main()
