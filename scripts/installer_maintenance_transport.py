"""Disposable installer-owned maintenance protocol. No product launcher entry."""
from __future__ import annotations

from dataclasses import dataclass
import base64
import ctypes
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import select
import socket
import stat
import struct
import sys
from time import monotonic

from backup_inventory import _rename_restore_exclusive
from doctor_ready import process_identity
from installer_fixture_scope import maintenance_test_root


ID = re.compile(r'[0-9a-f]{32}\Z')
DIGEST = re.compile(r'[0-9a-f]{64}\Z')
_FRAME_LIMIT = 64 * 1024
_STAMP_LIMIT = 8192
_METHODS = ('prepare', 'challenge', 'heartbeat', 'open', 'release', 'close')


class ProofError(ValueError):
    """Only a generic failure goes to an orchestration receipt."""


def _refuse():
    return ProofError('Maintenance channel proof was refused.')


def _valid(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _canonical(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, sort_keys=True,
                      separators=(',', ':')).encode('ascii')


def _digest(value):
    return hashlib.sha256(value).hexdigest()


def _mac(key, value):
    return hmac.new(key, value, hashlib.sha256).hexdigest()


def _private(path):
    info = path.lstat()
    if (path.resolve(strict=True) != path or not stat.S_ISDIR(info.st_mode)
            or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700):
        raise _refuse()
    return info


def _root(root):
    try:
        return maintenance_test_root(root)
    except (OSError, ValueError):
        raise _refuse() from None


@dataclass(frozen=True)
class Process:
    pid: int
    uid: int
    start: tuple[int, int]
    executable: str
    group: int
    session: int


@dataclass(frozen=True)
class Peer:
    process: Process
    pidversion: int
    audit: bytes


def inspect_process(pid):
    """Use the existing double-sampled proc_bsdinfo and executable reader."""
    try:
        info = process_identity(pid)
        group, session = os.getpgid(pid), os.getsid(pid)
        if info != process_identity(pid):
            raise _refuse()
        return Process(pid, info['uid'], tuple(info['started']), info['executable'], group, session)
    except (OSError, ValueError, RuntimeError):
        raise _refuse() from None


def _kernel_peer(connection):
    # After the peer has written, LOCAL_PEERTOKEN identifies that actual writer.
    if sys.platform != 'darwin' or connection.family != socket.AF_UNIX:
        raise _refuse()
    try:
        audit = connection.getsockopt(0, 6, 32)  # SOL_LOCAL, LOCAL_PEERTOKEN
        credential = struct.unpack('=8I', audit)
        pid = connection.getsockopt(0, 2)  # LOCAL_PEERPID
        uid, gid = ctypes.c_uint(), ctypes.c_uint()
        getpeereid = ctypes.CDLL(None, use_errno=True).getpeereid
        getpeereid.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint)]
        if (getpeereid(connection.fileno(), ctypes.byref(uid), ctypes.byref(gid))
                or uid.value != credential[1] or credential[1] != credential[3] or pid != credential[5]
                or uid.value != os.getuid() or pid <= 0 or credential[7] == 0):
            raise _refuse()
        process = inspect_process(pid)
        if process.uid != uid.value:
            raise _refuse()
        return Peer(process, credential[7], audit)
    except (OSError, struct.error):
        raise _refuse() from None


def _check_peer(connection, expected, verify_signer, pinned=None):
    actual = _kernel_peer(connection)
    if (actual.process != expected or (pinned is not None and actual != pinned)
            or verify_signer(connection, actual) is not True or _kernel_peer(connection) != actual):
        raise _refuse()
    return actual


def _timeout(seconds):
    if type(seconds) not in (int, float) or not 0 < seconds <= 60:
        raise _refuse()
    return seconds


class _Frames:
    def __init__(self, connection):
        self.connection = connection

    def _read_exact(self, size, deadline):
        result = bytearray()
        while len(result) < size:
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise _refuse()
            self.connection.settimeout(remaining)
            block = self.connection.recv(size - len(result))
            if not block:
                raise _refuse()
            result.extend(block)
        return bytes(result)

    def read(self, deadline):
        try:
            size = struct.unpack('!I', self._read_exact(4, deadline))[0]
            if not 0 < size <= _FRAME_LIMIT:
                raise _refuse()
            raw = self._read_exact(size, deadline)
            value = json.loads(raw)
            if not isinstance(value, dict) or _canonical(value) != raw:
                raise _refuse()
            return value
        except (OSError, ValueError, TypeError, RecursionError):
            raise _refuse() from None

    def write(self, value, deadline):
        try:
            encoded = _canonical(value)
            remaining = deadline - monotonic()
            if not 0 < len(encoded) <= _FRAME_LIMIT or remaining <= 0:
                raise _refuse()
            self.connection.settimeout(remaining)
            self.connection.sendall(struct.pack('!I', len(encoded)) + encoded)
        except (OSError, TypeError, ValueError):
            raise _refuse() from None


class _Channel:
    def __init__(self, frames, context, key, nonce, *, owner):
        self.frames, self.context, self.nonce = frames, context, nonce
        binding = _canonical({'transaction': context[0], 'ticket': context[1], 'target': context[2], 'nonce': nonce})
        self.keys = {direction: hmac.digest(key, b'zeroos-maintenance/v1/' + direction.encode() + b'/'+binding, 'sha256')
                     for direction in ('engine-to-stage', 'stage-to-engine')}
        self.write_direction = 'engine-to-stage' if owner else 'stage-to-engine'
        self.read_direction = 'stage-to-engine' if owner else 'engine-to-stage'
        self.sent = self.received = 0

    def send(self, method, payload, request, deadline):
        self.sent += 1
        body = {'transaction': self.context[0], 'ticket': self.context[1], 'target': self.context[2], 'nonce': self.nonce,
                'direction': self.write_direction, 'sequence': self.sent, 'method': method, 'payload': payload,
                'requestSha256': request}
        envelope = {**body, 'mac': _mac(self.keys[self.write_direction], _canonical(body))}
        self.frames.write(envelope, deadline)
        return _digest(_canonical(envelope))

    def receive(self, request, deadline):
        value = self.frames.read(deadline)
        signature = value.pop('mac', None)
        if (set(value) != {'transaction', 'ticket', 'target', 'nonce', 'direction', 'sequence',
                           'method', 'payload', 'requestSha256'}
                or (value['transaction'], value['ticket'], value['target']) != self.context
                or value['nonce'] != self.nonce or value['direction'] != self.read_direction
                or type(value['sequence']) is not int or value['sequence'] != self.received + 1
                or value['method'] not in _METHODS or not isinstance(value['payload'], dict)
                or value['requestSha256'] != request or not _valid(DIGEST, signature)
                or not hmac.compare_digest(signature, _mac(self.keys[self.read_direction], _canonical(value)))):
            raise _refuse()
        self.received += 1
        return value['method'], value['payload'], _digest(_canonical({**value, 'mac': signature}))


def _context(transaction, ticket, target):
    if not _valid(ID, transaction) or not _valid(ID, ticket) or not _valid(DIGEST, target):
        raise _refuse()
    return (transaction, ticket, target)


class MaintenanceTransport:
    """A single-use private listener owned by the currently locked engine."""

    def __init__(self, root, transaction, ticket, target, *, timeout=10, commit_gated=False):
        self.root = _root(root)
        self.context = _context(transaction, ticket, target)
        self.timeout = _timeout(timeout)
        self.commit_gated = commit_gated
        self.path = self.root / ('m-' + ticket[:12] + '.sock')
        if len(os.fsencode(self.path)) >= 104:
            raise _refuse()
        self._socket = None
        self._connection = None
        self._bound = None
        self._used = False

    def __enter__(self):
        _private(self.root)
        self._socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self._socket.bind(str(self.path))  # Never unlink a preexisting slot.
            self._bound = self.path.lstat()
            self.path.chmod(0o600)
            self._socket.listen(1)
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def accept(self, expected_peer, verify_signer):
        if self._used or self._socket is None:
            raise _refuse()
        self._used = True
        deadline = monotonic() + self.timeout
        try:
            self._socket.settimeout(self.timeout)
            accepted, _ = self._socket.accept()
            self._connection = accepted
            frames = _Frames(accepted)
            hello = frames.read(deadline)
            if hello != {'hello': list(self.context)}:
                raise _refuse()
            peer = _check_peer(accepted, expected_peer, verify_signer)
            nonce, key = secrets.token_hex(32), secrets.token_bytes(32)
            frames.write({'hello': list(self.context), 'nonce': nonce, 'key': key.hex()}, deadline)
            return MaintenanceSession(self, _Channel(frames, self.context, key, nonce, owner=True), peer)
        except (ValueError, OSError, RuntimeError):
            if self._connection is not None:
                self._connection.close()
            raise _refuse() from None

    def __exit__(self, *_):
        if self._connection is not None:
            self._connection.close()
        if self._socket is not None:
            self._socket.close()
        if self._bound is not None:
            try:
                if os.path.samestat(self._bound, self.path.lstat()):
                    self.path.unlink()
            except FileNotFoundError:
                pass


class MaintenanceSession:
    def __init__(self, listener, channel, peer):
        self._listener, self._channel, self.peer = listener, channel, peer
        self._prepared = False
        self._attestation = None
        self._opened = False
        self._released = False
        self._closed = False

    def _request(self, method, payload, *, timeout=None):
        if self._closed:
            raise _refuse()
        deadline = monotonic() + (self._listener.timeout if timeout is None else _timeout(timeout))
        try:
            connection = self._channel.frames.connection
            if _kernel_peer(connection) != self.peer:
                raise _refuse()
            request = self._channel.send(method, payload, None, deadline)
            reply_method, result, _ = self._channel.receive(request, deadline)
            # A closing peer can already have dropped its descriptor. The
            # exact request-bound HMAC is still required for its final receipt;
            # only the external retirement observer grants rollback authority.
            if method != reply_method or (method != 'close' and _kernel_peer(connection) != self.peer):
                raise _refuse()
            return result
        except BaseException:
            self.abort()
            raise

    def abort(self):
        self._closed = True
        self._channel.frames.connection.close()

    def prepare(self, timeout):
        if (self._prepared or self._attestation is not None
                or self._request('prepare', {}, timeout=timeout) != {'prepared': True}):
            self.abort()
            raise _refuse()
        self._prepared = True

    def challenge(self, expected):
        if self._attestation is not None or not isinstance(expected, dict):
            self.abort()
            raise _refuse()
        facts = self._request('challenge', {})
        if _canonical(facts) != _canonical(expected):
            self.abort()
            raise _refuse()
        self._attestation = _digest(_canonical(facts))
        return self._attestation

    def heartbeat(self):
        if self._request('heartbeat', {}) != {'alive': True}:
            self.abort()
            raise _refuse()

    def open(self, attestation, door_bytes):
        if (self._opened or self._attestation is None or attestation != self._attestation
                or not isinstance(door_bytes, bytes) or not 0 < len(door_bytes) <= _STAMP_LIMIT):
            self.abort()
            raise _refuse()
        encoded = base64.b64encode(door_bytes).decode('ascii')
        stamp = self._request('open', {'attestation': attestation, 'stamp': encoded})
        expected = _digest(door_bytes)
        if stamp != {'stampSha256': expected}:
            self.abort()
            raise _refuse()
        self._opened = True
        return expected

    def release(self):
        if (not self._listener.commit_gated or not self._opened or self._released
                or self._request('release', {}) != {'released': True}):
            self.abort()
            raise _refuse()
        self._released = True

    def close(self):
        if self._closed:
            return
        try:
            if self._request('close', {}) != {'closed': True}:
                raise _refuse()
        finally:
            self.abort()


def serve_maintenance(path, transaction, ticket, target, expected_engine, verify_signer,
                      read_health, write_stamp, activate, *, door_sha256, timeout=10, commit_gated=False, prepare=None):
    """Closed stage dispatcher. No ordinary app, private access, or job imports."""
    context = _context(transaction, ticket, target)
    _timeout(timeout)
    if not _valid(DIGEST, door_sha256):
        raise _refuse()
    path = Path(path)
    _root(path.parent)
    if path.name != 'm-' + ticket[:12] + '.sock':
        raise _refuse()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(timeout)
        connection.connect(str(path))
        deadline = monotonic() + timeout
        frames = _Frames(connection)
        frames.write({'hello': list(context)}, deadline)
        hello = frames.read(deadline)
        if (set(hello) != {'hello', 'nonce', 'key'} or hello['hello'] != list(context)
                or not _valid(DIGEST, hello['nonce']) or not _valid(DIGEST, hello['key'])):
            raise _refuse()
        peer = _check_peer(connection, expected_engine, verify_signer)
        channel = _Channel(frames, context, bytes.fromhex(hello['key']), hello['nonce'], owner=False)
        prepared, attested, opened, released = prepare is None, None, False, False
        while True:
            deadline = monotonic() + timeout
            method, payload, request = channel.receive(None, deadline)
            if _kernel_peer(connection) != peer:
                raise _refuse()
            if method == 'prepare' and payload == {} and not prepared:
                prepare()
                prepared = True
                result = {'prepared': True}
                # Preparation has its own bounded child operations. This
                # deadline is for sending the small authenticated receipt.
                deadline = monotonic() + timeout
            elif method == 'challenge' and payload == {} and prepared and attested is None:
                result = read_health()
                if not isinstance(result, dict):
                    raise _refuse()
                attested = _digest(_canonical(result))
            elif method == 'heartbeat' and payload == {}:
                result = {'alive': True}
            elif method == 'open' and not opened and attested is not None:
                if (set(payload) != {'attestation', 'stamp'} or payload['attestation'] != attested
                        or not isinstance(payload['stamp'], str) or len(payload['stamp']) > 4 * ((_STAMP_LIMIT + 2)//3)):
                    raise _refuse()
                try:
                    raw = base64.b64decode(payload['stamp'], validate=True)
                except ValueError:
                    raise _refuse() from None
                if (not 0 < len(raw) <= _STAMP_LIMIT or base64.b64encode(raw).decode('ascii') != payload['stamp']
                        or not hmac.compare_digest(_digest(raw), door_sha256)):
                    raise _refuse()
                write_stamp(raw)
                if not commit_gated:
                    activate()
                opened = True
                result = {'stampSha256': door_sha256}
            elif method == 'release' and commit_gated and opened and not released and payload == {}:
                activate()
                released = True
                result = {'released': True}
            elif method == 'close' and payload == {}:
                channel.send(method, {'closed': True}, request, deadline)
                return
            else:
                raise _refuse()
            channel.send(method, result, request, deadline)


def persist_door_stamp(root, transaction, data):
    """Durably publish exact bytes in the pinned disposable data directory."""
    root = _root(root)
    return persist_selected_door_stamp(root / 'data', transaction, data)


def persist_selected_door_stamp(target, transaction, data):
    """The transaction owner supplies the already-verified canonical data root."""
    if not _valid(ID, transaction) or not isinstance(data, bytes) or not 0 < len(data) <= _STAMP_LIMIT:
        raise _refuse()
    expected = _private(target)
    fd = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if not os.path.samestat(expected, os.fstat(fd)):
            raise _refuse()
        name = '.zeroos-maintenance-door-' + transaction
        staged = '.zeroos-maintenance-door-write-' + secrets.token_hex(16)
        out = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        created = None
        try:
            with os.fdopen(out, 'wb') as handle:
                created = os.fstat(handle.fileno())
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            _rename_restore_exclusive(fd, staged, fd, name)
            os.fsync(fd)
            if not os.path.samestat(expected, _private(target)):
                raise _refuse()
        finally:
            if created is not None:
                try:
                    remaining = os.stat(staged, dir_fd=fd, follow_symlinks=False)
                    if os.path.samestat(created, remaining):
                        os.unlink(staged, dir_fd=fd)
                except FileNotFoundError:
                    pass
    finally:
        os.close(fd)


def watch_tether(read_fd, disarm, retire_owned, recover, *, deadline):
    """Disarm only on the exact token followed by EOF; the writer must close.

    An open writer, even after writing the token, never authorizes disarm. EOF
    without the token, extra data, or expiry retires the owned child first.
    """
    if not isinstance(disarm, bytes) or len(disarm) != 32:
        raise _refuse()
    message = bytearray()
    while monotonic() < deadline and len(message) <= len(disarm):
        if not select.select([read_fd], [], [], max(0, deadline - monotonic()))[0]:
            break
        part = os.read(read_fd, len(disarm) + 1 - len(message))
        if not part:
            if hmac.compare_digest(bytes(message), disarm):
                return 'disarmed'
            break
        message.extend(part)
    if retire_owned() is not True:
        raise _refuse()
    recover()
    return 'retired'
