"""Read the selected Model Library's format under the installed issuer's configuration lock."""
import json
import os
import stat

from backup_inventory import Identity, _open_absolute_directory, _read_regular
from installer_maintenance_engine import CutoverRefusal
from native_installation import _unique_manifest_object


# The 203 reader and the installed 204 reader both admit v1 for live use.
# Parsing a v2 envelope for diagnosis does not make v2 selectable by either release.
SUPPORTED_LIVE_VERSION = 1
_UNREADABLE = 'The installer could not verify the selected Model Library settings.'
_NEWER = 'This version of zeroOS can’t read the Model Library on this computer. Your files were kept.'


def _reject_json_constant(value):
    raise ValueError('Invalid JSON number.')


def selected_reader_version(manifest):
    """The authenticated target's release inventory determines which settings it can reopen."""
    profile = manifest.get('releaseProfile', {})
    build = profile.get('buildVersion', '')
    members = manifest.get('apps', {}).get('zeroOS.app', [])
    reader = 'Contents/Helpers/EnrollmentReader.app/Contents/MacOS/EnrollmentReader'
    if (isinstance(build, str) and build.isascii() and build.isdecimal() and len(build) <= 9
            and int(build) >= 69209 and any(row.get('path') == reader and row.get('type') == 'file'
                                            for row in members)):
        return 2
    return SUPPORTED_LIVE_VERSION


def require_readable_store(config, locks, supported_version=SUPPORTED_LIVE_VERSION):
    name = 'model-library.json'
    lock = 'identity-maintenance.lock'
    try:
        directory = _open_absolute_directory(config)
        try:
            def check_directory():
                observed = os.fstat(directory)
                if (observed.st_uid != os.getuid() or observed.st_mode & 0o022
                        or not os.path.samestat(observed, config.lstat())
                        or not os.path.samestat(os.fstat(locks[config/lock]),
                                                os.stat(lock, dir_fd=directory, follow_symlinks=False))):
                    raise CutoverRefusal(_UNREADABLE)

            check_directory()
            def current():
                try:
                    return os.stat(name, dir_fd=directory, follow_symlinks=False)
                except FileNotFoundError:
                    return None
            before = current()
            if before is not None:
                if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid()
                        or before.st_mode & 0o022 or before.st_nlink != 1):
                    raise CutoverRefusal(_UNREADABLE)
                raw = _read_regular(directory, name, Identity.from_stat(before), limit=2*1024*1024)
                row = json.loads(raw.decode('utf-8-sig'), object_pairs_hook=_unique_manifest_object,
                                 parse_constant=_reject_json_constant)
                version = row.get('version') if isinstance(row, dict) else None
                if (type(version) not in (int, float) or not 1 <= version <= 2**53-1
                        or isinstance(version, float) and not version.is_integer()):
                    raise CutoverRefusal(_UNREADABLE)
                if version > supported_version:
                    raise CutoverRefusal(_NEWER)
            after = current()
            if ((before is None) != (after is None)
                    or before is not None and Identity.from_stat(before) != Identity.from_stat(after)):
                raise CutoverRefusal(_UNREADABLE)
            check_directory()
        finally:
            os.close(directory)
    except CutoverRefusal:
        raise
    except (OSError, ValueError, RuntimeError, TypeError, KeyError) as error:
        raise CutoverRefusal(_UNREADABLE) from error
