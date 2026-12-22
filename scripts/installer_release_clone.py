"""Verify two complete regular files before using APFS to share their physical storage."""
import ctypes
import hashlib
import os
import stat
import struct
from contextlib import ExitStack

from installer_checkpoint_walk import _Native
from installer_retention import RetentionHold

# Darwin O_NOFOLLOW_ANY protects every component, including ancestors of an authenticated root.
OPEN = os.O_RDONLY | 0x20000000 | os.O_NONBLOCK | os.O_CLOEXEC
DIR = OPEN | os.O_DIRECTORY
CRTIME = struct.pack('=HH5I',5,0,0x00000200,0,0,0,0)


def require(condition):
    if not condition:
        raise RetentionHold('archived-file-unverified')


def check_time(budget):
    if not budget.left():
        raise RetentionHold('archive-time-limit')


class Sharing:
    def __init__(self):
        self.native = _Native()
        lib = ctypes.CDLL(None, use_errno=True)
        fn = self.native._function
        fd, ptr, word, size, flags = ctypes.c_int, ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_uint
        self.clone = fn(lib,'fclonefileat',[fd,fd,word,flags],fd)
        self.swap = fn(lib,'renameatx_np',[fd,word,fd,word,flags],fd)
        self.get = fn(lib,'fgetattrlist',[fd,ptr,ptr,size,ctypes.c_ulong],fd)
        self.set = fn(lib,'fsetattrlist',[fd,ptr,ptr,size,ctypes.c_ulong],fd)

    @staticmethod
    def checked(code):
        if code == -1:
            raise OSError(ctypes.get_errno(), 'APFS file sharing is unavailable.')

    def created(self, fd):
        result = ctypes.create_string_buffer(20)
        self.checked(self.get(fd, CRTIME, result, len(result), 0))
        require(struct.unpack_from('=I', result)[0] == 20)
        return result.raw[4:]

    def metadata(self, fd):
        """Unknown metadata stays untouched, including all resource forks and custom ACLs."""
        n = self.native.listattrs(fd,None,0,0x20)
        self.checked(n)
        if n:
            if n != len(b'com.apple.provenance\0'):
                return None
            names = ctypes.create_string_buffer(n)
            if self.native.listattrs(fd,names,n,0x20) != n or names.raw != b'com.apple.provenance\0':
                return None
        s = os.fstat(fd)
        if s.st_flags or not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != os.getuid():
            return None
        values = self.native.metadata(fd,s)
        if values[5] is not None or any(attr[1] != 11 for attr in values[6]):
            return None
        return values, self.created(fd)

    def copy_times(self, source, dest, birth):
        self.checked(self.set(dest, CRTIME, birth, len(birth), 0))
        value = os.fstat(source)
        os.utime(dest, ns=(value.st_atime_ns, value.st_mtime_ns))


def checked_file(fd, row, budget):
    info = os.fstat(fd)
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid()
            and info.st_size == row['bytes'] and stat.S_IMODE(info.st_mode) == row['mode'])
    digest = hashlib.sha256()
    os.lseek(fd,0,os.SEEK_SET)
    while chunk := os.read(fd,1024*1024):
        check_time(budget)
        digest.update(chunk)
    require(digest.hexdigest() == row['sha256'] and os.fstat(fd).st_ctime_ns == info.st_ctime_ns)
    return info


def stable(view, fd):
    return view.volume.identity(fd)


def share_one(view, job, candidate, reference, row, state, save, budget, sharing, fault):
    """One atomic swap. The displaced original is authenticated again before it is discarded."""
    def point(name):
        if fault:
            fault(name)

    with ExitStack() as files:
        def opened(path, flags, **kwargs):
            fd = os.open(path, flags, **kwargs)
            files.callback(os.close, fd)
            return fd
        directory = opened(candidate.parent, DIR)
        custody = opened(job, DIR)
        src = opened(reference, OPEN)
        live = opened(candidate.name, OPEN, dir_fd=directory)
        orig = checked_file(live,row,budget)
        checked_file(src,row,budget)
        scratch = job/'clone-candidate'
        intent = state.get('copy')
        if intent:
            require(intent['path'] == row['path'])
            if intent.get('clone') and stable(view,live) == intent['clone']:
                # A previous process exchanged the files. Verify the displaced original below.
                if not os.path.lexists(scratch):
                    return True
                prior = opened('clone-candidate', OPEN, dir_fd=custody)
                require(stable(view,prior) == intent['original'])
                checked_file(prior,row,budget)
                original_meta = sharing.metadata(prior)
                require(original_meta is not None and original_meta == sharing.metadata(live))
                require(os.path.samestat(os.fstat(prior),scratch.lstat()))
                os.unlink('clone-candidate',dir_fd=custody)
                os.fsync(custody)
                return True
            require(stable(view,live) == intent['original'])
        else:
            require(not os.path.lexists(scratch))
        old_meta, src_meta = sharing.metadata(live), sharing.metadata(src)
        if old_meta is None or src_meta is None or old_meta[0][:4] != src_meta[0][:4] or old_meta[0][5:] != src_meta[0][5:]:
            if intent:
                raise RetentionHold('archived-file-metadata-changed')
            return False
        if not intent:
            intent = {'path':row['path'],'original':stable(view,live),'clone':None}
            state['copy'] = intent
            save()
        if not os.path.lexists(scratch):
            require(intent['clone'] is None)
            sharing.checked(sharing.clone(src,custody,b'clone-candidate',0x0004))
            os.fsync(custody)
            point('clone-created')
        staged = opened('clone-candidate', OPEN, dir_fd=custody)
        if intent['clone'] is not None:
            require(stable(view,staged) == intent['clone'])
        checked_file(staged,row,budget)
        # Only touch a private candidate matching both the reference and the original.
        staged_meta = sharing.metadata(staged)
        require(staged_meta is not None and staged_meta[0][:4] == old_meta[0][:4]
                and staged_meta[0][5:] == old_meta[0][5:])
        sharing.copy_times(live,staged,old_meta[1])
        require(sharing.metadata(staged) == old_meta)
        os.fsync(staged)
        intent['clone'] = stable(view,staged)
        save()
        point('clone-verified')
        require(os.path.samestat(orig,os.stat(candidate.name,dir_fd=directory,follow_symlinks=False))
                and orig.st_ctime_ns == os.fstat(live).st_ctime_ns
                and os.path.samestat(os.fstat(staged),scratch.lstat()))
        # RENAME_SWAP retains the displaced object even if interrupted immediately after the syscall.
        sharing.checked(sharing.swap(custody,b'clone-candidate',directory,os.fsencode(candidate.name),2))
        os.fsync(directory)
        os.fsync(custody)
        point('clone-exchanged')
        require(stable(view,live) == intent['original'] and os.path.samestat(os.fstat(live),scratch.lstat())
                and os.path.samestat(os.fstat(staged),candidate.lstat()))
        checked_file(live,row,budget)
        checked_file(staged,row,budget)
        require(sharing.metadata(live) == sharing.metadata(staged) == old_meta)
        os.unlink('clone-candidate', dir_fd=custody)
        os.fsync(custody)
        point('duplicate-removed')
        return True
