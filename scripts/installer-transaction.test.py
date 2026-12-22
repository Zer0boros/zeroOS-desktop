import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

import desktop_release
from installer_issuer_runtime import issuer_entry
import installer_apply as apply
import installer_transaction as tx
import installer_startup as startup
import installer_receipt
import identity_selection
import local_signing
import native_installation as native
import release_preflight
import restore_promotion
from rollback_kit import inventory


class Interrupted(BaseException):
    pass


class Fixture:
    def __init__(self, stack, *, previous=True):
        temp = stack.enter_context(tempfile.TemporaryDirectory(prefix='zeroos-installer-test-'))
        self.root = Path(temp).resolve()
        self.home = self.root/'home'
        self.apps = self.root/'Apps'
        self.support = self.home/native.SUPPORT
        self.apps.mkdir()
        (self.support/'releases').mkdir(parents=True)
        self.data = self.home/'synthetic-data'
        self.data.write_text('preserve exact original content')
        self.packages = {}
        self.incoming = self._package('new', '20')
        self.previous = self._package('old', '10') if previous else None
        self.new_slots = native.targets(self.apps, self.home, 'new')
        self.new_slots['zvid'] = self.apps/'zVid.app'
        if previous:
            self.old_slots = native.targets(self.apps, self.home, 'old')
            self.old_slots['runtime'].mkdir()
            (self.old_slots['runtime']/'owned').write_text('old')
            self.old_slots['inventory'].write_bytes((self.previous[0]/'release-inventory.json').read_bytes())
            for name, app in [('controller', 'zeroOS.app'), ('viewer', 'ZER0.app')]:
                self.old_slots[name].mkdir()
                (self.old_slots[name]/'owned').write_text('old-'+app)
            self.before = {name: native.identity(path) for name, path in self.old_slots.items()}
        # These seams replace macOS signatures and account observations only. Stage
        # copying, hashes, filesystem publication, locking and journaling are real.
        stack.enter_context(patch.object(apply, '_open_package', side_effect=lambda selection: self.packages[selection[0]]))
        stack.enter_context(patch.object(apply, 'LIVE_UPDATES_ENABLED', True))  # disposable qualification only
        stack.enter_context(patch.object(native, 'qualification_destination', return_value=None))
        stack.enter_context(patch.object(native, 'helper', return_value=None))
        stack.enter_context(patch.object(local_signing, 'verify_signed', return_value=None))
        stack.enter_context(patch.object(desktop_release, 'verify_release', return_value={}))
        stack.enter_context(patch.object(release_preflight, 'installed_release', return_value=({'releaseID':'old', 'status':'PASS'}, {}, None)))
        stack.enter_context(patch.object(apply, '_require_recovery_owner'))
        stack.enter_context(patch.object(apply, '_verify_recovery_destination'))
        stack.enter_context(patch.object(restore_promotion, 'require_services_absent'))
        stack.enter_context(patch.object(apply, '_selection_anchor', side_effect=lambda *_a, **_k: [hashlib.sha256(self.data.read_bytes()).hexdigest()]))
        self.checked = stack.enter_context(patch.object(apply, 'check_startup'))

    def _package(self, release, build):
        folder = self.root/('package-'+release)
        (folder/'releases'/release).mkdir(parents=True)
        (folder/'releases'/release/'owned').write_text(release)
        proof = folder/'release-inventory.json'
        desktop_release.write_release_inventory(folder/'releases'/release, proof)
        for app in native.APPS:
            (folder/app).mkdir()
            (folder/app/'owned').write_text(release+'-'+app)
        self.packages[folder] = {'releaseID':release, 'releaseProfile':{'buildVersion':build,'identity':{'uid':os.getuid()}},
                                 'apps':{app:inventory(folder/app) for app in native.APPS}, 'localSigning':{'fixture':True},
                                 'runtimeInventorySha256':native.sha(proof), 'keyHelper':'same-test-helper'}
        return folder, hashlib.sha256(release.encode()).hexdigest(), 'test-helper'

    def run(self, *, receipt=None, confirm=True):
        if self.previous is None or receipt:
            return apply.apply(self.home, self.apps, self.incoming, previous=self.previous, receipt=receipt, confirm_off=confirm)
        home, apps, incoming, prior = apply._verified_apply_inputs(
            self.home, self.apps, self.incoming, self.previous, receipt, confirm)
        return apply._apply_legacy(home, apps, self.incoming, self.previous, receipt, incoming, prior)

    def receipt(self):
        return next((self.support/'installer-history').glob('*.json'))

    def verify_original(self, test):
        test.assertEqual(self.data.read_text(), 'preserve exact original content')
        test.assertEqual({name:native.identity(path) for name,path in self.old_slots.items()}, self.before)
        test.assertFalse(self.new_slots['runtime'].exists())
        test.assertFalse(self.new_slots['inventory'].exists())


class FreshPublicationVolume:
    def __init__(self, uuid, root):
        self.uuid = uuid
        self.root = root

    def _identity(self, info):
        if (info.st_dev != self.root.stat().st_dev
                or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) and info.st_nlink == 1)):
            raise ValueError('Synthetic object is outside the verified volume or lacks sole custody.')
        return [self.uuid, info.st_ino]

    def identity(self, fd):
        return self._identity(os.fstat(fd))

    def identity_at(self, path):
        if not path.is_relative_to(self.root) or path.parent.resolve(strict=True) != path.parent:
            raise ValueError('Synthetic path is outside the verified volume.')
        try:
            return self._identity(path.lstat())
        except FileNotFoundError:
            return None


class EnrolledReverseReceiptTest(unittest.TestCase):
    def fixture(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        for folder in ('v2', 'v2/publications', 'stage', 'apps'):
            (root/folder).mkdir(mode=0o700)
        volume = FreshPublicationVolume(1234, root)
        owner = tx.EnrolledReceipts(root, 'a'*32, b'k'*32, 'b'*64, volume)
        moves = tuple(tx.Move(step, root/'stage'/step, root/'apps'/step) for step in tx.STEPS[2:])
        for move in moves:
            move.source.mkdir()
        path = owner.publication_path
        pub = owner.publication(moves)
        tx.begin(path, moves, anchors=[], records=pub)
        early = path.read_bytes()
        tx.publish_closed(path, moves, anchors=[], records=pub)
        return path, pub, moves, early

    def test_original_verifier_reread_requires_existing_pin_before_decode(self):
        path, pub, moves, _ = self.fixture()
        seen = []
        def check_originals():
            with patch.object(pub._reverse, 'checked', side_effect=ValueError('sentinel pin refusal')):
                with self.assertRaisesRegex(ValueError, 'record is unavailable or invalid'):
                    pub.read(path)
            seen.append(True)
        tx.recover(path, moves, anchors=[], records=pub, verify_originals=check_originals)
        self.assertEqual(seen, [True])

    def test_failed_pin_check_creates_no_staging_file(self):
        path, pub, _, _ = self.fixture()
        with pub.recovering():
            pub.read(path)
            control = pub._reverse
            with (patch.object(control, 'checked', side_effect=ValueError('sentinel pin refusal')),
                  patch.object(tx.os, 'open', wraps=tx.os.open) as opening):
                with self.assertRaisesRegex(ValueError, 'sentinel pin refusal'):
                    control.write(b'synthetic record', lambda: None)
                self.assertFalse(any(args.args[1] & os.O_CREAT for args in opening.call_args_list))
        self.assertEqual(list(path.parent.iterdir()), [path])

    def test_failed_verification_preserves_staging_member_if_identity_is_unconfirmed(self):
        path, pub, _, _ = self.fixture()
        with pub.recovering():
            pub.read(path)
            control = pub._reverse
            def unavailable():
                raise ValueError('synthetic staging check')
            with (patch.object(tx.os.path, 'samestat', wraps=tx.os.path.samestat) as same,
                  patch.object(control, 'checked', return_value=path.read_bytes())):
                # The last comparison here is cleanup's ownership check.
                same.side_effect = [True, False]
                with self.assertRaisesRegex(ValueError, 'synthetic staging check'):
                    control.write(b'synthetic record', unavailable)
        leftovers = list(path.parent.glob(path.name+'.tmp-*'))
        self.assertEqual(len(leftovers), 1)
        self.assertEqual(leftovers[0].read_bytes(), b'synthetic record')

    def test_drift_at_each_reverse_frontier_preserves_observed_state(self):
        schedule = ['write', 'read'] + ['rename', 'write'] * 4 + ['write']
        for target, operation in enumerate(schedule):
            for kind in ('same-content', 'in-place', 'earlier', 'truncated', 'foreign'):
                with self.subTest(target=target, kind=kind):
                    path, pub, moves, early = self.fixture()
                    observed = []
                    calls = []
                    def inject(name, original, *args):
                        if len(calls) == target and not observed:
                            self.assertEqual(name, operation)
                            raw = path.read_bytes()
                            if kind == 'same-content':
                                copy = path.with_suffix('.copy')
                                copy.write_bytes(raw)
                                copy.chmod(0o600)
                                os.replace(copy, path)
                            else:
                                scope = dict(pub._scope, transaction='c'*32)
                                foreign = pub.records.encode(scope, json.loads(raw)['body'])
                                raw = {'in-place':raw+b' ', 'earlier':early, 'truncated':raw[:20],
                                       'foreign':foreign}[kind]
                                path.write_bytes(raw)
                            observed.append((raw, path.stat().st_ino, [(m.source.exists(), m.destination.exists()) for m in moves]))
                        result = original(*args)
                        calls.append(name)
                        return result
                    write, rename = pub.write, pub.rename
                    def verify():
                        inject('read', pub.read, path)
                    with patch.object(pub, 'write', lambda *args: inject('write', write, *args)), patch.object(pub, 'rename', lambda *args: inject('rename', rename, *args)):
                        with self.assertRaises(ValueError):
                            tx.recover(path, moves, anchors=[], verify_originals=verify, records=pub)
                    raw, ino, slots = observed[0]
                    self.assertEqual((path.read_bytes(), path.stat().st_ino), (raw, ino))
                    self.assertEqual([(m.source.exists(), m.destination.exists()) for m in moves], slots)
                    self.assertEqual(list(path.parent.iterdir()), [path])

    def test_changed_receipt_after_scratch_fsync_cleans_only_this_writer_scratch(self):
        path, pub, moves, _ = self.fixture()
        original = path.read_bytes()
        sync = os.fsync
        touched = []
        def intervene(fd):
            sync(fd)
            if not touched:
                touched.append(True)
                self.assertEqual(len(list(path.parent.glob('*.tmp-*'))), 1)
                path.write_bytes(original[:12])
        with patch.object(os, 'fsync', intervene), self.assertRaises(ValueError):
            tx.recover(path, moves, anchors=[], records=pub)
        self.assertTrue(touched)
        self.assertEqual(list(path.parent.iterdir()), [path])
        self.assertEqual(path.read_bytes(), original[:12])
        self.assertTrue(all(not m.source.exists() and m.destination.is_dir() for m in moves))

    def test_exception_status_write_refuses_a_replaced_receipt(self):
        path, pub, moves, _ = self.fixture()
        saved = []
        def fail_check():
            raw = path.read_bytes()
            path.write_bytes(raw + b' ')
            saved.append(path.read_bytes())
            raise ValueError('Original verification interrupted')
        with self.assertRaises(ValueError):
            tx.recover(path, moves, anchors=[], records=pub, verify_originals=fail_check)
        self.assertEqual(path.read_bytes(), saved[0])
        self.assertTrue(all(not m.source.exists() for m in moves))
        self.assertEqual(list(path.parent.iterdir()), [path])

    def test_prepared_receipt_replayed_before_entry_cannot_settle_displaced_apps(self):
        path, pub, moves, early = self.fixture()
        path.write_bytes(early)
        with self.assertRaises(ValueError):
            tx.recover(path, moves, anchors=[], records=pub)
        self.assertEqual(pub.read(path)['state'], 'rollback-incomplete')
        self.assertTrue(all(not m.source.exists() and m.destination.is_dir() for m in moves))

    def test_own_durable_writes_advance_pin_and_completed_retry_is_read_only(self):
        path, pub, moves, _ = self.fixture()
        tx.recover(path, moves, anchors=[], verify_originals=lambda:pub.read(path), records=pub)
        saved = (path.read_bytes(), path.stat().st_ino)
        tx.recover(path, moves, anchors=[], records=pub)
        self.assertEqual((path.read_bytes(), path.stat().st_ino), saved)
        self.assertTrue(all(m.source.is_dir() and not m.destination.exists() for m in moves))


class FreshPendingPublicationTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='zeroos-fresh-recovery-')
        self.addCleanup(directory.cleanup)
        self.initialize(Path(directory.name).resolve())

    def initialize(self, root):
        self.root = root
        source, destination, history = (self.root/name for name in ('stage', 'published', 'history'))
        for folder in (source, destination, history):
            folder.mkdir(mode=0o700)
        self.moves = [tx.Move(step, source/step, destination/step) for step in tx.STEPS[2:]]
        for move in self.moves:
            move.source.write_text(move.step)
        self.path = history/'2809f86a-9628-4c79-8abc-09a517c11454.json'
        self.anchors = ['verified-package', 'live-console', 'stable-selection']
        self.volume_uuid = 0x7d80cd3af0c344db98df77653a169a47
        self.volume = FreshPublicationVolume(self.volume_uuid, self.root)

    def start(self, moved=2, rename_last=True):
        bound = tx.fresh_publication_anchors(self.path, self.moves, self.anchors, self.volume, self.volume_uuid)
        tx.begin(self.path, self.moves, anchors=bound)
        receipt = tx._record(self.path)
        receipt.update(state='publishing', intent=moved)
        tx._write(self.path, receipt)
        for move in self.moves[:moved if rename_last else moved-1]:
            move.source.rename(move.destination)
        return receipt

    def recover(self, volume=None, anchors=None, verify_selection=lambda: None):
        tx.recover_fresh_publication(
            self.path, self.moves, anchors=self.anchors if anchors is None else anchors,
            volume=self.volume if volume is None else volume, volume_uuid=self.volume_uuid, verify_selection=verify_selection)

    def custody_fixture(self, root, case, route):
        root = root/case
        root.mkdir()
        self.initialize(root)
        self.start(moved=4)
        if route == 'pending':
            return self.recover
        receipt = tx._record(self.path)
        receipt.update(state='rollback-incomplete', failure='selection-changed')
        tx._write(self.path, receipt)
        return lambda: tx.restore_fresh_app_pair(
            self.path, self.moves, anchors=self.anchors, volume=self.volume, volume_uuid=self.volume_uuid,
            verify_app=lambda step, app: self.assertEqual(step, app.read_text()),
            verify_restored_pair=lambda: None)

    def replace_receipt(self, kind, replace=os.replace):
        original = self.path.read_bytes()
        before = self.volume.identity_at(self.path)
        if kind == 'same-inode':
            # Whitespace changes the digest without changing the state machine's parsed body.
            self.path.write_bytes(original+b'\n')
            self.assertEqual(before, self.volume.identity_at(self.path))
        else:
            replacement = self.path.with_name('replacement')
            replacement.write_bytes(original)
            replacement.chmod(0o600)
            replace(replacement, self.path)
            self.assertNotEqual(before, self.volume.identity_at(self.path))
        return self.path.read_bytes(), self.volume.identity_at(self.path)

    def test_receipt_drift_blocks_each_fresh_recovery_operation(self):
        root = self.root
        write = tx._FreshPendingPublication.write
        rename = tx._FreshPendingPublication.rename
        schedules = {
            'pending': ('write', 'rename', 'write', 'rename', 'write', 'rename', 'write', 'rename', 'write', 'write'),
            'app-only': ('write', 'rename', 'rename', 'write'),
        }
        for route, operations in schedules.items():
            for kind in ('same-inode', 'identical-bytes'):
                for index, operation in enumerate(operations):
                    with self.subTest(route=route, kind=kind, index=index, operation=operation):
                        recover = self.custody_fixture(root, f'{route}-{kind}-{index}', route)
                        successful = []
                        drifted = None

                        def inject(name, action, records, *args):
                            nonlocal drifted
                            if drifted is None and len(successful) == index:
                                self.assertEqual(name, operation)
                                drifted = (*self.replace_receipt(kind), [(m.source.exists(), m.destination.exists()) for m in self.moves])
                            result = action(records, *args)
                            successful.append(name)
                            return result

                        with (patch.object(tx._FreshPendingPublication, 'write', lambda records, *args: inject('write', write, records, *args)),
                              patch.object(tx._FreshPendingPublication, 'rename', lambda records, *args: inject('rename', rename, records, *args))):
                            with self.assertRaisesRegex(ValueError, 'Fresh publication receipt changed'):
                                recover()
                        self.assertIsNotNone(drifted)
                        self.assertEqual(successful, list(operations[:index]))
                        raw, identity, slots = drifted
                        self.assertEqual(self.path.read_bytes(), raw)
                        self.assertEqual(self.volume.identity_at(self.path), identity)
                        self.assertEqual([(m.source.exists(), m.destination.exists()) for m in self.moves], slots)

    def test_fresh_recovery_does_not_adopt_identical_receipt_after_its_own_replace(self):
        root = self.root
        replace = os.replace
        for route in ('pending', 'app-only'):
            with self.subTest(route=route):
                recover = self.custody_fixture(root, route, route)
                drifted = None

                def replace_then_swap(src, dst, **kwargs):
                    nonlocal drifted
                    result = replace(src, dst, **kwargs)
                    if Path(dst).name == self.path.name and drifted is None:
                        drifted = self.replace_receipt('identical-bytes', replace)
                    return result

                with patch.object(tx.os, 'replace', side_effect=replace_then_swap):
                    with self.assertRaisesRegex(ValueError, 'Fresh publication receipt changed'):
                        recover()
                self.assertIsNotNone(drifted)
                raw, identity = drifted
                self.assertEqual(self.path.read_bytes(), raw)
                self.assertEqual(self.volume.identity_at(self.path), identity)
                self.assertTrue(all(move.destination.exists() for move in self.moves))
                self.assertFalse(any(move.source.exists() for move in self.moves))

    def test_fresh_receipt_write_refuses_staged_name_replacement_before_publish(self):
        body = self.start(moved=4)
        original = self.path.read_bytes()
        parents = tx._fresh_publication_scope(self.path, self.moves, self.volume, self.volume_uuid)
        aside = self.path.with_name('saved-scratch')
        with tx._fresh_pending_publication(self.path, self.moves, self.volume, parents) as records:
            expect = records._expect_member

            def replace_staged_after_recheck(name, pin):
                expect(name, pin)
                scratch = next(self.path.parent.glob(self.path.name+'.tmp-*'), None)
                if name == self.path.name and scratch is not None and not aside.exists():
                    scratch.rename(aside)
                    scratch.write_bytes(aside.read_bytes())
                    scratch.chmod(0o600)

            with patch.object(records, '_expect_member', side_effect=replace_staged_after_recheck):
                with self.assertRaisesRegex(ValueError, 'Fresh publication receipt changed'):
                    records.write(self.path, dict(body, state='rolling-back', failure='interrupted'))
        self.assertTrue(aside.is_file())
        self.assertEqual(self.path.read_bytes(), original)
        self.assertTrue(all(move.destination.exists() for move in self.moves))

    def test_fresh_rename_rechecks_source_name_after_receipt_observation(self):
        body = self.start(moved=4)
        parents = tx._fresh_publication_scope(self.path, self.moves, self.volume, self.volume_uuid)
        move = self.moves[-1]
        aside = move.destination.with_name('saved-original')
        with tx._fresh_pending_publication(self.path, self.moves, self.volume, parents) as records:
            check_receipt = records._check_receipt

            def replace_source_during_receipt_check():
                checked = check_receipt()
                move.destination.rename(aside)
                move.destination.write_bytes(aside.read_bytes())
                return checked

            with patch.object(records, '_check_receipt', side_effect=replace_source_during_receipt_check):
                with self.assertRaisesRegex(ValueError, 'changed before rename'):
                    records.rename(move.destination, move.source, body['identities'][-1])
        self.assertTrue(aside.is_file())
        self.assertTrue(move.destination.is_file())
        self.assertFalse(move.source.exists())

    def test_selection_binding_uses_volume_and_file_ids_across_device_renumbering(self):
        config_dir = self.root/'config'
        data = self.root/'data'
        config_dir.mkdir(mode=0o700)
        (data/'identity').mkdir(parents=True, mode=0o700)
        content = config_dir/'config.json'
        content.write_text('fixture configuration')
        store = data/'identity/store.json'
        store.write_text('fixture identity')
        selected = {
            'mode': 'production-required', 'scope': 'production', 'uid': os.getuid(),
            'configurationDirectory': str(config_dir), 'root': str(data),
            'workspaceParent': str(self.root),
            'configSha256': native.sha(content),
            'configIdentity': tx._identity(content), 'rootIdentity': tx._identity(data),
        }
        with (patch.object(identity_selection, 'select', return_value=selected),
              patch('portable_restore.stopped_environment', return_value={'kind': 'virgin'})):
            original = apply._selection_anchor(self.root, update=False, fresh_volume=self.volume)
            selected['configIdentity'][0] += 431
            selected['rootIdentity'][0] += 431
            self.assertEqual(apply._selection_anchor(self.root, update=False, fresh_volume=self.volume), original)
            self.assertEqual(original[1], self.volume.identity_at(content))
            self.assertEqual(original[2], self.volume.identity_at(data))
            aside = config_dir/'same-config'
            content.rename(aside)
            content.write_bytes(aside.read_bytes())
            with self.assertRaisesRegex(ValueError, 'configuration or workspace changed'):
                apply._selection_anchor(self.root, update=False, fresh_volume=self.volume)
            content.unlink()
            aside.rename(content)
            (config_dir/'preserved.json').write_text('different configuration')
            (config_dir/'preserved.json').replace(content)
            with self.assertRaises(ValueError):
                apply._selection_anchor(self.root, update=False, fresh_volume=self.volume)

    def test_device_renumbering_keeps_the_receipt_format_and_rolls_back(self):
        receipt = self.start()
        observed = tx._identity

        def remounted_identity(path):
            identity = observed(path)
            return [identity[0] + 431, identity[1]] if identity is not None else None

        with patch.object(tx, '_identity', side_effect=remounted_identity):
            self.recover()
        result = tx._record(self.path)
        self.assertEqual(result['state'], 'rolled-back')
        self.assertEqual(result['identities'], receipt['identities'])
        self.assertEqual(result['binding'], receipt['binding'])
        self.recover()
        for move in self.moves:
            self.assertEqual(move.source.read_text(), move.step)
            self.assertFalse(move.destination.exists())

    def test_intent_without_last_rename_rolls_back(self):
        self.start(rename_last=False)
        self.recover()
        self.assertEqual(tx._record(self.path)['state'], 'rolled-back')
        self.assertTrue(all(move.source.exists() for move in self.moves))

    def test_recovers_a_reverse_rename_that_preceded_its_receipt(self):
        self.start()
        current = tx._record(self.path)
        current.update(state='rolling-back', failure='interrupted')
        tx._write(self.path, current)
        self.moves[1].destination.rename(self.moves[1].source)
        self.recover()
        self.assertEqual(tx._record(self.path)['undone'], 2)
        self.assertEqual(tx._record(self.path)['state'], 'rolled-back')

    def test_different_volume_and_changed_selection_refuse_before_a_write(self):
        self.start()
        before = self.path.read_bytes()
        for options in ({'volume': FreshPublicationVolume(self.volume_uuid + 1, self.root)},
                        {'anchors': ['changed workspace']}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.recover(**options)
            self.assertEqual(self.path.read_bytes(), before)
            self.assertTrue(self.moves[1].destination.exists())

    def test_replaced_file_and_replaced_parent_refuse_before_a_write(self):
        self.start()
        before = self.path.read_bytes()
        moved = self.moves[0].destination
        original = moved.with_suffix('.preserved')
        moved.rename(original)
        moved.write_bytes(original.read_bytes())
        with self.assertRaises(ValueError):
            self.recover()
        self.assertEqual(self.path.read_bytes(), before)
        moved.unlink()
        original.rename(moved)
        aside = moved.parent.with_name('parent-preserved')
        moved.parent.rename(aside)
        moved.parent.mkdir(mode=0o700)
        for entry in aside.iterdir():
            entry.rename(moved.parent/entry.name)
        with self.assertRaises(ValueError):
            self.recover()
        self.assertEqual(self.path.read_bytes(), before)
        self.assertTrue(moved.exists())

    def test_app_only_recovery_preserves_workspace_and_receipt_identities_after_device_change(self):
        self.start(moved=4)
        committed = tx._record(self.path)
        committed.update(state='rollback-incomplete', failure='selection-changed')
        tx._write(self.path, committed)
        before = self.path.read_bytes()
        verify = lambda step, path: self.assertEqual(path.read_text(), step)

        def restore(volume_uuid=self.volume_uuid, anchors=self.anchors):
            return tx.restore_fresh_app_pair(
                self.path, self.moves, anchors=anchors, volume=self.volume, volume_uuid=volume_uuid,
                verify_app=verify, verify_restored_pair=lambda: self.assertFalse(any(
                    m.destination.exists() for m in self.moves[2:])))

        for options in ({'volume_uuid': 123}, {'anchors': ['unrelated attempt']}):
            with self.subTest(options=options), self.assertRaises(ValueError):
                restore(**options)
            self.assertEqual(self.path.read_bytes(), before)
        observe = tx._identity

        def renumbered(path):
            found = observe(path)
            return [found[0] + 431, found[1]] if found is not None else None
        with patch.object(tx, '_identity', side_effect=renumbered):
            with self.assertRaisesRegex(ValueError, 'outside the recorded recovery order'):
                tx.restore_app_pair(self.path, self.moves[2:], verify_app=verify, verify_restored_pair=lambda: None)
            self.assertEqual(self.path.read_bytes(), before)
            self.assertTrue(all(move.destination.exists() for move in self.moves))
            restore()
            settled = self.path.read_bytes()
            restore()
        result = tx._record(self.path)
        self.assertEqual(result['state'], 'apps-restored')
        self.assertEqual(result['identities'], committed['identities'])
        self.assertEqual(self.path.read_bytes(), settled)
        self.assertTrue(all(move.destination.exists() for move in self.moves[:2]))
        self.assertTrue(all(move.source.exists() for move in self.moves[2:]))

    def test_parent_replacement_after_scope_observation_refuses_identity(self):
        self.start()
        parents = tx._fresh_publication_scope(self.path, self.moves, self.volume, self.volume_uuid)
        slot = self.moves[0].destination
        prior = parents[slot.parent]
        observe = self.volume.identity_at
        with tx._fresh_pending_publication(self.path, self.moves, self.volume, parents) as records:
            with patch.object(self.volume, 'identity_at',
                              side_effect=lambda path: [prior[0], prior[1] + 1] if path == slot.parent else observe(path)):
                with self.assertRaisesRegex(ValueError, 'parent was replaced'):
                    records.identity(slot)

    def test_source_name_replacement_after_fd_observation_refuses_rename(self):
        self.start()
        parents = tx._fresh_publication_scope(self.path, self.moves, self.volume, self.volume_uuid)
        receipt = tx._record(self.path)
        move = self.moves[0]
        inventory = move.destination
        saved = inventory.with_suffix('.preserved')
        observe = self.volume.identity

        def replace_file(fd):
            observed = observe(fd)
            if observed[1] == receipt['identities'][0][1]:
                inventory.rename(saved)
                inventory.write_bytes(saved.read_bytes())
            return observed

        with tx._fresh_pending_publication(self.path, self.moves, self.volume, parents) as records:
            with patch.object(self.volume, 'identity', side_effect=replace_file):
                with self.assertRaisesRegex(ValueError, 'changed before rename'):
                    records.rename(inventory, move.source, receipt['identities'][0])
        self.assertTrue(inventory.exists())
        self.assertTrue(saved.exists())
        self.assertFalse(move.source.exists())

    def test_selected_configuration_is_rechecked_before_writing(self):
        self.start()
        before = self.path.read_bytes()

        def refused():
            raise ValueError('Selected configuration changed')

        with self.assertRaisesRegex(ValueError, 'Selected configuration changed'):
            self.recover(verify_selection=refused)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertTrue(self.moves[1].destination.exists())

    def test_nonfresh_move_order_is_not_admitted(self):
        with self.assertRaises(ValueError):
            tx.fresh_publication_anchors(self.path, self.moves[1:], self.anchors, self.volume, self.volume_uuid)


class InstallerTest(unittest.TestCase):
    def run_cli(self, fixture, receipt=None):
        argv = ['installer_apply.py', '--confirm-off', '--package', str(fixture.incoming[0]),
                '--package-sha', fixture.incoming[1], '--key-helper-identity', fixture.incoming[2]]
        if fixture.previous:
            argv += ['--previous-package', str(fixture.previous[0]), '--previous-package-sha',
                     fixture.previous[1], '--previous-key-helper-identity', fixture.previous[2]]
        if receipt:
            argv += ['--recover', receipt]
        directory = native.directory
        def disposable_directory(path):
            return directory(fixture.apps if path == Path('/Applications') else path)
        with (patch('qualification.actual_account',return_value={'home':str(fixture.home)}),
              patch.object(native,'directory',side_effect=disposable_directory),
              patch.object(apply.sys,'argv',argv), patch.object(apply.sys.stdin,'isatty',return_value=True),
              contextlib.redirect_stdout(io.StringIO()) as output):
            apply.main()
        return json.loads(output.getvalue())

    def test_cli_keeps_authenticated_handoff_without_a_legacy_publication(self):
        from installer_cutover import DispatchStatus
        for recover in (None, 'd0db148f-8e80-4f4a-a425-3e04ea5fd864.json'):
            with self.subTest(recover=recover), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                fixture.packages[fixture.incoming[0]]['cutover'] = {}
                outcome = {'state':'committed-stage-retired','reason':'handoff','stamped':True}
                observations = [({'releaseID':'new'}, {}, None)]
                if recover is None:
                    observations.insert(0, ({'releaseID':'old'}, {}, None))
                with (patch('installer_cutover.dispatch_signed_update',return_value=DispatchStatus.ACKNOWLEDGED),
                      patch.object(apply,'_read_signed_outcome',return_value=outcome) as read,
                      patch.object(release_preflight,'installed_release',side_effect=observations)):
                    report = self.run_cli(fixture, recover)
                read.assert_called_once()
                receipt = read.call_args.args[0].receipt
                self.assertFalse((apply._history(fixture.home)/receipt).exists())
                expected = {'receipt':receipt, **outcome}
                if recover is None:
                    expected['message'] = 'Update installed. Launch the zeroOS app, then choose Start.'
                self.assertEqual(report, expected)

    def test_cli_explains_confirmed_private_connection_abort_and_preserves_failure_status(self):
        from installer_cutover import DispatchStatus
        from installer_maintenance_engine import FORWARD
        events = [*FORWARD[:FORWARD.index('checkpoint-pending') + 1], 'aborted']
        outcome = dict(state='aborted', reason='checkpoint', events=events, warnings=['vpn-changed'], stamped=False)
        expected = 'The update stopped because zeroOS couldn’t confirm the private connection stayed the same. This attempt left the previous apps in place. Run the update check again.'
        for terminal, changes, recovery, explain in [
            (True, {}, False, True), (False, {}, False, True), (True, {}, True, False),
            (True, {'state':'recovery-required'}, False, False),
            (True, {'events':[*events[:-1], 'checkpointed', 'aborted']}, False, False),
            (True, {'stamped':True}, False, False), (True, {'warnings':['vpn-changed','trust-changed']}, False, False),
            (True, {'reason':'interrupted'}, False, False),
        ]:
            with self.subTest(terminal=terminal, changes=changes, recovery=recovery), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                fixture.packages[fixture.incoming[0]]['cutover'] = {}
                report = {**outcome, **changes}
                def signed_read(request, *_):
                    return {**report, 'transaction':request.receipt[:-5].replace('-', '')}
                stderr = io.StringIO()
                with (patch.object(stderr, 'isatty', return_value=terminal),
                      contextlib.redirect_stderr(stderr),
                      patch('installer_cutover.dispatch_signed_update',return_value=DispatchStatus.EXITED) as dispatch,
                      patch.object(apply,'_read_signed_outcome',side_effect=signed_read),
                      patch.object(release_preflight,'installed_release',return_value=({'releaseID':'old'}, {}, None)),
                      self.assertRaises(SystemExit) as stopped):
                    self.run_cli(fixture, receipt='d0db148f-8e80-4f4a-a425-3e04ea5fd864.json' if recovery else None)
                self.assertEqual(stopped.exception.code, 1)
                dispatch.assert_called_once()
                fixture.verify_original(self)
                if terminal:
                    message, reference = stderr.getvalue().strip().splitlines()
                    self.assertTrue(reference.startswith('Update receipt '))
                else:
                    result = json.loads(stderr.getvalue())
                    self.assertFalse(result['operationConfirmed'])
                    self.assertTrue(result['receipt'].endswith('.json'))
                    message = result['message']
                if explain:
                    self.assertEqual(message, expected)
                else:
                    self.assertIn('receipt', message)
                    self.assertNotIn('private connection', message)
                    self.assertNotIn('left the previous apps in place', message)

    def test_signed_failure_gives_a_next_step_without_claiming_the_running_version(self):
        from installer_cutover import DispatchStatus
        for state, expected in (
            ('outcome-unverified', 'could not confirm'),
            ('committed-recovery-required', 'recorded the update'),
            ('committed-offline', 'offline'),
            ('rolled-back', 'rolled back'),
            ('not-started', 'did not start'),
        ):
            for terminal in (True, False):
                with self.subTest(state=state, terminal=terminal), contextlib.ExitStack() as stack:
                    fixture = Fixture(stack)
                    fixture.packages[fixture.incoming[0]]['cutover'] = {}
                    observed = None if state == 'outcome-unverified' else {'state':state}
                    stderr = io.StringIO()
                    with (patch.object(stderr, 'isatty', return_value=terminal), contextlib.redirect_stderr(stderr),
                          patch('installer_cutover.dispatch_signed_update', return_value=DispatchStatus.EXITED),
                          patch.object(apply,'_read_signed_outcome',return_value=observed) as read,
                          patch.object(release_preflight,'installed_release',return_value=({'releaseID':'old'}, {}, None)),
                          self.assertRaises(SystemExit) as stop):
                        self.run_cli(fixture)
                    self.assertEqual(stop.exception.code, 1)
                    receipt = read.call_args.args[0].receipt
                    if terminal:
                        text, reference = stderr.getvalue().strip().splitlines()
                        self.assertEqual(reference, 'Update receipt ' + receipt)
                    else:
                        report = json.loads(stderr.getvalue())
                        self.assertEqual(report['receipt'], receipt)
                        self.assertFalse(report['operationConfirmed'])
                        self.assertEqual(report['state'], state)
                        text = report['message']
                    self.assertIn(expected, text.lower())
                    self.assertNotIn('Launch the zeroOS app', text)
                    fixture.verify_original(self)

    def test_cli_keeps_fresh_and_legacy_recovery_reports(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            fresh = self.run_cli(fixture)
            receipt = fixture.receipt()
            self.assertEqual(fresh, {'receipt':receipt.name, **tx.report(receipt)})
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            with patch.object(tx, 'publish', side_effect=Interrupted), self.assertRaises(Interrupted):
                self.run_cli(fixture)
            receipt = fixture.receipt()
            recovered = self.run_cli(fixture, receipt.name)
            self.assertEqual(recovered, {'receipt':receipt.name, **tx.report(receipt)})
            self.assertEqual(recovered['state'], 'rolled-back')

    def test_recovery_checks_foreground_macos_login_and_refuses_remote_session(self):
        for context, remote, allowed in ((b'Aqua\n', False, True), (b'Background\n', False, False), (b'Aqua\n', True, False)):
            with self.subTest(context=context, remote=remote), contextlib.ExitStack() as stack:
                stack.enter_context(patch.object(apply.sys, 'platform', 'darwin'))
                stack.enter_context(patch.object(apply.sys, 'stdin', SimpleNamespace(isatty=lambda: True, fileno=lambda: 0)))
                stack.enter_context(patch.object(apply.sys, 'stdout', SimpleNamespace(isatty=lambda: True)))
                stack.enter_context(patch.object(apply.os, 'stat', return_value=SimpleNamespace(st_uid=501)))
                stack.enter_context(patch.object(apply.os, 'getuid', return_value=501))
                stack.enter_context(patch.object(apply.os, 'tcgetpgrp', return_value=os.getpgrp()))
                stack.enter_context(patch.dict(apply.os.environ, {'SSH_CONNECTION':'fixture'} if remote else {}, clear=True))
                run = stack.enter_context(patch.object(apply.subprocess, 'run', return_value=SimpleNamespace(stdout=context)))
                if allowed:
                    apply._require_recovery_owner()
                else:
                    with self.assertRaisesRegex(ValueError, r'^Installer recovery requires the active computer account session[.]$'):
                        apply._require_recovery_owner()
                self.assertEqual(run.call_count, 0 if remote else 1)

    def test_live_update_gate_refuses_before_touching_the_packages_or_slots(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            with patch.object(apply, 'LIVE_UPDATES_ENABLED', False), \
                 patch.object(apply, '_open_package', side_effect=AssertionError('must not open a package')):
                with self.assertRaisesRegex(apply.LiveUpdateDisabled, 'package has no update authorization'):
                    apply.apply(fixture.home, fixture.apps, fixture.incoming, previous=fixture.previous, confirm_off=True)
            self.assertFalse((fixture.support/'installer-history').exists())
            fixture.verify_original(self)

    def test_mac_grant_admission_dispatches_only_through_the_signed_update_path(self):
        for permitted in (False, True):
            with self.subTest(permitted=permitted), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                incoming = fixture.packages[fixture.incoming[0]]
                incoming['cutover'] = {'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
                grant = apply.grant_path(fixture.incoming[0])
                grant.parent.mkdir(parents=True)
                grant.write_bytes(b'synthetic grant mirror')
                stack.enter_context(patch.object(apply, 'LIVE_UPDATES_ENABLED', False))
                guard = stack.enter_context(patch.object(apply, 'allows_scoped_update', return_value=permitted))
                dispatch = stack.enter_context(patch.object(apply, '_apply_signed', return_value=('synthetic receipt', {})))
                if permitted:
                    result = apply.apply(fixture.home, fixture.apps, fixture.incoming, previous=fixture.previous, confirm_off=True)
                    self.assertEqual(result, 'synthetic receipt')
                    dispatch.assert_called_once()
                else:
                    with self.assertRaises(apply.LiveUpdateDisabled):
                        apply.apply(fixture.home, fixture.apps, fixture.incoming, previous=fixture.previous, confirm_off=True)
                    dispatch.assert_not_called()
                guard.assert_called_once_with(fixture.incoming[0],fixture.previous,incoming,
                                             fixture.packages[fixture.previous[0]])
                fixture.verify_original(self)

    def test_update_admission_invokes_only_the_verified_signed_path(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            incoming = fixture.packages[fixture.incoming[0]]
            incoming['cutover'] = {'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            from installer_cutover import CutoverRefusal
            with (patch('installer_cutover.dispatch_signed_update', side_effect=CutoverRefusal('test refusal')) as dispatch,
                  patch.object(apply, '_read_signed_outcome', return_value=None) as read,
                  patch.object(apply, '_apply_legacy', side_effect=AssertionError('no unsigned replacement'))):
                with self.assertRaisesRegex(CutoverRefusal, 'test refusal'):
                    apply.apply(fixture.home, fixture.apps, fixture.incoming, previous=fixture.previous, confirm_off=True)
            request = read.call_args.args[0]
            self.assertIsNotNone(tx.RECEIPT_NAME.fullmatch(request.receipt))
            dispatch.assert_called_once_with(fixture.incoming, incoming, fixture.previous, action='update', receipt=request.receipt)
            self.assertFalse((fixture.support/'installer-history').exists())
            fixture.verify_original(self)

    def test_69194_update_refuses_before_dispatch_when_backup_is_missing(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            fixture.packages[fixture.previous[0]]['releaseProfile']['buildVersion'] = '69194'
            incoming = fixture.packages[fixture.incoming[0]]
            incoming['releaseProfile']['buildVersion'] = '69195'
            incoming['cutover'] = {'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            selection = {'configurationDirectory':str(fixture.home/'config'),'root':str(fixture.data)}
            with (patch.object(identity_selection,'select',return_value=selection),
                  patch('installer_cutover.dispatch_signed_update',side_effect=AssertionError('issuer launched without a backup')),
                  self.assertRaisesRegex(ValueError,'backup.*69194')):
                apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
            self.assertFalse((fixture.support/'installer-history').exists())
            fixture.verify_original(self)

    def test_signed_recovery_never_reaches_the_legacy_app_reversal(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            fixture.packages[fixture.incoming[0]]['cutover'] = {'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            fixture.packages[fixture.previous[0]]['releaseProfile']['buildVersion'] = '69194'
            fixture.packages[fixture.incoming[0]]['releaseProfile']['buildVersion'] = '69195'
            name='aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json'
            with (patch.object(apply, 'LIVE_UPDATES_ENABLED', False),
                  patch.object(native, 'qualification_destination', side_effect=AssertionError('ports may belong to the interrupted stage')),
                  patch('installer_cutover.dispatch_signed_update', return_value=False) as dispatch,
                  patch.object(apply, '_read_signed_outcome', return_value={'state':'rolled-back'}) as read,
                  patch.object(apply, '_apply_legacy', side_effect=AssertionError('no legacy reversal'))):
                with self.assertRaises(apply.RecordedFailure) as failure:
                    apply.apply(fixture.home, fixture.apps, fixture.incoming, previous=fixture.previous,
                                receipt=name, confirm_off=True)
            request=read.call_args.args[0]
            self.assertEqual((request.action,request.receipt),('recover',name))
            self.assertEqual(failure.exception.report,{'state':'rolled-back'})
            dispatch.assert_called_once_with(fixture.incoming,fixture.packages[fixture.incoming[0]],fixture.previous,
                                             action='recover',receipt=name)
            self.assertFalse((fixture.support/'installer-history').exists())
            fixture.verify_original(self)

    def test_true_signed_outcome_is_required_even_after_valid_acknowledgement(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            incoming=fixture.packages[fixture.incoming[0]]
            incoming['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            with (patch('installer_cutover.dispatch_signed_update',return_value=True),
                  patch.object(apply,'_read_signed_outcome',return_value=None) as read,
                  self.assertRaises(apply.RecordedFailure) as failure):
                apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
            self.assertEqual(failure.exception.path.name,read.call_args.args[0].receipt)
            self.assertEqual(failure.exception.report,{'state':'outcome-unverified'})
            fixture.verify_original(self)

    def test_known_refusal_and_unsettled_dispatch_do_not_share_an_outcome(self):
        from installer_cutover import DispatchStatus
        for notice,state in ((DispatchStatus.EXITED,'not-started'),(DispatchStatus.UNKNOWN,'outcome-unverified')):
            with self.subTest(notice=notice),contextlib.ExitStack() as stack:
                fixture=Fixture(stack)
                incoming=fixture.packages[fixture.incoming[0]]
                incoming['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
                with (patch('installer_cutover.dispatch_signed_update',return_value=notice),
                      patch.object(apply,'_read_signed_outcome',return_value={'state':'not-started'}),
                      self.assertRaises(apply.RecordedFailure) as failure):
                    apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
                self.assertEqual(failure.exception.report['state'],state)
                self.assertEqual('message' in failure.exception.report,notice is DispatchStatus.EXITED)
                fixture.verify_original(self)

    def test_absent_signed_receipt_neither_opens_a_key_nor_hides_partial_staging(self):
        from installer_cutover import SignedUpdateRequest
        from installer_maintenance_engine import CutoverRefusal
        from installer_production_issuer import _settled_read
        with contextlib.ExitStack() as stack:
            fixture=Fixture(stack)
            new,old=map(lambda package:fixture.packages[package[0]],(fixture.incoming,fixture.previous))
            name='aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json'
            request=SignedUpdateRequest('update',name,fixture.incoming,fixture.previous)
            read=lambda:_settled_read(request,fixture.home,fixture.apps,new,old,object())
            self.assertEqual(read()['state'],'not-started')
            temp=native.staging_slots(fixture.support,fixture.apps,new['releaseID'],name[:-5])
            temp['controller'].parent.mkdir(mode=0o700)
            with self.assertRaises(CutoverRefusal):
                read()
            fixture.verify_original(self)

    def test_signed_report_uses_exact_read_only_owner_and_does_not_recover(self):
        with contextlib.ExitStack() as stack:
            fixture=Fixture(stack)
            incoming=fixture.packages[fixture.incoming[0]]
            incoming['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            name='aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json'
            with (patch.object(apply,'LIVE_UPDATES_ENABLED',False),
                  patch.object(native,'qualification_destination',side_effect=AssertionError('no port reservation')),
                  patch('installer_cutover.dispatch_signed_update',side_effect=AssertionError('report started writer')),
                  patch.object(apply,'_read_signed_outcome',return_value={'state':'recovery-required'}) as read):
                result=apply.report_signed(fixture.home,fixture.apps,fixture.incoming,fixture.previous,name)
                fixture.packages[fixture.previous[0]]['releaseProfile']['buildVersion'] = '69194'
                fixture.packages[fixture.incoming[0]]['releaseProfile']['buildVersion'] = '69195'
                rollback=apply.report_signed(fixture.home,fixture.apps,fixture.incoming,fixture.previous,name)
            self.assertEqual(result,{'receipt':name,'state':'recovery-required'})
            self.assertEqual(rollback,result)
            request=read.call_args.args[0]
            self.assertEqual((request.receipt,request.incoming,request.previous),(name,fixture.incoming,fixture.previous))
            self.assertFalse((fixture.support/'installer-history').exists())
            fixture.verify_original(self)

    def test_post_commit_stage_failures_are_preserved_as_the_durable_outcome(self):
        for state in ('committed-offline','committed-recovery-required','rolled-back'):
            with self.subTest(state=state), contextlib.ExitStack() as stack:
                fixture=Fixture(stack)
                fixture.packages[fixture.incoming[0]]['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
                with (patch('installer_cutover.dispatch_signed_update',return_value=False),
                      patch.object(apply,'_read_signed_outcome',return_value={'state':state}),
                      patch.object(tx,'report',side_effect=AssertionError('app receipt is not the service verdict')),
                      self.assertRaises(apply.RecordedFailure) as failure):
                    apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
                self.assertEqual(failure.exception.report,{'state':state})

    def test_app_only_recovery_cannot_reverse_a_signed_cutover(self):
        with contextlib.ExitStack() as stack:
            fixture=Fixture(stack)
            fixture.packages[fixture.incoming[0]]['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            with (patch.object(apply,'_confirm_local_recovery'),
                  patch.object(native,'installation_lock',side_effect=AssertionError('legacy authority must stop')),
                  self.assertRaisesRegex(ValueError,'verified recovery owner')):
                apply.recover_local(fixture.home,fixture.apps,fixture.incoming,
                                    'aaeeddbb-0123-4567-89ab-aaeeddbbcc33.json',previous=fixture.previous)
            fixture.verify_original(self)

    def test_handoff_then_silent_exit_uses_the_exact_durable_receipt(self):
        with contextlib.ExitStack() as stack:
            fixture=Fixture(stack)
            incoming=fixture.packages[fixture.incoming[0]]
            incoming['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
            entry=issuer_entry(fixture.incoming[0])
            entry.parent.mkdir(parents=True)
            entry.write_text('''#!/usr/bin/python3
import json
from pathlib import Path
import sys
request=json.load(sys.stdin)
with (Path(__file__).parent/request['receipt']).open('x') as output:
    json.dump({'state':'committed-stage-retired','reason':'handoff','stamped':True},output)
sys.exit(27)
''')
            entry.chmod(0o700)
            def inspect(request,*_ignored):
                return json.loads((entry.parent/request.receipt).read_text())
            observations=[({'releaseID':'old'}, {}, None), ({'releaseID':'new'}, {}, None)]
            with (patch('installed_controller_handoff.verified_issuer',return_value='2'*64),
                  patch.object(apply,'_read_signed_outcome',side_effect=inspect) as read,
                  patch.object(release_preflight,'installed_release',side_effect=observations)):
                path=apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
            self.assertEqual(path.name,read.call_args.args[0].receipt)
            self.assertEqual(path.parent,apply._history(fixture.home))

    def test_only_verified_handoff_with_observed_issuer_completion_confirms_apply(self):
        from installer_cutover import DispatchStatus
        ready={'state':'committed-stage-retired','reason':'handoff','stamped':True}
        for notice,outcome in (
            (DispatchStatus.ACKNOWLEDGED,{'state':'committed','reason':None,'stamped':True}),
            (DispatchStatus.ACKNOWLEDGED,{**ready,'stamped':False}),
            (DispatchStatus.UNKNOWN,ready),
        ):
            with self.subTest(notice=notice,outcome=outcome), contextlib.ExitStack() as stack:
                fixture=Fixture(stack)
                fixture.packages[fixture.incoming[0]]['cutover']={'issuerCDHash':'1'*40,'issuerSHA256':'2'*64,'issuerProfileSHA256':'6'*64}
                with (patch('installer_cutover.dispatch_signed_update',return_value=notice),
                      patch.object(apply,'_read_signed_outcome',return_value=outcome),
                      self.assertRaises(apply.RecordedFailure) as failure):
                    apply.apply(fixture.home,fixture.apps,fixture.incoming,previous=fixture.previous,confirm_off=True)
                self.assertEqual(failure.exception.report,{'state':'outcome-unverified'} if notice is DispatchStatus.UNKNOWN else outcome)

    def selection_change(self, fixture):
        fixture.checked.side_effect = lambda *_: fixture.data.write_text('changed independently')
        with self.assertRaises(apply.RecordedFailure):
            fixture.run()
        return fixture.receipt()

    def recover_apps(self, fixture, receipt):
        with patch.object(apply, 'LIVE_UPDATES_ENABLED', False), \
             patch.object(apply, '_selection_anchor', side_effect=AssertionError('must not open any data')), \
             patch('builtins.input', return_value='Restore apps'):
            return apply.recover_local(fixture.home, fixture.apps, fixture.incoming, receipt.name, previous=fixture.previous)

    def test_app_recovery_restores_exact_previous_pair_and_replays_every_rename(self):
        for frontier in range(4):
            with self.subTest(frontier=frontier), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                receipt = self.selection_change(fixture)
                runtime_before = {name:native.identity(fixture.new_slots[name]) for name in ('inventory','runtime')}
                old_runtime_before = {name:native.identity(fixture.old_slots[name]) for name in ('inventory','runtime')}
                rename = tx._rename
                calls = 0
                def crash_after(source, destination, identity):
                    nonlocal calls
                    calls += 1
                    rename(source, destination, identity)
                    if calls == frontier + 1:
                        raise Interrupted()
                with patch.object(tx, '_rename', side_effect=crash_after), self.assertRaises(Interrupted):
                    self.recover_apps(fixture, receipt)
                self.assertEqual(tx.report(receipt)['state'], 'restoring-apps')
                with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                    tx.assert_no_pending(receipt.parent)
                report = self.recover_apps(fixture, receipt)
                self.assertEqual((report['state'], report['reversed']), ('apps-restored', 4))
                self.assertEqual(self.recover_apps(fixture, receipt), report)
                tx.assert_no_pending(receipt.parent)
                for role in ('viewer','controller'):
                    self.assertEqual(native.identity(fixture.old_slots[role]), fixture.before[role])
                self.assertEqual(fixture.data.read_text(), 'changed independently')
                self.assertEqual({name:native.identity(fixture.new_slots[name]) for name in runtime_before}, runtime_before)
                self.assertEqual({name:native.identity(fixture.old_slots[name]) for name in old_runtime_before}, old_runtime_before)

    def test_app_recovery_refuses_a_modified_bundle_or_unconfirmed_owner(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            receipt = self.selection_change(fixture)
            with patch('builtins.input', return_value='No'):
                with self.assertRaisesRegex(ValueError, 'not approved'):
                    apply.recover_local(fixture.home, fixture.apps, fixture.incoming, receipt.name, previous=fixture.previous)
            old_id = native.identity(fixture.new_slots['controller'])
            retained = fixture.apps/('.zeroos-stage-'+receipt.stem)/'previous'/'zeroOS.app'
            (retained/'owned').write_text('not the reviewed app')
            with self.assertRaisesRegex(ValueError, 'does not match the reviewed'):
                self.recover_apps(fixture, receipt)
            self.assertEqual(native.identity(fixture.new_slots['controller']), old_id)
            self.assertEqual(tx.report(receipt)['state'], 'rollback-incomplete')

    def test_unreadable_fresh_selection_recovers_empty_app_slots_only(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            def disappear(*_):
                stack.enter_context(patch.object(apply, '_selection_anchor', side_effect=OSError('selection unavailable')))
            fixture.checked.side_effect = disappear
            with self.assertRaises(apply.RecordedFailure):
                fixture.run()
            receipt = fixture.receipt()
            self.assertEqual(tx.report(receipt)['failure'], 'selection-changed')
            self.assertEqual(self.recover_apps(fixture, receipt)['reversed'], 2)
            for role in ('viewer','controller'):
                self.assertFalse(fixture.new_slots[role].exists())
            self.assertTrue(fixture.new_slots['runtime'].exists())
            self.assertTrue(fixture.new_slots['inventory'].exists())
            self.assertEqual(fixture.data.read_text(), 'preserve exact original content')
            tx.assert_no_pending(receipt.parent)

    def test_unreadable_receipt_quarantine_requires_exact_pair_and_no_stage(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            history = apply._private_history(fixture.home)
            path = history/'30270b95-91ed-44ee-ac87-b52ed4b6f842.json'
            path.write_bytes(b'unreadable history fixture')
            path.chmod(0o600)
            nested = history/'47170b95-91ed-44ee-ac87-b52ed4b6f842.json'
            nested.write_bytes(b'['*1200 + b']'*1200)
            nested.chmod(0o600)
            with self.assertRaisesRegex(ValueError, 'unavailable or invalid'):
                tx.assert_no_pending(history)
            stage = fixture.apps/('.zeroos-stage-'+path.stem)
            stage.mkdir()
            with patch('builtins.input', return_value='Keep receipt'):
                with self.assertRaisesRegex(ValueError, 'has a staging folder'):
                    apply.recover_local(fixture.home, fixture.apps, fixture.previous, path.name, quarantine=True)
                stage.rmdir()
                with patch.object(release_preflight, 'installed_release', side_effect=ValueError('pair mismatch')):
                    with self.assertRaisesRegex(ValueError, 'pair mismatch'):
                        apply.recover_local(fixture.home, fixture.apps, fixture.previous, path.name, quarantine=True)
                self.assertEqual(path.read_bytes(), b'unreadable history fixture')
                result = apply.recover_local(fixture.home, fixture.apps, fixture.previous, path.name, quarantine=True)
                with self.assertRaisesRegex(ValueError, 'unavailable or invalid'):
                    tx.assert_no_pending(history)
                apply.recover_local(fixture.home, fixture.apps, fixture.previous, nested.name, quarantine=True)
            self.assertEqual(result['state'], 'receipt-quarantined')
            self.assertFalse(path.exists())
            self.assertEqual((history/'quarantine'/path.name).read_bytes(), b'unreadable history fixture')
            self.assertEqual((history/'quarantine'/nested.name).read_bytes(), b'['*1200 + b']'*1200)
            tx.assert_no_pending(history)
            fixture.verify_original(self)

    def test_selection_reuses_native_maintenance_and_promotion_locks(self):
        with tempfile.TemporaryDirectory(prefix='zeroos-selection-lock-test-') as tmp:
            top = Path(tmp).resolve()
            config = top/'config'
            root = top/'data'
            config.mkdir()
            (root/'identity').mkdir(parents=True)
            (root/'identity/store.json').write_text('{}')
            selected = dict(mode='production-required', scope='production', configurationDirectory=str(config),
                            uid=os.getuid(), root=str(root), home=str(top), configSha256='config',
                            configIdentity=[1, 2], rootIdentity=[1, 3])
            with patch.object(identity_selection, 'select', return_value=selected), \
                 patch.object(restore_promotion, 'require_clean_off', return_value={'sha256':'marker'}):
                paths = (config/'identity-maintenance.lock', top/'.zeroos-promotion.lock')
                with paths[0].open('a') as maintenance:
                    fcntl.flock(maintenance, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    with contextlib.ExitStack() as held, self.assertRaisesRegex(ValueError, 'holds identity-maintenance.lock'):
                        apply._selection_anchor(top, update=True, lock_stack=held)
                with contextlib.ExitStack() as held:
                    anchor = apply._selection_anchor(top, update=True, lock_stack=held)
                    self.assertEqual(anchor[-1], 'marker')
                    for path in paths:
                        with path.open() as contender, self.assertRaises(BlockingIOError):
                            fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
                for path in paths:
                    with path.open() as contender:
                        fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_fresh_uses_the_native_stager_and_publishes_controller_last(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            receipt = fixture.run()
            self.assertEqual(tx.report(receipt)['state'], 'committed')
            self.assertEqual(tx.report(receipt)['step'], 'publish-controller')
            self.assertTrue(all(path.exists() for role,path in fixture.new_slots.items() if role != 'zvid'))
            fixture.checked.assert_called_once()
            self.assertEqual(fixture.data.read_text(), 'preserve exact original content')

    def test_update_retains_previous_slots_and_data_without_committed_rollback(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            receipt = fixture.run()
            self.assertEqual(tx.report(receipt)['state'], 'committed')
            retained = fixture.apps/('.zeroos-stage-'+receipt.stem)/'previous'
            for role, app in zip(apply.APPS_TO_RETAIN, native.APPS):
                self.assertEqual(native.identity(retained/app), fixture.before[role])
                self.assertNotEqual(native.identity(fixture.new_slots[role]), fixture.before[role])
            self.assertEqual(native.identity(fixture.old_slots['runtime']), fixture.before['runtime'])
            self.assertEqual(fixture.data.read_text(), 'preserve exact original content')
            with self.assertRaisesRegex(ValueError, 'completed update'):
                fixture.run(receipt=receipt.name)

    def test_failed_or_unhealthy_startup_completely_reverses_publication(self):
        for reason in ('startup-failed', 'startup-unhealthy', 'startup-timeout'):
            with self.subTest(reason=reason), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                def reject(runtime, proof, _manifest):
                    self.assertTrue((runtime/'owned').is_file())
                    self.assertTrue(proof.is_file())
                    self.assertEqual(tx.report(fixture.receipt())['state'], 'checking-startup')
                    with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                        tx.assert_no_pending(fixture.receipt().parent)
                    raise startup.StartupFailure(reason)
                fixture.checked.side_effect = reject
                with self.assertRaises(apply.RecordedFailure):
                    fixture.run()
                fixture.verify_original(self)
                status = tx.report(fixture.receipt())
                self.assertEqual((status['state'], status['failure'], status['reversed']), ('rolled-back', reason, 6))
                self.assertEqual(status['step'], 'startup-check')
                self.assertTrue(status['reason'])
                screen = installer_receipt.render_html(status)
                self.assertIn('Your chats, files and settings were not changed.', screen)
                self.assertIn('You can open zeroOS and keep working.', screen)
                self.assertNotIn('disposable installer test', screen)

    def test_interrupted_startup_remains_pending_until_explicit_recovery(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            fixture.checked.side_effect = Interrupted()
            with self.assertRaises(Interrupted):
                fixture.run()
            receipt = fixture.receipt()
            self.assertEqual(tx.report(receipt)['state'], 'checking-startup')
            fixture.run(receipt=receipt.name)
            fixture.verify_original(self)
            self.assertEqual(tx.report(receipt)['failure'], 'startup-interrupted')

    def test_a_changed_selection_during_startup_prevents_commit_and_reverse(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            fixture.checked.side_effect = lambda *_: fixture.data.write_text('changed independently')
            with self.assertRaises(apply.RecordedFailure):
                fixture.run()
            state = tx.report(fixture.receipt())
            self.assertEqual((state['state'], state['failure'], state['reversed']), ('rollback-incomplete', 'selection-changed', 0))
            self.assertEqual(fixture.data.read_text(), 'changed independently')
            self.assertTrue(fixture.new_slots['runtime'].exists())

    def test_legacy_rollback_refuses_before_moving_files_in_a_pending_publication(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            fixture.checked.side_effect = Interrupted()
            with self.assertRaises(Interrupted):
                fixture.run()
            with patch.object(native, 'verify_package', return_value=fixture.packages[fixture.previous[0]]):
                with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                    native.rollback(*fixture.previous[:2], fixture.root/'unused', fixture.apps, fixture.home, confirm_off=True)
            self.assertTrue(fixture.old_slots['runtime'].exists())
            self.assertTrue(fixture.new_slots['runtime'].exists())

    def test_component_build_order_and_rollback(self):
        for build, publish in ((None, True), ('20261024.0907', True), ('20261112.2004', False), ('20261112.2100', False)):
            with self.subTest(build=build), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                live = fixture.new_slots['zvid']
                offered = {'version':'0.2.6','build':'20261112.2004','inventorySha256':'new-zvid'}
                previous = {**offered,'build':build,'inventorySha256':'old-zvid'} if build != offered['build'] else offered
                bundle = fixture.incoming[0]/live.name
                bundle.mkdir()
                (bundle/'marker').write_text('new-zvid')
                if build:
                    live.mkdir()
                    (live/'marker').write_text(previous['inventorySha256'])
                fixture.packages[fixture.incoming[0]]['zVid'] = offered
                stack.enter_context(patch.object(native, 'verify_zvid_bundle', return_value=offered))
                stack.enter_context(patch.object(apply, 'verify_installed_zvid_bundle', return_value=previous))
                def reject(*_):
                    expected = 'new-zvid' if publish else previous['inventorySha256']
                    self.assertEqual((live/'marker').read_text(), expected)
                    raise startup.StartupFailure('startup-unhealthy')
                fixture.checked.side_effect = reject
                with self.assertRaises(apply.RecordedFailure):
                    fixture.run()
                fixture.verify_original(self)
                steps = tx.recovery_steps(fixture.receipt())
                self.assertEqual('publish-zvid' in steps, publish)
                self.assertEqual('retain-zvid' in steps, bool(build and publish))
                if build:
                    self.assertEqual((live/'marker').read_text(), previous['inventorySha256'])
                else:
                    self.assertFalse(live.exists())

    def test_each_forward_failure_restores_the_previous_slots_and_sanitizes_report(self):
        for frontier in range(6):
            with self.subTest(frontier=frontier), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                rename = tx._rename
                calls = 0
                def fail_at(source, destination, identity):
                    nonlocal calls
                    calls += 1
                    if calls == frontier+1:
                        raise OSError('secret-raw-exception-marker')
                    return rename(source, destination, identity)
                with patch.object(tx, '_rename', side_effect=fail_at):
                    with self.assertRaises(apply.RecordedFailure):
                        fixture.run()
                fixture.verify_original(self)
                receipt = fixture.receipt()
                state = tx.report(receipt)
                self.assertEqual((state['state'],state['step'],state['failure']), ('rolled-back',tx.STEPS[frontier],'publication'))
                self.assertNotIn('secret-raw-exception-marker', receipt.read_text())
                self.assertNotIn(str(fixture.root), json.dumps(state))

    def test_each_rename_frontier_recovers_after_interruption_and_can_replay(self):
        for frontier in range(6):
            with self.subTest(frontier=frontier), contextlib.ExitStack() as stack:
                fixture = Fixture(stack)
                rename = tx._rename
                calls = 0
                def crash_after(source, destination, identity):
                    nonlocal calls
                    calls += 1
                    rename(source, destination, identity)
                    if calls == frontier+1:
                        raise Interrupted()
                with patch.object(tx, '_rename', side_effect=crash_after):
                    with self.assertRaises(Interrupted):
                        fixture.run()
                receipt = fixture.receipt()
                self.assertEqual(tx.report(receipt)['state'], 'publishing')
                with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                    fixture.run()
                with self.assertRaisesRegex(ValueError, 'installation was interrupted'):
                    tx.assert_no_pending(receipt.parent)
                fixture.run(receipt=receipt.name)
                fixture.run(receipt=receipt.name)
                tx.assert_no_pending(receipt.parent)
                fixture.verify_original(self)

    def test_changed_selection_refuses_replay_without_moves(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            with patch.object(tx, '_rename', side_effect=Interrupted):
                with self.assertRaises(Interrupted):
                    fixture.run()
            receipt = fixture.receipt()
            before = receipt.read_bytes()
            fixture.data.write_text('new writes under the changed selection')
            with self.assertRaisesRegex(ValueError, 'does not match'):
                fixture.run(receipt=receipt.name)
            self.assertEqual(receipt.read_bytes(), before)
            self.assertEqual({name:native.identity(path) for name,path in fixture.old_slots.items()}, fixture.before)

    def test_replaced_rollback_slot_is_preserved_and_incomplete_is_reported(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            with patch.object(tx, '_rename', side_effect=Interrupted):
                with self.assertRaises(Interrupted):
                    fixture.run()
            receipt = fixture.receipt()
            replaced = fixture.apps/'zeroOS.app'
            replaced.rename(fixture.root/'owner-retained')
            replaced.mkdir()
            (replaced/'foreign').write_text('must not be touched')
            with self.assertRaises(apply.RecordedFailure):
                fixture.run(receipt=receipt.name)
            self.assertEqual((replaced/'foreign').read_text(), 'must not be touched')
            self.assertEqual(tx.report(receipt)['state'], 'rollback-incomplete')

    def test_intervening_file_is_not_overwritten_at_the_rename_syscall(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            rename = tx.rename_excl
            occupied = fixture.new_slots['inventory']
            def raced(source, destination):
                if destination == occupied:
                    occupied.write_text('foreign')
                return rename(source, destination)
            with patch.object(tx, 'rename_excl', side_effect=raced):
                with self.assertRaises(apply.RecordedFailure):
                    fixture.run()
            self.assertEqual(occupied.read_text(), 'foreign')
            self.assertEqual(tx.report(fixture.receipt())['state'], 'rollback-incomplete')
            self.assertFalse(fixture.new_slots['controller'].exists())

    def test_retained_app_content_is_reverified_before_recovery(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            rename = tx._rename
            def interrupt_retention(source, destination, identity):
                rename(source, destination, identity)
                raise Interrupted()
            with patch.object(tx, '_rename', side_effect=interrupt_retention):
                with self.assertRaises(Interrupted):
                    fixture.run()
            receipt = fixture.receipt()
            retained = fixture.apps/('.zeroos-stage-'+receipt.stem)/'previous/zeroOS.app'
            (retained/'owned').write_text('replaced bytes under the same directory identity')
            with self.assertRaises(apply.RecordedFailure):
                fixture.run(receipt=receipt.name)
            self.assertTrue(retained.exists())
            self.assertFalse(fixture.old_slots['controller'].exists())
            self.assertEqual(tx.report(receipt)['state'], 'rollback-incomplete')

    def test_staging_failure_is_reported_and_never_publishes(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            with patch.object(native, 'stage_installation', side_effect=OSError('outside path or secret')):
                with self.assertRaises(apply.RecordedFailure):
                    fixture.run()
            self.assertEqual(tx.report(fixture.receipt())['state'], 'preparation-failed')
            self.assertFalse(any(path.exists() for path in fixture.new_slots.values()))
            self.assertNotIn('secret', fixture.receipt().read_text())

    def test_mismatched_signer_build_and_missing_off_confirmation_refuse_before_publication(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack)
            with self.assertRaisesRegex(ValueError, 'shut down'):
                fixture.run(confirm=False)
            incoming = fixture.packages[fixture.incoming[0]]
            incoming['releaseProfile']['buildVersion'] = '9'
            with self.assertRaisesRegex(ValueError, 'newer build'):
                fixture.run()
            incoming['releaseProfile']['buildVersion'] = '20'
            incoming['localSigning'] = {'fixture':False}
            with self.assertRaisesRegex(ValueError, 'signing bindings'):
                fixture.run()
            fixture.verify_original(self)

    def test_report_refuses_tampered_or_relinked_receipt(self):
        with contextlib.ExitStack() as stack:
            fixture = Fixture(stack, previous=False)
            receipt = fixture.run()
            data = json.loads(receipt.read_text())
            data['steps'][0] = ' arbitrary command'
            receipt.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, 'invalid'):
                tx.report(receipt)
            original = receipt.with_suffix('.retained')
            receipt.rename(original)
            receipt.symlink_to(original)
            with self.assertRaisesRegex(ValueError, 'invalid'):
                tx.report(receipt)


if __name__ == '__main__':
    unittest.main()
