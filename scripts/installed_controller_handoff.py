"""Issuer-side custody for a verified installed controller and its two listeners."""
import array
from contextlib import contextmanager
import fcntl
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import plistlib
import re
import socket
import stat
import subprocess

from installer_disposable_controller import _read_ready
from installer_launcher_handoff import HandoffRefusal, check_http, group_gone, immutable_input, listener_absent, listener_owned
from installer_maintenance_peer import peer_cdhash
from installer_maintenance_transport import _check_peer, inspect_process
from launcher import spawn_owned_service


def verified_issuer(path, expected):
    """Verify the explicitly selected signed entry before binding it to an app."""
    from installer_issuer_runtime import file_pin, issuer_bundle
    path=Path(path)
    bundle=issuer_bundle(path)
    info=path.lstat()
    if (path.resolve(strict=True)!=path or not stat.S_ISREG(info.st_mode) or not os.access(path,os.X_OK)
            or not isinstance(expected,str) or not re.fullmatch('[a-f0-9]{40}',expected)):
        raise HandoffRefusal('An independently pinned signed installer entry is required.')
    def codesign(*arguments):
        return subprocess.run(['/usr/bin/codesign',*arguments,str(bundle)],check=True,capture_output=True,
                              stdin=subprocess.DEVNULL,timeout=15,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    codesign('--verify','--strict')
    display=codesign('--display','--verbose=4','--arch','arm64')
    if re.findall(rb'^CDHash=([a-f0-9]{40})$',display.stderr,re.M)!=[expected.encode()]:
        raise HandoffRefusal('The signed installer entry differs from its independent pin.')
    digest,_=file_pin(path)
    if not os.path.samestat(info,path.lstat()):
        raise HandoffRefusal('The signed installer entry changed during verification.')
    return digest


def code_directory_hash(path):
    """Recover the code-directory identity from an already verified package app."""
    display = subprocess.run(['/usr/bin/codesign','--display','--verbose=4','--arch','arm64',str(path)],
        check=True,capture_output=True,stdin=subprocess.DEVNULL,timeout=15,
        env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
    matches = re.findall(rb'^CDHash=([a-f0-9]{40})$',display.stderr,re.M)
    if len(matches) != 1:
        raise HandoffRefusal('The verified package has no exact arm64 code directory.')
    return matches[0].decode('ascii')


def cutover_binding(app):
    """Read the closed resource after the caller has verified the matching app bundle."""
    path=Path(app)/'Contents/Resources/zeroos-cutover.json'
    try:
        with path.open('rb') as resource:
            raw=resource.read(4097)
    except OSError:
        raise HandoffRefusal('The verified controller has an invalid cutover binding.') from None
    return _decode_cutover_binding(raw)


def _decode_cutover_binding(raw):
    try:
        row=json.loads(raw) if len(raw)<=4096 else None
    except ValueError:
        raise HandoffRefusal('The verified controller has an invalid cutover binding.') from None
    if (not isinstance(row,dict) or set(row)!={'schema','releaseID','inventorySHA256',
            'frontendDigest','issuerCDHash','qualification'} or type(row['schema']) is not int or row['schema']!=1
            or type(row['qualification']) is not bool
            or not isinstance(row['releaseID'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',row['releaseID'])
            or any(not isinstance(row[key],str) or not re.fullmatch('[a-f0-9]{'+str(size)+'}',row[key])
                   for key,size in (('inventorySHA256',64),('frontendDigest',64),('issuerCDHash',40)))):
        raise HandoffRefusal('The verified controller has an invalid cutover binding.')
    return row


def _unique_cutover_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Repeated cutover binding field.')
        result[key] = value
    return result


def decode_official_cutover_binding(raw):
    """Parse schema 2 from a caller-verified resource. This does not authorize a peer."""
    from installer_issuer_runtime import ISSUER_ID

    refusal = 'The verified controller has an invalid cutover binding.'
    try:
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique_cutover_object) if len(raw) <= 4096 else None
    except (ValueError, RecursionError):
        raise HandoffRefusal(refusal) from None
    if (type(row) is not dict
            or set(row) != {'schema', 'releaseID', 'inventorySHA256', 'frontendDigest', 'issuer', 'qualification'}
            or type(row['schema']) is not int or row['schema'] != 2 or type(row['qualification']) is not bool
            or not isinstance(row['releaseID'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', row['releaseID'])
            or any(not isinstance(row[key], str) or not re.fullmatch(r'[a-f0-9]{64}', row[key])
                   for key in ('inventorySHA256', 'frontendDigest'))):
        raise HandoffRefusal(refusal)
    issuer = row['issuer']
    if (type(issuer) is not dict or set(issuer) != {'identifier', 'minimumEngine'}
            or issuer['identifier'] != ISSUER_ID or type(issuer['minimumEngine']) is not int
            or not 2 <= issuer['minimumEngine'] <= 999_999_999):
        raise HandoffRefusal(refusal)
    return row


def _verified_controller(app, binding, expected_cdhash, expected_sha256):
    """Recheck the sealed, manifest-pinned launch target before descriptor inheritance."""
    refusal='The installed controller executable or signature differs from the verified package.'
    if (not isinstance(expected_cdhash,str) or not re.fullmatch('[a-f0-9]{40}',expected_cdhash)
            or not isinstance(expected_sha256,str) or not re.fullmatch('[a-f0-9]{64}',expected_sha256)):
        raise HandoffRefusal(refusal)
    app=Path(app)
    binary=app/'Contents/MacOS/zeroOS'
    info_path=app/'Contents/Info.plist'
    binding_path=app/'Contents/Resources/zeroos-cutover.json'

    def signature(*arguments):
        return subprocess.run(['/usr/bin/codesign',*arguments,str(app)],check=True,capture_output=True,
                              stdin=subprocess.DEVNULL,timeout=15,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})

    def observed(path):
        item=path.lstat()
        return (item.st_dev,item.st_ino,item.st_mode,item.st_size,item.st_mtime_ns,item.st_ctime_ns)

    protected=(app,app/'Contents',binary.parent,binary,info_path,binding_path)
    try:
        before={path:observed(path) for path in protected}
        data=immutable_input(binary,limit=64*1024*1024)
        info=plistlib.loads(immutable_input(info_path,limit=65536))
        if (not stat.S_ISDIR(before[app][2]) or not before[binary][2]&stat.S_IXUSR
                or not hmac.compare_digest(hashlib.sha256(data).hexdigest(),expected_sha256)
                or not isinstance(info,dict) or info.get('CFBundleExecutable')!='zeroOS'):
            raise HandoffRefusal(refusal)
        signature('--verify','--strict')
        display=signature('--display','--verbose=4','--arch','arm64')
        installed_binding=_decode_cutover_binding(immutable_input(binding_path,limit=4096))
        if (re.findall(rb'^CDHash=([a-f0-9]{40})$',display.stderr,re.M)!=[expected_cdhash.encode()]
                or installed_binding!=binding or any(observed(path)!=before[path] for path in protected)):
            raise HandoffRefusal(refusal)
    except (OSError, ValueError, plistlib.InvalidFileException, subprocess.SubprocessError):
        raise HandoffRefusal(refusal) from None
    return binary


# One descriptor per SCM_RIGHTS message. Match ControllerLockLease.maximumCount.
MAX_LOCK_DESCRIPTIONS = 64


def installation_lock_paths(support, configuration, data, *, reserve_candidate=False):
    releases=Path(support)/'releases'
    slots=sorted(p for p in releases.iterdir() if not p.is_symlink() and p.is_dir())
    names=(Path(support)/'installation.lock',Path(configuration)/'identity-maintenance.lock',
           Path(data).parent/'.zeroos-promotion.lock',*(path/'.zeroos-runtime/launcher.lock' for path in slots))
    if not slots or len(names)+int(reserve_candidate)>MAX_LOCK_DESCRIPTIONS or len(set(names))!=len(names):
        raise HandoffRefusal('The installed release lock set is incomplete.')
    return names


@contextmanager
def lock_descriptions(paths, *, retained=None, legacy_launchers=frozenset(), create_missing=True):
    """Keep the original held descriptions; open and hold each remaining named role."""
    retained={} if retained is None else retained
    copies=[]
    held={}
    try:
        for path in paths:
            path=Path(path)
            if path.parent.resolve(strict=True)!=path.parent:
                raise HandoffRefusal('The installed lock parent changed.')
            parent=path.parent.lstat()
            fd=retained.get(path)
            if fd is None:
                flags = os.O_CREAT | os.O_RDWR if create_missing else os.O_RDONLY
                fd=os.open(path,flags|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
                copies.append(fd)
            info=os.fstat(fd)
            mode=stat.S_IMODE(info.st_mode)
            legacy=(mode==0o644 and path in legacy_launchers and parent.st_uid==os.getuid()
                    and stat.S_ISDIR(parent.st_mode) and stat.S_IMODE(parent.st_mode)==0o700)
            if (not stat.S_ISREG(info.st_mode) or (mode!=0o600 and not legacy) or info.st_nlink!=1
                    or info.st_uid!=os.getuid() or not os.path.samestat(info,path.lstat())):
                raise HandoffRefusal('The installed lock description changed.')
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            if legacy:
                after=path.parent.lstat()
                named=path.lstat()
                if (not os.path.samestat(parent,after) or after.st_mode!=parent.st_mode
                        or after.st_uid!=parent.st_uid or path.parent.resolve(strict=True)!=path.parent
                        or not os.path.samestat(info,named) or named.st_mode!=info.st_mode
                        or named.st_uid!=info.st_uid or named.st_nlink!=1):
                    raise HandoffRefusal('The installed legacy lock changed.')
            held[path]=fd
        yield held
    finally:
        for fd in reversed(copies):
            os.close(fd)


class InstalledControllerProcess:
    """A signed package endpoint. The issuer keeps its copies until retirement."""
    def __init__(self, app, binding, expected_controller, held, transaction, stamp, *, controller_sha256,
                 home, manifest, log, test_profile=False):
        if not 4<=len(held)<=MAX_LOCK_DESCRIPTIONS or not re.fullmatch(r'[a-f0-9]{32}',transaction):
            raise HandoffRefusal('The installed controller launch scope is invalid.')
        if test_profile and not binding['qualification']:
            raise HandoffRefusal('A throwaway loopback profile requires a disposable package.')
        self.held=held
        self.child=self.control=self.reader=self.process=self.ports=None
        self.pages=self._pages(manifest,binding['frontendDigest'])
        original={fd:os.lseek(fd,0,os.SEEK_CUR) for fd in held.values()}
        binary=_verified_controller(app,binding,expected_controller,controller_sha256)
        expected=peer_cdhash(expected_controller)
        self.control,private=socket.socketpair(socket.AF_UNIX,socket.SOCK_STREAM)
        self.control.settimeout(15)
        try:
            with private:
                command=[str(binary),'--installer-maintenance',str(private.fileno())]
                if test_profile:
                    from validation_network import loopback_job_arguments
                    command=loopback_job_arguments(command)
                self.child=spawn_owned_service(command,
                    {'PATH':'/usr/bin:/bin','HOME':str(home)},(private.fileno(),),stdout=log)
            self.reader=self.control.makefile('rb')
            envelope={key:binding[key] for key in ('releaseID','inventorySHA256')}
            envelope.update(transaction=transaction,stampSHA256=stamp)
            self.control.sendall(json.dumps(envelope,separators=(',',':')).encode()+b'\n')
            if self.reader.readline(16)!=b'peer\n':
                raise HandoffRefusal('The installed controller did not acknowledge its signed peer.')
            self.process=inspect_process(self.child.pid)
            if self.process.group!=self.child.pid or self.process.executable!=str(binary):
                raise HandoffRefusal('The installed controller process changed.')
            authenticated=_check_peer(self.control,self.process,expected)
            _send_lock_descriptions(self.control,held.values())
            ready=_read_ready(self.reader)
            _check_peer(self.control,self.process,expected,pinned=authenticated)
            self.ports=(ready['admin'],ready['coding'])
            if (not (1<<20)<=ready['offset']<(1<<30)
                    or any(os.lseek(fd,0,os.SEEK_CUR)!=ready['offset']+n or original[fd]==ready['offset']+n
                           for n,fd in enumerate(held.values())) or len(set(self.ports))!=2
                    or any(not 1024<=port<=65535 for port in self.ports)
                    or (binding['qualification'] and any(port in (8080,8090,8787) for port in self.ports))
                    or (not binding['qualification'] and self.ports!=(8080,8090)) or not self.check(503)):
                raise HandoffRefusal('The installed controller did not prove retained custody with closed listeners.')
        except BaseException as error:
            try:
                self.close()
            except Exception as cleanup:
                raise error from cleanup
            raise
        finally:
            for fd,offset in original.items():
                os.lseek(fd,offset,os.SEEK_SET)

    @staticmethod
    def _pages(manifest, expected):
        from frontend_resources import verify_frontend
        profile=verify_frontend(manifest,expected)
        return tuple(profile['files'][name]['sha256'] for name in ('index.html','zer0.html'))

    def check(self,status):
        if self.child.poll() is not None:
            return False
        for port,host,pin in zip(self.ports,(8080,8090),self.pages):
            if not listener_owned(self.process,port):
                return False
            if status==503:
                if not check_http(port,503,host_port=host,route='/'):
                    return False
            else:
                conn=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
                try:
                    conn.request('GET','/',headers={'Host':f'127.0.0.1:{host}','Connection':'close'})
                    reply=conn.getresponse()
                    if reply.status!=200 or hashlib.sha256(reply.read(4*1024*1024+1)).hexdigest()!=pin:
                        return False
                finally:
                    conn.close()
        return True

    def open(self):
        self.control.sendall(b'o')
        if self.reader.readline(32)!=b'open\n' or not self.check(200):
            raise HandoffRefusal('The controller did not acknowledge the committed frontends.')

    def verify_stamp_before_publication(self, raw):
        if (not isinstance(raw,bytes) or not raw.endswith(b'\n') or raw.count(b'\n')!=1
                or len(raw)>4096 or not self.check(503)):
            raise HandoffRefusal('The closed controller cannot verify the pending stamp.')
        self.control.sendall(b's'+raw)
        if self.reader.readline(32)!=b'verified\n' or not self.check(503):
            raise HandoffRefusal('The closed controller refused the pending stamp.')

    def close(self):
        """Prove retirement and report whether the owned child closed cooperatively."""
        child=self.child
        cooperative=child is not None and child.poll() is None
        if self.reader is not None:
            self.reader.close()
            self.reader=None
        if self.control is not None:
            self.control.close()
            self.control=None
        if child is None:
            return False
        try:
            child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            cooperative=False
            if self.process is not None and inspect_process(child.pid)!=self.process:
                raise HandoffRefusal('The controller can no longer be attributed for retirement.') from None
            child.kill()
            child.wait(timeout=4)
        if not group_gone(child.pid) or self.ports and not all(listener_absent(port) for port in self.ports):
            raise HandoffRefusal('The installed controller or its listeners have not retired.')
        self.child=None
        return cooperative and child.returncode==0


def _send_lock_descriptions(control, descriptors):
    for fd in descriptors:
        if control.sendmsg([b'L'],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array('i',[fd]))])!=1:
            raise HandoffRefusal('The installed controller lock transfer was incomplete.')
