"""Explicit, single-process proof of fresh publication receipts on disposable APFS images."""

from contextlib import contextmanager
import ctypes
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import stat
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid

import installer_transaction as publication


# Use the same image custody and bounded detach code as registered external-root qualification.
Images = runpy.run_path(str(Path(__file__).with_name('installer-external-root.test.py')))['Images']
LEGACY_READ = publication._record
ATOMIC_WRITE = publication._write
DOMAIN = b'zeroos-disposable-publication-v2\0'
FORMAT = 'zeroos-publication-remount-fixture/2'
VOLUME_PATTERN = re.compile(r'zeroos-external-fixture-[a-f0-9]{20}\Z')


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


class OpenVolume:
    """Hold the known fixture mount, and pair its UUID with each independently opened slot."""
    def __init__(self, mount_fd):
        self.mount_fd = mount_fd
        # Darwin SDK attrlist requests RETURNED_ATTRS and VOL_INFO|VOL_UUID on the mount root.
        request = struct.pack('=HH5I', 5, 0, 0x80000000, 0x80040000, 0, 0, 0)
        result = ctypes.create_string_buffer(40)
        getter = ctypes.CDLL(None, use_errno=True).fgetattrlist
        getter.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_ulong]
        getter.restype = ctypes.c_int
        if getter(mount_fd, request, result, len(result), 0):
            raise OSError(ctypes.get_errno(), 'The fixture volume UUID is unavailable.')
        length, _, returned_volume, _, _, _, raw_uuid = struct.unpack('=I5I16s', result.raw)
        self.uuid = uuid.UUID(bytes=raw_uuid).int
        if length != len(result) or not returned_volume & 0x40000 or self.uuid == 0:
            raise ValueError('The fixture volume UUID is unavailable.')

    def observe(self, path):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        try:
            fd = os.open(path, flags)
        except FileNotFoundError:
            return None
        try:
            item = os.fstat(fd)
            if (item.st_dev != os.fstat(self.mount_fd).st_dev or item.st_uid != os.getuid()
                    or item.st_mode & 0o022
                    or not (stat.S_ISDIR(item.st_mode) or stat.S_ISREG(item.st_mode) and item.st_nlink == 1)
                    or not os.path.samestat(item, path.lstat())):
                raise ValueError('The fixture slot is not a selected original.')
            # The enclosing version defines element 0 as a 128-bit volume UUID, independent of st_dev.
            return [self.uuid, item.st_ino]
        finally:
            os.close(fd)


class SealedReceipt:
    """The synthetic composition changes receipt I/O and object identity only."""
    def __init__(self, base, transaction, key):
        mount = base.parents[2]
        if (mount.parent != Path('/Volumes') or not VOLUME_PATTERN.fullmatch(mount.name)
                or base != mount/'owner'/'Data'/'qualification' or base.resolve(strict=True) != base
                or not isinstance(key, bytes) or len(key) != 32 or not isinstance(transaction, uuid.UUID)):
            raise ValueError('A fresh, scoped APFS qualification volume and transaction are required.')
        self.mount, self.base, self.key = mount, base, key
        self.path = base/'epoch-publications'/(str(transaction)+'.json')
        self.transaction = str(transaction)

    @contextmanager
    def opened(self, moves):
        root_fd = os.open(self.mount, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            observer = OpenVolume(root_fd)
            scope = {'format': FORMAT, 'transaction': self.transaction, 'root': observer.observe(self.base),
                     'history': observer.observe(self.path.parent)}
            if scope['root'] is None or scope['history'] is None:
                raise ValueError('The selected fixture scope is unavailable.')
            permitted = {slot for move in moves for slot in (move.source, move.destination)}
            for slot in permitted:
                if (self.base not in slot.parents or self.path.parent in slot.parents
                        or slot.parent.resolve(strict=True) != slot.parent):
                    raise ValueError('Publication must stay inside the synthetic package slots.')

            def identify(slot):
                if slot not in permitted or slot.parent.resolve(strict=True) != slot.parent:
                    raise ValueError('An unselected fixture slot was requested.')
                return observer.observe(slot)

            def signature(body):
                return hmac.digest(self.key, DOMAIN + encoded([scope, body]), 'sha256').hex()

            def decode(raw):
                envelope = json.loads(raw)
                if (not isinstance(envelope, dict) or set(envelope) != {'scope', 'body', 'mac'}
                        or envelope['scope'] != scope or not isinstance(envelope['mac'], str)
                        or not hmac.compare_digest(envelope['mac'], signature(envelope['body']))):
                    raise ValueError('The synthetic publication receipt is invalid.')
                body = envelope['body']
                if (not isinstance(body, dict) or body.get('version') != 2
                        or not isinstance(body.get('identities'), list)
                        or not all(isinstance(row, list) and len(row) == 2 and row[0] == observer.uuid
                                   and type(row[1]) is int and 0 < row[1] < 2**64 for row in body['identities'])):
                    raise ValueError('The synthetic publication identities are invalid.')
                return body

            def read(path):
                if path != self.path:
                    raise ValueError('A different receipt was requested.')
                return publication._validated_record(path, decode)

            def write(path, body):
                if path != self.path:
                    raise ValueError('A different receipt was requested.')
                ATOMIC_WRITE(path, {'scope': scope, 'body': body, 'mac': signature(body)})

            # Strictly within this single-threaded fixture process. The installed composition always
            # dispatches the original functions. Frontiers, rename, fsync, rollback and commit stay real.
            with patch.multiple(publication, _identity=identify, _write=write, _record=read):
                yield
        finally:
            os.close(root_fd)


def fixture_layout(data, seed):
    base = data/'qualification'
    stage, live, retained = (base/name for name in ('stage', 'live', 'previous'))
    history = base/'epoch-publications'
    moves = [publication.Move('retain-'+role, live/role, retained/role) for role in ('controller', 'viewer')]
    moves.extend(publication.Move('publish-'+role, stage/role, live/role)
                 for role in ('inventory', 'runtime', 'viewer', 'controller'))
    if seed:
        for folder in (history, stage, live, retained):
            folder.mkdir(parents=True, mode=0o700)
        for move in moves:
            if move.step == 'publish-inventory':
                move.source.write_bytes(b'fixture inventory')
            else:
                move.source.mkdir(mode=0o700)
                (move.source/'marker').write_text(move.step)
    return base, moves


class Halt(Exception):
    pass


class PublicationRemountTests(unittest.TestCase):
    def test_publication_on_actual_remount(self):
        if sys.platform != 'darwin' or os.getuid() == 0:
            self.fail('This explicit qualification needs a non-root macOS user.')
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            primary, control = Images(Path(folder)), Images(Path(folder))
            image, reserve = primary.create(), control.create()
            key, operation = secrets.token_bytes(32), uuid.uuid4()
            anchors = ['synthetic previous package', 'synthetic next package']
            with primary.attach(image) as data:
                base, moves = fixture_layout(data, True)
                receipt = SealedReceipt(base, operation, key)
                originals = [(m.source.stat().st_ino, m.source.is_dir()) for m in moves]
                with receipt.opened(moves):
                    publication.begin(receipt.path, moves, anchors=anchors)
                    original_rename = publication.rename_excl

                    def interrupt_inventory(src, dst):
                        original_rename(src, dst)
                        if dst == moves[2].destination:
                            raise Halt()

                    with patch.object(publication, 'rename_excl', interrupt_inventory), self.assertRaises(Halt):
                        publication.publish_closed(receipt.path, moves, anchors=anchors)
                    self.assertEqual(publication.report(receipt.path)['attempted'], 3)
                with self.assertRaises(ValueError):
                    LEGACY_READ(receipt.path)
                saved = receipt.path.read_bytes()
                old = moves[2].destination.stat()
            with control.attach(reserve) as other:
                foreign, other_moves = fixture_layout(other, True)
                copied = SealedReceipt(foreign, operation, key)
                copied.path.write_bytes(saved)
                copied.path.chmod(0o600)
                with copied.opened(other_moves):
                    # Check the authenticated scope before any move-path binding is consulted.
                    with self.assertRaises(ValueError):
                        publication.report(copied.path)
                    with self.assertRaises(ValueError):
                        publication.recover(copied.path, other_moves, anchors=anchors)
                self.assertEqual(copied.path.read_bytes(), saved)
                with primary.attach(image) as data:
                    base, moves = fixture_layout(data, False)
                    receipt = SealedReceipt(base, operation, key)
                    inventory = moves[2].destination
                    self.assertNotEqual(old.st_dev, inventory.stat().st_dev)
                    self.assertEqual(old.st_ino, inventory.stat().st_ino)
                    wrong = SealedReceipt(base, operation, secrets.token_bytes(32))
                    with wrong.opened(moves), self.assertRaises(ValueError):
                        publication.recover(wrong.path, moves, anchors=anchors)
                    self.assertEqual(receipt.path.read_bytes(), saved)
                    with receipt.opened(moves):
                        def verify_previous_apps():
                            found = publication.owned_originals(receipt.path, moves, anchors=anchors)
                            self.assertEqual(set(found), {'retain-controller', 'retain-viewer'})
                            for step, slot in found.items():
                                self.assertEqual((slot/'marker').read_text(), step)

                        for edit in ('version', 'identity', 'legacy'):
                            envelope = json.loads(saved)
                            if edit == 'version':
                                envelope['scope']['format'] = 'unknown'
                            elif edit == 'identity':
                                envelope['body']['identities'][2][1] += 1
                            else:
                                envelope = envelope['body']
                                envelope['identities'] = [[old.st_dev, pair[1]] for pair in envelope['identities']]
                            ATOMIC_WRITE(receipt.path, envelope)
                            refused = receipt.path.read_bytes()
                            with self.assertRaises(ValueError):
                                publication.recover(receipt.path, moves, anchors=anchors)
                            self.assertEqual(receipt.path.read_bytes(), refused)
                            self.assertEqual(inventory.stat().st_ino, old.st_ino)
                        receipt.path.write_bytes(saved)
                        saved_object = inventory.with_name('saved-original')
                        inventory.rename(saved_object)
                        inventory.write_bytes(saved_object.read_bytes())
                        with self.assertRaises(ValueError):
                            publication.recover(receipt.path, moves, anchors=anchors)
                        self.assertTrue(inventory.is_file())
                        self.assertFalse(moves[2].source.exists())
                        self.assertEqual(publication.report(receipt.path)['state'], 'rollback-incomplete')
                        inventory.unlink()
                        saved_object.rename(inventory)
                        publication.recover(receipt.path, moves, anchors=anchors, verify_originals=verify_previous_apps)
                        self.assertEqual(publication.report(receipt.path)['state'], 'rolled-back')
                        final = receipt.path.read_bytes()
                        with patch.object(publication, 'rename_excl', side_effect=AssertionError('unexpected rename')):
                            publication.recover(receipt.path, moves, anchors=anchors)
                        self.assertEqual(final, receipt.path.read_bytes())
                    self.assertEqual(originals, [(m.source.stat().st_ino, m.source.is_dir()) for m in moves])
                    self.assertEqual(moves[2].source.read_bytes(), b'fixture inventory')
                    for move in (m for m in moves if m.step != 'publish-inventory'):
                        self.assertEqual((move.source/'marker').read_text(), move.step)
                    committed = SealedReceipt(base, uuid.uuid4(), key)
                    with committed.opened(moves):
                        publication.begin(committed.path, moves, anchors=anchors)
                        publication.publish_closed(committed.path, moves, anchors=anchors)
                        publication.commit_checked(committed.path, moves, anchors=anchors)
                        self.assertEqual(publication.report(committed.path)['state'], 'committed')
            self.assertFalse(os.path.lexists(primary.mount))
            self.assertFalse(os.path.lexists(control.mount))
        print('PASS: sealed fixture publication recovered across an APFS device-number change.', flush=True)
        print('PASS: legacy, wrong-root, wrong-key, altered and replacement identities refused.', flush=True)



    def test_fresh_pending_receipt_on_actual_remount(self):
        from installer_volume_identity import _opened_volume

        if sys.platform != 'darwin' or os.getuid() == 0:
            self.fail('This explicit qualification needs a non-root macOS user.')
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            primary, control, spare = (Images(Path(folder)) for _ in range(3))
            image, reserve, alternate = primary.create(), control.create(), spare.create()
            receipt_name = str(uuid.uuid4())+'.json'

            def layout(data):
                base = data/'fresh-publication'
                stage, live, history = (base/name for name in ('stage', 'live', 'history'))
                moves = [publication.Move('publish-'+role, stage/role, live/role)
                         for role in ('inventory', 'runtime', 'viewer', 'controller')]
                return history/receipt_name, moves

            with primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                receipt, moves = layout(data)
                for parent in (receipt.parent, moves[0].source.parent, moves[0].destination.parent):
                    parent.mkdir(parents=True, mode=0o700)
                for move in moves:
                    move.source.write_text(move.step)
                selected = volume.identity_at(moves[0].source.parent)
                base_anchors = ['synthetic verified package', 'synthetic selected root', selected]
                observed_uuid = selected[0]
                bound = publication.fresh_publication_anchors(receipt, moves, base_anchors, volume, observed_uuid)
                publication.begin(receipt, moves, anchors=bound)
                rename = publication.rename_excl

                def interrupt_after_publication(source, destination):
                    rename(source, destination)
                    raise Halt()

                with patch.object(publication, 'rename_excl', interrupt_after_publication), self.assertRaises(Halt):
                    publication.publish_closed(receipt, moves, anchors=bound)
                before = receipt.read_bytes()
                moved = moves[0].destination.lstat()
                self.assertEqual(publication.report(receipt)['state'], 'publishing')

            with control.attach(reserve), _opened_volume(control.mount) as foreign:
                with primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                    receipt, moves = layout(data)
                    published = moves[0].destination
                    self.assertNotEqual(published.lstat().st_dev, moved.st_dev)
                    self.assertEqual(published.lstat().st_ino, moved.st_ino)

                    def recheck_selection():
                        self.assertEqual(volume.identity_at(moves[0].source.parent), selected)

                    with self.assertRaises(ValueError):
                        publication.recover_fresh_publication(receipt, moves, anchors=base_anchors, volume=foreign,
                                                              volume_uuid=observed_uuid, verify_selection=recheck_selection)
                    self.assertEqual(receipt.read_bytes(), before)
                    def recover():
                        publication.recover_fresh_publication(
                            receipt, moves, anchors=base_anchors, volume=volume, volume_uuid=observed_uuid,
                            verify_selection=recheck_selection)

                    hard_link = published.with_name('synthetic-hardlink')
                    os.link(published, hard_link)
                    with self.assertRaises(ValueError):
                        recover()
                    self.assertEqual(receipt.read_bytes(), before)
                    hard_link.unlink()

                    original = published.with_name('preserved-inventory')
                    published.rename(original)
                    published.symlink_to(original)
                    with self.assertRaises((OSError, ValueError)):
                        recover()
                    self.assertEqual(receipt.read_bytes(), before)
                    published.unlink()
                    original.rename(published)

                    live = published.parent
                    saved_live = live.with_name('saved-live')
                    live.rename(saved_live)
                    live.symlink_to(saved_live, target_is_directory=True)
                    with self.assertRaises((OSError, ValueError)):
                        recover()
                    self.assertEqual(receipt.read_bytes(), before)
                    live.unlink()
                    saved_live.rename(live)

                    parent_identity = volume.identity_at(live)
                    published_identity = volume.identity_at(published)
                    live.rename(saved_live)
                    live.mkdir(mode=0o700)
                    held_published = saved_live/published.name
                    held_published.rename(published)
                    self.assertNotEqual(volume.identity_at(live), parent_identity)
                    self.assertEqual(volume.identity_at(published), published_identity)
                    with self.assertRaisesRegex(ValueError, 'does not match the verified installation'):
                        recover()
                    self.assertEqual(receipt.read_bytes(), before)
                    published.rename(held_published)
                    live.rmdir()
                    saved_live.rename(live)

                    published.rename(original)
                    published.write_bytes(original.read_bytes())
                    with self.assertRaises(ValueError):
                        publication.recover_fresh_publication(receipt, moves, anchors=base_anchors, volume=volume,
                                                              volume_uuid=observed_uuid, verify_selection=recheck_selection)
                    self.assertEqual(receipt.read_bytes(), before)
                    published.unlink()
                    original.rename(published)
                    reverse = publication._rename_restore_exclusive

                    class InterruptedRecovery(BaseException):
                        pass

                    def interrupt_undo(*arguments):
                        reverse(*arguments)
                        raise InterruptedRecovery()

                    with patch.object(publication, '_rename_restore_exclusive', interrupt_undo):
                        with self.assertRaises(InterruptedRecovery):
                            recover()
                    self.assertEqual(LEGACY_READ(receipt)['state'], 'rolling-back')
                    self.assertEqual(LEGACY_READ(receipt)['undone'], 0)
                    self.assertFalse(published.exists())
                    interrupted_device = moves[0].source.lstat().st_dev

                with spare.attach(alternate):
                    with primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                        receipt, moves = layout(data)
                        self.assertNotEqual(moves[0].source.lstat().st_dev, interrupted_device)
                        for _ in range(2):
                            publication.recover_fresh_publication(
                                receipt, moves, anchors=base_anchors, volume=volume, volume_uuid=observed_uuid,
                                verify_selection=recheck_selection)
                        self.assertEqual(publication.report(receipt)['state'], 'rolled-back')
                        self.assertEqual(LEGACY_READ(receipt)['identities'], json.loads(before)['identities'])
                        for move in moves:
                            self.assertEqual(move.source.read_text(), move.step)
                            self.assertFalse(move.destination.exists())
            self.assertFalse(os.path.lexists(primary.mount))
            self.assertFalse(os.path.lexists(control.mount))
            self.assertFalse(os.path.lexists(spare.mount))
        print('PASS: pending Fresh v2 receipt recovered after APFS remount and refused a wrong volume or replacement.', flush=True)
        print('PASS: a second APFS remount resumed the interrupted Fresh undo, and hard links and symlinks refused.', flush=True)


    def test_fresh_app_only_receipt_on_actual_remount(self):
        from installer_volume_identity import _opened_volume

        if sys.platform != 'darwin' or os.getuid() == 0:
            self.fail('This explicit qualification needs a non-root macOS user.')
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as folder:
            primary, control = (Images(Path(folder)) for _ in range(2))
            image, reserve = primary.create(), control.create()
            receipt_name = str(uuid.uuid4())+'.json'

            def layout(data):
                base = data/'fresh-app-only'
                stage, live, history = (base/name for name in ('stage','live','history'))
                moves = [publication.Move('publish-'+role, stage/role, live/role)
                         for role in ('inventory','runtime','viewer','controller')]
                return history/receipt_name, moves, base/'selected-config'

            with primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                receipt, moves, config = layout(data)
                for parent in (receipt.parent, moves[0].source.parent, moves[0].destination.parent):
                    parent.mkdir(parents=True, mode=0o700)
                for move in moves:
                    move.source.write_text(move.step)
                config.write_text('original config')
                volume_uuid = volume.identity_at(config)[0]
                anchors = ['synthetic verified scope', volume.identity_at(config), hashlib.sha256(config.read_bytes()).hexdigest()]
                bound = publication.fresh_publication_anchors(receipt, moves, anchors, volume, volume_uuid)
                publication.begin(receipt, moves, anchors=bound)
                publication.publish_closed(receipt, moves, anchors=bound)
                row = LEGACY_READ(receipt)
                row.update(state='rollback-incomplete', failure='selection-changed')
                publication._write(receipt, row)
                original = {move.step: volume.identity_at(move.destination) for move in moves}
                first_device = receipt.stat().st_dev
                config.write_text('new selected config')

            with control.attach(reserve), primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                receipt, moves, config = layout(data)
                self.assertNotEqual(receipt.stat().st_dev, first_device)
                intact = receipt.read_bytes()
                with self.assertRaisesRegex(ValueError, 'outside the recorded recovery order'):
                    publication.restore_app_pair(receipt, moves[2:], verify_app=lambda *_: None,
                                                 verify_restored_pair=lambda: None)
                self.assertEqual(receipt.read_bytes(), intact)

                def verify_app(step, app):
                    self.assertEqual(volume.identity_at(app), original[step])
                    self.assertEqual(app.read_text(), step)

                for _ in range(2):
                    result = publication.restore_fresh_app_pair(
                        receipt, moves, anchors=anchors, volume=volume, volume_uuid=volume_uuid,
                        verify_app=verify_app,
                        verify_restored_pair=lambda: self.assertTrue(all(not move.destination.exists() for move in moves[2:])))
                    self.assertEqual(result['state'], 'apps-restored')
                for move in moves[:2]:
                    self.assertEqual(volume.identity_at(move.destination), original[move.step])
                for move in moves[2:]:
                    self.assertEqual(volume.identity_at(move.source), original[move.step])
                self.assertEqual(config.read_text(), 'new selected config')
                self.assertEqual(LEGACY_READ(receipt)['identities'], row['identities'])
            self.assertFalse(os.path.lexists(primary.mount))
            self.assertFalse(os.path.lexists(control.mount))
        print('PASS: Fresh app-only remount retained the changed selection and restored the original tracked app IDs.', flush=True)


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-disposable-publication']:
        raise SystemExit('Run only the explicit disposable publication qualification.')
    unittest.main(argv=[sys.argv[0], '-v'])
