"""Read the closed engine-1 release description and verify its carried manifest bytes."""

from hashlib import sha256
import json
from pathlib import Path

from installer_issuer_runtime import ISSUER_APP
from installer_update_policy import _TARGET_PATTERNS, _encoded, _matches

DESCRIPTION_MEMBER = 'installer-release-description-v1.json'
DESCRIPTION_RESOURCE = Path(ISSUER_APP)/'Contents/Resources'/DESCRIPTION_MEMBER
DESCRIPTION_LIMIT = 16*1024
_MANIFEST_LIMIT = 4*1024*1024
_DIGEST = r'[0-9a-f]{64}'
_KEYS = {'format', 'version', 'engine', 'target', 'appsPayloadSha256', 'starts', 'steps'}
_PROFILE_FIELDS = ('buildVersion', 'productCommit', 'productTree')
_START_KEYS = {*_PROFILE_FIELDS, 'manifestSHA256', 'manifest', 'adapter'}


class DescriptionRefusal(ValueError):
    pass


def _invalid():
    return DescriptionRefusal('Invalid installer release description.')


def _invalid_carried():
    return DescriptionRefusal('The carried starting manifest could not be verified.')


def _not_json(_constant):
    raise ValueError('Non-JSON constant')


def _unique_object(pairs):
    value = {}
    for key, member in pairs:
        if key in value:
            raise ValueError('Repeated JSON field')
        value[key] = member
    return value


def _parse(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_object, parse_constant=_not_json)


def read_resource(package):
    """Return bounded bundle bytes, or None when the optional resource is absent."""
    from installer_launcher_handoff import immutable_input

    path = Path(package).absolute()/DESCRIPTION_RESOURCE
    try:
        try:
            path.lstat()
        except FileNotFoundError:
            return None
        # Bundle signature and package/member pins authenticate these bytes, not the
        # downloader's UID. Read-only mounted files need not be owned by this login.
        return immutable_input(path, limit=DESCRIPTION_LIMIT, require_owner=False)
    except (OSError, ValueError, RuntimeError):
        raise DescriptionRefusal('The installer release description could not be read.') from None


def decode(raw):
    """Decode canonical JSON. The list sorts strictly by lowercase manifest SHA-256."""
    if type(raw) is not bytes or not 0 < len(raw) <= DESCRIPTION_LIMIT:
        raise _invalid()
    try:
        value = _parse(raw)
        canonical = _encoded(value)
    except (ValueError, RecursionError):
        raise _invalid() from None
    if (canonical != raw or type(value) is not dict or set(value) != _KEYS
            or value['format'] != 'zeroos-release-description'
            or type(value['version']) is not int or value['version'] < 1
            or type(value['engine']) is not int or value['engine'] < 1):
        raise _invalid()
    if value['version'] != 1:
        raise DescriptionRefusal("This computer's zeroOS was set up by a newer installer. Use that installer or a newer one.")
    if type(value['steps']) is not list:
        raise _invalid()
    if value['engine'] > 1 or value['steps']:
        raise DescriptionRefusal('This update needs a newer installer.')

    target = value['target']
    if (type(target) is not dict or set(target) != set(_TARGET_PATTERNS)
            or any(not _matches(target[key], pattern) for key, pattern in _TARGET_PATTERNS.items())
            or not _matches(value['appsPayloadSha256'], _DIGEST)
            or type(value['starts']) is not list or len(value['starts']) > 64):
        raise _invalid()

    prior_digest = ''
    saw_private = False
    for start in value['starts']:
        if (type(start) is not dict or set(start) != _START_KEYS
                or any(not _matches(start[key], _TARGET_PATTERNS[key]) for key in _PROFILE_FIELDS)
                or not _matches(start['manifestSHA256'], _DIGEST)
                or start['manifestSHA256'] <= prior_digest
                or int(start['buildVersion']) >= int(target['buildVersion'])):
            raise _invalid()
        if start['buildVersion'] == '69203':
            if saw_private or start['manifest'] != 'mac' or start['adapter'] != 'local-69203-v1':
                raise _invalid()
            saw_private = True
        elif start['manifest'] != 'mac-or-carried' or start['adapter'] is not None:
            raise _invalid()
        prior_digest = start['manifestSHA256']
    return value


def clean_install_description(manifest, apps_payload_sha256):
    """Canonical bytes of the clean-install-only form for one target release.

    Zero starts: this installer admits no Update and carries no starting manifest.
    A later release lists this one as its start (L131: 204 is clean install only).
    """
    from installer_update_policy import _target
    try:
        target = _target(manifest['releaseProfile'], manifest['runtimeInventorySha256'],
                         manifest['matchedManifestSha256'])
    except (KeyError, TypeError):
        raise _invalid() from None
    value = {'format': 'zeroos-release-description', 'version': 1, 'engine': 1, 'target': target,
             'appsPayloadSha256': apps_payload_sha256, 'starts': [], 'steps': []}
    try:
        raw = _encoded(value)
    except (TypeError, ValueError):
        raise _invalid() from None
    if decode(raw) != value:
        raise _invalid()
    return raw


def carried_member(digest):
    """The only sealed member name for a given manifest digest."""
    if not _matches(digest, _DIGEST):
        raise _invalid_carried()
    return f'starting-manifests/{digest}.json'


def _verify_manifest(start, raw):
    if (type(raw) is not bytes or not 0 < len(raw) <= _MANIFEST_LIMIT
            or sha256(raw).hexdigest() != start['manifestSHA256']):
        raise _invalid_carried()
    try:
        manifest = _parse(raw)
    except (ValueError, RecursionError):
        raise _invalid_carried() from None
    profile = manifest.get('releaseProfile') if type(manifest) is dict else None
    if type(profile) is not dict or any(profile.get(key) != start[key] for key in _PROFILE_FIELDS):
        raise _invalid_carried()
    identity = profile.get('identity')
    helper = manifest.get('keyHelper')
    if ('localSigning' in manifest or (type(identity) is dict and identity.keys() & {'account', 'uid', 'home'})
            or (type(helper) is dict and 'certificateSHA1' in helper)):
        raise _invalid_carried()


def verify_carried(description, members):
    """Verify all manifests declared by a decoded description against sealed members."""
    declared = {carried_member(start['manifestSHA256']): start for start in description['starts']
                if start['manifest'] == 'mac-or-carried'}
    if type(members) is not dict or members.keys() != declared.keys():
        raise _invalid_carried()
    for name, start in declared.items():
        _verify_manifest(start, members[name])
