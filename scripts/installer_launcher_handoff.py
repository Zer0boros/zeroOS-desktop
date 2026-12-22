"""Disposable launcher adapter using the actual launcher process ownership."""
import ctypes
import errno
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
from time import monotonic, sleep

from installer_fixture_scope import maintenance_test_root
from installer_maintenance_transport import ProofError, inspect_process
from launcher import spawn_owned_service
from validation_network import loopback_job_arguments
from owned_runtime import RuntimeProvisioningError, resolve_owned_node


_API_ATTRIBUTION_SECONDS = 4
_API_RECEIPT_SECONDS = 15
# Attribution and two IPC receipts precede the local status checks and reply.
STAGED_API_PREPARATION_SECONDS = _API_ATTRIBUTION_SECONDS + 2 * _API_RECEIPT_SECONDS + 6


class HandoffRefusal(ValueError):
    pass


def _refuse():
    return HandoffRefusal('The disposable launcher handoff could not be verified.')


def wait_for(probe, *, seconds=15):
    deadline = monotonic() + seconds
    while monotonic() < deadline:
        value = probe()
        if value is not None:
            return value
        sleep(.04)
    raise _refuse()


def private_dir(path):
    info = path.lstat()
    if (path.resolve(strict=True) != path or not stat.S_ISDIR(info.st_mode)
            or stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.getuid()):
        raise _refuse()
    return (info.st_dev, info.st_ino)


def immutable_input(path, *, limit=2**20, require_owner=True):
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
    fd = os.open(path, flags)
    with os.fdopen(fd, 'rb') as source:
        initial = os.fstat(source.fileno())
        if (not stat.S_ISREG(initial.st_mode) or (require_owner and initial.st_uid != os.getuid())
                or initial.st_mode & 0o022 or initial.st_nlink != 1 or not 0 < initial.st_size <= limit
                or not os.path.samestat(initial, path.lstat()) or path.resolve(strict=True) != path):
            raise _refuse()
        data = source.read(limit+1)
        stable = lambda info: (info.st_dev,info.st_ino,info.st_mode,info.st_size,info.st_mtime_ns,info.st_ctime_ns)
        if (len(data) != initial.st_size or stable(os.fstat(source.fileno())) != stable(initial)
                or stable(path.lstat()) != stable(initial)):
            raise _refuse()
        return data


def release_node(release, manifest_sha):
    """Bind the handoff to an independently verified release runtime manifest."""
    release = Path(release)
    private_dir(release)
    manifest = release/'runtime-manifest.json'
    original = immutable_input(manifest, limit=4096)
    if not isinstance(manifest_sha, str) or not hmac.compare_digest(hashlib.sha256(original).hexdigest(), manifest_sha):
        raise _refuse()
    try:
        node = Path(resolve_owned_node(release))
        item = node.lstat()
        if (node != release/'runtime/node/bin/node' or item.st_uid != os.getuid()
                or item.st_nlink != 1 or item.st_mode & 0o022
                or immutable_input(manifest, limit=4096) != original):
            raise _refuse()
        return node
    except (OSError, RuntimeProvisioningError):
        raise _refuse() from None


def listener_owned(process, port):
    from doctor_ready import observe_listener, ObservationError
    try:
        current = observe_listener(port)
        return (current['pid'],current['uid'],tuple(current['started']),current['executable']) == (
            process.pid,process.uid,process.start,process.executable)
    except ObservationError:
        return False


def listener_absent(port):
    from doctor_ready import observe_listener, ObservationError
    try:
        observe_listener(port)
    except ObservationError as error:
        return error.code == 'LISTENER_ABSENT'
    return False


def check_http(port, status, *, method='GET', route='/health', host_port=None):
    conn = http.client.HTTPConnection('127.0.0.1',port,timeout=1)
    try:
        headers={'Connection':'close'}
        if host_port is not None:
            headers['Host']=f'127.0.0.1:{host_port}'
        conn.request(method,route,headers=headers)
        reply = conn.getresponse()
        raw = reply.read(32769)
        if reply.status != status:
            return False
        if status==503:
            return (raw==b'{"state":"maintenance"}' and reply.getheader('Retry-After')=='10'
                    and reply.getheader('Cache-Control')=='no-store' and reply.getheader('Access-Control-Allow-Origin') is None)
        if host_port in (8080,8090):
            return raw==(b'<html>Verified index.html</html>' if host_port==8080 else b'<html>Verified zer0.html</html>')
        value=json.loads(raw)
        return value.get('ok') is True and value.get('service')=='zeroos-supervisor-api'
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def group_gone(group):
    """Prove no runnable process remains in this previously attributed group."""
    try:
        os.killpg(group,0)
    except ProcessLookupError:
        return True
    except PermissionError:
        # macOS may deny signal 0 while a reparented child is already a zombie.
        # A positive, bounded read of just this group can still prove retirement.
        from doctor_ready import BSDInfo
        api=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
        api.proc_listpids.argtypes=(ctypes.c_uint32,ctypes.c_uint32,ctypes.c_void_p,ctypes.c_int)
        api.proc_listpids.restype=ctypes.c_int
        api.proc_pidinfo.argtypes=(ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int)
        api.proc_pidinfo.restype=ctypes.c_int
        members=(ctypes.c_int * 128)()
        length=ctypes.sizeof(members)
        ctypes.set_errno(0)
        size=api.proc_listpids(2,group,members,length)  # PROC_PGRP_ONLY
        if ctypes.get_errno() or not 0 <= size < length or size % ctypes.sizeof(ctypes.c_int):
            return False
        for pid in members[:size//ctypes.sizeof(ctypes.c_int)]:
            if pid<=0:
                continue
            info=BSDInfo()
            length=ctypes.sizeof(info)
            ctypes.set_errno(0)
            result=api.proc_pidinfo(pid,3,0,ctypes.byref(info),length)  # PROC_PIDTBSDINFO
            if result==0 and ctypes.get_errno()==errno.ESRCH:
                continue
            if (result!=length or info.ids[3]!=pid or info.ids[5]!=os.getuid()
                    or info.extra[1]!=group or info.ids[1]!=5):  # pbi_pgid, SZOMB
                return False
        return True
    return False


def retire_child(child, observed):
    """Retire only the exact still-attributed child and observe its whole group exit."""
    if child.poll() is None:
        if inspect_process(child.pid) != observed or observed.group != child.pid:
            raise _refuse()
        child.terminate()
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            if inspect_process(child.pid) != observed:
                raise _refuse()
            child.kill()
            child.wait(timeout=4)
    if child.returncode != 0 or not group_gone(observed.group):
        raise _refuse()


class ApiProcess:
    def __init__(self, root, node_release, manifest_sha, program, *, transaction=None, target=None, stamp=None,
                 bridge_sha=None, observe=None, source=None, loader=None):
        self.root=maintenance_test_root(root)
        if (source is None)!=(loader is None):
            raise _refuse()
        self.source=Path(source) if source is not None else self.root/('api-source-old' if program=='legacy' else 'api-source')
        if self.root not in self.source.parents:
            raise _refuse()
        self.node=release_node(node_release, manifest_sha)
        self.connection=self.child=self.process=None
        self.observe=observe
        self.port=None
        self.opened=self.prepared=False
        self.buffer=b''
        self.context=(transaction,target,stamp)
        private_dir(self.source)
        old=program=='legacy'
        if program not in ('legacy','staged'):
            raise _refuse()
        home=self.root/('old-home' if old else 'api-home' if source is not None else 'home')
        temp=self.root/'tmp'
        private_dir(home)
        private_dir(temp)
        forbidden=('backend-release.json','identity-build.json','personal-access.json',
                   'personal-preview.json','qualification-build.json')
        if any(os.path.lexists(self.source/item) for item in forbidden):
            raise _refuse()
        env={'PATH':'/usr/bin:/bin','HOME':str(home),'TMPDIR':str(temp),'LC_ALL':'C'}
        loader=Path(loader) if loader is not None else self.source/'node_modules/tsx/dist/loader.mjs'
        if self.root not in loader.parents:
            raise _refuse()
        if not loader.is_file():
            raise _refuse()
        command=[str(self.node),'--import',str(loader)]
        private=None
        try:
            if old:
                env['ZEROOS_API_PORT']='0'
                entry=self.source/'scripts/startup-entry.mjs'
                immutable_input(entry)
                command.extend((str(entry),'api'))
                # This reader is a direct child of the native registrar, not
                # the loopback-confined launchd job that owns the staged API.
                command=loopback_job_arguments(command)
            else:
                entry=self.source/'scripts/maintenance-api-fixture-entry.mjs'
                if hashlib.sha256(immutable_input(entry)).hexdigest()!=bridge_sha:
                    raise _refuse()
                self.connection,private=socket.socketpair(socket.AF_UNIX,socket.SOCK_STREAM)
                command.extend((str(entry),str(self.root),transaction,target,stamp,str(private.fileno())))
            log_path=self.root/('legacy-child.log' if old else 'staged-child.log')
            file_fd=os.open(log_path,os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC,0o600)
            with os.fdopen(file_fd,'ab') as logs:
                log_state=os.fstat(logs.fileno())
                if (not stat.S_ISREG(log_state.st_mode) or log_state.st_nlink!=1 or log_state.st_uid!=os.getuid()
                        or stat.S_IMODE(log_state.st_mode)!=0o600 or not os.path.samestat(log_state,log_path.lstat())):
                    raise _refuse()
                self.child=spawn_owned_service(command,env,(private.fileno(),) if private else (),
                                               stdout=logs,cwd=self.source)
            self._note('spawned')
            if private:
                private.close()
                private=None
            self.process=wait_for(self._identify,seconds=_API_ATTRIBUTION_SECONDS)
            self._note('attributed')
            if old:
                def started():
                    try:
                        published=immutable_input(log_path)[log_state.st_size:]
                    except (OSError,HandoffRefusal):
                        return None
                    lines=re.findall(rb'^zeroOS API listening at http://127\.0\.0\.1:([0-9]{1,5})$',published,re.M)
                    if len(lines)!=1:
                        return None
                    port=int(lines[0])
                    if not 1024<=port<=65535 or port in (8080,8090,8787):
                        raise _refuse()
                    return port if listener_owned(self.process,port) and check_http(port,200) else None
                self.port=wait_for(started)
                self.opened=True
            else:
                row=self._read('closed')
                self.port=row['port']
                if not listener_owned(self.process,self.port) or not check_http(self.port,503):
                    raise _refuse()
                self._note('closed')
        except BaseException as error:
            try:
                self.close()
            except Exception as cleanup:
                raise error from cleanup
            raise
        finally:
            if private:
                private.close()

    def _note(self,phase):
        if self.observe is not None:
            self.observe(phase,self.child.pid,list(self.process.start) if self.process else None,self.port)

    def _identify(self):
        if self.child.poll() is not None:
            raise _refuse()
        try:
            observed=inspect_process(self.child.pid)
            if observed.group==self.child.pid and observed.executable==str(self.node):
                return observed
        except ProofError:
            pass
        return None

    def _read(self, kind):
        deadline=monotonic()+_API_RECEIPT_SECONDS
        while b'\n' not in self.buffer:
            seconds=deadline-monotonic()
            if seconds<=0 or len(self.buffer)>=1024:
                raise _refuse()
            self.connection.settimeout(seconds)
            chunk=self.connection.recv(1024-len(self.buffer))
            if not chunk:
                raise _refuse()
            self.buffer+=chunk
        raw,self.buffer=self.buffer.split(b'\n',1)
        try:
            row=json.loads(raw)
        except (UnicodeError, ValueError):
            raise _refuse() from None
        if (not isinstance(row, dict) or set(row)!={'kind','pid','address','port'} or row['kind']!=kind or row['pid']!=self.process.pid
                or row['address']!='127.0.0.1' or type(row['port']) is not int
                or not 1024<=row['port']<=65535 or row['port'] in (8080,8090,8787)):
            raise _refuse()
        return row

    def _command(self, kind, expected, status):
        transaction,target,stamp=self.context
        if not self.connection or not listener_owned(self.process,self.port):
            raise _refuse()
        self.connection.sendall(json.dumps({'kind':kind,'transaction':transaction,
                                            'release':target,'stamp':stamp}).encode()+b'\n')
        response=self._read(expected)
        if response['port']!=self.port or not listener_owned(self.process,self.port) or not check_http(self.port,status):
            raise _refuse()

    def prepare(self):
        if self.prepared or self.opened:
            raise _refuse()
        self._command('prepare','prepared',503)
        self.prepared=True

    def open(self):
        if not self.prepared or self.opened:
            raise _refuse()
        self._command('open','open',200)
        self.opened=True

    def close(self):
        if self.child is None:
            return
        child=self.child
        try:
            if self.connection:
                self.connection.close()
                self.connection=None
            if self.process is None:
                # A direct child handle is still owned even before attribution.
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=3)
            elif self.context[0] is None:
                retire_child(child,self.process)
            else:
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    retire_child(child,self.process)
                if (self.opened and child.returncode!=0) or not group_gone(self.process.group):
                    raise _refuse()
            if self.port is not None and not listener_absent(self.port):
                raise _refuse()
            self._note('retired')
        finally:
            if child.poll() is not None:
                self.child=None
