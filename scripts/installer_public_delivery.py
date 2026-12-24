"""Issuer-side selection of the manifest bytes named by the signed public carrier."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import stat
import pwd
from types import MappingProxyType
import plistlib
import re

from doctor_ready import process_identity
import installer_public_signing as public_signing
from installer_finder_delivery import CARRIER, verify_public_carrier
from installer_issuer_runtime import ISSUER_APP, ISSUER_EXECUTABLE, ISSUER_ID
from installer_issuer_profile import verify_public_issuer
from installer_maintenance_peer import self_cdhash
from installer_release_description import DESCRIPTION_MEMBER, _parse, decode, verify_carried
from installer_signing_trust import parse_build_version, verify_official_artifact
from installer_starting_release import _validate_manifest
from installer_update_policy import _target_matches
import native_installation as installation
from installer_launcher_handoff import immutable_input
from installer_signing_trust import SigningTrustError


_OUTER = 'Install zeroOS.app'
_INSTALLER = Path('Contents/Resources/Installer')
_ISSUER = _INSTALLER/'payload'/ISSUER_APP/ISSUER_EXECUTABLE
_UNVERIFIED = 'The public installer delivery could not be verified.'
_MANIFEST_LIMIT = 4*1024*1024


class _DeliveryCustody(ExitStack):
    """Recheck the original handles at admission and again before releasing custody."""
    def __init__(self):
        super().__init__()
        self._checks = []
        self._active = True

    def bind(self, check):
        check()
        self._checks.append(check)
        self.callback(check)

    def check_current(self):
        if not self._active:
            raise SigningTrustError(_UNVERIFIED)
        for check in self._checks:
            check()

    def __exit__(self, *exc):
        try:
            return super().__exit__(*exc)
        finally:
            self._active = False


@dataclass(frozen=True)
class _HeldDelivery:
    raw: bytes
    entry: Path
    executable_fd: int
    issuer_fd: int
    package: Path
    signing: object
    held: ExitStack
    package_fd: int
    outer_fd: int
    check_current: object


def _metadata(info):
    return (info.st_mode, info.st_uid, info.st_gid, info.st_nlink, info.st_size,
            info.st_mtime_ns, info.st_ctime_ns)


def _pin(stack, parent, name, *, directory, sealed=True):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
    if directory:
        flags |= os.O_DIRECTORY
    fd = os.open(name, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    observed = os.fstat(fd)
    if sealed and (observed.st_uid not in (0, os.getuid()) or observed.st_mode & 0o022):
        raise SigningTrustError(_UNVERIFIED)
    if not directory and (not stat.S_ISREG(observed.st_mode) or observed.st_nlink != 1):
        raise SigningTrustError(_UNVERIFIED)

    def verify():
        named = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not os.path.samestat(named, observed) or (sealed and _metadata(named) != _metadata(observed)):
            raise SigningTrustError(_UNVERIFIED)

    if isinstance(stack, _DeliveryCustody):
        stack.bind(verify)
    else:
        verify()
        stack.callback(verify)
    return fd


@contextmanager
def _held_delivery(official_signing):
    """Keep the resolved outer layout and its observed files open through the caller's checks."""
    try:
        expected = public_signing.require_running_issuer(official_signing)
        process = process_identity(os.getpid())
        if type(process.get('executable')) is not str:
            raise SigningTrustError(_UNVERIFIED)
        entry = Path(process['executable'])
        suffix = (_OUTER, *_ISSUER.parts)
        if (not entry.is_absolute() or entry.parts[-len(suffix):] != suffix
                or '..' in entry.parts or process['uid'] != os.getuid()):
            raise SigningTrustError(_UNVERIFIED)
        outer = entry.parents[len(_ISSUER.parts) - 1]
        with _DeliveryCustody() as held:
            parent = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
            held.callback(os.close, parent)
            for name in outer.parent.parts[1:]:
                # A verified volume may be mounted under an arbitrary parent.
                # Pin ancestor identities without imposing package modes on it.
                parent = _pin(held, parent, name, directory=True, sealed=False)
            root = _pin(held, parent, _OUTER, directory=True)
            installer = root
            for name in _INSTALLER.parts:
                installer = _pin(held, installer, name, directory=True)
            package = _pin(held, installer, 'payload', directory=True)
            issuer_app = _pin(held, package, ISSUER_APP, directory=True)
            current = issuer_app
            for name in ISSUER_EXECUTABLE.parent.parts:
                current = _pin(held, current, name, directory=True)
            executable = _pin(held, current, ISSUER_EXECUTABLE.name, directory=False)
            if not os.fstat(executable).st_mode & 0o111:
                raise SigningTrustError(_UNVERIFIED)
            manifest_name = 'installation-package.json'
            manifest = _pin(held, package, manifest_name, directory=False)
            carrier = _pin(held, installer, CARRIER, directory=True)
            contents = _pin(held, carrier, 'Contents', directory=True)
            plist_fd = _pin(held, contents, 'Info.plist', directory=False)

            location = outer/_INSTALLER
            verify_official_artifact(expected, expected, 'outer', outer)
            pin = verify_public_carrier(location/CARRIER, expected, own_role='issuer',
                                        verify_running_signature=public_signing._native_issuer_team,
                                        held_info=os.pread(plist_fd, 4097, 0))
            named = immutable_input(location/'payload'/manifest_name, limit=_MANIFEST_LIMIT, require_owner=False)
            # Signing and the existing immutable-input owner observe a name.
            # Return only bytes from the same manifest we held before signing.
            raw = os.pread(manifest, len(named) + 1, 0)
            if raw != named or sha256(raw).hexdigest() != pin or process_identity(os.getpid()) != process:
                raise SigningTrustError(_UNVERIFIED)
            def same_issuer():
                if process_identity(os.getpid()) != process:
                    raise SigningTrustError(_UNVERIFIED)
            held.bind(same_issuer)
            yield _HeldDelivery(raw, entry, executable, issuer_app, location/'payload', expected, held,
                                package, root, held.check_current)
    except (OSError, ValueError, KeyError, TypeError, RecursionError, plistlib.InvalidFileException):
        raise SigningTrustError(_UNVERIFIED) from None


def _held_digest(fd, limit):
    size = os.fstat(fd).st_size
    if not 0 < size <= limit:
        raise SigningTrustError(_UNVERIFIED)
    digest = sha256()
    offset = 0
    while offset < size:
        block = os.pread(fd, min(size-offset, 128*1024), offset)
        if not block:
            raise SigningTrustError(_UNVERIFIED)
        digest.update(block)
        offset += len(block)
    if os.pread(fd, 1, size):
        raise SigningTrustError(_UNVERIFIED)
    return digest.hexdigest()


def _bound_issuer(held_delivery, sealed_members):
    manifest = _parse(held_delivery.raw)
    if type(manifest) is not dict or installation.encoded(manifest) != held_delivery.raw:
        raise SigningTrustError(_UNVERIFIED)
    helper = _validate_manifest(manifest, held_delivery.signing)
    # The generated Python entry reads these members from its own frozen ZIP.
    # This target is independent of the product version in the outer package.
    frozen = sealed_members[DESCRIPTION_MEMBER]
    description = decode(frozen)
    installation.verify_release_description_pin(manifest, frozen)
    if not _target_matches(description, manifest):
        raise SigningTrustError(_UNVERIFIED)
    verify_carried(description, {name: data for name, data in sealed_members.items() if name != DESCRIPTION_MEMBER})

    held = held_delivery.held
    contents = _pin(held, held_delivery.issuer_fd, 'Contents', directory=True)
    resources = _pin(held, contents, 'Resources', directory=True)
    mirror = _pin(held, resources, DESCRIPTION_MEMBER, directory=False)
    if os.pread(mirror, len(frozen)+1, 0) != frozen:
        raise SigningTrustError(_UNVERIFIED)
    info_fd = _pin(held, contents, 'Info.plist', directory=False)
    version = plistlib.loads(os.pread(info_fd, 8193, 0))['CFBundleVersion']
    engine = parse_build_version(version)
    if engine < 2:
        raise SigningTrustError(_UNVERIFIED)
    cutover = manifest['cutover']
    exe_pin = _held_digest(held_delivery.executable_fd, 64*1024*1024)
    profile = _pin(held, contents, 'embedded.provisionprofile', directory=False)
    if (exe_pin != cutover['issuerSHA256'] or self_cdhash(hardened=True) != cutover['issuerCDHash']
            or _held_digest(profile, 4*1024*1024) != cutover['issuerProfileSHA256']):
        raise SigningTrustError(_UNVERIFIED)
    verify_public_issuer(held_delivery.entry, held_delivery.signing, cutover['issuerProfileSHA256'], own_role='issuer',
                         verify_running_signature=public_signing._native_issuer_team,
                         observed_identity=(version, cutover['issuerCDHash']))
    actual = {'identifier': ISSUER_ID, 'role': 'issuer', 'team': held_delivery.signing.team,
              'engine': engine, 'executableSHA256': exe_pin}
    return manifest, (held_delivery.package, sha256(held_delivery.raw).hexdigest(), helper), actual


def read_issuer_delivery_manifest(official_signing, *, sealed_members, driver, volume, key, reference):
    """Read an enrolled Update target under its install lock. No public dispatch calls this seam.

    The issuer entry supplies its frozen descriptor/members. The enrolled coordinator owns the
    driver, volume and authenticated installation record. Fresh has a separate admission proof.
    """
    try:
        # L89 supplies the history owner; an incomplete installer closure stays closed.
        from installer_floor_admission import selected_floor
    except ImportError:
        raise SigningTrustError(_UNVERIFIED) from None
    with driver.require_custody(), _held_delivery(official_signing) as observed:
        manifest, package, running = _bound_issuer(observed, sealed_members)
        if (driver.request.action != 'update' or driver.request.incoming != package
                or driver.incoming != manifest or driver.expected_signing != observed.signing):
            raise SigningTrustError(_UNVERIFIED)
        installation.verify_description_start(sealed_members, driver.request.previous[1], driver.prior)
        floor_pin = selected_floor(driver, volume, key, reference, lambda: dict(running))
        if type(floor_pin) is not str or not re.fullmatch(r'[0-9a-f]{64}', floor_pin):
            raise SigningTrustError(_UNVERIFIED)
        return observed.raw

def _console_uid():
    return os.stat('/dev/console', follow_symlinks=False).st_uid


def _account_home():
    uid = os.getuid()
    account = pwd.getpwuid(uid)
    home = Path(account.pw_dir)
    if (uid == 0 or uid != os.geteuid() or account.pw_uid != uid or uid != _console_uid()
            or not home.is_absolute() or home == Path('/') or '..' in home.parts):
        raise SigningTrustError(_UNVERIFIED)
    return home


def _system_directory(custody, path, volume, *, owner=None):
    parent = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    custody.callback(os.close, parent)
    for name in path.parts[1:]:
        parent = _pin(custody, parent, name, directory=True, sealed=False)
    identity = volume.identity(parent)
    def recheck():
        current = os.fstat(parent)
        if (not os.path.samestat(current, path.lstat()) or volume.identity(parent) != identity
                or owner is not None and (current.st_uid != owner or current.st_mode & 0o022)):
            raise SigningTrustError(_UNVERIFIED)
    custody.bind(recheck)
    return parent


def _read_only(held):
    return bool(os.fstatvfs(held.package_fd).f_flag & os.ST_RDONLY)


@contextmanager
def verified_enrolled_delivery(official_signing, sealed_members, volume, *, fresh_only=False):
    from installer_official_package import verify_held_package
    from installer_production_issuer import _AuthenticatedEnrolledDelivery
    with _held_delivery(official_signing) as held:
        admitted_stamps = []
        remember_stamp = admitted_stamps.append if _read_only(held) else None
        _, package, running = verify_held_package(held, sealed_members, remember_stamp=remember_stamp,
                                                   fresh_only=fresh_only)
        home, applications = _account_home(), Path('/Applications')
        _system_directory(held.held, home, volume, owner=os.getuid())
        apps_fd = _system_directory(held.held, applications, volume)
        def same_account():
            if _account_home() != home:
                raise SigningTrustError(_UNVERIFIED)
        held.held.bind(same_account)
        delivery = object.__new__(_AuthenticatedEnrolledDelivery)
        delivery._held = held
        delivery.applications_fd = apps_fd
        delivery.package, delivery.home, delivery.applications = package, home, applications
        delivery.signing = held.signing
        delivery.sealed_members = MappingProxyType(dict(sealed_members))
        delivery.issuer = MappingProxyType(dict(running))
        delivery._admission_stamp = admitted_stamps[0] if admitted_stamps and _read_only(held) else None
        if fresh_only and admitted_stamps and delivery._admission_stamp is None:
            raise SigningTrustError(_UNVERIFIED)
        try:
            yield delivery
        finally:
            delivery._held = None

def require_presenter(delivery):
    """Match the running native parent to the held signed outer app before admitting an action."""
    import ctypes
    from installer_maintenance_engine import CutoverRefusal
    held = delivery._held
    delivery._check_live()
    with ExitStack() as stack:
        contents = _pin(stack, held.outer_fd, 'Contents', directory=True)
        info = _pin(stack, contents, 'Info.plist', directory=False)
        plist = plistlib.loads(os.pread(info, 65537, 0))
        name = plist.get('CFBundleExecutable')
        outer_id = dict(delivery.signing.identifiers)['outer']
        if (plist.get('CFBundleIdentifier') != outer_id or type(name) is not str
                or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,99}', name)):
            raise CutoverRefusal(_UNVERIFIED)
        macos = _pin(stack, contents, 'MacOS', directory=True)
        leaf = _pin(stack, macos, name, directory=False)
        peer = os.getppid()
        presenter_process = process_identity(peer)
        outer = held.entry.parents[len(_ISSUER.parts)-1]
        if (presenter_process.get('uid') != os.getuid() or presenter_process.get('executable') != str(outer/'Contents/MacOS'/name)):
            raise CutoverRefusal(_UNVERIFIED)
        native = ctypes.CDLL(None).zeroos_installer_parent_presenter
        native.argtypes = [ctypes.c_int, ctypes.c_int]
        native.restype = ctypes.c_int
        if native(peer, leaf) != 1 or os.getppid() != peer or process_identity(peer) != presenter_process:
            raise CutoverRefusal(_UNVERIFIED)
