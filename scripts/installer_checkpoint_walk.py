"""Descriptor-relative checkpoint walk for disposable macOS installer tests."""
from __future__ import annotations

from contextlib import ExitStack, closing, contextmanager
from dataclasses import dataclass
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import uuid


_DARWIN_SYMLINK = 0x00200000
_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
_CLONE = 0x0001 | 0x0004 | 0x0008  # NOFOLLOW, ACL, NOFOLLOW_ANY
_COPYFILE_METADATA = 7
_SHA_CHUNK = 1024 * 1024
_ATTR_RESOURCE_FORK = b'com.apple.ResourceFork'
_PROVENANCE_NAME = b'com.apple.provenance'.hex()
_PROVENANCE_SIZE = 11
_SEGMENT_SIZE = 2048


def _encode(data):
    return json.dumps(data, ensure_ascii=True, separators=(',', ':')).encode()+b'\n'


def _known_provenance(attribute):
    return attribute[:2]==(_PROVENANCE_NAME,_PROVENANCE_SIZE)


def stage_provenance(fd):
    return next((attribute for attribute in _Native()._xattrs(fd) if _known_provenance(attribute)),None)


def _checked(result):
    if result < 0:
        raise OSError(ctypes.get_errno(), 'Checkpoint filesystem metadata operation failed.')
    return result


def _stamp(item):
    return (item.st_dev,item.st_ino,item.st_mode,item.st_uid,item.st_gid,item.st_nlink,item.st_size,
            item.st_flags,item.st_mtime_ns,item.st_ctime_ns)


def _unlimited():
    pass


class _Native:
    def __init__(self, check=_unlimited):
        self.check=check
        if sys.platform!='darwin':
            raise ValueError('Checkpoint metadata support requires macOS.')
        lib=ctypes.CDLL(None,use_errno=True)
        pointer, size, integer, name, uint = ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint
        self.clone=self._function(lib,'clonefileat',[integer,name,integer,name,uint],integer)
        self.copy=self._function(lib,'fcopyfile',[integer,integer,pointer,uint],integer)
        self.listattrs=self._function(lib,'flistxattr',[integer,pointer,size,integer],ctypes.c_ssize_t)
        self.attr=self._function(lib,'fgetxattr',[integer,name,pointer,size,uint,integer],ctypes.c_ssize_t)
        self.acl=self._function(lib,'acl_get_fd_np',[integer,integer],pointer)
        self.acl_size=self._function(lib,'acl_size',[pointer],ctypes.c_ssize_t)
        self.acl_bytes=self._function(lib,'acl_copy_ext',[pointer,pointer,ctypes.c_ssize_t],ctypes.c_ssize_t)
        self.free=self._function(lib,'acl_free',[pointer],integer)

    @staticmethod
    def _function(lib,name,args,result):
        fn=getattr(lib,name);fn.argtypes=args;fn.restype=result
        return fn

    def attribute_lengths(self, fd):
        """Enumerate checkpoint-preserved attributes without reading their payloads."""
        options = 0x0020  # XATTR_SHOWCOMPRESSION
        size = _checked(self.listattrs(fd,None,0,options))
        if size>1024*1024:
            raise ValueError('One checkpoint object has too many extended attribute names.')
        if size==0:
            return []
        names = ctypes.create_string_buffer(size)
        if _checked(self.listattrs(fd,names,size,options))!=size or not names.raw.endswith(b'\0'):
            raise ValueError('Checkpoint attribute names changed during capture.')
        lengths=[]
        for name in sorted(names.raw[:-1].split(b'\0')):
            self.check()
            length = _checked(self.attr(fd,name,None,0,0,options))
            if name==_ATTR_RESOURCE_FORK and length>=2**32:
                raise ValueError('A checkpoint resource fork exceeds the macOS offset range.')
            if name!=_ATTR_RESOURCE_FORK and length>16*1024*1024:
                raise ValueError('A checkpoint extended attribute exceeds the verification limit.')
            lengths.append((name,length))
        return lengths

    def _xattrs(self, fd, scan_attribute=None):
        options = 0x0020
        values=[]
        for name,length in self.attribute_lengths(fd):
            inspect = None if scan_attribute is None else scan_attribute(name)
            digest=hashlib.sha256()
            if name==_ATTR_RESOURCE_FORK:
                read=0
                while read<length:
                    self.check()
                    output=ctypes.create_string_buffer(min(_SHA_CHUNK,length-read))
                    amount=_checked(self.attr(fd,name,output,len(output),read,options))
                    if amount==0:
                        raise ValueError('A checkpoint resource fork changed during capture.')
                    block = output.raw[:amount]
                    if inspect is not None:
                        inspect(block)
                    digest.update(block);read+=amount
            else:
                output=ctypes.create_string_buffer(length)
                if _checked(self.attr(fd,name,output,length,0,options))!=length:
                    raise ValueError('A checkpoint extended attribute changed during capture.')
                if inspect is not None:
                    inspect(output.raw)
                digest.update(output.raw)
            finish = getattr(inspect, 'finish', None)
            if finish is not None:
                finish()
            values.append((name.hex(),length,digest.hexdigest()))
        return values

    @contextmanager
    def access_list(self,fd):
        ctypes.set_errno(0)
        acl=self.acl(fd,0x100)  # ACL_TYPE_EXTENDED
        if acl:
            try:
                size=_checked(self.acl_size(acl))
                if size>65536:
                    raise ValueError('A checkpoint access list exceeds the verification limit.')
                yield acl,size
            finally:
                self.free(acl)
        elif ctypes.get_errno() not in (errno.ENOENT,errno.ENOTSUP):
            _checked(-1)
        else:
            yield None,0

    def metadata(self,fd,item,*,scan_attribute=None):
        digest=None
        with self.access_list(fd) as (acl,size):
            if acl:
                buffer=ctypes.create_string_buffer(size)
                _checked(self.acl_bytes(buffer,acl,size))
                digest=hashlib.sha256(buffer.raw).hexdigest()
        attributes = self._xattrs(fd) if scan_attribute is None else self._xattrs(fd, scan_attribute)
        return [stat.S_IMODE(item.st_mode),item.st_uid,item.st_gid,item.st_flags,item.st_mtime_ns,digest,attributes]

    def clone_or_copy(self,src,name,dst,src_fd,kind,target=None):
        ctypes.set_errno(0)
        if self.clone(src,name,dst,name,_CLONE)==0:
            return 'cloned'
        if ctypes.get_errno() not in (errno.ENOTSUP,errno.EXDEV,errno.EINVAL):
            _checked(-1)
        if kind=='link':
            os.symlink(target,name,dir_fd=dst)
            fd=os.open(name,os.O_RDONLY|_DARWIN_SYMLINK|os.O_NONBLOCK,dir_fd=dst)
        else:
            fd=os.open(name,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600,dir_fd=dst)
        try:
            if kind=='file':
                _copy_bytes(src_fd,fd,os.fstat(src_fd).st_size)
            _checked(self.copy(src_fd,fd,None,_COPYFILE_METADATA))
            if kind=='file':
                os.fsync(fd)
        finally:
            os.close(fd)
        return 'copied'


@contextmanager
def directory(root,parts=()):
    fd=os.dup(root)
    try:
        for part in parts:
            child=os.open(part,_DIR,dir_fd=fd)
            os.close(fd);fd=child
        yield fd
    finally:
        os.close(fd)


def _content(fd,size,check=_unlimited):
    digest=hashlib.sha256()
    while size:
        check()
        data=os.read(fd,min(size,_SHA_CHUNK))
        if not data:
            raise ValueError('A checkpoint file changed during capture.')
        digest.update(data);size-=len(data)
    return digest.hexdigest()


def _copy_bytes(source,destination,size):
    position=0
    while position<size:
        block=os.pread(source,min(size-position,_SHA_CHUNK),position)
        if not block:
            raise ValueError('A checkpoint file changed during copy.')
        position+=len(block)
        pending=memoryview(block)
        while pending:
            count=os.write(destination,pending)
            if not count:
                raise OSError('A checkpoint file could not be copied.')
            pending=pending[count:]


class _Segments:
    def __init__(self,folder):
        self.folder=folder
        self.index=0
        self.records=0
        self.stream=None
        self.segment=None
        self.root=hashlib.sha256()
        self.count=0

    def write(self,row):
        if self.records==_SEGMENT_SIZE:
            self.seal()
        if self.stream is None:
            fd=os.open(f'{self.index:08x}.ndjson',os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600,dir_fd=self.folder)
            self.stream=os.fdopen(fd,'wb');self.segment=hashlib.sha256()
        encoded=_encode(row)
        self.stream.write(encoded);self.segment.update(encoded)
        self.records+=1;self.count+=1

    def seal(self):
        if self.stream is not None:
            self.stream.flush();os.fsync(self.stream.fileno());self.stream.close()
            segment_sha=self.segment.hexdigest()
            fd=os.open(f'{self.index:08x}.sha256',os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600,dir_fd=self.folder)
            with os.fdopen(fd,'wb') as stream:
                stream.write((segment_sha+'\n').encode());stream.flush();os.fsync(stream.fileno())
            self.root.update(bytes.fromhex(segment_sha))
            self.stream=None;self.index+=1;self.records=0

    def digest(self):
        self.seal()
        return self.root.hexdigest()

    def close(self):
        if self.stream is not None:
            self.stream.close()


@dataclass
class _Frame:
    path: tuple
    identity: tuple
    initial: list
    checksum: object
    rows: object
    comparison: object


def _walk(source,destination,spool,segments,copy_stamp,check):
    native=_Native(check)
    device=os.fstat(source).st_dev
    stats={'entries':0,'excluded':0,'cloned':0,'copied':0,'hardlinks':0}
    serial=0
    comparison_valid=True

    def comparison_metadata(metadata):
        nonlocal comparison_valid
        attributes=metadata[-1]
        if destination is None and copy_stamp not in attributes:
            comparison_valid=False
        projected=[attribute for attribute in attributes if not _known_provenance(attribute)]
        return [*metadata[:-1],projected]

    def add(path,kind,extra):
        if segments:
            segments.write([b'/'.join(path).hex(),kind,extra])
        stats['entries']+=1

    def names_for_spool(scan, folder):
        for row in scan:
            check()
            yield folder, os.fsencode(row.name)

    def enter(path):
        nonlocal serial
        serial+=1
        with directory(source,path) as fd:
            item=os.fstat(fd)
            if item.st_dev!=device:
                raise ValueError('A nested volume needs a separately selected checkpoint root.')
            initial=native.metadata(fd,item)
            with os.scandir(fd) as scan:
                spool.executemany('INSERT INTO names VALUES (?,?)',names_for_spool(scan, serial))
            if _stamp(os.fstat(fd))!=_stamp(item):
                raise ValueError('A checkpoint folder changed while being listed.')
        names=spool.execute('SELECT name FROM names WHERE folder=? ORDER BY name',(serial,))
        digest=hashlib.sha256(_encode(['directory',initial]))
        comparison=hashlib.sha256(_encode(['directory',comparison_metadata(initial)])) if copy_stamp else None
        return serial,_Frame(path,_stamp(item),initial,digest,names,comparison)

    def leaf(parent,target,name,item,frame):
        info=_stamp(item)
        relative=frame.path+(name,)
        flags=os.O_RDONLY|_DARWIN_SYMLINK|os.O_NONBLOCK if stat.S_ISLNK(item.st_mode) else _FILE
        with_fd=os.open(name,flags,dir_fd=parent)
        try:
            if _stamp(os.fstat(with_fd))!=info:
                raise ValueError('A checkpoint object was replaced during capture.')
            metadata=native.metadata(with_fd,item)
            if stat.S_ISLNK(item.st_mode):
                link=os.readlink(name,dir_fd=parent)
                row=['link',metadata,link.hex()]
                if target is not None:
                    stats[native.clone_or_copy(parent,name,target,with_fd,'link',link)]+=1
            elif item.st_nlink>1:
                inode=str(item.st_ino)
                prior=spool.execute('SELECT path,digest,count,total FROM links WHERE inode=?',(inode,)).fetchone()
                if prior:
                    first, digest, seen, total=prior
                    if item.st_nlink!=total:
                        raise ValueError('A checkpoint hardlink group changed during capture.')
                    spool.execute('UPDATE links SET count=? WHERE inode=?',(seen+1,inode))
                    if target is not None:
                        parts=tuple(first.split(b'\0'))
                        with directory(destination,parts[:-1]) as first_parent:
                            os.link(parts[-1],name,src_dir_fd=first_parent,dst_dir_fd=target,follow_symlinks=False)
                    stats['hardlinks']+=1
                else:
                    first=b'\0'.join(relative)
                    digest=_content(with_fd,item.st_size,check)
                    spool.execute('INSERT INTO links VALUES (?,?,?,?,?)',(inode,first,digest,1,item.st_nlink))
                    if target is not None:
                        stats[native.clone_or_copy(parent,name,target,with_fd,'file')]+=1
                row=['file',metadata,item.st_size,digest,first.hex()]
            else:
                row=['file',metadata,item.st_size,_content(with_fd,item.st_size,check),None]
                if target is not None:
                    stats[native.clone_or_copy(parent,name,target,with_fd,'file')]+=1
            if (_stamp(os.fstat(with_fd))!=info or _stamp(os.stat(name,dir_fd=parent,follow_symlinks=False))!=info):
                raise ValueError('A checkpoint object changed during capture.')
        finally:
            os.close(with_fd)
        add(relative,row[0],row[1:])
        frame.checksum.update(_encode([name.hex(),hashlib.sha256(_encode(row)).hexdigest()]))
        if frame.comparison is not None:
            comparison=[row[0],comparison_metadata(metadata),*row[2:]]
            frame.comparison.update(_encode([name.hex(),hashlib.sha256(_encode(comparison)).hexdigest()]))

    stack=[enter(())]
    while stack:
        check()
        key,frame=stack[-1]
        item=frame.rows.fetchone()
        if item is None:
            with directory(source,frame.path) as fd:
                if _stamp(os.fstat(fd))!=frame.identity:
                    raise ValueError('A checkpoint folder changed during capture.')
                if destination is not None:
                    with directory(destination,frame.path) as out:
                        _checked(native.copy(fd,out,None,_COPYFILE_METADATA));os.fsync(out)
            digest=frame.checksum.hexdigest()
            comparison=frame.comparison.hexdigest() if frame.comparison is not None else None
            add(frame.path,'directory',[frame.initial,digest])
            frame.rows.close()
            spool.execute('DELETE FROM names WHERE folder=?',(key,))
            stack.pop()
            if stack:
                stack[-1][1].checksum.update(_encode([frame.path[-1].hex(),digest]))
                if comparison is not None:
                    stack[-1][1].comparison.update(_encode([frame.path[-1].hex(),comparison]))
            continue
        name=item[0]
        with directory(source,frame.path) as parent:
            child=os.stat(name,dir_fd=parent,follow_symlinks=False)
            if child.st_dev!=device:
                raise ValueError('A nested volume needs a separately selected checkpoint root.')
            if stat.S_ISDIR(child.st_mode):
                if destination is not None:
                    with directory(destination,frame.path) as out:
                        os.mkdir(name,mode=0o700,dir_fd=out)
                next_frame=enter(frame.path+(name,))
                if next_frame[1].identity!=_stamp(child):
                    raise ValueError('A checkpoint folder was replaced during capture.')
                stack.append(next_frame)
            elif stat.S_ISREG(child.st_mode) or stat.S_ISLNK(child.st_mode):
                if destination is None:
                    leaf(parent,None,name,child,frame)
                else:
                    with directory(destination,frame.path) as out:
                        leaf(parent,out,name,child,frame)
            else:
                stats['excluded']+=1
                add(frame.path+(name,),'excluded',[stat.S_IFMT(child.st_mode)])
    if spool.execute('SELECT 1 FROM links WHERE count<>total LIMIT 1').fetchone():
        raise ValueError('A hardlink reaches outside its selected checkpoint root.')
    return digest,comparison if comparison_valid else None,stats


def _discard_spool(parent,name,stage,recorded_directory,recorded_database):
    try:
        current=os.stat(name,dir_fd=parent,follow_symlinks=False)
        if not os.path.samestat(current,recorded_directory):
            return
        if recorded_database is not None:
            try:
                current=os.stat('scan.db',dir_fd=stage,follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                if (stat.S_ISREG(current.st_mode) and current.st_uid==os.getuid() and current.st_nlink==1
                        and os.path.samestat(current,recorded_database)):
                    os.unlink('scan.db',dir_fd=stage)
        if not os.listdir(stage) and os.path.samestat(
                os.stat(name,dir_fd=parent,follow_symlinks=False),recorded_directory):
            os.rmdir(name,dir_fd=parent)
    except FileNotFoundError:
        pass


@contextmanager
def _open_tree(path,expected):
    fd=os.open(path,_DIR)
    try:
        item=os.fstat(fd)
        if expected is not None and [item.st_dev,item.st_ino]!=expected:
            raise ValueError('A checkpoint stage changed before its descriptor was opened.')
        yield fd
    finally:
        os.close(fd)


@contextmanager
def _temporary_spool(scratch,expected):
    """Own one pinned SQLite scratch file. Unknown stage entries are retained."""
    with ExitStack() as opened:
        parent=opened.enter_context(_open_tree(scratch,expected))
        name='checkpoint-spool-'+uuid.uuid4().hex
        os.mkdir(name,mode=0o700,dir_fd=parent)
        before=os.stat(name,dir_fd=parent,follow_symlinks=False)
        stage=os.open(name,_DIR,dir_fd=parent)
        opened.callback(os.close,stage)
        if not os.path.samestat(before,os.fstat(stage)):
            raise ValueError('The private checkpoint spool directory was replaced.')
        try:
            fd=os.open('scan.db',os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=stage)
        except OSError:
            _discard_spool(parent,name,stage,before,None)
            raise
        opened.callback(os.close,fd)
        recorded_database=os.fstat(fd)
        opened.callback(_discard_spool,parent,name,stage,before,recorded_database)
        database=scratch/name/'scan.db'
        if (not os.path.samestat(database.parent.lstat(),before)
                or not os.path.samestat(database.lstat(),recorded_database)):
            raise ValueError('The private checkpoint spool was replaced.')
        # This database starts empty every time. Its in-memory rollback journal
        # avoids creating any sidecars alongside the disk-backed sort pages.
        with closing(sqlite3.connect(str(database))) as spool:
            if spool.execute('PRAGMA journal_mode=MEMORY').fetchone()!=('memory',):
                raise ValueError('Checkpoint spool could not use an in-memory journal.')
            yield spool


def walk(source:Path, *, scratch:Path, destination:Path|None=None, manifest:Path|None=None, copy_stamp=None, identities=None, check=None):
    """Seal the exact tree. The optional projection only compares a new copy."""
    if check is not None and (destination is not None or manifest is not None):
        raise ValueError('Cooperative cancellation is limited to read-only checkpoint verification.')
    identities=identities or {}
    with _temporary_spool(scratch,identities.get('scratch')) as spool, ExitStack() as opened:
        spool.execute('PRAGMA temp_store=FILE')
        spool.execute('PRAGMA cache_size=-1024')
        spool.execute('CREATE TABLE names (folder INTEGER,name BLOB,PRIMARY KEY(folder,name)) WITHOUT ROWID')
        spool.execute('CREATE TABLE links (inode TEXT PRIMARY KEY,path BLOB,digest TEXT,count INTEGER,total INTEGER) WITHOUT ROWID')
        src=opened.enter_context(_open_tree(source,identities.get('source')))
        dst=None
        if destination is not None:
            dst=opened.enter_context(_open_tree(destination,identities.get('destination')))
            if os.fstat(dst).st_dev!=os.fstat(src).st_dev:
                raise ValueError('Each checkpoint tree must be staged beside its selected volume.')
        segments=None
        if manifest is not None:
            segments=_Segments(opened.enter_context(_open_tree(manifest,identities.get('manifest'))))
            opened.callback(segments.close)
        digest,comparison,stats=_walk(src,dst,spool,segments,copy_stamp,check or _unlimited)
        proof={'digest':digest,'manifest':segments.digest() if segments else None,**stats}
        if copy_stamp is not None:
            proof['copyComparison']=comparison
        return proof
