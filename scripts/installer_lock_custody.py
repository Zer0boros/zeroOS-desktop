"""One-use signed-peer lock transfer for the disposable maintenance scope."""
import array
import fcntl
import hashlib
import hmac
import os
from pathlib import Path
import secrets
import socket
import stat
import struct
from time import monotonic

from installer_maintenance_transport import (
    DIGEST, _Frames, _canonical, _check_peer, _context, _digest, _kernel_peer,
    _private, _refuse, _root, _timeout, _valid,
)


# Distinct from the ordinary launcher and from the door's control channel.
_MAX_LOCKS = 32
_INT = array.array('i').itemsize
_RIGHTS = socket.CMSG_SPACE(_MAX_LOCKS * _INT)
_MSG_END = socket.MSG_TRUNC | socket.MSG_CTRUNC
_MIN_OFFSET, _MAX_OFFSET = 1 << 20, 1 << 30


def paths_for(root, releases, *, installed_layout=False):
    root = _root(root)
    if (type(releases) not in (tuple, list) or not 1 <= len(releases) <= _MAX_LOCKS - 2
            or any(not _valid(DIGEST, item) for item in releases)
            or list(releases) != sorted(set(releases))):
        raise _refuse()
    support = root/'home/Library/Application Support/zeroOS' if installed_layout else root
    paths = {'installation': support/'installation.lock', 'identity': root/'config/identity-maintenance.lock'}
    if installed_layout:
        paths['promotion'] = root/'.zeroos-promotion.lock'
    for release in releases:
        paths['release:'+release] = support/'releases'/release/'.zeroos-runtime/launcher.lock'
    for path in paths.values():
        for parent in path.parents:
            if root in parent.parents:
                _private(parent)
    return paths


def _object(path, fd):
    opened, named = os.fstat(fd), path.lstat()
    if (not os.path.samestat(opened, named) or not stat.S_ISREG(opened.st_mode)
            or not stat.S_ISREG(named.st_mode) or opened.st_uid != os.getuid()
            or stat.S_IMODE(opened.st_mode) != 0o600 or opened.st_nlink != 1
            or path.resolve(strict=True) != path):
        raise _refuse()
    return [opened.st_dev, opened.st_ino]


def _opposes(path, identity):
    """Even an independently requested shared lock must be refused."""
    probe = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        if _object(path, probe) != identity:
            raise _refuse()
        try:
            fcntl.flock(probe, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        raise _refuse()
    finally:
        os.close(probe)


def _inventory(root, held, paths):
    def directory_id(path):
        info = _private(path)
        return [info.st_dev, info.st_ino]

    anchor = directory_id(root)
    if list(held) != list(paths) or len(set(held.values())) != len(paths):
        raise _refuse()
    result = {}
    for role, path in paths.items():
        fd = held[role]
        if type(fd) is not int or fd < 3:
            raise _refuse()
        parents = [parent for parent in path.parents if root in parent.parents]
        before = [directory_id(parent) for parent in parents]
        identity = _object(path, fd)
        _opposes(path, identity)
        # Reassert the same exclusive mode on this description. An independent
        # open of the same inode cannot do this while the real owner holds it.
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise _refuse() from None
        _opposes(path, identity)
        if before != [directory_id(parent) for parent in parents]:
            raise _refuse()
        result[role] = [identity, before]
    if directory_id(root) != anchor or len({tuple(item[0]) for item in result.values()}) != len(paths):
        raise _refuse()
    return {'root':anchor,'roles':result}


class _RightsFrames(_Frames):
    """Read ancillary data explicitly, reject it everywhere except the offer."""

    def __init__(self, connection):
        super().__init__(connection)
        self.descriptors = []

    def _discard(self):
        for fd in self.descriptors:
            os.close(fd)
        self.descriptors.clear()

    def _read_exact(self, size, deadline):
        result = bytearray()
        while len(result) < size:
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise _refuse()
            self.connection.settimeout(remaining)
            block, controls, flags, _ = self.connection.recvmsg(size - len(result), _RIGHTS)
            invalid = bool(flags & _MSG_END)
            for level, kind, data in controls:
                if level != socket.SOL_SOCKET or kind != socket.SCM_RIGHTS:
                    invalid = True
                    continue
                values = array.array('i')
                values.frombytes(data[:len(data) - len(data) % _INT])
                self.descriptors.extend(values)
                invalid |= not values or len(data) % _INT != 0
                for fd in values:
                    os.set_inheritable(fd, False)
            if not block or invalid or len(self.descriptors) > _MAX_LOCKS:
                raise _refuse()
            result.extend(block)
        return bytes(result)

    def receive(self, deadline, *, count=0):
        try:
            value = super().read(deadline)
            if len(self.descriptors) != count:
                raise _refuse()
            fds, self.descriptors = self.descriptors, []
            return value, fds
        finally:
            self._discard()

    def offer(self, value, fds, deadline):
        encoded = _canonical(value)
        remaining = deadline - monotonic()
        if not 0 < len(encoded) <= 64 * 1024 or remaining <= 0:
            raise _refuse()
        wire = struct.pack('!I', len(encoded)) + encoded
        self.connection.settimeout(remaining)
        sent = self.connection.sendmsg([wire], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', fds))])
        if sent <= 0:
            raise _refuse()
        if sent < len(wire):
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise _refuse()
            self.connection.settimeout(remaining)
            self.connection.sendall(wire[sent:])


class _Session:
    def __init__(self, frames, peer, context, nonce, key, limit):
        self.frames, self.peer, self.context, self.nonce, self.limit = frames, peer, context, nonce, limit
        self.keys = {
            direction: hmac.digest(key, b'zeroos-lock-custody/v1/'+direction.encode()+b'/'+_canonical([*context, nonce]), 'sha256')
            for direction in ('owner', 'stage')
        }

    def seal(self, kind, payload, link):
        direction, sequence = {'offer':('owner',1), 'accepted':('stage',1),
                               'commit':('owner',2), 'retained':('stage',2)}[kind]
        body = {'role':direction, 'sequence':sequence, 'kind':kind, 'context':list(self.context),
                'nonce':self.nonce, 'payload':payload, 'prior':link}
        signature = hmac.digest(self.keys[direction], _canonical(body), 'sha256').hex()
        return {**body, 'mac':signature}

    def write(self, kind, payload, link, fds=()):
        row = self.seal(kind, payload, link)
        deadline = monotonic() + self.limit
        if fds:
            self.frames.offer(row, fds, deadline)
        else:
            self.frames.write(row, deadline)
        return _digest(_canonical(row))

    def read(self, kind, link, *, count=0):
        row, fds = self.frames.receive(monotonic()+self.limit, count=count)
        try:
            if (_kernel_peer(self.frames.connection) != self.peer or not isinstance(row.get('payload'), dict)
                    or not _valid(DIGEST, row.get('mac'))):
                raise _refuse()
            expected = self.seal(kind, row['payload'], link)
            if not hmac.compare_digest(_canonical(row), _canonical(expected)):
                raise _refuse()
            return row['payload'], _digest(_canonical(row)), fds
        except BaseException:
            for fd in fds:
                os.close(fd)
            raise


def _locator(root, ticket):
    path = root/('l-'+ticket[:12]+'.sock')
    if len(os.fsencode(path)) >= 104:
        raise _refuse()
    return path


class CustodyListener:
    """Owner-side, one accepted transaction. Originals remain owned by its caller."""

    def __init__(self, root, transaction, ticket, target, *, timeout=10):
        self.root = _root(root)
        self.context = _context(transaction, ticket, target)
        self.path = _locator(self.root, ticket)
        self.timeout = _timeout(timeout)
        self.socket = self.connection = self.named = None
        self.used = self.consumed = False
        self.accepted = None

    def __enter__(self):
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self.socket.bind(str(self.path))
            self.named = self.path.lstat()
            self.path.chmod(0o600)
            self.socket.listen(1)
        except BaseException:
            self.__exit__(None, None, None)
            raise
        return self

    def __exit__(self, *_):
        if self.connection:
            self.connection.close()
        if self.socket:
            self.socket.close()
        if self.named:
            try:
                if os.path.samestat(self.named, self.path.lstat()):
                    self.path.unlink()
            except FileNotFoundError:
                pass

    def transfer(self, expected, verify, releases, held, *, installed_layout=False):
        if self.used or self.socket is None or self.context[2] not in releases:
            raise _refuse()
        self.used = True
        paths = paths_for(self.root, releases, installed_layout=installed_layout)
        inventory = _inventory(self.root, held, paths)
        self.socket.settimeout(self.timeout)
        self.connection, _ = self.socket.accept()
        frames = _RightsFrames(self.connection)
        limit = monotonic() + self.timeout
        hello, _ = frames.receive(limit)
        if hello != {'hello':list(self.context)}:
            raise _refuse()
        peer = _check_peer(self.connection, expected, verify)
        nonce, key = secrets.token_hex(32), secrets.token_bytes(32)
        frames.write({'hello':list(self.context), 'nonce':nonce, 'key':key.hex()}, limit)
        session = _Session(frames, peer, self.context, nonce, key, self.timeout)
        prior = {role:os.lseek(fd,0,os.SEEK_CUR) for role,fd in held.items()}
        try:
            offer = session.write('offer', {'inventory':inventory}, None, tuple(held.values()))
            payload, accepted, _ = session.read('accepted', offer)
            offsets = payload.get('offsets')
            if (set(payload) != {'offsets'} or not isinstance(offsets, dict)
                    or set(offsets) != set(held)
                    or any(type(offsets[r]) is not int or not _MIN_OFFSET <= offsets[r] < _MAX_OFFSET
                           or offsets[r] == prior[r] or os.lseek(fd,0,os.SEEK_CUR) != offsets[r]
                           for r,fd in held.items())
                    or _inventory(self.root,held,paths) != inventory):
                raise _refuse()
        finally:
            for role, fd in held.items():
                os.lseek(fd,prior[role],os.SEEK_SET)
        self.accepted = (session, accepted, inventory, paths, held)
        return accepted

    def commit(self, accepted):
        """Call only after the independent owner transaction's durable commit fence."""
        if self.consumed or self.accepted is None or accepted != self.accepted[1]:
            raise _refuse()
        self.consumed = True
        session, _, inventory, paths, held = self.accepted
        if _inventory(self.root,held,paths) != inventory:
            raise _refuse()
        link = session.write('commit', {'lease':accepted}, accepted)
        payload, receipt, _ = session.read('retained',link)
        if payload != {'lease':accepted}:
            raise _refuse()
        return receipt


def receive_custody(path, transaction, ticket, target, expected, verify, releases,
                    adopt, *, timeout=10, installed_layout=False):
    """Adopt locally before ACK. Then hold until the returned lifetime function finishes.

    Adoption installs the validated lease but does not open application doors. A
    refused adoption sends no retained receipt. File descriptors always belong
    to this scope and must never be unlocked, inherited, or closed by a callback.
    """
    root = _root(Path(path).parent)
    context = _context(transaction, ticket, target)
    if Path(path) != _locator(root,ticket) or target not in releases:
        raise _refuse()
    paths = paths_for(root,releases,installed_layout=installed_layout)
    timeout = _timeout(timeout)
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as connection:
        connection.settimeout(timeout)
        connection.connect(str(path))
        frames = _RightsFrames(connection)
        limit = monotonic()+timeout
        frames.write({'hello':list(context)},limit)
        hello, _ = frames.receive(limit)
        if (set(hello) != {'hello','nonce','key'} or hello['hello'] != list(context)
                or not _valid(DIGEST,hello['nonce']) or not _valid(DIGEST,hello['key'])):
            raise _refuse()
        peer = _check_peer(connection,expected,verify)
        session = _Session(frames,peer,context,hello['nonce'],bytes.fromhex(hello['key']),timeout)
        payload, offer, fds = session.read('offer',None,count=len(paths))
        try:
            if len(fds) != len(paths):
                raise _refuse()
            held = dict(zip(paths,fds))
            inventory = _inventory(root,held,paths)
            if payload != {'inventory':inventory}:
                raise _refuse()
            offsets = {}
            for role, fd in held.items():
                current = os.lseek(fd,0,os.SEEK_CUR)
                offset = secrets.randbelow(_MAX_OFFSET-_MIN_OFFSET)+_MIN_OFFSET
                if offset == current:
                    offset = _MIN_OFFSET if offset+1==_MAX_OFFSET else offset+1
                offsets[role] = os.lseek(fd,offset,os.SEEK_SET)
            accepted = session.write('accepted',{'offsets':offsets},offer)
            decision, link, _ = session.read('commit',accepted)
            if decision != {'lease':accepted} or _inventory(root,held,paths) != inventory:
                raise _refuse()
            lifetime = adopt(held, inventory)
            if not callable(lifetime) or _inventory(root,held,paths) != inventory:
                raise _refuse()
            session.write('retained',{'lease':accepted},link)
            lifetime()
        finally:
            for fd in fds:
                os.close(fd)
