"""Opt-in native proof using only owned APFS fixtures. No installed service."""
from base64 import b64encode
from contextlib import contextmanager
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import unittest
import uuid

import desktop_release
import external_data_root as drives
from content_layout import assert_selected_layout
from offline_recovery import encoded
from portable_restore import destination_config
from portable_restore_journal import observe_tree, prepare_selectors, read_fixed, run_transition
from private_connection import configuration
from restore_promotion import fsync_dir, identity, rename_excl


_DISK = re.compile(r'/dev/disk[0-9]+\Z')
_MOUNT = re.compile(r'zeroos-external-fixture-[a-f0-9]{20}\Z')
_ROOT = re.compile(r'zeroos-external-test-[A-Za-z0-9_-]{6,50}\Z')
_STORE = 'installer-external-test-store'


class Interrupted(BaseException):
    pass


class Images:
    def __init__(self, root):
        self.root = root
        self.mount = Path('/Volumes') / ('zeroos-external-fixture-' + secrets.token_hex(10))
        self.root_identity = self.verify_root()
        self.images = {}

    def verify_root(self):
        entry = self.root.lstat()
        if (self.root.parent != Path('/private/tmp') or not _ROOT.fullmatch(self.root.name)
                or self.root != self.root.resolve() or entry.st_uid != os.getuid()
                or not stat.S_ISDIR(entry.st_mode) or stat.S_IMODE(entry.st_mode) != 0o700):
            raise RuntimeError('Expected a private generated external volume fixture directory.')
        return entry.st_dev, entry.st_ino

    def image_identity(self, image):
        entry = image.lstat()
        if not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.getuid() or entry.st_nlink != 1:
            raise RuntimeError('The disposable image is not an owned regular file.')
        return entry.st_dev, entry.st_ino

    def invoke(self, command, *args):
        result = subprocess.run(['/usr/bin/hdiutil', command, *map(str, args)], capture_output=True,
                                stdin=subprocess.DEVNULL, check=False, timeout=60,
                                cwd=self.root, env={'PATH':'/usr/bin:/bin','HOME':str(self.root),
                                                    'TMPDIR':str(self.root)})
        if result.returncode != 0:
            raise RuntimeError(f'Disposable disk image {command} failed (exit {result.returncode}).')
        return result.stdout

    def create(self):
        image = self.root / ('fixture-' + secrets.token_hex(8) + '.dmg')
        if self.verify_root() != self.root_identity or os.path.lexists(image):
            raise RuntimeError('The disposable image slot is not available.')
        self.invoke('create','-size','128m','-fs','APFS','-volname',self.mount.name,image)
        self.images[image] = self.image_identity(image)
        return image

    def _detach_reserved_mount(self, image):
        # If attach omitted the whole-disk ID, the separately queried backing
        # image and our exact reserved mount still identify this fixture.
        if (self.verify_root() != self.root_identity or self.image_identity(image) != self.images[image]
                or not os.path.ismount(self.mount)):
            raise RuntimeError('No verified disposable mount is available for cleanup.')
        inventory = plistlib.loads(self.invoke('info', '-plist'))['images']
        own = [entry for entry in inventory if entry.get('image-path') == str(image)]
        if len(own) != 1 or [entry['mount-point'] for entry in own[0]['system-entities']
                              if 'mount-point' in entry] != [str(self.mount)]:
            raise RuntimeError('The disposable backing image and reserved mount could not be reconciled.')
        self.invoke('detach', str(self.mount))
        if os.path.lexists(self.mount):
            raise RuntimeError('The disposable external mount was not released.')

    @contextmanager
    def attach(self, image, *, owners=True):
        if (self.verify_root() != self.root_identity or image not in self.images
                or self.image_identity(image) != self.images[image]
                or not _MOUNT.fullmatch(self.mount.name) or os.path.lexists(self.mount)):
            raise RuntimeError('The disposable image or mount slot is not the one just reserved.')
        response = self.invoke('attach','-plist','-nobrowse','-noautoopen','-owners','on' if owners else 'off',image)
        entries = plistlib.loads(response)['system-entities']
        # hdiutil may return the synthesized APFS volume before its physical disk.
        disks = [entry.get('dev-entry') for entry in entries if entry.get('content-hint') == 'GUID_partition_scheme']
        if len(disks) != 1 or not isinstance(disks[0], str) or not _DISK.fullmatch(disks[0]):
            self._detach_reserved_mount(image)
            raise RuntimeError('The fixture image returned no detach authority.')
        device = disks[0]
        try:
            points = [item['mount-point'] for item in entries if 'mount-point' in item]
            if points != [str(self.mount)]:
                raise RuntimeError('The disposable image mounted outside its reserved slot.')
            yield self.mount/'owner'/'Data'
        finally:
            self.invoke('detach',device)
            if os.path.lexists(self.mount):
                raise RuntimeError('The disposable external mount was not released.')


class ExternalRootTests(unittest.TestCase):
    def setUp(self):
        if sys.platform!='darwin' or os.getuid()==0:
            self.fail('This explicit native qualification requires a non-root Mac user.')
        temporary = tempfile.TemporaryDirectory(prefix='zeroos-external-test-',dir='/private/tmp')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.images = Images(self.root)
        self.owner = os.getuid()
        self.release = self.root/'verified-release'
        runtime = self.release/'.zeroos-runtime'
        runtime.mkdir(mode=0o700,parents=True)
        source = Path(desktop_release.__file__).resolve().parents[1]
        desktop_release.compile_volume_identity(source,runtime)
        desktop_release.write_release_inventory(self.release,self.root/'verified-release.inventory.json')

    def enrolled(self, data):
        directory, volume = drives.observe(data,self.owner,release=self.release)
        store = assert_selected_layout(data,2)['storeId']
        return configuration({'dataRoot':str(data),'layoutVersion':2,
                              'externalRoot':{'version':1,'uuid':volume,'inode':str(directory.st_ino),'storeId':store}})

    def observe_selection(self, selected):
        selected = configuration(selected)
        root = Path(selected['dataRoot'])
        expected = selected['externalRoot']
        result = drives.check(root,expected,self.owner,release=self.release)
        self.assertEqual(assert_selected_layout(root,2)['storeId'],expected['storeId'])
        return result

    @staticmethod
    def seed(data, label):
        data.mkdir(mode=0o700,parents=True)
        for folder in ('identity','personal'):
            (data/folder).mkdir(mode=0o700)
        (data/'.zeroos-root').write_bytes(b'')
        (data/'.zeroos-root.json').write_bytes(encoded({'product':'zeroOS','layoutVersion':2,'createdAt':'2026-11-23T12:00:00Z'}))
        (data/'content-layout.json').write_bytes(encoded({'version':1,'kind':'zeroos-content-layout',
            'layoutVersion':2,'storeId':_STORE,'revision':1,'partitions':[]}))
        (data/'identity/store.json').write_bytes(encoded({'schemaVersion':3,'kind':'zeroos-identity',
                                                           'storeId':_STORE,'epoch':0}))
        (data/'contents').write_bytes(label)

    def test_native_enrolment_checks_original_on_detach_and_wrong_volume(self):
        original, substitute = self.images.create(), self.images.create()
        with self.images.attach(original) as data:
            self.seed(data,b'fixture tree')
            approved = self.enrolled(data)
            self.observe_selection(approved)
        with self.assertRaisesRegex(ValueError,'missing'):
            self.observe_selection(approved)
        with self.images.attach(substitute) as data:
            self.seed(data,b'fixture tree')
            self.assertNotEqual(self.enrolled(data)['externalRoot']['uuid'],approved['externalRoot']['uuid'])
            with self.assertRaisesRegex(ValueError,'replaced'):
                self.observe_selection(approved)
        with self.images.attach(original) as data:
            self.assertEqual(self.enrolled(data),approved)
            self.observe_selection(approved)
            retained = data.with_name('Retained')
            rename_excl(data,retained)
            fsync_dir(data.parent)
            self.seed(data,b'fixture tree')
            self.assertNotEqual(data.stat().st_ino,retained.stat().st_ino)
            with self.assertRaisesRegex(ValueError,'replaced'):
                self.observe_selection(approved)
            rename_excl(data,data.with_name('Unknown'))
            rename_excl(retained,data)
            fsync_dir(data.parent)
            self.observe_selection(approved)
            self.assertEqual((data.with_name('Unknown')/'contents').read_bytes(),b'fixture tree')

    def test_native_enrolment_refuses_original_volume_with_ownership_ignored(self):
        image = self.images.create()
        with self.images.attach(image) as data:
            self.seed(data,b'fixture tree')
            approved = self.enrolled(data)

        with self.images.attach(image,owners=False) as data:
            probe = drives.pinned_probe(self.release,self.owner)
            facts = probe(data)
            self.assertEqual(facts['uuid'],approved['externalRoot']['uuid'])
            self.assertEqual(facts['ino'],approved['externalRoot']['inode'])
            self.assertTrue(facts['flags'] & drives.MNT_IGNORE_OWNERSHIP)
            with self.assertRaisesRegex(ValueError,'ownership enabled'):
                self.observe_selection(approved)
            self.assertEqual((data/'contents').read_bytes(),b'fixture tree')
            print('The pinned external volume reader refused the ownership-ignored mount.',flush=True)

    def test_verified_external_publication_replays_rollback_and_rebind_after_remount(self):
        for cutover in ('root-published','config-replaced'):
            with self.subTest(cutover=cutover):
                self.exercise_transition(cutover)

    def exercise_transition(self, cutover):
        operation = str(uuid.uuid4())
        workspace = self.root/('workspace-'+operation)
        config = workspace/'.zeroos'
        config.mkdir(mode=0o700,parents=True)
        archive = workspace/'fixture.zeroosbackup'
        archive.write_bytes(b'disposable archive witness')
        key = secrets.token_bytes(32)
        image = self.images.create()
        holder = Images(self.root)
        placeholder = holder.create()
        with self.images.attach(image) as data:
            self.seed(data,b'prior bytes and identity')
            approved = self.enrolled(data)
            staged = data.parent/('.zeroos-portable-stage-'+operation)
            self.seed(staged,b'staged bytes with same identity')
            selected = destination_config(approved,data,staged,approved['externalRoot']['uuid'],_STORE)
            self.assertNotEqual(selected['externalRoot']['inode'],approved['externalRoot']['inode'])
            previous, following = encoded(approved), encoded(selected)
            selector = config/'config.json'
            selector.write_bytes(previous)
            original = observe_tree(data)
            record = {'version':1,'operation':operation,'state':'verified','reader':{},
                      'archive':str(archive),'archiveSha256':sha256(archive.read_bytes()).hexdigest(),
                      'previous':b64encode(previous).decode(),'next':b64encode(following).decode(),
                      'live':str(data),'stage':str(staged),'parentIdentity':identity(data.parent),
                      'configIdentity':identity(selector),'selectors':prepare_selectors(config,operation,previous,following),
                      'environment':{'kind':'clean','markerSha256':'a'*64,'originalRoot':str(data),'originalTree':original},
                      'previousTree':original,'stagedTree':observe_tree(staged),'custody':[]}

            def signature(row):
                return hmac.digest(key,encoded({name:value for name,value in row.items() if name!='state'}),'sha256')

            approved_seal = signature(record)

            def fault(state):
                if state==cutover:
                    raise Interrupted()

            with self.assertRaises(Interrupted):
                run_transition(config,workspace,record,fault=fault)
            if cutover=='root-published':
                with self.assertRaisesRegex(ValueError,'configuration'):
                    configuration(json.loads(read_fixed(selector)))
            else:
                self.observe_selection(selected)
            with self.assertRaisesRegex(ValueError,'incomplete'):
                drives.assert_no_pending(config)
            with self.assertRaisesRegex(ValueError,'replaced'):
                self.observe_selection(approved)
        with self.assertRaisesRegex(ValueError,'missing'):
            self.observe_selection(approved)
        with holder.attach(placeholder), self.images.attach(image) as data:
            pending = json.loads(read_fixed(config/drives.PENDING_JOURNAL))
            self.assertTrue(hmac.compare_digest(signature(pending),approved_seal))
            modified = {**pending,'archiveSha256':'0'*64}
            self.assertFalse(hmac.compare_digest(signature(modified),approved_seal))
            pinned_probe = drives.pinned_probe(self.release,self.owner)
            attached_parent, actual_volume = drives.volume_identity(data.parent,self.owner,pinned_probe)
            self.assertEqual((actual_volume,attached_parent.st_ino),
                             (approved['externalRoot']['uuid'],record['parentIdentity'][1]))
            self.assertNotEqual(attached_parent.st_dev,record['parentIdentity'][0])

            def verify_bound_remount():
                self.assertTrue(hmac.compare_digest(signature(json.loads(read_fixed(config/drives.PENDING_JOURNAL))),approved_seal))
                parent, uuid_value = drives.volume_identity(data.parent,self.owner,pinned_probe)
                self.assertEqual((parent.st_dev,parent.st_ino,uuid_value),
                                 (attached_parent.st_dev,attached_parent.st_ino,actual_volume))

            result = run_transition(config,workspace,pending,recover=True,
                                    reattached_device=attached_parent.st_dev,check=verify_bound_remount)
            drives.assert_no_pending(config)
            value = json.loads(read_fixed(selector))
            if cutover=='root-published':
                self.assertEqual(result,'rolled_back')
                self.assertEqual(read_fixed(selector),previous)
                self.assertEqual(value,approved)
                self.assertEqual((data/'contents').read_bytes(),b'prior bytes and identity')
                self.assertEqual((staged/'contents').read_bytes(),b'staged bytes with same identity')
            else:
                self.assertEqual(result,'completed')
                self.assertEqual(read_fixed(selector),following)
                self.assertEqual(value,selected)
                self.assertEqual((data/'contents').read_bytes(),b'staged bytes with same identity')
                retained = data.with_name('.zeroos-portable-retained-'+operation)
                self.assertEqual((retained/'contents').read_bytes(),b'prior bytes and identity')
            self.observe_selection(value)
            print(f'Confirmed {result} after device-number change.',flush=True)


if __name__=='__main__':
    if sys.argv[1:]!=['--qualify-disposable-external']:
        raise SystemExit('Run only the explicit disposable external-root qualification.')
    unittest.main(argv=[sys.argv[0],'-v'])
