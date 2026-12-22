"""One-off D-A precursor for the 69203 bridge. Never imported by steady-state code."""
from hashlib import sha256
import json
import os
from pathlib import Path
import stat

from installer_fresh import MAX_KEPT_MANIFEST, _fresh_fence_directory, write_kept_manifest
from installer_launcher_handoff import immutable_input
from installer_release_description import decode
from login_binding import _read_bytes, _same_entry
from native_installation import SUPPORT
from qualification import actual_account


PRIVATE_69203_SHA256 = '95843ed0298af15237157f86282a35297bc8e95d51e7f0dd22621c8aa090e73f'


def _synced_existing(support, pin):
    """Only absence permits reading the source; an unsafe existing copy stops the attempt."""
    with _fresh_fence_directory(support) as parent:
        try:
            folder = os.open('installer-starting', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        except FileNotFoundError:
            return None
        try:
            observed = os.fstat(folder)
            uid = os.getuid()
            if observed.st_uid != uid or stat.S_IMODE(observed.st_mode) != 0o700:
                raise ValueError('The kept manifest folder is unavailable.')
            # The last attempt may have stopped before syncing the new folder
            # or immediately after the final rename. Confirm both directory entries.
            os.fsync(parent)
            os.fsync(folder)
            try:
                raw, _ = _read_bytes(folder, pin+'.json', uid, MAX_KEPT_MANIFEST)
            except FileNotFoundError:
                return None
            if (not _same_entry(parent, 'installer-starting', observed)
                    or not os.path.samestat(os.fstat(parent), support.lstat())):
                raise ValueError('The kept manifest location changed.')
            return raw
        finally:
            os.close(folder)


def prepare_start_copy(source, verified_description):
    """Copy the exact 69203 manifest under the current login.

    The caller supplies the description from the already verified 69204 issuer.
    A kept copy never authorizes an update. This function has no public dispatch.
    """
    description = decode(verified_description)
    rows = [start for start in description['starts'] if start['manifestSHA256'] == PRIVATE_69203_SHA256]
    if (description['target']['buildVersion'] != '69204' or len(rows) != 1
            or rows[0]['manifest'] != 'mac' or rows[0]['adapter'] != 'local-69203-v1'):
        raise ValueError('This installer does not list the supported one-time starting release.')
    start = rows[0]
    pin = start['manifestSHA256']
    try:
        support = Path(actual_account()['home'])/SUPPORT
        existing = _synced_existing(support, pin)
        raw = immutable_input(Path(source).absolute(), limit=MAX_KEPT_MANIFEST) if existing is None else existing
        if sha256(raw).hexdigest() != pin:
            raise ValueError('The starting manifest differs from the verified release description.')
        profile = json.loads(raw)['releaseProfile']
        if any(profile.get(key) != start[key] for key in ('buildVersion', 'productCommit', 'productTree')):
            raise ValueError('The starting manifest does not describe the listed build.')
        if existing is None:
            write_kept_manifest(support, pin, raw)
        return pin
    except OSError:
        raise ValueError('The starting manifest or its storage is unavailable.') from None
