"""Custody for the local, create-once production login record."""
from contextlib import contextmanager
import ctypes
import json
import os
from pathlib import Path
import re
import stat
import sys

from identity_selection import valid_workspace
from installer_maintenance_engine import canonical
from native_installation import SUPPORT


RECORD = 'login-binding.json'
PARTIAL = '.login-binding.json.partial'
KIND = 'zeroos-login-binding'
MAX_RECORD = 4096
CANNOT_CONFIRM = 'zeroOS cannot confirm its setup for this Mac login.'


class LoginBindingError(ValueError):
    pass


class NewerLoginBinding(LoginBindingError):
    pass


def _validated(value):
    if (type(value) is not dict or set(value) != {'schema', 'kind', 'uid', 'account', 'home', 'workspace'}
            or type(value['schema']) is not int or value['schema'] != 1 or value['kind'] != KIND
            or type(value['uid']) is not int or value['uid'] <= 0
            or type(value['account']) is not str or not re.fullmatch(r'[A-Za-z0-9_-]+', value['account'])
            or type(value['home']) is not str or '\0' in value['home']
            or not Path(value['home']).is_absolute() or Path(value['home']) == Path('/')
            or '..' in Path(value['home']).parts or str(Path(value['home'])) != value['home']
            or not valid_workspace(value['workspace']) or len(canonical(value)) > MAX_RECORD):
        raise LoginBindingError(CANNOT_CONFIRM)
    return value


def expected_record(account, workspace):
    """Derive a record body from the actual-login observation held by a caller."""
    try:
        return _validated({'schema':1, 'kind':KIND, 'uid':account['uid'], 'account':account['username'],
                           'home':account['home'], 'workspace':workspace})
    except (KeyError, TypeError) as error:
        raise LoginBindingError(CANNOT_CONFIRM) from error


@contextmanager
def _directory(expected):
    """Pin the support directory through absolute, symlink-free ancestors."""
    path = Path(expected['home'])/SUPPORT
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(path.anchor, flags)
    try:
        for name in path.parts[1:]:
            child = os.open(name, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        if info.st_uid != expected['uid'] or info.st_mode & 0o022:
            raise LoginBindingError(CANNOT_CONFIRM)
        yield fd
    finally:
        os.close(fd)


def _same_entry(directory, name, observed):
    return os.path.samestat(observed, os.stat(name, dir_fd=directory, follow_symlinks=False))


def _read_bytes(directory, name, uid, limit):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, 'rb') as handle:
        first = os.fstat(fd)
        if (not stat.S_ISREG(first.st_mode) or first.st_uid != uid or first.st_nlink != 1
                or stat.S_IMODE(first.st_mode) != 0o600 or first.st_size > limit):
            raise LoginBindingError(CANNOT_CONFIRM)
        raw = handle.read(limit + 1)
        last = os.fstat(fd)
        if (len(raw) != first.st_size or last.st_size != first.st_size
                or last.st_ctime_ns != first.st_ctime_ns or not _same_entry(directory, name, last)):
            raise LoginBindingError(CANNOT_CONFIRM)
        return raw, last


def _read_record(directory, expected):
    raw, _ = _read_bytes(directory, RECORD, expected['uid'], MAX_RECORD)
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise LoginBindingError(CANNOT_CONFIRM) from error
    version = body.get('schema') if type(body) is dict else None
    if type(version) is int and version > 1:
        raise NewerLoginBinding('This zeroOS is older than the setup on this Mac.')
    if _validated(body) != expected or raw != canonical(body):
        raise LoginBindingError(CANNOT_CONFIRM)
    return body


def read(expected):
    """Read and match the record without creating or repairing local state."""
    _validated(expected)
    try:
        with _directory(expected) as directory:
            return _read_record(directory, expected)
    except OSError as error:
        raise LoginBindingError(CANNOT_CONFIRM) from error


def _publish_exclusive(directory):
    if sys.platform != 'darwin':
        raise LoginBindingError(CANNOT_CONFIRM)
    rename = ctypes.CDLL(None, use_errno=True).renameatx_np
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    if rename(directory, os.fsencode(PARTIAL), directory, os.fsencode(RECORD), 4):  # RENAME_EXCL
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def _discard_partial_prefix(directory, expected, raw):
    try:
        partial, prior = _read_bytes(directory, PARTIAL, expected['uid'], len(raw))
    except FileNotFoundError:
        return
    if not raw.startswith(partial) or not _same_entry(directory, PARTIAL, prior):
        raise LoginBindingError(CANNOT_CONFIRM)
    os.unlink(PARTIAL, dir_fd=directory)
    os.fsync(directory)


def create(expected):
    """Publish once under the caller's installer lock and approval."""
    _validated(expected)
    raw = canonical(expected)
    try:
        with _directory(expected) as directory:
            try:
                published = _read_record(directory, expected)
            except FileNotFoundError:
                published = None
            _discard_partial_prefix(directory, expected, raw)
            if published is not None:
                return published
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(PARTIAL, flags, 0o600, dir_fd=directory)
            with os.fdopen(fd, 'wb') as handle:
                os.fchmod(fd, 0o600)
                handle.write(raw)
                handle.flush()
                os.fsync(fd)
                prepared = os.fstat(fd)
                if prepared.st_uid != expected['uid'] or prepared.st_nlink != 1 \
                        or not _same_entry(directory, PARTIAL, prepared):
                    raise LoginBindingError(CANNOT_CONFIRM)
                _publish_exclusive(directory)
            os.fsync(directory)
            return _read_record(directory, expected)
    except OSError as error:
        raise LoginBindingError(CANNOT_CONFIRM) from error
