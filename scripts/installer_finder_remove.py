"""The one Finder Remove scope: household-data blockers and the approval digest D.

Gate docs/architecture-gates/2026-12-07-205-installer-remove.md §4.4 and §4.5. Check computes D read-only;
the Remove route recomputes it under the Finder mutex before approval code 4 and again under both locks.
Every function here only reads. A present blocker refuses; nothing is removed.
"""
from hashlib import sha256
import os
import re
import stat

from installer_maintenance_engine import canonical

DOMAIN = 'zeroos/finder-remove/v1'
KINDS = ('leftover-runtime', 'setup-interrupted')
SCOPE = re.compile('[0-9a-f]{64}')
LOCK = 'installation.lock'
LAUNCH_AGENT = 'Library/LaunchAgents/local.zeroos.private-dns.plist'
ASIDE_PREFIX = 'zeroos-qualification.pre-rb3-'
REFUSED = 'zeroOS data or another zeroOS installation is on this computer. Nothing was removed.'
_FOLDER = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


class RemoveRefusal(ValueError):
    pass


def _present(path):
    return os.path.lexists(path)  # A dangling link counts.


def household_blockers(home, applications, workspace, *, exempt=None):
    """Refuse when any household-data signal of §4.4 is present (both kinds, at every step).

    ``exempt`` is only the X2 fence's own policy workspace, which the caller proved inventory-exact or
    Setup-shaped under the same custody. Support-folder signals are refused by the callers' closed lists.
    """
    from native_installation import APPS
    names = {workspace, 'zeroos-qualification', '.zeroos', 'ZeroOS'} - {exempt}
    if (any(_present(home/name) for name in names) or _present(home/LAUNCH_AGENT)
            or any(name.startswith(ASIDE_PREFIX) for name in os.listdir(home))
            or any(_present(applications/app) for app in APPS)
            or any(name.startswith('.zeroos-stage-') for name in os.listdir(applications))):
        raise RemoveRefusal(REFUSED)


def support_scope(support, volume, volume_uuid):
    """The held support folder's [volume UUID, file ID] and its sorted names, without installation.lock."""
    fd = os.open(support, _FOLDER)
    try:
        info = os.fstat(fd)
        identity = list(volume.identity(fd))
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022
                or len(identity) != 2 or identity[0] != volume_uuid
                or not os.path.samestat(info, os.lstat(support))):
            raise RemoveRefusal('The installer folder could not be verified. Nothing was removed.')
        return identity, sorted(name for name in os.listdir(fd) if name != LOCK)
    finally:
        os.close(fd)


def scope_digest(kind, uid, volume_uuid, package, support_identity, support_names, items):
    """D of §4.5: identities are [volume UUID, file ID]; no device number and no time."""
    if kind not in KINDS:
        raise RemoveRefusal('Unknown removal.')
    return sha256(canonical({
        'domain': DOMAIN, 'kind': kind, 'uid': uid, 'volumeUUID': volume_uuid,
        'manifest': package[1], 'helper': package[2], 'support': list(support_identity),
        'supportNames': sorted(name for name in support_names if name != LOCK), 'items': items,
    })).hexdigest()


def checked_scope(value):
    if type(value) is not str or SCOPE.fullmatch(value) is None:
        raise RemoveRefusal('The removal scope is malformed.')
    return value
