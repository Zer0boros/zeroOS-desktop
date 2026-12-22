"""Durable, closed rename journal for the native installer.

The installer supplies the absolute slots from verified packages and owns the
installation lock. A journal does not supply paths or instructions to execute.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
from dataclasses import dataclass
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import uuid

from backup_inventory import _rename_restore_exclusive
from restore_promotion import rename_excl
from installer_startup import StartupFailure


STEPS = ('retain-controller', 'retain-viewer', 'publish-inventory',
         'publish-runtime', 'publish-viewer', 'publish-controller')
RETAIN = (*STEPS[:2], 'retain-zvid')
STEP_ORDERS = tuple(prefix + retain_zvid + STEPS[2:-1] + publish_zvid + STEPS[-1:]
                    for prefix in ((), STEPS[:2])
                    for retain_zvid, publish_zvid in (((), ()), ((), ('publish-zvid',)),
                                                      (('retain-zvid',), ('publish-zvid',))))
STATES = ('prepared', 'publishing', 'checking-startup', 'committed', 'rolling-back', 'rolled-back', 'rollback-incomplete',
          'preparation-failed', 'restoring-apps', 'apps-restored')
STARTUP_FAILURES = ('startup-failed', 'startup-unhealthy', 'startup-timeout', 'startup-interrupted', 'selection-changed')
RECEIPT_NAME = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json')
TERMINAL_STATES = ('committed', 'rolled-back', 'preparation-failed', 'apps-restored')
PAIR_STEPS = ('retain-controller', 'retain-viewer', 'publish-viewer', 'publish-controller')


@dataclass(frozen=True)
class Move:
    step: str
    source: Path
    destination: Path


def _identity(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
        raise ValueError('Installer slot is not a real file or directory.')
    if stat.S_ISREG(info.st_mode) and info.st_nlink != 1:
        raise ValueError('Installer slot is not a single file.')
    return [info.st_dev, info.st_ino]


def _sync(folder):
    fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write(path, value):
    scratch = path.with_name(path.name + '.tmp-' + str(uuid.uuid4()))
    fd = os.open(scratch, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream, sort_keys=True)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(scratch, path)
    _sync(path.parent)


def _record(path):
    return _validated_record(path, json.loads)


def _read_private_record(path):
    parent = path.parent
    if parent.resolve(strict=True) != parent:
        raise ValueError()
    directory = parent.lstat()
    if directory.st_uid != os.getuid() or stat.S_IMODE(directory.st_mode) != 0o700:
        raise ValueError()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 8192):
            raise ValueError()
        return stream.read(8193)


def _validated_record(path, decode, *, read_raw=_read_private_record, version2_orders=STEP_ORDERS):
    """Read a private receipt, then apply the common rename-state invariants."""
    try:
        value = decode(read_raw(path))
        if (not isinstance(value, dict) or set(value) != {'version', 'binding', 'steps', 'state', 'intent', 'undone', 'failure', 'identities'}
                or type(value['version']) is not int or value['version'] not in (1, 2)
                or not re.fullmatch(r'[a-f0-9]{64}', value['binding']) or value['state'] not in STATES):
            raise ValueError()
        steps, ids, intent, undone = (value[key] for key in ('steps', 'identities', 'intent', 'undone'))
        orders = (STEPS, STEPS[2:]) if value['version'] == 1 else version2_orders
        if steps not in ([], *(list(order) for order in orders)) or len(ids) != len(steps):
            raise ValueError()
        if not all(isinstance(i, list) and len(i) == 2 and all(type(n) is int and n >= 0 for n in i) for i in ids):
            raise ValueError()
        if len({tuple(i) for i in ids}) != len(ids) or type(intent) is not int or type(undone) is not int or not 0 <= undone <= intent <= len(steps):
            raise ValueError()
        if value['failure'] not in (None, 'preparation', 'publication', 'interrupted', *STARTUP_FAILURES):
            raise ValueError()
        if value['version'] == 1 and (value['failure'] in STARTUP_FAILURES or value['state'] == 'checking-startup'):
            raise ValueError()
        if not steps and value['state'] != 'preparation-failed' or steps and value['failure'] == 'preparation':
            raise ValueError()
        expected = {
            'prepared': intent == 0 and undone == 0 and value['failure'] is None,
            'publishing': intent > 0 and undone == 0 and value['failure'] is None,
            'checking-startup': intent == len(steps) and undone == 0 and value['failure'] is None,
            'committed': intent == len(steps) and undone == 0 and value['failure'] is None,
            'rolling-back': value['failure'] is not None,
            'rollback-incomplete': value['failure'] is not None,
            'rolled-back': value['failure'] is not None and undone == intent,
            'preparation-failed': not steps and value['failure'] == 'preparation',
        }
        app_recovery = (value['version'] == 2 and all(step in steps for step in PAIR_STEPS[2:])
                        and intent == len(steps) and undone == 0 and value['failure'] == 'selection-changed')
        expected.update(dict.fromkeys(('restoring-apps', 'apps-restored'), app_recovery))
        if not expected[value['state']]:
            raise ValueError()
        return value
    except (OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise ValueError('Installation recovery record is unavailable or invalid.') from error


def _bound(moves, anchors):
    return hashlib.sha256(json.dumps([anchors, [(m.step, str(m.source), str(m.destination)) for m in moves]],
                                     sort_keys=True).encode()).hexdigest()


def _rename(source, destination, expected):
    if source.parent.resolve(strict=True) != source.parent or destination.parent.resolve(strict=True) != destination.parent:
        raise ValueError('An installer slot has a replaced parent.')
    if _identity(source) != expected or _identity(destination) is not None:
        raise ValueError('An installer slot is occupied, missing or replaced.')
    if source.parent.stat().st_dev != destination.parent.stat().st_dev:
        raise ValueError('Installer slots are on different volumes.')
    rename_excl(source, destination)
    _sync(source.parent)
    if source.parent != destination.parent:
        _sync(destination.parent)


class _LegacyPublication:
    """Keep the existing receipt reader and transient object identities for v1 installations."""
    def identity(self, path):
        return _identity(path)

    def read(self, path):
        return _record(path)

    def write(self, path, body):
        _write(path, body)

    def rename(self, source, destination, expected):
        _rename(source, destination, expected)


LEGACY_PUBLICATION = _LegacyPublication()


class EnrolledReceipts:
    """Bind two disjoint receipt types to a verified, one-volume issuer enrollment."""

    def __init__(self, cutover_root, transaction, key, enrollment_digest, volume):
        root = Path(cutover_root)
        if (not isinstance(transaction, str) or not re.fullmatch(r'[0-9a-f]{32}', transaction)
                or not isinstance(enrollment_digest, str) or not re.fullmatch(r'[0-9a-f]{64}', enrollment_digest)
                or not isinstance(key, bytes) or len(key) != 32):
            raise ValueError('An authenticated installer enrollment and transaction are required.')
        self.root, self.transaction, self.volume = root, transaction, volume
        self._key, self._enrollment = key, enrollment_digest
        self._root_id = self._private_id(root)
        self.checkpoint_path = root/'v2'/'checkpoints'/transaction/'receipt.json'
        self.publication_path = root/'v2'/'publications'/(str(uuid.UUID(hex=transaction))+'.json')

    def _private_id(self, path):
        identity = self.volume.identity_at(path)
        item = path.lstat()
        if (identity is None or identity[1] != item.st_ino or not stat.S_ISDIR(item.st_mode)
                or item.st_uid != os.getuid() or stat.S_IMODE(item.st_mode) != 0o700):
            raise ValueError('The selected receipt storage must be a private directory.')
        return identity

    def publication(self, moves):
        return _EnrolledPublication(self, moves)

    def missing_apps_publication(self, moves, action, anchors):
        return _MissingAppsReceipts(self, moves, action, anchors)

    def scope(self, purpose, path, slot_parents=()):
        if ((purpose, path) not in (('checkpoint', self.checkpoint_path), ('publication', self.publication_path))
                or self._private_id(self.root) != self._root_id):
            raise ValueError('The selected installer receipt or enrollment root changed.')
        parents = []
        folder = path.parent
        while folder != self.root:
            parents.append(self._private_id(folder))
            folder = folder.parent
        selected = []
        for folder in slot_parents:
            observed = self.volume.identity_at(folder)
            if observed is None or not folder.is_dir():
                raise ValueError('A selected publication parent is unavailable.')
            selected.append([hashlib.sha256(os.fsencode(folder)).hexdigest(), observed])
        return {'purpose': purpose, 'transaction': self.transaction, 'enrollment': self._enrollment,
                'root': self._root_id, 'receiptDirectories': parents, 'slotParents': selected}

    def _mac(self, scope, body):
        raw = json.dumps([scope, body], sort_keys=True, separators=(',', ':'), allow_nan=False).encode('ascii')
        return hmac.digest(self._key, b'zeroos-enrolled-installer-receipt-v2\0' + raw, 'sha256').hex()

    @contextmanager
    def directory(self, path, expected):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if self.volume.identity(fd) != expected or self.volume.identity_at(path) != expected:
                raise ValueError('An enrolled installer directory was replaced.')
            yield fd
        finally:
            os.close(fd)

    def write(self, path, body, scope):
        """Atomic replacement anchored to the authenticated and held directory."""
        scratch = path.name + '.tmp-' + str(uuid.uuid4())
        with self.directory(path.parent, scope['receiptDirectories'][0]) as parent:
            fd = os.open(scratch, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=parent)
            with os.fdopen(fd, 'wb') as stream:
                stream.write(self.encode(scope, body))
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(scratch, path.name, src_dir_fd=parent, dst_dir_fd=parent)
            os.fsync(parent)

    def encode(self, scope, body):
        body = {'format': 'zeroos-enrolled-receipt/2', 'body': body, 'mac': self._mac(scope, body)}
        return json.dumps(body, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('ascii')

    def decode(self, scope, raw):
        value = json.loads(raw)
        if (not isinstance(value, dict) or set(value) != {'format', 'body', 'mac'}
                or value['format'] != 'zeroos-enrolled-receipt/2' or not isinstance(value['mac'], str)
                or not re.fullmatch(r'[0-9a-f]{64}', value['mac'])
                or not hmac.compare_digest(value['mac'], self._mac(scope, value['body']))):
            raise ValueError('The installer receipt did not authenticate in the selected scope.')
        return value['body']


class _ReverseReceipt:
    """One recovery invocation. Only a verified read or our own publication sets its pin."""
    def __init__(self, path, parent, volume):
        self.path, self.parent, self.volume = path, parent, volume
        self.pin = None
        self.armed = False

    def observe(self, name):
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=self.parent)
        with os.fdopen(fd, 'rb') as stream:
            before = os.fstat(fd)
            if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1
                    or stat.S_IMODE(before.st_mode) != 0o600 or before.st_size > 8192):
                raise ValueError('Invalid enrolled recovery receipt.')
            identity = self.volume.identity(fd)
            raw = stream.read(8193)
            after = os.fstat(fd)
            named = os.stat(name, dir_fd=self.parent, follow_symlinks=False)
            if (not os.path.samestat(after, named) or after.st_ctime_ns != before.st_ctime_ns
                    or after.st_ctime_ns != named.st_ctime_ns or len(raw) != before.st_size):
                raise ValueError('The recovery receipt changed.')
            return raw, (identity, hashlib.sha256(raw).digest())

    def checked(self):
        pin, self.pin = self.pin, None
        raw, current = self.observe(self.path.name)
        if pin is None or pin != current:
            raise ValueError('The recovery receipt changed.')
        self.pin = pin
        return raw

    def read(self, path, decode):
        if self.armed:
            return _validated_record(path, decode, read_raw=lambda _: self.checked())
        self.armed = True
        raw, pin = self.observe(path.name)
        body = _validated_record(path, decode, read_raw=lambda _: raw)
        self.pin = pin
        return body

    def write(self, raw, check_scope):
        self.checked()
        name = self.path.name + '.tmp-' + str(uuid.uuid4())
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=self.parent)
        with os.fdopen(fd, 'wb') as stream:
            moved = False
            try:
                stream.write(raw)
                stream.flush()
                os.fsync(fd)
                written = (self.volume.identity(fd), hashlib.sha256(raw).digest())
                if self.observe(name)[1] != written:
                    raise ValueError('The prepared recovery receipt changed.')
                check_scope()
                self.checked()
                named = os.stat(name, dir_fd=self.parent, follow_symlinks=False)
                if not os.path.samestat(os.fstat(fd), named):
                    raise ValueError('The prepared recovery receipt changed.')
                os.replace(name, self.path.name, src_dir_fd=self.parent, dst_dir_fd=self.parent)
                moved = True
                os.fsync(self.parent)
                self.pin = written
                self.checked()
            except BaseException:
                self.pin = None
                if not moved:
                    try:
                        named = os.stat(name, dir_fd=self.parent, follow_symlinks=False)
                    except FileNotFoundError:
                        pass
                    else:
                        if os.path.samestat(os.fstat(fd), named):
                            os.unlink(name, dir_fd=self.parent)
                            os.fsync(self.parent)
                raise


class _EnrolledPublication:
    version2_orders = STEP_ORDERS

    def __init__(self, records, moves):
        self.records = records
        self.path = records.publication_path
        self.slots = frozenset(slot for move in moves for slot in (move.source, move.destination))
        self.parents = tuple(sorted({slot.parent for slot in self.slots}))
        self._scope = None
        self._reverse = None

    @contextmanager
    def recovering(self):
        self._check(self.path)
        if self._reverse is not None:
            raise ValueError('Publication recovery is already active.')
        with self.records.directory(self.path.parent, self._scope['receiptDirectories'][0]) as parent:
            self._reverse = _ReverseReceipt(self.path, parent, self.records.volume)
            try:
                yield
            finally:
                self._reverse = None

    def _observe(self):
        return self.records.scope('publication', self.path, self.parents)

    def _check(self, path):
        try:
            current = self._observe()
            if self._scope is None:
                self._scope = current
            if path != self.path or current != self._scope:
                raise ValueError('The selected publication storage or parents changed.')
        except (OSError, ValueError):
            if self._reverse is not None:
                self._reverse.pin = None
            raise

    def identity(self, path):
        self._check(self.path)
        if path not in self.slots:
            raise ValueError('This slot is outside the verified publication plan.')
        return self.records.volume.identity_at(path)

    def read(self, path):
        self._check(path)
        def open_body(raw):
            body = self.records.decode(self._scope, raw)
            if not isinstance(body, dict) or body.get('version') != 2:
                raise ValueError('Only a freshly enrolled app publication is supported.')
            return body
        if self._reverse is not None:
            return self._reverse.read(path, open_body)
        return _validated_record(path, open_body, version2_orders=self.version2_orders)

    def write(self, path, body):
        self._check(path)
        if self._reverse is not None:
            self._reverse.write(self.records.encode(self._scope, body), lambda: self._check(path))
        else:
            self.records.write(path, body, self._scope)

    def rename(self, source, destination, expected):
        self._check(self.path)
        if source not in self.slots or destination not in self.slots:
            raise ValueError('A rename is outside the selected publication slots.')
        parent_ids = dict(zip(self.parents, (pair[1] for pair in self._scope['slotParents'])))
        with ExitStack() as held:
            src = held.enter_context(self.records.directory(source.parent, parent_ids[source.parent]))
            dst = held.enter_context(self.records.directory(destination.parent, parent_ids[destination.parent]))
            obj = os.open(source.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=src)
            try:
                if (self.records.volume.identity(obj) != expected
                        or not os.path.samestat(os.fstat(obj), os.stat(source.name, dir_fd=src, follow_symlinks=False))
                        or self.identity(destination) is not None):
                    raise ValueError('A selected publication slot changed before rename.')
                if self._reverse is not None:
                    self._reverse.checked()
                    self._check(self.path)
                    if not os.path.samestat(os.fstat(obj), os.stat(source.name, dir_fd=src, follow_symlinks=False)):
                        raise ValueError('A selected publication slot changed before rename.')
                _rename_restore_exclusive(src, source.name, dst, destination.name)
                os.fsync(src)
                os.fsync(dst)
            finally:
                os.close(obj)


class _MissingAppsReceipts(_EnrolledPublication):
    """The authenticated missing-apps action has only forward moves and forward receipts."""

    def __init__(self, owner, moves, action, anchors):
        orders = {'place-apps': PAIR_STEPS[2:], 'update-apps-absent': STEPS[2:]}
        steps = tuple(move.step for move in moves)
        if action not in orders or steps != orders[action] or anchors[-1:] != [['missing-apps-v1', action]]:
            raise ValueError('The placement differs from its verified action.')
        super().__init__(owner, moves)
        self.version2_orders = (steps,)
        self.binding = _bound(moves, anchors)
        self.forward_moves = frozenset((move.source, move.destination) for move in moves)

    def _verify_body(self, body):
        if (body.get('version') != 2 or body.get('binding') != self.binding
                or tuple(body['steps']) != self.version2_orders[0]
                or body['state'] not in ('prepared', 'publishing', 'checking-startup', 'committed')
                or body['undone'] != 0 or body['failure'] is not None):
            raise ValueError('The receipt differs from the verified forward placement.')

    def recovering(self):
        raise ValueError('This placement has no reverse operation.')

    def read(self, path):
        body = super().read(path)
        self._verify_body(body)
        return body

    def write(self, path, body):
        self._verify_body(body)
        super().write(path, body)

    def rename(self, source, destination, expected):
        if (source, destination) not in self.forward_moves:
            raise ValueError('The move is outside the verified forward placement.')
        super().rename(source, destination, expected)


def _fresh_publication_scope(path, moves, volume, volume_uuid):
    if (type(volume_uuid) is not int or not 0 < volume_uuid < 1 << 128
            or not path.is_absolute() or not RECEIPT_NAME.fullmatch(path.name)
            or tuple(move.step for move in moves) != STEPS[2:]):
        raise ValueError('A verified Fresh publication plan is required.')
    slots = {name for move in moves for name in (move.source, move.destination)}
    if len(slots) != 2 * len(moves) or path in slots or any(not name.is_absolute() for name in slots):
        raise ValueError('Fresh publication slots overlap or are unavailable.')
    parents = {}
    for parent in sorted({path.parent, *(slot.parent for slot in slots)}):
        observed = volume.identity_at(parent)
        if observed is None or observed[0] != volume_uuid:
            raise ValueError('The Fresh publication is outside its verified Data volume.')
        parents[parent] = observed
    return parents


def _fresh_anchors(anchors, parents):
    return [*anchors, {'freshPublicationParents': [[str(path), identity] for path, identity in parents.items()]}]


def fresh_publication_anchors(path, moves, anchors, volume, volume_uuid):
    """Bind the receipt to stable parent identities while preparing the approved Fresh move plan."""
    bound, _ = _fresh_prepared_scope(path, moves, anchors, volume, volume_uuid)
    return bound


def _fresh_prepared_scope(path, moves, anchors, volume, volume_uuid):
    parents = _fresh_publication_scope(path, moves, volume, volume_uuid)
    for move in moves:
        identity = volume.identity_at(move.source)
        if identity is None or identity[0] != volume_uuid or volume.identity_at(move.destination) is not None:
            raise ValueError('A Fresh prepared slot is unavailable or outside its verified Data volume.')
    return _fresh_anchors(anchors, parents), parents


@contextmanager
def _fresh_pending_publication(path, moves, volume, parents, *, create_anchors=None):
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        yield _FreshPendingPublication(path, moves, volume, parents, fd, create_anchors=create_anchors)
    finally:
        os.close(fd)


class _FreshPendingPublication:
    """Adapt v2 Fresh receipt identities to a volume freshly verified against the attempt."""

    def __init__(self, path, moves, volume, parents, history, *, create_anchors=None):
        self._attach(path, moves, volume, parents, history)
        if create_anchors is not None:
            self._check_history()
            self._receipt = None
            self._receipt_pin = None
            self.receipt_device = os.fstat(history).st_dev
            begin(path, moves, anchors=create_anchors, records=self)
            return
        raw, self._receipt_pin = self._observe_member(path.name)
        self._receipt = _validated_record(path, json.loads, read_raw=lambda _: raw)
        devices = {value[0] for value in self._receipt['identities']}
        if (self._receipt['version'] != 2 or len(devices) != 1
                or any(identity[1] == 0 for identity in self._receipt['identities'])):
            raise ValueError('The Fresh publication receipt has invalid slot identities.')
        self.receipt_device = devices.pop()

    def _attach(self, path, moves, volume, parents, history):
        self.path = path
        self.slots = {name for move in moves for name in (move.source, move.destination)}
        self.volume = volume
        self.parents = parents
        self._history = history

    @staticmethod
    def _encode_receipt(body):
        return (json.dumps(body, sort_keys=True)+'\n').encode()

    def _matching_parent(self, path):
        if self.volume.identity_at(path.parent) != self.parents[path.parent]:
            raise ValueError('A Fresh publication parent was replaced.')

    def _check_history(self):
        info = os.fstat(self._history)
        if (self.volume.identity(self._history) != self.parents[self.path.parent]
                or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700):
            raise ValueError('The Fresh publication history changed.')
        self._matching_parent(self.path)

    def _observe_member(self, name):
        self._check_history()
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(name, flags, dir_fd=self._history)
        with os.fdopen(fd, 'rb') as stream:
            before = os.fstat(fd)
            if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1
                    or stat.S_IMODE(before.st_mode) != 0o600 or before.st_size > 8192):
                raise ValueError('The Fresh publication receipt is not a private bounded file.')
            identity = self.volume.identity(fd)
            raw = stream.read(8193)
            after = os.fstat(fd)
            named = os.stat(name, dir_fd=self._history, follow_symlinks=False)
            if (len(raw) != before.st_size or after.st_size != before.st_size
                    or after.st_ctime_ns != before.st_ctime_ns or not os.path.samestat(after, named)):
                raise ValueError('The Fresh publication receipt changed during observation.')
            self._check_history()
        return raw, (identity, hashlib.sha256(raw).digest())

    def _expect_member(self, name, pin):
        try:
            if self._observe_member(name)[1] == pin:
                return
        except (OSError, ValueError) as error:
            raise ValueError('The Fresh publication receipt changed.') from error
        raise ValueError('The Fresh publication receipt changed.')

    def _check_receipt(self):
        # A failed check must also disarm the generic rollback error-status write.
        prior = self._receipt_pin
        self._receipt_pin = None
        if prior is None:
            raise ValueError('The Fresh publication receipt changed.')
        self._expect_member(self.path.name, prior)
        self._receipt_pin = prior
        return prior

    def receipt_identity(self):
        """Carry the already verified file identity and byte digest out of Fresh Apply."""
        identity, digest = self._check_receipt()
        return tuple(identity), digest.hex()

    def identity(self, path):
        if path not in self.slots:
            raise ValueError('This slot is outside the verified Fresh publication plan.')
        self._matching_parent(path)
        observed = self.volume.identity_at(path)
        if observed is None:
            return None
        if observed[0] != self.parents[path.parent][0]:
            raise ValueError('A Fresh publication slot is outside its verified Data volume.')
        return [self.receipt_device, observed[1]]

    def read(self, path):
        if path != self.path:
            raise ValueError('This receipt is outside the verified Fresh publication plan.')
        self._check_receipt()
        return deepcopy(self._receipt)

    def write(self, path, body):
        if path != self.path:
            raise ValueError('This receipt is outside the verified Fresh publication plan.')
        creating = self._receipt is None
        if creating:
            self._check_history()
        prior = None if creating else self._check_receipt()
        self._receipt_pin = None
        raw = self._encode_receipt(body)
        name = path.name + '.tmp-' + str(uuid.uuid4())
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(name, flags, 0o600, dir_fd=self._history)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(fd)
            staged = os.fstat(fd)
            written = (self.volume.identity(fd), hashlib.sha256(raw).digest())
            self._expect_member(name, written)
            if not creating:
                self._expect_member(path.name, prior)
            current = os.stat(name, dir_fd=self._history, follow_symlinks=False)
            if (not os.path.samestat(staged, current) or current.st_ctime_ns != staged.st_ctime_ns
                    or current.st_size != staged.st_size):
                raise ValueError('The Fresh publication receipt changed.')
            if creating:
                _rename_restore_exclusive(self._history, name, self._history, path.name)
            else:
                os.replace(name, path.name, src_dir_fd=self._history, dst_dir_fd=self._history)
            os.fsync(self._history)
            self._expect_member(path.name, written)
        self._receipt = deepcopy(body)
        self._receipt_pin = written

    def rename(self, source, destination, expected):
        if source not in self.slots or destination not in self.slots:
            raise ValueError('A rename is outside the verified Fresh publication plan.')
        with ExitStack() as held:
            handles = {}
            for parent in sorted({source.parent, destination.parent}):
                fd = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                held.callback(os.close, fd)
                if (self.volume.identity(fd) != self.parents[parent]
                        or not os.path.samestat(os.fstat(fd), parent.lstat())):
                    raise ValueError('A Fresh publication parent changed before rename.')
                handles[parent] = fd
            src, dst = handles[source.parent], handles[destination.parent]
            obj = os.open(source.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=src)
            held.callback(os.close, obj)
            if (self.volume.identity(obj) != [self.parents[source.parent][0], expected[1]]
                    or self.identity(destination) is not None):
                raise ValueError('A Fresh publication slot changed before rename.')
            self._check_receipt()
            if (any(not os.path.samestat(os.fstat(fd), parent.lstat()) for parent, fd in handles.items())
                    or not os.path.samestat(os.fstat(obj), os.stat(source.name, dir_fd=src, follow_symlinks=False))):
                raise ValueError('A Fresh publication slot changed before rename.')
            _rename_restore_exclusive(src, source.name, dst, destination.name)
            os.fsync(src)
            if src != dst:
                os.fsync(dst)


def recover_fresh_publication(path, moves, *, anchors, volume, volume_uuid, verify_selection):
    """Recover a pending Fresh receipt under the installation lock and verified attempt scope."""
    parents = _fresh_publication_scope(path, moves, volume, volume_uuid)
    bound = _fresh_anchors(anchors, parents)
    with _fresh_pending_publication(path, moves, volume, parents) as records:
        receipt = _verify_binding(path, moves, bound, records=records)
        _require_fresh_frontier(receipt, moves, records)
        verify_selection()
        recover(path, moves, anchors=bound, records=records, verify_originals=verify_selection)
        return report(path, records=records)


def _require_fresh_frontier(receipt, moves, records):
    if receipt['state'] not in ('prepared', 'publishing', 'checking-startup',
                                'rolling-back', 'rollback-incomplete', 'rolled-back'):
        raise ValueError('The Fresh publication is not pending recovery.')
    whole = receipt['intent'] - receipt['undone']
    frontiers = {whole} if receipt['state'] in ('prepared', 'checking-startup', 'rolled-back') else {
        whole, max(0, whole-1),
    }
    observed = [(records.identity(move.source), records.identity(move.destination)) for move in moves]
    expected = receipt['identities']
    if not any(observed == [(None, identity) if index < frontier else (identity, None)
                           for index, identity in enumerate(expected)] for frontier in frontiers):
        raise ValueError('A Fresh publication slot is occupied, missing or replaced.')


def begin(path, moves, *, anchors, records=LEGACY_PUBLICATION):
    """Record the prepared exact objects before publishing any selected slot."""
    steps = [move.step for move in moves]
    orders = records.version2_orders if isinstance(records, _MissingAppsReceipts) else STEP_ORDERS
    if tuple(steps) not in orders or os.path.lexists(path):
        raise ValueError('New installation journal required.')
    slots = {slot: records.identity(slot) for move in moves for slot in (move.source, move.destination)}
    ids = [slots[move.source] for move in moves]
    if any(item is None for item in ids) or len({tuple(i) for i in ids}) != len(ids):
        raise ValueError('Prepared installer slots are unavailable or ambiguous.')
    for move, expected in zip(moves, ids):
        if slots[move.source] != expected or slots[move.destination] is not None:
            raise ValueError('The prepared installation contains conflicting slots.')
        slots[move.source], slots[move.destination] = None, expected
    records.write(path, dict(version=2, binding=_bound(moves, anchors), steps=steps, state='prepared',
                      intent=0, undone=0, failure=None, identities=ids))


def record_preparation_failure(path):
    if os.path.lexists(path):
        raise ValueError('New installation receipt required.')
    _write(path, dict(version=1, binding='0'*64, steps=[], state='preparation-failed',
                      intent=0, undone=0, failure='preparation', identities=[]))


def _verify_binding(path, moves, anchors, *, records=LEGACY_PUBLICATION):
    value = records.read(path)
    if value['steps'] != [m.step for m in moves] or value['binding'] != _bound(moves, anchors):
        raise ValueError('Recovery record does not match the verified installation.')
    return value


def owned_originals(path, moves, *, anchors, records=LEGACY_PUBLICATION):
    """Locate the exact old app directories for signature/inventory revalidation."""
    value = _verify_binding(path, moves, anchors, records=records)
    found = {}
    for move, expected in zip(moves, value['identities']):
        if move.step not in RETAIN:
            break
        found[move.step] = _find_original(move, expected, records=records)
    return found


def _find_original(move, expected, *, records=LEGACY_PUBLICATION):
    candidates = [path for path in (move.source, move.destination) if records.identity(path) == expected]
    if len(candidates) != 1:
        raise ValueError('The retained app is missing or replaced.')
    return candidates[0]


def recovery_steps(path):
    return tuple(_record(path)['steps'])


def recovery_original(path, move):
    """Locate an original before verifying its bytes and the full recovery binding."""
    value = _record(path)
    if move.step not in RETAIN or move.step not in value['steps']:
        raise ValueError('No retained app was recorded.')
    return _find_original(move, value['identities'][value['steps'].index(move.step)])


def verify_recovery_slots(path, moves, *, anchors, expected, stamped, records):
    """Confirm a legal physical frontier before the enrolled engine can restore data."""
    value = _verify_binding(path, moves, anchors, records=records)
    if value != expected:
        raise ValueError('The update receipt changed during recovery admission.')
    state, intent = value['state'], value['intent']
    if stamped:
        if state not in ('checking-startup', 'committed') or intent != len(moves):
            raise ValueError('The checked installation is outside its commit frontier.')
        frontiers = (intent,)
    elif state in ('prepared', 'rolled-back'):
        frontiers = (0,)
    elif state == 'checking-startup':
        frontiers = (intent,)
    elif state in ('publishing', 'rolling-back', 'rollback-incomplete'):
        pending = intent - value['undone']
        frontiers = (max(0, pending - 1), pending)
    else:
        raise ValueError('The update cannot return to its previous installed pair.')

    slots = {slot: None for move in moves for slot in (move.source, move.destination)}
    slots.update((move.source, identity) for move, identity in zip(moves, value['identities']))
    observed = {slot: records.identity(slot) for slot in slots}
    compatible = 0 in frontiers and slots == observed
    for index, (move, identity) in enumerate(zip(moves[:max(frontiers)], value['identities']), start=1):
        if slots[move.source] != identity or slots[move.destination] is not None:
            raise ValueError('The update receipt names incompatible moves.')
        slots[move.source], slots[move.destination] = None, identity
        if index in frontiers and slots == observed:
            compatible = True
    if (not compatible or any(records.identity(slot) != identity for slot, identity in observed.items())
            or _verify_binding(path, moves, anchors, records=records) != value):
        raise ValueError('An installer slot is occupied, missing or replaced.')


def recover(path, moves, *, anchors, interrupted=True, verify_originals=None, failure=None, records=LEGACY_PUBLICATION):
    """Retry the recorded reverse moves. This never reopens canonical data."""
    if isinstance(records, _EnrolledPublication):
        with records.recovering():
            return _recover_moves(path, moves, anchors, interrupted, verify_originals, failure, records)
    return _recover_moves(path, moves, anchors, interrupted, verify_originals, failure, records)


def _recover_moves(path, moves, anchors, interrupted, verify_originals, failure, records):
    value = _verify_binding(path, moves, anchors, records=records)
    if value['state'] == 'committed':
        raise ValueError('A completed update needs a separate rollback check.')
    if value['state'] in ('restoring-apps', 'apps-restored'):
        raise ValueError('Continue with the app-only recovery command.')
    if value['state'] == 'rolled-back':
        return
    if value['state'] == 'checking-startup' and failure is None:
        failure = 'startup-interrupted'
    value['state'] = 'rolling-back'
    value['failure'] = value['failure'] or failure or ('interrupted' if interrupted else 'publication')
    records.write(path, value)
    try:
        if verify_originals:
            verify_originals()
        while value['undone'] < value['intent']:
            index = value['intent'] - value['undone'] - 1
            move, expected = moves[index], value['identities'][index]
            if records.identity(move.source) != expected:
                records.rename(move.destination, move.source, expected)
            else:
                if records.identity(move.destination) is not None:
                    raise ValueError('An installer slot is occupied, missing or replaced.')
                # Repeat the directory flush if an interrupted undo returned the object
                # before it was able to persist its receipt.
                _sync(move.source.parent)
                if move.source.parent != move.destination.parent:
                    _sync(move.destination.parent)
            value['undone'] += 1
            records.write(path, value)
        initial = {slot: None for move in moves for slot in (move.source, move.destination)}
        initial.update((move.source, expected) for move, expected in zip(moves, value['identities']))
        if any(records.identity(slot) != expected for slot, expected in initial.items()):
            raise ValueError('An installer slot is occupied, missing or replaced.')
        value['state'] = 'rolled-back'
        records.write(path, value)
    except Exception:
        value['state'] = 'rollback-incomplete'
        records.write(path, value)
        raise


def restore_fresh_app_pair(path, moves, *, anchors, volume, volume_uuid, verify_app, verify_restored_pair):
    """Use the verified original Fresh scope for app-only recovery after the live selection changed."""
    parents = _fresh_publication_scope(path, moves, volume, volume_uuid)
    with _fresh_pending_publication(path, moves, volume, parents) as records:
        _verify_binding(path, moves, _fresh_anchors(anchors, parents), records=records)
        pair = [move for move in moves if move.step in PAIR_STEPS]
        restore_app_pair(path, pair, verify_app=verify_app, verify_restored_pair=verify_restored_pair, records=records)
        return report(path, records=records)


def restore_app_pair(path, pair, *, verify_app, verify_restored_pair, records=LEGACY_PUBLICATION):
    """Reverse the fixed app moves after a changed data selection. Caller holds the installation lock."""
    value = records.read(path)
    recorded = tuple(step for step in value['steps'] if step in PAIR_STEPS)
    if (value['state'] not in ('rollback-incomplete', 'restoring-apps', 'apps-restored')
            or value['failure'] != 'selection-changed' or value['intent'] != len(value['steps'])
            or value['undone'] or recorded not in (PAIR_STEPS, PAIR_STEPS[2:])
            or tuple(move.step for move in pair) != recorded):
        raise ValueError('This receipt does not describe a recoverable app pair.')
    identities = [value['identities'][value['steps'].index(move.step)] for move in pair]
    current = dict.fromkeys(slot for move in pair for slot in (move.source, move.destination))
    current.update((move.source, expected) for move, expected in zip(pair, identities))
    for move, expected in zip(pair, identities):
        current[move.source], current[move.destination] = None, expected
    reverse = list(reversed(list(zip(pair, identities))))
    expected_frontiers = [current.copy()]
    for move, expected in reverse:
        current[move.source], current[move.destination] = expected, None
        expected_frontiers.append(current.copy())
    observed = {slot: records.identity(slot) for slot in current}
    if observed not in expected_frontiers:
        raise ValueError('An app slot is missing, replaced or outside the recorded recovery order.')
    progress = expected_frontiers.index(observed)
    if (value['state'] == 'rollback-incomplete' and progress
            or value['state'] == 'apps-restored' and progress != len(reverse)):
        raise ValueError('The app slots changed outside this recovery.')
    for move, expected in zip(pair, identities):
        original = _find_original(move, expected, records=records)
        verify_app(move.step, original)
    if value['state'] == 'apps-restored':
        verify_restored_pair()
        return
    value['state'] = 'restoring-apps'
    records.write(path, value)
    # A previous runner can have died immediately after an app rename.
    # Flush every parent again before the final receipt in that case.
    for move, expected in reverse[progress:]:
        records.rename(move.destination, move.source, expected)
    if any(records.identity(slot) != expected for slot, expected in expected_frontiers[-1].items()):
        raise ValueError('The restored app slots changed before recovery completed.')
    for folder in {slot.parent for slot in current}:
        _sync(folder)
    verify_restored_pair()
    value['state'] = 'apps-restored'
    records.write(path, value)


def quarantine_bad_receipt(path):
    """Retain one unreadable history entry after the caller independently proves the installed pair."""
    if not RECEIPT_NAME.fullmatch(path.name):
        raise ValueError('Choose the exact installation receipt.')
    try:
        _record(path)
    except ValueError:
        pass
    else:
        raise ValueError('This receipt is readable. Use its displayed recovery action.')
    info = path.lstat()
    if info.st_uid != os.getuid() or stat.S_ISDIR(info.st_mode):
        raise ValueError('This history entry cannot be moved safely.')
    quarantine = path.parent/'quarantine'
    quarantine.mkdir(mode=0o700, exist_ok=True)
    actual = quarantine.lstat()
    if (not stat.S_ISDIR(actual.st_mode) or actual.st_uid != os.getuid() or stat.S_IMODE(actual.st_mode) != 0o700
            or quarantine.resolve(strict=True) != quarantine):
        raise ValueError('Installer quarantine is unavailable.')
    rename_excl(path, quarantine/path.name)
    _sync(quarantine)
    _sync(path.parent)


def publish_closed(path, moves, *, anchors, records=LEGACY_PUBLICATION):
    """Publish verified slots without committing. Caller owns the installation lock."""
    value = _verify_binding(path, moves, anchors, records=records)
    if value['state'] != 'prepared':
        raise ValueError('An interrupted installation must be recovered first.')
    for index, move in enumerate(moves):
        value.update(intent=index+1, state='publishing')
        records.write(path, value)
        records.rename(move.source, move.destination, value['identities'][index])
    value['state'] = 'checking-startup'
    records.write(path, value)


def _verify_published_slots(value, moves, records):
    if value['state'] not in ('checking-startup', 'committed') or value['intent'] != len(moves):
        raise ValueError('The checked installation is outside its commit frontier.')
    final = {move.source: None for move in moves}
    final.update((move.destination, identity) for move, identity in zip(moves, value['identities']))
    if any(records.identity(slot) != identity for slot, identity in final.items()):
        raise ValueError('A checked installation slot changed before commit.')


def verify_published_slots(path, moves, *, anchors, records):
    record = _verify_binding(path, moves, anchors, records=records)
    _verify_published_slots(record, moves, records)
    if _verify_binding(path, moves, anchors, records=records) != record:
        raise ValueError('The placement receipt changed during verification.')


def commit_checked(path, moves, *, anchors, records=LEGACY_PUBLICATION):
    """Finish publication after the calling installer verifies startup and its commit fence."""
    value = _verify_binding(path, moves, anchors, records=records)
    _verify_published_slots(value, moves, records)
    if value['state'] == 'checking-startup':
        value['state'] = 'committed'
        records.write(path, value)


def publish(path, moves, *, anchors, verify_originals=None, check_startup, records=LEGACY_PUBLICATION):
    """Apply prepared moves. Attempt automatic rollback on a normal failure."""
    value = _verify_binding(path, moves, anchors, records=records)
    if value['state'] != 'prepared':
        raise ValueError('An interrupted installation must be recovered first.')
    try:
        publish_closed(path, moves, anchors=anchors, records=records)
        check_startup()
        commit_checked(path, moves, anchors=anchors, records=records)
    except Exception as error:
        try:
            reason = error.reason if isinstance(error, StartupFailure) and error.reason in STARTUP_FAILURES else None
            if reason is None and _verify_binding(path, moves, anchors, records=records)['state'] == 'checking-startup':
                reason = 'startup-failed'
            recover(path, moves, anchors=anchors, interrupted=False, verify_originals=verify_originals, failure=reason, records=records)
        except Exception as rollback:
            raise ValueError('Installation failed. Rollback is incomplete. The files were retained.') from rollback
        raise ValueError('Installation failed. The published files were rolled back.') from error


def report(path, *, records=LEGACY_PUBLICATION):
    """Sanitized read-only view. No paths, package hashes or raw errors."""
    value = records.read(path)
    intent = value['intent']
    messages = {
        'prepared': 'The verified files are ready to publish.',
        'publishing': 'Publication was interrupted. Recover this receipt before trying again.',
        'checking-startup': 'The installer startup check was interrupted. Recover this receipt before starting zeroOS.',
        'committed': ('The app pair was published and passed the isolated startup check.' if value['version'] in (2, 3)
                      else 'The verified app pair was published. Startup is a separate check.'),
        'rolling-back': 'Rollback is in progress or was interrupted.',
        'rolled-back': 'The previous version was put back. Your chats, files and settings were not changed.',
        'rollback-incomplete': 'The installer could not complete rollback safely. The affected files were retained.',
        'preparation-failed': 'Preparation failed before any app or release was published.',
        'restoring-apps': 'App recovery was interrupted. Continue the recovery on this computer.',
        'apps-restored': 'The previous zeroOS and ZER0 apps were restored. This recovery changed only those apps.',
    }
    reasons = {
        None: None,
        'preparation': 'The installer could not prepare and verify the incoming files.',
        'publication': 'The installer could not publish the expected files.',
        'interrupted': 'The installer was interrupted while publishing files.',
        'startup-failed': 'An incoming executable could not start or returned an error.',
        'startup-unhealthy': 'The new version of zeroOS didn’t start correctly.',
        'startup-timeout': 'The isolated startup check did not respond in time.',
        'startup-interrupted': 'The installer was interrupted during the isolated startup check.',
        'selection-changed': 'The selected data or configuration changed during the startup check.',
    }
    failure = value['failure']
    step = value['steps'][intent-1] if intent else 'prepare'
    if value['state'] == 'checking-startup' or failure in STARTUP_FAILURES:
        step = 'startup-check'
    state = value['state']
    message = messages[state]
    previous_restored = state in ('rolled-back', 'apps-restored') and 'retain-controller' in value['steps']
    next_step = None
    if state == 'rolled-back':
        if previous_restored:
            next_step = 'You can open zeroOS and keep working. The installer will tell you when updates are available.'
        else:
            message = 'The installer removed the files it added. Your chats, files and settings were not changed.'
            next_step = 'Open the installer to review the setup checks before trying again.'
    elif state == 'apps-restored':
        if previous_restored:
            next_step = 'Check Backup & Recovery before opening zeroOS with the restored apps.'
        else:
            message = 'The installer set aside the new app folders. This recovery left the runtime and your data in place.'
            next_step = 'Keep the installer files and have the incomplete setup checked before you install again.'
    elif state == 'restoring-apps' or state == 'rollback-incomplete' and failure == 'selection-changed':
        next_step = ('Keep the installer files and use app-only recovery on this computer with both verified releases.'
                     if 'retain-controller' in value['steps'] else
                     'Keep the installer files and use app-only recovery on this computer with the verified setup package.')
    elif state not in TERMINAL_STATES:
        next_step = 'Keep the installer files and review the recovery instructions on this computer before opening zeroOS.'
    return dict(state=state, step=step, failure=failure, reason=reasons[failure],
                reversed=sum(step in PAIR_STEPS for step in value['steps']) if state == 'apps-restored' else value['undone'],
                attempted=intent, message=message, nextStep=next_step, previousRestored=previous_restored)


def _finished_fresh(path, raw):
    """INST-206: a version-3 Fresh receipt counts as finished only through the one shared observation."""
    from installer_mapped_fresh_launch import observe_finished
    from installer_volume_identity import system_data_volume
    from native_installation import SUPPORT

    home = path.parent.parent
    for _ in Path(SUPPORT).parts:
        home = home.parent
    try:
        with system_data_volume() as volume:
            observe_finished(path, raw, home=home, volume=volume)
    except (OSError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise ValueError('An installation was interrupted. Recover its receipt before starting another.') from error


def assert_no_pending(history, *, observe_mapped_launch=None):
    """The one installer-history reader (INST-206): is anything unfinished in this history folder?

    Check, Install keeping data, the installed screen, the Update path, the developer installer and the
    launcher all ask here. Version 1 and 2 receipts must be in a terminal state. A version-3 Fresh receipt goes
    to the launcher's own observation when the launcher supplies one (it also selects its runtime), and
    otherwise must record a finished installation. An unknown version is refused. Read-only; grants nothing.
    """
    if not os.path.lexists(history):
        return
    if history.resolve(strict=True) != history or not history.is_dir():
        raise ValueError('Installer history is unavailable.')
    info = history.lstat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError('Installer history must be private to this computer account.')
    for path in history.iterdir():
        if not RECEIPT_NAME.fullmatch(path.name):
            continue
        try:
            raw = _read_private_record(path)
            observed = json.loads(raw)
        except (OSError, ValueError, RecursionError) as error:
            if observe_mapped_launch is not None:
                raise
            raise ValueError('Installation recovery record is unavailable or invalid.') from error
        if type(observed) is dict and observed.get('version') == 3:
            (_finished_fresh if observe_mapped_launch is None else observe_mapped_launch)(path, raw)
            continue
        if report(path)['state'] not in TERMINAL_STATES:
            raise ValueError('An installation was interrupted. Recover its receipt before starting another.')
