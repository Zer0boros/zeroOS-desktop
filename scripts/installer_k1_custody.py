"""Same-run custody for the K1 qualification fixture. No public installer caller."""
from contextlib import ExitStack
import ctypes
from hashlib import sha256
import json
import os
import re
import stat

from backup_inventory import _rename_restore_exclusive
from installer_volume_identity import system_data_volume
from installer_fixture_scope import OWNER_LAB_MARKER, owner_qualification_run
from installer_issuer_runtime import ISSUER_APP, file_pin, issuer_entry
from installer_maintenance_engine import canonical, installer_lock, private_directory, read_object


def _require(condition):
    if not condition:
        raise ValueError('The disposable K1 issuer or its cleanup result could not be verified.')


def _exchange_names(left, left_name, right, right_name):
    # Both names remain present, including across an interruption at the syscall.
    swap = ctypes.CDLL(None,use_errno=True).renameatx_np
    swap.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    swap.restype = ctypes.c_int
    if swap(left, os.fsencode(left_name), right, os.fsencode(right_name), 2) != 0:  # Darwin RENAME_SWAP
        raise OSError(ctypes.get_errno(), 'The disposable K1 issuers could not be exchanged.')


def _exchange(left, right):
    _exchange_names(left, ISSUER_APP, right, ISSUER_APP)


_OPEN = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
_TEMP = '.k1-cleanup.partial'
_SETTLEMENT = '.k1-cleanup-settlement.json'
_LIMIT = 4096


def _result_name(root):
    return 'k1-results-'+root.name+'.json'


def _open_directory(stack, path):
    private_directory(path)
    fd = os.open(path, _OPEN | os.O_DIRECTORY)
    stack.callback(os.close, fd)
    return fd


def _held_record(stack, directory, name, volume, *, partial=False, writable=False):
    try:
        fd = os.open(name, _OPEN | (os.O_RDWR if writable else 0), dir_fd=directory)
    except FileNotFoundError:
        return None
    stack.callback(os.close, fd)
    before = os.fstat(fd)
    _require(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
             and before.st_nlink == 1 and stat.S_IMODE(before.st_mode) == 0o600
             and (0 if partial else 1) <= before.st_size <= _LIMIT)
    identity = volume.identity(fd)
    raw = os.pread(fd, _LIMIT + 1, 0)
    _require(len(raw) == before.st_size)

    def verify():
        current = os.stat(name, dir_fd=directory, follow_symlinks=False)
        after = os.fstat(fd)
        _require(os.path.samestat(current, after) and volume.identity(fd) == identity
                 and after.st_nlink == 1 and after.st_uid == before.st_uid
                 and after.st_mode == before.st_mode and after.st_size == before.st_size
                 and after.st_mtime_ns == before.st_mtime_ns
                 and after.st_ctime_ns == before.st_ctime_ns
                 and os.pread(fd, _LIMIT + 1, 0) == raw)

    verify()
    return fd, raw, verify


def _absent(directory, name):
    try:
        os.stat(name, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        return True
    return False


def _clear_partial(run, raw, check, volume):
    with ExitStack() as stack:
        previous = _held_record(stack, run, _TEMP, volume, partial=True)
        if previous is None:
            return
        fd, prefix, verify = previous
        _require(raw.startswith(prefix))
        check()
        verify()
        os.unlink(_TEMP, dir_fd=run)
        _require(_absent(run, _TEMP) and os.fstat(fd).st_nlink == 0)
        os.fsync(run)


def _publish(run, parent, name, raw, check, volume, previous=None):
    fd = os.open(_TEMP, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=run)
    with os.fdopen(fd, 'wb') as handle, ExitStack() as stack:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
        os.fsync(run)
        staged = _held_record(stack, run, _TEMP, volume)
        _require(staged is not None and staged[1] == raw
                 and os.path.samestat(os.fstat(staged[0]), os.fstat(handle.fileno())))
        check()
        staged[2]()
        if previous is None:
            _rename_restore_exclusive(run, _TEMP, parent, name)
        else:
            previous[2]()
            try:
                _exchange_names(run, _TEMP, parent, name)
            except (OSError, AttributeError):
                _refuse_settlement(run, volume, check)
        os.fsync(parent)
        os.fsync(run)
        check()
        published = _held_record(stack, parent, name, volume)
        _require(published is not None and published[1] == raw
                 and os.path.samestat(os.fstat(published[0]), os.fstat(handle.fileno()))
                 and (previous is not None or _absent(run, _TEMP)))
        return volume.identity(published[0])


def _pin(volume, record):
    return {'identity': volume.identity(record[0]), 'sha256': sha256(record[1]).hexdigest()}


def _write_settlement(run, raw):
    fd = os.open(_SETTLEMENT, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=run)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    os.fsync(run)


def _refuse_settlement(run, volume, check):
    """Record a refusal only where no settlement exists. A settlement is written once:
    an existing COMPLETION, REFUSAL or torn record is never truncated or rewritten."""
    raw = canonical({'schema':1, 'state':'refusal'})
    check()
    if _absent(run, _SETTLEMENT):
        try:
            _write_settlement(run, raw)
        except FileExistsError:
            # Another settlement appeared first; it stays exactly as written.
            pass
    _require(False)


def _complete_exchange(run, final, pending, volume, check):
    try:
        done = json.loads(final[1])
        proof = done.pop('pending', None)
        identity = proof['identity']
        _require(type(proof) is dict and set(proof) == {'identity', 'sha256'}
                 and type(identity) is list and len(identity) == 2
                 and all(type(value) is int and value > 0 for value in identity)
                 and type(proof['sha256']) is str and re.fullmatch('[a-f0-9]{64}', proof['sha256'])
                 and done == {**pending, 'cleanup':'done'} and final[1] == canonical({**done, 'pending':proof}))
        expected = canonical({'schema':1, 'state':'completion', 'result':_pin(volume, final), 'pending':proof})
        with ExitStack() as stack:
            settlement = _held_record(stack, run, _SETTLEMENT, volume)
            displaced = _held_record(stack, run, _TEMP, volume)
            if settlement is not None:
                _require(settlement[1] == expected)
                settlement[2]()
            if displaced is None:
                _require(settlement is not None)
                check()
                final[2]()
                return
            _require(_pin(volume, displaced) == proof and displaced[1] == canonical(pending))
            check()
            final[2]()
            displaced[2]()
            if settlement is None:
                _write_settlement(run, expected)
                settlement = _held_record(stack, run, _SETTLEMENT, volume)
                _require(settlement is not None and settlement[1] == expected)
            settlement[2]()
            check()
            final[2]()
            displaced[2]()
            os.unlink(_TEMP, dir_fd=run)
            _require(os.fstat(displaced[0]).st_nlink == 0 and _absent(run, _TEMP))
            os.fsync(run)
            check()
            final[2]()
    except (ValueError, KeyError, TypeError, OSError):
        _refuse_settlement(run, volume, check)


def _candidate_done(pending, volume, previous):
    return canonical({**pending, 'cleanup':'done', 'pending':_pin(volume, previous)})



_ENTRY_TYPES = ((stat.S_ISREG,'file'), (stat.S_ISDIR,'directory'), (stat.S_ISLNK,'symlink'),
                (stat.S_ISFIFO,'fifo'), (stat.S_ISSOCK,'socket'), (stat.S_ISCHR,'character-device'),
                (stat.S_ISBLK,'block-device'))


def _entry_type(mode):
    return next((name for test, name in _ENTRY_TYPES if test(mode)), 'other')


def _held_parent_entries(parent, result, run_name):
    """Every kept entry of the shared parent except this run's result and run folder.
    Nothing is followed, opened, moved or removed; each entry keeps its type."""
    with os.scandir(parent) as entries:
        return tuple(sorted((entry.name, _entry_type(info.st_mode), info.st_size, info.st_mtime_ns)
                            for entry in entries if entry.name not in (result, run_name)
                            for info in (entry.stat(follow_symlinks=False),)))


def custody(root, action, *, positive_sha, negative_sha, verify_positive, verify_negative, cleanup):
    """Advance the disposable K1 fixture and list earlier parent files as held evidence."""
    _require(action in ('negative','cleanup') and positive_sha != negative_sha)
    for pin in (positive_sha, negative_sha):
        _require(type(pin) is str and re.fullmatch('[a-f0-9]{64}',pin))
    root = owner_qualification_run(root)
    _require(read_object(root/OWNER_LAB_MARKER) == {'schema':2})
    with installer_lock(root), system_data_volume() as volume, ExitStack() as stack:
        parent = _open_directory(stack, root.parent)
        run = _open_directory(stack, root)
        run_id = volume.identity(run)
        parent_id = volume.identity(parent)
        folders = (root/'authority',root/'k1-spare')
        held = [_open_directory(stack, folder) for folder in folders]

        def check_parents():
            private_directory(root.parent)
            private_directory(root)
            _require(owner_qualification_run(root) == root
                     and volume.identity(parent) == parent_id == volume.identity_at(root.parent)
                     and volume.identity(run) == run_id == volume.identity_at(root)
                     and read_object(root/OWNER_LAB_MARKER) == {'schema':2})
            for folder,fd in zip(folders,held):
                private_directory(folder)
                _require(volume.identity_at(folder) == volume.identity(fd))

        def observe():
            check_parents()
            roles = []
            for folder,fd in zip(folders,held):
                slot = os.stat(ISSUER_APP,dir_fd=fd,follow_symlinks=False)
                _require(stat.S_ISDIR(slot.st_mode))
                entry = issuer_entry(folder)
                _require(entry.resolve(strict=True) == entry)
                pin,_ = file_pin(entry)
                _require(pin in (positive_sha,negative_sha))
                verify = verify_positive if pin == positive_sha else verify_negative
                verify(entry)
                after = os.stat(ISSUER_APP,dir_fd=fd,follow_symlinks=False)
                _require(os.path.samestat(slot,after) and entry.resolve(strict=True) == entry
                         and file_pin(entry)[0] == pin)
                roles.append(pin)
            check_parents()
            _require(set(roles) == {positive_sha,negative_sha})
            return roles

        pending = {'schema':2, 'run':root.name, 'runIdentity':run_id, 'cleanup':'pending',
                   'productionSHA256':positive_sha, 'changedSuffixSHA256':negative_sha}
        name = _result_name(root)
        observed = observe()
        previous = _held_record(stack, parent, name, volume)
        outcome = {'action':action, 'heldParentEntries':_held_parent_entries(parent, name, root.name)}
        if previous is not None:
            _require(action == 'cleanup')
            if previous[1] != canonical(pending):
                # v1 and malformed same-name result records grant no cleanup authority.
                record = json.loads(previous[1])
                _require(type(record) is dict and record.get('schema') == 2 and record.get('cleanup') == 'done'
                         and observed[0] == positive_sha)
                _complete_exchange(run, previous, pending, volume, check_parents)
                return outcome
        _require(_absent(run, _SETTLEMENT))
        if action == 'negative':
            _require(_absent(run, _TEMP))
        else:
            _clear_partial(run, _candidate_done(pending, volume, previous) if previous else canonical(pending),
                           check_parents, volume)
            if previous is None:
                written = _publish(run, parent, name, canonical(pending), check_parents, volume)
                previous = _held_record(stack, parent, name, volume)
                _require(previous is not None and volume.identity(previous[0]) == written)
            _require(previous is not None and previous[1] == canonical(pending))
            previous[2]()

        wanted = positive_sha if action == 'cleanup' else negative_sha
        if observed[0] != wanted:
            _exchange(*held)
        # A previous call may have ended just after the exchange.
        for fd in held:
            os.fsync(fd)
        _require(observe()[0] == wanted)
        if action == 'cleanup':
            active = issuer_entry(folders[0])
            verify_positive(active)
            previous[2]()
            _require(cleanup(active) == {'cleanup':'done'})
            _require(observe()[0] == positive_sha)
            try:
                written = _publish(run, parent, name, _candidate_done(pending, volume, previous),
                                   check_parents, volume, previous)
                final = _held_record(stack, parent, name, volume)
                _require(final is not None and volume.identity(final[0]) == written)
            except (OSError, ValueError):
                _refuse_settlement(run, volume, check_parents)
            _complete_exchange(run, final, pending, volume, check_parents)
        return outcome

def assert_no_pending_k1(root):
    """The qualification CLI invokes this under its run lock before removing a run."""
    _require(not os.path.lexists(root/_TEMP))
    name = _result_name(root)
    try:
        record = read_object(root.parent/name)
    except FileNotFoundError:
        _require(not os.path.lexists(root/_SETTLEMENT))
        return
    _require(record.get('cleanup') == 'done' and record.get('run') == root.name
             and type(record.get('schema')) is int and record['schema'] in (1, 2))
    if record['schema'] == 1:
        _require(not os.path.lexists(root/_SETTLEMENT))
        return
    with system_data_volume() as volume, ExitStack() as stack:
        parent = _open_directory(stack, root.parent)
        run = _open_directory(stack, root)
        _require(record.get('runIdentity') == volume.identity_at(root) == volume.identity(run)
                 and volume.identity_at(root.parent) == volume.identity(parent))
        final = _held_record(stack, parent, name, volume)
        settlement = _held_record(stack, run, _SETTLEMENT, volume)
        _require(final is not None and final[1] == canonical(record) and settlement is not None
                 and settlement[1] == canonical({'schema':1, 'state':'completion',
                     'result':_pin(volume, final), 'pending':record['pending']}))
        final[2]()
        settlement[2]()
        _require(_absent(run, _TEMP))
