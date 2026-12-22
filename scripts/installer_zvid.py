"""Read-only verification for the Owner-transferred Studio zVid package."""
from contextlib import contextmanager
from datetime import date
import hashlib
import os
import platform
from pathlib import Path
import plistlib
import re
import stat
import subprocess

from rollback_kit import inventory_digest


ZVID_APP = 'zVid.app'
ZVID_VERSION = '0.2.6'
ZVID_BUILD = '20261112.2004'
ZVID_IDENTIFIER = 'local.projectzero.zvid'
ZVID_MINIMUM_MACOS = (27, 2)

# Both independent local copies matched. The ad-hoc signature checks integrity
# but does not establish provenance. Only these exact reviewed bytes qualify.
ZVID_PIN = {
    'schema': 1,
    'identifier': ZVID_IDENTIFIER,
    'version': ZVID_VERSION,
    'build': ZVID_BUILD,
    'inventorySha256': 'b055a11fc762c30855618509eb87fa6624351f7bc1f1ddc742eed447af0f84c8',
    'entries': 1369,
    'regularBytes': 148860430,
}

_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


class ZVidError(ValueError):
    """A bounded diagnostic suitable for an installer report."""


class ZVidInstallRefusal(ZVidError):
    """Fixed guidance for leaving the current app in place."""


def parse_zvid_release(version, build):
    """Parse the ASCII marketing version and the local build date and time."""
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]{1,4}(?:\.[0-9]{1,4}){2}', version):
        raise ZVidError('The zVid version is unreadable.')
    if not isinstance(build, str) or not re.fullmatch(r'[0-9]{8}\.[0-9]{4}', build):
        raise ZVidError('The zVid build number is unreadable.')
    try:
        date(int(build[:4]), int(build[4:6]), int(build[6:8]))
    except ValueError:
        raise ZVidError('The zVid build date is invalid.') from None
    if int(build[9:11]) > 23 or int(build[11:13]) > 59:
        raise ZVidError('The zVid build time is invalid.')
    return tuple(map(int, version.split('.'))), tuple(map(int, build.split('.')))


@contextmanager
def _bundle(bundle):
    path = Path(bundle).absolute()
    if path.name != ZVID_APP or path.resolve(strict=True) != path:
        raise ZVidError('Choose a real zVid application bundle.')
    fd = os.open(path, _DIRECTORY)
    try:
        yield path, fd
        if not os.path.samestat(os.fstat(fd), path.lstat()) or path.resolve(strict=True) != path:
            raise ZVidError('The zVid application moved during verification.')
    finally:
        os.close(fd)


def _file(parent_fd, name, expected):
    if expected.st_nlink != 1 or not stat.S_ISREG(expected.st_mode):
        raise ZVidError('The zVid bundle contains an unexpected file.')
    fd = os.open(name, _FILE, dir_fd=parent_fd)
    found = os.fstat(fd)
    if not os.path.samestat(expected, found) or found.st_nlink != 1:
        os.close(fd)
        raise ZVidError('The zVid bundle contains an unexpected file.')
    return os.fdopen(fd, 'rb')


def _version(bundle_fd):
    contents = os.open('Contents', _DIRECTORY, dir_fd=bundle_fd)
    try:
        info = os.stat('Info.plist', dir_fd=contents, follow_symlinks=False)
        with _file(contents, 'Info.plist', info) as handle:
            data = handle.read(64 * 1024 + 1)
    finally:
        os.close(contents)
    if len(data) > 64 * 1024:
        raise ZVidError('The zVid application metadata exceeds its expected size.')
    info = plistlib.loads(data)
    if (not isinstance(info, dict) or info.get('CFBundleIdentifier') != ZVID_IDENTIFIER
            or info.get('CFBundleExecutable') != 'zVid'):
        raise ZVidError('The application is not zVid.')
    version, build = info.get('CFBundleShortVersionString'), info.get('CFBundleVersion')
    _, parsed_build = parse_zvid_release(version, build)
    return version, build, parsed_build


def read_zvid_build(bundle):
    """Read version metadata for ordering only. This does not grant install authority."""
    try:
        with _bundle(bundle) as (_, fd):
            return _version(fd)
    except ZVidError:
        raise
    except (OSError, ValueError, TypeError):
        raise ZVidError('The zVid application version could not be read.') from None


def _inventory(bundle_fd, *, max_entries, max_bytes):
    entries = []
    bytes_left = max_bytes
    device = os.fstat(bundle_fd).st_dev

    def visit(parent_fd, name, relative, depth):
        nonlocal bytes_left
        if len(entries) >= max_entries or depth > 64:
            raise ZVidError('The zVid bundle has unexpected entries.')
        item = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        if item.st_dev != device:
            raise ZVidError('The zVid bundle crosses a volume boundary.')
        row = {'path': relative, 'mode': stat.S_IMODE(item.st_mode)}
        entries.append(row)
        if stat.S_ISDIR(item.st_mode):
            row.update(type='directory', bytes=0)
            directory = os.open(name, _DIRECTORY, dir_fd=parent_fd)
            try:
                if not os.path.samestat(item, os.fstat(directory)):
                    raise ZVidError('The zVid bundle changed during verification.')
                with os.scandir(directory) as contents:
                    for entry in contents:
                        child = entry.name if relative == '.' else f'{relative}/{entry.name}'
                        visit(directory, entry.name, child, depth + 1)
            finally:
                os.close(directory)
        elif stat.S_ISREG(item.st_mode):
            bytes_left -= item.st_size
            if bytes_left < 0:
                raise ZVidError('The zVid bundle exceeds its expected size.')
            digest = hashlib.sha256()
            remaining = item.st_size
            with _file(parent_fd, name, item) as handle:
                while remaining:
                    chunk = handle.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ZVidError('A zVid file changed during verification.')
                    remaining -= len(chunk)
                    digest.update(chunk)
                after = os.fstat(handle.fileno())
                if (handle.read(1) or after.st_nlink != 1 or after.st_mode != item.st_mode
                        or after.st_ctime_ns != item.st_ctime_ns or after.st_mtime_ns != item.st_mtime_ns):
                    raise ZVidError('A zVid file changed during verification.')
            row.update(type='file', bytes=item.st_size, sha256=digest.hexdigest())
        elif stat.S_ISLNK(item.st_mode):
            # No candidate link is used to read a file. Record its target for
            # containment and fingerprint checks before checking the signature.
            target = os.readlink(name, dir_fd=parent_fd)
            target_bytes = os.fsencode(target)
            row.update(type='symlink', target=target, bytes=len(target_bytes),
                       sha256=hashlib.sha256(target_bytes).hexdigest())
        else:
            raise ZVidError('The zVid bundle contains an unexpected file.')

    visit(bundle_fd, '.', '.', 0)
    return sorted(entries, key=lambda entry: entry['path']), max_bytes - bytes_left


def _verify(bundle, pin):
    try:
        with _bundle(bundle) as (path, fd):
            max_entries = pin['entries'] if pin else 8192
            max_bytes = pin['regularBytes'] if pin else 512 * 1024 * 1024
            entries, regular_bytes = _inventory(fd, max_entries=max_entries, max_bytes=max_bytes)
            for entry in entries:
                if entry['type'] == 'symlink' and (Path(entry['target']).is_absolute()
                        or not (path / entry['path']).resolve(strict=True).is_relative_to(path)):
                    raise ZVidError('A zVid bundle link points outside the application.')
            version, build, _ = _version(fd)
            descriptor = {'schema': 1, 'identifier': ZVID_IDENTIFIER, 'version': version,
                          'build': build, 'inventorySha256': inventory_digest(entries),
                          'entries': len(entries), 'regularBytes': regular_bytes}
            if pin is not None and descriptor != pin:
                raise ZVidError('The zVid bundle does not match the reviewed Studio build.')
            requirement = f'-R=identifier "{ZVID_IDENTIFIER}"'
            subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--deep', requirement, str(path)],
                           check=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=30,
                           env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
            return descriptor
    except ZVidError:
        raise
    except subprocess.SubprocessError:
        raise ZVidError('The zVid application signature could not be verified.') from None
    except (OSError, ValueError, TypeError, RuntimeError):
        raise ZVidError('The zVid application could not be verified.') from None


def verify_zvid_bundle(bundle):
    """Verify the complete pinned artifact and its macOS seal without running it."""
    return _verify(bundle, ZVID_PIN)


def verify_installed_zvid_bundle(bundle):
    """Fingerprint an existing zVid for retention only. No admission or downgrade authority."""
    return _verify(bundle, None)


def supports_zvid():
    version = platform.mac_ver()[0].split('.')
    return (platform.system() == 'Darwin' and platform.machine() == 'arm64' and len(version) >= 2
            and all(part.isascii() and part.isdecimal() for part in version[:2])
            and tuple(map(int, version[:2])) >= ZVID_MINIMUM_MACOS)
