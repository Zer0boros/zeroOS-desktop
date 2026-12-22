"""Run only the bounded Apple profile verifier in a no-write, offline child."""
from hashlib import sha256
import hmac
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
from time import monotonic

from installer_maintenance_peer import peer_cdhash, self_cdhash
from installer_maintenance_transport import _check_peer, inspect_process
from installer_owner_profile_cms import (ACK, READY, REQUEST, VERIFY_PROFILE, VERIFY_TIMEOUT,
                                         frame, receive, receive_frame, set_deadline)
from validation_network import deny_build_arguments


def decode_profile(raw):
    request = REQUEST+frame(raw)
    digest = sha256(raw).digest()
    script = Path(__file__)
    sealed = script.parent == Path('/embedded/scripts')
    executable = inspect_process(os.getpid()).executable
    verify = peer_cdhash(self_cdhash(hardened=sealed),hardened=sealed)
    if sealed:
        if executable != sys.executable:
            raise ValueError('The running installer image differs from the sealed entry.')
        command = [executable, VERIFY_PROFILE]
    else:
        decoder = script.resolve().with_name('installer_owner_profile_cms.py')
        if decoder.resolve(strict=True) != decoder:
            raise ValueError('The local provisioning verifier source must be canonical.')
        command = [executable,'-I','-B','-S',str(decoder),VERIFY_PROFILE]
    invocation = deny_build_arguments(command,read_only=True)
    deadline = monotonic()+VERIFY_TIMEOUT
    parent, inherited = socket.socketpair(socket.AF_UNIX,socket.SOCK_STREAM)
    with parent, inherited:
        child = subprocess.Popen(invocation,env={},stdin=inherited,stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL,close_fds=True,start_new_session=True)
        inherited.close()
        try:
            if receive(parent,1,deadline) != READY:
                raise ValueError('The offline provisioning verifier did not start.')
            actor = inspect_process(child.pid)
            if actor.executable != executable or actor.group != child.pid or actor.session != child.pid:
                raise ValueError('The provisioning verifier is not the selected installer child.')
            peer = _check_peer(parent,actor,verify)
            set_deadline(parent,deadline)
            parent.sendall(request)
            if not hmac.compare_digest(receive(parent,len(digest),deadline),digest):
                raise ValueError('The provisioning verifier answered for different profile bytes.')
            decoded = receive_frame(parent,deadline,refusal_allowed=True)
            _check_peer(parent,actor,verify,peer)
            set_deadline(parent,deadline)
            parent.sendall(ACK)
            parent.shutdown(socket.SHUT_WR)
            if parent.recv(1) or child.wait(timeout=max(0,deadline-monotonic())) != 0:
                raise ValueError('The offline provisioning verifier did not finish cleanly.')
            if decoded is None:
                raise ValueError('The Apple provisioning profile could not be authenticated offline.')
            return decoded
        except (socket.timeout,subprocess.TimeoutExpired):
            raise ValueError('The offline provisioning verifier timed out.') from None
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid,signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait(timeout=5)
