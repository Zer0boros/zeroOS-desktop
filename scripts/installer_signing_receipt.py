"""Private release-workspace storage for the S9 signing receipt.

The release command supplies a private directory under its custody. Receipt
digests serialize cooperating writers; they do not authenticate an issuer.
"""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
import stat


_NAME = 'SIGNING-RECEIPT.json'
_PARTIAL = '.' + _NAME + '.partial'
_LIMIT = 8 * 1024 * 1024


def _encoded(body):
    if type(body) is not dict:
        raise ValueError('Invalid signing receipt.')
    data = (json.dumps(body, separators=(',', ':'), sort_keys=True, allow_nan=False) + '\n').encode()
    if len(data) > _LIMIT:
        raise ValueError('Signing receipt is too large.')
    return data


def _durable_sync(fd):
    # Signing runs on macOS. A failed media flush leaves the exchange unconfirmed.
    fcntl.fcntl(fd, fcntl.F_FULLFSYNC)


class ReceiptStore:
    def __init__(self, directory):
        self.directory = directory

    @contextmanager
    def _locked(self):
        fd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(fd)
            if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
                raise ValueError('Private release directory required.')
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield fd
        finally:
            os.close(fd)

    @staticmethod
    def _read(root):
        try:
            fd = os.open(_NAME, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=root)
        except FileNotFoundError:
            return None
        except OSError as error:
            raise ValueError('Cannot open signing receipt.') from error
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                    or info.st_uid != os.getuid() or info.st_nlink != 1):
                raise ValueError('Invalid signing receipt custody.')
            raw = stream.read(_LIMIT + 1)
        if len(raw) > _LIMIT:
            raise ValueError('Signing receipt is too large.')
        body = json.loads(raw)
        if raw != _encoded(body):
            raise ValueError('Noncanonical signing receipt.')
        return hashlib.sha256(raw).hexdigest(), body

    def read(self):
        with self._locked() as root:
            # Retry a possibly interrupted directory sync before reporting a
            # published record as durable to a caller that might act on it.
            _durable_sync(root)
            return self._read(root)

    def publish(self, previous, body):
        raw = _encoded(body)
        with self._locked() as root:
            current = self._read(root)
            if (current[0] if current else None) != previous:
                raise ValueError('Signing receipt changed. Read it again.')
            try:
                fd = os.open(_PARTIAL, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=root)
            except FileExistsError as error:
                raise ValueError('Unfinished signing receipt requires reconciliation.') from error
            with os.fdopen(fd, 'wb') as stream:
                stream.write(raw)
                stream.flush()
                _durable_sync(stream.fileno())
            os.replace(_PARTIAL, _NAME, src_dir_fd=root, dst_dir_fd=root)
            _durable_sync(root)
            return hashlib.sha256(raw).hexdigest()
