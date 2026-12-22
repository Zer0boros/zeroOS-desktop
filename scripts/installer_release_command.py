"""S9: the one release command for the public installer disk image.

It runs the eight stages of the signing gate (REV5 section 1) in order, as separate bricks, over the
existing stage receipt (installer_signing_journal). Before a stage starts it re-measures the previous
stage's output and compares it with the receipt. Any failure stops with a plain message; finished
stages are kept and the same command continues from the stop. The final image goes into ~/Downloads
only after every stage passed and its signature, ticket and payload were checked again. This command
never uploads anything else and never publishes on GitHub.

Owner-only actions happen inside his own run: signing prompts (he chooses Allow, typing only his
password) and notarization through his keychain profile. No content or privacy scan runs inside the
build and no names are asked for (205 X14/X15/X22, Owner L216, L217, L226): the release maker reviews
the export separately.
"""
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from typing import Callable
import uuid

if __name__ == '__main__' and sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from installer_signing_journal import Journal, StapleObservation
from installer_signing_receipt import ReceiptStore


COMMAND_VERSION = 4
ROLE = 'signed-image'
OUTER_ROLE = 'outer-app-zip'
NOTARY_PROFILE = 'zeroOS-notary'
IMAGE_IDENTIFIER = 'local.zeroos.installer.image'
S4_FIELDS = frozenset(('s4PlanDigest', 'gitBase', 'p1PackageSHA256', 'nativeAdapterPackageSHA256'))
RUNTIME_PINS = frozenset(('qualifiedInventorySha256', 'frontendHelperSha256', 'frontendDigest', 'aiRuntimeLockSha256'))
RUNTIME_PATHS = ('qualifiedRuntime', 'frontendHelper', 'aiRuntimeLock')
_INPUT_KEYS = S4_FIELDS | RUNTIME_PINS | set(RUNTIME_PATHS) | {'version', 'source', 'sourceCheckout', 'signing', 'certificate', 'engineVersion', 'releaseProfile',
               'pythonSeed', 'imageInventory', 'imageInventorySha256','outerRolePolicySha256','imageRolePolicySha256', 'locks', 'publishName',
               'helperRelease'}
_LOCKS = ('engineLock', 'productLock', 'toolchain', 'rolePolicy')
_HEX64 = frozenset('0123456789abcdef')
# 205 X32 (gate "Pairing and signing"): the ZER0 key helper is frozen once 205-A is signed. 205-A builds it
# ('first') and its signed matched manifest records the pin as productionSigning.keyHelper; every later release
# ('frozen') ships those exact signed bytes. Both frozen inputs are approved release-folder files bound by digest.
PRIOR_MANIFEST_NAME = 'prior-paired-build-manifest.json'
KEPT_HELPER_NAME = 'kept-zer0-key-helper'
_FROZEN_HELPER = frozenset(('mode', 'priorMatchedManifestSha256', 'keptHelperSha256'))
# Review B6-F3: 205-A is the last release that may build the helper ('first'), read from the release profile's
# buildVersion, which must be the number that ends its release ID (review B6c-5). Review B6-F5/B6c-6: the command
# reads the helper source tree from Git itself (no operator-supplied digest): 'frozen' compares the release checkout
# with 205-A's source commit named by the prior signed matched manifest; 'first' with its own release commit. A
# changed, stray, linked or missing file is refused before any helper work or signing.
HELPER_FIRST_BUILD = 69205
HELPER_SOURCE = 'native/zer0-key-helper'
_GIT_ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


class Stop(Exception):
    """A plain reason the release stopped. Nothing is published."""


class NotBuilt(Stop):
    def __init__(self, piece):
        super().__init__('This step is not built yet: '+piece+'.')


def _require(ok, message):
    if not ok:
        raise Stop(message)


def _pin(value):
    return type(value) is str and len(value) == 64 and set(value) <= _HEX64


def _canonical(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)+'\n').encode()


def helper_source_rows(checkout):
    """{relative path: sha256} of every regular file in the release checkout's helper source tree; None if the tree
    is missing or linked, or holds a link or another non-regular entry. Modes and times are not compared."""
    root = Path(checkout)/HELPER_SOURCE
    rows = {}
    try:
        if root.is_symlink() or not root.is_dir():
            return None
        for path in sorted(root.rglob('*')):
            info = path.lstat()
            if stat.S_ISREG(info.st_mode):
                rows[path.relative_to(root).as_posix()] = sha256(path.read_bytes()).hexdigest()
            elif not stat.S_ISDIR(info.st_mode):
                return None
    except OSError:
        return None
    return rows


def committed_helper_rows(checkout, commit):
    """The same rows for the helper tree of one commit, read by this command from the checkout's Git objects
    (ls-tree and raw blobs; no attributes or filters). None if the commit or tree is unknown or holds a link."""
    if type(commit) is not str or re.fullmatch('[0-9a-f]{40}', commit) is None:
        return None
    git = ['/usr/bin/git', '-C', str(checkout)]
    try:
        listed = subprocess.run(git+['ls-tree', '-r', '-z', '--full-tree', commit+'^{commit}', '--', HELPER_SOURCE],
                                stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=120, env=_GIT_ENV).stdout
        entries = [line.split(b'\t', 1) for line in listed.split(b'\0') if line]
        if not entries or any(len(entry) != 2 or entry[0].split(b' ')[:2] not in ([b'100644', b'blob'], [b'100755', b'blob'])
                              for entry in entries):
            return None
        objects = [entry[0].split(b' ')[2] for entry in entries]
        raw = subprocess.run(git+['cat-file', '--batch'], input=b'\n'.join(objects)+b'\n', capture_output=True,
                             check=True, timeout=120, env=_GIT_ENV).stdout
    except (OSError, subprocess.SubprocessError, IndexError):
        return None
    rows, offset, prefix = {}, 0, HELPER_SOURCE+'/'
    for (_, name), expected in zip(entries, objects):
        end = raw.index(b'\n', offset)
        header = raw[offset:end].split(b' ')
        if len(header) != 3 or header[0] != expected or header[1] != b'blob':
            return None
        size = int(header[2])
        path = name.decode('utf-8', 'surrogateescape')
        if not path.startswith(prefix):
            return None
        rows[path[len(prefix):]] = sha256(raw[end+1:end+1+size]).hexdigest()
        offset = end+1+size+1
    return rows


def check_helper_source(checkout, commit, label):
    """Stage 2, before any helper work: the checkout's helper tree equals the tree of `commit` file by file."""
    committed = committed_helper_rows(checkout, commit)
    _require(committed is not None, 'The key helper source of %s (%s) is not in the release checkout history. '
             'Nothing was signed.' % (label, commit))
    present = helper_source_rows(checkout)
    if present is not None:
        stray = sorted(set(present) - set(committed))
        _require(not stray, 'Stray files in %s that are not in %s: %s. Remove them from the release checkout. '
                 'Nothing was signed.' % (HELPER_SOURCE, label, ', '.join(stray[:5])))
    _require(present == committed, 'The key helper source differs from %s (%s). A helper change needs its own '
             'identity gate. Nothing was signed.' % (label, HELPER_SOURCE))


def measure(path):
    """SHA-256 of a regular file, or the inventory digest of a folder (links and modes included)."""
    path = Path(path)
    info = path.lstat()
    if stat.S_ISREG(info.st_mode):
        digest = sha256()
        with path.open('rb') as stream:
            for block in iter(lambda: stream.read(1024*1024), b''):
                digest.update(block)
        return digest.hexdigest()
    _require(stat.S_ISDIR(info.st_mode), 'A stage output is neither a file nor a folder.')
    from rollback_kit import inventory, inventory_digest
    return inventory_digest(inventory(path))


def load_inputs(raw):
    """The release inputs file is prepared before the sitting. It holds no secrets and no names."""
    try:
        value = json.loads(raw)
    except (ValueError, UnicodeError):
        raise Stop('The release inputs file is not valid JSON.') from None
    _require(type(value) is dict and set(value) == _INPUT_KEYS and value['version'] == 1,
             'The release inputs file has missing or unknown fields.')
    source = value['source']
    _require(type(source) is str and len(source) == 40 and set(source) <= _HEX64,
             'The release inputs need the exact 40-character source commit.')
    _require(type(value['locks']) is dict and set(value['locks']) == set(_LOCKS)
             and all(_pin(value['locks'][key]) for key in _LOCKS), 'The release inputs need all four lock digests.')
    _require(all(_pin(value[key]) for key in RUNTIME_PINS), 'The release needs four independent runtime pins.')
    for key in RUNTIME_PATHS:
        path = value[key]
        _require(type(path) is str and path and Path(path).as_posix() == path and not Path(path).is_absolute()
                 and Path(path).parts and '..' not in Path(path).parts,
                 'The release runtime inputs must be explicit paths inside the private release folder.')
    base = value['gitBase']
    _require(type(base) is str and len(base) == 40 and set(base) <= _HEX64,
             'The helper source checkpoint needs its exact Git base.')
    _require(all(_pin(value[key]) for key in S4_FIELDS - {'gitBase'}),
             'The helper plan and both source package digests are required.')
    _require(_pin(value['imageRolePolicySha256']),'The approved whole-image role policy digest is required.')
    _require(_pin(value['outerRolePolicySha256']),'The approved outer role policy digest is required.')
    _require(_pin(value['imageInventorySha256']), 'The release inputs need the approved image inventory digest.')
    chosen = value['helperRelease']
    _require(type(chosen) is dict and (chosen == {'mode': 'first'} or (
                 set(chosen) == _FROZEN_HELPER and chosen['mode'] == 'frozen'
                 and all(_pin(chosen[key]) for key in _FROZEN_HELPER - {'mode'}))),
             "The release inputs must name the key helper mode: 'first' (205-A builds and sets the helper pin) or "
             "'frozen' (with the digests of the prior release's matched manifest and its kept signed helper). The "
             "command reads the helper source tree itself.")
    profile = value['releaseProfile']
    build = profile.get('buildVersion') if type(profile) is dict else None
    _require(type(build) is str and re.fullmatch('[1-9][0-9]{0,11}', build) is not None,
             'The release profile needs its build number.')
    release_id = profile.get('releaseID')
    _require(type(release_id) is str and re.fullmatch(r'[A-Za-z0-9_-]{1,80}', release_id) is not None
             and release_id.endswith('-'+build) and len(release_id) > len(build)+1,
             'The release ID must end with -%s, the release profile build number (for example zeroos-release-%s); '
             'a profile stamped with another build is refused. Nothing was signed.' % (build, build))
    _require(chosen['mode'] != 'first' or int(build) <= HELPER_FIRST_BUILD,
             "The key helper is frozen after 205-A (build %d): 205-B and later releases must use the 'frozen' "
             "helper mode. Nothing was signed." % HELPER_FIRST_BUILD)
    name = value['publishName']
    _require(type(name) is str and name.endswith('.dmg') and '/' not in name and not name.startswith('.')
             and not name.endswith('.unsigned-test.dmg'), 'The published file name must be a plain .dmg name.')
    from installer_public_signing import public_signing_line
    value['expected'] = public_signing_line(value['signing'])
    return value


@dataclass(frozen=True)
class Brick:
    number: int
    name: str
    run: Callable
    keeps_own_output: bool = False


def _journal_context(inputs,outer_submission):
    return {'version': 1, 'source': inputs['source'], 'commandVersion': COMMAND_VERSION,
                   'line': 'official', 'submissions': [OUTER_ROLE,ROLE] if outer_submission else [ROLE], **inputs['locks']}


class Release:
    def __init__(self, workspace, inputs, tools, *, outer_submission=True):
        self.workspace = Path(workspace)
        self.inputs = inputs
        self.tools = tools
        self.say = print
        self._outer_readback = None
        context = _journal_context(inputs,outer_submission)
        self.journal = Journal(ReceiptStore(self.workspace), context, observe_staple=self._observe_staple)

    def output(self, brick):
        return self.workspace/('stage-%d-%s' % (brick.number, brick.name))

    def _observe_staple(self, role, submission_id):
        if role == OUTER_ROLE:
            return _outer_observation(self,submission_id)
        submitted = self.workspace/'stage-8-submitted.dmg'
        final = self.workspace/'stage-8-image.dmg'
        return StapleObservation(artifact=role, submission_id=submission_id, submitted=measure(submitted),
                                 final=measure(final), ticket=self.tools.ticket(final),
                                 payload_before=self.tools.payload(submitted),
                                 payload_after=self.tools.payload(final))


def _set_aside(path):
    """A stopped stage's leftover is renamed, never deleted, so it cannot be mistaken for a result."""
    if os.path.lexists(path):
        target = path.name+'.stopped-'+uuid.uuid4().hex[:8]
        # os.rename would silently replace an older set-aside file (205 X18): rename without
        # replacement, relative to the held parent folder.
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            _rename_exclusive(directory, path.name, target)
        finally:
            os.close(directory)


_RENAME_EXCL = 0x00000004


def _rename_exclusive(directory, source, target):
    import ctypes
    import errno
    rename = ctypes.CDLL(None, use_errno=True).renameatx_np
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(directory, os.fsencode(source), directory, os.fsencode(target), _RENAME_EXCL) == -1:
        code = ctypes.get_errno()
        _require(code != errno.EEXIST, 'The release folder already has a set-aside copy named %s. '
                 'Nothing was replaced; run the same command again.' % target)
        raise OSError(code, os.strerror(code), source)


HEARTBEAT_SECONDS = 30


@contextmanager
def heartbeat(say, label, interval=HEARTBEAT_SECONDS):
    """Say what a slow step is doing, then repeat a short line until it ends (205 X35)."""
    say(label+'...')
    stopped = threading.Event()
    started = time.monotonic()

    def beat():
        while not stopped.wait(interval):
            say('%s: still working (%d s)' % (label, int(time.monotonic()-started)))

    thread = threading.Thread(target=beat, name='release-heartbeat', daemon=True)
    thread.start()
    try:
        yield
    finally:
        stopped.set()
        thread.join()


def downloads_preflight(downloads):
    """Before stage 1, prove this exact context can create and remove a file in Downloads (205 X24/X28).

    macOS may ask for permission at this moment; the Owner is present at the start of the sitting.
    """
    message = ('The release cannot write to Downloads from this Terminal, so the finished image could not be '
               'published. Nothing was built. Allow this Terminal to use the Downloads folder, then run the '
               'same command again.')
    probe = '.zeroOS-publish-check-'+uuid.uuid4().hex
    try:
        directory = os.open(downloads, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        raise Stop(message) from None
    try:
        try:
            fd = os.open(probe, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        except OSError:
            raise Stop(message) from None
        os.close(fd)
        os.unlink(probe, dir_fd=directory)
    finally:
        os.close(directory)


def run_stages(release, bricks, say=print):
    _require([brick.number for brick in bricks] == list(range(1, 9)), 'The release needs exactly eight stages.')
    journal = release.journal
    if journal.store.read() is None:
        journal.create()
    for index, brick in enumerate(bricks):
        state = journal.state()
        if brick.number <= state['completed']:
            continue
        expected = state['output']
        if index:
            previous = release.output(bricks[index-1])
            _require(os.path.lexists(previous) and measure(previous) == expected,
                     'The output of stage %d changed after it was recorded. Nothing was published.' % (index,))
        else:
            previous = None
        out = release.output(brick)
        evidence_path = out.with_name(out.name+'.evidence.json')
        if not brick.keeps_own_output:
            _set_aside(out)
        _set_aside(evidence_path)
        say('Stage %d of 8: %s' % (brick.number, brick.name))
        evidence = brick.run(release, previous, out)
        raw = _canonical({'stage': brick.number, 'name': brick.name, **(evidence or {})})
        with evidence_path.open('xb') as stream:
            stream.write(raw)
        journal.complete(brick.number, expected, measure(out), sha256(raw).hexdigest())
    return journal.state()['output']


# Stage bricks. Each calls the existing producer for its step, or stops where none exists yet.

def _recorded_inputs(inputs):
    return _canonical({key: inputs[key] for key in sorted(_INPUT_KEYS)})


def _inputs_stage(release, previous, out):
    tools, inputs = release.tools, release.inputs
    tools.check_source(inputs['sourceCheckout'], inputs['source'])
    # S3 review C7: the journaled productLock and toolchain are recomputed from the checked checkout.
    # They bind only package-lock.json and runtime-manifest.json (the Node runtime manifest). They do
    # NOT bind the installed node_modules tree, the Node or Python runtime bytes themselves, the MLX
    # wheel lock (server/mlx-offline-component.json), Xcode, clang, the SDK, the build Python or the
    # codesign/notarytool versions; the engine lock and the source commit cover other parts.
    from installer_release_inputs import RELEASE_LOCK_FILES, release_locks
    try:
        recomputed = release_locks(inputs['sourceCheckout'])
    except (OSError, ValueError):
        raise Stop('The release lock files could not be read from the source checkout.') from None
    if recomputed != {key: inputs['locks'][key] for key in RELEASE_LOCK_FILES}:
        raise Stop('The release lock files of the source checkout do not match the approved locks.')
    # 205 X4: the approved engine lock is checked before stages 2-4 sign anything; stage 5 checks it again.
    from installer_release_engine import LOCK_LIMIT, approved_lock
    from installer_release_freeze import read_input
    from installer_release_issuer import ENGINE_LOCK_NAME
    try:
        lock = read_input(release.workspace/ENGINE_LOCK_NAME, LOCK_LIMIT)
    except FileNotFoundError:
        raise Stop('The approved engine lock %s is missing from the release folder.' % ENGINE_LOCK_NAME) from None
    approved_lock(lock, inputs['locks']['engineLock'], inputs['engineVersion'])
    out.write_bytes(_recorded_inputs(inputs))
    evidence = {'source': inputs['source']}
    if isinstance(tools, AppleTools):
        from installer_release_image import _outer_policy, preflight_image_policy
        preflight_image_policy(release.workspace,inputs)
        _outer_policy(release.workspace,inputs['outerRolePolicySha256'])
    return evidence


def _leaves_stage(release, previous, out):
    from installer_s4_emitter import encoded, plan_inputs

    inputs = release.inputs
    path = release.workspace/'s4-plan.json'
    try:
        with path.open('rb') as stream:
            raw = stream.read(65537)
    except FileNotFoundError:
        raise Stop('The reviewed s4-plan.json is missing from the release folder.') from None
    _require(len(raw) <= 65536 and sha256(raw).hexdigest() == inputs['s4PlanDigest'],
             'The helper plan differs from its approval.')
    plan = json.loads(raw)
    _require(encoded(plan) == raw, 'The helper plan must be canonical.')
    attempt = plan.get('attempt') if isinstance(plan, dict) else None
    checkpoint = {key: inputs[key] for key in ('gitBase','p1PackageSHA256','nativeAdapterPackageSHA256')}
    build = inputs['releaseProfile']['buildVersion']
    plan_inputs(plan, inputs['expected'], checkpoint, attempt, build)
    frozen = _frozen_helper(release, plan) if inputs['helperRelease']['mode'] == 'frozen' else None
    if frozen is None:
        check_helper_source(inputs['sourceCheckout'], inputs['source'], 'the release commit')
    else:
        check_helper_source(inputs['sourceCheckout'], frozen[2], '205-A')
        frozen = frozen[:2]
    admitted = release.tools.runtime_inputs(release)
    out.mkdir(mode=0o700)
    viewer = out/'ZER0.app'
    (viewer/'Contents/Helpers').mkdir(parents=True)
    (viewer/'Contents/Resources').mkdir()
    if frozen is None:
        pin = release.tools.build_helper(plan, source_root=Path(inputs['sourceCheckout']), viewer=viewer,
                                         signing=inputs['expected'], source_checkpoint=checkpoint, attempt=attempt,
                                         viewer_build=build, approved_plan_sha256=inputs['s4PlanDigest'],
                                         signing_certificate_sha1=inputs['certificate'].lower())
    else:
        prior, kept = frozen
        pin = release.tools.place_frozen_helper(plan, raw=kept, viewer=viewer, signing=inputs['expected'])
        # Stages 4 and 6 then require this same pin in the sealed matched manifest and the package manifest.
        _require(type(pin) is dict and pin == prior and pin['sha256']+':'+pin['cdhash'] == prior['sha256']+':'+prior['cdhash'],
                 'The placed key helper differs from the prior release pin. Nothing was signed.')
    control = _signed_python(release, out)
    leaves = release.tools.runtime_leaves(release,out,admitted)
    return {'attempt':attempt, 'helper':pin, 'pythonBundleControl':control, 'runtimeLeaves':leaves}


def _frozen_helper(release, plan):
    """205 X32: the prior release's signed helper pin and the kept helper bytes, checked before any helper work."""
    import installer_official_helper_pin as helper
    import key_helper_pin
    from installer_release_freeze import read_input
    from rollback_kit import encoded
    chosen = release.inputs['helperRelease']
    try:
        raw = read_input(release.workspace/PRIOR_MANIFEST_NAME, 16*1024*1024)
        kept = read_input(release.workspace/KEPT_HELPER_NAME, key_helper_pin.MAX_HELPER)
    except FileNotFoundError:
        raise Stop('A frozen key helper release needs %s and %s in the release folder. Nothing was signed.'
                   % (PRIOR_MANIFEST_NAME, KEPT_HELPER_NAME)) from None
    _require(sha256(raw).hexdigest() == chosen['priorMatchedManifestSha256'],
             'The prior release manifest differs from its approval. Nothing was signed.')
    _require(sha256(kept).hexdigest() == chosen['keptHelperSha256'],
             'The kept signed key helper differs from its approval. Nothing was signed.')
    try:
        prior = json.loads(raw)['productionSigning']['keyHelper']
        helper._pin(encoded(prior), release.inputs['expected'])
    except (ValueError, KeyError, TypeError):
        raise Stop('The prior release manifest has no valid signed key helper pin. Nothing was signed.') from None
    _require(prior['sha256'] == sha256(kept).hexdigest(),
             'The kept key helper is not the prior release helper: its pin differs. Nothing was signed.')
    lock = helper.canonical_lock(prior['sha256'], plan['helperGeneration'], plan['minimumPeerBuild'])
    _require(sha256(lock).hexdigest() == prior['componentLockSHA256'],
             'The helper plan changes minimumPeerBuild from the prior release. Raising the helper floor needs its '
             'own identity gate. Nothing was signed.')
    commit = json.loads(raw).get('productSourceCommit')
    _require(type(commit) is str and re.fullmatch('[0-9a-f]{40}', commit) is not None,
             'The prior release manifest names no 205-A source commit (productSourceCommit). Nothing was signed.')
    return prior, kept, commit


def _signed_python(release, out):
    """Sign the owned Python and check its nested app before stage completion."""
    inputs = release.inputs
    (out/'runtime').mkdir(mode=0o755)
    python = out/'runtime/python'
    release.tools.sign_python(inputs['pythonSeed'], python, inputs['signing'], inputs['certificate'])
    from installer_owned_python import FRAMEWORK
    # release-preflight.md step 2: stop before any notarization if the bundle control fails.
    control = release.tools.bundle_control(python/FRAMEWORK/'Resources/Python.app', inputs['expected'].team)
    _require(_pin(control), 'The signed Python.app bundle control did not pass.')
    return control


def _runtime_stage(release, previous, out):
    from installer_release_freeze import freeze
    return freeze(release,previous,out)


def _apps_stage(release, previous, out):
    from installer_release_freeze import seal_apps
    return seal_apps(release,previous,out)


def _issuer_stage(release, previous, out):
    from installer_release_issuer import build
    return build(release, previous, out)


def _package_stage(release, previous, out):
    from installer_official_package_build import build_stage_package
    return build_stage_package(release, previous, out)


def _outer_package(release, previous):
    from installer_release_freeze import read_input
    _require(previous == release.workspace/'stage-6-package' and release.journal.store.read() is not None
             and release.journal.state()['completed'] == 6,'Stage 7 needs the completed package.')
    _, body, state = release.journal._loaded()
    first = next(e for e in body['events'] if e[:2] == ['complete',1])
    _require(first[3] == sha256(_recorded_inputs(release.inputs)).hexdigest(),'The stage 1 release input record differs.')
    event = next(e for e in body['events'] if e[:2] == ['complete',6])
    evidence = read_input(previous.with_name(previous.name+'.evidence.json'),65536)
    manifest = measure(previous/'installation-package.json')
    _require(event[3] == state['output'] == measure(previous) and event[4] == sha256(evidence).hexdigest()
             and json.loads(evidence) == dict(stage=6,name='package',manifestSHA256=manifest),
             'The stage 6 package or manifest receipt changed.')
    return event[3], manifest


def _prepare_outer(release, previous, container, package_pin, manifest_pin):
    import plistlib
    from installer_release_freeze import copy_stage_tree
    from installer_finder_delivery import CARRIER,META
    from installer_official_package_build import _check_image_stage
    inputs, tools = release.inputs, release.tools
    container.mkdir(mode=0o700)
    outer = container/'Install zeroOS.app'
    tools.check_source(inputs['sourceCheckout'],inputs['source'])
    tools.stage_presenter(inputs['sourceCheckout'],outer,official_signing=inputs['signing'])
    tools.check_source(inputs['sourceCheckout'],inputs['source'])
    installer = outer/'Contents/Resources/Installer'
    installer.mkdir(parents=True)
    for folder in (installer.parent,installer):
        folder.chmod(0o755)
    package = installer/'payload'
    copy_stage_tree(previous,package)
    _require(measure(package) == package_pin,'Copied stage 6 package differs.')
    carrier = installer/CARRIER
    (carrier/'Contents').mkdir(parents=True)
    for folder in (carrier,carrier/'Contents'):
        folder.chmod(0o755)
    plist = carrier/'Contents/Info.plist'
    with plist.open('xb') as stream:
        os.fchmod(stream.fileno(),0o644)
        plistlib.dump({**META,'CFBundleVersion':'2','IncomingManifestSHA256':manifest_pin},stream,fmt=plistlib.FMT_BINARY)
    tools.seal_delivery(carrier,'carrier',inputs)
    tools.verify_delivery(carrier,'carrier',inputs,manifest_pin)
    tools.seal_delivery(outer,'outer',inputs)
    tools.verify_delivery(outer,'outer',inputs,manifest_pin)
    tools.verify_delivery(carrier,'carrier',inputs,manifest_pin)
    _check_image_stage(container)
    _require(measure(package)==package_pin and measure(previous)==package_pin,'Package changed during outer sealing.')
    return outer


def _unpack_outer(release, submitted, destination, pinned):
    _require(measure(submitted) == pinned, 'The submitted outer ZIP changed.')
    release.tools.unpack_outer(submitted,destination)
    outer = destination/'Install zeroOS.app'
    _require({p.name for p in destination.iterdir()} == {outer.name} and outer.resolve(strict=True)==outer
             and measure(submitted)==pinned, 'The outer ZIP changed during readback.')
    destination.chmod(0o755)
    return outer


def _outer_observation(release, identifier):
    import tempfile
    from rollback_kit import inventory,inventory_digest
    submitted = release.workspace/'stage-7-submitted.zip'
    out = release.workspace/'stage-7-outer'
    record = release.journal.state()['roles'][OUTER_ROLE]
    pinned = record['sha256']
    final = out/'Install zeroOS.app'
    if release._outer_readback is None:
        with tempfile.TemporaryDirectory(dir=release.workspace) as scratch:
            original = _unpack_outer(release,submitted,Path(scratch)/'unpacked',pinned)
            before = inventory(original)
    else:
        # Stage 7 just unpacked this exact submitted ZIP. The saved rows describe
        # those archived bytes under the journal pin, never the mutable output tree.
        observed_zip, before = release._outer_readback
        _require(observed_zip == pinned and measure(submitted) == pinned, 'The submitted outer ZIP changed.')
    after = inventory(final)
    ticket_path = 'Contents/CodeResources'
    _require(all(row['path'] != ticket_path for row in before),'Submitted outer already contains a ticket.')
    tickets = [row for row in after if row['path']==ticket_path]
    _require(len(tickets)==1 and tickets[0]['type']=='file' and tickets[0]['bytes']>0
             and [row for row in after if row['path']!=ticket_path]==before,
             'The staple changed the signed outer payload.')
    return StapleObservation(OUTER_ROLE,identifier,pinned,measure(out),release.tools.ticket(final),
                             inventory_digest(before),inventory_digest([row for row in after if row['path']!=ticket_path]))


def _submit_held(release, role, submitted, expected_digest, observed):
    tools, journal = release.tools, release.journal
    with submitted.open('rb') as held:
        journal.pending(role, held, observed=observed)
    record = journal.state()['roles'][role]
    _require(record['sha256']==expected_digest,'Submission differs from the checked file.')
    with heartbeat(release.say, 'Sending %s to Apple' % ('the disk image' if role == ROLE else 'the installer app')):
        identifier = tools.submit(submitted)
    _require(measure(submitted) == record['sha256'], 'The submitted file changed during upload.')
    journal.bind(role, record['sha256'], identifier)


def _notary_result(release, role, submitted, stage):
    tools, journal = release.tools, release.journal
    record = journal.state()['roles'][role]
    digest = record['sha256']
    if record['status'] == 'pending':
        with submitted.open('rb') as held:
            action, identifier = journal.resume(role, held)
        if action == 'owner-reconciliation':
            raise Stop('An earlier upload to Apple has no recorded submission number. Release is on hold: '
                       'check your notarization history with the lead before anything else is submitted.')
        what = 'the disk image' if role == ROLE else 'the installer app'
        with heartbeat(release.say, 'Waiting for Apple to check %s (submission %s)' % (what, identifier)):
            result = tools.wait(identifier)
        if result is None:
            raise Stop('Apple has not finished checking submission %s yet. Run the same command again later.'
                       % identifier)
        _require(result in ('accepted', 'rejected'), 'Unknown notarization result.')
        log = release.workspace/('stage-%d-notary-log-%s.json' % (stage,uuid.uuid4().hex[:8]))
        tools.log(identifier, log)
        journal.result(role, digest, identifier, result, measure(log))
        record = journal.state()['roles'][role]
    if record['status'] == 'rejected':
        raise Stop('Apple rejected this image. Its log is in the release folder. This attempt is final.' if role==ROLE else 'Apple rejected the outer app submission.')
    return record


def _notarize_outer(release,previous,out,package_pin,manifest_pin):
    from installer_finder_delivery import CARRIER
    from installer_official_package_build import _check_image_stage
    import tempfile
    tools,journal = release.tools,release.journal
    submitted=release.workspace/'stage-7-submitted.zip'
    record=journal.state()['roles'].get(OUTER_ROLE)
    original_checked_here = None
    if record is None:
        reservation = release.workspace/'stage-7-sealed.json'
        # Match the reference's filesystem ownership for the sealed copy and ZIP readback.
        # The retained ZIP and its journal binding still live in the approved release folder.
        with tempfile.TemporaryDirectory(prefix='zeroos-outer-', dir='/private/tmp') as temporary:
            work = Path(temporary)
            if not reservation.exists():
                _set_aside(submitted)
                outer = _prepare_outer(release,previous,work/'stage',package_pin,manifest_pin)
                original = measure(outer)
                tools.pack_outer(outer,submitted)
                submitted.chmod(0o400)
                digest = measure(submitted)
                opened = _unpack_outer(release,submitted,work/'readback',digest)
                _require(measure(opened)==original,'The outer ZIP differs from the sealed candidate.')
                receipt = dict(package=package_pin,manifest=manifest_pin,outer=original,archive=digest)
                with tempfile.TemporaryDirectory(dir=release.workspace) as receipt_dir:
                    temporary_record = Path(receipt_dir)/'sealed.json'
                    temporary_record.write_bytes(_canonical(receipt))
                    temporary_record.chmod(0o400)
                    os.link(temporary_record,reservation)
            else:
                from installer_release_freeze import read_input
                receipt = json.loads(read_input(reservation,4096))
                digest = measure(submitted)
                _require(receipt == dict(package=package_pin,manifest=manifest_pin,
                                         outer=receipt['outer'],archive=digest),'The retained submission differs.')
                original = receipt['outer']
                opened = _unpack_outer(release,submitted,work/'readback',digest)
                _require(measure(opened)==original and measure(opened/'Contents/Resources/Installer/payload')==package_pin,
                         'The retained outer app differs.')
                tools.verify_delivery(opened,'outer',release.inputs,manifest_pin)
            tools.check_outer(release,submitted,digest,opened)
            carrier = opened/'Contents/Resources/Installer'/CARRIER
            identity = tools.verify_delivery(carrier,'carrier',release.inputs,manifest_pin)
            _require(isinstance(identity,str) and len(identity)==40 and set(identity)<=_HEX64,
                     'The signed carrier identity is missing.')
            _require(measure(opened)==original and measure(submitted)==digest,'The checked outer ZIP changed.')
            _submit_held(release,OUTER_ROLE,submitted,digest,identity)
            original_checked_here = (digest, original)
    identity = journal.state().get('carrierCDHash')
    _require(identity is not None, 'The submitted carrier identity is missing.')
    record = _notary_result(release,OUTER_ROLE,submitted,7)
    digest = record['sha256']
    _require(measure(submitted)==digest,'The recorded outer ZIP changed.')
    if record['status']=='accepted':
        _set_aside(out)
        final=_unpack_outer(release,submitted,out,digest)
        _require(measure(final/'Contents/Resources/Installer/payload')==package_pin,'The accepted package differs.')
        readback = None
        if original_checked_here is not None:
            from rollback_kit import inventory, inventory_digest

            before = inventory(final)
            _require(original_checked_here == (digest, inventory_digest(before)),
                     'The accepted outer ZIP differs from the verified submission.')
            readback = (digest, before)
        tools.staple(final)
        tools.verify_delivery(final,'outer',release.inputs,manifest_pin)
        _require(tools.verify_delivery(final/'Contents/Resources/Installer'/CARRIER,'carrier',release.inputs,manifest_pin)==identity,
                 'The stapled carrier identity differs from submission.')
        _check_image_stage(out)
        release._outer_readback = readback
        try:
            journal.staple(OUTER_ROLE, digest)
        finally:
            release._outer_readback = None
        record=journal.state()['roles'][OUTER_ROLE]
    _require(record['status']=='validated' and record['final']==measure(out),'The recorded stapled outer app differs.')
    carrier = out/'Install zeroOS.app/Contents/Resources/Installer'/CARRIER
    _require(tools.verify_delivery(carrier,'carrier',release.inputs,manifest_pin)==identity,
             'The observed signed carrier identity differs from submission.')
    return dict(carrierCDHash=identity,submissionID=record['submissionID'],zipSHA256=digest,manifestSHA256=manifest_pin,ticket=record['ticket'],
                outerRolePolicySha256=release.inputs['outerRolePolicySha256'])


def _outer_stage(release, previous, out):
    package_pin, manifest_pin = _outer_package(release,previous)
    return _notarize_outer(release,previous,out,package_pin,manifest_pin)


def _image_stage(release, previous, out):
    """Build, measure, sign, notarize (N1), staple a copy, verify. No content scan (205 X22)."""
    tools, journal, inputs = release.tools, release.journal, release.inputs
    submitted = release.workspace/'stage-8-submitted.dmg'
    record = journal.state()['roles'].get(ROLE)
    if record is None:
        _set_aside(submitted)
        unsigned = release.workspace/'stage-8-unsigned.dmg'
        _set_aside(unsigned)
        with heartbeat(release.say, 'Building the disk image'):
            tools.build_image(previous, unsigned, inputs)
        with unsigned.open('rb') as held:
            unsigned_pin = measure(unsigned)
            os.rename(unsigned, submitted)
            _require(os.path.samestat(os.fstat(held.fileno()),submitted.lstat()) and measure(submitted)==unsigned_pin,
                     'The unsigned image changed before signing.')
        with heartbeat(release.say, 'Signing the disk image'):
            tools.sign_image(submitted, inputs['certificate'])
            tools.verify_image(submitted, inputs['expected'])
        submitted.chmod(0o444)
        _submit_held(release,ROLE,submitted,measure(submitted),unsigned_pin)
    unsigned_pin = journal.state().get('unsignedSHA256')
    _require(_pin(unsigned_pin), 'The unsigned image digest is missing.')
    record = _notary_result(release,ROLE,submitted,8)
    digest = record['sha256']
    if record['status'] == 'accepted':
        _set_aside(out)
        with submitted.open('rb') as source, out.open('xb') as copy:
            for block in iter(lambda: source.read(1024*1024), b''):
                copy.write(block)
        out.chmod(0o644)
        with heartbeat(release.say, "Attaching Apple's ticket to the disk image"):
            tools.staple(out)
        out.chmod(0o444)
        journal.staple(ROLE, digest, measure(out), tools.ticket(out))
        record = journal.state()['roles'][ROLE]
    _require(record['status'] == 'validated' and os.path.lexists(out) and measure(out) == record['final'],
             'The stapled image differs from the one recorded.')
    tools.verify_image(out, inputs['expected'])
    return {'unsignedSHA256': unsigned_pin, 'submitted': digest, 'submissionID': record['submissionID'], 'log': record['log'],
            'ticket': record['ticket'], 'final': record['final']}


BRICKS = (
    Brick(1, 'inputs', _inputs_stage),
    Brick(2, 'leaves', _leaves_stage),
    Brick(3, 'runtime', _runtime_stage),
    Brick(4, 'apps', _apps_stage),
    Brick(5, 'issuer', _issuer_stage),
    Brick(6, 'package', _package_stage),
    Brick(7, 'outer', _outer_stage, keeps_own_output=True),
    Brick(8, 'image.dmg', _image_stage, keeps_own_output=True),
)


def _copy_stream(source, copy):
    for block in iter(lambda: source.read(1024*1024), b''):
        copy.write(block)


def _publish_copy(final, downloads, name, digest):
    """N291: a verified copy of the final image under its name in Downloads. Never replaces a file."""
    directory = os.open(downloads, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    temp = '.zeroOS-publish-'+uuid.uuid4().hex
    try:
        fd = os.open(temp, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, 'w+b') as copy:
                with open(final, 'rb') as source:
                    _copy_stream(source, copy)
                copy.flush()
                os.fsync(copy.fileno())
                os.fchmod(copy.fileno(), 0o444)
                copy.seek(0)
                copied = sha256()
                for block in iter(lambda: copy.read(1024*1024), b''):
                    copied.update(block)
            _require(copied.hexdigest() == digest, 'The copy of the image in Downloads differs from the release. '
                     'Nothing was published under its name.')
            _require(os.path.samestat(Path(downloads).lstat(), os.fstat(directory)), 'Downloads changed during publication.')
            os.link(temp, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
        finally:
            os.unlink(temp, dir_fd=directory)
        os.fsync(directory)
    finally:
        os.close(directory)


def publish(release, final, downloads):
    """Copy the verified final image into Downloads. Never replace a file.

    The last check verifies the signature, Apple's ticket and the mounted payload again (205 X22: no content scan).
    """
    from installer_official_package_build import _publish
    tools = release.tools
    with heartbeat(release.say, 'Final check of the signed image'):
        final = Path(final)
        digest = measure(final)
        _require(digest == release.journal.state()['output'] and release.journal.state()['completed'] == 8,
                 'The final image differs from the recorded release.')
        from installer_release_freeze import read_input
        _, body, state = release.journal._loaded()
        raw = read_input(final.with_name(final.name+'.evidence.json'),65536)
        unsigned_pin = state.get('unsignedSHA256')
        _require(_pin(unsigned_pin) and sha256(raw).hexdigest()==body['events'][-1][4]
                 and json.loads(raw).get('unsignedSHA256')==unsigned_pin,
                 'The unsigned image digest differs from its stage 8 evidence.')
        record = state['roles'][ROLE]
        submitted = release.workspace/'stage-8-submitted.dmg'
        tools.verify_image(final, release.inputs['expected'])
        _require(tools.ticket(final) == record['ticket'],
                 "Apple's ticket on the final image differs from the recorded one. Nothing was published.")
        _require(measure(submitted) == record['sha256'] and tools.payload(final) == tools.payload(submitted),
                 'The payload of the final image differs from the submitted image. Nothing was published.')
        _require(measure(final) == digest, 'The final image changed during its last check. Nothing was published.')
    with heartbeat(release.say, 'Copying the image to Downloads'):
        name = release.inputs['publishName']
        sidecars = {name+'.sha256': ('%s  %s\n' % (digest, name)).encode('ascii'),
                    name+'.SIGNING-RECEIPT.json': (release.workspace/'SIGNING-RECEIPT.json').read_bytes()}
        downloads = Path(downloads)
        for member, raw in sidecars.items():
            target = downloads/member
            if os.path.lexists(target):
                _require(target.read_bytes() == raw, 'A different %s is already in Downloads. Move it away and '
                         'run the command again.' % member)
            else:
                _publish(downloads, member, raw)
        target = downloads/name
        if os.path.lexists(target):
            _require(measure(target) == digest,
                     'A different %s is already in Downloads. Move it away and run the command again.' % name)
        else:
            _publish_copy(final, downloads, name, digest)
    _require(measure(target) == digest, 'The published image could not be verified.')
    return digest


def unresolved_elsewhere(workspace):
    """Signing review C3: an unresolved Apple submission in another release folder holds every new run."""
    for folder in sorted(Path(workspace).parent.iterdir()):
        if folder == Path(workspace) or not (folder/'SIGNING-RECEIPT.json').exists():
            continue
        store = ReceiptStore(folder)
        journal = Journal(store, store.read()[1]['context'])
        if any(record['status'] == 'pending' for record in journal.state()['roles'].values()):
            raise Stop('Release folder %s has an Apple submission without a result. Finish or reconcile it '
                       'with the lead before starting another release.' % folder.name)


def release_204(workspace, downloads, inputs, tools, bricks=BRICKS, say=print):
    started = time.monotonic()
    downloads_preflight(downloads)
    unresolved_elsewhere(workspace)
    release = Release(workspace, inputs, tools, outer_submission=bricks[6].run is _outer_stage)
    release.say = say
    if isinstance(tools, AppleTools) and release.journal.store.read() is not None:
        from installer_launcher_handoff import immutable_input
        _, body, state = release.journal._loaded()
        if state['completed']:
            first_event = next(event for event in body['events'] if event[:2] == ['complete',1])
            evidence = immutable_input(release.workspace/'stage-1-inputs.evidence.json', limit=65536)
            _require(sha256(evidence).hexdigest() == first_event[4],
                     'The stage 1 evidence changed after it was recorded. Nothing was published.')
    first = release.output(bricks[0])
    if bricks[0].run is _inputs_stage and os.path.lexists(first):
        # A resumed run must use the very inputs that stage 1 recorded.
        _require(first.read_bytes() == _recorded_inputs(inputs),
                 'The release inputs changed since stage 1. Use the original inputs file.')
    if isinstance(tools, AppleTools):
        import tempfile
        from installer_checkpoint_walk import _Native
        with tempfile.TemporaryDirectory(dir=release.workspace) as probe:
            fd = os.open(probe,os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                _require(not _Native().attribute_lengths(fd),
                         'The release check found a marked new build folder. Open Terminal yourself from Applications, '
                         'then run the release command there before signing.')
            finally:
                os.close(fd)
    run_stages(release, bricks, say)
    digest = publish(release, release.output(bricks[-1]), downloads)
    say('Done. %s is in Downloads: %s. SHA-256 %s. This run took %d s.'
        % (inputs['publishName'], Path(downloads)/inputs['publishName'], digest, int(time.monotonic()-started)))
    return digest


class AppleTools:
    """The real tools. Each call runs only inside the Owner's own signing session."""

    def __init__(self, root, inputs, workspace):
        self.root = Path(root)
        self.inputs = inputs
        self.workspace = Path(workspace)

    def _inventory(self):
        from installer_release_image import journal_image_inventory
        from rollback_kit import inventory,inventory_digest
        from installer_release_freeze import read_input
        journal = Journal(ReceiptStore(self.workspace),_journal_context(self.inputs,True))
        _,body,state = journal._loaded()
        _require(state['completed'] >= 7,'Imaging requires the completed outer stage.')
        completed = {event[1]:event for event in body['events'] if event[0]=='complete'}
        _require(completed[1][3] == sha256(_recorded_inputs(self.inputs)).hexdigest(),
                 'The release inputs differ from the signing attempt.')
        stage = self.workspace/'stage-7-outer'
        rows = inventory(stage)
        stage_pin = completed[7][3]
        _require(inventory_digest(rows)==stage_pin,'The stapled stage-7 output changed.')
        evidence = read_input(self.workspace/'stage-3-runtime.evidence.json',1024*1024)
        _require(sha256(evidence).hexdigest()==completed[3][4],'The runtime evidence changed.')
        runtime = json.loads(evidence)
        _require(runtime['stage']==3 and runtime['name']=='runtime','Unexpected runtime evidence.')
        rid = self.inputs['releaseProfile']['releaseID']
        folder = stage/'Install zeroOS.app/Contents/Resources/Installer/payload/releases'/rid
        qualified = read_input(folder/'qualified-input-inventory.json',16*1024*1024)
        pin = runtime['qualifiedInventorySha256']
        _require(sha256(qualified).hexdigest()==pin,'The final qualified dependency inventory differs.')
        ai_digest = runtime.get('installedDigest')
        _require(isinstance(ai_digest, str) and re.fullmatch('[0-9a-f]{64}', ai_digest),
                 'Missing signed AI runtime evidence.')
        return journal_image_inventory(self.workspace,self.inputs,rows,stage_pin,qualified,pin,ai_digest)

    @staticmethod
    def _run(*argv, timeout=600):
        if argv[:1] == ('/usr/bin/codesign',) and '--sign' in argv:
            timeout = 1800
        return subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=timeout,
                              env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C', 'HOME': os.environ.get('HOME', '')}).stdout

    def _builder_checkout(self,source):
        message = 'Run the builder from the approved source checkout recorded for this release.'
        try:
            root = self.root.resolve(strict=True)
            approved = Path(self.inputs['sourceCheckout']).resolve(strict=True)
            supplied = Path(source).resolve(strict=True)
        except (OSError, RuntimeError) as error:
            raise Stop(message) from error
        _require(root.is_dir() and root == approved == supplied, message)
        return approved

    def seal_frozen_release(self,frozen,out,**options):
        import runpy
        builder=self._builder_checkout(self.inputs['sourceCheckout'])/'native/zeroos/build-paired.py'
        return runpy.run_path(str(builder))['seal_frozen_release'](frozen,out,**options)

    def check_source(self, checkout, commit):
        head = self._run('/usr/bin/git', '-C', checkout, 'rev-parse', 'HEAD').decode().strip()
        _require(head == commit, 'The source checkout is not at the release commit.')
        _require(not self._run('/usr/bin/git', '-C', checkout, 'status', '--porcelain'),
                 'The source checkout has uncommitted changes.')

    @staticmethod
    def runtime_inputs(release):
        from installer_release_freeze import source_inputs
        return source_inputs(release)

    @staticmethod
    def runtime_leaves(release, out, admitted):
        from installer_release_freeze import runtime_leaves
        return runtime_leaves(release,out,admitted)

    def sign_runtime_leaf(self, path, inputs):
        from installer_release_freeze import sign_runtime_leaf
        return sign_runtime_leaf(self,path,inputs)

    @staticmethod
    def check_dependencies(release, qualified, rows, observed, work):
        from installer_release_freeze import check_dependencies
        return check_dependencies(release,qualified,rows,observed,work)

    @staticmethod
    def build_helper(plan, **options):
        from installer_official_package_build import build_signed_component
        return build_signed_component(plan, **options)

    @staticmethod
    def place_frozen_helper(plan, **options):
        from installer_official_package_build import place_frozen_component
        return place_frozen_component(plan, **options)

    def sign_python(self, seed, output, signing, certificate):
        from installer_owned_sign_release import sign
        return sign(seed, output, signing, certificate)

    def bundle_control(self, app, team):
        checkout = self._builder_checkout(self.inputs['sourceCheckout'])
        output = self._run('/usr/bin/python3', '-I', '-B', str(checkout/'scripts/installer-owned-signature-controls.test.py'),
                           '--app', str(app), '--app-team', team)
        return sha256(output).hexdigest()

    def stage_issuer(self, source, release, bundle, **options):
        import runpy
        checkout = self._builder_checkout(source)
        build = runpy.run_path(str(checkout/'scripts/installer-entry-build.py'))
        return build['stage_unified_issuer'](checkout, release, bundle, **options)

    def pack_outer(self, outer, output):
        from installer_release_image import _outer_projection
        _outer_projection(self.workspace,self.inputs['outerRolePolicySha256'],outer,preparing=True)
        self._run('/usr/bin/env','TZ=UTC','/usr/bin/ditto','-c','-k','--norsrc','--keepParent',str(outer),str(output),timeout=1800)

    def unpack_outer(self, archive, destination):
        destination.mkdir(mode=0o700)
        self._run('/usr/bin/ditto','-x','-k',str(archive),str(destination),timeout=1800)

    def check_outer(self, release, archive, digest, opened):
        from installer_release_image import verify_outer_archive
        return verify_outer_archive(archive,digest,release.workspace,opened,release.inputs['outerRolePolicySha256'])

    def stage_presenter(self, source, outer, **options):
        import runpy
        checkout = self._builder_checkout(source)
        build = runpy.run_path(str(checkout/'scripts/installer-entry-build.py'))
        return build['stage_unified_presenter'](checkout,outer,**options)

    def seal_delivery(self, bundle, role, inputs):
        from installer_signing_trust import official_requirement
        expected = inputs['expected']
        args = ['--force','--sign',inputs['certificate'],'--timestamp','--identifier',dict(expected.identifiers)[role],
                '--requirements','=designated => '+official_requirement(expected,role)]
        if role == 'outer':
            args.extend(['--options','runtime'])
        self._run('/usr/bin/codesign',*args,str(bundle))

    def verify_delivery(self, bundle, role, inputs, manifest_pin):
        import re
        import tempfile
        from installer_signing_trust import verify_official_artifact,verify_official_carrier_signature
        from installer_release_freeze import read_input
        expected = inputs['expected']
        if role == 'carrier':
            verify_official_carrier_signature(expected,bundle,manifest_pin)
        else:
            verify_official_artifact(expected,expected,role,bundle)
        with tempfile.TemporaryDirectory(dir='/private/tmp') as scratch:
            prefix = Path(scratch)/'cert'
            observed = subprocess.run(['/usr/bin/codesign','--display','--verbose=4','--extract-certificates='+str(prefix),str(bundle)],
                    stdin=subprocess.DEVNULL,capture_output=True,check=True,timeout=60)
            import hashlib
            _require(hashlib.sha1(read_input(Path(str(prefix)+'0'),65536)).hexdigest()==inputs['certificate'].lower()
                     and len(re.findall(rb'(?m)^Timestamp=.+$',observed.stderr))==1,'Delivery signing certificate or timestamp differs.')
            if role == 'carrier':
                identities = re.findall(rb'(?m)^CDHash=([a-f0-9]{40})$',observed.stderr)
                _require(len(identities)==1, 'The signed carrier has no unique CDHash.')
                return identities[0].decode('ascii')
            if role == 'outer':
                flags = re.findall(rb'(?m)^CodeDirectory .*?flags=0x([0-9a-fA-F]+)\b',observed.stderr)
                _require(len(flags)==1 and int(flags[0],16)&0x10000,'Outer app lacks hardened runtime.')

    def build_image(self, stage, output, inputs):
        from installer_official_package_build import build_unsigned_image
        _require(stage==self.workspace/'stage-7-outer','Unexpected stage for release imaging.')
        build_unsigned_image(stage, output, inventory=self._inventory(), expected_signing=inputs['expected'])

    @staticmethod
    def _image_requirement(expected):
        from dataclasses import replace
        from installer_signing_trust import official_requirement
        return official_requirement(replace(expected, identifiers=(('image', IMAGE_IDENTIFIER),)), 'image')

    def sign_image(self, path, certificate):
        # The Owner chooses Allow at the Keychain prompt for his Developer ID key.
        self._run('/usr/bin/codesign', '--sign', certificate, '--timestamp', '--identifier', IMAGE_IDENTIFIER,
                  '--requirements', '=designated => '+self._image_requirement(self.inputs['expected']), str(path))

    def verify_image(self, path, expected):
        from installer_signing_trust import _command, _verify_official_code
        requirement = self._image_requirement(expected)
        _verify_official_code(path, requirement, requirement, _command)

    def _notary(self, *arguments, timeout=600):
        return self._run('/usr/bin/xcrun', 'notarytool', *arguments, '--keychain-profile', NOTARY_PROFILE, timeout=timeout)

    def submit(self, path):
        value = json.loads(self._notary('submit', str(path), '--no-wait', '--output-format', 'json', timeout=7200))
        return value['id']

    def wait(self, identifier):
        try:
            value = json.loads(self._notary('wait', identifier, '--timeout', '2h', '--output-format', 'json',
                                            timeout=7500))
        except subprocess.CalledProcessError as error:
            _print_tool_failure(error)
            value = json.loads(self._notary('info', identifier, '--output-format', 'json'))
        return {'Accepted': 'accepted', 'Invalid': 'rejected', 'Rejected': 'rejected'}.get(value.get('status'))

    def log(self, identifier, destination):
        self._notary('log', identifier, str(destination))

    def staple(self, path):
        self._run('/usr/bin/xcrun', 'stapler', 'staple', str(path))

    def ticket(self, path):
        """Bind successful ticket validation to stable artifact bytes."""
        digest = measure(path)
        self._run('/usr/bin/xcrun', 'stapler', 'validate', str(path))
        _require(measure(path) == digest, 'The artifact changed during notarization ticket validation.')
        return digest

    def payload(self, path):
        """Verify the journal-projected mounted members and return the inventory approval digest."""
        from installer_image_build_inventory import verify_mounted_image
        from installer_release_image import _hdiutil
        verify_mounted_image(path, self.workspace, self._inventory(), _hdiutil)
        return self.inputs['imageInventorySha256']


def main(argv=None):
    original_mask=os.umask(0o022)
    try:
        return _run_command(argv)
    finally:
        os.umask(original_mask)


def _print_tool_failure(error):
    if not (sys.stderr.isatty() and isinstance(error, subprocess.CalledProcessError)
            and isinstance(error.cmd, (list, tuple))):
        return
    argv = tuple(error.cmd)
    diagnostic = error.stderr
    if argv[:2] == ('/usr/bin/xcrun', 'stapler'):
        diagnostic = diagnostic or error.stdout
    elif argv[:2] != ('/usr/bin/xcrun', 'notarytool') and not (
            argv[:1] == ('/usr/bin/codesign',) and '--sign' in argv):
        return
    if diagnostic:
        if isinstance(diagnostic, bytes):
            diagnostic = diagnostic.decode('utf-8', errors='replace')
        print(diagnostic.rstrip('\n'), file=sys.stderr)


def _run_command(argv):
    import argparse
    parser = argparse.ArgumentParser(description='Build, sign, notarize and verify the public zeroOS disk image.')
    parser.add_argument('--inputs', type=Path, required=True)
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parents[1]
    try:
        inputs = load_inputs(args.inputs.read_bytes())
        workspace = Path.home()/'zeroOS-release'/inputs['source']
        workspace.parent.mkdir(mode=0o700, exist_ok=True)
        workspace.mkdir(mode=0o700, exist_ok=True)
        from installer_owner_dependency_scan import private_folder
        private_folder(workspace.parent)
        private_folder(workspace)
        tools = AppleTools(root, inputs, workspace)
        release_204(workspace, Path.home()/'Downloads', inputs, tools)
    except NotBuilt as missing:
        print('Stopped: '+str(missing), file=sys.stderr)
        print('Finished stages are kept. This needs new code first: do not run the command again until the '
              'lead says this step is built.', file=sys.stderr)
        return 2
    except Stop as stop:
        print('Stopped: '+str(stop), file=sys.stderr)
        print('Finished stages are kept. Run the same command again to continue.', file=sys.stderr)
        return 2
    except Exception as error:  # Any other failure is also a hold (signing review S3).
        _print_tool_failure(error)
        print('Stopped: '+(str(error) or type(error).__name__), file=sys.stderr)
        print('Finished stages are kept. Run the same command again to continue.', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
