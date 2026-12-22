"""Build and verify matched native apps in a private installer qualification layout."""
from dataclasses import asdict, dataclass
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import shutil
import stat
import subprocess
import uuid

from desktop_release import write_release_inventory
from frontend_resources import verify_frontend, write_manifest
from installer_apply import _moves
from installer_cutover import InstalledPublication
from installer_fixture_scope import TREE, maintenance_custody_scope_swift, maintenance_custody_test_root
from installer_launcher_handoff import immutable_input, private_dir, release_node
from installer_maintenance_engine import place_record, read_object
import installer_transaction as transaction
import native_installation as installation
from rollback_kit import inventory, inventory_digest
from validation_network import deny_build_arguments


_APPS = {'controller': ('zeroOS', 'local.zeroos.controller.installer-qualification'),
         'viewer': ('ZER0', 'local.zeroos.zer0.installer-qualification')}
_SHA = re.compile(r'[0-9a-f]{64}\Z')
_CDHASH = re.compile(r'[0-9a-f]{40}\Z')
_NODE = Path('runtime/node/bin/node')
_LOADER = Path('node_modules/tsx/dist/loader.mjs')
_SUPPORT = Path(installation.SUPPORT)


def _run(*arguments, timeout=30):
    result = subprocess.run(arguments, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
    if result.returncode:
        raise ValueError(f'The disposable native operation failed ({Path(arguments[0]).name}, {result.returncode}).')
    return result


def _hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _directory(path):
    if not path.exists():
        path.mkdir(mode=0o700)
    private_dir(path)
    return path


def _clone(source, destination):
    result = subprocess.run(['/bin/cp', '-c', str(source), str(destination)], capture_output=True, timeout=30)
    if result.returncode:
        if os.path.lexists(destination):
            raise ValueError('The partially copied test input was retained.')
        with source.open('rb') as incoming, destination.open('xb') as output:
            shutil.copyfileobj(incoming, output)


def _sign(app):
    _run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', str(app))
    return _signature(app)


def _signature(app):
    installation.directory(app)
    _run('/usr/bin/codesign', '--verify', '--strict', str(app))
    result = _run('/usr/bin/codesign', '--display', '--verbose=4', '--arch', 'arm64', str(app))
    matches = re.findall(rb'^CDHash=([a-f0-9]{40})$', result.stderr, re.M)
    if len(matches) != 1:
        raise ValueError('The test bundle lacks one exact code directory.')
    return matches[0].decode('ascii')


def build_native_template(workspace, repository, *, owner_cases=None, frontend_probe=False):
    """Compile the same native main entry points, without launching either app."""
    workspace, repository = Path(workspace), Path(repository)
    if (workspace.parent != TREE or not re.fullmatch(r'zeroos-launcher-build-[A-Za-z0-9_-]{6,60}', workspace.name)
            or repository.resolve(strict=True) != repository):
        raise ValueError('Use a fresh private launcher build folder and canonical source.')
    private_dir(workspace)
    source = runpy.run_path(str(repository/'native/zeroos/build-paired.py'))
    viewer = runpy.run_path(str(repository/'native/zer0/build-release.py'))
    template = workspace/'native-packaged-template'
    template.mkdir(mode=0o700)
    rules = template/'MaintenanceCustodyScopeRules.swift'
    rules.write_text(maintenance_custody_scope_swift(owner_cases=owner_cases), encoding='utf8')
    sources = list(dict.fromkeys([*source['CONTROLLER_SOURCES'], 'native/zer0/FrontendServer.swift',
                                  'native/zeroos/ComponentFixtureScope.swift']))
    cache = template/'swift-cache'
    flags = ['-swift-version', '5', '-O', '-target', 'arm64-apple-macos13.0', '-module-cache-path', str(cache),
             '-Xcc', f'-fmodules-cache-path={cache}', '-file-prefix-map', f'{repository}=.',
             '-debug-prefix-map', f'{repository}=.']
    _run(*deny_build_arguments(['/usr/bin/xcrun', 'swiftc', *flags, '-D', 'ZEROOS_INSTALLED_CUTOVER_QUALIFICATION',
         '-module-name', 'ZeroOSController', '-framework', 'AppKit', '-framework', 'QuartzCore',
         '-framework', 'LocalAuthentication', *[str(repository/name) for name in sources], str(rules),
         '-o', str(template/'zeroOS')]), timeout=180)
    _run(*deny_build_arguments(['/usr/bin/xcrun', 'swiftc', *flags, '-module-name', 'ZER0', '-framework', 'AppKit',
         '-framework', 'WebKit', '-framework', 'Speech', '-framework', 'AVFoundation', '-framework', 'UserNotifications',
         *[str(repository/'native/zer0'/name) for name in viewer['APP_SOURCES']],
         '-o', str(template/'ZER0')]), timeout=180)
    if frontend_probe:
        # The offline Node input may predate the frontend's --check-startup contract.
        _run(*deny_build_arguments(['/usr/bin/xcrun', 'swiftc', *flags,
             str(repository/'native/zer0/FrontendServer.swift'), str(repository/'native/zer0/FrontendServiceMain.swift'),
             '-o', str(template/'zeroos-frontend')]), timeout=90)
    (template/'viewer.plist').write_bytes(plistlib.dumps(viewer['bundle_info']('1')))
    return template


@dataclass(frozen=True)
class ReleasePins:
    id: str
    inventory_sha256: str
    frontend_digest: str
    controller_cdhash: str
    controller_inventory: str
    controller_sha256: str
    viewer_cdhash: str
    viewer_inventory: str
    node_manifest_sha256: str


@dataclass(frozen=True)
class PackagedRelease(ReleasePins):
    runtime: Path

    @property
    def api(self):
        return self.runtime/'api'

    @property
    def node(self):
        return self.runtime/_NODE


def stage_fixture_issuer(binary, entry):
    """Copy a sealed issuer or wrap the fixture-only runner in a disposable app."""
    from installer_issuer_runtime import ISSUER_EXECUTABLE, ISSUER_INFO, issuer_bundle
    app = entry.parents[2]
    if binary.parts[-3:]==ISSUER_EXECUTABLE.parts:
        shutil.copytree(issuer_bundle(binary),app,symlinks=True)
    else:
        entry.parent.mkdir(mode=0o700,parents=True)
        shutil.copy2(binary,entry)
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps(ISSUER_INFO))
        _sign(app)
    return entry



def _binding(release, issuer):
    return {'schema': 1, 'releaseID': release.id, 'inventorySHA256': release.inventory_sha256,
            'frontendDigest': release.frontend_digest, 'issuerCDHash': issuer, 'qualification': True}


def _app(destination, role, release, issuer, template, build):
    executable, identifier = _APPS[role]
    contents = destination/'Contents'
    mac = contents/'MacOS'
    resources = contents/'Resources'
    mac.mkdir(parents=True, mode=0o700)
    resources.mkdir(mode=0o700)
    details = plistlib.loads((template/'viewer.plist').read_bytes()) if role == 'viewer' else {}
    details.update(CFBundleIdentifier=identifier, CFBundleName=executable, CFBundleDisplayName=executable,
                   CFBundleExecutable=executable, CFBundlePackageType='APPL', CFBundleVersion=str(build),
                   CFBundleShortVersionString='0.1.0', LSMinimumSystemVersion='13.0',
                   NSPrincipalClass='NSApplication', NSHighResolutionCapable=True)
    (contents/'Info.plist').write_bytes(plistlib.dumps(details))
    shutil.copy2(template/executable, mac/executable)
    if role == 'controller':
        (resources/'zeroos-cutover.json').write_text(json.dumps(_binding(release, issuer)), encoding='utf8')
    else:
        # This signed viewer is an app publication/rollback object. It is not
        # launched and carries no pairing or Keychain helper in qualification.
        (resources/'zer0-release.json').write_text(json.dumps({'schema': 2, 'releaseID': release.id,
                                                              'frontendDigest': release.frontend_digest}), encoding='utf8')
    pin = _sign(destination)
    return pin, inventory_digest(inventory(destination))


def _stage(slots, identifier, issuer, template, node, source, build):
    runtime = _directory(slots['runtime'])
    api = runtime/'api'
    private_dir(source)
    if any(os.path.lexists(source/name) for name in ('backend-release.json', 'identity-build.json',
                                                    'personal-access.json', 'personal-preview.json',
                                                    'qualification-build.json')):
        raise ValueError('The fixture API projection contains owner state markers.')
    shutil.copytree(source, api, symlinks=True, ignore=shutil.ignore_patterns('node_modules'))
    api.chmod(0o700)
    frontend = _directory(runtime/'frontend')
    for name in ('index.html', 'zer0.html'):
        (frontend/name).write_text(f'<html data-build="{build}">Verified {name}</html>', encoding='utf8')
    frontend_digest = write_manifest(frontend)['digest']
    _directory(runtime/'.zeroos-runtime')
    for folder in (runtime/'runtime', runtime/'runtime/node', runtime/'runtime/node/bin'):
        _directory(folder)
    _clone(node, runtime/_NODE)
    (runtime/_NODE).chmod(0o500)
    node_manifest = runtime/'runtime-manifest.json'
    shutil.copyfile(node.parents[3]/'runtime-manifest.json', node_manifest)
    node_manifest.chmod(0o600)
    node_manifest_sha = _hash(node_manifest)
    release_node(runtime, node_manifest_sha)
    lock = runtime/'.zeroos-runtime/launcher.lock'
    descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    os.close(descriptor)
    write_release_inventory(runtime, slots['inventory'])
    slots['inventory'].chmod(0o600)
    release = ReleasePins(identifier, _hash(slots['inventory']), frontend_digest, '', '', '', '', '', node_manifest_sha)
    controller = _app(slots['controller'], 'controller', release, issuer, template, build)
    controller_sha256 = _hash(slots['controller']/'Contents/MacOS/zeroOS')
    viewer = _app(slots['viewer'], 'viewer', release, issuer, template, build)
    return ReleasePins(identifier, release.inventory_sha256, frontend_digest, *controller, controller_sha256,
                       *viewer, node_manifest_sha)


def _verify_payload(release, runtime, proof):
    private_dir(runtime)
    raw = immutable_input(proof, limit=16*1024*1024)
    if hashlib.sha256(raw).hexdigest() != release.inventory_sha256:
        raise ValueError('The packaged runtime inventory changed.')
    manifest = json.loads(raw)
    rows = inventory(runtime)
    if manifest != {'schema': 1, 'files': rows, 'digest': inventory_digest(rows)}:
        raise ValueError('The packaged runtime bytes or modes changed.')
    verify_frontend(runtime/'frontend/manifest.json', release.frontend_digest)


def _verify_bundle(release, path, role, issuer):
    expected = getattr(release, f'{role}_cdhash')
    expected_inventory = getattr(release, f'{role}_inventory')
    if _signature(path) != expected or inventory_digest(inventory(path)) != expected_inventory:
        raise ValueError('The packaged native app differs from its signed test copy.')
    executable, identifier = _APPS[role]
    details = plistlib.loads((path/'Contents/Info.plist').read_bytes())
    if (details.get('CFBundleIdentifier'), details.get('CFBundleExecutable')) != (identifier, executable):
        raise ValueError('The packaged native app identity changed.')
    if role == 'controller':
        if _hash(path/'Contents/MacOS/zeroOS') != release.controller_sha256:
            raise ValueError('The packaged controller executable differs from its pinned test copy.')
        resources = path/'Contents/Resources/zeroos-cutover.json'
        expected_binding = _binding(release, issuer)
    else:
        resources = path/'Contents/Resources/zer0-release.json'
        expected_binding = {'schema': 2, 'releaseID': release.id, 'frontendDigest': release.frontend_digest}
    if json.loads(immutable_input(resources, limit=4096)) != expected_binding:
        raise ValueError('The packaged native app release binding changed.')


class PackagedTestLayout:
    def __init__(self, root, previous, candidate, issuer_cdhash, dependency):
        self.root = maintenance_custody_test_root(root)
        self.home = self.root/'home'
        self.applications = self.home/'Applications'
        self.support = self.home/_SUPPORT
        self.releases = self.support/'releases'
        self.dependency_loader = self.support/_LOADER
        self.issuer_cdhash = issuer_cdhash
        self.current = installation.targets(self.applications, self.home, candidate.id)
        self.old = installation.targets(self.applications, self.home, previous.id)
        self.previous = PackagedRelease(**asdict(previous), runtime=self.old['runtime'])
        self.candidate = PackagedRelease(**asdict(candidate), runtime=self.current['runtime'])
        self.token = str(uuid.UUID(candidate.id[:32]))
        self.receipt = self.support/'installer-history'/(self.token + '.json')
        self.staged = installation.staging_slots(self.support, self.applications, candidate.id, self.token)
        self.stage = self.staged['controller'].parent
        self.installed_controller = self.current['controller']
        self.installed_viewer = self.current['viewer']
        self.moves = _moves(self.current, self.staged, self.old, publish_zvid=False, retain_zvid=False)
        self.anchors = ['disposable-packaged-layout-v1', self.issuer_cdhash, asdict(previous), asdict(candidate), dependency]
        self.publication = InstalledPublication(
            self.receipt, tuple(self.moves), self.anchors, self.verify_candidate, self.verify_retained)

    @property
    def lock_paths(self):
        paths = {'installation': self.support/'installation.lock',
                 'identity': self.root/'config/identity-maintenance.lock',
                 'promotion': self.root/'.zeroos-promotion.lock'}
        for release in sorted((self.previous, self.candidate), key=lambda release: release.id):
            paths['release:'+release.id] = release.runtime/'.zeroos-runtime/launcher.lock'
        return paths

    @property
    def staged_lock_paths(self):
        return {**self.lock_paths, 'release:'+self.candidate.id: self.staged['runtime']/'.zeroos-runtime/launcher.lock'}

    def verify_previous(self):
        self._verify(self.previous, self.old)

    def verify_candidate(self):
        self._verify(self.candidate, self.current)

    def _verify(self, release, slots):
        _verify_payload(release, slots['runtime'], slots['inventory'])
        for role in _APPS:
            _verify_bundle(release, slots[role], role, self.issuer_cdhash)

    def verify_retained(self):
        saved = transaction.owned_originals(self.receipt, self.moves, anchors=self.anchors)
        self._verify(self.previous, {**self.old, **{role: saved['retain-'+role] for role in _APPS}})

    def publish(self):
        self.verify_previous()
        self._verify(self.candidate, self.staged)
        if not os.path.lexists(self.receipt):
            transaction.begin(self.receipt, self.moves, anchors=self.anchors)
        self.publication.publish_closed()

    def commit(self):
        self.publication.commit_checked()

    def verify_committed(self):
        self.verify_candidate()
        if transaction.report(self.receipt)['state'] != 'committed':
            raise ValueError('The signed app journal is still closed.')

    def rollback(self):
        if os.path.lexists(self.receipt):
            self.publication.reverse()
        self.verify_previous()


def _ids(root, previous, target, issuer_cdhash):
    root = maintenance_custody_test_root(root)
    if (previous == target or any(type(value) is not str or not pattern.fullmatch(value)
                                  for value, pattern in ((previous, _SHA), (target, _SHA), (issuer_cdhash, _CDHASH)))):
        raise ValueError('The disposable package release identities were refused.')
    return root


def _dependency_pin(loader):
    physical = loader.resolve(strict=True)
    return {'inode': list(installation.identity(physical)), 'sha256': _hash(physical)}


def prepare_layout(root, previous, target, issuer_cdhash, native_template, release_node_input,
                   source_projection=None):
    root = _ids(root, previous, target, issuer_cdhash)
    template, node = Path(native_template), Path(release_node_input)
    private_dir(template)
    source_release = node.parents[3]
    if release_node(source_release, _hash(source_release/'runtime-manifest.json')) != node:
        raise ValueError('Use the independently verified test release runtime.')
    old_source = Path(source_projection) if source_projection else root/'api-source-old'
    new_source = Path(source_projection) if source_projection else root/'api-source'
    home = _directory(root/'home')
    applications = _directory(home/'Applications')
    library = _directory(home/'Library')
    app_support = _directory(library/'Application Support')
    support = _directory(app_support/'zeroOS')
    _directory(support/'releases')
    _directory(support/'installer-history')
    dependency = (new_source/'node_modules').resolve(strict=True)
    if (old_source/'node_modules').resolve(strict=True) != dependency:
        raise ValueError('The disposable API projections resolve different offline dependencies.')
    (support/'node_modules').symlink_to(dependency, target_is_directory=True)
    dependency_pin = _dependency_pin(support/_LOADER)
    old = installation.targets(applications, home, previous)
    staged = installation.staging_slots(support, applications, target, str(uuid.UUID(target[:32])))
    _directory(staged['runtime'].parent)
    _directory(staged['controller'].parent)
    _directory(staged['controller'].parent/'previous')
    prior_pins = _stage(old, previous, issuer_cdhash, template, node, old_source, 1)
    next_pins = _stage(staged, target, issuer_cdhash, template, node, new_source, 2)
    layout = PackagedTestLayout(root, prior_pins, next_pins, issuer_cdhash, dependency_pin)
    place_record(root/'packaged-layout.json', {'issuer': issuer_cdhash, 'prior': asdict(prior_pins),
                                              'candidate': asdict(next_pins), 'dependency': dependency_pin})
    layout.verify_previous()
    layout._verify(layout.candidate, layout.staged)
    return layout


def resume_layout(root, previous, target, issuer_cdhash):
    root = _ids(root, previous, target, issuer_cdhash)
    record = read_object(root/'packaged-layout.json')
    if set(record) != {'issuer', 'prior', 'candidate', 'dependency'} or record['issuer'] != issuer_cdhash:
        raise ValueError('The disposable package receipt does not match its verified issuer.')
    old, new = (ReleasePins(**record[name]) for name in ('prior', 'candidate'))
    if (old.id, new.id) != (previous, target):
        raise ValueError('The disposable package receipt does not match the release pair.')
    layout = PackagedTestLayout(root, old, new, issuer_cdhash, record['dependency'])
    if _dependency_pin(layout.dependency_loader) != record['dependency']:
        raise ValueError('The disposable dependency input changed.')
    if os.path.lexists(layout.receipt):
        journal = transaction._verify_binding(layout.receipt, layout.moves, layout.anchors)
        originals = {move.step: transaction._find_original(move, identity)
                     for move, identity in zip(layout.moves, journal['identities'])}
        layout._verify(layout.previous, {**layout.old, **{role: originals['retain-'+role] for role in _APPS}})
        layout._verify(layout.candidate, {role: originals['publish-'+role] for role in layout.staged})
    else:
        layout.verify_previous()
        layout._verify(layout.candidate, layout.staged)
    return layout
