"""Discard this issuer's verified private copies before publication, under its existing locks."""
from contextlib import contextmanager, ExitStack
from dataclasses import dataclass
from hashlib import sha256
import os
import secrets
import stat

import backup_inventory
from installer_checkpoint_retire_files import MAX_NODES, _opened, _stable, need
from installer_checkpoint_walk import _Native
from installer_maintenance_engine import canonical


@dataclass(frozen=True)
class Entry:
    device: int
    inode: int
    directory: bool
    fingerprint: bytes


def _entry(native, parent, name, fd, info):
    directory = stat.S_ISDIR(info.st_mode)
    metadata = native.metadata(fd, info)
    if directory:
        # Child renames change directory mtime during this one operation.
        metadata[4] = None
        payload = ['directory']
    else:
        need(info.st_nlink == 1)
        if stat.S_ISLNK(info.st_mode):
            data = os.fsencode(os.readlink(name, dir_fd=parent))
            payload = ['symlink', info.st_size, sha256(data).hexdigest()]
        else:
            need(stat.S_ISREG(info.st_mode))
            digest = sha256()
            remaining = info.st_size
            while remaining:
                chunk = os.read(fd, min(remaining, 1024 * 1024))
                need(chunk)
                remaining -= len(chunk)
                digest.update(chunk)
            payload = ['file', info.st_size, digest.hexdigest()]
    # The digest and identity survive a rename. ctime still fences the read itself.
    need(_stable(info, os.fstat(fd)))
    return Entry(info.st_dev, info.st_ino, directory, sha256(canonical([metadata, payload])).digest())


def _named(parent, name, fd):
    need(os.path.samestat(os.stat(name, dir_fd=parent, follow_symlinks=False), os.fstat(fd)))


def inventory(parent, name, volume, root_id):
    entries = {}
    device = os.fstat(parent).st_dev
    native = _Native()

    def walk(pfd, leaf, rel):
        with _opened(pfd, leaf, device) as (fd, info):
            if not rel:
                need(stat.S_ISDIR(info.st_mode) and tuple(volume.identity(fd) or ()) == root_id
                     and stat.S_IMODE(info.st_mode) == 0o700)
            need(len(entries) < MAX_NODES)
            entries[rel] = _entry(native, pfd, leaf, fd, info)
            if entries[rel].directory:
                for child in sorted(os.listdir(fd)):
                    walk(fd, child, rel + (child,))
            need(_stable(info, os.fstat(fd)))
            _named(pfd, leaf, fd)

    walk(parent, name, ())
    return entries


class Claim:
    def __init__(self, stack, parent, root_name, check_parent, volume, root_id, entries):
        self.parent, self.root_name, self.check_parent = parent, root_name, check_parent
        self.volume, self.root_id, self.entries = volume, root_id, entries
        self.device = os.fstat(parent).st_dev
        self.native = _Native()
        self.root, info = stack.enter_context(_opened(parent, root_name, self.device))
        need(stat.S_ISDIR(info.st_mode) and tuple(volume.identity(self.root) or ()) == root_id)
        self.directory_names = {rel: set() for rel, item in entries.items() if item.directory}
        for rel, item in entries.items():
            if rel and item.directory:
                self.directory_names[rel[:-1]].add(rel[-1])
        self.parked = {}
        self.check_root()
        self.name = '.claim-' + secrets.token_hex(12)
        os.mkdir(self.name, 0o700, dir_fd=self.root)
        self.fd, info = stack.enter_context(_opened(self.root, self.name, self.device))
        self.identity = tuple(volume.identity(self.fd) or ())
        need(len(self.identity) == 2 and self.identity[0] == root_id[0])
        need(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and not os.listdir(self.fd))
        self.claim_entry = _entry(self.native, self.root, self.name, self.fd, info)
        self.check()
        os.fsync(self.root)

    def check_root(self):
        self.check_parent()
        _named(self.parent, self.root_name, self.root)
        need(tuple(self.volume.identity(self.root) or ()) == self.root_id)
        need(_entry(self.native, self.parent, self.root_name, self.root, os.fstat(self.root)) == self.entries[()])

    def check(self):
        self.check_root()
        _named(self.root, self.name, self.fd)
        need(_entry(self.native, self.root, self.name, self.fd, os.fstat(self.fd)) == self.claim_entry)
        need(tuple(self.volume.identity(self.fd) or ()) == self.identity)
        need(os.path.samestat(os.stat('..', dir_fd=self.fd), os.fstat(self.root)))

    @contextmanager
    def directory(self, rel):
        with ExitStack() as stack:
            fd = self.root
            ancestry = []
            for index, name in enumerate(rel, start=1):
                child, info = stack.enter_context(_opened(fd, name, self.device))
                expected = self.entries[rel[:index]]
                need(expected.directory and _entry(self.native, fd, name, child, info) == expected)
                ancestry.append((fd, name, child))
                fd = child

            def check():
                self.check()
                for parent, name, child in ancestry:
                    _named(parent, name, child)

            check()
            yield fd, check

    def park(self):
        for rel, expected in self.entries.items():
            if expected.directory:
                continue
            with self.directory(rel[:-1]) as (parent, check):
                name = rel[-1]
                target = secrets.token_hex(16)
                with _opened(parent, name, self.device) as (src, info):
                    need(_entry(self.native, parent, name, src, info) == expected)
                    check()
                    _named(parent, name, src)
                    backup_inventory._rename_restore_exclusive(parent, name, self.fd, target)
                    check()
                    _named(self.fd, target, src)
                self.verify_leaf(target, expected)
                os.fsync(parent)
                os.fsync(self.fd)
                self.parked[target] = expected

    def verify_leaf(self, name, expected, *, remove=False):
        with _opened(self.fd, name, self.device) as (fd, info):
            need(_entry(self.native, self.fd, name, fd, info) == expected)
            self.check()
            _named(self.fd, name, fd)
            if remove:
                need(os.fstat(fd).st_nlink == 1)
                os.unlink(name, dir_fd=self.fd)
                need(os.fstat(fd).st_nlink == 0)
                os.fsync(self.fd)
                self._absent(self.fd, name)
                self.check()

    @staticmethod
    def _absent(parent, name):
        try:
            os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            return
        need(False)

    def verify_all(self):
        self.check()
        need(set(os.listdir(self.fd)) == self.parked.keys())
        for name, expected in self.parked.items():
            self.verify_leaf(name, expected)
        for rel, children in self.directory_names.items():
            with self.directory(rel) as (fd, check):
                allowed = children if rel else children | {self.name}
                need(set(os.listdir(fd)) == allowed)
                check()

    def dispose(self):
        for name, expected in self.parked.items():
            self.verify_leaf(name, expected, remove=True)
        for rel in sorted(self.directory_names, key=len, reverse=True):
            if not rel:
                continue
            with self.directory(rel[:-1]) as (parent, check):
                with _opened(parent, rel[-1], self.device) as (fd, info):
                    need(_entry(self.native, parent, rel[-1], fd, info) == self.entries[rel])
                    check()
                    self.remove_empty(parent, rel[-1], fd)
                    check()
        self.check()
        self.remove_empty(self.root, self.name, self.fd)
        self.check_root()
        self.remove_empty(self.parent, self.root_name, self.root)
        self.check_parent()

    # D4 / N144: a concurrent rename can leave a verified empty directory elsewhere.
    # A same-login replacement inside the private claim between the final check and
    # unlink can consume that replacement. All unlinks stay in the held claim directory.
    def remove_empty(self, parent, name, fd):
        need(not os.listdir(fd))
        _named(parent, name, fd)
        os.rmdir(name, dir_fd=parent)
        os.fsync(parent)
        self._absent(parent, name)
