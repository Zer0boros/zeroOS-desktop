"""Signed, disposable consumer for the native controller lock lease."""
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess

from installer_fixture_scope import maintenance_test_root
from installer_launcher_handoff import (HandoffRefusal, check_http, group_gone, listener_absent,
                                       listener_owned, retire_child)
from installer_maintenance_peer import peer_cdhash
from installer_maintenance_transport import _check_peer, inspect_process
from launcher import spawn_owned_service


def stage_frontend(root):
    folder=maintenance_test_root(root)/'frontend'
    folder.mkdir(mode=0o700)
    mime='text/html; charset=utf-8'
    files={}
    inventory=[]
    for name in ('index.html','zer0.html'):
        body=f'<html>Verified {name}</html>'.encode()
        sha=hashlib.sha256(body).hexdigest()
        files[name]={'sha256':sha,'size':len(body),'mime':mime}
        inventory.append(f'{sha} {len(body)} {mime} {name}\n')
        (folder/name).write_bytes(body)
    digest=hashlib.sha256(''.join(inventory).encode()).hexdigest()
    (folder/'manifest.json').write_text(json.dumps({'schema':1,'protocol':1,'digest':digest,'files':files}))
    return digest


def _read_ready(reader):
    raw = reader.readline(512)
    try:
        if not raw.endswith(b'\n'):
            raise ValueError
        value = json.loads(raw)
        if (not isinstance(value, dict) or set(value) != {'admin', 'coding', 'offset'}
                or any(type(field) is not int for field in value.values())):
            raise ValueError
        return value
    except (UnicodeError, ValueError, RecursionError):
        raise HandoffRefusal('The signed disposable controller sent an invalid readiness reply.') from None


class ControllerProcess:
    def __init__(self, root, binary, issuer_pin, controller_pin, held, previous, target, transaction,
                 frontend_digest, stamp):
        self.root=maintenance_test_root(root)
        self.child=self.process=self.ports=None
        self.control=None
        self.reader=None
        binary=Path(binary)
        if binary.resolve(strict=True)!=binary or not binary.is_file() or len(held)!=4:
            raise HandoffRefusal('The signed disposable controller is not bound to its offered locks.')
        self.control, private=socket.socketpair(socket.AF_UNIX,socket.SOCK_STREAM)
        self.control.settimeout(10)
        original={fd:os.lseek(fd,0,os.SEEK_CUR) for fd in held.values()}
        try:
            log_fd=os.open(self.root/'controller-child.log',os.O_WRONLY|os.O_EXCL|os.O_CREAT|os.O_NOFOLLOW,0o600)
            with private, os.fdopen(log_fd,'wb') as log:
                command=[str(binary),str(self.root),str(private.fileno()),str(os.getpid()),issuer_pin,
                         previous,target,transaction,frontend_digest,stamp,'disposable',*map(str,held.values())]
                self.child=spawn_owned_service(command,{'PATH':'/usr/bin:/bin','HOME':str(self.root/'home')},
                                               (private.fileno(),*held.values()),stdout=log)
            self.reader=self.control.makefile('rb')
            self.control.sendall(b'p')
            ready=_read_ready(self.reader)
            self.process=inspect_process(self.child.pid)
            if self.process.group!=self.child.pid or self.process.executable!=str(binary):
                raise HandoffRefusal('The attached controller process differed from the signed candidate.')
            _check_peer(self.control,self.process,peer_cdhash(controller_pin))
            if (not (1<<20)<=ready['offset']<(1<<30)
                    or any(os.lseek(fd,0,os.SEEK_CUR)!=ready['offset']+n or original[fd]==ready['offset']+n
                           for n,fd in enumerate(held.values()))):
                raise HandoffRefusal('The controller did not prove custody of the original lock descriptions.')
            self.ports=(ready['admin'],ready['coding'])
            if (len(set(self.ports))!=2 or any(type(port) is not int or not 1024<=port<=65535
                                             or port in (8080,8090,8787) for port in self.ports)
                    or not self.check(503)):
                raise HandoffRefusal('Both attributed frontend listeners must remain closed before the commit.')
        except BaseException as error:
            try:
                self.close()
            except Exception as cleanup:
                raise error from cleanup
            raise
        finally:
            for fd,offset in original.items():
                os.lseek(fd,offset,os.SEEK_SET)

    def check(self,status):
        return self.child.poll() is None and all(
            listener_owned(self.process,port) and check_http(port,status,host_port=host,route='/')
            for port,host in zip(self.ports,(8080,8090)))

    def open(self):
        self.control.sendall(b'o')
        if self.reader.readline(32)!=b'open\n' or not self.check(200):
            raise HandoffRefusal('The two controller-owned frontend listeners did not open.')

    def close(self):
        if self.reader is not None:
            self.reader.close()
            self.reader=None
        if self.control is not None:
            self.control.close()
            self.control=None
        if self.child is None:
            return
        try:
            if self.process is None:
                try:
                    self.child.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    self.child.kill()
                    self.child.wait(timeout=3)
                if not group_gone(self.child.pid):
                    raise HandoffRefusal('The unbound controller process group did not retire.')
            else:
                try:
                    self.child.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    pass
                retire_child(self.child,self.process)
            if self.ports and not all(listener_absent(port) for port in self.ports):
                raise HandoffRefusal('A disposed controller listener remained open.')
        finally:
            self.child=None
