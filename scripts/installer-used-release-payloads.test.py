"""Lossless release retention using synthetic enrollment or explicit disposable APFS images."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace

import installer_release_payloads as storage
import installer_retention as retention
import rollback_kit
from installed_controller_handoff import installation_lock_paths
from installer_volume_identity import system_data_volume, _opened_volume

SCRIPTS = Path(__file__).resolve().parent
fixture = runpy.run_path(str(SCRIPTS/'installer-retention.test.py'))
History, LayoutDriver, Images = (fixture[n] for n in ('History','LayoutDriver','Images'))
ROLES = ('viewer','controller')
BULK = b'0123456789ABCDEF' * (32*1024)
DATAFILE = 'node_modules/a/contents'
ENGINE = 'runtime/bin/engine'
PRIVATE = '.zeroos-runtime/raw-launch-attempts/sentinel'
CACHE = 'server/__pycache__/opaque'


def install_programs(root, proof, data=BULK):
    (root/'node_modules/a').mkdir(parents=True)
    (root/DATAFILE).write_bytes(data)
    (root/'node_modules/tool').symlink_to('a/contents')
    (root/'runtime/bin').mkdir(parents=True)
    (root/ENGINE).write_bytes(data)
    (root/'.zeroos-runtime').mkdir(exist_ok=True)
    (root/'.zeroos-runtime/shipped-helper').write_bytes(b'helper')
    (root/'server').mkdir()
    rows = rollback_kit.inventory(root)
    proof.write_bytes(rollback_kit.encoded({'schema':1,'digest':rollback_kit.inventory_digest(rows),'files':rows}))


def add_private(root, name):
    for path in (root/PRIVATE,root/CACHE):
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(name)
    return {p:(root/p).lstat().st_ino for p in (PRIVATE,CACHE)}


class ProgramsDriver(LayoutDriver):
    """Real enrolled update/publication with synthetic, correctly inventoried program files and apps."""
    def stage_candidate(self):
        super().stage_candidate()
        install_programs(self.staged['runtime'],self.staged['inventory'])
        self.incoming['apps'] = {app:rollback_kit.inventory(self.staged[role])
                                 for role,app in fixture['APP'].items()}
        self.incoming['runtimeInventorySha256'] = hashlib.sha256(self.staged['inventory'].read_bytes()).hexdigest()

    def verify_offer(self,target):
        if target != self.new_hash:
            raise ValueError('Unexpected offer.')
        self.verify_set(self.staged)

    def verify_set(self,slots):
        for role in ROLES:
            fixture['verify_object'](slots[role],role,self.new_generation)
        if hashlib.sha256(slots['inventory'].read_bytes()).hexdigest() != self.incoming['runtimeInventorySha256']:
            raise ValueError('The fixture inventory differs from its package digest.')
        fixture['installer'].immutable_runtime(slots['runtime'],slots['inventory'])

    def verify_candidate(self):
        self.verify_set(self.slots)


class ArchiveFixture:
    def __init__(self,base,volume):
        self.base = base
        self.support = base/'support'
        self.releases = self.support/'releases'
        self.releases.mkdir(parents=True,exist_ok=True)
        self.retention = base/'retention'
        self.retention.mkdir(mode=0o700,exist_ok=True)
        self.view = SimpleNamespace(retention=self.retention,mac_key=b'synthetic key',volume=volume,
                                    releases_folder=lambda:self.releases)

    def prepare(self, n, *, package=None, clone=None, data=BULK):
        name = 'release-'+str(n)
        root, proof = self.releases/name,self.releases/(name+'.inventory.json')
        if package:
            template = next(p for p in (package/'releases').iterdir() if p.is_dir())
            subprocess.run(['/bin/cp','-cRp',str(template),str(root)],check=True)
            shutil.copyfile(package/'release-inventory.json',proof)
        else:
            root.mkdir()
            install_programs(root,proof,data)
        if clone:
            for leaf in (DATAFILE,ENGINE):
                (root/leaf).unlink()
                subprocess.run(['/bin/cp','-cp',str(clone/leaf),str(root/leaf)],check=True)
        private = add_private(root,name)
        tx = '%032x'%n
        job = storage.namespace(self.view,create=True)/tx
        job.mkdir(mode=0o700)
        vol = self.view.volume
        anchor = dict(schema=1,transaction=tx,package=hashlib.sha256(name.encode()).hexdigest(),release=name,
                      proof=hashlib.sha256(proof.read_bytes()).hexdigest(),root=vol.identity_at(root),
                      inventory=vol.identity_at(proof),trees={n:vol.identity_at(root/n) for n in storage.TREES})
        storage.record(self.view,job/'anchor.json',anchor,new=True)
        return root,job,anchor,private

    def archive(self, item, fault=None):
        jobs = storage.anchors(self.view)
        sources = storage.canonical_sources(self.view,jobs,retention.Budget())
        root,job,anchor,_ = item
        return storage.archive(self.view,job,anchor,{},jobs,sources,retention.Budget(),fault=fault)

    def verify(self,item,expected=BULK):
        root,job,anchor,sentinels = item
        shell = job/'shell'
        assert not os.path.lexists(root)
        assert self.view.volume.identity_at(shell) == anchor['root']
        assert self.view.volume.identity_at(job/'inventory.json') == anchor['inventory']
        assert (shell/DATAFILE).read_bytes() == (shell/ENGINE).read_bytes() == expected
        for opaque,ino in sentinels.items():
            assert (shell/opaque).lstat().st_ino == ino and (shell/opaque).read_text() == anchor['release']
        assert (shell/'node_modules/tool').is_symlink()
        assert (shell/'node_modules/tool').read_bytes() == expected
        fixture['installer'].immutable_runtime(shell,job/'inventory.json')


class Lost(BaseException):
    """An installer process loss for these throwaway files."""


class UsedReleases(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='zeroos-archive-test-',dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        volume = system_data_volume()
        self.fixture = ArchiveFixture(Path(self.temp.name),volume.__enter__())
        self.addCleanup(volume.__exit__,None,None,None)

    def test_payload_handoff_reports_the_named_filesystem_hold(self):
        import errno
        from unittest.mock import patch
        home = self.fixture.base/'account'
        history = History(home, self.fixture.view.volume)
        history.update('A', 'B', ProgramsDriver)
        storage.after_commit(history.view())
        with patch.object(storage, 'after_commit', side_effect=OSError(errno.ELOOP, 'unverified slot')):
            result = storage.post_success(history.engine, history.key, history.volume, history.reference,
                                          home/'Applications', home, history.result)
        self.assertEqual(result, {'hold': 'retention-leaf-changed'})
        view = history.view()
        self.assertEqual(retention._load(view, view.retention/'last.json')['hold'], result['hold'])
        self.assertEqual(history.engine.report(history.driver.tx)['state'], 'committed')

    def test_archive_uses_signed_shell_and_inventory_ids_and_reproves_each_on_resume(self):
        from unittest.mock import patch
        item = self.fixture.prepare(1)
        root, job, anchor, _ = item
        proof = self.fixture.releases/(anchor['release']+'.inventory.json')
        volume = self.fixture.view.volume
        move = storage._rename_excl
        with patch.object(storage, '_rename_excl', wraps=move) as observed:
            def stop(frontier):
                if frontier == 'inventory-moved':
                    raise Lost()
            with self.assertRaises(Lost):
                self.fixture.archive(item, stop)
            self.assertEqual([(c.args, c.kwargs) for c in observed.call_args_list], [
                ((root, job/'shell', volume, anchor['root']), {}),
                ((proof, job/'inventory.json', volume, anchor['inventory']), {})])
            observed.reset_mock()
            self.fixture.archive(item)
            self.assertEqual([(c.args, c.kwargs) for c in observed.call_args_list], [
                ((root, job/'shell', volume, anchor['root']), {'moved': True}),
                ((proof, job/'inventory.json', volume, anchor['inventory']), {'moved': True})])
        self.fixture.verify(item)

    def test_complete_independent_files_remain_after_canonical_content_changes(self):
        a,b = (self.fixture.prepare(n) for n in (1,2))
        self.assertEqual(self.fixture.archive(a)['sharedBytes'],0)
        state = self.fixture.archive(b)
        self.assertEqual(state['sharedBytes'],2*len(BULK))
        self.fixture.verify(a)
        self.fixture.verify(b)
        p=a[1]/'shell'/DATAFILE
        p.write_bytes(b'only reference changed')
        p.unlink()
        self.fixture.verify(b)

    def test_unique_bytes_and_unknown_metadata_stay_complete(self):
        a,b,c = (self.fixture.prepare(n,data=BULK if n<3 else b'x'*len(BULK)) for n in (1,2,3))
        self.fixture.archive(a)
        leaf=b[0]/DATAFILE
        subprocess.run(['/usr/bin/xattr','-w','com.zeroos.fixture','preserve-only',str(leaf)],check=True)
        original=leaf.stat().st_ino
        result=self.fixture.archive(b)
        self.assertEqual((result['sharedBytes'],result['keptFiles']),(len(BULK),1))
        self.assertEqual((b[1]/'shell'/DATAFILE).stat().st_ino,original)
        self.assertEqual(self.fixture.archive(c)['sharedBytes'],0)
        self.fixture.verify(c,b'x'*len(BULK))

    def test_every_interruption_recovers_a_complete_file_and_preserves_operational_bytes(self):
        f=self.fixture
        f.archive(f.prepare(1))
        for n, stage in enumerate(('archive-intent','shell-moved','inventory-moved','clone-created',
                                   'clone-verified','clone-exchanged','duplicate-removed','file-recorded',
                                   'archive-complete'),2):
            b=f.prepare(n)
            def cut(at):
                if at==stage:raise Lost()
            with self.assertRaises(Lost):f.archive(b,cut)
            records=storage.anchors(f.view)
            self.assertIn(b[2]['transaction'],records)
            result=f.archive(b)
            self.assertEqual(result['sharedBytes'],2*len(BULK))
            f.verify(b)

    def test_uncertain_tree_or_displaced_file_is_kept(self):
        f=self.fixture
        f.archive(f.prepare(1))
        changed=f.prepare(2)
        (changed[0]/'node_modules/a/extra').write_text('foreign')
        with self.assertRaises(retention.RetentionHold):f.archive(changed)
        self.assertTrue(changed[0].exists())
        b=f.prepare(3)
        def cut(at):
            if at=='clone-exchanged':raise Lost()
        with self.assertRaises(Lost):f.archive(b,cut)
        original=b[1]/'clone-candidate'
        original.write_bytes(b'changed displaced file')
        with self.assertRaises(retention.RetentionHold):f.archive(b)
        self.assertEqual(original.read_bytes(),b'changed displaced file')
        f.verify(b)

    def test_signed_publication_lookup_includes_both_apps_and_holds_legacy_history(self):
        home=self.fixture.base/'owner'
        h=History(home,self.fixture.view.volume)
        for old,new in zip('ABCDE','BCDEF'):
            h.update(old,new,ProgramsDriver)
            add_private(h.driver.slots['runtime'],new)
            before=h.sealed_records()
            result=storage.after_commit(h.view())
            self.assertEqual(before,h.sealed_records())
            self.assertEqual(result['archived'],int(new in 'DEF'))
        released=storage.checked_lookup(h.view(),fixture['software_hash']('B'))
        self.assertEqual(set(released),{'controller','viewer','runtime','inventory'})
        for role in ROLES:fixture['verify_object'](released[role],role,'B')
        fixture['installer'].immutable_runtime(released['runtime'],released['inventory'])
        self.assertEqual((released['runtime']/PRIVATE).read_text(),'B')
        self.assertTrue((h.view().releases_folder()/'A').is_dir())
        self.assertTrue((h.view().releases_folder()/'E').is_dir())
        self.assertTrue((h.view().releases_folder()/'F').is_dir())
        (released['runtime']/ENGINE).write_bytes(b'x'*len(BULK))
        with self.assertRaises(retention.RetentionHold):storage.checked_lookup(h.view(),fixture['software_hash']('B'))

    def test_eight_persistent_holds_do_not_starve_later_verified_generations(self):
        home=self.fixture.base/'owner'
        h=History(home,self.fixture.view.volume)
        previous='A'
        kept=[]
        for n in range(1,15):
            name='release-%02d'%n
            h.update(previous,name,ProgramsDriver)
            if 2 <= n <= 9:
                path=h.view().releases_folder()/previous/'node_modules/unknown'
                path.write_text('kept on purpose')
                kept.append(path)
            storage.after_commit(h.view())
            previous=name
        for path in kept:
            self.assertEqual(path.read_text(),'kept on purpose')
        self.assertTrue(storage.checked_lookup(h.view(),fixture['software_hash']('release-09'))['runtime'].is_dir())

    def test_production_issuer_embeds_only_the_lossless_archive_hook(self):
        import ast,base64,io,zipfile
        assembly=runpy.run_path(str(SCRIPTS/'installer-entry-build.py'))
        content=assembly['_payload'](SCRIPTS.parent,qualification=False)
        line=next(line for line in content.splitlines() if line.startswith('DATA='))
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(ast.literal_eval(line[5:])))) as archive:
            for module in ('installer_release_payloads','installer_release_clone'):
                self.assertEqual(archive.read(module+'.py'),(SCRIPTS/(module+'.py')).read_bytes())
            issuer=archive.read('installer_production_issuer.py').decode()
            self.assertIn('from installer_release_payloads import post_success',issuer)
            self.assertNotIn('from installer_retention import post_success',issuer)

    def test_explicit_hold_and_replaced_prior_app_keep_the_complete_original(self):
        home=self.fixture.base/'owner'
        h=History(home,self.fixture.view.volume)
        h.update('A','B',ProgramsDriver)
        storage.after_commit(h.view())
        retention.add_holds(h.view(),[fixture['software_hash']('B')])
        for old,new in zip('BCD','CDE'):
            h.update(old,new,ProgramsDriver)
            if new=='E':
                slot=h.drivers[2].retained/'ZER0.app'
                slot.rename(self.fixture.base/'aside')
                shutil.copytree(self.fixture.base/'aside',slot)
                self.assertTrue(storage.after_commit(h.view())['deferred'])
            else:storage.after_commit(h.view())
        self.assertTrue((h.view().releases_folder()/'B').is_dir())
        self.assertTrue((h.view().releases_folder()/'C').is_dir())


PACKAGE_MANIFEST = 'installation-package.json'
HELPER = '1'*64+':'+'2'*40


def kept_package(home, generation):
    """Where this synthetic release process keeps each signed package: inside the account's home."""
    return home/'Library'/'Application Support'/'synthetic-release-packages'/generation


class PackagedDriver(ProgramsDriver):
    """Every generation also has a kept package; each update names its predecessor's, as the operator does."""
    where = staticmethod(kept_package)

    def __init__(self, home, tx, old, new):
        super().__init__(home, tx, old, new)
        previous = self.where(home, old)
        if previous.is_dir():
            self.request.previous = (str(previous), *self.request.previous[1:])

    def stage_candidate(self):
        super().stage_candidate()
        kept = self.where(self.home, self.new_generation)
        kept.parent.mkdir(parents=True, exist_ok=True)
        kept.mkdir(mode=0o700)
        (kept/'releases').mkdir(mode=0o700)
        subprocess.run(['/bin/cp', '-cRp', str(self.staged['runtime']), str(kept/'releases'/self.new_generation)], check=True)
        shutil.copyfile(self.staged['inventory'], kept/'release-inventory.json')
        for role, app in fixture['APP'].items():
            subprocess.run(['/bin/cp', '-cRp', str(self.staged[role]), str(kept/app)], check=True)
        (kept/PACKAGE_MANIFEST).write_text(json.dumps({
            'package': self.new_hash, 'releaseID': self.new_generation,
            'runtimeInventorySha256': self.incoming['runtimeInventorySha256'], 'apps': self.incoming['apps']}))


def allocation(*roots):
    """Independent count of the allocated bytes of every regular file below these roots."""
    total = 0
    for root in roots:
        for path in Path(root).rglob('*'):
            info = path.lstat()
            if stat.S_ISREG(info.st_mode):
                total += info.st_blocks * 512
    return total


def tree_digest(root):
    digest = hashlib.sha256()
    for path in sorted(Path(root).rglob('*')):
        info = path.lstat()
        digest.update(str(path.relative_to(root)).encode()+b'\0'+oct(info.st_mode).encode())
        if stat.S_ISREG(info.st_mode):
            digest.update(path.read_bytes())
        elif stat.S_ISLNK(info.st_mode):
            digest.update(os.readlink(path).encode())
    return digest.hexdigest()


def rewrite_in_place(path, data):
    """Same file ID, same size, different bytes."""
    before = path.lstat()
    with open(path, 'r+b') as handle:
        handle.write(data)
    after = path.lstat()
    assert (before.st_ino, before.st_size) == (after.st_ino, after.st_size)


class OutsideHomeDriver(PackagedDriver):
    where = staticmethod(lambda home, generation: home.parent/(home.name+'-scratch-packages')/generation)


class PackageView(fixture['FixtureHistory']):
    """Exact synthetic package check: bound digest, full runtime against its inventory, and both apps."""
    refuse_packages = False

    def verify_package(self, path, digest, helper):
        if self.refuse_packages:
            raise ValueError('Synthetic package check unavailable.')
        path = Path(path)
        value = json.loads((path/PACKAGE_MANIFEST).read_text())
        if value['package'] != digest or helper != HELPER:
            raise ValueError('Independent package SHA differs')
        rows = storage.inventory_tree(storage.pinned_rows(path/'release-inventory.json', value['runtimeInventorySha256']))
        release = path/'releases'/value['releaseID']
        storage.inspect_tree(self, release, self.volume.identity_at(release), rows, retention.Budget())
        for app, listed in value['apps'].items():
            if rollback_kit.inventory(path/app) != listed:
                raise ValueError('App inventory differs')
        return value


class PackagedHistory(History):
    refuse = False

    def view(self, volume=None):
        view = PackageView(self.engine, self.key, volume or self.volume, self.reference,
                           self.home/'Applications', self.home)
        view.refuse_packages = self.refuse
        return view


class SupersededRetirement(unittest.TestCase):
    """The cap: only verified superseded installer copies leave; kept packages, records and backups stay."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='zeroos-retire-test-', dir='/private/tmp')
        self.addCleanup(self.temp.cleanup)
        context = system_data_volume()
        self.volume = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.base = Path(self.temp.name)

    def history(self, name='owner'):
        return PackagedHistory(self.base/name, self.volume)

    def advance(self, h, pairs, driver=PackagedDriver, **options):
        results = []
        for old, new in pairs:
            h.update(old, new, driver)
            add_private(h.driver.slots['runtime'], new)
            before = h.sealed_records()
            results.append(storage.after_commit(h.view(), **options))
            self.assertTrue(fixture['preserved'](before, h.sealed_records()))
        return results

    def job(self, h, generation):
        view = h.view()
        for folder in storage.anchors(view).values():
            if storage.verify_record(view, folder/'anchor.json')['release'] == generation:
                return folder
        raise AssertionError('No anchor for '+generation)

    def assert_retired(self, h, generation):
        view, job = h.view(), self.job(h, generation)
        body = storage.verify_record(view, job/'retired.json')
        self.assertEqual(body['phase'], 'retired')
        kept = kept_package(h.home, generation)
        expected = allocation(kept/'releases'/generation, kept/'zeroOS.app', kept/'ZER0.app')
        self.assertEqual((body['predictedBytes'], body['retiredBytes']), (expected, expected))
        self.assertEqual(body['resumedBytes'] + body['removedThisRun'], body['retiredBytes'])
        shell = job/'shell'
        for listed in (DATAFILE, ENGINE, '.zeroos-runtime/shipped-helper', 'node_modules/tool'):
            self.assertFalse(os.path.lexists(shell/listed), listed)
        self.assertEqual((shell/PRIVATE).read_text(), generation)  # raw launch records stay with their owner
        self.assertTrue((shell/CACHE).is_file())
        self.assertTrue((job/'inventory.json').is_file() and (job/'anchor.json').is_file())
        for role, (path, _) in storage.verify_record(view, job/'state.json')['apps'].items():
            self.assertFalse(os.path.lexists(path))
            self.assertTrue(Path(path).parent.is_dir())  # the publication's previous/ folder stays readable
        with self.assertRaises(retention.RetentionHold) as caught:
            storage.checked_lookup(view, fixture['software_hash'](generation))
        self.assertEqual(caught.exception.reason, 'release-retired')
        view.verify_package(kept_package(h.home, generation), fixture['software_hash'](generation), HELPER)

    def assert_complete(self, h, generation):
        found = storage.checked_lookup(h.view(), fixture['software_hash'](generation))
        fixture['installer'].immutable_runtime(found['runtime'], found['inventory'])
        for role in ROLES:
            fixture['verify_object'](found[role], role, generation)

    def test_superseded_copies_retire_only_after_newest_set_and_kept_package_verify(self):
        h = self.history()
        personal = h.home/'Desktop'/'zeroOS backup'/'notes.txt'
        personal.parent.mkdir(parents=True)
        personal.write_text('my own backup')
        legacy = h.home/('.zeroos-maintenance-'+'0'*32+'-data')
        legacy.mkdir()
        (legacy/'message').write_text('an older installer backup')
        results = self.advance(h, zip('ABCD', 'BCDE'))
        self.assertEqual([r['retired'] for r in results], [0, 0, 1, 1])
        packages = {g: tree_digest(kept_package(h.home, g)) for g in 'BCDE'}
        for generation in 'BC':
            self.assert_retired(h, generation)
            self.assertEqual(storage.verify_record(h.view(), self.job(h, generation)/'retired.json')['resumedBytes'], 0)
        view = h.view()
        self.assertTrue((view.releases_folder()/'A').is_dir())  # pinned history from before the register
        for generation in 'DE':
            fixture['installer'].immutable_runtime(view.releases_folder()/generation,
                                                   view.releases_folder()/(generation+'.inventory.json'))
        for role in ROLES:
            fixture['verify_object'](h.driver.retained/fixture['APP'][role], role, 'D')
        self.assertEqual(personal.read_text(), 'my own backup')
        self.assertEqual((legacy/'message').read_text(), 'an older installer backup')
        for driver in h.drivers:  # every installer data/settings snapshot stays
            for role in ('data', 'config'):
                folder = getattr(driver, role).parent/('.zeroos-maintenance-'+driver.tx+'-'+role)
                self.assertTrue((folder/'snapshot').is_dir(), folder)
        h.update('E', 'F', PackagedDriver)
        self.assertEqual(storage.after_commit(h.view())['retired'], 1)
        h.engine.assert_normal_start_allowed()
        # Kept signed packages protect passed releases; the cleaner never touches them.
        self.assertEqual(packages, {g: tree_digest(kept_package(h.home, g)) for g in 'BCDE'})

    def test_missing_changed_replaced_or_untrusted_kept_package_holds_the_generation(self):
        def missing(h):
            shutil.rmtree(kept_package(h.home, 'B'))

        def changed(h):
            (kept_package(h.home, 'B')/'releases'/'B'/ENGINE).write_bytes(b'x'*len(BULK))

        def replaced(h):
            folder = kept_package(h.home, 'B')
            folder.rename(folder.with_name('B-aside'))
            subprocess.run(['/bin/cp', '-cRp', str(folder.with_name('B-aside')), str(folder)], check=True)

        for name, damage in (('missing', missing), ('changed', changed), ('replaced', replaced)):
            with self.subTest(package=name):
                h = self.history(name)
                self.advance(h, zip('AB', 'BC'))
                damage(h)
                result = self.advance(h, [('C', 'D')])[0]
                self.assertEqual(result['retired'], 0)
                self.assertIn('retained-package-unproven', result['deferred'])
                self.assert_complete(h, 'B')
        h = self.history('outside')
        results = self.advance(h, zip('ABC', 'BCD'), driver=OutsideHomeDriver)
        self.assertIn('retained-package-location-untrusted', results[1]['deferred'])
        self.assertEqual(results[2]['retired'], 0)
        self.assert_complete(h, 'B')

    def test_unverified_newest_rollback_retires_nothing(self):
        def runtime(h):
            (h.view().releases_folder()/'C'/ENGINE).write_bytes(b'y'*len(BULK))

        def app(h):
            slot = h.driver.retained/'ZER0.app'
            slot.rename(h.home/'aside')
            shutil.copytree(h.home/'aside', slot)

        def snapshot(h):
            folder = h.driver.data.parent/('.zeroos-maintenance-'+h.driver.tx+'-data')
            (folder/'snapshot').rename(folder/'moved-aside')

        for name, damage in (('runtime', runtime), ('app', app), ('snapshot', snapshot)):
            with self.subTest(newest=name):
                h = self.history(name)
                self.advance(h, zip('AB', 'BC'))
                h.update('C', 'D', PackagedDriver)
                damage(h)
                result = storage.after_commit(h.view())
                self.assertEqual(result['retired'], 0)
                self.assertIn('latest-rollback-unverified', result['deferred'])
                self.assert_complete(h, 'B')

    def test_changed_or_unsealed_newest_checkpoint_retires_nothing(self):
        def snapshot_file(h):
            folder = h.driver.data.parent/('.zeroos-maintenance-'+h.driver.tx+'-data')/'snapshot'
            files = sorted(p for p in folder.rglob('*') if p.is_file())
            self.assertTrue(files)
            return files[0]

        def same_size(h):
            target = snapshot_file(h)
            data = target.read_bytes()
            rewrite_in_place(target, bytes(b ^ 0x20 for b in data))

        def unsealed(h):
            checkpoint = h.driver.checkpoint(h.root, h.driver.tx)
            body = checkpoint._load()
            body['slots']['config']['state'] = 'restoring'
            checkpoint.receipt.unlink()
            checkpoint.storage.write(checkpoint.receipt, body)
            self.assertEqual(checkpoint._load()['slots']['config']['state'], 'restoring')
            checkpoint.binding()  # the frontier-only check alone does not notice this slot

        for name, damage in (('same file ID and size', same_size), ('non-sealed slot', unsealed)):
            with self.subTest(newest=name):
                h = self.history(name.replace(' ', '-'))
                self.advance(h, zip('AB', 'BC'))
                h.update('C', 'D', PackagedDriver)
                damage(h)
                result = storage.after_commit(h.view())
                self.assertEqual(result['retired'], 0)
                self.assertIn('latest-rollback-unverified', result['deferred'])
                self.assert_complete(h, 'B')

    def test_resumed_removal_rechecks_every_surviving_object(self):
        def same_size_file(shell):
            rewrite_in_place(shell/ENGINE, b'Z'*len(BULK))
            return lambda: (shell/ENGINE).read_bytes() == b'Z'*len(BULK)

        def same_size_link(shell):
            link = shell/'node_modules/tool'
            target = os.readlink(link)
            changed = 'z'+target[1:]
            link.unlink()
            link.symlink_to(changed)
            self.assertEqual(link.lstat().st_size, len(target))
            return lambda: os.readlink(link) == changed

        for name, change in (('file', same_size_file), ('link', same_size_link)):
            with self.subTest(changed=name):
                h = self.history('resumed-'+name)
                self.advance(h, zip('AB', 'BC'))
                h.update('C', 'D', PackagedDriver)
                add_private(h.driver.slots['runtime'], 'D')

                def cut(at):
                    if at == 'object-removed':
                        raise Lost()
                with self.assertRaises(Lost):
                    storage.after_commit(h.view(), fault=cut)
                still_there = change(self.job(h, 'B')/'shell')
                result = storage.after_commit(h.view())
                self.assertEqual(result['retired'], 0)
                self.assertIn('retirement-content-changed', result['deferred'])
                self.assertTrue(still_there())
                body = storage.verify_record(h.view(), self.job(h, 'B')/'retired.json')
                self.assertEqual(body['phase'], 'deleting')
                with self.assertRaises(retention.RetentionHold) as caught:
                    storage.checked_lookup(h.view(), fixture['software_hash']('B'))
                self.assertEqual(caught.exception.reason, 'release-retiring')

    def test_pinned_held_failed_current_and_previous_generations_stay(self):
        h = self.history()
        self.advance(h, [('A', 'B')])
        retention.add_holds(h.view(), [fixture['software_hash']('B')])
        held_package = tree_digest(kept_package(h.home, 'B'))
        self.advance(h, [('B', 'C')])
        h.update('C', 'X', fixture['FailedLayout'], expect='rolled-back')
        results = self.advance(h, zip('CDE', 'DEF'))
        self.assertEqual([r['retired'] for r in results], [0, 0, 1])
        self.assert_retired(h, 'D')
        releases = h.view().releases_folder()
        for generation in 'ABCEF':
            self.assertTrue((releases/generation).is_dir(), generation)
        fixture['installer'].immutable_runtime(releases/'B', releases/'B.inventory.json')  # the manual hold, complete
        for role in ROLES:
            fixture['verify_object'](h.drivers[1].retained/fixture['APP'][role], role, 'B')
        self.assertEqual(tree_digest(kept_package(h.home, 'B')), held_package)

    def old_policy_housekeeping(self, view):
        # The old lossless policy has no retirement consent or package records. Its first two
        # successes only initialize the register and remember this exact historical anchor shape.
        from unittest.mock import patch
        chain, _ = retention._lineage(view.engine)
        self.assertLessEqual(len(chain), 2)
        if retention.read_register(view) is None:
            retention.initialize_register(view)
        write = storage.record
        fields = {'schema','appFiles','transaction','package','release','proof','root','inventory','trees','apps'}
        def observe(view, path, body, new=False):
            if path.name == 'anchor.json':
                body = {key:body[key] for key in fields}
            return write(view, path, body, new=new)
        with patch.object(storage, 'record', observe):
            storage.remember(view, chain, storage.anchors(view))

    def check_upgrade_from_lossless(self, old_housekeeping):
        h = self.history()
        for previous, target in [('A','B'), ('B','C')]:
            h.update(previous, target, PackagedDriver)
            add_private(h.driver.slots['runtime'], target)
            old_housekeeping(h.view())
        register = retention.read_register(h.view())
        self.assertIsNotNone(register)
        self.assertNotIn(fixture['software_hash']('C'), register['pinned'])
        old_anchors = {gen:(self.job(h,gen)/'anchor.json').read_bytes() for gen in ('B','C')}
        # Reading the existing C publication through the new registrar cannot reclassify it.
        view = h.view()
        chain, _ = retention._lineage(h.engine)
        storage.remember(view, chain, storage.anchors(view))
        self.assertEqual((self.job(h,'C')/'anchor.json').read_bytes(), old_anchors['C'])
        [initial] = self.advance(h,[('C','D')])
        # Simulate even the stronger case of a valid independently verified old kept-package record.
        c_job = self.job(h,'C')
        pc = h.driver.request.previous
        p, identity = storage.kept_package_location(h.view(),pc[0])
        added_by_cap = (c_job/storage.PACKAGE_RECORD).exists()
        if not added_by_cap:
            storage.record(h.view(), c_job/storage.PACKAGE_RECORD,
                dict(schema=1,transaction=c_job.name,package=pc[1],helper=pc[2],path=str(p),identity=identity),new=True)
        current_chain,_=retention._lineage(h.engine)
        storage.verify_kept_package(h.view(),c_job,storage.verify_record(h.view(),c_job/'anchor.json'),current_chain[1])
        [second] = self.advance(h,[('D','E')])
        self.assertFalse((c_job/storage.RETIRED_RECORD).exists(),
                         'A pre-policy C generation was retired even though the older registrar never authorized expiry.')
        self.assertFalse(added_by_cap, 'C→D retroactively marked the old C job as a cap candidate.')
        self.assertEqual((initial['retired'],second['retired']),(0,0))
        for gen in ('B','C'):
            self.assert_complete(h,gen)
            self.assertEqual((self.job(h,gen)/'anchor.json').read_bytes(), old_anchors[gen])
        [third] = self.advance(h,[('E','F')])
        self.assertEqual(third['retiredReleases'],['D'])
        self.assert_retired(h, 'D')
        self.assert_complete(h, 'B')
        self.assert_complete(h, 'C')

    def test_pre_policy_anchor_survives_subsequent_verified_new_policy_updates(self):
        self.check_upgrade_from_lossless(self.old_policy_housekeeping)

    def test_existing_history_is_pinned_and_first_retirement_waits_two_updates(self):
        h = self.history()
        for old, new in zip('ABC', 'BCD'):
            h.update(old, new, PackagedDriver)
            add_private(h.driver.slots['runtime'], new)
        results = [storage.after_commit(h.view())]  # first housekeeping: the register pins A, B and C
        results += self.advance(h, zip('DE', 'EF'))
        self.assertEqual([r['retired'] for r in results], [0, 0, 1])
        self.assert_retired(h, 'D')
        for generation in 'ABC':
            self.assertTrue((h.view().releases_folder()/generation).is_dir(), generation)

    def test_every_retirement_frontier_settles_on_retry(self):
        names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
        h = self.history()
        self.advance(h, zip(names[:2], names[1:3]))
        frontiers = ('retire-intent', 'app-moved', 'retire-moved', 'object-removed', 'retire-deleted', 'retire-complete')
        for (old, new), frontier, gone in zip(zip(names[2:], names[3:]), frontiers, names[1:]):
            with self.subTest(frontier=frontier):
                h.update(old, new, PackagedDriver)
                add_private(h.driver.slots['runtime'], new)
                before = h.sealed_records()

                def cut(at, frontier=frontier):
                    if at == frontier:
                        raise Lost()
                with self.assertRaises(Lost):
                    storage.after_commit(h.view(), fault=cut)
                with self.assertRaises(retention.RetentionHold) as caught:
                    storage.checked_lookup(h.view(), fixture['software_hash'](gone))
                self.assertEqual(caught.exception.reason,
                                 'release-retired' if frontier == 'retire-complete' else 'release-retiring')
                storage.after_commit(h.view())
                self.assertTrue(fixture['preserved'](before, h.sealed_records()))
                self.assert_retired(h, gone)  # includes exact amounts across the resumed removal
                body = storage.verify_record(h.view(), self.job(h, gone)/'retired.json')
                if frontier == 'object-removed':
                    self.assertTrue(0 < body['resumedBytes'] < body['retiredBytes'])
                if frontier == 'retire-deleted':  # everything was gone before the resumed run
                    self.assertEqual((body['resumedBytes'], body['removedThisRun']), (body['retiredBytes'], 0))
                if frontier in ('retire-intent', 'app-moved', 'retire-moved', 'retire-complete'):
                    self.assertEqual(body['resumedBytes'], 0)  # nothing had been removed before that run
                fixture['installer'].immutable_runtime(h.view().releases_folder()/old,
                                                       h.view().releases_folder()/(old+'.inventory.json'))

    def test_held_clone_stays_complete_after_its_sharing_source_retires(self):
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        h.refuse = True
        self.advance(h, [('C', 'D')])  # B is archived and becomes the sharing source, but is not retired
        h.refuse = False
        shutil.rmtree(kept_package(h.home, 'C'))
        result = self.advance(h, [('D', 'E')])[0]  # C is archived from B's files; B retires, C is held
        self.assertEqual(result['retired'], 1)
        self.assertGreater(storage.verify_record(h.view(), self.job(h, 'C')/'state.json')['sharedBytes'], 0)
        self.assert_retired(h, 'B')
        self.assert_complete(h, 'C')

    def test_affected_directories_sync_bottom_up_before_a_terminal_receipt(self):
        from unittest.mock import patch
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        h.update('C', 'D', PackagedDriver)
        add_private(h.driver.slots['runtime'], 'D')
        def stop(at):
            if at == 'retire-moved':
                raise Lost()
        with self.assertRaises(Lost):
            storage.after_commit(h.view(), fault=stop)
        job = self.job(h, 'B')
        shell = job/'shell'
        inner = shell/'runtime/bin'
        parent = inner.parent
        other = inner/'operator-file'
        other.write_bytes(b'private unlisted')
        affected = [p.stat().st_ino for p in (inner, parent, shell, job)]
        fsync = os.fsync
        seen = []
        def sync(fd):
            ino = os.fstat(fd).st_ino
            seen.append(ino)
            if ino == affected[0]:
                raise OSError('synthetic directory sync failure')
            return fsync(fd)
        with patch.object(os, 'fsync', sync):
            result = storage.after_commit(h.view())
        self.assertEqual(result['retired'], 0)
        self.assertEqual(storage.verify_record(h.view(), job/'retired.json')['phase'], 'deleting')
        self.assertFalse((shell/ENGINE).exists())
        self.assertEqual(other.read_bytes(), b'private unlisted')
        seen.clear()
        def record_sync(fd):
            seen.append(os.fstat(fd).st_ino)
            return fsync(fd)
        with patch.object(os, 'fsync', record_sync):
            result = storage.after_commit(h.view())
        self.assertEqual((result['retired'], result['retiredShellsKept']), (1, 1))
        self.assertTrue(storage.verify_record(h.view(), job/'retired.json')['shellKept'])
        position = -1
        for ino in affected:
            position = seen.index(ino, position + 1)
        self.assertEqual(other.read_bytes(), b'private unlisted')

    def test_witnessed_app_rename_syncs_both_parents_on_retry(self):
        from unittest.mock import patch
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        h.update('C', 'D', PackagedDriver)
        add_private(h.driver.slots['runtime'], 'D')
        rename = storage._rename_excl
        moved = []
        def cut_after_rename(old, new, *args, **kwargs):
            rename(old, new, *args, **kwargs)
            if new.name == storage.RETIRED_APPS['controller']:
                moved.append((old, new))
                raise Lost()
        with patch.object(storage, '_rename_excl', cut_after_rename), self.assertRaises(Lost):
            storage.after_commit(h.view())
        old, new = moved[0]
        self.assertFalse(old.exists())
        self.assertTrue(new.is_dir())
        sync = os.fsync
        synced = []
        def record_barrier(fd):
            sync(fd)
            synced.append(os.fstat(fd).st_ino)
        def no_next_rename(old, new, *args, **kwargs):
            if kwargs.get('moved'):
                return rename(old, new, *args, **kwargs)
            self.fail('The first app rename must acquire both durability barriers before moving the second app.')
        def cut(at):
            if at == 'app-moved':
                raise Lost()
        with patch.object(os, 'fsync', record_barrier), patch.object(storage, '_rename_excl', no_next_rename):
            with self.assertRaises(Lost):
                storage.after_commit(h.view(), fault=cut)
        self.assertEqual(synced[-2:], [old.parent.stat().st_ino, new.parent.stat().st_ino])
        self.assertEqual(storage.after_commit(h.view())['retired'], 1)
        self.assert_retired(h, 'B')

    def test_already_missing_quarantine_requires_parent_barrier_on_retry(self):
        from unittest.mock import patch
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        h.update('C', 'D', PackagedDriver)
        add_private(h.driver.slots['runtime'], 'D')
        def cut(at):
            if at == 'retire-deleted':
                raise Lost()
        with self.assertRaises(Lost):
            storage.after_commit(h.view(), fault=cut)
        job = self.job(h, 'B')
        missing = job/storage.RETIRED_APPS['controller']
        self.assertFalse(missing.exists())
        real_discard, real_sync = storage.discard, os.fsync
        def require_missing_barrier(view, root, *args):
            if root != missing:
                return real_discard(view, root, *args)
            def reject_parent(fd):
                if os.path.samestat(os.fstat(fd), job.stat()):
                    raise OSError('synthetic already-unlinked parent barrier failure')
                return real_sync(fd)
            with patch.object(os, 'fsync', reject_parent):
                return real_discard(view, root, *args)
        with patch.object(storage, 'discard', require_missing_barrier):
            result = storage.after_commit(h.view())
        self.assertEqual(result['retired'], 0)
        self.assertEqual(storage.verify_record(h.view(), job/'retired.json')['phase'], 'deleting')
        self.assertEqual(storage.after_commit(h.view())['retired'], 1)
        self.assert_retired(h, 'B')

    def test_verify_newest_checkpoint_budget_stops_between_reads_of_one_large_file(self):
        from unittest.mock import patch
        import installer_checkpoint_walk as walker
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        (h.driver.data/'large-test-file').write_bytes(b'X'*(4*walker._SHA_CHUNK))
        h.update('C', 'D', PackagedDriver)
        checkpoint = h.driver.checkpoint(h.root, h.driver.tx)
        target = (checkpoint._operation('data')/'snapshot'/'large-test-file').stat()
        read, amounts = os.read, []
        def observed(fd, count):
            block = read(fd, count)
            if os.path.samestat(target, os.fstat(fd)):
                amounts.append(len(block))
            return block
        budget = SimpleNamespace(left=lambda: not amounts)
        with patch.object(os, 'read', observed), self.assertRaises(retention.RetentionHold):
            storage.verify_newest_checkpoint(h.view(), h.driver.tx, budget)
        self.assertEqual(amounts, [walker._SHA_CHUNK])
        storage.verify_newest_checkpoint(h.view(), h.driver.tx, retention.Budget())

    def test_kept_package_location_rules_and_production_check(self):
        from unittest.mock import patch
        import installer_apply
        h = self.history()
        self.advance(h, [('A', 'B')])
        view, home = h.view(), h.home
        good = kept_package(home, 'B')
        self.assertEqual(storage.kept_package_location(view, str(good))[0], good)
        link = home/'link-to-packages'
        link.symlink_to(good.parent)
        trash = home/'.Trash'/'B'
        caches = home/'Library'/'Caches'/'B'
        support = home/fixture['installer'].SUPPORT/'B'
        apps = home/'Applications'/'B'
        outside = self.base/'elsewhere'/'B'
        for folder in (trash, caches, support, apps, outside):
            folder.mkdir(parents=True)
        for refused in ('relative/B', link/'B', trash, caches, support, apps, outside, home/'absent', None):
            with self.subTest(location=str(refused)):
                with self.assertRaises(retention.RetentionHold) as caught:
                    storage.kept_package_location(view, refused if refused is None else str(refused))
                self.assertEqual(caught.exception.reason, 'retained-package-location-untrusted')
        production = retention.EnrolledHistory(h.engine, h.key, self.volume, h.reference, home/'Applications', home)
        with patch.object(installer_apply, '_open_package', return_value={'checked': True}) as opened:
            self.assertEqual(production.verify_package(str(good), 'a'*64, HELPER), {'checked': True})
        opened.assert_called_once_with((good, 'a'*64, HELPER))

    def test_backlog_retires_at_most_two_generations_per_update(self):
        h = self.history()
        self.advance(h, zip('AB', 'BC'))
        h.refuse = True
        self.advance(h, zip('CDE', 'DEF'))
        h.refuse = False
        results = self.advance(h, zip('FGH', 'GHI'))
        self.assertEqual([r['retired'] for r in results], [2, 2, 2])
        for generation in 'BCDEFG':
            self.assert_retired(h, generation)


def many_generations(fixture_w, count):
    queue=[]
    settled=[]
    for n in range(1,count+1):
        queue.append(fixture_w.prepare(n))
        if len(queue)>2:
            old=queue.pop(0)
            fixture_w.archive(old)
            settled.append(old)
        paths=installation_lock_paths(fixture_w.support,fixture_w.base/'config',fixture_w.base/'data',reserve_candidate=True)
        assert len(paths)<=5
    return settled,queue


def storage_proof():
    with tempfile.TemporaryDirectory(prefix='zeroos-external-test-',dir='/private/tmp') as d:
        selected,guard=(Images(Path(d)) for _ in range(2))
        primary,reserved=selected.create(),guard.create()
        with selected.attach(primary) as home,_opened_volume(selected.mount) as volume:
            measured=ArchiveFixture(home/'size',volume)
            data=os.urandom(4*1024*1024)
            a=measured.prepare(1,data=data)
            measured.archive(a)
            b=measured.prepare(2,data=data)
            before=retention._free(measured.retention)
            measured.archive(b)
            independent=retention._free(measured.retention)-before
            measured.verify(b,data)
            c=measured.prepare(3,clone=a[1]/'shell',data=data)
            before=retention._free(measured.retention)
            measured.archive(c)
            shared=retention._free(measured.retention)-before
            measured.verify(c,data)
            assert independent>4*1024**2 and abs(shared)<2*1024**2,(independent,shared)
            hundred=ArchiveFixture(home/'hundred',volume)
            settled,live=many_generations(hundred,102)
            h=History(home/'integrated',volume)
            for old,new in zip('ABCD','BCDE'):
                h.update(old,new,ProgramsDriver)
                add_private(h.driver.slots['runtime'],new)
                storage.after_commit(h.view())
            before=h.sealed_records()
            device=h.root.stat().st_dev
        with guard.attach(reserved),selected.attach(primary) as home,_opened_volume(selected.mount) as volume:
            hundred=ArchiveFixture(home/'hundred',volume)
            for i in (0,49,99):hundred.verify(settled[i])
            for root,job,anchor,_ in live:
                fixture['installer'].immutable_runtime(root,hundred.releases/(anchor['release']+'.inventory.json'))
            assert h.root.stat().st_dev!=device
            h.home,h.volume=home/'integrated',volume
            h.update('E','F',ProgramsDriver)
            storage.after_commit(h.view())
            h.update('F','X',fixture['FailedLayout'],expect='rolled-back')
            h.update('F','G',ProgramsDriver)
            storage.after_commit(h.view())
            h.engine.assert_normal_start_allowed()
            assert fixture['preserved'](before,h.sealed_records())
            paths=storage.checked_lookup(h.view(),fixture['software_hash']('B'))
            fixture['installer'].immutable_runtime(paths['runtime'],paths['inventory'])
            assert (paths['runtime']/PRIVATE).read_text()=='B'
            print('PASS: complete oldest, middle and newest software survived 100 archive operations and an APFS remount.')
            print('PASS: subsequent enrolled update, transaction rollback, next update, and manual lookup retained every record.')
            print('APFS volume free-byte change: independent=%d alreadyShared=%d'%(independent,shared))


def shipping(package):
    with tempfile.TemporaryDirectory(prefix='zeroos-archive-package-',dir='/private/tmp') as d, system_data_volume() as volume:
        f=ArchiveFixture(Path(d),volume)
        a,b=(f.prepare(n,package=package) for n in (1,2))
        start=time.monotonic()
        f.archive(a)
        result=f.archive(b)
        fixture['installer'].immutable_runtime(b[1]/'shell',b[1]/'inventory.json',parallel_files=True)
        for item in (a,b):
            for name,ino in item[3].items():
                assert (item[1]/'shell'/name).stat().st_ino==ino
        print(json.dumps({'sharedLogicalBytes':result['sharedBytes'],'skippedFiles':result['keptFiles'],
                          'seconds':round(time.monotonic()-start,1),'bothComplete':True}))


if __name__=='__main__':
    if sys.argv[1:]==['--qualify-materialized-archive']:
        storage_proof()
    elif len(sys.argv)==3 and sys.argv[1]=='--shipping-fixture':
        shipping(Path(sys.argv[2]).resolve(strict=True))
    else:
        unittest.main()
