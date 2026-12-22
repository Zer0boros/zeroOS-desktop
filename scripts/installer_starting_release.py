"""Read-only verification of the signed description's starting installation."""

from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import stat
from typing import Optional, Tuple
from xml.parsers.expat import ExpatError

from desktop_release import validate_profile
from installer_release_description import DESCRIPTION_MEMBER, _parse, _verify_manifest, carried_member, decode
from installer_signing_trust import SigningDescriptor, read_manifest_signing, same_line
from installer_update_policy import _TARGET_PATTERNS, _matches
from login_binding import _read_bytes, _same_entry
import native_installation as installer
from release_preflight import installed_release


_MANIFEST_FIELDS = {
    'schema', 'layout', 'releaseID', 'frontendDigest', 'releaseProfile', 'installationProfile',
    'runtimeInventorySha256', 'apps', 'matchedManifestSha256', 'sourceBinding', 'signing',
    'keyHelper', 'cutover', 'releaseDescriptionSHA256',
}
_CUTOVER_DIGESTS = {'issuerCDHash': 40, 'issuerSHA256': 64, 'issuerProfileSHA256': 64}
_CONTROLLER_SOURCE = 'native/zeroos/ControllerRelease.swift'
_INVALID = 'The listed starting installation could not be verified.'
_NO_MANIFEST = 'The record of your installed version is missing. Nothing was changed.'


class StartRefusal(ValueError):
    pass


@dataclass(frozen=True)
class VerifiedStart:
    home: Path
    previous: Tuple[Optional[Path], str, str]
    source: str
    _raw: bytes
    _line: SigningDescriptor

    @property
    def manifest(self):
        """Return a fresh view of the bytes protected by the recorded digest."""
        return _parse(self._raw)


def _require_signing(expected, manifest):
    if (type(expected) is not SigningDescriptor or expected.kind != 'developer-id'
            or not same_line(expected, read_manifest_signing(manifest))):
        raise StartRefusal(_INVALID)


def _validate_official_helper_pin(pin, expected_signing):
    from installer_maintenance_engine import canonical
    from installer_official_helper_pin import _pin
    try:
        return _pin(canonical(pin), expected_signing)
    except (TypeError, ValueError, RecursionError):
        raise StartRefusal('The starting installation key helper cannot be verified.') from None


def _verify_official_helper(viewer, pin, expected_signing):
    from installer_official_helper_pin import verify_viewer_helper
    try:
        return verify_viewer_helper(viewer, pin, expected_signing)
    except ValueError:
        raise StartRefusal('The installed key helper cannot be verified.') from None


def _read_kept(home, digest):
    from installer_fresh import MAX_KEPT_MANIFEST, _fresh_fence_directory

    support = home/installer.SUPPORT
    try:
        with _fresh_fence_directory(support) as parent:
            folder = os.open('installer-starting', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            try:
                uid = os.getuid()
                observed = os.fstat(folder)
                if observed.st_uid != uid or stat.S_IMODE(observed.st_mode) != 0o700:
                    return None
                raw, _ = _read_bytes(folder, digest+'.json', uid, MAX_KEPT_MANIFEST)
                if (not _same_entry(parent, 'installer-starting', observed)
                        or not os.path.samestat(os.fstat(parent), support.lstat())):
                    return None
                return raw if sha256(raw).hexdigest() == digest else None
            finally:
                os.close(folder)
    except (OSError, ValueError, RuntimeError):
        return None


def _validate_layout(manifest):
    layout = manifest['installationProfile']
    source = manifest['sourceBinding']
    if (type(layout) is not dict or set(layout) != installer.LAYOUT_FIELDS | {'deployment'}
            or type(layout['schema']) is not int or layout['schema'] != 2
            or layout['layout'] != 'application-support'
            or layout['deployment'] != {'kind': 'current-account-retained', 'applications': '/Applications'}
            or layout['frontendDigest'] != manifest['frontendDigest']
            or type(source) is not dict
            or set(source) != {'productCommit', 'productTree', 'controllerSourceHashes'}
            or type(source['controllerSourceHashes']) is not dict
            or source['controllerSourceHashes'].get(_CONTROLLER_SOURCE) != layout['controllerReleaseSourceSha256']):
        raise StartRefusal(_INVALID)
    for field in ('frontendDigest', 'controllerReleaseSourceSha256', 'installationToolSha256'):
        installer.digest(layout[field])
    for pin, field in (('baseCommit', 'productCommit'), ('baseTree', 'productTree')):
        if layout[pin] != source[field] or not _matches(source[field], _TARGET_PATTERNS[field]):
            raise StartRefusal(_INVALID)


def _validate_manifest(manifest, expected_signing):
    if (type(manifest) is not dict or set(manifest) != _MANIFEST_FIELDS
            or type(manifest['schema']) is not int or manifest['schema'] != 3
            or manifest['layout'] != 'application-support' or type(manifest['apps']) is not dict
            or set(manifest['apps']) != set(installer.APPS)
            or any(type(rows) is not list for rows in manifest['apps'].values())):
        raise StartRefusal(_INVALID)
    _require_signing(expected_signing, manifest)
    profile = validate_profile(manifest['releaseProfile'])
    if (not installer.installable_profile(profile) or profile['schema'] != 3
            or profile['identity']['schema'] != 2
            or profile['frontendDigest'] != manifest['frontendDigest']
            or profile['releaseID'] != manifest['releaseID']):
        raise StartRefusal(_INVALID)
    for field in ('runtimeInventorySha256', 'matchedManifestSha256', 'releaseDescriptionSHA256'):
        installer.digest(manifest[field])
    cutover = manifest['cutover']
    if (type(cutover) is not dict or set(cutover) != set(_CUTOVER_DIGESTS)
            or any(not _matches(cutover[field], r'[0-9a-f]{'+str(size)+'}')
                   for field, size in _CUTOVER_DIGESTS.items())):
        raise StartRefusal(_INVALID)
    _validate_layout(manifest)
    pin = manifest['keyHelper']
    if (type(pin) is not dict or pin.get('identifier') != dict(expected_signing.identifiers)['helper']
            or not _matches(pin.get('sha256'), r'[0-9a-f]{64}')
            or not _matches(pin.get('cdhash'), r'[0-9a-f]{40}')):
        raise StartRefusal(_INVALID)
    _validate_official_helper_pin(pin, expected_signing)
    return pin['sha256']+':'+pin['cdhash']


def read_start(home, start, sealed_members, *, expected_signing=None):
    """Select exact predecessor bytes. Members and signing line come from the verified issuer."""
    try:
        if type(start) is not dict or type(sealed_members) is not dict:
            raise StartRefusal(_INVALID)
        description = decode(sealed_members.get(DESCRIPTION_MEMBER))
        listed = next((entry for entry in description['starts'] if entry == start), None)
        if listed is None:
            raise StartRefusal(_INVALID)
        if listed['manifest'] != 'mac-or-carried' or listed['adapter'] is not None:
            raise StartRefusal('This older version needs its verified transition installer.')
        home = installer.directory(home)
        digest = listed['manifestSHA256']
        raw = _read_kept(home, digest)
        source = 'kept'
        if raw is None:
            raw = sealed_members.get(carried_member(digest))
            if raw is None:
                raise StartRefusal(_NO_MANIFEST)
            source = 'carried'
        _verify_manifest(listed, raw)
        helper = _validate_manifest(_parse(raw), expected_signing)
        return VerifiedStart(home, (None, digest, helper), source, raw, expected_signing)
    except StartRefusal:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError):
        raise StartRefusal(_INVALID) from None


def verify_installed(home, applications, verified_start, *, expected_signing=None, volume=None):
    """Verify installed app pair, helper and runtime for an authenticated live start.

    ``volume`` (206, INST-206 follow-up): with the verified data volume, a mapped release (its pinned inventory
    names an AI runtime descriptor) is read with the Update path's own mapped verifier, so its runtime is
    checked byte for byte in its content-addressed placement instead of inside the release folder.
    """
    try:
        if (type(verified_start) is not VerifiedStart or verified_start.home != Path(home)
                or verified_start._line != expected_signing):
            raise StartRefusal(_INVALID)
        manifest = verified_start.manifest
        _require_signing(expected_signing, manifest)
        slots = installer.targets(applications, home, manifest['releaseID'])
        supported_runtime = slots['runtime']
        options = {}
        if volume is not None:
            from installer_apps_runtime import mapped_inventory, mapped_verifier
            if mapped_inventory(slots['inventory'], manifest.get('runtimeInventorySha256')):
                options['_mapped_verifier'] = mapped_verifier(Path(home)/installer.SUPPORT, slots, manifest,
                                                              verified_start.previous[1], volume)
        found, _, runtime = installed_release(home, applications, trusted=manifest, expected_signing=expected_signing,
                                              **options)
        if found['status'] != 'PASS' or found['releaseID'] != manifest['releaseID'] or runtime != supported_runtime:
            raise StartRefusal(_INVALID)
        _verify_official_helper(applications/'ZER0.app', manifest['keyHelper'], expected_signing)
        adapter = installer.regular(runtime/'scripts/native_installation.py')
        if installer.sha(adapter) != manifest['installationProfile']['installationToolSha256']:
            raise StartRefusal(_INVALID)
        return runtime
    except StartRefusal:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, ExpatError):
        # B4a: an altered installed Info.plist raises ExpatError, which is not a ValueError.
        raise StartRefusal(_INVALID) from None


def verify_absent_runtime(home, applications, verified_start, *, expected_signing, volume, settled_folders):
    """Check only the detached runtime and folders of an already authenticated settled tip.

    The caller owns the signed delivery, floor and terminal history proof and
    must keep the selection and installation locks for the separate admission.
    This observation never grants an Install offer or approval.
    """
    import identity_selection
    from desktop_release import verify_release

    try:
        if (type(verified_start) is not VerifiedStart or verified_start.home != Path(home)
                or verified_start._line != expected_signing):
            raise StartRefusal(_INVALID)
        manifest = verified_start.manifest
        _require_signing(expected_signing, manifest)
        slots = installer.targets(applications, home, manifest['releaseID'])
        application_root = slots['controller'].parent
        runtime = installer.directory(slots['runtime'])
        inventory = installer.regular(slots['inventory'])
        adapter = installer.regular(runtime/'scripts/native_installation.py')
        rooted = (runtime, inventory, adapter)
        identities = tuple(volume.identity_at(item) for item in rooted)
        expected_volume = settled_folders['applications'][0]
        if any(identity is None or identity[0] != expected_volume for identity in identities):
            raise StartRefusal(_INVALID)

        def verify_slots():
            if (volume.identity_at(application_root) != settled_folders['applications']
                    or any(volume.identity_at(slots[role]) is not None for role in ('controller','viewer'))):
                raise StartRefusal(_INVALID)

        def verify_runtime_pins():
            if (tuple(volume.identity_at(item) for item in rooted) != identities
                    or installer.sha(inventory) != manifest['runtimeInventorySha256']
                    or installer.sha(adapter) != manifest['installationProfile']['installationToolSha256']):
                raise StartRefusal(_INVALID)

        verify_slots()
        verify_runtime_pins()
        profile = manifest['releaseProfile']
        verify_release(runtime, inventory, profile=profile, context='post-use')
        if identity_selection.policy(runtime) != profile['identity']:
            raise StartRefusal(_INVALID)
        selected = identity_selection.select(runtime)
        for field, role in (('root','data'),('configurationDirectory','config')):
            if volume.identity_at(installer.directory(Path(selected[field]))) != settled_folders[role]:
                raise StartRefusal(_INVALID)
        verify_slots()
        verify_runtime_pins()
        return runtime
    except StartRefusal:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError):
        raise StartRefusal(_INVALID) from None
