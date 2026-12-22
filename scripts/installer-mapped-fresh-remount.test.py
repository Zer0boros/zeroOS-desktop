"""Opt-in disposable APFS proof for original mapped Fresh selection and publication bindings."""
from contextlib import ExitStack
from hashlib import sha256
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

from installer_mapped_fresh_publication import committed_snapshot, publication, recover_pending
from installer_volume_identity import _opened_volume
import installer_transaction as tx


HERE = Path(__file__).parent
Images = runpy.run_path(str(HERE/'installer-external-root.test.py'))['Images']
MappedFresh = runpy.run_path(str(HERE/'installer-runtime-fresh-placement.test.py'))['MappedFreshTests']


class RemountTests(unittest.TestCase):
    def test_missing_detach_disk_id_releases_reserved_fixture_mount(self):
        import plistlib
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as root:
            fixture = Images(Path(root))
            image = fixture.create()
            invoke = fixture.invoke
            def omit_scheme_label(command, *args):
                result = invoke(command, *args)
                if command == 'attach':
                    rows = plistlib.loads(result)
                    for item in rows['system-entities']:
                        item.pop('content-hint', None)
                    return plistlib.dumps(rows)
                return result
            try:
                with (patch.object(fixture, 'invoke', side_effect=omit_scheme_label),
                      self.assertRaisesRegex(RuntimeError, 'no detach authority'), fixture.attach(image)):
                    self.fail('A missing device authority was accepted.')
                self.assertFalse(os.path.lexists(fixture.mount))
            finally:
                # One exact generated image can be mounted for this disposable
                # fixture. Clean up after a RED result as well as a passing case.
                if os.path.ismount(fixture.mount):
                    invoke('detach', str(fixture.mount))
            print('PASS: the reserved disposable image was detached when its physical device ID was unavailable.')

    def test_pending_and_committed(self):
        self.assertEqual(sys.platform, 'darwin')
        self.assertNotEqual(os.getuid(), 0)
        with tempfile.TemporaryDirectory(prefix='zeroos-external-test-', dir='/private/tmp') as root:
            primary, reserve = Images(Path(root)), Images(Path(root))
            image, blocker = primary.create(), reserve.create()
            for committed in (False, True):
                with ExitStack() as fixture:
                    with primary.attach(image) as data, _opened_volume(primary.mount) as volume:
                        data.mkdir(mode=0o700, parents=True, exist_ok=True)
                        case = MappedFresh()
                        with patch.object(tempfile, 'tempdir', str(data)):
                            case.setUp()
                        fixture.callback(case.doCleanups)
                        j = case.joined
                        self.assertTrue(j.fixture.home.is_relative_to(data))
                        j.volume = volume
                        service, package, manifest = fixture.enter_context(case.admitted())
                        with case.staged_mapped_slots(service, package, manifest) as (_, original, path, guard):
                            with publication(service, finder_guard=guard, create_from=original) as (records, moves, anchors):
                                if committed:
                                    tx.publish(path, moves, anchors=anchors, records=records, verify_originals=records.recheck,
                                               check_startup=j.fixture.checked)
                                else:
                                    tx.publish_closed(path, moves, anchors=anchors, records=records)
                        original_bytes = path.read_bytes()
                        initial_device = path.stat().st_dev
                        original_selection = original[0]['applyAnchor']['selection']
                        initial_slots = [volume.identity_at(m.destination) for m in moves]
                    with reserve.attach(blocker), primary.attach(image), _opened_volume(primary.mount) as new_volume:
                        self.assertNotEqual(path.stat().st_dev, initial_device)
                        service.volume = j.volume = new_volume
                        self.assertEqual(original_bytes, path.read_bytes())
                        self.assertEqual(initial_slots, [new_volume.identity_at(m.destination) for m in moves])
                        self.assertEqual(original_selection['configIdentity'], new_volume.identity_at(j.settings))
                        self.assertEqual(original_selection['workspaceIdentity'], new_volume.identity_at(j.data))
                        if committed:
                            store = j.data/'identity'/'store.json'
                            store.write_bytes(store.read_bytes()+b'\n')
                            observed = committed_snapshot(service)
                            self.assertEqual(observed['receiptSHA256'], sha256(original_bytes).hexdigest())
                            self.assertEqual(observed['result']['state'], 'committed')
                            self.assertEqual(path.read_bytes(), original_bytes)
                        else:
                            def approved(action, fence, name, volume_uuid):
                                return (action, fence['approval'], name, volume_uuid) == (
                                    'fresh-pending-recovery', original[0]['approval'], path.name, initial_slots[0][0])
                            self.assertEqual(recover_pending(service, verify_approval=approved)['state'], 'rolled-back')
                            self.assertEqual(initial_slots, [new_volume.identity_at(m.source) for m in moves])
                        fixture.close()
            print('PASS: pending and committed mapped Fresh receipts reopened on renumbered APFS, with original selection and slot identities.')


if __name__ == '__main__':
    if sys.argv[1:] != ['--qualify-disposable-mapped-fresh']:
        raise SystemExit('Select the registered disposable mapped Fresh qualification.')
    unittest.main(argv=[sys.argv[0]], defaultTest='RemountTests')
