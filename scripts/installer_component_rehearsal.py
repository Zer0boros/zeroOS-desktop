"""Rehearse the oMLX directory journal without admitting any installed path.

The real worker must obtain native approval, verify the vendor executable,
bind an approved disk image, prove quiescence and own install locks. This
source-only harness has none of those capabilities. Ordinary launcher
recovery never reads this fixture receipt.
"""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat

from installer_component_artifacts import canonical_path, stable_file, valid_digest
from installer_transaction import _identity, _rename, _sync, _write
from rollback_kit import inventory, inventory_digest


FRONTIERS = {
    'prepared': (0,),
    'retaining': (0, 1),
    'publishing': (1, 2),
    'probing': (2,),
    'committed': (2,),
    'reverting': (0, 1, 2),
    'rolled-back': (0,),
}


def _private_dir(path):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700
            or info.st_uid != os.getuid() or canonical_path(path) != path):
        raise ValueError('The component rehearsal requires private, disposable folders.')
    return [info.st_dev, info.st_ino]


class OmlxRehearsal:
    """A two-rename graph using the installer's same-volume no-replace helper."""

    def __init__(self, temporary, old_sha, new_sha):
        root = canonical_path(temporary)
        if (Path('/private/tmp') not in root.parents or not root.name.startswith('zeroos-component-rehearsal-')
                or not valid_digest(old_sha) or not valid_digest(new_sha) or old_sha == new_sha):
            raise ValueError('Prepare a disposable component rehearsal and two known app inventories.')
        self.root = root
        self.slots = tuple(root/key/'oMLX.app' for key in ('installed','candidate','previous'))
        self.folders = [_private_dir(root), *(_private_dir(slot.parent) for slot in self.slots)]
        if len({device for device,_ in self.folders}) != 1:
            raise ValueError('Component rehearsal slots must share a volume.')
        self.expected = [old_sha, new_sha]
        self.receipt = root/'component-test-receipt.json'

    @contextmanager
    def _locked(self):
        self._check_folders()
        lock = self.root/'component-test.lock'
        directory = os.open(self.root,os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(directory)
            if [info.st_dev,info.st_ino] != self.folders[0]:
                raise ValueError('The component rehearsal root was replaced.')
            fd = os.open(lock.name, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
                         mode=0o600,dir_fd=directory)
        finally:
            os.close(directory)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                    or stat.S_IMODE(info.st_mode) != 0o600 or not os.path.samestat(info, lock.lstat())):
                raise ValueError('The component rehearsal lock could not be verified.')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._check_folders()
            yield
        finally:
            os.close(fd)

    def _check_folders(self):
        if [_private_dir(self.root), *(_private_dir(slot.parent) for slot in self.slots)] != self.folders:
            raise ValueError('A component rehearsal folder was replaced.')

    def _record(self):
        try:
            with stable_file(self.receipt, 2048) as (file, size):
                info = os.fstat(file.fileno())
                if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
                    raise ValueError()
                value = json.loads(file.read(size))
            if (not isinstance(value,dict) or set(value) != {'schema','folders','inventories','ids','state','failed'}
                    or value['schema'] != 1 or type(value['schema']) is not int
                    or value['folders'] != self.folders or value['inventories'] != self.expected
                    or value['state'] not in FRONTIERS or type(value['failed']) is not bool):
                raise ValueError()
            ids = value['ids']
            if (not isinstance(ids,list) or len(ids) != 2
                    or any(not isinstance(item,list) or len(item) != 2 or
                           any(type(value) is not int or value < 0 for value in item) for item in ids)
                    or ids[0] == ids[1]):
                raise ValueError()
            return value
        except (OSError, ValueError, RecursionError, TypeError) as error:
            raise ValueError('The component rehearsal receipt could not be verified.') from error

    def _frontier(self, value):
        self._check_folders()
        live, candidate, previous = self.slots
        old, new = value['ids']
        valid = ([old,new,None],[None,new,old],[new,None,old])
        actual = [_identity(path) for path in self.slots]
        if actual not in valid or valid.index(actual) not in FRONTIERS[value['state']]:
            raise ValueError('A component slot is outside the recorded replacement frontier.')
        tracked = ((old,self.expected[0]),(new,self.expected[1]))
        for identity,digest in tracked:
            path = self.slots[actual.index(identity)]
            if not path.is_dir() or inventory_digest(inventory(path)) != digest:
                raise ValueError('A component app no longer matches its approved inventory.')
        return valid.index(actual)

    def _write_state(self, value, state, *, failed=False):
        value.update(state=state, failed=failed)
        _write(self.receipt,value)

    def _revert(self, value):
        start = self._frontier(value)
        self._write_state(value, 'reverting', failed=True)
        live, candidate, previous = self.slots
        old, new = value['ids']
        if start == 2:
            _rename(live,candidate,new)
            start = self._frontier(value)
        if start == 1:
            _rename(previous,live,old)
        if self._frontier(value) != 0:
            raise ValueError('The previous component could not be verified after recovery.')
        for slot in self.slots:
            _sync(slot.parent)
        self._write_state(value, 'rolled-back', failed=True)

    def run(self, check):
        with self._locked():
            if os.path.lexists(self.receipt):
                raise ValueError('Recover or inspect the existing component rehearsal first.')
            live, candidate, previous = self.slots
            original, incoming = _identity(live), _identity(candidate)
            if None in (original,incoming) or original == incoming:
                raise ValueError('A distinct previous app and candidate are required.')
            value = dict(schema=1,folders=self.folders,inventories=self.expected,
                         ids=[original,incoming],state='prepared',failed=False)
            self._frontier(value)
            _write(self.receipt,value)
            try:
                self._write_state(value, 'retaining')
                _rename(live,previous,original)
                self._frontier(value)
                self._write_state(value, 'publishing')
                _rename(candidate,live,incoming)
                self._frontier(value)
                self._write_state(value, 'probing')
                if check(live) is not True:
                    raise ValueError('The disposable component probe did not pass.')
                self._frontier(value)
                self._write_state(value, 'committed')
            except Exception as error:
                # Probe/race failures may leave a safe, intentionally unresolved
                # receipt. Never move a third or modified installed tree.
                stored = self._record()
                if stored['state'] != 'committed':
                    self._revert(stored)
                raise ValueError('The component rehearsal did not commit successfully.') from error
            return self._view(value)

    def recover(self):
        with self._locked():
            value = self._record()
            if value['state'] == 'committed':
                raise ValueError('The component rehearsal was already committed.')
            self._frontier(value)
            if value['state'] != 'rolled-back':
                self._revert(value)
            return self._view(value)

    def _view(self, value):
        return {'state':value['state'],'failure':value['failed']}
