"""Exercise the real enrolled issuer handoff in a private installation with synthetic software and services."""
import dataclasses
import errno
import fcntl
import hashlib
import os
from pathlib import Path
import runpy
import tempfile
import uuid
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

import installer_enrollment as enrollment
import installer_maintenance_engine as maintenance
import installer_production_issuer as issuer
import installer_release_payloads as software
import installer_retention as retention
import native_installation as native
import release_preflight
import restore_promotion
from installer_cutover import SignedUpdateRequest
from installer_enrolled_cutover import layout
from installer_volume_identity import _opened_volume, system_data_volume
from qualification import configuration_directory

samples = runpy.run_path(str(Path(__file__).with_name('installer-used-release-payloads.test.py')))
fixture = samples['fixture']
package = samples['kept_package']
package_hash = fixture['software_hash']
installed_driver = issuer.InstalledDriver
class Interruption(BaseException):
    pass


class Driver(samples['PackagedDriver'], installed_driver):
    """Real installed slots, publication and custody. The fake service edits only synthetic source files."""
    require_custody = installed_driver.require_custody
    use_enrolled_records = installed_driver.use_enrolled_records

    def __init__(self, request, home, applications, incoming, prior, selected, authority, key):
        installed_driver.__init__(self, request, home, applications, incoming, prior, selected, authority, key)
        self.new_generation, self.old_generation = incoming['releaseID'], prior['releaseID']
        self.steps = []
        self.fault = None
        self.running = self.allowed = False
        self.old_running = True
        self.stamp = self.stamp_path = None
        self.witness_value = {'trust':'a'*64, 'vpn':'b'*64}
        authority.driver = self

    def selected_package(self):
        return installed_driver.selected_package(self)

    def facts(self, **options):
        return dict(zip(('identity','pairings','schema','routes','trust','vpn'), [c*64 for c in '1234ab']))

    def migrate(self, plan):
        super().migrate(plan)
        if self.new_generation == 'X':
            raise Interruption()


def signed_fixture_manifest(name):
    return {'releaseID':name, 'releaseProfile':{'buildVersion':str(69200 + ord(name) - ord('A'))}}


def setup(home, volume, key):
    root = fixture['setup'](home)
    (root.parent/'installer-history').mkdir(mode=0o700, exist_ok=True)
    (root/'checkpoints').mkdir(mode=0o700, exist_ok=True)
    (root/'maintenance-history').mkdir(mode=0o700, exist_ok=True)
    (root.parent/'releases'/'A'/'.zeroos-runtime').mkdir(mode=0o700, exist_ok=True)
    layout(root, create=True)
    folders = {'maintenance':root, 'data':home/'data','config':configuration_directory(home),
               'applications':home/'Applications', 'releases':root.parent/'releases'}
    body = {'format':2,'installed':package_hash('A'),
            'archive':enrollment._archive_digest({}, {'apps':{},'checkpoints':{}}),
            'folders':{k:volume.identity_at(p) for k,p in folders.items()}}
    signed = {'enrollment':body, 'approval':hashlib.sha256(b'disposable enrollment').hexdigest()}
    maintenance.place_record(enrollment.seal_path(root), {'body':signed,'mac':enrollment._tag(key,signed)})


class Train:
    def __init__(self, home, volume):
        self.key = os.urandom(32)
        self.home, self.volume = home, volume
        self.root = home/native.SUPPORT/'installer-cutover'
        self.drivers = {}
        self.request = None
        self.driver = None
        setup(home, volume, self.key)

    def receipt_key(self, **options):
        return self.key

    def confirm(self, plan):
        assert isinstance(plan, enrollment.EnrollmentApproval)
        return maintenance.digest(maintenance.canonical(plan.__dict__))

    def step(self, before, after, *, recover=False, no_effect=False, hold_old_package=False):
        def selected(_):
            return {'root':str(self.home/'data'), 'configurationDirectory':str(configuration_directory(self.home))}
        def installed(home, apps, *, trusted):
            # A checked fresh update; recovery validates its own partly published set.
            for role,app in fixture['APP'].items():
                fixture['verify_object'](apps/app,role,trusted['releaseID'])
            return {'releaseID':trusted['releaseID']}, None, None
        def stage(*args, **kwargs):
            self.driver.stage_candidate()
            self.driver.retained.rmdir()  # Empty synthetic staging shim; the issuer creates this slot itself.
        def check_package(view, path, digest, helper):
            if hold_old_package and digest==package_hash('B'):
                raise ValueError('Synthetic old release package cannot be verified.')
            return samples['PackageView'].verify_package(view, path, digest, helper)
        original = software.post_success
        calls = []
        def observe(engine, key, volume, reference, apps, home, result):
            # Check an independently opened file description cannot acquire the installation lock.
            probe = os.open(self.root.parent/'installation.lock', os.O_RDONLY|os.O_NOFOLLOW)
            try:
                try:
                    fcntl.flock(probe, fcntl.LOCK_EX|fcntl.LOCK_NB)
                except OSError as exc:
                    assert exc.errno in (errno.EACCES, errno.EAGAIN)
                else:
                    raise AssertionError('The registered installed issuer released custody before dispatch.')
            finally:
                os.close(probe)
            assert engine.driver is self.driver and len(self.driver.held)>=4 and home==self.home
            calls.append(result['state'])
            if no_effect:
                raise OSError('Negative control: housekeeping failed after the update committed.')
            return original(engine,key,volume,reference,apps,home,result)
        offer, prior = signed_fixture_manifest(after), signed_fixture_manifest(before)
        if recover:
            self.request = dataclasses.replace(self.request, action='recover')
        else:
            self.request = SignedUpdateRequest('update',str(uuid.uuid4())+'.json',
                (package(self.home,after),package_hash(after),samples['HELPER']),
                (package(self.home,before),package_hash(before),samples['HELPER']))
        with ExitStack() as stack:
            stack.enter_context(patch.object(retention.EnrolledHistory, "refuse_packages", False, create=True))
            for obj, name, value in (
                    (issuer,'InstalledDriver',Driver), (issuer,'allows_scoped_update',lambda *a,**kw:True),
                    (issuer,'_ordinary_selected',selected), (release_preflight,'installed_release',installed),
                    (restore_promotion,'require_clean_off',lambda _:None), (native,'stage_installation',stage),
                    (retention.EnrolledHistory,'verify',samples['PackageView'].verify),
                    (retention.EnrolledHistory,'verify_package',check_package),
                    (software,'post_success',observe)):
                stack.enter_context(patch.object(obj,name,value))
            result = issuer._bootstrap_locked(self.request,self.home,self.home/'Applications',offer,prior,
                                             self,None,self.volume)
        if recover:
            assert result['state']=='rolled-back' and not calls, result
        else:
            assert result['state']=='committed' and result['stamped'] and calls==['committed'], (result,calls)
            self.drivers[after] = self.driver
            samples['add_private'](self.driver.slots['runtime'],after)

    def frozen(self):
        dirs=[self.root/'v2',self.root/'maintenance-history',self.root.parent/'installer-history']
        return {p:p.read_bytes() for base in dirs for p in base.rglob('*') if p.is_file()}

    def old_pair(self):
        # C displaced version B; both the app and data checkpoints of that version belong to that update.
        old = self.drivers['C']
        oldjob = self.root/'retention'/'used-releases'/self.drivers['B'].tx
        assert (oldjob/'retired.json').is_file(), 'old program retirement never finished'
        for role, app in fixture['APP'].items():
            assert not os.path.lexists(old.retained/app)
            assert not os.path.lexists(oldjob/software.RETIRED_APPS[role])
        shell = oldjob/'shell'
        assert not os.path.lexists(shell/samples['ENGINE']) and not os.path.lexists(shell/samples['DATAFILE'])
        assert (shell/samples['PRIVATE']).read_text()=='B' and (shell/samples['CACHE']).read_text()=='B'
        self.snapshot('C', False)

    def snapshot(self, generation, present):
        import installer_checkpoint_expiry as expiry
        d = self.drivers[generation]
        # Derive independent physical expectations from the disposable selection and captured transaction.
        # A driver from before remount still carries the old volume descriptor; never reopen through it.
        receipt = self.root/'v2'/'checkpoints'/d.tx/'receipt.json'
        assert receipt.is_file()
        for role, live, file in [('data',d.data,'message'),('config',d.config,'prefs')]:
            op = live.parent/('.zeroos-maintenance-'+d.tx+'-'+role)
            assert (op/'manifest').is_dir()
            assert not os.path.lexists(op/expiry.PARKED)
            if present:
                previous = d.old_generation
                expected = ('synthetic work' if role=='data' else 'synthetic preferences') if previous=='A' else (
                    'saved with '+previous if role=='data' else 'selected '+previous)
                assert (op/'snapshot'/file).read_text()==expected
            else:
                assert not os.path.lexists(op/'snapshot'), 'old private checkpoint still exists'

    def latest(self, target):
        d = self.drivers[target]
        self.snapshot(target, True)
        self.snapshot('B', True)  # pre-policy A is pinned by the issuer's first retained history
        for role,app in fixture['APP'].items():
            fixture['verify_object'](d.retained/app,role,d.old_generation)
            fixture['verify_object'](self.home/'Applications'/app,role,target)
        assert package(self.home,'B').is_dir()
        assert (d.data/'message').read_text()=='saved with '+target
        assert (d.config/'prefs').read_text()=='selected '+target


def start(home, volume):
    h = Train(home/'case', volume)
    h.step('A','B'); h.step('B','C')
    before = h.frozen()
    h.step('C','D')
    h.old_pair()
    h.latest('D')
    assert all(p.read_bytes()==v for p,v in before.items())
    negative = Train(home/'no-op-control',volume)
    negative.step('A','B'); negative.step('B','C'); negative.step('C','D',no_effect=True)
    try:
        negative.old_pair()
    except AssertionError:
        pass
    else:
        raise AssertionError('Cleanup effect assertion incorrectly passed when post-success was skipped.')
    negative.snapshot('C', True)
    for app in fixture['APP'].values():
        assert (negative.drivers['C'].retained/app).is_dir()
    held=Train(home/'held-software',volume)
    held.step('A','B'); held.step('B','C'); held.step('C','D',hold_old_package=True)
    held.snapshot('C',True)
    for app in fixture['APP'].values():
        assert (held.drivers['C'].retained/app).is_dir()
    return h


def finish(h,volume):
    h.volume = volume
    before = h.frozen()
    h.step('D','E')
    h.old_pair(); h.latest('E')
    try:
        h.step('E','X')
    except Interruption:
        pass
    else:
        raise AssertionError('The fixture did not interrupt the later publication.')
    h.step('E','X',recover=True)
    for role, app in fixture['APP'].items():
        fixture['verify_object'](h.home/'Applications'/app,role,'E')
    assert (h.home/'data'/'message').read_text()=='saved with E'
    assert (configuration_directory(h.home)/'prefs').read_text()=='selected E'
    h.step('E','F')
    h.old_pair(); h.latest('F')
    assert all(p.read_bytes()==value for p,value in before.items())
    return h


@contextmanager
def startup_volume_scratch(mount, volume):
    # The mounted image stands in for the entire startup Data volume, including /private/tmp.
    # Only the two retention inventory spools need this projection. Keep their actual descriptor,
    # allocation, cleanup and volume-identity checks, and leave all other temp allocations alone.
    scratch = mount/'private-tmp-for-retention'
    scratch.mkdir(mode=0o700, exist_ok=True)
    assert volume.identity_at(scratch) is not None
    allocate = tempfile.TemporaryDirectory
    expected = {'zeroos-retirement-inventory-', 'zeroos-checkpoint-inventory-'}
    observed = set()
    def on_volume(*args, **kwargs):
        prefix = kwargs.get('prefix')
        if prefix in expected and Path(kwargs.get('dir', '')) == Path('/private/tmp'):
            kwargs['dir'] = scratch
            observed.add(prefix)
        return allocate(*args, **kwargs)
    with patch.object(tempfile, 'TemporaryDirectory', on_volume):
        yield
    assert observed == expected and not any(scratch.iterdir())


def main(native_volume):
    with tempfile.TemporaryDirectory(prefix='zeroos-external-test-',dir='/private/tmp') as directory:
        base = Path(directory)
        if not native_volume:
            with system_data_volume() as volume:
                finish(start(base,volume),volume)
            return
        selected, guard = (samples['Images'](base) for _ in range(2))
        primary, reserved = selected.create(), guard.create()
        with selected.attach(primary) as home, _opened_volume(selected.mount) as volume:
            with startup_volume_scratch(selected.mount,volume):
                h = start(home,volume)
            device = h.root.stat().st_dev
            root_identity=volume.identity_at(h.root)
            pre_detach = h.frozen()
        with guard.attach(reserved), selected.attach(primary), _opened_volume(selected.mount) as volume:
            assert h.root.stat().st_dev!=device and volume.identity_at(h.root)==root_identity
            assert h.frozen()==pre_detach
            with startup_volume_scratch(selected.mount,volume):
                finish(h,volume)
        for text in MARKERS:
            print('PASS: '+text)


MARKERS = (
    'the enrolled issuer retired both older app copies and listed runtime bytes under its real held locks.',
    'both matching older snapshot roles and quarantines disappeared after the enrolled issuer handoff.',
    'the newest rollback, historical protected snapshots, private runtime files and prior signed records survived.',
    'on the same history after a changed APFS device number the next update committed, an interruption rolled back, and the following update committed.',
    'an injected housekeeping failure left the update committed and made the independent cleanup check fail.',
    'an unverifiable older software package kept both matching old private snapshots intact.')


if __name__=='__main__':
    import sys
    if sys.argv[1:] not in (['--qualify-combined-retention'],['--same-volume-engineering']):
        raise SystemExit('Select the disposable APFS or same-volume engineering fixture.')
    main(sys.argv[1]=='--qualify-combined-retention')
